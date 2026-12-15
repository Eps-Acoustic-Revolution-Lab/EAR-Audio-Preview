use std::f64::consts::{FRAC_1_SQRT_2, PI};

use ear_core::units::{DbFs, GainLinear};
use ear_dsp::biquad::{compute_listen_match_db, BiquadCoeffs, BiquadState};
use ear_dsp::eq_preset::{parse_eq_preset, EqPreset};
use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const MONITOR_BAND_COUNT: usize = 5;
pub const MAX_EQ_BANDS: usize = 24;
pub const FULL_BAND_MASK: u8 = 0b0001_1111;

pub const DEFAULT_BAND_EDGES_HZ: [f64; MONITOR_BAND_COUNT + 1] =
    [20.0, 60.0, 240.0, 900.0, 5000.0, 24000.0];

pub const BAND_LABELS: [&str; MONITOR_BAND_COUNT] = ["SUB", "BASS", "LO-MID", "HI-MID", "AIR"];

pub const BAND_RANGE_LABELS: [&str; MONITOR_BAND_COUNT] =
    ["20-60", "60-240", "240-900", "900-5k", "5k-24k"];

#[derive(Debug, Error)]
pub enum DspChainError {
    #[error("invalid sample rate: {0}")]
    InvalidSampleRate(f64),
    #[error("failed to parse EQ preset: {0}")]
    PresetError(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum MonitorMode {
    Lr,
    Swap,
    Left,
    Right,
    Mid,
    Side,
}

impl MonitorMode {
    pub const ALL: [Self; 6] = [
        Self::Lr,
        Self::Swap,
        Self::Left,
        Self::Right,
        Self::Mid,
        Self::Side,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Self::Lr => "L/R",
            Self::Swap => "SWAP",
            Self::Left => "L",
            Self::Right => "R",
            Self::Mid => "MID",
            Self::Side => "SIDE",
        }
    }

    #[inline]
    pub fn apply(self, l: f32, r: f32) -> (f32, f32) {
        match self {
            Self::Lr => (l, r),
            Self::Swap => (r, l),
            Self::Left => (l, l),
            Self::Right => (r, r),
            Self::Mid => {
                let mid = 0.5 * (l + r);
                (mid, mid)
            }
            Self::Side => {
                let side = 0.5 * (l - r);
                (side, side)
            }
        }
    }
}

#[derive(Debug, Clone)]
pub struct PreparedEqProfile {
    pub name: String,
    pub preamp_db: f32,
    pub listen_match_db: f32,
    pub band_count: usize,
    pub coeffs: [BiquadCoeffs; MAX_EQ_BANDS],
}

impl PreparedEqProfile {
    pub fn from_preset(
        preset: &EqPreset,
        sample_rate_hz: f64,
        apply_listen_match: bool,
    ) -> Result<Self, DspChainError> {
        if !sample_rate_hz.is_finite() || sample_rate_hz <= 0.0 {
            return Err(DspChainError::InvalidSampleRate(sample_rate_hz));
        }
        let mut coeffs = [BiquadCoeffs::identity(); MAX_EQ_BANDS];
        let mut band_count = 0_usize;
        for band in preset.filters.iter().take(MAX_EQ_BANDS) {
            if !band.enabled {
                continue;
            }
            coeffs[band_count] = BiquadCoeffs::from_peq_band(band, sample_rate_hz)
                .map_err(|err| DspChainError::PresetError(err.to_string()))?;
            band_count += 1;
        }
        let listen_match_db = if apply_listen_match {
            compute_listen_match_db(preset.preamp_db, &preset.filters, 20.0, 20000.0, 96) as f32
        } else {
            0.0
        };
        Ok(Self {
            name: preset.name.clone(),
            preamp_db: preset.preamp_db as f32,
            listen_match_db,
            band_count,
            coeffs,
        })
    }

    pub fn from_preset_text(
        text: &str,
        file_name: Option<&str>,
        sample_rate_hz: f64,
        apply_listen_match: bool,
    ) -> Result<Self, DspChainError> {
        let preset = parse_eq_preset(text, file_name)
            .map_err(|err| DspChainError::PresetError(err.to_string()))?;
        Self::from_preset(&preset, sample_rate_hz, apply_listen_match)
    }

