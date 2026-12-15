use std::io::{Seek, SeekFrom, Write};

use crate::error::ExportError;
use crate::gain::{resolve_overload, scan_peak_chunked, validate_planar_slices, OverloadPolicy};

const DEFAULT_CHUNK_FRAMES: usize = 8_192;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WavBitDepth {
    Pcm8,
    Pcm16,
    Pcm24,
    Float32,
}

impl WavBitDepth {
    pub fn from_bits(bits: u16) -> Result<Self, ExportError> {
        match bits {
            8 => Ok(Self::Pcm8),
            16 => Ok(Self::Pcm16),
            24 => Ok(Self::Pcm24),
            32 => Ok(Self::Float32),
            other => Err(ExportError::UnsupportedBitDepth(other)),
        }
    }

    pub fn default_from_source(source_depth: Option<u16>) -> Self {
        match source_depth {
            Some(8) => Self::Pcm8,
            Some(16) => Self::Pcm16,
            Some(24) => Self::Pcm24,
            _ => Self::Float32,
        }
    }

    pub fn bits(self) -> u16 {
        match self {
            Self::Pcm8 => 8,
            Self::Pcm16 => 16,
            Self::Pcm24 => 24,
            Self::Float32 => 32,
        }
    }

    pub fn bytes_per_sample(self) -> usize {
        usize::from(self.bits() / 8)
    }

