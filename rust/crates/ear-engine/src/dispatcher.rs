use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;

use ear_core::{CancellationToken, EarError, EarResult, JobId};
use ear_protocol::{EarbFrame, FrameKind, META_LEN_PREFIX_BYTES};

use crate::cache::LruTileCache;
use crate::commands::{
    CachedStftTile, EncodedResponse, EngineRequest, EngineResponse, StftCacheKey,
};
use crate::comparison::handle_comparison_job;
use crate::framing::{read_earb_frame, write_encoded_response};
use crate::handlers::{
    handle_alignment, handle_export_wav, handle_foa_stereo, handle_harmonic, handle_loudness,
    handle_probe, handle_sequence,
};
use crate::stft_handler::{handle_file_stft, handle_stft};

const DEFAULT_CACHE_ENTRIES: usize = 64;
const DEFAULT_CACHE_BYTES: usize = 64 * 1024 * 1024;
const MAX_TRACKED_TOKENS: usize = 4096;

enum QueuedWork {
    Compute {
        job_id: JobId,
        request: Box<EngineRequest>,
        frame_payload: Vec<u8>,
        binary_offset: usize,
        token: CancellationToken,
    },
    Shutdown {
        job_id: JobId,
    },
}

pub struct EngineSession {
    tile_cache: LruTileCache<StftCacheKey, CachedStftTile>,
    active_tokens: Arc<Mutex<HashMap<JobId, CancellationToken>>>,
}

impl Default for EngineSession {
    fn default() -> Self {
        Self::new(DEFAULT_CACHE_ENTRIES, DEFAULT_CACHE_BYTES)
    }
}