    pub fn effective_preamp_db(&self) -> f32 {
        self.preamp_db + self.listen_match_db
    }
}

pub fn builtin_harman_preset_text() -> &'static str {
    "Preamp: -4.2 dB\n\
     Filter 1: ON LSC Fc 105 Hz Gain 4.0 dB Q 0.71\n\
     Filter 2: ON PK Fc 220 Hz Gain -1.6 dB Q 1.20\n\
     Filter 3: ON PK Fc 2800 Hz Gain 2.4 dB Q 1.60\n\
     Filter 4: ON PK Fc 6200 Hz Gain -2.2 dB Q 3.20\n\
     Filter 5: ON HSC Fc 10500 Hz Gain 1.5 dB Q 0.71\n"
}

pub fn builtin_vocal_check_preset_text() -> &'static str {
    "Preamp: -2.0 dB\n\
     Filter 1: ON LSC Fc 140 Hz Gain -4.5 dB Q 0.71\n\
     Filter 2: ON PK Fc 1800 Hz Gain 2.0 dB Q 1.10\n\
     Filter 3: ON HSC Fc 8000 Hz Gain -3.0 dB Q 0.71\n"
}

pub fn db_to_linear(db: f32) -> f32 {
    if db <= -96.0 {
        return 0.0;
    }
    DbFs::new(db)
        .and_then(DbFs::to_linear)
        .map_or(0.0, GainLinear::as_f32)
}

pub fn linear_to_db(linear: f32) -> f32 {
    if linear <= 1e-6 {
        return -120.0;
    }
    GainLinear::new(linear).map_or(-120.0, |g| g.to_db().as_f32())
}

pub fn taper_to_gain_db(taper: f32) -> f32 {
    let t = taper.clamp(0.0, 1.0);
    if t <= 0.001 {
        return -96.0;
    }
    if t <= 0.75 {
        let norm = t / 0.75;
        -60.0 + 60.0 * norm
    } else {
        let norm = (t - 0.75) / 0.25;
        12.0 * norm
    }
}

pub fn gain_db_to_taper(db: f32) -> f32 {
    if db <= -60.0 {
        return 0.0;
    }
    if db <= 0.0 {
        ((db + 60.0) / 60.0) * 0.75
    } else {
        0.75 + (db.min(12.0) / 12.0) * 0.25
    }
}

pub fn effective_band_mask(solo_mask: u8, mute_mask: u8) -> u8 {
    let solo = solo_mask & FULL_BAND_MASK;
    let mute = mute_mask & FULL_BAND_MASK;
    let base = if solo != 0 { solo } else { FULL_BAND_MASK };
    base & !mute
}

pub fn butterworth_hpf_coeffs(freq_hz: f64, sample_rate_hz: f64) -> BiquadCoeffs {
    let nyquist = sample_rate_hz * 0.5;
    let fc = freq_hz.clamp(5.0, nyquist * 0.95);
    let omega = 2.0 * PI * fc / sample_rate_hz;
    let cos_w = omega.cos();
    let alpha = omega.sin() / (2.0 * FRAC_1_SQRT_2);
    let a0 = 1.0 + alpha;
    let inv_a0 = 1.0 / a0;
    BiquadCoeffs {
        b0: ((1.0 + cos_w) * 0.5) * inv_a0,
        b1: -(1.0 + cos_w) * inv_a0,
        b2: ((1.0 + cos_w) * 0.5) * inv_a0,
        a1: (-2.0 * cos_w) * inv_a0,
        a2: (1.0 - alpha) * inv_a0,
    }
}

pub fn butterworth_lpf_coeffs(freq_hz: f64, sample_rate_hz: f64) -> BiquadCoeffs {
    let nyquist = sample_rate_hz * 0.5;
    let fc = freq_hz.clamp(20.0, nyquist * 0.95);
    let omega = 2.0 * PI * fc / sample_rate_hz;
    let cos_w = omega.cos();
    let alpha = omega.sin() / (2.0 * FRAC_1_SQRT_2);
    let a0 = 1.0 + alpha;
    let inv_a0 = 1.0 / a0;
    BiquadCoeffs {
        b0: ((1.0 - cos_w) * 0.5) * inv_a0,
        b1: (1.0 - cos_w) * inv_a0,
        b2: ((1.0 - cos_w) * 0.5) * inv_a0,
        a1: (-2.0 * cos_w) * inv_a0,
        a2: (1.0 - alpha) * inv_a0,
    }
}

