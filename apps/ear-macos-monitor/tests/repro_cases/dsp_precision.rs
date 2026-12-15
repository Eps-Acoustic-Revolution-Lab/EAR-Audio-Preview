use std::f64::consts::TAU;
use std::time::Instant;

use ear_dsp::biquad::BiquadCoeffs;
use ear_macos_monitor::metering::measure_offline_stereo_loudness;
use ear_macos_monitor::monitor_dsp::{butterworth_hpf_coeffs, butterworth_lpf_coeffs, MonitorDsp};

pub use super::dsp_precision_ext::{
    mac_045, mac_046, mac_047, mac_048, mac_049, mac_050, mac_051, mac_052, mac_053, mac_054,
};
use super::{extract_fn_body, read_app_file_or_empty, ProbeResult};

fn measure_sine_rms_db(dsp: &mut MonitorDsp, sr: f64, freq_hz: f64, amp: f32) -> f64 {
    let total = 9600_usize;
    let skip = 4800_usize;
    let mut sum_sq = 0.0_f64;
    for i in 0..total {
        let s = (TAU * freq_hz * (i as f64) / sr).sin() as f32 * amp;
        let (ol, _) = dsp.process_frame(s, s);
        if i >= skip {
            sum_sq += f64::from(ol) * f64::from(ol);
        }
    }
    let rms = (sum_sq / ((total - skip) as f64)).sqrt();
    let expected_rms = f64::from(amp) * std::f64::consts::FRAC_1_SQRT_2;
    20.0 * (rms / expected_rms.max(1e-18)).max(1e-12).log10()
}

pub fn mac_035() -> ProbeResult {
    let sr = 48_000.0;
    let test_freqs = [60.0, 240.0, 900.0];
    let mut max_err_db = 0.0_f64;
    let mut worst_hz = 60.0_f64;
    for freq in test_freqs {
        let mut dsp = MonitorDsp::new(sr);
        dsp.set_limiter(false, 0.0);
        dsp.set_band_masks(0b01111, 0);
        let err = measure_sine_rms_db(&mut dsp, sr, freq, 0.5).abs();
        if err > max_err_db {
            max_err_db = err;
            worst_hz = freq;
        }
    }
    ProbeResult::from_check(
        "MAC-035",
        max_err_db < 1.0,
        "crossover_sum_flatness_db",
        format!("max_ripple_db={max_err_db:.2} at {worst_hz:.0} Hz"),
        "4-band/5-band crossover sum stays within +/-1.0 dB across 60/240/900 Hz",
    )
}

pub fn mac_036() -> ProbeResult {
    let sr = 48_000.0;
    let mut dsp = MonitorDsp::new(sr);
    dsp.set_limiter(false, 0.0);
    dsp.set_band_masks(0b00001, 0);
    for i in 0..2048 {
        let s = (TAU * 40.0 * (i as f64) / sr).sin() as f32;
        let _ = dsp.process_frame(s, s);
    }
    dsp.set_band_masks(0b00010, 0);
    for _ in 0..2048 {
        let _ = dsp.process_frame(0.0, 0.0);
    }
    dsp.set_band_masks(0b00001, 0);
    let mut residual_peak = 0.0_f32;
    for _ in 0..64 {
        let (ol, _) = dsp.process_frame(0.0, 0.0);
        residual_peak = residual_peak.max(ol.abs());
    }
    ProbeResult::from_check(
        "MAC-036",
        residual_peak < 1e-4,
        "crossover_stale_state_discharge",
        format!("stale_discharge_peak={residual_peak:.5}"),
        "unsoloing/resoloing band does not discharge stale biquad energy (<1e-4)",
    )
}

pub fn mac_037() -> ProbeResult {
    let hpf_nan = butterworth_hpf_coeffs(f64::NAN, 48_000.0);
    let lpf_nan = butterworth_lpf_coeffs(f64::NAN, 48_000.0);
    let hpf_zero_sr = std::panic::catch_unwind(|| butterworth_hpf_coeffs(80.0, 0.0));
    let lpf_low_sr = std::panic::catch_unwind(|| butterworth_lpf_coeffs(1000.0, 20.0));
    let nan_out = !hpf_nan.b0.is_finite() || !lpf_nan.b0.is_finite();
    let panicked = hpf_zero_sr.is_err() || lpf_low_sr.is_err();
    ProbeResult::from_check(
        "MAC-037",
        !nan_out && !panicked,
        "butterworth_edge_stability",
        format!("nan_coeffs={nan_out}, panicked_on_low_sr={panicked}"),
        "butterworth_hpf/lpf_coeffs never panic and return finite identity on invalid inputs",
    )
}

