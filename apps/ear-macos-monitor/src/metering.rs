use std::cell::Cell;
use std::sync::atomic::AtomicBool;

use ear_analysis::{LoudnessConfig, LoudnessProfile, StreamingLoudnessAnalyzer};
use ear_dsp::fft::{Complex32, RealFftEngine, RealFftScratch};
use ear_dsp::weighting::{weighting_db, WeightingKind};
use ear_dsp::window::{WindowKind, WindowLut, WindowSymmetry};
use ebur128::{EbuR128, Mode};
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::monitor_dsp::linear_to_db;
use crate::signal_source::StereoRingConsumer;

pub const FFT_SIZE: usize = 2048;
pub const SPECTRUM_BANDS: usize = 96;
pub const PHASE_BANDS: usize = 32;
pub const GONIOMETER_POINTS: usize = 512;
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
    Lissajous,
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
    pub phase_band_freqs_hz: [f32; PHASE_BANDS],
    pub phase_band_corr: [f32; PHASE_BANDS],
    pub broadband_correlation: f32,
    pub goniometer_points: Vec<(f32, f32)>,
    pub limiter_gr_db: f32,
    pub total_frames_processed: u64,
}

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
    fn update(&mut self, block_peak_lin: f32, block_rms_lin: f32, dt_sec: f32) {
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
        let decay = 32.0 * dt;
        self.peak_db = peak_db.max(self.peak_db - decay).max(-120.0);
        let rms_alpha = (1.0 - (-dt / 0.12).exp()).clamp(0.0, 1.0);
        self.rms_db = (self.rms_db + rms_alpha * (rms_db - self.rms_db)).max(-120.0);

        if peak_db >= self.peak_hold_db {
            self.peak_hold_db = peak_db;
            self.hold_remaining_sec = PEAK_HOLD_SECONDS;
        } else if self.hold_remaining_sec > 0.0 {
            if dt <= self.hold_remaining_sec {
                self.hold_remaining_sec -= dt;
            } else {
                let decay_dt = dt - self.hold_remaining_sec;
                self.hold_remaining_sec = 0.0;
                self.peak_hold_db = (self.peak_hold_db - 18.0 * decay_dt).max(self.peak_db);
            }
        } else {
            self.peak_hold_db = (self.peak_hold_db - 18.0 * dt).max(self.peak_db);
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

pub struct MeteringEngine {
    sample_rate_hz: u32,
    ebur: EbuR128,
    cached_loudness: Cell<LoudnessReading>,
    loudness_dirty: Cell<bool>,
    fft_engine: RealFftEngine,
    fft_scratch_l: RealFftScratch,
    fft_scratch_r: RealFftScratch,
    window_lut: WindowLut,
    fft_ring_l: [f32; FFT_SIZE],
    fft_ring_r: [f32; FFT_SIZE],
    fft_write_pos: usize,
    fft_frame_l: [f32; FFT_SIZE],
    fft_frame_r: [f32; FFT_SIZE],
    frames_since_fft: usize,
    fft_hop_frames: usize,
    fft_dt_acc_sec: f32,
    spectrum_ranges: [LogBinRange; SPECTRUM_BANDS],
    phase_ranges: [LogBinRange; PHASE_BANDS],
    spectrum_offset_db: [f32; SPECTRUM_BANDS],
    spectrum_db: [f32; SPECTRUM_BANDS],
    spectrum_peak_db: [f32; SPECTRUM_BANDS],
    spectrum_hold_sec: [f32; SPECTRUM_BANDS],
    phase_band_corr: [f32; PHASE_BANDS],
    broadband_correlation: f32,
    tilt_db_per_oct: f32,
    weighting: WeightingKind,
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
        let mode = Mode::M | Mode::S | Mode::I | Mode::LRA | Mode::TRUE_PEAK;
        let ebur = EbuR128::new(2, sr, mode).map_err(|e| MeteringError::Loudness(e.to_string()))?;
        let fft_engine =
            RealFftEngine::new(FFT_SIZE).map_err(|e| MeteringError::Fft(e.to_string()))?;
        let fft_scratch_l = fft_engine.make_scratch();
        let fft_scratch_r = fft_engine.make_scratch();
        let window_lut = WindowLut::new(FFT_SIZE, WindowKind::Hann, WindowSymmetry::Periodic)
            .map_err(|e| MeteringError::Fft(e.to_string()))?;
        let spectrum_ranges =
            build_log_ranges::<SPECTRUM_BANDS>(f64::from(sr), FFT_SIZE, 20.0, 20_000.0);
        let phase_ranges = build_log_ranges::<PHASE_BANDS>(f64::from(sr), FFT_SIZE, 20.0, 20_000.0);
        let history_hop_frames = ((sr as f64) * 0.1).round() as usize;
        let fft_hop_frames = (((sr as f64) * 0.025).round() as usize).clamp(512, FFT_SIZE);
        let drain_cap = ((sr as usize) / 2).max(16_384) * 2;

        let mut engine = Self {
            sample_rate_hz: sr,
            ebur,
            cached_loudness: Cell::new(LoudnessReading::default()),
            loudness_dirty: Cell::new(false),
            fft_engine,
            fft_scratch_l,
            fft_scratch_r,
            window_lut,
            fft_ring_l: [0.0; FFT_SIZE],
            fft_ring_r: [0.0; FFT_SIZE],
            fft_write_pos: 0,
            fft_frame_l: [0.0; FFT_SIZE],
            fft_frame_r: [0.0; FFT_SIZE],
            frames_since_fft: 0,
            fft_hop_frames,
            fft_dt_acc_sec: 0.0,
            spectrum_ranges,
            phase_ranges,
            spectrum_offset_db: [0.0; SPECTRUM_BANDS],
            spectrum_db: [-120.0; SPECTRUM_BANDS],
            spectrum_peak_db: [-120.0; SPECTRUM_BANDS],
            spectrum_hold_sec: [0.0; SPECTRUM_BANDS],
            phase_band_corr: [0.0; PHASE_BANDS],
            broadband_correlation: 0.0,
            tilt_db_per_oct: 3.0,
            weighting: WeightingKind::Z,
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
            let hz = self.spectrum_ranges[idx].center_hz;
            let tilt_db = self.tilt_db_per_oct * (hz / 1000.0).log2();
            let weight_db = weighting_db(f64::from(hz), self.weighting, sr).unwrap_or(0.0) as f32;
            self.spectrum_offset_db[idx] = tilt_db + weight_db;
        }
    }

    pub fn set_tilt_db_per_oct(&mut self, tilt: f32) {
        if !tilt.is_finite() {
            return;
        }
        self.tilt_db_per_oct = tilt.clamp(0.0, 6.0);
        self.rebuild_spectrum_offset_lut();
    }

    pub fn tilt_db_per_oct(&self) -> f32 {
        self.tilt_db_per_oct
    }

    pub fn set_weighting(&mut self, weighting: WeightingKind) {
        self.weighting = weighting;
        self.rebuild_spectrum_offset_lut();
    }

    pub fn weighting(&self) -> WeightingKind {
        self.weighting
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
        self.spectrum_hold_sec = [0.0; SPECTRUM_BANDS];
    }

    pub fn reset_loudness(&mut self) -> Result<(), MeteringError> {
        let mode = Mode::M | Mode::S | Mode::I | Mode::LRA | Mode::TRUE_PEAK;
        self.ebur = EbuR128::new(2, self.sample_rate_hz, mode)
            .map_err(|e| MeteringError::Loudness(e.to_string()))?;
        self.cached_loudness.set(LoudnessReading::default());
        self.loudness_dirty.set(false);
        for v in &mut self.loudness_history_m {
            *v = -70.0;
        }
        for v in &mut self.loudness_history_s {
            *v = -70.0;
        }
        self.frames_since_history = 0;
        self.total_frames_processed = 0;
        self.broadband_correlation = 0.0;
        self.phase_band_corr = [0.0; PHASE_BANDS];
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
            self.fft_write_pos = (self.fft_write_pos + 1) % FFT_SIZE;

            self.goniometer_ring[self.goniometer_write] = (l, r);
            self.goniometer_write = (self.goniometer_write + 1) % GONIOMETER_POINTS;
        }

        let inv_n = 1.0 / (frames as f64);
        let dt_sec = (frames as f32) / (self.sample_rate_hz as f32);
        self.lr_trackers[0].update(peak_l, (sum_sq_l * inv_n).sqrt() as f32, dt_sec);
        self.lr_trackers[1].update(peak_r, (sum_sq_r * inv_n).sqrt() as f32, dt_sec);
        self.ms_trackers[0].update(peak_m, (sum_sq_m * inv_n).sqrt() as f32, dt_sec);
        self.ms_trackers[1].update(peak_s, (sum_sq_s * inv_n).sqrt() as f32, dt_sec);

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
        let mut sum_l = 0.0_f64;
        let mut sum_r = 0.0_f64;
        for i in 0..FFT_SIZE {
            let idx = (self.fft_write_pos + i) % FFT_SIZE;
            let l = self.fft_ring_l[idx];
            let r = self.fft_ring_r[idx];
            self.fft_frame_l[i] = l;
            self.fft_frame_r[i] = r;
            sum_l += f64::from(l);
            sum_r += f64::from(r);
        }
        let mean_l = (sum_l / (FFT_SIZE as f64)) as f32;
        let mean_r = (sum_r / (FFT_SIZE as f64)) as f32;

        let mut dot_lr = 0.0_f64;
        let mut energy_l = 0.0_f64;
        let mut energy_r = 0.0_f64;
        for i in 0..FFT_SIZE {
            let l = self.fft_frame_l[i] - mean_l;
            let r = self.fft_frame_r[i] - mean_r;
            self.fft_frame_l[i] = l;
            self.fft_frame_r[i] = r;
            dot_lr += f64::from(l) * f64::from(r);
            energy_l += f64::from(l) * f64::from(l);
            energy_r += f64::from(r) * f64::from(r);
        }

        let denom = (energy_l * energy_r).sqrt();
        let inst_corr = if denom > 1e-12 {
            (dot_lr / denom).clamp(-1.0, 1.0) as f32
        } else {
            0.0
        };
        let dt = dt_sec.clamp(0.0, 10.0);
        let corr_alpha = (1.0 - (-dt / 0.08).exp()).clamp(0.0, 1.0);
        self.broadband_correlation += corr_alpha * (inst_corr - self.broadband_correlation);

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

        let spec_l = &self.fft_scratch_l.spectrum;
        let spec_r = &self.fft_scratch_r.spectrum;
        let scale = 2.0 / (self.window_lut.coherent_sum() as f32).max(1.0);
        let scale_sq = scale * scale;
        let release = 26.0 * dt;

        for idx in 0..SPECTRUM_BANDS {
            let range = &self.spectrum_ranges[idx];
            let band_power = stereo_band_peak_power(spec_l, spec_r, range);
            let raw_db = 10.0 * (band_power * scale_sq).max(1e-12).log10();
            let total_db = (raw_db + self.spectrum_offset_db[idx]).clamp(-110.0, 6.0);
            self.spectrum_db[idx] = total_db.max(self.spectrum_db[idx] - release).max(-110.0);
            if total_db >= self.spectrum_peak_db[idx] {
                self.spectrum_peak_db[idx] = total_db;
                self.spectrum_hold_sec[idx] = 1.6;
            } else if self.spectrum_hold_sec[idx] > 0.0 {
                if dt <= self.spectrum_hold_sec[idx] {
                    self.spectrum_hold_sec[idx] -= dt;
                } else {
                    let decay_dt = dt - self.spectrum_hold_sec[idx];
                    self.spectrum_hold_sec[idx] = 0.0;
                    self.spectrum_peak_db[idx] =
                        (self.spectrum_peak_db[idx] - 14.0 * decay_dt).max(self.spectrum_db[idx]);
                }
            } else {
                self.spectrum_peak_db[idx] =
                    (self.spectrum_peak_db[idx] - 14.0 * dt).max(self.spectrum_db[idx]);
            }
        }

        for idx in 0..PHASE_BANDS {
            let range = &self.phase_ranges[idx];
            let band_corr = compute_band_phase_corr(spec_l, spec_r, range.lo_bin, range.hi_bin);
            self.phase_band_corr[idx] += corr_alpha * (band_corr - self.phase_band_corr[idx]);
        }
    }

    pub fn snapshot(&self) -> TelemetrySnapshot {
        let mut snap = TelemetrySnapshot {
            lr_meters: [ChannelMeterReading::default(); 2],
            ms_meters: [ChannelMeterReading::default(); 2],
            loudness: LoudnessReading::default(),
            loudness_history_m: Vec::with_capacity(LOUDNESS_HISTORY_LEN),
            loudness_history_s: Vec::with_capacity(LOUDNESS_HISTORY_LEN),
            spectrum_freqs_hz: [0.0; SPECTRUM_BANDS],
            spectrum_db: [-120.0; SPECTRUM_BANDS],
            spectrum_peak_db: [-120.0; SPECTRUM_BANDS],
            phase_band_freqs_hz: [0.0; PHASE_BANDS],
            phase_band_corr: [0.0; PHASE_BANDS],
            broadband_correlation: 0.0,
            goniometer_points: Vec::with_capacity(GONIOMETER_POINTS),
            limiter_gr_db: 0.0,
            total_frames_processed: 0,
        };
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

        for idx in 0..SPECTRUM_BANDS {
            dst.spectrum_freqs_hz[idx] = self.spectrum_ranges[idx].center_hz;
        }
        dst.spectrum_db = self.spectrum_db;
        dst.spectrum_peak_db = self.spectrum_peak_db;

        for idx in 0..PHASE_BANDS {
            dst.phase_band_freqs_hz[idx] = self.phase_ranges[idx].center_hz;
        }
        dst.phase_band_corr = self.phase_band_corr;
        dst.broadband_correlation = self.broadband_correlation;

        dst.goniometer_points.clear();
        let split = self.goniometer_write.min(self.goniometer_ring.len());
        dst.goniometer_points
            .extend_from_slice(&self.goniometer_ring[split..]);
        dst.goniometer_points
            .extend_from_slice(&self.goniometer_ring[..split]);

        dst.limiter_gr_db = self.limiter_gr_db;
        dst.total_frames_processed = self.total_frames_processed;
    }
}