#[derive(Debug, Clone, Copy)]
struct BandFilterCell {
    use_hpf: bool,
    use_lpf: bool,
    hpf: BiquadCoeffs,
    lpf: BiquadCoeffs,
    states_l: [BiquadState; 4],
    states_r: [BiquadState; 4],
}

impl BandFilterCell {
    fn new(lo_hz: f64, hi_hz: f64, sample_rate_hz: f64, is_first: bool, is_last: bool) -> Self {
        let nyquist = sample_rate_hz * 0.5;
        let use_hpf = !is_first && lo_hz > 15.0 && lo_hz < nyquist * 0.92;
        let use_lpf = !is_last && hi_hz < nyquist * 0.92;
        let hpf = if use_hpf {
            butterworth_hpf_coeffs(lo_hz, sample_rate_hz)
        } else {
            BiquadCoeffs::identity()
        };
        let lpf = if use_lpf {
            butterworth_lpf_coeffs(hi_hz, sample_rate_hz)
        } else {
            BiquadCoeffs::identity()
        };
        Self {
            use_hpf,
            use_lpf,
            hpf,
            lpf,
            states_l: [BiquadState::default(); 4],
            states_r: [BiquadState::default(); 4],
        }
    }

    fn reset(&mut self) {
        for st in &mut self.states_l {
            st.reset();
        }
        for st in &mut self.states_r {
            st.reset();
        }
    }

    #[inline]
    fn process_stereo(&mut self, l: f64, r: f64) -> (f64, f64) {
        let mut out_l = l;
        let mut out_r = r;
        if self.use_hpf {
            out_l = self.states_l[0].process_sample(&self.hpf, out_l);
            out_l = self.states_l[1].process_sample(&self.hpf, out_l);
            out_r = self.states_r[0].process_sample(&self.hpf, out_r);
            out_r = self.states_r[1].process_sample(&self.hpf, out_r);
        }
        if self.use_lpf {
            out_l = self.states_l[2].process_sample(&self.lpf, out_l);
            out_l = self.states_l[3].process_sample(&self.lpf, out_l);
            out_r = self.states_r[2].process_sample(&self.lpf, out_r);
            out_r = self.states_r[3].process_sample(&self.lpf, out_r);
        }
        (out_l, out_r)
    }
}

pub struct MonitorDsp {
    sample_rate_hz: f64,
    mode: MonitorMode,
    solo_mask: u8,
    mute_mask: u8,
    band_cells: [BandFilterCell; MONITOR_BAND_COUNT],
    hpf_enabled: bool,
    hpf_freq_hz: f64,
    hpf_coeffs: BiquadCoeffs,
    hpf_states: [BiquadState; 2],
    lpf_enabled: bool,
    lpf_freq_hz: f64,
    lpf_coeffs: BiquadCoeffs,
    lpf_states: [BiquadState; 2],
    eq_enabled: bool,
    eq_preamp_lin: f64,
    eq_band_count: usize,
    eq_coeffs: [BiquadCoeffs; MAX_EQ_BANDS],
    eq_states_l: [BiquadState; MAX_EQ_BANDS],
    eq_states_r: [BiquadState; MAX_EQ_BANDS],
    target_gain_lin: f64,
    current_gain_lin: f64,
    gain_smooth_coeff: f64,
    limiter_enabled: bool,
    limiter_ceiling_lin: f64,
    limiter_gain: f64,
    limiter_release_coeff: f64,
    last_gain_reduction_db: f32,
}

