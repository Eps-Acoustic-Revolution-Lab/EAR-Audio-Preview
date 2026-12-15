use std::cell::Cell;
use std::sync::atomic::AtomicBool;

use ear_analysis::{LoudnessConfig, LoudnessProfile, StreamingLoudnessAnalyzer};
use ear_dsp::fft::{RealFftEngine, RealFftScratch};
use ear_dsp::weighting::{weighting_db, WeightingKind};
use ear_dsp::window::{WindowKind, WindowLut, WindowSymmetry};
use ebur128::{EbuR128, Mode};

use crate::monitor_dsp::{linear_to_db, MONITOR_BAND_COUNT};
use crate::parity_ballistics::{
    clamp_live_spectrum_peak_hold_sec, clamp_release_db_per_sec, compute_instant_polar_bins,
    compute_rho_curve_from_spectra, ema_decay_from_release_dt, log_freq_points,
    polar_level_display_scale_decay, shape_polar_instant_for_ballistics,
    smooth_peak_display_along_bins_into, step_spectral_peak_display, update_polar_display_scale,
    update_polar_rms_peak, PhaseCorrScratch, CORR_FREQ_MAX_HZ, CORR_FREQ_MIN_HZ,
    SPECTRAL_PEAK_DISPLAY_CHASE_K,
};
use crate::rt_params::{
    compute_band_phase_corr, rms_to_stage_env, step_five_band_envelopes, step_stage_env,
    stereo_band_peak_power_range,
};
pub use crate::rt_params::{
    ChannelMeterReading, GoniometerMode, LoudnessReading, MeterChannelMode, MeteringConfig,
    MeteringError, TelemetrySnapshot, ALLOWED_FFT_SIZES, FFT_SIZE, GONIOMETER_POINTS,
    LOUDNESS_HISTORY_LEN, PEAK_HOLD_SECONDS, PHASE_BANDS, PHASE_CORR_CURVE_POINTS,
    POLAR_LEVEL_BINS, SPECTRUM_BANDS,
};
use crate::signal_source::StereoRingConsumer;

struct ChannelTracker {
    peak_db: f32,
    rms_db: f32,
    peak_hold_db: f32,
    hold_remaining_sec: f32,
    clipped: bool,
}

impl Default for ChannelTracker {
    fn default() -> Self {
        Self {
            peak_db: -120.0,
            rms_db: -120.0,
            peak_hold_db: -120.0,
            hold_remaining_sec: 0.0,
            clipped: false,
        }
    }
}

impl ChannelTracker {
    fn update(
        &mut self,
        block_peak_lin: f32,
        block_rms_lin: f32,
        dt_sec: f32,
        release_db_per_sec: f32,
        peak_hold_sec: f32,
    ) {
        let dt = if dt_sec.is_finite() {
            dt_sec.clamp(0.0, 10.0)
        } else {
            0.0
        };
        if block_peak_lin >= 0.9999 {
            self.clipped = true;
        }
        let peak_db = linear_to_db(block_peak_lin);
        let rms_db = linear_to_db(block_rms_lin);
        let decay = (release_db_per_sec.max(0.5) * 2.0) * dt;
        self.peak_db = peak_db.max(self.peak_db - decay).max(-120.0);
        let rms_alpha = (1.0 - (-dt / 0.12).exp()).clamp(0.0, 1.0);
        self.rms_db = (self.rms_db + rms_alpha * (rms_db - self.rms_db)).max(-120.0);

        let hold_fall_rate = release_db_per_sec.max(0.5) * 1.2;
        if peak_db >= self.peak_hold_db {
            self.peak_hold_db = peak_db;
            self.hold_remaining_sec = peak_hold_sec.clamp(0.0, 5.0);
        } else if self.hold_remaining_sec > 0.0 {
            if dt <= self.hold_remaining_sec {
                self.hold_remaining_sec -= dt;
            } else {
                let decay_dt = dt - self.hold_remaining_sec;
                self.hold_remaining_sec = 0.0;
                self.peak_hold_db =
                    (self.peak_hold_db - hold_fall_rate * decay_dt).max(self.peak_db);
            }
        } else {
            self.peak_hold_db = (self.peak_hold_db - hold_fall_rate * dt).max(self.peak_db);
        }
    }

    fn reading(&self) -> ChannelMeterReading {
        ChannelMeterReading {
            peak_db: self.peak_db,
            rms_db: self.rms_db,
            peak_hold_db: self.peak_hold_db,
            clipped: self.clipped,
        }
    }

    fn clear_clip(&mut self) {
        self.clipped = false;
        self.peak_hold_db = self.peak_db;
        self.hold_remaining_sec = 0.0;
    }
}

struct LogBinRange {
    center_hz: f32,
    center_bin: f32,
    lo_bin: usize,
    hi_bin: usize,
}

