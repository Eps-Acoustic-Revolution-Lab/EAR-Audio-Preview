use std::f32::consts::{FRAC_PI_2, FRAC_PI_4, PI as PI_F32, SQRT_2 as SQRT_2_F32, TAU as TAU_F32};
use std::f64::consts::{LN_10, LN_2};

use ear_dsp::biquad::{
    band_frequency_response_db, compute_listen_match_db, total_eq_response_db, EqFilterBand,
};
use ear_dsp::fft::Complex32;
pub use ear_dsp::interpolation::{quintic_bspline_smooth_into, ModifiedAkima};

pub const LIVE_RELEASE_DBPS_MIN: f64 = 0.5;
pub const LIVE_RELEASE_DBPS_MAX: f64 = 36.0;
pub const LIVE_RELEASE_DBPS_DEFAULT: f64 = 15.0;
pub const LIVE_FRAME_RATE: f64 = 60.0;
pub const LIVE_SPECTRUM_PEAK_HOLD_SEC_MIN: f64 = 0.0;
pub const LIVE_SPECTRUM_PEAK_HOLD_SEC_MAX: f64 = 3.0;
pub const SPECTRAL_PEAK_DISPLAY_CHASE_K: f32 = 2.5;
pub const CORR_ENERGY_FLOOR: f64 = 1e-12;
pub const CORR_FREQ_MIN_HZ: f64 = 20.0;
pub const CORR_FREQ_MAX_HZ: f64 = 20_000.0;
pub const POLAR_BIN_COUNT: usize = 120;
pub const POLAR_LEVEL_DISPLAY_HEADROOM: f32 = SQRT_2_F32;
pub const POLAR_LEVEL_SCALE_RELEASE_RATIO: f64 = 0.22;
pub const POLAR_SAMPLE_RADIUS_GAMMA_MIN: f32 = 0.1;
pub const POLAR_SAMPLE_RADIUS_GAMMA_MAX: f32 = 1.0;
pub const POLAR_SAMPLE_RADIUS_GAMMA_DEFAULT: f32 = 0.5;
pub const POLAR_SAMPLE_FILL_BRIGHTNESS_MAX: u8 = 50;
pub const POLAR_SAMPLE_FILL_BRIGHTNESS_DEFAULT: u8 = 10;

pub fn clamp_release_db_per_sec(value: f64) -> f64 {
    if !value.is_finite() {
        return LIVE_RELEASE_DBPS_DEFAULT;
    }
    let clamped = value.clamp(LIVE_RELEASE_DBPS_MIN, LIVE_RELEASE_DBPS_MAX);
    (clamped * 2.0).round() * 0.5
}

pub fn release_time_constant_sec(release_db_per_sec: f64) -> f64 {
    20.0 / (LN_10 * clamp_release_db_per_sec(release_db_per_sec))
}

pub fn ema_decay_from_time_constant(tau_sec: f64, dt_sec: f64) -> f64 {
    (-dt_sec.max(0.0) / tau_sec.max(1e-6)).exp()
}

pub fn ema_decay_from_release_db_per_sec(release_db_per_sec: f64, fps: f64) -> f64 {
    let tau = release_time_constant_sec(release_db_per_sec);
    (-1.0 / (fps.max(1.0) * tau)).exp()
}

pub fn ema_decay_from_release_dt(release_db_per_sec: f64, dt_sec: f64) -> f64 {
    ema_decay_from_time_constant(release_time_constant_sec(release_db_per_sec), dt_sec)
}

pub fn peak_fall_db_per_frame_from_release(release_db_per_sec: f64, fps: f64) -> f64 {
    clamp_release_db_per_sec(release_db_per_sec) / fps.max(1.0)
}