impl MonitorDsp {
    pub fn new(sample_rate_hz: f64) -> Self {
        let sr = if sample_rate_hz.is_finite() && sample_rate_hz >= 8000.0 {
            sample_rate_hz
        } else {
            48_000.0
        };
        let band_cells = Self::build_band_cells(sr);
        let hpf_freq_hz = 80.0;
        let lpf_freq_hz = 16_000.0;
        let gain_smooth_coeff = (-1.0 / (0.005 * sr)).exp();
        let limiter_release_coeff = (-1.0 / (0.060 * sr)).exp();

        Self {
            sample_rate_hz: sr,
            mode: MonitorMode::Lr,
            solo_mask: 0,
            mute_mask: 0,
            band_cells,
            hpf_enabled: false,
            hpf_freq_hz,
            hpf_coeffs: butterworth_hpf_coeffs(hpf_freq_hz, sr),
            hpf_states: [BiquadState::default(); 2],
            lpf_enabled: false,
            lpf_freq_hz,
            lpf_coeffs: butterworth_lpf_coeffs(lpf_freq_hz, sr),
            lpf_states: [BiquadState::default(); 2],
            eq_enabled: false,
            eq_preamp_lin: 1.0,
            eq_band_count: 0,
            eq_coeffs: [BiquadCoeffs::identity(); MAX_EQ_BANDS],
            eq_states_l: [BiquadState::default(); MAX_EQ_BANDS],
            eq_states_r: [BiquadState::default(); MAX_EQ_BANDS],
            target_gain_lin: 1.0,
            current_gain_lin: 1.0,
            gain_smooth_coeff,
            limiter_enabled: true,
            limiter_ceiling_lin: f64::from(db_to_linear(-0.3)),
            limiter_gain: 1.0,
            limiter_release_coeff,
            last_gain_reduction_db: 0.0,
        }
    }

    fn build_band_cells(sr: f64) -> [BandFilterCell; MONITOR_BAND_COUNT] {
        [
            BandFilterCell::new(
                DEFAULT_BAND_EDGES_HZ[0],
                DEFAULT_BAND_EDGES_HZ[1],
                sr,
                true,
                false,
            ),
            BandFilterCell::new(
                DEFAULT_BAND_EDGES_HZ[1],
                DEFAULT_BAND_EDGES_HZ[2],
                sr,
                false,
                false,
            ),
            BandFilterCell::new(
                DEFAULT_BAND_EDGES_HZ[2],
                DEFAULT_BAND_EDGES_HZ[3],
                sr,
                false,
                false,
            ),
            BandFilterCell::new(
                DEFAULT_BAND_EDGES_HZ[3],
                DEFAULT_BAND_EDGES_HZ[4],
                sr,
                false,
                false,
            ),
            BandFilterCell::new(
                DEFAULT_BAND_EDGES_HZ[4],
                DEFAULT_BAND_EDGES_HZ[5],
                sr,
                false,
                true,
            ),
        ]
    }

    pub fn sample_rate_hz(&self) -> f64 {
        self.sample_rate_hz
    }

    pub fn set_mode(&mut self, mode: MonitorMode) {
        self.mode = mode;
    }

    pub fn mode(&self) -> MonitorMode {
        self.mode
    }

    pub fn set_band_masks(&mut self, solo_mask: u8, mute_mask: u8) {
        self.solo_mask = solo_mask & FULL_BAND_MASK;
        self.mute_mask = mute_mask & FULL_BAND_MASK;
    }

    pub fn set_hpf(&mut self, enabled: bool, freq_hz: f32) {
        let clamped = f64::from(freq_hz).clamp(20.0, 1000.0);
        let changed = (clamped - self.hpf_freq_hz).abs() > 0.1;
        self.hpf_enabled = enabled;
        if changed {
            self.hpf_freq_hz = clamped;
            self.hpf_coeffs = butterworth_hpf_coeffs(clamped, self.sample_rate_hz);
        }
        if !enabled {
            self.hpf_states[0].reset();
            self.hpf_states[1].reset();
        }
    }

    pub fn set_lpf(&mut self, enabled: bool, freq_hz: f32) {
        let clamped = f64::from(freq_hz).clamp(1000.0, 22_000.0);
        let changed = (clamped - self.lpf_freq_hz).abs() > 0.1;
        self.lpf_enabled = enabled;
        if changed {
            self.lpf_freq_hz = clamped;
            self.lpf_coeffs = butterworth_lpf_coeffs(clamped, self.sample_rate_hz);
        }
        if !enabled {
            self.lpf_states[0].reset();
            self.lpf_states[1].reset();
        }
    }

    pub fn set_master_gain_db(&mut self, db: f32) {
        let clamped = db.clamp(-96.0, 12.0);
        self.target_gain_lin = f64::from(db_to_linear(clamped));
    }

    pub fn set_master_gain_db_immediate(&mut self, db: f32) {
        self.set_master_gain_db(db);
        self.current_gain_lin = self.target_gain_lin;
    }