#[inline]
fn stereo_bin_power(spec_l: &[Complex32], spec_r: &[Complex32], k: usize) -> f32 {
    let pl = spec_l[k].re * spec_l[k].re + spec_l[k].im * spec_l[k].im;
    let pr = spec_r[k].re * spec_r[k].re + spec_r[k].im * spec_r[k].im;
    0.5 * (pl + pr)
}

fn stereo_band_peak_power(spec_l: &[Complex32], spec_r: &[Complex32], range: &LogBinRange) -> f32 {
    let max_idx = spec_l.len().saturating_sub(1);
    if max_idx == 0 {
        return 0.0;
    }
    if range.lo_bin == range.hi_bin {
        let b0 = (range.center_bin.floor() as usize).min(max_idx);
        let b1 = (b0 + 1).min(max_idx);
        let frac = (range.center_bin - (b0 as f32)).clamp(0.0, 1.0);
        let p0 = stereo_bin_power(spec_l, spec_r, b0);
        let p1 = stereo_bin_power(spec_l, spec_r, b1);
        return p0 * (1.0 - frac) + p1 * frac;
    }
    let mut peak = 0.0_f32;
    let end = range.hi_bin.min(max_idx);
    for k in range.lo_bin..=end {
        peak = peak.max(stereo_bin_power(spec_l, spec_r, k));
    }
    peak
}

fn compute_band_phase_corr(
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
        Ok(())
    }
}