fn build_log_ranges<const N: usize>(
    sample_rate_hz: f64,
    fft_size: usize,
    min_hz: f64,
    max_hz: f64,
) -> [LogBinRange; N] {
    let max_bin = fft_size / 2;
    let bin_hz = sample_rate_hz / (fft_size as f64);
    let clamped_max = max_hz.min(sample_rate_hz * 0.48).max(min_hz * 2.0);
    let ratio = clamped_max / min_hz;
    std::array::from_fn(|i| {
        let t0 = (i as f64) / (N as f64);
        let t1 = ((i + 1) as f64) / (N as f64);
        let tc = ((i as f64) + 0.5) / (N as f64);
        let f0 = min_hz * ratio.powf(t0);
        let f1 = min_hz * ratio.powf(t1);
        let fc = min_hz * ratio.powf(tc);
        let center_bin = ((fc / bin_hz) as f32).clamp(0.0, max_bin as f32);
        let lo_bin = ((f0 / bin_hz).round() as usize).clamp(1, max_bin);
        let hi_raw = ((f1 / bin_hz).round() as usize).saturating_sub(1);
        let hi_bin = hi_raw.clamp(lo_bin, max_bin);
        LogBinRange {
            center_hz: fc as f32,
            center_bin,
            lo_bin,
            hi_bin,
        }
    })
}

fn sanitize_lufs(val: f64) -> f32 {
    if val.is_finite() {
        (val as f32).clamp(-70.0, 12.0)
    } else {
        -70.0
    }
}

fn sanitize_tp_db(lin: f64) -> f32 {
    if lin.is_finite() && lin > 1e-6 {
        (20.0 * lin.log10()) as f32
    } else {
        -120.0
    }
}

fn validate_fft_size(raw: usize) -> usize {
    if ALLOWED_FFT_SIZES.contains(&raw) {
        raw
    } else {
        FFT_SIZE
    }
}

pub struct MeteringEngine {
    sample_rate_hz: u32,
    ebur: EbuR128,
    cached_loudness: Cell<LoudnessReading>,
    loudness_dirty: Cell<bool>,
    fft_size: usize,
    fft_engine: RealFftEngine,
    fft_scratch_l: RealFftScratch,
    fft_scratch_r: RealFftScratch,
    window_lut: WindowLut,
    fft_ring_l: Vec<f32>,
    fft_ring_r: Vec<f32>,
    fft_write_pos: usize,
    fft_frame_l: Vec<f32>,
    fft_frame_r: Vec<f32>,
    frames_since_fft: usize,
    fft_hop_frames: usize,
    fft_dt_acc_sec: f32,
    spectrum_ranges: [LogBinRange; SPECTRUM_BANDS],
    spectrum_freqs_hz: [f32; SPECTRUM_BANDS],
    phase_ranges: [LogBinRange; PHASE_BANDS],
    spectrum_offset_db: [f32; SPECTRUM_BANDS],
    spectrum_db: [f32; SPECTRUM_BANDS],
    spectrum_peak_db: [f32; SPECTRUM_BANDS],
    spectrum_peak_display_db: [f32; SPECTRUM_BANDS],
    spectrum_peak_scratch: [f32; SPECTRUM_BANDS],
    spectrum_hold_sec: [f32; SPECTRUM_BANDS],
    phase_band_corr: [f32; PHASE_BANDS],
    phase_corr_freqs_f64: Vec<f64>,
    phase_corr_freqs_f32: Vec<f32>,
    phase_corr_inst: Vec<f32>,
    phase_corr_curve: Vec<f32>,
    phase_corr_valid: Vec<bool>,
    phase_corr_scratch: PhaseCorrScratch,
    broadband_correlation: f32,
    polar_instant: [f32; POLAR_LEVEL_BINS],
    polar_scratch: [f32; POLAR_LEVEL_BINS],
    polar_level_rms: [f32; POLAR_LEVEL_BINS],
    polar_level_peak: [f32; POLAR_LEVEL_BINS],
    polar_level_display_scale: f32,
    band_envelopes: [f32; MONITOR_BAND_COUNT],
    stage_env_l: f32,
    stage_env_r: f32,
    stage_env_m: f32,
    stage_env_s: f32,
    config: MeteringConfig,
    lr_trackers: [ChannelTracker; 2],
    ms_trackers: [ChannelTracker; 2],
    goniometer_ring: Vec<(f32, f32)>,
    goniometer_write: usize,
    loudness_history_m: Vec<f32>,
    loudness_history_s: Vec<f32>,
    frames_since_history: usize,
    history_hop_frames: usize,
    total_frames_processed: u64,
    drain_scratch: Vec<f32>,
    sanitized_scratch: Vec<f32>,
    limiter_gr_db: f32,
}