pub fn clamp_live_spectrum_peak_hold_sec(value: f64) -> f64 {
    if !value.is_finite() {
        return 0.0;
    }
    let clamped = value.clamp(
        LIVE_SPECTRUM_PEAK_HOLD_SEC_MIN,
        LIVE_SPECTRUM_PEAK_HOLD_SEC_MAX,
    );
    (clamped * 20.0).round() / 20.0
}

pub fn scatter_alpha_decay_from_release_db_per_sec(release_db_per_sec: f64, fps: f64) -> f64 {
    let right = clamp_release_db_per_sec(release_db_per_sec);
    10.0_f64.powf(-right / (20.0 * fps.max(1.0)))
}

pub fn scatter_fade_overlay_alpha_from_release_db_per_sec(
    release_db_per_sec: f64,
    fps: f64,
) -> f64 {
    1.0 - scatter_alpha_decay_from_release_db_per_sec(release_db_per_sec, fps)
}

pub fn step_spectral_peak_display(
    peak_logical: f32,
    peak_display_prev: f32,
    peak_fall_db_per_frame: f32,
    chase_k: f32,
) -> f32 {
    if !peak_logical.is_finite() {
        return peak_display_prev;
    }
    if !peak_display_prev.is_finite() {
        return peak_logical;
    }
    if peak_logical >= peak_display_prev {
        return peak_logical;
    }
    let chase_db = peak_fall_db_per_frame.max(0.0) * chase_k.max(0.0);
    peak_logical.max(peak_display_prev - chase_db)
}

pub fn step_polar_peak_display_linear(
    peak_logical_lin: f32,
    peak_display_prev_lin: f32,
    peak_fall_db_per_frame: f32,
    chase_k: f32,
) -> f32 {
    if !peak_logical_lin.is_finite() {
        return peak_display_prev_lin;
    }
    if !peak_display_prev_lin.is_finite() {
        return peak_logical_lin;
    }
    let logical_db = (20.0 * f64::from(peak_logical_lin).max(1e-18).log10()) as f32;
    let prev_db = (20.0 * f64::from(peak_display_prev_lin).max(1e-18).log10()) as f32;
    let next_db = step_spectral_peak_display(logical_db, prev_db, peak_fall_db_per_frame, chase_k);
    10.0_f64.powf(f64::from(next_db) / 20.0) as f32
}

pub fn smooth_peak_display_along_bins_into(src: &[f32], dst: &mut [f32]) {
    let n = src.len().min(dst.len());
    let w_edge = 0.12_f32;
    let w_ctr = 1.0 - 2.0 * w_edge;
    if n < 2 {
        if n == 1 {
            dst[0] = src[0];
        }
        return;
    }
    dst[0] = (1.0 - w_edge) * src[0] + w_edge * src[1];
    for i in 1..(n - 1) {
        dst[i] = w_edge * src[i - 1] + w_ctr * src[i] + w_edge * src[i + 1];
    }
    dst[n - 1] = w_edge * src[n - 2] + (1.0 - w_edge) * src[n - 1];
}

pub fn smooth_peak_display_circular_bins_into(src: &[f32], dst: &mut [f32]) {
    let n = src.len().min(dst.len());
    let w_edge = 0.12_f32;
    let w_ctr = 1.0 - 2.0 * w_edge;
    if n < 2 {
        if n == 1 {
            dst[0] = src[0];
        }
        return;
    }
    for i in 0..n {
        let im = (i + n - 1) % n;
        let ip = (i + 1) % n;
        dst[i] = w_edge * src[im] + w_ctr * src[i] + w_edge * src[ip];
    }
}

pub fn normalized_cross_spectrum_real(l_re: f64, l_im: f64, r_re: f64, r_im: f64) -> f64 {
    let cross_re = l_re * r_re + l_im * r_im;
    let mag_prod = l_re.hypot(l_im) * r_re.hypot(r_im);
    if mag_prod < CORR_ENERGY_FLOOR {
        return 0.0;
    }
    (cross_re / mag_prod).clamp(-1.0, 1.0)
}

