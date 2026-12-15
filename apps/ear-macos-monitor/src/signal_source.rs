use std::f64::consts::TAU;
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};

use ear_codecs::{SphereStreamDecoder, SymphoniaStreamDecoder};
use ear_spatial::{FoaChannelOrder, FoaNormalization, FoaStereoProcessor};
use rtrb::{Consumer, Producer, RingBuffer};
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::monitor_dsp::db_to_linear;

#[derive(Debug, Error)]
pub enum SourceError {
    #[error("failed to open audio file: {0}")]
    Io(#[from] std::io::Error),
    #[error("codec error: {0}")]
    Codec(String),
    #[error("seek failed: {0}")]
    Seek(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ActiveSourceKind {
    LiveInput,
    LocalFile,
    Generator,
}

impl ActiveSourceKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::LiveInput => "LIVE INPUT",
            Self::LocalFile => "LOCAL FILE",
            Self::Generator => "SIGNAL GEN",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum GeneratorWaveform {
    Sine1kHz,
    Sine440Hz,
    PhaseInverted1kHz,
    PinkNoise,
}

impl GeneratorWaveform {
    pub const ALL: [Self; 4] = [
        Self::Sine1kHz,
        Self::Sine440Hz,
        Self::PhaseInverted1kHz,
        Self::PinkNoise,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Self::Sine1kHz => "1 kHz Sine",
            Self::Sine440Hz => "440 Hz Sine",
            Self::PhaseInverted1kHz => "1 kHz Phase-Inv",
            Self::PinkNoise => "Pink Noise",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct GeneratorConfig {
    pub waveform: GeneratorWaveform,
    pub level_db: f32,
}

impl Default for GeneratorConfig {
    fn default() -> Self {
        Self {
            waveform: GeneratorWaveform::Sine1kHz,
            level_db: -18.0,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct PinkChannelState {
    b0: f64,
    b1: f64,
    b2: f64,
    b3: f64,
    b4: f64,
    b5: f64,
    b6: f64,
    rng: u64,
}

impl PinkChannelState {
    fn new(seed: u64) -> Self {
        Self {
            b0: 0.0,
            b1: 0.0,
            b2: 0.0,
            b3: 0.0,
            b4: 0.0,
            b5: 0.0,
            b6: 0.0,
            rng: seed.max(1),
        }
    }

    #[inline]
    fn next_white(&mut self) -> f64 {
        let mut x = self.rng;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.rng = x;
        let norm = (x >> 11) as f64 * (1.0 / ((1_u64 << 53) as f64));
        norm * 2.0 - 1.0
    }

    #[inline]
    fn next_pink(&mut self) -> f64 {
        let white = self.next_white();
        self.b0 = 0.99886 * self.b0 + white * 0.0555179;
        self.b1 = 0.99332 * self.b1 + white * 0.0750759;
        self.b2 = 0.96900 * self.b2 + white * 0.1538520;
        self.b3 = 0.86650 * self.b3 + white * 0.3104856;
        self.b4 = 0.55000 * self.b4 + white * 0.5329522;
        self.b5 = -0.7616 * self.b5 - white * 0.0168980;
        let pink =
            self.b0 + self.b1 + self.b2 + self.b3 + self.b4 + self.b5 + self.b6 + white * 0.5362;
        self.b6 = white * 0.115926;
        pink * 0.11
    }
}

pub struct SignalGenerator {
    sample_rate_hz: f64,
    phase: f64,
    config: GeneratorConfig,
    gain_lin: f32,
    pink_l: PinkChannelState,
    pink_r: PinkChannelState,
}

impl SignalGenerator {
    pub fn new(sample_rate_hz: f64, config: GeneratorConfig) -> Self {
        let sr = if sample_rate_hz.is_finite() && sample_rate_hz >= 8000.0 {
            sample_rate_hz
        } else {
            48_000.0
        };
        Self {
            sample_rate_hz: sr,
            phase: 0.0,
            config,
            gain_lin: db_to_linear(config.level_db),
            pink_l: PinkChannelState::new(0x51A7_9E37_79B9_7F4A),
            pink_r: PinkChannelState::new(0x9E37_79B9_7F4A_7C15),
        }
    }

    pub fn set_config(&mut self, config: GeneratorConfig) {
        self.config = config;
        self.gain_lin = db_to_linear(config.level_db.clamp(-60.0, 0.0));
    }

    pub fn config(&self) -> GeneratorConfig {
        self.config
    }

    #[inline]
    pub fn next_frame(&mut self) -> (f32, f32) {
        let gain = self.gain_lin;
        match self.config.waveform {
            GeneratorWaveform::Sine1kHz => {
                let s = (self.phase).sin() as f32 * gain;
                self.advance_phase(1000.0);
                (s, s)
            }
            GeneratorWaveform::Sine440Hz => {
                let s = (self.phase).sin() as f32 * gain;
                self.advance_phase(440.0);
                (s, s)
            }
            GeneratorWaveform::PhaseInverted1kHz => {
                let s = (self.phase).sin() as f32 * gain;
                self.advance_phase(1000.0);
                (s, -s)
            }
            GeneratorWaveform::PinkNoise => {
                let l = (self.pink_l.next_pink() as f32 * gain).clamp(-1.0, 1.0);
                let r = (self.pink_r.next_pink() as f32 * gain).clamp(-1.0, 1.0);
                (l, r)
            }
        }
    }

    #[inline]
    fn advance_phase(&mut self, freq_hz: f64) {
        self.phase += TAU * freq_hz / self.sample_rate_hz;
        if self.phase >= TAU {
            self.phase -= TAU;
        }
    }
}

pub struct StereoRingProducer {
    producer: Producer<f32>,
}

pub struct StereoRingConsumer {
    consumer: Consumer<f32>,
}

pub fn create_stereo_ring(capacity_frames: usize) -> (StereoRingProducer, StereoRingConsumer) {
    let samples = capacity_frames.max(64) * 2;
    let (producer, consumer) = RingBuffer::<f32>::new(samples);
    (
        StereoRingProducer { producer },
        StereoRingConsumer { consumer },
    )
}

impl StereoRingProducer {
    #[inline]
    pub fn push_frame(&mut self, l: f32, r: f32) -> bool {
        if self.producer.slots() < 2 {
            return false;
        }
        let ok_l = self.producer.push(l).is_ok();
        let ok_r = self.producer.push(r).is_ok();
        ok_l && ok_r
    }

    pub fn push_interleaved(&mut self, stereo: &[f32]) -> usize {
        let mut pushed_frames = 0_usize;
        for frame in stereo.as_chunks::<2>().0 {
            if !self.push_frame(frame[0], frame[1]) {
                break;
            }
            pushed_frames += 1;
        }
        pushed_frames
    }

    pub fn available_frames(&self) -> usize {
        self.producer.slots() / 2
    }
}

impl StereoRingConsumer {
    #[inline]
    pub fn pop_frame(&mut self) -> Option<(f32, f32)> {
        if self.consumer.slots() < 2 {
            return None;
        }
        let l = self.consumer.pop().ok()?;
        let r = self.consumer.pop().ok()?;
        Some((l, r))
    }

    pub fn available_frames(&self) -> usize {
        self.consumer.slots() / 2
    }

    pub fn clear(&mut self) {
        while self.consumer.pop().is_ok() {}
    }
}

#[derive(Debug, Clone)]
pub struct FilePlaybackInfo {
    pub path: PathBuf,
    pub display_name: String,
    pub format_label: String,
    pub sample_rate: u32,
    pub channels: u16,
    pub total_frames: Option<u64>,
    pub duration_secs: Option<f64>,
    pub is_foa_capable: bool,
}

enum FileDecoderBackend {
    Symphonia(SymphoniaStreamDecoder),
    Sphere(SphereStreamDecoder<BufReader<File>>),
}

pub struct LocalAudioFileSource {
    backend: FileDecoderBackend,
    info: FilePlaybackInfo,
    position_frames: u64,
    looping: bool,
    foa_processor: Option<FoaStereoProcessor>,
    sphere_scratch: Vec<Vec<f32>>,
}

fn is_sphere_file(path: &Path) -> bool {
    if path
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("sph"))
    {
        return true;
    }
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let mut magic = [0_u8; 8];
    if file.read_exact(&mut magic).is_err() {
        return false;
    }
    &magic == b"NIST_1A\n"
}

impl LocalAudioFileSource {
    pub fn open(path: &Path) -> Result<Self, SourceError> {
        let display_name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("audio")
            .to_string();
        if is_sphere_file(path) {
            let file = File::open(path)?;
            let decoder = SphereStreamDecoder::new(BufReader::new(file))
                .map_err(|err| SourceError::Codec(err.to_string()))?;
            let header = decoder.header();
            let channels = header.channels as u16;
            let info = FilePlaybackInfo {
                path: path.to_path_buf(),
                display_name,
                format_label: format!("SPHERE {}-bit", header.bit_depth),
                sample_rate: header.sample_rate,
                channels,
                total_frames: Some(header.sample_count as u64),
                duration_secs: Some(header.duration_secs()),
                is_foa_capable: channels == 4,
            };
            let foa_processor = if channels == 4 {
                Some(FoaStereoProcessor::new(
                    FoaChannelOrder::Wyzx,
                    FoaNormalization::Sn3d,
                ))
            } else {
                None
            };
            return Ok(Self {
                backend: FileDecoderBackend::Sphere(decoder),
                info,
                position_frames: 0,
                looping: true,
                foa_processor,
                sphere_scratch: Vec::new(),
            });
        }

        let decoder = SymphoniaStreamDecoder::from_path(path)
            .map_err(|err| SourceError::Codec(err.to_string()))?;
        let meta = decoder.metadata().clone();
        let info = FilePlaybackInfo {
            path: path.to_path_buf(),
            display_name,
            format_label: meta.encoding.clone(),
            sample_rate: meta.sample_rate,
            channels: meta.channels,
            total_frames: meta.total_frames,
            duration_secs: meta.duration_secs,
            is_foa_capable: meta.channels == 4,
        };
        let foa_processor = if meta.channels == 4 {
            Some(FoaStereoProcessor::new(
                FoaChannelOrder::Wyzx,
                FoaNormalization::Sn3d,
            ))
        } else {
            None
        };
        Ok(Self {
            backend: FileDecoderBackend::Symphonia(decoder),
            info,
            position_frames: 0,
            looping: true,
            foa_processor,
            sphere_scratch: Vec::new(),
        })
    }

    pub fn info(&self) -> &FilePlaybackInfo {
        &self.info
    }

    pub fn position_frames(&self) -> u64 {
        self.position_frames
    }

    pub fn set_looping(&mut self, looping: bool) {
        self.looping = looping;
    }

    pub fn seek_frame(&mut self, frame: u64) -> Result<(), SourceError> {
        match &mut self.backend {
            FileDecoderBackend::Symphonia(dec) => {
                dec.seek_frame(frame)
                    .map_err(|err| SourceError::Seek(err.to_string()))?;
            }
            FileDecoderBackend::Sphere(dec) => {
                let clamped = (frame as usize).min(dec.header().sample_count);
                dec.seek_frame(clamped)
                    .map_err(|err| SourceError::Seek(err.to_string()))?;
            }
        }
        self.position_frames = frame;
        Ok(())
    }

    pub fn read_stereo_interleaved(
        &mut self,
        max_frames: usize,
        out: &mut Vec<f32>,
    ) -> Result<usize, SourceError> {
        out.clear();
        let frames = self.read_once_into(max_frames, out)?;
        if frames > 0 || !self.looping {
            return Ok(frames);
        }
        self.seek_frame(0)?;
        self.read_once_into(max_frames, out)
    }

    fn read_once_into(
        &mut self,
        max_frames: usize,
        out: &mut Vec<f32>,
    ) -> Result<usize, SourceError> {
        match &mut self.backend {
            FileDecoderBackend::Symphonia(dec) => {
                let Some(chunk) = dec
                    .next_chunk(max_frames)
                    .map_err(|err| SourceError::Codec(err.to_string()))?
                else {
                    return Ok(0);
                };
                self.position_frames += chunk.frames as u64;
                mix_planar_to_stereo(
                    &chunk.channels,
                    chunk.frames,
                    self.foa_processor.as_ref(),
                    out,
                );
                Ok(chunk.frames)
            }
            FileDecoderBackend::Sphere(dec) => {
                let frames = dec
                    .next_chunk_into(max_frames, &mut self.sphere_scratch)
                    .map_err(|err| SourceError::Codec(err.to_string()))?;
                if frames == 0 {
                    return Ok(0);
                }
                self.position_frames += frames as u64;
                mix_planar_to_stereo(
                    &self.sphere_scratch,
                    frames,
                    self.foa_processor.as_ref(),
                    out,
                );
                Ok(frames)
            }
        }
    }
}

fn mix_planar_to_stereo(
    channels: &[Vec<f32>],
    frames: usize,
    foa: Option<&FoaStereoProcessor>,
    out: &mut Vec<f32>,
) {
    out.reserve(frames * 2);
    if channels.is_empty() {
        return;
    }
    if channels.len() == 4 {
        if let Some(processor) = foa {
            let mut l_buf = vec![0.0_f32; frames];
            let mut r_buf = vec![0.0_f32; frames];
            let input = [
                &channels[0][..frames],
                &channels[1][..frames],
                &channels[2][..frames],
                &channels[3][..frames],
            ];
            if processor
                .process_chunk(&input, &mut l_buf, &mut r_buf)
                .is_ok()
            {
                for idx in 0..frames {
                    out.push(l_buf[idx]);
                    out.push(r_buf[idx]);
                }
                return;
            }
        }
    }
    if channels.len() == 1 {
        let ch0 = &channels[0];
        for &sample in ch0.iter().take(frames) {
            out.push(sample);
            out.push(sample);
        }
    } else {
        let ch0 = &channels[0];
        let ch1 = &channels[1];
        for idx in 0..frames {
            out.push(ch0[idx]);
            out.push(ch1[idx]);
        }
    }
}

pub fn resample_stereo_linear(input: &[f32], src_rate: u32, dst_rate: u32, out: &mut Vec<f32>) {
    out.clear();
    let in_frames = input.len() / 2;
    if in_frames == 0 {
        return;
    }
    if src_rate == dst_rate || src_rate == 0 || dst_rate == 0 {
        out.extend_from_slice(&input[..in_frames * 2]);
        return;
    }
    let ratio = f64::from(src_rate) / f64::from(dst_rate);
    let out_frames = ((in_frames as f64) / ratio).round().max(1.0) as usize;
    out.reserve(out_frames * 2);
    let last_idx = in_frames - 1;
    for i in 0..out_frames {
        let pos = (i as f64) * ratio;
        let idx0 = (pos.floor() as usize).min(last_idx);
        let idx1 = (idx0 + 1).min(last_idx);
        let frac = (pos - idx0 as f64) as f32;
        let l = input[idx0 * 2] * (1.0 - frac) + input[idx1 * 2] * frac;
        let r = input[idx0 * 2 + 1] * (1.0 - frac) + input[idx1 * 2 + 1] * frac;
        out.push(l);
        out.push(r);
    }
}

pub fn build_test_wav_bytes(sample_rate: u32, freq_hz: f64, frames: usize) -> Vec<u8> {
    let channels: u16 = 2;
    let bits_per_sample: u16 = 16;
    let byte_rate = sample_rate * u32::from(channels) * u32::from(bits_per_sample / 8);
    let block_align = channels * (bits_per_sample / 8);
    let data_bytes = (frames * usize::from(block_align)) as u32;
    let riff_size = 36 + data_bytes;

    let mut buf = Vec::with_capacity((44 + data_bytes) as usize);
    buf.extend_from_slice(b"RIFF");
    buf.extend_from_slice(&riff_size.to_le_bytes());
    buf.extend_from_slice(b"WAVE");
    buf.extend_from_slice(b"fmt ");
    buf.extend_from_slice(&16_u32.to_le_bytes());
    buf.extend_from_slice(&1_u16.to_le_bytes());
    buf.extend_from_slice(&channels.to_le_bytes());
    buf.extend_from_slice(&sample_rate.to_le_bytes());
    buf.extend_from_slice(&byte_rate.to_le_bytes());
    buf.extend_from_slice(&block_align.to_le_bytes());
    buf.extend_from_slice(&bits_per_sample.to_le_bytes());
    buf.extend_from_slice(b"data");
    buf.extend_from_slice(&data_bytes.to_le_bytes());

    for i in 0..frames {
        let phase = TAU * freq_hz * (i as f64) / f64::from(sample_rate);
        let sample = (phase.sin() * 0.5 * 32_767.0).round() as i16;
        buf.extend_from_slice(&sample.to_le_bytes());
        buf.extend_from_slice(&sample.to_le_bytes());
    }
    buf
}

pub fn build_test_sphere_bytes(sample_rate: u32, freq_hz: f64, frames: usize) -> Vec<u8> {
    let header_size = 1024_usize;
    let mut header = format!(
        "NIST_1A\n   1024\n\
         channel_count -i 2\n\
         sample_count -i {frames}\n\
         sample_rate -i {sample_rate}\n\
         sample_n_bytes -i 2\n\
         sample_byte_format -s2 01\n\
         sample_coding -s3 pcm\n\
         end_head\n"
    )
    .into_bytes();
    header.resize(header_size, b' ');
    let mut bytes = Vec::with_capacity(header_size + frames * 4);
    bytes.extend_from_slice(&header);
    for i in 0..frames {
        let phase = TAU * freq_hz * (i as f64) / f64::from(sample_rate);
        let sample = (phase.sin() * 0.5 * 32_767.0).round() as i16;
        bytes.extend_from_slice(&sample.to_le_bytes());
        bytes.extend_from_slice(&sample.to_le_bytes());
    }
    bytes
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;

    #[test]
    fn generator_phase_inverted_has_exact_negation() {
        let mut gen = SignalGenerator::new(
            48_000.0,
            GeneratorConfig {
                waveform: GeneratorWaveform::PhaseInverted1kHz,
                level_db: -6.0,
            },
        );
        for _ in 0..256 {
            let (l, r) = gen.next_frame();
            assert!((l + r).abs() < 1e-6);
        }
    }

    #[test]
    fn ring_buffer_roundtrip_is_bit_exact() {
        let (mut prod, mut cons) = create_stereo_ring(256);
        for i in 0..128 {
            let l = (i as f32) * 0.005;
            let r = -l;
            assert!(prod.push_frame(l, r));
        }
        assert_eq!(cons.available_frames(), 128);
        for i in 0..128 {
            let popped = cons.pop_frame();
            let expected = (i as f32) * 0.005;
            assert_eq!(popped, Some((expected, -expected)));
        }
        assert_eq!(cons.pop_frame(), None);
    }

    #[test]
    fn symphonia_and_sphere_decoders_decode_test_streams() -> Result<(), Box<dyn std::error::Error>>
    {
        let wav = build_test_wav_bytes(48_000, 1000.0, 2048);
        let mut sym = SymphoniaStreamDecoder::from_bytes(wav, Some("wav"))?;
        let chunk = sym.next_chunk(1024)?;
        assert!(chunk.is_some());
        if let Some(c) = chunk {
            assert_eq!(c.frames, 1024);
            assert_eq!(c.sample_rate, 48_000);
        }

        let sph = build_test_sphere_bytes(48_000, 440.0, 2048);
        let mut sphere_dec = SphereStreamDecoder::new(Cursor::new(sph))?;
        let s_chunk = sphere_dec.next_chunk(1024)?;
        assert!(s_chunk.is_some());
        if let Some(c) = s_chunk {
            assert_eq!(c.frames, 1024);
            assert_eq!(c.sample_rate, 48_000);
        }
        Ok(())
    }
}
