use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;

use ear_codecs::SymphoniaStreamDecoder;
use ear_core::{CancellationToken, EarResult, JobId};
use ear_protocol::{pack_json_frame, unpack_json_frame, FrameFlags, FrameKind};
use ear_stft::{CancelToken, ChunkedStftProcessor, StftConfig, StftOutputMode};

use crate::cache::LruTileCache;
use crate::commands::{EngineRequest, EngineResponse, StftCacheKey, StftTilePayload};
use crate::framing::{read_earb_frame, write_earb_frame};
use crate::handlers::{
    handle_alignment, handle_export_wav, handle_foa_stereo, handle_harmonic, handle_loudness,
    handle_probe, handle_sequence,
};

const DEFAULT_CACHE_ENTRIES: usize = 64;
const DEFAULT_CACHE_BYTES: usize = 32 * 1024 * 1024;
const STREAM_CHUNK_FRAMES: usize = 32_768;

pub struct EngineSession {
    tile_cache: LruTileCache<StftCacheKey, StftTilePayload>,
    active_tokens: HashMap<JobId, CancellationToken>,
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
            active_tokens: HashMap::new(),
        }
    }

    pub fn register_token(&mut self, token: CancellationToken) {
        self.active_tokens.insert(token.job_id(), token);
    }

    pub fn cache_hits(&self) -> u64 {
        self.tile_cache.hits()
    }

    pub fn cache_misses(&self) -> u64 {
        self.tile_cache.misses()
    }

    pub fn serve_stdio<R: Read, W: Write>(
        &mut self,
        reader: &mut R,
        writer: &mut W,
    ) -> EarResult<usize> {
        let mut processed = 0_usize;
        while let Some(frame) = read_earb_frame(reader)? {
            let job_id = frame.header.job_id;
            let request: EngineRequest = match unpack_json_frame(&frame) {
                Ok(req) => req,
                Err(err) => {
                    let resp = EngineResponse::Error {
                        message: err.to_string(),
                    };
                    let out =
                        pack_json_frame(FrameKind::Error, FrameFlags::FINAL_CHUNK, job_id, &resp)?;
                    write_earb_frame(writer, &out)?;
                    continue;
                }
            };
            let is_shutdown = matches!(request, EngineRequest::Shutdown);
            let (kind, response) = self.dispatch_request(job_id, request);
            let out_frame = pack_json_frame(kind, FrameFlags::FINAL_CHUNK, job_id, &response)?;
            write_earb_frame(writer, &out_frame)?;
            processed += 1;
            if is_shutdown {
                break;
            }
        }
        Ok(processed)
    }

    pub fn dispatch_request(
        &mut self,
        job_id: JobId,
        request: EngineRequest,
    ) -> (FrameKind, EngineResponse) {
        let token = self
            .active_tokens
            .entry(job_id)
            .or_insert_with(|| CancellationToken::new(job_id))
            .clone();
        let outcome = match request {
            EngineRequest::ProbeFile { path } => handle_probe(&path),
            EngineRequest::ComputeStft {
                cache_key,
                path,
                pcm,
                sample_rate,
                window_size,
                hop_size,
                min_freq_hz,
                max_freq_hz,
                mel_bins,
            } => self.handle_stft(
                &token,
                cache_key,
                path.as_deref(),
                pcm.as_deref(),
                sample_rate,
                window_size,
                hop_size,
                min_freq_hz,
                max_freq_hz,
                mel_bins,
            ),
            EngineRequest::ComputeSequence {
                pcm,
                sample_rate,
                hop_sec,
            } => handle_sequence(&token, &pcm, sample_rate, hop_sec),
            EngineRequest::ComputeHarmonic { pcm, sample_rate } => {
                handle_harmonic(&token, &pcm, sample_rate)
            }
            EngineRequest::ComputeLoudness {
                channels,
                sample_rate,
                hop_sec,
            } => handle_loudness(&token, &channels, sample_rate, hop_sec),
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
            ),
            EngineRequest::ExportWav {
                channels,
                sample_rate,
                bit_depth,
                attenuate_overload,
            } => handle_export_wav(&channels, sample_rate, bit_depth, attenuate_overload),
            EngineRequest::RenderFoaStereo {
                channels,
                yaw_deg,
                pitch_deg,
                roll_deg,
            } => handle_foa_stereo(&channels, yaw_deg, pitch_deg, roll_deg),
            EngineRequest::CancelJob { target_job_id } => {
                let target = self
                    .active_tokens
                    .entry(target_job_id)
                    .or_insert_with(|| CancellationToken::new(target_job_id));
                target.cancel();
                Ok((
                    FrameKind::Command,
                    EngineResponse::Cancelled { target_job_id },
                ))
            }
            EngineRequest::Shutdown => Ok((FrameKind::Command, EngineResponse::ShutdownAck)),
        };
        match outcome {
            Ok(pair) => pair,
            Err(message) => (FrameKind::Error, EngineResponse::Error { message }),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn handle_stft(
        &mut self,
        token: &CancellationToken,
        cache_key: String,
        path: Option<&str>,
        pcm: Option<&[f32]>,
        sample_rate: u32,
        window_size: usize,
        hop_size: usize,
        min_freq_hz: f64,
        max_freq_hz: f64,
        mel_bins: usize,
    ) -> Result<(FrameKind, EngineResponse), String> {
        token.check().map_err(|err| err.to_string())?;
        let key = StftCacheKey {
            cache_key,
            window_size,
            hop_size,
            min_freq_millihz: (min_freq_hz.max(0.0) * 1000.0).round() as u64,
            max_freq_millihz: (max_freq_hz.max(0.0) * 1000.0).round() as u64,
            mel_bins,
        };
        if let Some(cached) = self.tile_cache.get(&key) {
            let mut hit = cached.clone();
            hit.cache_hit = true;
            return Ok((FrameKind::StftTile, EngineResponse::StftReady(hit)));
        }

        let mut cfg = StftConfig::new(window_size, hop_size, f64::from(sample_rate));
        cfg.min_frequency_hz = min_freq_hz;
        cfg.max_frequency_hz = max_freq_hz;
        if mel_bins > 0 {
            cfg.output_mode = StftOutputMode::MelDb {
                num_filters: mel_bins,
                floor_db: -160.0,
            };
        }
        let stft_cancel = CancelToken::new();
        let mut processor = ChunkedStftProcessor::with_cancel(cfg, stft_cancel.clone())
            .map_err(|err| err.to_string())?;

        if let Some(samples) = pcm {
            processor.reserve_samples(samples.len());
            for chunk in samples.chunks(STREAM_CHUNK_FRAMES) {
                if token.is_cancelled() {
                    stft_cancel.cancel();
                }
                processor.push_chunk(chunk).map_err(|err| err.to_string())?;
            }
        } else if let Some(file_path) = path {
            let mut decoder = SymphoniaStreamDecoder::from_path(Path::new(file_path))
                .map_err(|e| e.to_string())?;
            while let Some(chunk) = decoder
                .next_chunk(STREAM_CHUNK_FRAMES)
                .map_err(|e| e.to_string())?
            {
                if token.is_cancelled() {
                    stft_cancel.cancel();
                }
                if let Some(ch0) = chunk.channels.first() {
                    processor.push_chunk(ch0).map_err(|err| err.to_string())?;
                }
            }
        } else {
            return Err("ComputeStft requires either 'pcm' or 'path'".to_string());
        }

        let output = processor.finish().map_err(|err| err.to_string())?;
        let weight = output.values.len() * core::mem::size_of::<f32>();
        let tile = StftTilePayload {
            frame_count: output.frame_count,
            bin_count: output.bin_count,
            cache_hit: false,
            values: output.values,
        };
        self.tile_cache.insert(key, tile.clone(), weight);
        Ok((FrameKind::StftTile, EngineResponse::StftReady(tile)))
    }
}