impl EngineSession {
    pub fn new(max_cache_entries: usize, max_cache_bytes: usize) -> Self {
        Self {
            tile_cache: LruTileCache::new(max_cache_entries, max_cache_bytes),
            active_tokens: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn register_token(&mut self, token: CancellationToken) {
        if let Ok(mut guard) = self.active_tokens.lock() {
            guard.insert(token.job_id(), token);
        }
    }

    pub fn cache_hits(&self) -> u64 {
        self.tile_cache.hits()
    }

    pub fn cache_misses(&self) -> u64 {
        self.tile_cache.misses()
    }

    pub fn serve_stdio<R: Read + Send, W: Write + Send>(
        &mut self,
        reader: &mut R,
        writer: &mut W,
    ) -> EarResult<usize> {
        let writer_lock = Mutex::new(writer);
        let tokens = Arc::clone(&self.active_tokens);
        let (tx, rx) = mpsc::channel::<QueuedWork>();

        let (reader_count, worker_count) = thread::scope(|scope| {
            let reader_handle = scope.spawn(|| run_reader_loop(reader, &writer_lock, &tokens, tx));
            let worker_res = self.run_worker_loop(rx, &writer_lock);
            let reader_res = reader_handle.join().map_err(|_| {
                EarError::ProtocolError("stdio reader thread terminated unexpectedly".to_string())
            })?;
            Ok::<(usize, usize), EarError>((reader_res?, worker_res?))
        })?;

        Ok(reader_count + worker_count)
    }

    pub fn dispatch_binary(
        &mut self,
        job_id: JobId,
        request: EngineRequest,
        binary: &[u8],
    ) -> EncodedResponse {
        if let EngineRequest::CancelJob { target_job_id } = request {
            cancel_target_token(&self.active_tokens, target_job_id);
            return EncodedResponse::ok(
                FrameKind::Command,
                EngineResponse::Cancelled { target_job_id },
                Vec::new(),
                false,
            );
        }
        let token = acquire_job_token(&self.active_tokens, job_id);
        let response = self.execute_request(request, binary, &token);
        release_job_token(&self.active_tokens, job_id);
        response
    }

    fn run_worker_loop<W: Write>(
        &mut self,
        rx: mpsc::Receiver<QueuedWork>,
        writer_lock: &Mutex<&mut W>,
    ) -> EarResult<usize> {
        let mut processed = 0_usize;
        while let Ok(work) = rx.recv() {
            match work {
                QueuedWork::Shutdown { job_id } => {
                    let resp = EncodedResponse::ok(
                        FrameKind::Command,
                        EngineResponse::ShutdownAck,
                        Vec::new(),
                        false,
                    );
                    write_locked(writer_lock, job_id, &resp)?;
                    processed += 1;
                    break;
                }
                QueuedWork::Compute {
                    job_id,
                    request,
                    frame_payload,
                    binary_offset,
                    token,
                } => {
                    let resp =
                        self.execute_request(*request, &frame_payload[binary_offset..], &token);
                    release_job_token(&self.active_tokens, job_id);
                    write_locked(writer_lock, job_id, &resp)?;
                    processed += 1;
                }
            }
        }
        Ok(processed)
    }

    fn execute_request(
        &mut self,
        request: EngineRequest,
        binary: &[u8],
        token: &CancellationToken,
    ) -> EncodedResponse {
        if token.is_cancelled() {
            return EncodedResponse::error(format!("job {} cancelled", token.job_id().as_u64()));
        }
        let outcome = match request {
            EngineRequest::ProbeFile { path } => handle_probe(&path),
            EngineRequest::ComputeStft(params) => {
                handle_stft(&mut self.tile_cache, token, &params, binary)
            }
            EngineRequest::ComputeFileStft(params) => handle_file_stft(token, &params),
            EngineRequest::ComputeSequence {
                pcm,
                sample_rate,
                hop_sec,
                include_harmonic,
            } => handle_sequence(token, pcm, sample_rate, hop_sec, include_harmonic, binary),
            EngineRequest::ComputeHarmonic { pcm, sample_rate } => {
                handle_harmonic(token, pcm, sample_rate, binary)
            }
            EngineRequest::ComputeComparisonJob(params) => {
                handle_comparison_job(token, &params, binary)
            }
            EngineRequest::ComputeLoudness {
                channels,
                sample_rate,
                hop_sec,
            } => handle_loudness(token, &channels, sample_rate, hop_sec, binary),
            EngineRequest::ComputeAlignment {
                a_channels,
                b_channels,
                sample_rate,
                max_lag_sec,
                gain_match,
            } => handle_alignment(
                &a_channels,
                &b_channels,
                sample_rate,
                max_lag_sec,
                gain_match,
                binary,
            ),
            EngineRequest::ExportWav {
                channels,
                sample_rate,
                bit_depth,
                attenuate_overload,
            } => handle_export_wav(
                &channels,
                sample_rate,
                bit_depth,
                attenuate_overload,
                binary,
            ),
            EngineRequest::RenderFoaStereo {
                channels,
                yaw_deg,
                pitch_deg,
                roll_deg,
            } => handle_foa_stereo(&channels, yaw_deg, pitch_deg, roll_deg, binary),
            EngineRequest::CancelJob { target_job_id } => {
                cancel_target_token(&self.active_tokens, target_job_id);
                Ok(EncodedResponse::ok(
                    FrameKind::Command,
                    EngineResponse::Cancelled { target_job_id },
                    Vec::new(),
                    false,
                ))
            }
            EngineRequest::Shutdown => Ok(EncodedResponse::ok(
                FrameKind::Command,
                EngineResponse::ShutdownAck,
                Vec::new(),
                false,
            )),
        };
        match outcome {
            Ok(resp) => resp,
            Err(message) => EncodedResponse::error(message),
        }
    }
}

fn run_reader_loop<R: Read, W: Write>(
    reader: &mut R,
    writer_lock: &Mutex<&mut W>,
    tokens: &Arc<Mutex<HashMap<JobId, CancellationToken>>>,
    tx: mpsc::Sender<QueuedWork>,
) -> EarResult<usize> {
    let mut handled_inline = 0_usize;
    loop {
        let frame = match read_earb_frame(reader) {
            Ok(Some(f)) => f,
            Ok(None) => break,
            Err(err) => {
                let resp = EncodedResponse::error(err.to_string());
                let _ = write_locked(writer_lock, JobId::new(0), &resp);
                return Err(err);
            }
        };
        let job_id = frame.header.job_id;
        let (request, binary_offset) = match decode_request_frame(&frame) {
            Ok(pair) => pair,
            Err(err) => {
                let resp = EncodedResponse::error(err.to_string());
                write_locked(writer_lock, job_id, &resp)?;
                handled_inline += 1;
                continue;
            }
        };
        match request {
            EngineRequest::CancelJob { target_job_id } => {
                cancel_target_token(tokens, target_job_id);
                let resp = EncodedResponse::ok(
                    FrameKind::Command,
                    EngineResponse::Cancelled { target_job_id },
                    Vec::new(),
                    false,
                );
                write_locked(writer_lock, job_id, &resp)?;
                handled_inline += 1;
            }
            EngineRequest::Shutdown => {
                let _ = tx.send(QueuedWork::Shutdown { job_id });
                break;
            }
            other => {
                let token = acquire_job_token(tokens, job_id);
                if tx
                    .send(QueuedWork::Compute {
                        job_id,
                        request: Box::new(other),
                        frame_payload: frame.payload,
                        binary_offset,
                        token,
                    })
                    .is_err()
                {
                    break;
                }
            }
        }
    }
    Ok(handled_inline)
}

fn decode_request_frame(frame: &EarbFrame) -> EarResult<(EngineRequest, usize)> {
    if frame.payload.len() < META_LEN_PREFIX_BYTES {
        return Err(EarError::ProtocolError(format!(
            "binary frame payload too short: expected >= {META_LEN_PREFIX_BYTES} bytes, got {}",
            frame.payload.len()
        )));
    }
    let meta_len = u32::from_le_bytes([
        frame.payload[0],
        frame.payload[1],
        frame.payload[2],
        frame.payload[3],
    ]) as usize;
    let meta_end = META_LEN_PREFIX_BYTES
        .checked_add(meta_len)
        .ok_or_else(|| EarError::ProtocolError("meta_len overflow".to_string()))?;
    if meta_end > frame.payload.len() {
        return Err(EarError::ProtocolError(format!(
            "meta_len {meta_len} exceeds payload size {}",
            frame.payload.len() - META_LEN_PREFIX_BYTES
        )));
    }
    let request: EngineRequest =
        serde_json::from_slice(&frame.payload[META_LEN_PREFIX_BYTES..meta_end])
            .map_err(|err| EarError::ProtocolError(format!("meta json decode failed: {err}")))?;
    Ok((request, meta_end))
}

fn write_locked<W: Write>(
    writer_lock: &Mutex<&mut W>,
    job_id: JobId,
    resp: &EncodedResponse,
) -> EarResult<()> {
    let mut guard = writer_lock
        .lock()
        .map_err(|_| EarError::ProtocolError("stdio writer lock poisoned".to_string()))?;
    write_encoded_response(*guard, job_id, resp)
}

fn acquire_job_token(
    tokens: &Arc<Mutex<HashMap<JobId, CancellationToken>>>,
    job_id: JobId,
) -> CancellationToken {
    if let Ok(mut guard) = tokens.lock() {
        return guard
            .entry(job_id)
            .or_insert_with(|| CancellationToken::new(job_id))
            .clone();
    }
    CancellationToken::new(job_id)
}

fn cancel_target_token(
    tokens: &Arc<Mutex<HashMap<JobId, CancellationToken>>>,
    target_job_id: JobId,
) {
    if let Ok(mut guard) = tokens.lock() {
        if guard.len() >= MAX_TRACKED_TOKENS {
            guard.retain(|_, tok| !tok.is_cancelled());
        }
        let token = guard
            .entry(target_job_id)
            .or_insert_with(|| CancellationToken::new(target_job_id));
        token.cancel();
    }
}

fn release_job_token(tokens: &Arc<Mutex<HashMap<JobId, CancellationToken>>>, job_id: JobId) {
    if let Ok(mut guard) = tokens.lock() {
        guard.remove(&job_id);
    }
}