    pub fn set_limiter(&mut self, enabled: bool, ceiling_db: f32) {
        self.limiter_enabled = enabled;
        let clamped = ceiling_db.clamp(-12.0, 0.0);
        self.limiter_ceiling_lin = f64::from(db_to_linear(clamped));
    }

    pub fn set_eq_enabled(&mut self, enabled: bool) {
        self.eq_enabled = enabled;
    }

    pub fn set_eq_preamp_db(&mut self, preamp_db: f32) {
        self.eq_preamp_lin = f64::from(db_to_linear(preamp_db.clamp(-30.0, 24.0)));
    }

    pub fn set_eq_band_count(&mut self, count: usize) {
        let new_count = count.min(MAX_EQ_BANDS);
        for idx in new_count..MAX_EQ_BANDS {
            self.eq_coeffs[idx] = BiquadCoeffs::identity();
            self.eq_states_l[idx].reset();
            self.eq_states_r[idx].reset();
        }
        self.eq_band_count = new_count;
    }

    pub fn set_eq_band_coeffs(&mut self, index: usize, coeffs: BiquadCoeffs) {
        if index < MAX_EQ_BANDS {
            self.eq_coeffs[index] = coeffs;
        }
    }

    pub fn apply_prepared_eq(&mut self, profile: &PreparedEqProfile, enabled: bool) {
        self.eq_enabled = enabled;
        self.set_eq_preamp_db(profile.effective_preamp_db());
        self.set_eq_band_count(profile.band_count);
        for idx in 0..profile.band_count {
            self.eq_coeffs[idx] = profile.coeffs[idx];
            self.eq_states_l[idx].reset();
            self.eq_states_r[idx].reset();
        }
    }

    pub fn reset_states(&mut self) {
        self.hpf_states[0].reset();
        self.hpf_states[1].reset();
        self.lpf_states[0].reset();
        self.lpf_states[1].reset();
        for cell in &mut self.band_cells {
            cell.reset();
        }
        for idx in 0..MAX_EQ_BANDS {
            self.eq_states_l[idx].reset();
            self.eq_states_r[idx].reset();
        }
        self.limiter_gain = 1.0;
        self.last_gain_reduction_db = 0.0;
    }

    pub fn last_gain_reduction_db(&self) -> f32 {
        self.last_gain_reduction_db
    }

    #[inline]
    pub fn process_frame(&mut self, in_l: f32, in_r: f32) -> (f32, f32) {
        let mut l = f64::from(in_l);
        let mut r = f64::from(in_r);

        if self.hpf_enabled {
            l = self.hpf_states[0].process_sample(&self.hpf_coeffs, l);
            r = self.hpf_states[1].process_sample(&self.hpf_coeffs, r);
        }
        if self.lpf_enabled {
            l = self.lpf_states[0].process_sample(&self.lpf_coeffs, l);
            r = self.lpf_states[1].process_sample(&self.lpf_coeffs, r);
        }

        self.current_gain_lin = self.target_gain_lin
            + self.gain_smooth_coeff * (self.current_gain_lin - self.target_gain_lin);
        l *= self.current_gain_lin;
        r *= self.current_gain_lin;

        if self.eq_enabled && self.eq_band_count > 0 {
            l *= self.eq_preamp_lin;
            r *= self.eq_preamp_lin;
            for idx in 0..self.eq_band_count {
                let coeffs = &self.eq_coeffs[idx];
                l = self.eq_states_l[idx].process_sample(coeffs, l);
                r = self.eq_states_r[idx].process_sample(coeffs, r);
            }
        }

        let mask = effective_band_mask(self.solo_mask, self.mute_mask);
        if mask == 0 {
            l = 0.0;
            r = 0.0;
        } else if mask != FULL_BAND_MASK {
            let mut sum_l = 0.0_f64;
            let mut sum_r = 0.0_f64;
            for (idx, cell) in self.band_cells.iter_mut().enumerate() {
                if (mask & (1 << idx)) != 0 {
                    let (bl, br) = cell.process_stereo(l, r);
                    sum_l += bl;
                    sum_r += br;
                }
            }
            l = sum_l;
            r = sum_r;
        }

        let (mut out_l, mut out_r) = self.mode.apply(l as f32, r as f32);

        if self.limiter_enabled {
            let peak = f64::from(out_l.abs().max(out_r.abs()));
            let desired_gain = if peak > self.limiter_ceiling_lin && peak > 1e-12 {
                self.limiter_ceiling_lin / peak
            } else {
                1.0
            };
            if desired_gain < self.limiter_gain {
                self.limiter_gain = desired_gain;
            } else {
                self.limiter_gain =
                    desired_gain + self.limiter_release_coeff * (self.limiter_gain - desired_gain);
            }
            let lim = self.limiter_gain as f32;
            let ceil = self.limiter_ceiling_lin as f32;
            out_l = (out_l * lim).clamp(-ceil, ceil);
            out_r = (out_r * lim).clamp(-ceil, ceil);
            self.last_gain_reduction_db = if self.limiter_gain < 0.9999 {
                linear_to_db(lim)
            } else {
                0.0
            };
        } else {
            self.last_gain_reduction_db = 0.0;
        }

        (out_l, out_r)
    }