#[derive(Debug, Default)]
pub struct PhaseCorrScratch {
    src_xs: Vec<f64>,
    src_ys: Vec<f64>,
    src_weights: Vec<f64>,
    resampled: Vec<f32>,
    smoothed: Vec<f32>,
}

impl PhaseCorrScratch {
    pub fn with_capacity(max_bins: usize, curve_points: usize) -> Self {
        Self {
            src_xs: Vec::with_capacity(max_bins),
            src_ys: Vec::with_capacity(max_bins),
            src_weights: Vec::with_capacity(max_bins),
            resampled: vec![0.0; curve_points],
            smoothed: vec![0.0; curve_points],
        }
    }
}

pub fn log_freq_points(min_hz: f64, max_hz: f64, count: usize) -> Vec<f64> {
    if count == 0 {
        return Vec::new();
    }
    if count == 1 {
        return vec![min_hz.max(1.0)];
    }
    let lo = min_hz.max(1.0).log10();
    let hi = max_hz.max(min_hz.max(1.0) * 1.0001).log10();
    let denom = (count - 1) as f64;
    let mut pts = Vec::with_capacity(count);
    for i in 0..count {
        pts.push(10.0_f64.powf(lo + ((i as f64) / denom) * (hi - lo)));
    }
    pts
}

#[allow(clippy::too_many_arguments)]
pub fn compute_rho_curve_from_spectra(
    spec_l: &[Complex32],
    spec_r: &[Complex32],
    sample_rate_hz: f64,
    fft_size: usize,
    dst_freqs_hz: &[f64],
    out_rho: &mut [f32],
    out_valid: &mut [bool],
    scratch: &mut PhaseCorrScratch,
) -> f32 {
    let n_out = dst_freqs_hz.len().min(out_rho.len()).min(out_valid.len());
    if n_out == 0 || fft_size < 4 || sample_rate_hz <= 0.0 {
        return 0.0;
    }
    let bin_count = spec_l.len().min(spec_r.len()).min(fft_size / 2);
    let bin_hz = sample_rate_hz / (fft_size as f64);
    let max_f = CORR_FREQ_MAX_HZ.min(sample_rate_hz * 0.5);

    scratch.src_xs.clear();
    scratch.src_ys.clear();
    scratch.src_weights.clear();

    let mut weight_sum = 0.0_f64;
    let mut rho_weighted = 0.0_f64;

    for k in 0..bin_count {
        let f = ((k as f64) + 0.5) * bin_hz;
        if f < CORR_FREQ_MIN_HZ || f > max_f {
            continue;
        }
        let l_re = f64::from(spec_l[k].re);
        let l_im = f64::from(spec_l[k].im);
        let r_re = f64::from(spec_r[k].re);
        let r_im = f64::from(spec_r[k].im);
        let rho = normalized_cross_spectrum_real(l_re, l_im, r_re, r_im);
        let w = l_re.hypot(l_im) * r_re.hypot(r_im);
        scratch.src_xs.push(f);
        scratch.src_ys.push(rho);
        scratch.src_weights.push(w);
        if w > CORR_ENERGY_FLOOR {
            rho_weighted += rho * w;
            weight_sum += w;
        }
    }

    let broadband_rho = if weight_sum > CORR_ENERGY_FLOOR {
        (rho_weighted / weight_sum).clamp(-1.0, 1.0) as f32
    } else {
        0.0
    };

    if scratch.src_xs.len() < 2 {
        out_rho[..n_out].fill(0.0);
        out_valid[..n_out].fill(false);
        return broadband_rho;
    }

    if scratch.resampled.len() != n_out {
        scratch.resampled.resize(n_out, 0.0);
        scratch.smoothed.resize(n_out, 0.0);
    }

    if let Ok(makima) = ModifiedAkima::new(&scratch.src_xs, &scratch.src_ys) {
        if makima
            .resample_into(&dst_freqs_hz[..n_out], &mut scratch.resampled)
            .is_ok()
        {
            let _ = quintic_bspline_smooth_into(&scratch.resampled, &mut scratch.smoothed);
        }
    }

    let mut cursor = 0_usize;
    let src_len = scratch.src_xs.len();
    for i in 0..n_out {
        let f_target = dst_freqs_hz[i];
        while cursor + 1 < src_len && scratch.src_xs[cursor + 1] <= f_target {
            cursor += 1;
        }
        let w0 = scratch.src_weights[cursor];
        let w1 = if cursor + 1 < src_len {
            scratch.src_weights[cursor + 1]
        } else {
            w0
        };
        let valid = f_target <= max_f && (w0.max(w1) > CORR_ENERGY_FLOOR);
        out_valid[i] = valid;
        out_rho[i] = if valid {
            let v = scratch.smoothed[i];
            if v.is_finite() {
                v.clamp(-1.0, 1.0)
            } else {
                0.0
            }
        } else {
            0.0
        };
    }

    broadband_rho
}

