use std::f32::consts::PI;
use std::sync::Arc;

use realfft::{ComplexToReal, RealFftPlanner};
use rustfft::num_complex::Complex;

use crate::error::{AnalysisError, AnalysisResult};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PitchEstimate {
    pub pitch_hz: f32,
    pub confidence: f32,
}

#[derive(Debug, Clone, Copy)]
pub struct PitchYinFftConfig {
    pub frame_size: usize,
    pub sample_rate: u32,
    pub min_hz: f32,
    pub max_hz: f32,
    pub threshold: f32,
}

impl PitchYinFftConfig {
    pub fn default_for_rate(sample_rate: u32) -> Self {
        Self {
            frame_size: 2048,
            sample_rate,
            min_hz: 80.0,
            max_hz: 4000.0,
            threshold: 0.15,
        }
    }
}

pub struct PitchYinFft {
    frame_size: usize,
    sample_rate: u32,
    min_hz: f32,
    max_hz: f32,
    threshold: f32,
    min_tau: usize,
    max_tau: usize,
    irfft: Arc<dyn ComplexToReal<f32>>,
    spectrum_buf: Vec<Complex<f32>>,
    autocorr_buf: Vec<f32>,
    irfft_scratch: Vec<Complex<f32>>,
    window_ac_norm: Vec<f32>,
    diff_buf: Vec<f32>,
    cmndf_buf: Vec<f32>,
}

impl PitchYinFft {
    pub fn new(config: PitchYinFftConfig) -> AnalysisResult<Self> {
        if config.sample_rate < 8000 || config.sample_rate > 192_000 {
            return Err(AnalysisError::InvalidSampleRate {
                rate: config.sample_rate,
            });
        }
        if config.frame_size < 64 || !config.frame_size.is_power_of_two() {
            return Err(AnalysisError::InvalidParameter { name: "frame_size" });
        }
        if !config.min_hz.is_finite()
            || !config.max_hz.is_finite()
            || config.min_hz <= 0.0
            || config.max_hz <= config.min_hz
        {
            return Err(AnalysisError::InvalidParameter {
                name: "frequency_bounds",
            });
        }
        let half = config.frame_size / 2;
        let min_tau = ((config.sample_rate as f32 / config.max_hz).floor() as usize).max(2);
        let max_tau = ((config.sample_rate as f32 / config.min_hz).ceil() as usize)
            .min(half.saturating_sub(2));
        if min_tau >= max_tau {
            return Err(AnalysisError::InvalidParameter { name: "tau_bounds" });
        }

        let mut planner = RealFftPlanner::<f32>::new();
        let irfft = planner.plan_fft_inverse(config.frame_size);
        let spectrum_buf = irfft.make_input_vec();
        let autocorr_buf = irfft.make_output_vec();
        let irfft_scratch = irfft.make_scratch_vec();
        let window_ac_norm = compute_hann_autocorr_norm(config.frame_size, max_tau + 2);

        Ok(Self {
            frame_size: config.frame_size,
            sample_rate: config.sample_rate,
            min_hz: config.min_hz,
            max_hz: config.max_hz,
            threshold: config.threshold.clamp(0.01, 0.9),
            min_tau,
            max_tau,
            irfft,
            spectrum_buf,
            autocorr_buf,
            irfft_scratch,
            window_ac_norm,
            diff_buf: vec![0.0; max_tau + 2],
            cmndf_buf: vec![1.0; max_tau + 2],
        })
    }

