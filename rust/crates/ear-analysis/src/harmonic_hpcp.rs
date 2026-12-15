use std::cmp::Ordering as CmpOrdering;
use std::f64::consts::PI;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use realfft::{RealFftPlanner, RealToComplex};
use rustfft::num_complex::Complex;

use crate::chunk_framer::{process_slice_in_chunks, ChunkFramer, FramingMode, DEFAULT_CHUNK_SIZE};
use crate::error::{AnalysisError, AnalysisResult};
use crate::yin_fft::build_hann_window;

pub const HPCP_FRAME_SIZE: usize = 4096;
pub const HPCP_BINS: usize = 12;
pub const HPCP_REFERENCE_HZ: f32 = 440.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SpectralPeak {
    pub freq_hz: f32,
    pub magnitude: f32,
}

#[derive(Debug, Clone, Copy)]
pub struct SpectralPeakConfig {
    pub min_hz: f32,
    pub max_hz: f32,
    pub magnitude_threshold: f32,
    pub max_peaks: usize,
}

impl SpectralPeakConfig {
    pub fn for_hpcp(sample_rate: u32) -> Self {
        let nyquist_cap = (sample_rate as f32 * 0.5 - 1.0).max(40.0);
        Self {
            min_hz: 40.0,
            max_hz: 5000.0_f32.min(nyquist_cap),
            magnitude_threshold: 1e-5,
            max_peaks: 100,
        }
    }
}

pub fn extract_spectral_peaks(
    magnitudes: &[f32],
    sample_rate: u32,
    frame_size: usize,
    config: SpectralPeakConfig,
    out_peaks: &mut Vec<SpectralPeak>,
) -> AnalysisResult<()> {
    out_peaks.clear();
    if magnitudes.len() < 3 || frame_size == 0 || sample_rate == 0 {
        return Err(AnalysisError::InvalidParameter { name: "magnitudes" });
    }
    let bin_hz = f64::from(sample_rate) / (frame_size as f64);
    let max_bin = magnitudes.len() - 2;
    let start_bin = ((f64::from(config.min_hz) / bin_hz).floor() as usize).clamp(1, max_bin);
    let end_bin = ((f64::from(config.max_hz) / bin_hz).ceil() as usize).clamp(start_bin, max_bin);

    for bin in start_bin..=end_bin {
        let m0 = magnitudes[bin - 1];
        let m1 = magnitudes[bin];
        let m2 = magnitudes[bin + 1];
        if m1 <= config.magnitude_threshold || m1 <= m0 || m1 < m2 {
            continue;
        }
        let denom = f64::from(m0) - 2.0 * f64::from(m1) + f64::from(m2);
        let delta = if denom.abs() > 1e-12 {
            (0.5 * (f64::from(m0) - f64::from(m2)) / denom).clamp(-0.5, 0.5)
        } else {
            0.0
        };
        let freq_hz = ((bin as f64 + delta) * bin_hz) as f32;
        if freq_hz < config.min_hz || freq_hz > config.max_hz {
            continue;
        }
        let interp_mag = (f64::from(m1) - 0.25 * (f64::from(m0) - f64::from(m2)) * delta) as f32;
        out_peaks.push(SpectralPeak {
            freq_hz,
            magnitude: interp_mag.max(m1),
        });
    }

    if out_peaks.len() > config.max_peaks && config.max_peaks > 0 {
        let keep = config.max_peaks;
        out_peaks.select_nth_unstable_by(keep, |a, b| {
            b.magnitude
                .partial_cmp(&a.magnitude)
                .unwrap_or(CmpOrdering::Equal)
        });
        out_peaks.truncate(keep);
    }

    out_peaks.sort_unstable_by(|a, b| {
        a.freq_hz
            .partial_cmp(&b.freq_hz)
            .unwrap_or(CmpOrdering::Equal)
    });
    Ok(())
}

pub fn compute_hpcp_frame(
    peaks: &[SpectralPeak],
    reference_hz: f32,
    min_hz: f32,
    max_hz: f32,
    out_chroma: &mut [f32; HPCP_BINS],
) {
    let mut accum = [0.0_f64; HPCP_BINS];
    let half_window = 2.0_f64 / 3.0_f64;
    let ref_hz = f64::from(reference_hz.max(1.0));

    for peak in peaks {
        if peak.freq_hz < min_hz || peak.freq_hz > max_hz || peak.magnitude <= 0.0 {
            continue;
        }
        let semi_from_a4 = 12.0 * (f64::from(peak.freq_hz) / ref_hz).log2();
        let chroma_pos = (semi_from_a4 + 9.0).rem_euclid(12.0);
        let energy = f64::from(peak.magnitude) * f64::from(peak.magnitude);
        accumulate_chroma_peak(&mut accum, chroma_pos, energy, half_window);
    }

    let mut max_val = 0.0_f64;
    for &v in &accum {
        if v > max_val {
            max_val = v;
        }
    }
    if max_val <= 0.0 {
        out_chroma.fill(0.0);
        return;
    }
    let inv_max = 1.0 / max_val;
    for (dst, &val) in out_chroma.iter_mut().zip(accum.iter()) {
        *dst = (val * inv_max) as f32;
    }
}