impl MeteringEngine {
    pub fn new(sample_rate_hz: u32) -> Result<Self, MeteringError> {
        if !(8_000..=384_000).contains(&sample_rate_hz) {
            return Err(MeteringError::Loudness(format!(
                "invalid sample rate: {sample_rate_hz} Hz (expected 8000..=384000)"
            )));
        }
        let sr = sample_rate_hz;
        let fft_size = FFT_SIZE;
        let mode = Mode::M | Mode::S | Mode::I | Mode::LRA | Mode::TRUE_PEAK;
        let ebur = EbuR128::new(2, sr, mode).map_err(|e| MeteringError::Loudness(e.to_string()))?;
        let fft_engine =
            RealFftEngine::new(fft_size).map_err(|e| MeteringError::Fft(e.to_string()))?;
        let fft_scratch_l = fft_engine.make_scratch();
        let fft_scratch_r = fft_engine.make_scratch();
        let window_lut = WindowLut::new(fft_size, WindowKind::Hann, WindowSymmetry::Periodic)
            .map_err(|e| MeteringError::Fft(e.to_string()))?;
        let spectrum_ranges =
            build_log_ranges::<SPECTRUM_BANDS>(f64::from(sr), fft_size, 20.0, 20_000.0);
        let spectrum_freqs_hz = std::array::from_fn(|i| spectrum_ranges[i].center_hz);
        let phase_ranges = build_log_ranges::<PHASE_BANDS>(f64::from(sr), fft_size, 20.0, 20_000.0);
        let max_corr_hz = CORR_FREQ_MAX_HZ.min(f64::from(sr) * 0.5).max(40.0);
        let phase_corr_freqs_f64 =
            log_freq_points(CORR_FREQ_MIN_HZ, max_corr_hz, PHASE_CORR_CURVE_POINTS);
        let phase_corr_freqs_f32: Vec<f32> =
            phase_corr_freqs_f64.iter().map(|&f| f as f32).collect();
        let history_hop_frames = ((sr as f64) * 0.1).round() as usize;
        let fft_hop_frames = (((sr as f64) * 0.025).round() as usize).clamp(512, fft_size);
        let drain_cap = ((sr as usize) / 2).max(16_384) * 2;

        let mut engine = Self {
            sample_rate_hz: sr,
            ebur,
            cached_loudness: Cell::new(LoudnessReading::default()),
            loudness_dirty: Cell::new(false),
            fft_size,
            fft_engine,
            fft_scratch_l,
            fft_scratch_r,
            window_lut,
            fft_ring_l: vec![0.0; fft_size],
            fft_ring_r: vec![0.0; fft_size],
            fft_write_pos: 0,
            fft_frame_l: vec![0.0; fft_size],
            fft_frame_r: vec![0.0; fft_size],
            frames_since_fft: 0,
            fft_hop_frames,
            fft_dt_acc_sec: 0.0,
            spectrum_ranges,
            spectrum_freqs_hz,
            phase_ranges,
            spectrum_offset_db: [0.0; SPECTRUM_BANDS],
            spectrum_db: [-120.0; SPECTRUM_BANDS],
            spectrum_peak_db: [-120.0; SPECTRUM_BANDS],
            spectrum_peak_display_db: [-120.0; SPECTRUM_BANDS],
            spectrum_peak_scratch: [-120.0; SPECTRUM_BANDS],
            spectrum_hold_sec: [0.0; SPECTRUM_BANDS],
            phase_band_corr: [0.0; PHASE_BANDS],
            phase_corr_freqs_f64,
            phase_corr_freqs_f32,
            phase_corr_inst: vec![0.0; PHASE_CORR_CURVE_POINTS],
            phase_corr_curve: vec![0.0; PHASE_CORR_CURVE_POINTS],
            phase_corr_valid: vec![false; PHASE_CORR_CURVE_POINTS],
            phase_corr_scratch: PhaseCorrScratch::with_capacity(4096, PHASE_CORR_CURVE_POINTS),
            broadband_correlation: 0.0,
            polar_instant: [0.0; POLAR_LEVEL_BINS],
            polar_scratch: [0.0; POLAR_LEVEL_BINS],
            polar_level_rms: [0.0; POLAR_LEVEL_BINS],
            polar_level_peak: [0.0; POLAR_LEVEL_BINS],
            polar_level_display_scale: 0.0,
            band_envelopes: [0.0; MONITOR_BAND_COUNT],
            stage_env_l: 0.0,
            stage_env_r: 0.0,
            stage_env_m: 0.0,
            stage_env_s: 0.0,
            config: MeteringConfig::default(),
            lr_trackers: [ChannelTracker::default(), ChannelTracker::default()],
            ms_trackers: [ChannelTracker::default(), ChannelTracker::default()],
            goniometer_ring: vec![(0.0, 0.0); GONIOMETER_POINTS],
            goniometer_write: 0,
            loudness_history_m: vec![-70.0; LOUDNESS_HISTORY_LEN],
            loudness_history_s: vec![-70.0; LOUDNESS_HISTORY_LEN],
            frames_since_history: 0,
            history_hop_frames: history_hop_frames.max(1),
            total_frames_processed: 0,
            drain_scratch: Vec::with_capacity(drain_cap),
            sanitized_scratch: Vec::with_capacity(drain_cap),
            limiter_gr_db: 0.0,
        };
        engine.rebuild_spectrum_offset_lut();
        Ok(engine)
    }

    fn rebuild_spectrum_offset_lut(&mut self) {
        let sr = f64::from(self.sample_rate_hz);
        for idx in 0..SPECTRUM_BANDS {
            let hz = self.spectrum_freqs_hz[idx];
            let tilt_db = self.config.tilt_db_per_oct * (hz / 1000.0).log2();
            let weight_db =
                weighting_db(f64::from(hz), self.config.weighting, sr).unwrap_or(0.0) as f32;
            self.spectrum_offset_db[idx] = tilt_db + weight_db;
        }
    }