pub fn mac_038() -> ProbeResult {
    let mut dsp = MonitorDsp::new(48_000.0);
    dsp.set_limiter(false, 0.0);
    dsp.set_hpf(true, 80.0);
    let _ = dsp.process_frame(1.0, 1.0);
    let mut hit_subnormal_f32 = false;
    for _ in 0..80_000 {
        let (ol, _) = dsp.process_frame(0.0, 0.0);
        if ol != 0.0 && ol.is_subnormal() {
            hit_subnormal_f32 = true;
            break;
        }
    }
    let src = read_app_file_or_empty("src/monitor_dsp.rs");
    let has_denormal_flush = src.contains("1e-15")
        || src.contains("1e-20")
        || src.contains("1e-30")
        || src.contains("flush_denormal")
        || src.contains("is_subnormal");
    ProbeResult::from_check(
        "MAC-038",
        !hit_subnormal_f32 && has_denormal_flush,
        "denormal_decay_flush",
        format!("hit_subnormal_f32={hit_subnormal_f32}, has_flush_guard={has_denormal_flush}"),
        "IIR filters and smoothers flush subnormals cleanly to 0.0",
    )
}

pub fn mac_039() -> ProbeResult {
    let mut dsp = MonitorDsp::new(48_000.0);
    dsp.set_hpf(true, 80.0);
    dsp.set_limiter(true, -0.3);
    let _ = dsp.process_frame(f32::NAN, f32::INFINITY);
    let mut poisoned = false;
    for _ in 0..128 {
        let (ol, or) = dsp.process_frame(0.25, 0.25);
        if !ol.is_finite() || !or.is_finite() {
            poisoned = true;
            break;
        }
    }
    ProbeResult::from_check(
        "MAC-039",
        !poisoned,
        "nan_inf_state_poisoning",
        format!("state_permanently_poisoned={poisoned}"),
        "single NaN/Inf sample is sanitized without poisoning IIR filter states",
    )
}

pub fn mac_040() -> ProbeResult {
    let sr = 48_000_u32;
    let mut dsp = MonitorDsp::new(f64::from(sr));
    dsp.set_master_gain_db_immediate(6.0);
    dsp.set_limiter(true, -0.3);
    let n = 48_000_usize;
    let mut left = Vec::with_capacity(n);
    let mut right = Vec::with_capacity(n);
    for i in 0..n {
        let phase = TAU * 12_000.0 * (i as f64) / f64::from(sr) + std::f64::consts::FRAC_PI_4;
        let s = phase.sin() as f32;
        let (ol, or) = dsp.process_frame(s, s);
        left.push(ol);
        right.push(or);
    }
    let tp_db = measure_offline_stereo_loudness(&left, &right, sr)
        .map(|p| p.true_peak_db_tp.into_iter().fold(-120.0_f32, f32::max))
        .unwrap_or(-120.0);
    ProbeResult::from_check(
        "MAC-040",
        tp_db <= 0.0,
        "limiter_true_peak_overshoot_dbtp",
        format!("true_peak_dbtp={tp_db:+.2} (ceiling=-0.30 dB)"),
        "limiter enforces true-peak ceiling <= 0.0 dBTP on hot 12 kHz inter-sample peaks",
    )
}

pub fn mac_041() -> ProbeResult {
    let sr = 48_000.0;
    let mut dsp = MonitorDsp::new(sr);
    dsp.set_master_gain_db_immediate(12.0);
    dsp.set_limiter(true, -0.3);
    let mut max_step = 0.0_f32;
    let mut prev = 0.0_f32;
    for i in 0..1024 {
        let s = if i < 256 {
            0.05
        } else {
            (TAU * 1000.0 * (i as f64) / sr).sin() as f32
        };
        let (ol, _) = dsp.process_frame(s, s);
        if i > 260 {
            max_step = max_step.max((ol - prev).abs());
        }
        prev = ol;
    }
    let src = read_app_file_or_empty("src/monitor_dsp.rs");
    let has_lookahead_or_attack =
        src.contains("lookahead") || src.contains("attack_coeff") || src.contains("soft_clip");
    ProbeResult::from_check(
        "MAC-041",
        has_lookahead_or_attack,
        "limiter_lookahead_or_smooth_attack",
        format!("has_lookahead_or_attack={has_lookahead_or_attack}, max_sample_step={max_step:.4}"),
        "limiter uses lookahead or smooth attack envelope to prevent hard-clipping kinks",
    )
}