pub fn stereo_field_angle_rad(l: f32, r: f32) -> f32 {
    let mid = l + r;
    let side = if mid < 0.0 { r - l } else { l - r };
    FRAC_PI_2 + side.atan2(mid.abs())
}

pub fn stereo_field_magnitude(l: f32, r: f32) -> f32 {
    l.hypot(r)
}

pub fn is_in_phase_stereo_angle(theta: f32) -> bool {
    let t = theta.rem_euclid(TAU_F32);
    (FRAC_PI_4..=(3.0 * FRAC_PI_4)).contains(&t)
}

pub fn polar_bin_to_angle_rad(bin_index: usize, num_bins: usize) -> f32 {
    if num_bins == 0 {
        return FRAC_PI_2;
    }
    PI_F32 * ((bin_index as f32) + 0.5) / (num_bins as f32)
}

pub fn interpolate_polar_rms_at_angle(bins: &[f32], theta: f32) -> f32 {
    let n = bins.len();
    if n < 2 {
        return if n == 1 { bins[0] } else { 0.0 };
    }
    let t = theta.clamp(0.0, PI_F32);
    let f = ((t / PI_F32) * (n as f32) - 0.5).clamp(0.0, (n - 1) as f32);
    let i0 = (f.floor() as usize).min(n - 2);
    let frac = f - (i0 as f32);
    bins[i0] * (1.0 - frac) + bins[i0 + 1] * frac
}

pub fn clamp_polar_sample_radius_gamma(gamma: f32) -> f32 {
    if !gamma.is_finite() {
        return POLAR_SAMPLE_RADIUS_GAMMA_DEFAULT;
    }
    let clamped = gamma.clamp(POLAR_SAMPLE_RADIUS_GAMMA_MIN, POLAR_SAMPLE_RADIUS_GAMMA_MAX);
    (clamped * 20.0).round() / 20.0
}

pub fn clamp_polar_sample_fill_brightness_pct(pct: f32) -> u8 {
    if !pct.is_finite() {
        return POLAR_SAMPLE_FILL_BRIGHTNESS_DEFAULT;
    }
    pct.round()
        .clamp(0.0, f32::from(POLAR_SAMPLE_FILL_BRIGHTNESS_MAX)) as u8
}

pub fn polar_sample_fill_alpha(base: f32, brightness_pct: u8) -> f32 {
    let boost = 1.0 + f32::from(brightness_pct.min(POLAR_SAMPLE_FILL_BRIGHTNESS_MAX)) / 100.0;
    (base * boost).clamp(0.0, 1.0)
}

pub fn polar_sample_display_radius(mag: f32, gamma: f32) -> f32 {
    let g = clamp_polar_sample_radius_gamma(gamma);
    mag.clamp(0.0, 1.0).powf(g).min(1.0)
}