    pub fn set_fft_size(&mut self, fft_size: usize) -> Result<(), MeteringError> {
        let next = validate_fft_size(fft_size);
        self.config.fft_size = next;
        if next == self.fft_size {
            return Ok(());
        }
        let fft_engine = RealFftEngine::new(next).map_err(|e| MeteringError::Fft(e.to_string()))?;
        let window_lut = WindowLut::new(next, WindowKind::Hann, WindowSymmetry::Periodic)
            .map_err(|e| MeteringError::Fft(e.to_string()))?;
        let sr = f64::from(self.sample_rate_hz);
        self.fft_scratch_l = fft_engine.make_scratch();
        self.fft_scratch_r = fft_engine.make_scratch();
        self.fft_engine = fft_engine;
        self.window_lut = window_lut;
        self.fft_size = next;
        self.fft_ring_l.resize(next, 0.0);
        self.fft_ring_r.resize(next, 0.0);
        self.fft_ring_l.fill(0.0);
        self.fft_ring_r.fill(0.0);
        self.fft_frame_l.resize(next, 0.0);
        self.fft_frame_r.resize(next, 0.0);
        self.fft_write_pos = 0;
        self.frames_since_fft = 0;
        self.fft_hop_frames = ((sr * 0.025).round() as usize).clamp(512, next);
        self.spectrum_ranges = build_log_ranges::<SPECTRUM_BANDS>(sr, next, 20.0, 20_000.0);
        self.spectrum_freqs_hz = std::array::from_fn(|i| self.spectrum_ranges[i].center_hz);
        self.phase_ranges = build_log_ranges::<PHASE_BANDS>(sr, next, 20.0, 20_000.0);
        self.rebuild_spectrum_offset_lut();
        Ok(())
    }

    pub fn fft_size(&self) -> usize {
        self.fft_size
    }

    pub fn apply_config(&mut self, cfg: &MeteringConfig) -> Result<(), MeteringError> {
        self.set_fft_size(cfg.fft_size)?;
        let prev_tilt = self.config.tilt_db_per_oct;
        let prev_wt = self.config.weighting;
        self.config = MeteringConfig {
            fft_size: self.fft_size,
            tilt_db_per_oct: if cfg.tilt_db_per_oct.is_finite() {
                cfg.tilt_db_per_oct.clamp(0.0, 6.0)
            } else {
                3.0
            },
            weighting: cfg.weighting,
            spectrum_release_db_per_sec: clamp_release_db_per_sec(f64::from(
                cfg.spectrum_release_db_per_sec,
            )) as f32,
            spectrum_peak_hold_sec: clamp_live_spectrum_peak_hold_sec(f64::from(
                cfg.spectrum_peak_hold_sec,
            )) as f32,
            spectrum_smoothing: cfg.spectrum_smoothing,
            level_release_db_per_sec: clamp_release_db_per_sec(f64::from(
                cfg.level_release_db_per_sec,
            )) as f32,
            level_peak_hold_sec: cfg.level_peak_hold_sec.clamp(0.0, 5.0),
            polar_release_db_per_sec: clamp_release_db_per_sec(f64::from(
                cfg.polar_release_db_per_sec,
            )) as f32,
            polar_gate_floor_ratio: cfg.polar_gate_floor_ratio.clamp(0.0, 1.0),
            band_edges_hz: cfg.band_edges_hz,
        };
        if (prev_tilt - self.config.tilt_db_per_oct).abs() > 1e-4
            || prev_wt != self.config.weighting
        {
            self.rebuild_spectrum_offset_lut();
        }
        Ok(())
    }

    pub fn config(&self) -> MeteringConfig {
        self.config
    }

    pub fn set_band_edges_hz(&mut self, edges: [f64; MONITOR_BAND_COUNT + 1]) {
        self.config.band_edges_hz = edges;
    }

    pub fn set_tilt_db_per_oct(&mut self, tilt: f32) {
        if !tilt.is_finite() {
            return;
        }
        self.config.tilt_db_per_oct = tilt.clamp(0.0, 6.0);
        self.rebuild_spectrum_offset_lut();
    }

    pub fn tilt_db_per_oct(&self) -> f32 {
        self.config.tilt_db_per_oct
    }

    pub fn set_weighting(&mut self, weighting: WeightingKind) {
        self.config.weighting = weighting;
        self.rebuild_spectrum_offset_lut();
    }

    pub fn weighting(&self) -> WeightingKind {
        self.config.weighting
    }

    pub fn set_limiter_gr_db(&mut self, gr_db: f32) {
        if gr_db.is_finite() {
            self.limiter_gr_db = gr_db;
        }
    }

    pub fn clear_clips(&mut self) {
        self.lr_trackers[0].clear_clip();
        self.lr_trackers[1].clear_clip();
        self.ms_trackers[0].clear_clip();
        self.ms_trackers[1].clear_clip();
        self.spectrum_peak_db = self.spectrum_db;
        self.spectrum_peak_display_db = self.spectrum_db;
        self.spectrum_hold_sec = [0.0; SPECTRUM_BANDS];
    }