    pub fn process_interleaved_in_place(&mut self, stereo_interleaved: &mut [f32]) -> f32 {
        let mut worst_gr_db = 0.0_f32;
        for frame in stereo_interleaved.as_chunks_mut::<2>().0 {
            let (l, r) = self.process_frame(frame[0], frame[1]);
            frame[0] = l;
            frame[1] = r;
            if self.last_gain_reduction_db < worst_gr_db {
                worst_gr_db = self.last_gain_reduction_db;
            }
        }
        worst_gr_db
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn monitor_matrix_all_six_modes_exact() {
        let (l, r) = (0.8_f32, -0.2_f32);
        assert_eq!(MonitorMode::Lr.apply(l, r), (0.8, -0.2));
        assert_eq!(MonitorMode::Swap.apply(l, r), (-0.2, 0.8));
        assert_eq!(MonitorMode::Left.apply(l, r), (0.8, 0.8));
        assert_eq!(MonitorMode::Right.apply(l, r), (-0.2, -0.2));
        let (ml, mr) = MonitorMode::Mid.apply(l, r);
        assert!((ml - 0.3).abs() < 1e-6 && (mr - 0.3).abs() < 1e-6);
        let (sl, sr) = MonitorMode::Side.apply(l, r);
        assert!((sl - 0.5).abs() < 1e-6 && (sr - 0.5).abs() < 1e-6);
    }

    #[test]
    fn crossover_solo_attenuates_out_of_band_tone() {
        let sr = 48_000.0;
        let mut dsp = MonitorDsp::new(sr);
        dsp.set_limiter(false, 0.0);
        dsp.set_band_masks(0b00001, 0);
        let mut low_rms = 0.0_f64;
        let mut high_rms = 0.0_f64;
        for i in 0..4800 {
            let t = i as f64 / sr;
            let low = (2.0 * PI * 40.0 * t).sin() as f32;
            let (ol, _) = dsp.process_frame(low, low);
            if i >= 1200 {
                low_rms += f64::from(ol) * f64::from(ol);
            }
        }
        dsp.reset_states();
        for i in 0..4800 {
            let t = i as f64 / sr;
            let high = (2.0 * PI * 3000.0 * t).sin() as f32;
            let (ol, _) = dsp.process_frame(high, high);
            if i >= 1200 {
                high_rms += f64::from(ol) * f64::from(ol);
            }
        }
        let ratio_db = 10.0 * (low_rms / high_rms.max(1e-18)).log10();
        assert!(ratio_db > 30.0);
    }

    #[test]
    fn autoeq_preset_and_brickwall_limiter_enforce_ceiling() -> Result<(), DspChainError> {
        let mut dsp = MonitorDsp::new(48_000.0);
        let profile = PreparedEqProfile::from_preset_text(
            builtin_harman_preset_text(),
            Some("Harman.txt"),
            48_000.0,
            true,
        )?;
        assert_eq!(profile.band_count, 5);
        dsp.apply_prepared_eq(&profile, true);
        dsp.set_master_gain_db_immediate(12.0);
        dsp.set_limiter(true, -0.5);
        let ceiling = db_to_linear(-0.5);
        for i in 0..1024 {
            let s = (2.0 * PI * 1000.0 * (i as f64) / 48_000.0).sin() as f32;
            let (ol, or) = dsp.process_frame(s, s);
            assert!(ol.abs() <= ceiling + 1e-5);
            assert!(or.abs() <= ceiling + 1e-5);
        }
        assert!(dsp.last_gain_reduction_db() < -1.0);
        Ok(())
    }
}