pub fn compute_instant_polar_bins(l_buf: &[f32], r_buf: &[f32], out: &mut [f32], stride: usize) {
    out.fill(0.0);
    let num_bins = out.len();
    let n = l_buf.len().min(r_buf.len());
    if num_bins == 0 || n == 0 {
        return;
    }
    let step = stride.max(1);
    let mut sum_sq = [0.0_f64; POLAR_BIN_COUNT];
    let mut counts = [0_u32; POLAR_BIN_COUNT];
    let bins = num_bins.min(POLAR_BIN_COUNT);

    let mut i = 0_usize;
    while i < n {
        let l = l_buf[i];
        let r = r_buf[i];
        let energy = f64::from(l) * f64::from(l) + f64::from(r) * f64::from(r);
        if energy >= 1e-18 {
            let theta = stereo_field_angle_rad(l, r);
            let idx = (((theta / PI_F32) * (bins as f32)).floor() as usize).min(bins - 1);
            sum_sq[idx] += energy;
            counts[idx] += 1;
        }
        i += step;
    }
    for idx in 0..bins {
        if counts[idx] > 0 {
            out[idx] = (sum_sq[idx] / f64::from(counts[idx])).sqrt() as f32;
        }
    }
}

pub fn apply_polar_directional_gate(bins: &mut [f32], floor_ratio: f32) {
    if !floor_ratio.is_finite() || floor_ratio <= 0.0 {
        return;
    }
    let mut max_val = 0.0_f32;
    for &v in bins.iter() {
        if v > max_val {
            max_val = v;
        }
    }
    if max_val < 1e-9 {
        return;
    }
    let floor = max_val * floor_ratio.clamp(0.0, 1.0);
    for v in bins.iter_mut() {
        if *v < floor {
            *v = 0.0;
        }
    }
}

pub fn shape_polar_instant_for_ballistics(
    instant: &mut [f32],
    scratch: &mut [f32],
    gate_floor_ratio: f32,
) {
    let n = instant.len().min(scratch.len());
    if n == 0 {
        return;
    }
    let _ = quintic_bspline_smooth_into(&instant[..n], &mut scratch[..n]);
    apply_polar_directional_gate(&mut scratch[..n], gate_floor_ratio);
    let _ = quintic_bspline_smooth_into(&scratch[..n], &mut instant[..n]);
}

pub fn update_polar_rms_peak(
    instant: &[f32],
    rms: &mut [f32],
    peak: &mut [f32],
    rms_decay: f32,
    peak_fall_db_per_frame: f32,
) {
    let n = instant.len().min(rms.len()).min(peak.len());
    let fall_scale = if peak_fall_db_per_frame > 0.0 {
        (1.0 - 10.0_f64.powf(-f64::from(peak_fall_db_per_frame) / 20.0)) as f32
    } else {
        0.0
    };
    let decay = rms_decay.clamp(0.0, 1.0);
    for i in 0..n {
        let v = instant[i];
        let pk = peak[i];
        if v >= pk {
            peak[i] = v;
        } else {
            peak[i] = v.max(pk - pk * fall_scale);
        }
        rms[i] = decay * rms[i] + (1.0 - decay) * v;
    }
}

pub fn polar_display_max(rms: &[f32], peak: &[f32]) -> f32 {
    let n = rms.len().min(peak.len());
    let mut m = 0.0_f32;
    for i in 0..n {
        m = m.max(rms[i]).max(peak[i]);
    }
    m
}

pub fn polar_level_display_scale_decay(release_db_per_sec: f64, dt_sec: f64) -> f32 {
    let right = (clamp_release_db_per_sec(release_db_per_sec) * POLAR_LEVEL_SCALE_RELEASE_RATIO)
        .max(LIVE_RELEASE_DBPS_MIN);
    ema_decay_from_release_dt(right, dt_sec) as f32
}