    pub fn reset_loudness(&mut self) -> Result<(), MeteringError> {
        let mode = Mode::M | Mode::S | Mode::I | Mode::LRA | Mode::TRUE_PEAK;
        self.ebur = EbuR128::new(2, self.sample_rate_hz, mode)
            .map_err(|e| MeteringError::Loudness(e.to_string()))?;
        self.cached_loudness.set(LoudnessReading::default());
        self.loudness_dirty.set(false);
        self.loudness_history_m.fill(-70.0);
        self.loudness_history_s.fill(-70.0);
        self.frames_since_history = 0;
        self.total_frames_processed = 0;
        self.broadband_correlation = 0.0;
        self.phase_band_corr = [0.0; PHASE_BANDS];
        self.phase_corr_curve.fill(0.0);
        self.phase_corr_valid.fill(false);
        self.polar_level_rms = [0.0; POLAR_LEVEL_BINS];
        self.polar_level_peak = [0.0; POLAR_LEVEL_BINS];
        self.polar_level_display_scale = 0.0;
        self.band_envelopes = [0.0; MONITOR_BAND_COUNT];
        self.stage_env_l = 0.0;
        self.stage_env_r = 0.0;
        self.stage_env_m = 0.0;
        self.stage_env_s = 0.0;
        Ok(())
    }

    pub fn drain_ring(&mut self, consumer: &mut StereoRingConsumer, max_frames: usize) -> usize {
        self.drain_scratch.clear();
        let count = consumer.pop_into_interleaved(max_frames, &mut self.drain_scratch);
        if count > 0 {
            let frames = std::mem::take(&mut self.drain_scratch);
            self.ingest_interleaved(&frames);
            self.drain_scratch = frames;
        }
        count
    }

    pub fn ingest_interleaved(&mut self, stereo_interleaved: &[f32]) {
        let frames = stereo_interleaved.len() / 2;
        if frames == 0 {
            return;
        }
        let valid_slice = &stereo_interleaved[..frames * 2];
        let all_finite = valid_slice.iter().all(|s| s.is_finite());
        let mut owned_clean = Vec::new();
        let clean_slice: &[f32] = if all_finite {
            valid_slice
        } else {
            let mut buf = std::mem::take(&mut self.sanitized_scratch);
            buf.clear();
            buf.reserve(valid_slice.len());
            for &s in valid_slice {
                buf.push(if s.is_finite() { s } else { 0.0 });
            }
            owned_clean = buf;
            &owned_clean
        };

        self.ingest_ebur_with_hops(clean_slice, frames);
        self.ingest_meters_and_rings(clean_slice, frames);

        if !owned_clean.is_empty() {
            self.sanitized_scratch = owned_clean;
        }
    }

    fn ingest_ebur_with_hops(&mut self, clean_slice: &[f32], frames: usize) {
        let mut cursor = 0_usize;
        while cursor < frames {
            let remain_to_hop = self
                .history_hop_frames
                .saturating_sub(self.frames_since_history)
                .max(1);
            let step = (frames - cursor).min(remain_to_hop);
            let sub = &clean_slice[cursor * 2..(cursor + step) * 2];
            let _ = self.ebur.add_frames_f32(sub);
            cursor += step;
            self.frames_since_history += step;
            if self.frames_since_history >= self.history_hop_frames {
                self.frames_since_history = 0;
                let m_now =
                    sanitize_lufs(self.ebur.loudness_momentary().unwrap_or(f64::NEG_INFINITY));
                let s_now =
                    sanitize_lufs(self.ebur.loudness_shortterm().unwrap_or(f64::NEG_INFINITY));
                self.loudness_history_m.rotate_left(1);
                self.loudness_history_s.rotate_left(1);
                if let Some(last) = self.loudness_history_m.last_mut() {
                    *last = m_now;
                }
                if let Some(last) = self.loudness_history_s.last_mut() {
                    *last = s_now;
                }
            }
        }
        self.loudness_dirty.set(true);
    }

    fn ingest_meters_and_rings(&mut self, clean_slice: &[f32], frames: usize) {
        let mut peak_l = 0.0_f32;
        let mut peak_r = 0.0_f32;
        let mut peak_m = 0.0_f32;
        let mut peak_s = 0.0_f32;
        let mut sum_sq_l = 0.0_f64;
        let mut sum_sq_r = 0.0_f64;
        let mut sum_sq_m = 0.0_f64;
        let mut sum_sq_s = 0.0_f64;
        let fft_len = self.fft_size;

        for pair in clean_slice.as_chunks::<2>().0 {
            let l = pair[0];
            let r = pair[1];
            let m = 0.5 * (l + r);
            let s = 0.5 * (l - r);
            peak_l = peak_l.max(l.abs());
            peak_r = peak_r.max(r.abs());
            peak_m = peak_m.max(m.abs());
            peak_s = peak_s.max(s.abs());
            sum_sq_l += f64::from(l) * f64::from(l);
            sum_sq_r += f64::from(r) * f64::from(r);
            sum_sq_m += f64::from(m) * f64::from(m);
            sum_sq_s += f64::from(s) * f64::from(s);

            self.fft_ring_l[self.fft_write_pos] = l;
            self.fft_ring_r[self.fft_write_pos] = r;
            self.fft_write_pos = (self.fft_write_pos + 1) % fft_len;

            self.goniometer_ring[self.goniometer_write] = (l, r);
            self.goniometer_write = (self.goniometer_write + 1) % GONIOMETER_POINTS;
        }

        let inv_n = 1.0 / (frames as f64);
        let dt_sec = (frames as f32) / (self.sample_rate_hz as f32);
        let rms_l = (sum_sq_l * inv_n).sqrt() as f32;
        let rms_r = (sum_sq_r * inv_n).sqrt() as f32;
        let rms_m = (sum_sq_m * inv_n).sqrt() as f32;
        let rms_s = (sum_sq_s * inv_n).sqrt() as f32;
        let rel = self.config.level_release_db_per_sec;
        let hold = self.config.level_peak_hold_sec;
        self.lr_trackers[0].update(peak_l, rms_l, dt_sec, rel, hold);
        self.lr_trackers[1].update(peak_r, rms_r, dt_sec, rel, hold);
        self.ms_trackers[0].update(peak_m, rms_m, dt_sec, rel, hold);
        self.ms_trackers[1].update(peak_s, rms_s, dt_sec, rel, hold);
        self.stage_env_l = step_stage_env(self.stage_env_l, rms_to_stage_env(rms_l), dt_sec);
        self.stage_env_r = step_stage_env(self.stage_env_r, rms_to_stage_env(rms_r), dt_sec);
        self.stage_env_m = step_stage_env(self.stage_env_m, rms_to_stage_env(rms_m), dt_sec);
        self.stage_env_s = step_stage_env(self.stage_env_s, rms_to_stage_env(rms_s), dt_sec);

        self.total_frames_processed = self.total_frames_processed.saturating_add(frames as u64);
        self.frames_since_fft = self.frames_since_fft.saturating_add(frames);
        self.fft_dt_acc_sec += dt_sec;
        if self.frames_since_fft >= self.fft_hop_frames {
            let fft_dt = self.fft_dt_acc_sec;
            self.frames_since_fft = 0;
            self.fft_dt_acc_sec = 0.0;
            self.update_fft_and_phase(fft_dt);
        }
    }

