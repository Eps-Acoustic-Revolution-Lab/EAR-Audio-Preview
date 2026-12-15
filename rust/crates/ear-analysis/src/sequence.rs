use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use realfft::{RealFftPlanner, RealToComplex};
use rustfft::num_complex::Complex;

use crate::chunk_framer::{process_slice_in_chunks, ChunkFramer, FramingMode, DEFAULT_CHUNK_SIZE};
use crate::error::{AnalysisError, AnalysisResult};
use crate::onset_flux::OnsetFlux;
use crate::yin_fft::{build_hann_window, PitchYinFft, PitchYinFftConfig};

pub const SEQUENCE_FRAME_SIZE: usize = 2048;
pub const SEQUENCE_F0_MIN_HZ: f32 = 80.0;
pub const SEQUENCE_F0_MAX_HZ: f32 = 4000.0;
pub const SEQUENCE_F0_CONFIDENCE_THRESHOLD: f32 = 0.5;

#[derive(Debug, Clone, Copy)]
pub struct SequenceConfig {
    pub sample_rate: u32,
    pub hop_sec: f32,
    pub frame_size: usize,
    pub f0_min_hz: f32,
    pub f0_max_hz: f32,
    pub confidence_threshold: f32,
    pub chunk_size: usize,
}

impl SequenceConfig {
    pub fn for_duration(duration_sec: f64, sample_rate: u32) -> Self {
        let hop_sec = compute_adaptive_sequence_hop_sec(duration_sec, sample_rate) as f32;
        Self {
            sample_rate,
            hop_sec,
            frame_size: SEQUENCE_FRAME_SIZE,
            f0_min_hz: SEQUENCE_F0_MIN_HZ,
            f0_max_hz: SEQUENCE_F0_MAX_HZ,
            confidence_threshold: SEQUENCE_F0_CONFIDENCE_THRESHOLD,
            chunk_size: DEFAULT_CHUNK_SIZE,
        }
    }

    pub fn with_hop_sec(sample_rate: u32, hop_sec: f32) -> Self {
        Self {
            sample_rate,
            hop_sec,
            frame_size: SEQUENCE_FRAME_SIZE,
            f0_min_hz: SEQUENCE_F0_MIN_HZ,
            f0_max_hz: SEQUENCE_F0_MAX_HZ,
            confidence_threshold: SEQUENCE_F0_CONFIDENCE_THRESHOLD,
            chunk_size: DEFAULT_CHUNK_SIZE,
        }
    }
}

#[derive(Debug, Clone)]
pub struct SequenceFeatureProfile {
    pub time_sec: Vec<f32>,
    pub f0_hz: Vec<f32>,
    pub f0_confidence: Vec<f32>,
    pub onset_flux: Vec<f32>,
    pub sample_rate: u32,
    pub hop_sec: f32,
}

pub fn compute_adaptive_sequence_hop_sec(duration_sec: f64, sample_rate: u32) -> f64 {
    let target_points_min = 300.0_f64;
    let target_points_max = 7200.0_f64;
    let points_per_sec = 60.0_f64;

    let safe_duration = duration_sec.max(0.01);
    let target_points = (safe_duration * points_per_sec)
        .round()
        .clamp(target_points_min, target_points_max);

    let min_hop_samples = 256.0_f64;
    let min_hop_sec = min_hop_samples / f64::from(sample_rate.max(1));

    (safe_duration / target_points).max(min_hop_sec)
}

struct SequenceFrameState {
    config: SequenceConfig,
    rfft: Arc<dyn RealToComplex<f32>>,
    hann_window: Vec<f32>,
    fft_in: Vec<f32>,
    fft_out: Vec<Complex<f32>>,
    fft_scratch: Vec<Complex<f32>>,
    magnitudes: Vec<f32>,
    pitch: PitchYinFft,
    flux: OnsetFlux,
    time_sec: Vec<f32>,
    f0_hz: Vec<f32>,
    f0_confidence: Vec<f32>,
    onset_flux: Vec<f32>,
}