    pub fn is_float(self) -> bool {
        matches!(self, Self::Float32)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WavSpec {
    pub sample_rate: u32,
    pub channels: u16,
    pub bit_depth: WavBitDepth,
}

impl WavSpec {
    pub fn header_size(self) -> usize {
        if self.bit_depth.is_float() {
            58
        } else {
            44
        }
    }

    fn validate(self) -> Result<(), ExportError> {
        if self.channels == 0 || self.sample_rate == 0 {
            return Err(ExportError::InvalidLayout(
                "WAV sample rate and channels must be positive".to_string(),
            ));
        }
        Ok(())
    }
}

fn build_wav_header(
    spec: WavSpec,
    total_frames: u32,
    data_bytes: u32,
) -> Result<Vec<u8>, ExportError> {
    let is_float = spec.bit_depth.is_float();
    let header_len = spec.header_size();
    let pad = data_bytes & 1;
    let total_file_bytes = (header_len as u64)
        .checked_add(u64::from(data_bytes))
        .and_then(|v| v.checked_add(u64::from(pad)))
        .ok_or(ExportError::RiffSizeOverflow)?;
    let riff_size = u32::try_from(total_file_bytes.saturating_sub(8))
        .map_err(|_| ExportError::RiffSizeOverflow)?;
    let bytes_per_sample = spec.bit_depth.bytes_per_sample() as u32;
    let block_align = spec.channels * (bytes_per_sample as u16);
    let byte_rate = spec.sample_rate.saturating_mul(u32::from(block_align));

    let mut hdr = Vec::with_capacity(header_len);
    hdr.extend_from_slice(b"RIFF");
    hdr.extend_from_slice(&riff_size.to_le_bytes());
    hdr.extend_from_slice(b"WAVE");
    hdr.extend_from_slice(b"fmt ");
    hdr.extend_from_slice(&(if is_float { 18u32 } else { 16u32 }).to_le_bytes());
    hdr.extend_from_slice(&(if is_float { 3u16 } else { 1u16 }).to_le_bytes());
    hdr.extend_from_slice(&spec.channels.to_le_bytes());
    hdr.extend_from_slice(&spec.sample_rate.to_le_bytes());
    hdr.extend_from_slice(&byte_rate.to_le_bytes());
    hdr.extend_from_slice(&block_align.to_le_bytes());
    hdr.extend_from_slice(&spec.bit_depth.bits().to_le_bytes());
    if is_float {
        hdr.extend_from_slice(&0u16.to_le_bytes());
        hdr.extend_from_slice(b"fact");
        hdr.extend_from_slice(&4u32.to_le_bytes());
        hdr.extend_from_slice(&total_frames.to_le_bytes());
    }
    hdr.extend_from_slice(b"data");
    hdr.extend_from_slice(&data_bytes.to_le_bytes());
    Ok(hdr)
}

#[inline]
fn quantize_pcm16(sample: f32, gain: f32) -> i16 {
    let s = (sample * gain).clamp(-1.0, 1.0);
    let scaled = if s < 0.0 {
        f64::from(s) * 32_768.0
    } else {
        f64::from(s) * 32_767.0
    };
    scaled as i16
}

#[inline]
fn quantize_pcm24(sample: f32, gain: f32) -> [u8; 3] {
    let scaled = f64::from(sample * gain) * 8_388_608.0 + 0.5;
    let clamped = scaled.floor().clamp(-8_388_608.0, 8_388_607.0) as i32;
    let bytes = clamped.to_le_bytes();
    [bytes[0], bytes[1], bytes[2]]
}

fn encode_chunk_pcm8(channels: &[&[f32]], start: usize, end: usize, gain: f32, out: &mut Vec<u8>) {
    let ch_count = channels.len();
    let frames = end - start;
    out.resize(frames * ch_count, 0);
    for (f_idx, frame_out) in out.chunks_exact_mut(ch_count).enumerate() {
        let pos = start + f_idx;
        for (ch_idx, dst) in frame_out.iter_mut().enumerate() {
            let scaled = f64::from(channels[ch_idx][pos] * gain);
            *dst = (scaled * 128.0 + 128.5).floor().clamp(0.0, 255.0) as u8;
        }
    }
}

fn encode_chunk_pcm16(channels: &[&[f32]], start: usize, end: usize, gain: f32, out: &mut Vec<u8>) {
    let ch_count = channels.len();
    let frames = end - start;
    out.resize(frames * ch_count * 2, 0);
    if ch_count == 2 {
        let left = &channels[0][start..end];
        let right = &channels[1][start..end];
        let (dst_chunks, _) = out.as_chunks_mut::<4>();
        for ((&l, &r), dst) in left.iter().zip(right.iter()).zip(dst_chunks.iter_mut()) {
            let ql = quantize_pcm16(l, gain).to_le_bytes();
            let qr = quantize_pcm16(r, gain).to_le_bytes();
            *dst = [ql[0], ql[1], qr[0], qr[1]];
        }
        return;
    }
    let stride = ch_count * 2;
    for (f_idx, frame_out) in out.chunks_exact_mut(stride).enumerate() {
        let pos = start + f_idx;
        let (dst_samples, _) = frame_out.as_chunks_mut::<2>();
        for (ch_idx, dst) in dst_samples.iter_mut().enumerate() {
            *dst = quantize_pcm16(channels[ch_idx][pos], gain).to_le_bytes();
        }
    }
}

fn encode_chunk_pcm24(channels: &[&[f32]], start: usize, end: usize, gain: f32, out: &mut Vec<u8>) {
    let ch_count = channels.len();
    let frames = end - start;
    out.resize(frames * ch_count * 3, 0);
    if ch_count == 2 {
        let left = &channels[0][start..end];
        let right = &channels[1][start..end];
        let (dst_chunks, _) = out.as_chunks_mut::<6>();
        for ((&l, &r), dst) in left.iter().zip(right.iter()).zip(dst_chunks.iter_mut()) {
            let ql = quantize_pcm24(l, gain);
            let qr = quantize_pcm24(r, gain);
            *dst = [ql[0], ql[1], ql[2], qr[0], qr[1], qr[2]];
        }
        return;
    }
    let stride = ch_count * 3;
    for (f_idx, frame_out) in out.chunks_exact_mut(stride).enumerate() {
        let pos = start + f_idx;
        let (dst_samples, _) = frame_out.as_chunks_mut::<3>();
        for (ch_idx, dst) in dst_samples.iter_mut().enumerate() {
            *dst = quantize_pcm24(channels[ch_idx][pos], gain);
        }
    }
}

fn encode_chunk_float32(
    channels: &[&[f32]],
    start: usize,
    end: usize,
    gain: f32,
    out: &mut Vec<u8>,
) {
    let ch_count = channels.len();
    let frames = end - start;
    out.resize(frames * ch_count * 4, 0);
    if ch_count == 2 {
        let left = &channels[0][start..end];
        let right = &channels[1][start..end];
        let (dst_chunks, _) = out.as_chunks_mut::<8>();
        for ((&l, &r), dst) in left.iter().zip(right.iter()).zip(dst_chunks.iter_mut()) {
            let bl = (l * gain).to_le_bytes();
            let br = (r * gain).to_le_bytes();
            *dst = [bl[0], bl[1], bl[2], bl[3], br[0], br[1], br[2], br[3]];
        }
        return;
    }
    let stride = ch_count * 4;
    for (f_idx, frame_out) in out.chunks_exact_mut(stride).enumerate() {
        let pos = start + f_idx;
        let (dst_samples, _) = frame_out.as_chunks_mut::<4>();
        for (ch_idx, dst) in dst_samples.iter_mut().enumerate() {
            *dst = (channels[ch_idx][pos] * gain).to_le_bytes();
        }
    }
}

pub struct StreamingWavWriter<W: Write + Seek> {
    writer: W,
    spec: WavSpec,
    chunk_frames: usize,
    scratch: Vec<u8>,
    frames_written: u64,
    data_bytes_written: u64,
    start_pos: u64,
}

impl<W: Write + Seek> StreamingWavWriter<W> {
    pub fn new(writer: W, spec: WavSpec) -> Result<Self, ExportError> {
        Self::with_chunk_frames(writer, spec, DEFAULT_CHUNK_FRAMES)
    }

    pub fn with_chunk_frames(
        mut writer: W,
        spec: WavSpec,
        chunk_frames: usize,
    ) -> Result<Self, ExportError> {
        spec.validate()?;
        let start_pos = writer.stream_position()?;
        let placeholder = build_wav_header(spec, 0, 0)?;
        writer.write_all(&placeholder)?;
        let capped_chunk = chunk_frames.max(256);
        let scratch_cap = capped_chunk
            .saturating_mul(usize::from(spec.channels))
            .saturating_mul(spec.bit_depth.bytes_per_sample());
        Ok(Self {
            writer,
            spec,
            chunk_frames: capped_chunk,
            scratch: Vec::with_capacity(scratch_cap),
            frames_written: 0,
            data_bytes_written: 0,
            start_pos,
        })
    }

    pub fn scratch_capacity_bytes(&self) -> usize {
        self.scratch.capacity()
    }

    pub fn frames_written(&self) -> u64 {
        self.frames_written
    }

    pub fn write_planar_chunk(&mut self, channels: &[&[f32]]) -> Result<(), ExportError> {
        self.write_planar_chunk_with_gain(channels, 1.0)
    }

    pub fn write_planar_chunk_with_gain(
        &mut self,
        channels: &[&[f32]],
        gain: f32,
    ) -> Result<(), ExportError> {
        let total_frames = validate_planar_slices(channels)?;
        if channels.len() != usize::from(self.spec.channels) {
            return Err(ExportError::InvalidLayout(
                "input channel count does not match WAV spec".to_string(),
            ));
        }
        if total_frames == 0 {
            return Ok(());
        }
        let mut offset = 0usize;
        while offset < total_frames {
            let end = (offset + self.chunk_frames).min(total_frames);
            self.scratch.clear();
            match self.spec.bit_depth {
                WavBitDepth::Pcm8 => {
                    encode_chunk_pcm8(channels, offset, end, gain, &mut self.scratch)
                }
                WavBitDepth::Pcm16 => {
                    encode_chunk_pcm16(channels, offset, end, gain, &mut self.scratch)
                }
                WavBitDepth::Pcm24 => {
                    encode_chunk_pcm24(channels, offset, end, gain, &mut self.scratch)
                }
                WavBitDepth::Float32 => {
                    encode_chunk_float32(channels, offset, end, gain, &mut self.scratch)
                }
            }
            self.writer.write_all(&self.scratch)?;
            self.data_bytes_written = self
                .data_bytes_written
                .checked_add(self.scratch.len() as u64)
                .ok_or(ExportError::RiffSizeOverflow)?;
            self.frames_written += (end - offset) as u64;
            offset = end;
        }
        Ok(())
    }

    pub fn finalize(mut self) -> Result<W, ExportError> {
        if (self.data_bytes_written & 1) == 1 {
            self.writer.write_all(&[0u8])?;
        }
        let total_frames_u32 =
            u32::try_from(self.frames_written).map_err(|_| ExportError::RiffSizeOverflow)?;
        let data_bytes_u32 =
            u32::try_from(self.data_bytes_written).map_err(|_| ExportError::RiffSizeOverflow)?;
        let final_header = build_wav_header(self.spec, total_frames_u32, data_bytes_u32)?;
        self.writer.seek(SeekFrom::Start(self.start_pos))?;
        self.writer.write_all(&final_header)?;
        self.writer.seek(SeekFrom::End(0))?;
        self.writer.flush()?;
        Ok(self.writer)
    }
}

pub fn export_planar_wav_streaming<W: Write + Seek>(
    writer: W,
    channels: &[&[f32]],
    sample_rate: u32,
    bit_depth: WavBitDepth,
    overload_policy: OverloadPolicy,
    chunk_frames: usize,
) -> Result<Option<(W, usize)>, ExportError> {
    let scan = scan_peak_chunked(channels, chunk_frames)?;
    let resolution = resolve_overload(scan.peak, bit_depth.is_float(), overload_policy)?;
    if resolution.cancelled {
        return Ok(None);
    }
    let effective_depth = if resolution.promote_float32 {
        WavBitDepth::Float32
    } else {
        bit_depth
    };
    let spec = WavSpec {
        sample_rate,
        channels: channels.len() as u16,
        bit_depth: effective_depth,
    };
    let mut wav = StreamingWavWriter::with_chunk_frames(writer, spec, chunk_frames)?;
    let scratch_bytes = wav.scratch_capacity_bytes();
    wav.write_planar_chunk_with_gain(channels, resolution.gain)?;
    let finished = wav.finalize()?;
    Ok(Some((finished, scratch_bytes)))
}