    fn current_loudness(&self) -> LoudnessReading {
        if !self.loudness_dirty.replace(false) {
            return self.cached_loudness.get();
        }
        let m = sanitize_lufs(self.ebur.loudness_momentary().unwrap_or(f64::NEG_INFINITY));
        let s = sanitize_lufs(self.ebur.loudness_shortterm().unwrap_or(f64::NEG_INFINITY));
        let i = sanitize_lufs(self.ebur.loudness_global().unwrap_or(f64::NEG_INFINITY));
        let lra_raw = self.ebur.loudness_range().unwrap_or(0.0);
        let lra = if lra_raw.is_finite() {
            lra_raw as f32
        } else {
            0.0
        };
        let tp_l = sanitize_tp_db(self.ebur.true_peak(0).unwrap_or(0.0));
        let tp_r = sanitize_tp_db(self.ebur.true_peak(1).unwrap_or(0.0));
        let tp_max = tp_l.max(tp_r);
        let plr = if i > -69.5 && tp_max > -119.5 {
            (tp_max - i).max(0.0)
        } else {
            0.0
        };
        let reading = LoudnessReading {
            momentary_lufs: m,
            short_term_lufs: s,
            integrated_lufs: i,
            lra_lu: lra,
            true_peak_l_dbtp: tp_l,
            true_peak_r_dbtp: tp_r,
            true_peak_max_dbtp: tp_max,
            plr_lu: plr,
        };
        self.cached_loudness.set(reading);
        reading
    }

    fn update_fft_and_phase(&mut self, dt_sec: f32) {
        let fft_len = self.fft_size;
        let mut sum_l = 0.0_f64;
        let mut sum_r = 0.0_f64;
        for i in 0..fft_len {
            let idx = (self.fft_write_pos + i) % fft_len;
            let l = self.fft_ring_l[idx];
            let r = self.fft_ring_r[idx];
            self.fft_frame_l[i] = l;
            self.fft_frame_r[i] = r;
            sum_l += f64::from(l);
            sum_r += f64::from(r);
        }
        let mean_l = (sum_l / (fft_len as f64)) as f32;
        let mean_r = (sum_r / (fft_len as f64)) as f32;

        let mut dot_lr = 0.0_f64;
        let mut energy_l = 0.0_f64;
        let mut energy_r = 0.0_f64;
        for i in 0..fft_len {
            let l = self.fft_frame_l[i] - mean_l;
            let r = self.fft_frame_r[i] - mean_r;
            self.fft_frame_l[i] = l;
            self.fft_frame_r[i] = r;
            dot_lr += f64::from(l) * f64::from(r);
            energy_l += f64::from(l) * f64::from(l);
            energy_r += f64::from(r) * f64::from(r);
        }

        let dt = dt_sec.clamp(0.0, 10.0);
        let denom = (energy_l * energy_r).sqrt();
        let inst_corr = if denom > 1e-12 {
            (dot_lr / denom).clamp(-1.0, 1.0) as f32
        } else {
            0.0
        };
        let corr_alpha = (1.0 - (-dt / 0.08).exp()).clamp(0.0, 1.0);
        self.broadband_correlation += corr_alpha * (inst_corr - self.broadband_correlation);

        self.update_polar_field_state(dt);

        let window = self.window_lut.coeffs();
        if self
            .fft_engine
            .forward_windowed_spectrum(&self.fft_frame_l, window, &mut self.fft_scratch_l)
            .is_err()
        {
            return;
        }
        if self
            .fft_engine
            .forward_windowed_spectrum(&self.fft_frame_r, window, &mut self.fft_scratch_r)
            .is_err()
        {
            return;
        }

        self.update_spectrum_and_phase_curves(dt, corr_alpha);
    }