pub fn polar_level_draw_norm(smoothed_scale: f32) -> f32 {
    if !smoothed_scale.is_finite() || smoothed_scale <= 1e-8 {
        return 0.0;
    }
    1.0 / (smoothed_scale * POLAR_LEVEL_DISPLAY_HEADROOM)
}

pub fn polar_level_draw_length(value: f32, norm: f32) -> f32 {
    (value * norm).clamp(0.0, 1.0)
}

pub fn update_polar_display_scale(scale: f32, rms: &[f32], peak: &[f32], scale_decay: f32) -> f32 {
    let m = polar_display_max(rms, peak);
    let d = scale_decay.clamp(0.0, 1.0);
    if m <= 1e-8 {
        d * scale
    } else {
        d * scale + (1.0 - d) * m
    }
}

pub fn spectrum_tilt_db(f_hz: f64, slope_db_per_oct: f64, f_ref_hz: f64) -> f64 {
    if slope_db_per_oct == 0.0 || !f_hz.is_finite() || f_hz <= 0.0 || f_ref_hz <= 0.0 {
        return 0.0;
    }
    slope_db_per_oct * ((f_hz / f_ref_hz).ln() / LN_2)
}

pub fn spectrum_tilt_db_above_floor(
    f_hz: f64,
    slope_db_per_oct: f64,
    raw_db: f64,
    floor_db: f64,
    blend_db: f64,
) -> f64 {
    let tilt = spectrum_tilt_db(f_hz, slope_db_per_oct, 1000.0);
    if tilt == 0.0 {
        return 0.0;
    }
    let w = ((raw_db - floor_db) / blend_db.max(1e-6)).clamp(0.0, 1.0);
    tilt * w
}

pub fn get_band_frequency_response_db(freq_hz: f64, band: &EqFilterBand) -> f64 {
    band_frequency_response_db(freq_hz, band)
}

pub fn get_total_eq_response_db(freq_hz: f64, preamp_db: f64, filters: &[EqFilterBand]) -> f64 {
    total_eq_response_db(freq_hz, preamp_db, filters)
}

pub fn get_listen_match_db(preamp_db: f64, filters: &[EqFilterBand]) -> f64 {
    compute_listen_match_db(preamp_db, filters, 20.0, 20_000.0, 96)
}

pub fn evaluate_eq_response_curve(
    freqs_hz: &[f64],
    preamp_db: f64,
    filters: &[EqFilterBand],
    out_db: &mut [f32],
) {
    let n = freqs_hz.len().min(out_db.len());
    for i in 0..n {
        out_db[i] = get_total_eq_response_db(freqs_hz[i], preamp_db, filters) as f32;
    }
}

pub fn evaluate_band_response_curve(freqs_hz: &[f64], band: &EqFilterBand, out_db: &mut [f32]) {
    let n = freqs_hz.len().min(out_db.len());
    for i in 0..n {
        out_db[i] = get_band_frequency_response_db(freqs_hz[i], band) as f32;
    }
}

#[cfg(test)]
mod tests {
    use ear_dsp::biquad::EqFilterType;

    use super::*;

    #[test]
    fn ballistics_match_extension_constants_and_formulas() {
        let tau = release_time_constant_sec(15.0);
        let expected_tau = 20.0 / (LN_10 * 15.0);
        assert!((tau - expected_tau).abs() < 1e-12);

        let d60 = ema_decay_from_release_db_per_sec(15.0, 60.0);
        let d_dt = ema_decay_from_time_constant(tau, 1.0 / 60.0);
        assert!((d60 - d_dt).abs() < 1e-12);
        assert!((clamp_release_db_per_sec(f64::NAN) - 15.0).abs() < 1e-12);
        assert!((clamp_release_db_per_sec(12.3) - 12.5).abs() < 1e-12);
        assert!((clamp_live_spectrum_peak_hold_sec(1.23) - 1.25).abs() < 1e-12);
    }

