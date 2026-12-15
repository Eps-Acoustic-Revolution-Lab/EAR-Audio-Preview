use std::fs::File;
use std::io::Cursor;
use std::path::Path;

use symphonia::core::audio::{AudioBufferRef, SampleBuffer};
use symphonia::core::codecs::{Decoder, DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::TimeStamp;

use crate::error::CodecError;
use crate::probe::{AudioFormat, AudioMetadata};

#[derive(Debug, Clone)]
pub struct PlanarChunk {
    pub channels: Vec<Vec<f32>>,
    pub frames: usize,
    pub sample_rate: u32,
}

pub struct SymphoniaStreamDecoder {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn Decoder>,
    track_id: u32,
    metadata: AudioMetadata,
    pending: Vec<Vec<f32>>,
    pending_read: usize,
    interleaved_scratch: Option<SampleBuffer<f32>>,
    eof: bool,
}

fn infer_format(ext_hint: Option<&str>, codec_debug: &str) -> AudioFormat {
    let ext = ext_hint
        .unwrap_or("")
        .trim_start_matches('.')
        .to_ascii_lowercase();
    match ext.as_str() {
        "wav" => AudioFormat::Wav,
        "flac" => AudioFormat::Flac,
        "mp3" => AudioFormat::Mp3,
        "m4a" | "mp4" => AudioFormat::M4a,
        "aac" => AudioFormat::Aac,
        "ogg" => AudioFormat::OggVorbis,
        _ => {
            if codec_debug.contains("vorbis") {
                AudioFormat::OggVorbis
            } else if codec_debug.contains("aac") {
                AudioFormat::Aac
            } else if codec_debug.contains("mp3") {
                AudioFormat::Mp3
            } else if codec_debug.contains("flac") {
                AudioFormat::Flac
            } else if codec_debug.contains("pcm") {
                AudioFormat::Wav
            } else {
                AudioFormat::Unknown
            }
        }
    }
}

impl SymphoniaStreamDecoder {
    pub fn from_bytes(bytes: Vec<u8>, ext_hint: Option<&str>) -> Result<Self, CodecError> {
        let file_size = bytes.len() as u64;
        let mss = MediaSourceStream::new(Box::new(Cursor::new(bytes)), Default::default());
        Self::from_media_source(mss, ext_hint, file_size)
    }

    pub fn from_path(path: &Path) -> Result<Self, CodecError> {
        let file = File::open(path)?;
        let file_size = file.metadata()?.len();
        let ext_hint = path.extension().and_then(|s| s.to_str());
        let mss = MediaSourceStream::new(Box::new(file), Default::default());
        Self::from_media_source(mss, ext_hint, file_size)
    }

    fn from_media_source(
        mss: MediaSourceStream,
        ext_hint: Option<&str>,
        file_size: u64,
    ) -> Result<Self, CodecError> {
        let mut hint = Hint::new();
        if let Some(ext) = ext_hint {
            hint.with_extension(ext.trim_start_matches('.'));
        }
        let probed = symphonia::default::get_probe()
            .format(
                &hint,
                mss,
                &FormatOptions {
                    enable_gapless: true,
                    ..FormatOptions::default()
                },
                &MetadataOptions::default(),
            )
            .map_err(|e| CodecError::UnsupportedFormat(e.to_string()))?;
        let format = probed.format;
        let track = format
            .tracks()
            .iter()
            .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
            .ok_or_else(|| CodecError::UnsupportedFormat("No decodable audio track".to_string()))?;
        let track_id = track.id;
        let params = track.codec_params.clone();
        let bit_depth = params.bits_per_sample.map(|b| b as u16);
        let total_frames = params.n_frames;
        let codec_debug = format!("{:?}", params.codec).to_ascii_lowercase();
        let audio_format = infer_format(ext_hint, &codec_debug);
        let decoder = symphonia::default::get_codecs()
            .make(&params, &DecoderOptions::default())
            .map_err(|e| CodecError::UnsupportedFormat(e.to_string()))?;
        let initial_sr = params.sample_rate.unwrap_or(0);
        let initial_ch = params
            .channels
            .map(|c| c.count() as u16)
            .or_else(|| {
                params
                    .channel_layout
                    .map(|l| l.into_channels().count() as u16)
            })
            .unwrap_or(0);
        let duration_secs = if initial_sr > 0 {
            total_frames.map(|f| f as f64 / f64::from(initial_sr))
        } else {
            None
        };
        let metadata = AudioMetadata {
            format: audio_format,
            sample_rate: initial_sr,
            channels: initial_ch,
            bit_depth,
            total_frames,
            duration_secs,
            encoding: format!("{audio_format:?}").to_ascii_uppercase(),
            file_size,
        };
        let mut stream = Self {
            format,
            decoder,
            track_id,
            metadata,
            pending: vec![Vec::new(); usize::from(initial_ch)],
            pending_read: 0,
            interleaved_scratch: None,
            eof: false,
        };
        if stream.metadata.sample_rate == 0 || stream.metadata.channels == 0 {
            stream.decode_next_packet()?;
            if stream.metadata.sample_rate == 0 || stream.metadata.channels == 0 {
                return Err(CodecError::InvalidHeader(
                    "Unable to determine stream sample rate or channels".to_string(),
                ));
            }
            stream.metadata.duration_secs = stream
                .metadata
                .total_frames
                .map(|f| f as f64 / f64::from(stream.metadata.sample_rate));
        }
        Ok(stream)
    }

    pub fn metadata(&self) -> &AudioMetadata {
        &self.metadata
    }

    pub fn seek_frame(&mut self, frame: u64) -> Result<(), CodecError> {
        let seeked = self
            .format
            .seek(
                SeekMode::Accurate,
                SeekTo::TimeStamp {
                    ts: frame as TimeStamp,
                    track_id: self.track_id,
                },
            )
            .map_err(|e| CodecError::SeekFailed(e.to_string()))?;
        self.decoder.reset();
        for ch in self.pending.iter_mut() {
            ch.clear();
        }
        self.pending_read = 0;
        self.eof = false;
        let to_discard = seeked.required_ts.saturating_sub(seeked.actual_ts) as usize;
        if to_discard > 0 {
            self.discard_frames(to_discard)?;
        }
        Ok(())
    }

    fn discard_frames(&mut self, mut remaining: usize) -> Result<(), CodecError> {
        while remaining > 0 && !self.eof {
            if self.pending_frames() == 0 && !self.decode_next_packet()? {
                break;
            }
            let drop_now = remaining.min(self.pending_frames());
            self.pending_read += drop_now;
            remaining -= drop_now;
            if self.pending_read >= 8192 || self.pending_frames() == 0 {
                self.compact_pending();
            }
        }
        Ok(())
    }

    fn pending_frames(&self) -> usize {
        self.pending
            .first()
            .map_or(0, |ch| ch.len().saturating_sub(self.pending_read))
    }

    fn compact_pending(&mut self) {
        if self.pending_read == 0 {
            return;
        }
        for ch in self.pending.iter_mut() {
            if self.pending_read >= ch.len() {
                ch.clear();
            } else {
                ch.drain(0..self.pending_read);
            }
        }
        self.pending_read = 0;
    }

    fn append_decoded_buffer(
        metadata: &mut AudioMetadata,
        pending: &mut Vec<Vec<f32>>,
        interleaved_scratch: &mut Option<SampleBuffer<f32>>,
        decoded: AudioBufferRef<'_>,
    ) -> Result<(), CodecError> {
        let frames = decoded.frames();
        if frames == 0 {
            return Ok(());
        }
        let spec = *decoded.spec();
        let ch_count = spec.channels.count();
        if metadata.sample_rate == 0 {
            metadata.sample_rate = spec.rate;
        }
        if pending.is_empty() {
            metadata.channels = ch_count as u16;
            *pending = vec![Vec::new(); ch_count];
        } else if ch_count != pending.len() {
            return Err(CodecError::DimensionMismatch(
                "Decoded channel count changed mid-stream".to_string(),
            ));
        }
        let need_new_buf = interleaved_scratch
            .as_ref()
            .is_none_or(|sb| sb.capacity() < frames * ch_count);
        if need_new_buf {
            *interleaved_scratch = Some(SampleBuffer::<f32>::new(frames as u64, spec));
        }
        let Some(sample_buf) = interleaved_scratch.as_mut() else {
            return Ok(());
        };
        sample_buf.copy_interleaved_ref(decoded);
        let interleaved = sample_buf.samples();
        let mut idx = 0usize;
        for _ in 0..frames {
            for ch in pending.iter_mut() {
                ch.push(interleaved[idx]);
                idx += 1;
            }
        }
        Ok(())
    }

    fn decode_next_packet(&mut self) -> Result<bool, CodecError> {
        loop {
            let packet = match self.format.next_packet() {
                Ok(pkt) => pkt,
                Err(SymphoniaError::IoError(err))
                    if err.kind() == std::io::ErrorKind::UnexpectedEof =>
                {
                    self.eof = true;
                    return Ok(false);
                }
                Err(SymphoniaError::ResetRequired) => {
                    self.decoder.reset();
                    continue;
                }
                Err(err) => return Err(CodecError::DecodeFailed(err.to_string())),
            };
            if packet.track_id() != self.track_id {
                continue;
            }
            match self.decoder.decode(&packet) {
                Ok(decoded) => {
                    Self::append_decoded_buffer(
                        &mut self.metadata,
                        &mut self.pending,
                        &mut self.interleaved_scratch,
                        decoded,
                    )?;
                    return Ok(true);
                }
                Err(SymphoniaError::DecodeError(_)) => continue,
                Err(SymphoniaError::IoError(err))
                    if err.kind() == std::io::ErrorKind::UnexpectedEof =>
                {
                    self.eof = true;
                    return Ok(false);
                }
                Err(err) => return Err(CodecError::DecodeFailed(err.to_string())),
            }
        }
    }

    pub fn next_chunk(&mut self, max_frames: usize) -> Result<Option<PlanarChunk>, CodecError> {
        if max_frames == 0 {
            return Ok(None);
        }
        while !self.eof && self.pending_frames() < max_frames {
            if !self.decode_next_packet()? {
                break;
            }
        }
        let available = self.pending_frames();
        if available == 0 {
            return Ok(None);
        }
        let take = available.min(max_frames);
        let start = self.pending_read;
        let end = start + take;
        let mut channels = Vec::with_capacity(self.pending.len());
        for ch in &self.pending {
            channels.push(ch[start..end].to_vec());
        }
        self.pending_read = end;
        if self.pending_read >= 8192 || self.pending_frames() == 0 {
            self.compact_pending();
        }
        Ok(Some(PlanarChunk {
            channels,
            frames: take,
            sample_rate: self.metadata.sample_rate,
        }))
    }

    pub fn decode_all(&mut self, chunk_frames: usize) -> Result<PlanarChunk, CodecError> {
        let step = chunk_frames.max(1024);
        let ch_count = usize::from(self.metadata.channels);
        let mut out = vec![Vec::new(); ch_count];
        let mut total = 0usize;
        while let Some(chunk) = self.next_chunk(step)? {
            for (dst, src) in out.iter_mut().zip(chunk.channels.iter()) {
                dst.extend_from_slice(src);
            }
            total += chunk.frames;
        }
        Ok(PlanarChunk {
            channels: out,
            frames: total,
            sample_rate: self.metadata.sample_rate,
        })
    }
}