    fn update_polar_field_state(&mut self, dt: f32) {
        compute_instant_polar_bins(
            &self.fft_frame_l,
            &self.fft_frame_r,
            &mut self.polar_instant,
            1,
        );
        shape_polar_instant_for_ballistics(
            &mut self.polar_instant,
            &mut self.polar_scratch,
            self.config.polar_gate_floor_ratio,
        );
        let polar_rel = f64::from(self.config.polar_release_db_per_sec);
        let rms_decay = ema_decay_from_release_dt(polar_rel, f64::from(dt)) as f32;
        let peak_fall = self.config.polar_release_db_per_sec * dt;
        update_polar_rms_peak(
            &self.polar_instant,
            &mut self.polar_level_rms,
            &mut self.polar_level_peak,
            rms_decay,
            peak_fall,
        );
        let scale_decay = polar_level_display_scale_decay(polar_rel, f64::from(dt));
        self.polar_level_display_scale = update_polar_display_scale(
            self.polar_level_display_scale,
            &self.polar_level_rms,
            &self.polar_level_peak,
            scale_decay,
        );
    }

    fn update_spectrum_and_phase_curves(&mut self, dt: f32, corr_alpha: f32) {
        let spec_l = &self.fft_scratch_l.spectrum;
        let spec_r = &self.fft_scratch_r.spectrum;
        let scale = 2.0 / (self.window_lut.coherent_sum() as f32).max(1.0);
        let scale_sq = scale * scale;
        let spec_rel = self.config.spectrum_release_db_per_sec;
        let release_step = spec_rel * 1.6 * dt;
        let peak_fall_step = spec_rel * dt;
        let hold_sec = self.config.spectrum_peak_hold_sec;

        for idx in 0..SPECTRUM_BANDS {
            let range = &self.spectrum_ranges[idx];
            let band_power = stereo_band_peak_power_range(
                spec_l,
                spec_r,
                range.center_bin,
                range.lo_bin,
                range.hi_bin,
            );
            let raw_db = 10.0 * (band_power * scale_sq).max(1e-12).log10();
            let total_db = (raw_db + self.spectrum_offset_db[idx]).clamp(-110.0, 6.0);
            self.spectrum_db[idx] = total_db
                .max(self.spectrum_db[idx] - release_step)
                .max(-110.0);
            if total_db >= self.spectrum_peak_db[idx] {
                self.spectrum_peak_db[idx] = total_db;
                self.spectrum_hold_sec[idx] = hold_sec;
            } else if self.spectrum_hold_sec[idx] > 0.0 {
                if dt <= self.spectrum_hold_sec[idx] {
                    self.spectrum_hold_sec[idx] -= dt;
                } else {
                    let decay_dt = dt - self.spectrum_hold_sec[idx];
                    self.spectrum_hold_sec[idx] = 0.0;
                    self.spectrum_peak_db[idx] = (self.spectrum_peak_db[idx] - spec_rel * decay_dt)
                        .max(self.spectrum_db[idx]);
                }
            } else {
                self.spectrum_peak_db[idx] =
                    (self.spectrum_peak_db[idx] - peak_fall_step).max(self.spectrum_db[idx]);
            }
            self.spectrum_peak_scratch[idx] = step_spectral_peak_display(
                self.spectrum_peak_db[idx],
                self.spectrum_peak_display_db[idx],
                peak_fall_step,
                SPECTRAL_PEAK_DISPLAY_CHASE_K,
            );
        }

        if self.config.spectrum_smoothing {
            smooth_peak_display_along_bins_into(
                &self.spectrum_peak_scratch,
                &mut self.spectrum_peak_display_db,
            );
        } else {
            self.spectrum_peak_display_db = self.spectrum_peak_scratch;
        }

        for idx in 0..PHASE_BANDS {
            let range = &self.phase_ranges[idx];
            let band_corr = compute_band_phase_corr(spec_l, spec_r, range.lo_bin, range.hi_bin);
            self.phase_band_corr[idx] += corr_alpha * (band_corr - self.phase_band_corr[idx]);
        }

        let _ = compute_rho_curve_from_spectra(
            spec_l,
            spec_r,
            f64::from(self.sample_rate_hz),
            self.fft_size,
            &self.phase_corr_freqs_f64,
            &mut self.phase_corr_inst,
            &mut self.phase_corr_valid,
            &mut self.phase_corr_scratch,
        );
        let rho_decay = ema_decay_from_release_dt(f64::from(spec_rel), f64::from(dt)) as f32;
        for i in 0..PHASE_CORR_CURVE_POINTS {
            let target = if self.phase_corr_valid[i] {
                self.phase_corr_inst[i]
            } else {
                0.0
            };
            self.phase_corr_curve[i] = (rho_decay * self.phase_corr_curve[i]
                + (1.0 - rho_decay) * target)
                .clamp(-1.0, 1.0);
        }

        step_five_band_envelopes(
            &self.spectrum_freqs_hz,
            &self.spectrum_db,
            &self.config.band_edges_hz,
            dt,
            &mut self.band_envelopes,
        );
    }

    pub fn snapshot(&self) -> TelemetrySnapshot {
        let mut snap = TelemetrySnapshot::empty_with_capacity();
        self.snapshot_into(&mut snap);
        snap
    }