pub fn mac_042() -> ProbeResult {
    let src = read_app_file_or_empty("src/monitor_dsp.rs");
    let body = extract_fn_body(&src, "fn process_frame");
    let log_per_sample = body.contains("linear_to_db(lim)");
    let mut dsp = MonitorDsp::new(48_000.0);
    dsp.set_master_gain_db_immediate(12.0);
    dsp.set_limiter(true, -0.3);
    let t0 = Instant::now();
    for i in 0..48_000 {
        let s = (TAU * 1000.0 * (i as f64) / 48_000.0).sin() as f32;
        let _ = dsp.process_frame(s, s);
    }
    let elapsed_us = t0.elapsed().as_secs_f64() * 1_000_000.0;
    ProbeResult::from_check(
        "MAC-042",
        !log_per_sample && !body.is_empty(),
        "limiter_per_sample_log10",
        format!("calls_linear_to_db_per_sample={log_per_sample}, 1s_limiting_us={elapsed_us:.1}"),
        "process_frame tracks linear min gain and computes log10 once per block/query",
    )
}

pub fn mac_043() -> ProbeResult {
    let mut dsp = MonitorDsp::new(48_000.0);
    dsp.set_limiter(false, 0.0);
    dsp.set_master_gain_db_immediate(0.0);
    dsp.set_master_gain_db(f32::NAN);
    for _ in 0..4096 {
        let _ = dsp.process_frame(0.5, 0.5);
    }
    let (gain_after_nan, _) = dsp.process_frame(0.5, 0.5);
    let mut dsp_lim = MonitorDsp::new(48_000.0);
    dsp_lim.set_limiter(true, f32::NAN);
    let (lim_after_nan, _) = dsp_lim.process_frame(0.5, 0.5);
    let muted_by_nan = gain_after_nan.abs() < 0.1 || lim_after_nan.abs() < 0.1;
    ProbeResult::from_check(
        "MAC-043",
        !muted_by_nan,
        "nan_parameter_silent_mute",
        format!("out_after_nan_gain={gain_after_nan:.4}, out_after_nan_ceiling={lim_after_nan:.4}"),
        "NaN gain/limiter/preamp parameters are rejected without muting audio to 0.0",
    )
}

pub fn mac_044() -> ProbeResult {
    let mut dsp = MonitorDsp::new(48_000.0);
    dsp.set_limiter(false, 0.0);
    dsp.set_eq_enabled(true);
    dsp.set_eq_band_count(1);
    dsp.set_eq_band_coeffs(
        0,
        BiquadCoeffs {
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: -3.0,
            a2: 2.0,
        },
    );
    let mut max_abs = 0.0_f32;
    let mut exploded = false;
    for _ in 0..256 {
        let (ol, _) = dsp.process_frame(0.1, 0.1);
        if !ol.is_finite() || ol.abs() > 1e6 {
            exploded = true;
            break;
        }
        max_abs = max_abs.max(ol.abs());
    }
    ProbeResult::from_check(
        "MAC-044",
        !exploded,
        "unstable_biquad_pole_guard",
        format!("exploded={exploded}, max_abs={max_abs:.2e}"),
        "set_eq_band_coeffs rejects non-finite or unstable poles (|a2|>=1 or |a1|>=1+a2)",
    )
}

pub fn run_all() -> Vec<ProbeResult> {
    vec![
        mac_035(),
        mac_036(),
        mac_037(),
        mac_038(),
        mac_039(),
        mac_040(),
        mac_041(),
        mac_042(),
        mac_043(),
        mac_044(),
        mac_045(),
        mac_046(),
        mac_047(),
        mac_048(),
        mac_049(),
        mac_050(),
        mac_051(),
        mac_052(),
        mac_053(),
        mac_054(),
    ]
}