    pub fn estimate_from_magnitude_spectrum(
        &mut self,
        magnitudes: &[f32],
    ) -> AnalysisResult<PitchEstimate> {
        let expected_bins = self.frame_size / 2 + 1;
        if magnitudes.len() != expected_bins {
            return Err(AnalysisError::InvalidParameter { name: "magnitudes" });
        }

        let mut total_power = 0.0_f64;
        self.spectrum_buf[0] = Complex::new(0.0, 0.0);
        for (dst, &mag) in self.spectrum_buf[1..]
            .iter_mut()
            .zip(magnitudes[1..].iter())
        {
            let p = mag * mag;
            *dst = Complex::new(p, 0.0);
            total_power += f64::from(p);
        }
        if !total_power.is_finite() || total_power <= 1e-10 {
            return Ok(PitchEstimate {
                pitch_hz: 0.0,
                confidence: 0.0,
            });
        }

        self.irfft
            .process_with_scratch(
                &mut self.spectrum_buf,
                &mut self.autocorr_buf,
                &mut self.irfft_scratch,
            )
            .map_err(|_| AnalysisError::FftFailure)?;

        let r0 = self.autocorr_buf[0];
        if !r0.is_finite() || r0 <= 1e-10 {
            return Ok(PitchEstimate {
                pitch_hz: 0.0,
                confidence: 0.0,
            });
        }

        self.compute_cmndf(r0);
        let best_tau = self.select_best_tau();
        let refined_tau = self.parabolic_refine(best_tau);
        let pitch_hz = (f64::from(self.sample_rate) / refined_tau) as f32;
        let cmndf_val = self.cmndf_buf[best_tau];
        let confidence = (1.0 - cmndf_val).clamp(0.0, 1.0);

        if !pitch_hz.is_finite() || pitch_hz < self.min_hz || pitch_hz > self.max_hz {
            return Ok(PitchEstimate {
                pitch_hz: 0.0,
                confidence: 0.0,
            });
        }

        Ok(PitchEstimate {
            pitch_hz,
            confidence,
        })
    }

    fn compute_cmndf(&mut self, r0: f32) {
        self.diff_buf[0] = 0.0;
        self.cmndf_buf[0] = 1.0;
        let limit = self.max_tau + 1;
        let mut running_sum = 0.0_f64;
        for tau in 1..=limit {
            let norm = self.window_ac_norm[tau];
            let r_tau = self.autocorr_buf[tau] / norm;
            let diff = (r0 - r_tau).max(0.0);
            self.diff_buf[tau] = diff;
            running_sum += f64::from(diff);
            self.cmndf_buf[tau] = if running_sum > 1e-12 {
                (f64::from(diff) * (tau as f64) / running_sum) as f32
            } else {
                1.0
            };
        }
    }

    fn select_best_tau(&self) -> usize {
        let mut tau = self.min_tau;
        while tau <= self.max_tau {
            if self.cmndf_buf[tau] < self.threshold {
                while tau < self.max_tau && self.cmndf_buf[tau + 1] < self.cmndf_buf[tau] {
                    tau += 1;
                }
                return tau;
            }
            tau += 1;
        }
        let mut best_tau = self.min_tau;
        let mut best_val = self.cmndf_buf[self.min_tau];
        for (cand, &val) in self
            .cmndf_buf
            .iter()
            .enumerate()
            .take(self.max_tau + 1)
            .skip(self.min_tau + 1)
        {
            if val < best_val {
                best_val = val;
                best_tau = cand;
            }
        }
        best_tau
    }

    fn parabolic_refine(&self, tau: usize) -> f64 {
        if tau <= 1 || tau > self.max_tau {
            return tau as f64;
        }
        let y0 = f64::from(self.cmndf_buf[tau - 1]);
        let y1 = f64::from(self.cmndf_buf[tau]);
        let y2 = f64::from(self.cmndf_buf[tau + 1]);
        let denom = 2.0 * (y0 - 2.0 * y1 + y2);
        if denom.abs() <= 1e-12 {
            return tau as f64;
        }
        let delta = ((y0 - y2) / denom).clamp(-0.5, 0.5);
        (tau as f64) + delta
    }
}

pub fn build_hann_window(size: usize) -> Vec<f32> {
    let denom = size as f32;
    let mut out = Vec::with_capacity(size);
    for i in 0..size {
        let phase = 2.0 * PI * (i as f32) / denom;
        out.push(0.5 * (1.0 - phase.cos()));
    }
    out
}

fn compute_hann_autocorr_norm(frame_size: usize, len: usize) -> Vec<f32> {
    let w = build_hann_window(frame_size);
    let r0: f64 = w.iter().map(|&v| f64::from(v) * f64::from(v)).sum();
    let mut out = vec![1.0_f32; len];
    if r0 <= 0.0 {
        return out;
    }
    for (tau, slot) in out.iter_mut().enumerate().skip(1) {
        let mut acc = 0.0_f64;
        for i in 0..(frame_size - tau) {
            acc += f64::from(w[i]) * f64::from(w[i + tau]);
        }
        *slot = ((acc / r0) as f32).max(0.05);
    }
    out
}
