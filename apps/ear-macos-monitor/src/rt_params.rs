use ear_dsp::fft::Complex32;
use ear_dsp::weighting::WeightingKind;
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::audio_engine::{AudioMonitorEngine, RtCommand};
use crate::autoeq::HeadphoneEqProfile;
use crate::monitor_dsp::{
    DspChainError, PreparedEqProfile, DEFAULT_BAND_EDGES_HZ, MONITOR_BAND_COUNT,
};
use crate::parity_ballistics::{LIVE_RELEASE_DBPS_DEFAULT, POLAR_BIN_COUNT};
use crate::settings_store::{AppSettings, HeadphoneEqPersistedState};

pub const FFT_SIZE: usize = 2048;
pub const ALLOWED_FFT_SIZES: [usize; 4] = [1024, 2048, 4096, 8192];
pub const SPECTRUM_BANDS: usize = 96;
pub const PHASE_BANDS: usize = 32;
pub const PHASE_CORR_CURVE_POINTS: usize = 128;
pub const POLAR_LEVEL_BINS: usize = POLAR_BIN_COUNT;
pub const GONIOMETER_POINTS: usize = 2048;
pub const LOUDNESS_HISTORY_LEN: usize = 180;
pub const PEAK_HOLD_SECONDS: f32 = 2.0;