fn accumulate_chroma_peak(
    accum: &mut [f64; HPCP_BINS],
    chroma_pos: f64,
    energy: f64,
    half_window: f64,
) {
    for (bin, slot) in accum.iter_mut().enumerate() {
        let raw_dist = (chroma_pos - (bin as f64)).abs();
        let dist = raw_dist.min(12.0 - raw_dist);
        if dist < half_window {
            let c = (0.5 * PI * dist / half_window).cos();
            *slot += energy * c * c;
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct HpcpConfig {
    pub sample_rate: u32,
    pub frame_size: usize,
    pub hop_sec: f32,
    pub reference_hz: f32,
    pub chunk_size: usize,
}

impl HpcpConfig {
    pub fn default_for_rate(sample_rate: u32) -> Self {
        Self {
            sample_rate,
            frame_size: HPCP_FRAME_SIZE,
            hop_sec: 0.05,
            reference_hz: HPCP_REFERENCE_HZ,
            chunk_size: DEFAULT_CHUNK_SIZE,
        }
    }
}

#[derive(Debug, Clone)]
pub struct HpcpResult {
    pub chroma: Vec<f32>,
    pub time_sec: Vec<f32>,
}

struct HpcpFrameState {
    config: HpcpConfig,
    peak_config: SpectralPeakConfig,
    rfft: Arc<dyn RealToComplex<f32>>,
    hann_window: Vec<f32>,
    fft_in: Vec<f32>,
    fft_out: Vec<Complex<f32>>,
    fft_scratch: Vec<Complex<f32>>,
    magnitudes: Vec<f32>,
    peaks: Vec<SpectralPeak>,
    chroma: Vec<f32>,
    time_sec: Vec<f32>,
}

impl HpcpFrameState {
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

        extract_spectral_peaks(
            &self.magnitudes,
            self.config.sample_rate,
            self.config.frame_size,
            self.peak_config,
            &mut self.peaks,
        )?;

        let mut bins = [0.0_f32; HPCP_BINS];
        compute_hpcp_frame(
            &self.peaks,
            self.config.reference_hz,
            self.peak_config.min_hz,
            self.peak_config.max_hz,
            &mut bins,
        );

        self.time_sec
            .push((center_sample / f64::from(self.config.sample_rate)) as f32);
        self.chroma.extend_from_slice(&bins);
        Ok(())
    }
}

pub struct HpcpAnalyzer {
    framer: ChunkFramer,
    state: HpcpFrameState,
}

impl HpcpAnalyzer {
    pub fn new(config: HpcpConfig) -> AnalysisResult<Self> {
        if config.sample_rate < 8000 || config.sample_rate > 192_000 {
            return Err(AnalysisError::InvalidSampleRate {
                rate: config.sample_rate,
            });
        }
        if config.frame_size < 64 || !config.frame_size.is_power_of_two() {
            return Err(AnalysisError::InvalidParameter { name: "frame_size" });
        }
        if !config.hop_sec.is_finite() || config.hop_sec <= 0.0 {
            return Err(AnalysisError::InvalidParameter { name: "hop_sec" });
        }
        let hop_size =
            ((f64::from(config.hop_sec) * f64::from(config.sample_rate)).round() as usize).max(1);
        let framer = ChunkFramer::new(config.frame_size, hop_size, FramingMode::ZeroCentered)?;

        let mut planner = RealFftPlanner::<f32>::new();
        let rfft = planner.plan_fft_forward(config.frame_size);
        let fft_in = rfft.make_input_vec();
        let fft_out = rfft.make_output_vec();
        let fft_scratch = rfft.make_scratch_vec();
        let bin_count = config.frame_size / 2 + 1;

        Ok(Self {
            framer,
            state: HpcpFrameState {
                config,
                peak_config: SpectralPeakConfig::for_hpcp(config.sample_rate),
                rfft,
                hann_window: build_hann_window(config.frame_size),
                fft_in,
                fft_out,
                fft_scratch,
                magnitudes: vec![0.0; bin_count],
                peaks: Vec::with_capacity(128),
                chroma: Vec::new(),
                time_sec: Vec::new(),
            },
        })
    }

    pub fn reserve_frames(&mut self, frame_count: usize) {
        self.state.time_sec.reserve(frame_count);
        self.state.chroma.reserve(frame_count * HPCP_BINS);
    }

    pub fn push_chunk(&mut self, samples: &[f32], cancel: &AtomicBool) -> AnalysisResult<()> {
        let state = &mut self.state;
        self.framer
            .push_chunk(samples, cancel, |_idx, center_sample, frame| {
                state.process_frame(center_sample, frame)
            })
    }

    pub fn finish(mut self, cancel: &AtomicBool) -> AnalysisResult<HpcpResult> {
        let state = &mut self.state;
        self.framer.finish(cancel, |_idx, center_sample, frame| {
            state.process_frame(center_sample, frame)
        })?;
        Ok(HpcpResult {
            chroma: self.state.chroma,
            time_sec: self.state.time_sec,
        })
    }

    pub fn analyze_slice(
        samples: &[f32],
        config: HpcpConfig,
        cancel: &AtomicBool,
    ) -> AnalysisResult<HpcpResult> {
        let mut analyzer = Self::new(config)?;
        let hop_size = analyzer.framer.hop_size();
        let estimated = samples.len().div_ceil(hop_size);
        analyzer.reserve_frames(estimated);
        let chunk_size = config.chunk_size.max(config.frame_size);
        process_slice_in_chunks(samples, chunk_size, cancel, |chunk| {
            analyzer.push_chunk(chunk, cancel)
        })?;
        analyzer.finish(cancel)
    }
}