    pub fn snapshot_into(&self, dst: &mut TelemetrySnapshot) {
        dst.lr_meters = [self.lr_trackers[0].reading(), self.lr_trackers[1].reading()];
        dst.ms_meters = [self.ms_trackers[0].reading(), self.ms_trackers[1].reading()];
        dst.loudness = self.current_loudness();

        dst.loudness_history_m.clear();
        dst.loudness_history_m
            .extend_from_slice(&self.loudness_history_m);
        dst.loudness_history_s.clear();
        dst.loudness_history_s
            .extend_from_slice(&self.loudness_history_s);

        dst.spectrum_freqs_hz = self.spectrum_freqs_hz;
        dst.spectrum_db = self.spectrum_db;
        dst.spectrum_peak_db = self.spectrum_peak_db;
        dst.spectrum_peak_display_db = self.spectrum_peak_display_db;

        for idx in 0..PHASE_BANDS {
            dst.phase_band_freqs_hz[idx] = self.phase_ranges[idx].center_hz;
        }
        dst.phase_band_corr = self.phase_band_corr;

        dst.phase_corr_freqs_hz.clear();
        dst.phase_corr_freqs_hz
            .extend_from_slice(&self.phase_corr_freqs_f32);
        dst.phase_corr_curve.clear();
        dst.phase_corr_curve
            .extend_from_slice(&self.phase_corr_curve);
        dst.phase_corr_valid.clear();
        dst.phase_corr_valid
            .extend_from_slice(&self.phase_corr_valid);

        dst.broadband_correlation = self.broadband_correlation;

        dst.goniometer_points.clear();
        let split = self.goniometer_write.min(self.goniometer_ring.len());
        dst.goniometer_points
            .extend_from_slice(&self.goniometer_ring[split..]);
        dst.goniometer_points
            .extend_from_slice(&self.goniometer_ring[..split]);

        dst.polar_level_rms = self.polar_level_rms;
        dst.polar_level_peak = self.polar_level_peak;
        dst.polar_level_display_scale = self.polar_level_display_scale;
        dst.band_envelopes = self.band_envelopes;
        dst.stage_env_l = self.stage_env_l;
        dst.stage_env_r = self.stage_env_r;
        dst.stage_env_m = self.stage_env_m;
        dst.stage_env_s = self.stage_env_s;

        dst.limiter_gr_db = self.limiter_gr_db;
        dst.total_frames_processed = self.total_frames_processed;
    }
}

pub fn measure_offline_stereo_loudness(
    left: &[f32],
    right: &[f32],
    sample_rate: u32,
) -> Result<LoudnessProfile, MeteringError> {
    let config = LoudnessConfig::default_for(sample_rate, 2);
    let cancel = AtomicBool::new(false);
    StreamingLoudnessAnalyzer::analyze_planar(&[left, right], config, &cancel)
        .map_err(|err| MeteringError::Loudness(err.to_string()))
}

#[cfg(test)]
mod tests {
    use std::f64::consts::TAU;

    use super::*;

    #[test]
    fn metering_measures_lufs_spectrum_and_phase_correlation() -> Result<(), MeteringError> {
        let sr = 48_000_u32;
        let mut engine = MeteringEngine::new(sr)?;
        engine.set_tilt_db_per_oct(0.0);
        let amp = 0.25_f32;
        let mut block = vec![0.0_f32; 4800 * 2];
        for rep in 0..8 {
            for i in 0..4800 {
                let sample_idx = rep * 4800 + i;
                let s = (TAU * 1000.0 * (sample_idx as f64) / f64::from(sr)).sin() as f32 * amp;
                block[i * 2] = s;
                block[i * 2 + 1] = -s;
            }
            engine.ingest_interleaved(&block);
        }
        let snap = engine.snapshot();
        assert!(snap.broadband_correlation < -0.95);
        assert!(snap.loudness.momentary_lufs > -22.0 && snap.loudness.momentary_lufs < -10.0);
        assert_eq!(snap.phase_corr_curve.len(), PHASE_CORR_CURVE_POINTS);
        assert_eq!(snap.phase_corr_valid.len(), PHASE_CORR_CURVE_POINTS);
        let idx_1k = snap
            .phase_corr_freqs_hz
            .iter()
            .position(|&f| f >= 1000.0)
            .unwrap_or(64);
        assert!(snap.phase_corr_valid[idx_1k]);
        assert!(snap.phase_corr_curve[idx_1k] < -0.7);
        assert!(snap.band_envelopes[3] > 0.2);

        let mut peak_bin = 0_usize;
        let mut peak_val = -200.0_f32;
        for (idx, &db) in snap.spectrum_db.iter().enumerate() {
            if db > peak_val {
                peak_val = db;
                peak_bin = idx;
            }
        }
        let peak_hz = snap.spectrum_freqs_hz[peak_bin];
        assert!((peak_hz - 1000.0).abs() < 120.0);

        engine.set_fft_size(4096)?;
        assert_eq!(engine.fft_size(), 4096);
        engine.ingest_interleaved(&block);
        let snap2 = engine.snapshot();
        assert!(snap2.polar_level_display_scale > 0.0);
        Ok(())
    }
}