#[derive(Debug, Error)]
pub enum MeteringError {
    #[error("ebur128 initialization error: {0}")]
    Loudness(String),
    #[error("fft initialization error: {0}")]
    Fft(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum MeterChannelMode {
    Lr,
    Ms,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum GoniometerMode {
    PolarSample,
    PolarLevel,
    Lissajous,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct MeteringConfig {
    pub fft_size: usize,
    pub tilt_db_per_oct: f32,
    pub weighting: WeightingKind,
    pub spectrum_release_db_per_sec: f32,
    pub spectrum_peak_hold_sec: f32,
    pub spectrum_smoothing: bool,
    pub level_release_db_per_sec: f32,
    pub level_peak_hold_sec: f32,
    pub polar_release_db_per_sec: f32,
    pub polar_gate_floor_ratio: f32,
    pub band_edges_hz: [f64; MONITOR_BAND_COUNT + 1],
}

impl Default for MeteringConfig {
    fn default() -> Self {
        Self {
            fft_size: FFT_SIZE,
            tilt_db_per_oct: 3.0,
            weighting: WeightingKind::Z,
            spectrum_release_db_per_sec: LIVE_RELEASE_DBPS_DEFAULT as f32,
            spectrum_peak_hold_sec: 1.6,
            spectrum_smoothing: true,
            level_release_db_per_sec: LIVE_RELEASE_DBPS_DEFAULT as f32,
            level_peak_hold_sec: PEAK_HOLD_SECONDS,
            polar_release_db_per_sec: LIVE_RELEASE_DBPS_DEFAULT as f32,
            polar_gate_floor_ratio: 0.28,
            band_edges_hz: DEFAULT_BAND_EDGES_HZ,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ChannelMeterReading {
    pub peak_db: f32,
    pub rms_db: f32,
    pub peak_hold_db: f32,
    pub clipped: bool,
}

impl Default for ChannelMeterReading {
    fn default() -> Self {
        Self {
            peak_db: -120.0,
            rms_db: -120.0,
            peak_hold_db: -120.0,
            clipped: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct LoudnessReading {
    pub momentary_lufs: f32,
    pub short_term_lufs: f32,
    pub integrated_lufs: f32,
    pub lra_lu: f32,
    pub true_peak_l_dbtp: f32,
    pub true_peak_r_dbtp: f32,
    pub true_peak_max_dbtp: f32,
    pub plr_lu: f32,
}

impl Default for LoudnessReading {
    fn default() -> Self {
        Self {
            momentary_lufs: -70.0,
            short_term_lufs: -70.0,
            integrated_lufs: -70.0,
            lra_lu: 0.0,
            true_peak_l_dbtp: -120.0,
            true_peak_r_dbtp: -120.0,
            true_peak_max_dbtp: -120.0,
            plr_lu: 0.0,
        }
    }
}

#[derive(Debug, Clone)]
pub struct TelemetrySnapshot {
    pub lr_meters: [ChannelMeterReading; 2],
    pub ms_meters: [ChannelMeterReading; 2],
    pub loudness: LoudnessReading,
    pub loudness_history_m: Vec<f32>,
    pub loudness_history_s: Vec<f32>,
    pub spectrum_freqs_hz: [f32; SPECTRUM_BANDS],
    pub spectrum_db: [f32; SPECTRUM_BANDS],
    pub spectrum_peak_db: [f32; SPECTRUM_BANDS],
    pub spectrum_peak_display_db: [f32; SPECTRUM_BANDS],
    pub phase_band_freqs_hz: [f32; PHASE_BANDS],
    pub phase_band_corr: [f32; PHASE_BANDS],
    pub phase_corr_freqs_hz: Vec<f32>,
    pub phase_corr_curve: Vec<f32>,
    pub phase_corr_valid: Vec<bool>,
    pub broadband_correlation: f32,
    pub goniometer_points: Vec<(f32, f32)>,
    pub polar_level_rms: [f32; POLAR_LEVEL_BINS],
    pub polar_level_peak: [f32; POLAR_LEVEL_BINS],
    pub polar_level_display_scale: f32,
    pub band_envelopes: [f32; MONITOR_BAND_COUNT],
    pub stage_env_l: f32,
    pub stage_env_r: f32,
    pub stage_env_m: f32,
    pub stage_env_s: f32,
    pub limiter_gr_db: f32,
    pub total_frames_processed: u64,
}

impl TelemetrySnapshot {
    pub fn empty_with_capacity() -> Self {
        Self {
            lr_meters: [ChannelMeterReading::default(); 2],
            ms_meters: [ChannelMeterReading::default(); 2],
            loudness: LoudnessReading::default(),
            loudness_history_m: Vec::with_capacity(LOUDNESS_HISTORY_LEN),
            loudness_history_s: Vec::with_capacity(LOUDNESS_HISTORY_LEN),
            spectrum_freqs_hz: [0.0; SPECTRUM_BANDS],
            spectrum_db: [-120.0; SPECTRUM_BANDS],
            spectrum_peak_db: [-120.0; SPECTRUM_BANDS],
            spectrum_peak_display_db: [-120.0; SPECTRUM_BANDS],
            phase_band_freqs_hz: [0.0; PHASE_BANDS],
            phase_band_corr: [0.0; PHASE_BANDS],
            phase_corr_freqs_hz: Vec::with_capacity(PHASE_CORR_CURVE_POINTS),
            phase_corr_curve: Vec::with_capacity(PHASE_CORR_CURVE_POINTS),
            phase_corr_valid: Vec::with_capacity(PHASE_CORR_CURVE_POINTS),
            broadband_correlation: 0.0,
            goniometer_points: Vec::with_capacity(GONIOMETER_POINTS),
            polar_level_rms: [0.0; POLAR_LEVEL_BINS],
            polar_level_peak: [0.0; POLAR_LEVEL_BINS],
            polar_level_display_scale: 0.0,
            band_envelopes: [0.0; MONITOR_BAND_COUNT],
            stage_env_l: 0.0,
            stage_env_r: 0.0,
            stage_env_m: 0.0,
            stage_env_s: 0.0,
            limiter_gr_db: 0.0,
            total_frames_processed: 0,
        }
    }
}

#[inline]
pub(crate) fn stereo_bin_power(spec_l: &[Complex32], spec_r: &[Complex32], k: usize) -> f32 {
    let pl = spec_l[k].re * spec_l[k].re + spec_l[k].im * spec_l[k].im;
    let pr = spec_r[k].re * spec_r[k].re + spec_r[k].im * spec_r[k].im;
    0.5 * (pl + pr)
}

pub(crate) fn stereo_band_peak_power_range(
    spec_l: &[Complex32],
    spec_r: &[Complex32],
    center_bin: f32,
    lo_bin: usize,
    hi_bin: usize,
) -> f32 {
    let max_idx = spec_l.len().saturating_sub(1);
    if max_idx == 0 {
        return 0.0;
    }
    if lo_bin == hi_bin {
        let b0 = (center_bin.floor() as usize).min(max_idx);
        let b1 = (b0 + 1).min(max_idx);
        let frac = (center_bin - (b0 as f32)).clamp(0.0, 1.0);
        let p0 = stereo_bin_power(spec_l, spec_r, b0);
        let p1 = stereo_bin_power(spec_l, spec_r, b1);
        return p0 * (1.0 - frac) + p1 * frac;
    }
    let mut peak = 0.0_f32;
    let end = hi_bin.min(max_idx);
    for k in lo_bin..=end {
        peak = peak.max(stereo_bin_power(spec_l, spec_r, k));
    }
    peak
}

pub(crate) fn compute_band_phase_corr(
    spec_l: &[Complex32],
    spec_r: &[Complex32],
    lo_bin: usize,
    hi_bin: usize,
) -> f32 {
    let mut cross_re = 0.0_f64;
    let mut pow_l = 0.0_f64;
    let mut pow_r = 0.0_f64;
    for k in lo_bin..=hi_bin.min(spec_l.len().saturating_sub(1)) {
        let xl = spec_l[k];
        let xr = spec_r[k];
        cross_re += f64::from(xl.re) * f64::from(xr.re) + f64::from(xl.im) * f64::from(xr.im);
        pow_l += f64::from(xl.re) * f64::from(xl.re) + f64::from(xl.im) * f64::from(xl.im);
        pow_r += f64::from(xr.re) * f64::from(xr.re) + f64::from(xr.im) * f64::from(xr.im);
    }
    let denom = (pow_l * pow_r).sqrt();
    if denom > 1e-12 {
        (cross_re / denom).clamp(-1.0, 1.0) as f32
    } else {
        0.0
    }
}

pub const STAGE_ENV_DB_FLOOR: f32 = -54.0;
pub const STAGE_ENV_DB_RANGE: f32 = 48.0;
pub const STAGE_ENV_ATTACK_SEC: f32 = 0.032;
pub const STAGE_ENV_RELEASE_SEC: f32 = 0.135;

pub fn rms_to_stage_env(rms: f32) -> f32 {
    if !rms.is_finite() || rms <= 1e-6 {
        return 0.0;
    }
    let db = 20.0 * rms.log10();
    ((db - STAGE_ENV_DB_FLOOR) / STAGE_ENV_DB_RANGE).clamp(0.0, 1.0)
}

pub fn step_stage_env(current: f32, target: f32, dt_sec: f32) -> f32 {
    let dt = if dt_sec.is_finite() {
        dt_sec.clamp(0.0, 10.0)
    } else {
        0.0
    };
    if dt <= 0.0 {
        return current.clamp(0.0, 1.0);
    }
    let clean_target = if target.is_finite() {
        target.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let tau = if clean_target > current {
        STAGE_ENV_ATTACK_SEC
    } else {
        STAGE_ENV_RELEASE_SEC
    };
    let alpha = (1.0 - (-dt / tau).exp()).clamp(0.0, 1.0);
    let next = current + (clean_target - current) * alpha;
    if next < 1e-6 && clean_target <= 0.0 {
        0.0
    } else {
        next.clamp(0.0, 1.0)
    }
}

pub(crate) fn step_five_band_envelopes(
    freqs_hz: &[f32; SPECTRUM_BANDS],
    spectrum_db: &[f32; SPECTRUM_BANDS],
    edges: &[f64; MONITOR_BAND_COUNT + 1],
    dt: f32,
    envelopes: &mut [f32; MONITOR_BAND_COUNT],
) {
    let mut band_peak_db = [-110.0_f32; MONITOR_BAND_COUNT];
    for idx in 0..SPECTRUM_BANDS {
        let hz = f64::from(freqs_hz[idx]);
        let db = spectrum_db[idx];
        for b in 0..MONITOR_BAND_COUNT {
            let lo = edges[b];
            let hi = edges[b + 1];
            let in_band = if b + 1 == MONITOR_BAND_COUNT {
                hz >= lo && hz <= hi * 1.05
            } else {
                hz >= lo && hz < hi
            };
            if in_band && db > band_peak_db[b] {
                band_peak_db[b] = db;
            }
        }
    }
    for b in 0..MONITOR_BAND_COUNT {
        let norm = ((band_peak_db[b] + 82.0) / 74.0).clamp(0.0, 1.0);
        let tau = if norm > envelopes[b] {
            0.026_f32
        } else {
            0.12_f32
        };
        let alpha = (1.0 - (-dt / tau).exp()).clamp(0.0, 1.0);
        envelopes[b] += alpha * (norm - envelopes[b]);
    }
}

impl AudioMonitorEngine {
    pub fn fft_size(&self) -> usize {
        self.metering.fft_size()
    }

    pub fn set_fft_size(&mut self, fft_size: usize) -> Result<(), MeteringError> {
        self.metering.set_fft_size(fft_size)
    }

    pub fn metering_config(&self) -> MeteringConfig {
        self.metering.config()
    }

    pub fn set_metering_config(&mut self, cfg: &MeteringConfig) -> Result<(), MeteringError> {
        self.metering.apply_config(cfg)
    }

    pub fn set_band_edges_hz(&mut self, edges: [f64; 6]) {
        self.metering.set_band_edges_hz(edges);
        self.send_command(RtCommand::SetBandEdges(edges));
    }

    pub fn apply_app_settings(&mut self, settings: &AppSettings) -> Result<(), MeteringError> {
        let clean = settings.clone().sanitized();
        let mcfg = clean.to_metering_config();
        self.metering.apply_config(&mcfg)?;
        self.send_command(RtCommand::SetHpf {
            enabled: clean.filters.hpf_enabled,
            freq_hz: clean.filters.hpf_freq_hz,
        });
        self.send_command(RtCommand::SetLpf {
            enabled: clean.filters.lpf_enabled,
            freq_hz: clean.filters.lpf_freq_hz,
        });
        self.send_command(RtCommand::SetBandEdges(clean.filters.band_edges_hz));
        self.send_command(RtCommand::SetLimiter {
            enabled: clean.filters.limiter_enabled,
            ceiling_db: clean.filters.limiter_ceiling_db,
        });
        Ok(())
    }

    pub fn apply_headphone_eq_profile(
        &mut self,
        profile: &HeadphoneEqProfile,
        enabled: bool,
        listen_match: bool,
    ) -> Result<PreparedEqProfile, DspChainError> {
        let preset = profile.to_eq_preset();
        let prepared = PreparedEqProfile::from_preset(
            &preset,
            f64::from(self.sample_rate_hz()),
            listen_match,
        )?;
        self.apply_eq_profile(&prepared, enabled);
        Ok(prepared)
    }

    pub fn apply_headphone_eq_state(
        &mut self,
        state: &HeadphoneEqPersistedState,
    ) -> Result<(), DspChainError> {
        if let Some(profile) = state.profile.as_ref() {
            let _ =
                self.apply_headphone_eq_profile(profile, !state.bypassed, state.listen_match)?;
        } else {
            self.send_command(RtCommand::SetEqEnabled(false));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::f64::consts::TAU;

    use crate::metering::MeteringEngine;

    use super::MeteringError;

    fn make_stereo_sine(
        sr: u32,
        freq_hz: f64,
        frames: usize,
        amp_l: f32,
        amp_r: f32,
        start_idx: usize,
    ) -> Vec<f32> {
        let mut out = vec![0.0_f32; frames * 2];
        for i in 0..frames {
            let s = (TAU * freq_hz * ((start_idx + i) as f64) / f64::from(sr)).sin() as f32;
            out[i * 2] = s * amp_l;
            out[i * 2 + 1] = s * amp_r;
        }
        out
    }

    #[test]
    fn stage_env_pure_mono_lights_mid_and_zeroes_side() -> Result<(), MeteringError> {
        let sr = 48_000_u32;
        let mut engine = MeteringEngine::new(sr)?;
        for rep in 0..20 {
            let block = make_stereo_sine(sr, 1000.0, 800, 0.25, 0.25, rep * 800);
            engine.ingest_interleaved(&block);
        }
        let snap = engine.snapshot();
        assert!(snap.stage_env_m > 0.7);
        assert!(snap.stage_env_s < 1e-4);
        assert!((snap.stage_env_l - snap.stage_env_r).abs() < 1e-4);
        assert!((snap.stage_env_m - snap.stage_env_l).abs() < 1e-4);
        Ok(())
    }

    #[test]
    fn stage_env_pure_antiphase_lights_side_and_zeroes_mid() -> Result<(), MeteringError> {
        let sr = 48_000_u32;
        let mut engine = MeteringEngine::new(sr)?;
        for rep in 0..20 {
            let block = make_stereo_sine(sr, 1000.0, 800, 0.25, -0.25, rep * 800);
            engine.ingest_interleaved(&block);
        }
        let snap = engine.snapshot();
        assert!(snap.stage_env_s > 0.7);
        assert!(snap.stage_env_m < 1e-4);
        assert!((snap.stage_env_l - snap.stage_env_r).abs() < 1e-4);
        assert!((snap.stage_env_s - snap.stage_env_l).abs() < 1e-4);
        Ok(())
    }

    #[test]
    fn stage_env_left_only_dominates_right() -> Result<(), MeteringError> {
        let sr = 48_000_u32;
        let mut engine = MeteringEngine::new(sr)?;
        for rep in 0..20 {
            let block = make_stereo_sine(sr, 1000.0, 800, 0.25, 0.0, rep * 800);
            engine.ingest_interleaved(&block);
        }
        let snap = engine.snapshot();
        assert!(snap.stage_env_l > 0.7);
        assert!(snap.stage_env_r < 1e-4);
        assert!(snap.stage_env_l - snap.stage_env_r > 0.7);
        assert!(snap.stage_env_m > 0.5 && snap.stage_env_s > 0.5);
        Ok(())
    }

    #[test]
    fn stage_env_right_only_dominates_left() -> Result<(), MeteringError> {
        let sr = 48_000_u32;
        let mut engine = MeteringEngine::new(sr)?;
        for rep in 0..20 {
            let block = make_stereo_sine(sr, 1000.0, 800, 0.0, 0.25, rep * 800);
            engine.ingest_interleaved(&block);
        }
        let snap = engine.snapshot();
        assert!(snap.stage_env_r > 0.7);
        assert!(snap.stage_env_l < 1e-4);
        assert!(snap.stage_env_r - snap.stage_env_l > 0.7);
        assert!(snap.stage_env_m > 0.5 && snap.stage_env_s > 0.5);
        Ok(())
    }

    #[test]
    fn stage_env_attack_release_ballistics_are_smooth_and_independent() -> Result<(), MeteringError>
    {
        let sr = 48_000_u32;
        let mut engine = MeteringEngine::new(sr)?;
        let mut attack_m = Vec::new();
        for rep in 0..8 {
            let block = make_stereo_sine(sr, 1000.0, 800, 0.25, 0.25, rep * 800);
            engine.ingest_interleaved(&block);
            let snap = engine.snapshot();
            attack_m.push(snap.stage_env_m);
            assert!(snap.stage_env_s < 1e-4);
        }
        assert!(attack_m[0] > 0.1 && attack_m[0] < 0.65);
        for w in attack_m.windows(2) {
            assert!(w[1] > w[0]);
        }

        let silence = vec![0.0_f32; 800 * 2];
        let mut release_m = Vec::new();
        for _ in 0..10 {
            engine.ingest_interleaved(&silence);
            let snap = engine.snapshot();
            release_m.push(snap.stage_env_m);
        }
        assert!(release_m[0] < attack_m[7]);
        assert!(release_m[0] > 0.5);
        for w in release_m.windows(2) {
            assert!(w[1] < w[0]);
        }
        assert!(release_m[9] < release_m[0] * 0.5);
        Ok(())
    }
}