    #[test]
    fn spectral_peak_display_chase_and_three_tap_smoothing() {
        let rise = step_spectral_peak_display(-6.0, -18.0, 0.25, SPECTRAL_PEAK_DISPLAY_CHASE_K);
        assert!((rise - (-6.0)).abs() < 1e-6);

        let fall = step_spectral_peak_display(-30.0, -10.0, 0.25, SPECTRAL_PEAK_DISPLAY_CHASE_K);
        assert!((fall - (-10.625)).abs() < 1e-6);

        let src = [0.0_f32, 10.0, 0.0, 0.0];
        let mut dst = [0.0_f32; 4];
        smooth_peak_display_along_bins_into(&src, &mut dst);
        assert!((dst[0] - 1.2).abs() < 1e-5);
        assert!((dst[1] - 7.6).abs() < 1e-5);
        assert!((dst[2] - 1.2).abs() < 1e-5);
    }

    #[test]
    fn phase_corr_curve_tracks_in_phase_and_anti_phase_and_masks_silence() {
        let fft_size = 2048_usize;
        let bins = fft_size / 2 + 1;
        let mut spec_l = vec![Complex32::new(0.0, 0.0); bins];
        let mut spec_r = vec![Complex32::new(0.0, 0.0); bins];
        for k in 5..300 {
            spec_l[k] = Complex32::new(1.0, 0.5);
            spec_r[k] = if k < 60 {
                Complex32::new(1.0, 0.5)
            } else {
                Complex32::new(-1.0, -0.5)
            };
        }
        let freqs = log_freq_points(20.0, 20_000.0, 128);
        let mut out_rho = vec![0.0_f32; 128];
        let mut out_valid = vec![false; 128];
        let mut scratch = PhaseCorrScratch::with_capacity(bins, 128);
        let bb = compute_rho_curve_from_spectra(
            &spec_l,
            &spec_r,
            48_000.0,
            fft_size,
            &freqs,
            &mut out_rho,
            &mut out_valid,
            &mut scratch,
        );
        assert!(bb < 0.0);
        let low_idx = freqs.iter().position(|&f| f >= 400.0).unwrap_or(0);
        let mid_idx = freqs.iter().position(|&f| f >= 3000.0).unwrap_or(64);
        let hi_idx = freqs.len() - 1;
        assert!(out_valid[low_idx] && out_rho[low_idx] > 0.9);
        assert!(out_valid[mid_idx] && out_rho[mid_idx] < -0.9);
        assert!(!out_valid[hi_idx]);
    }

    #[test]
    fn polar_field_geometry_and_eq_response_parity() {
        assert!((stereo_field_angle_rad(0.5, 0.5) - FRAC_PI_2).abs() < 1e-5);
        assert!(is_in_phase_stereo_angle(FRAC_PI_2));
        assert!(!is_in_phase_stereo_angle(0.05));
        assert!((polar_sample_display_radius(0.25, 0.5) - 0.5).abs() < 1e-5);

        let filters = [
            EqFilterBand {
                enabled: true,
                filter_type: EqFilterType::Peaking,
                frequency_hz: 1000.0,
                gain_db: 6.0,
                q: 1.41,
            },
            EqFilterBand {
                enabled: true,
                filter_type: EqFilterType::LowShelf,
                frequency_hz: 105.0,
                gain_db: 4.0,
                q: 0.71,
            },
        ];
        let at_1k = get_total_eq_response_db(1000.0, -3.0, &filters);
        assert!((at_1k - 3.0).abs() < 0.05);
        let freqs = log_freq_points(20.0, 20_000.0, 64);
        let mut curve = vec![0.0_f32; 64];
        evaluate_eq_response_curve(&freqs, -3.0, &filters, &mut curve);
        assert!(
            (f64::from(curve[0]) - get_total_eq_response_db(freqs[0], -3.0, &filters)).abs() < 1e-5
        );
    }
}