impl SequenceFrameState {
    fn process_frame(&mut self, center_sample: f64, frame: &[f32]) -> AnalysisResult<()> {
        let inv_n = 1.0_f32 / (self.config.frame_size as f32);
        for ((dst, &sample), &w) in self
            .fft_in
            .iter_mut()
            .zip(frame.iter())
            .zip(self.hann_window.iter())
        {
            *dst = sample * w;
        }
        self.rfft
            .process_with_scratch(&mut self.fft_in, &mut self.fft_out, &mut self.fft_scratch)
            .map_err(|_| AnalysisError::FftFailure)?;

        for (dst, c) in self.magnitudes.iter_mut().zip(self.fft_out.iter()) {
            *dst = c.norm() * inv_n;
        }

        let estimate = self
            .pitch
            .estimate_from_magnitude_spectrum(&self.magnitudes)?;
        let flux_val = self.flux.process_spectrum(&self.magnitudes)?;

        self.time_sec
            .push((center_sample / f64::from(self.config.sample_rate)) as f32);
        self.f0_confidence.push(estimate.confidence);
        if estimate.pitch_hz.is_finite()
            && estimate.pitch_hz > 0.0
            && estimate.confidence.is_finite()
            && estimate.confidence >= self.config.confidence_threshold
        {
            self.f0_hz.push(estimate.pitch_hz);
        } else {
            self.f0_hz.push(f32::NAN);
        }
        self.onset_flux.push(flux_val);
        Ok(())
    }
}

pub struct SequenceFeatureAnalyzer {
    framer: ChunkFramer,
    state: SequenceFrameState,
}

impl SequenceFeatureAnalyzer {
    pub fn new(config: SequenceConfig) -> AnalysisResult<Self> {
        if config.sample_rate < 8000 || config.sample_rate > 192_000 {
            return Err(AnalysisError::InvalidSampleRate {
                rate: config.sample_rate,
            });
        }
        if !config.hop_sec.is_finite() || config.hop_sec <= 0.0 {
            return Err(AnalysisError::InvalidParameter { name: "hop_sec" });
        }
        if config.frame_size < 64 || !config.frame_size.is_power_of_two() {
            return Err(AnalysisError::InvalidParameter { name: "frame_size" });
        }
        let hop_size =
            ((f64::from(config.hop_sec) * f64::from(config.sample_rate)).round() as usize).max(1);
        let framer = ChunkFramer::new(config.frame_size, hop_size, FramingMode::ValidOnly)?;

        let mut planner = RealFftPlanner::<f32>::new();
        let rfft = planner.plan_fft_forward(config.frame_size);
        let fft_in = rfft.make_input_vec();
        let fft_out = rfft.make_output_vec();
        let fft_scratch = rfft.make_scratch_vec();
        let bin_count = config.frame_size / 2 + 1;

        let pitch = PitchYinFft::new(PitchYinFftConfig {
            frame_size: config.frame_size,
            sample_rate: config.sample_rate,
            min_hz: config.f0_min_hz,
            max_hz: config.f0_max_hz,
            threshold: 0.15,
        })?;
        let flux = OnsetFlux::new(bin_count)?;

        Ok(Self {
            framer,
            state: SequenceFrameState {
                config,
                rfft,
                hann_window: build_hann_window(config.frame_size),
                fft_in,
                fft_out,
                fft_scratch,
                magnitudes: vec![0.0; bin_count],
                pitch,
                flux,
                time_sec: Vec::new(),
                f0_hz: Vec::new(),
                f0_confidence: Vec::new(),
                onset_flux: Vec::new(),
            },
        })
    }

    pub fn reserve_frames(&mut self, frame_count: usize) {
        self.state.time_sec.reserve(frame_count);
        self.state.f0_hz.reserve(frame_count);
        self.state.f0_confidence.reserve(frame_count);
        self.state.onset_flux.reserve(frame_count);
    }

    pub fn push_chunk(&mut self, samples: &[f32], cancel: &AtomicBool) -> AnalysisResult<()> {
        let state = &mut self.state;
        self.framer
            .push_chunk(samples, cancel, |_idx, center_sample, frame| {
                state.process_frame(center_sample, frame)
            })
    }

    pub fn finish(self) -> SequenceFeatureProfile {
        SequenceFeatureProfile {
            time_sec: self.state.time_sec,
            f0_hz: self.state.f0_hz,
            f0_confidence: self.state.f0_confidence,
            onset_flux: self.state.onset_flux,
            sample_rate: self.state.config.sample_rate,
            hop_sec: self.state.config.hop_sec,
        }
    }

    pub fn analyze_slice(
        samples: &[f32],
        config: SequenceConfig,
        cancel: &AtomicBool,
    ) -> AnalysisResult<SequenceFeatureProfile> {
        let mut analyzer = Self::new(config)?;
        let hop_size = analyzer.framer.hop_size();
        if samples.len() >= config.frame_size {
            let estimated = (samples.len() - config.frame_size) / hop_size + 1;
            analyzer.reserve_frames(estimated);
        }
        let chunk_size = config.chunk_size.max(config.frame_size);
        process_slice_in_chunks(samples, chunk_size, cancel, |chunk| {
            analyzer.push_chunk(chunk, cancel)
        })?;
        Ok(analyzer.finish())
    }
}
