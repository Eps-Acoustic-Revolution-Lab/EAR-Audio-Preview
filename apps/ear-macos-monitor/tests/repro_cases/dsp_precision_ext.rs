use std::f64::consts::TAU;

use ear_dsp::biquad::{EqFilterBand, EqFilterType};
use ear_dsp::eq_preset::EqPreset;
use ear_macos_monitor::monitor_dsp::{
    builtin_harman_preset_text, db_to_linear, gain_db_to_taper, linear_to_db, taper_to_gain_db,
    MonitorDsp, PreparedEqProfile,
};
use ear_macos_monitor::signal_source::{GeneratorConfig, GeneratorWaveform, SignalGenerator};

use super::{extract_fn_body, read_app_file_or_empty, ProbeResult};

pub fn mac_045() -> ProbeResult {
    let mut dsp = MonitorDsp::new(48_000.0);
    dsp.set_limiter(false, 0.0);
    dsp.set_hpf(true, 40.0);
    let sr = 48_000.0;
    let mut prev = 0.0_f32;
    let peak_idx = 1080_usize;
    for i in 0..peak_idx {
        let s = (TAU * 100.0 * (i as f64) / sr).sin() as f32 * 0.8;
        let (ol, _) = dsp.process_frame(s, s);
        prev = ol;
    }
    dsp.set_hpf(true, 900.0);
    let s_next = (TAU * 100.0 * (peak_idx as f64) / sr).sin() as f32 * 0.8;
    let (ol_next, _) = dsp.process_frame(s_next, s_next);
    let jump = (ol_next - prev).abs();
    let src = read_app_file_or_empty("src/monitor_dsp.rs");
    let set_hpf_body = extract_fn_body(&src, "fn set_hpf");
    let guards_nan = set_hpf_body.contains("is_finite");
    let smooths = src.contains("target_hpf")
        || src.contains("hpf_freq_target")
        || src.contains("hpf_coeff_smooth");
    ProbeResult::from_check(
        "MAC-045",
        jump < 0.08 && guards_nan && smooths,
        "hpf_lpf_sweep_zipper_click",
        format!("single_sample_step_jump={jump:.4}, guards_nan={guards_nan}, smooths={smooths}"),
        "HPF/LPF frequency sweeps interpolate smoothly without large step clicks (<0.08) and reject NaN",
    )
}

pub fn mac_046() -> ProbeResult {
    let mut dsp = MonitorDsp::new(48_000.0);
    dsp.set_limiter(false, 0.0);
    dsp.set_eq_enabled(true);
    dsp.set_eq_band_count(0);
    dsp.set_eq_preamp_db(-12.0);
    let mut out_peak = 0.0_f32;
    for _ in 0..512 {
        let (ol, _) = dsp.process_frame(0.5, 0.5);
        out_peak = out_peak.max(ol.abs());
    }
    let preamp_ignored = (out_peak - 0.5).abs() < 0.01;
    ProbeResult::from_check(
        "MAC-046",
        !preamp_ignored,
        "eq_preamp_only_and_smoothing",
        format!("out_peak_with_neg12db_preamp={out_peak:.4} (expected ~0.1256)"),
        "EQ preamp applies even when band_count == 0 and smooths gain transitions",
    )
}

pub fn mac_047() -> ProbeResult {
    let sr = 48_000.0;
    let mut dsp = MonitorDsp::new(sr);
    dsp.set_limiter(false, 0.0);
    if let Ok(profile) =
        PreparedEqProfile::from_preset_text(builtin_harman_preset_text(), Some("H.txt"), sr, false)
    {
        dsp.apply_prepared_eq(&profile, true);
    }
    for i in 0..1024 {
        let s = (TAU * 100.0 * (i as f64) / sr).sin() as f32;
        let _ = dsp.process_frame(s, s);
    }
    dsp.set_eq_enabled(false);
    for _ in 0..512 {
        let _ = dsp.process_frame(0.0, 0.0);
    }
    dsp.set_eq_enabled(true);
    let mut residual = 0.0_f32;
    for _ in 0..64 {
        let (ol, _) = dsp.process_frame(0.0, 0.0);
        residual = residual.max(ol.abs());
    }
    ProbeResult::from_check(
        "MAC-047",
        residual < 1e-4,
        "eq_toggle_stale_state_discharge",
        format!("stale_eq_discharge_peak={residual:.5}"),
        "set_eq_enabled(false) resets EQ biquad states so re-enabling produces no pop",
    )
}

pub fn mac_048() -> ProbeResult {
    let mut filters = Vec::new();
    for _ in 0..10 {
        filters.push(EqFilterBand {
            enabled: false,
            filter_type: EqFilterType::Peaking,
            frequency_hz: 1000.0,
            gain_db: 0.0,
            q: 1.0,
        });
    }
    for idx in 0..20 {
        filters.push(EqFilterBand {
            enabled: true,
            filter_type: EqFilterType::Peaking,
            frequency_hz: 100.0 + (idx as f64) * 200.0,
            gain_db: 1.5,
            q: 1.4,
        });
    }
    let preset = EqPreset {
        name: "DisabledPrefix".to_string(),
        preamp_db: 0.0,
        filters,
    };
    let count = PreparedEqProfile::from_preset(&preset, 48_000.0, true)
        .map(|p| p.band_count)
        .unwrap_or(0);
    ProbeResult::from_check(
        "MAC-048",
        count == 20,
        "eq_enabled_band_count_after_disabled",
        format!("loaded_bands={count} (expected 20 enabled bands)"),
        "PreparedEqProfile filters enabled bands before taking MAX_EQ_BANDS",
    )
}

pub fn mac_049() -> ProbeResult {
    let preset = EqPreset {
        name: "HighShelfOnly".to_string(),
        preamp_db: 0.0,
        filters: vec![EqFilterBand {
            enabled: true,
            filter_type: EqFilterType::HighShelf,
            frequency_hz: 12_000.0,
            gain_db: 12.0,
            q: 0.71,
        }],
    };
    let lm_16k = PreparedEqProfile::from_preset(&preset, 16_000.0, true)
        .map(|p| p.listen_match_db)
        .unwrap_or(0.0);
    let lm_48k = PreparedEqProfile::from_preset(&preset, 48_000.0, true)
        .map(|p| p.listen_match_db)
        .unwrap_or(0.0);
    let clamped_to_nyquist = (lm_16k - lm_48k).abs() > 0.5;
    ProbeResult::from_check(
        "MAC-049",
        clamped_to_nyquist,
        "listen_match_nyquist_upper_bound",
        format!("lm_16k={lm_16k:+.2} dB, lm_48k={lm_48k:+.2} dB"),
        "compute_listen_match_db clamps upper frequency to sample_rate_hz * 0.45",
    )
}

pub fn mac_050() -> ProbeResult {
    let below = taper_to_gain_db(0.001);
    let above = taper_to_gain_db(0.0011);
    let jump_db = (above - below).abs();
    let roundtrip_err = (taper_to_gain_db(gain_db_to_taper(-60.0)) - (-60.0)).abs();
    ProbeResult::from_check(
        "MAC-050",
        jump_db < 2.0 && roundtrip_err < 1.0,
        "gain_taper_continuity_db",
        format!("jump_at_0.001={jump_db:.2} dB, roundtrip_err_at_neg60={roundtrip_err:.2} dB"),
        "gain taper is continuous without a 36 dB cliff at t=0.001",
    )
}

pub fn mac_051() -> ProbeResult {
    let at_neg95_9 = db_to_linear(-95.9);
    let at_neg96_0 = db_to_linear(-96.0);
    let roundtrip_neg100 = linear_to_db(db_to_linear(-100.0));
    let cliff = at_neg95_9 > 1e-5 && at_neg96_0 == 0.0;
    ProbeResult::from_check(
        "MAC-051",
        !cliff && (roundtrip_neg100 - (-100.0)).abs() < 1.0,
        "db_linear_floor_symmetry",
        format!(
            "lin(-95.9)={at_neg95_9:.2e}, lin(-96.0)={at_neg96_0:.2e}, rt(-100)={roundtrip_neg100:.1} dB"
        ),
        "db_to_linear and linear_to_db share a consistent -120 dB floor",
    )
}

pub fn mac_052() -> ProbeResult {
    let src = read_app_file_or_empty("src/monitor_dsp.rs");
    let body = extract_fn_body(&src, "fn process_frame");
    let recomputes_mask = body.contains("effective_band_mask(self.solo_mask, self.mute_mask)");
    let truncates_before_limiter = body.contains("self.mode.apply(l as f32, r as f32)");
    ProbeResult::from_check(
        "MAC-052",
        !recomputes_mask && !truncates_before_limiter,
        "process_frame_mask_cache_and_f64_headroom",
        format!(
            "recomputes_mask_per_sample={recomputes_mask}, f32_before_limiter={truncates_before_limiter}"
        ),
        "MonitorDsp caches effective_band_mask and keeps f64 headroom through limiter",
    )
}

pub fn mac_053() -> ProbeResult {
    let mut gen = SignalGenerator::new(
        48_000.0,
        GeneratorConfig {
            waveform: GeneratorWaveform::PinkNoise,
            level_db: -18.0,
        },
    );
    let n = 48_000_usize;
    let mut energy = 0.0_f64;
    for _ in 0..n {
        let (l, r) = gen.next_frame();
        energy += 0.5 * (f64::from(l) * f64::from(l) + f64::from(r) * f64::from(r));
    }
    let rms_db = 20.0 * (energy / (n as f64)).sqrt().max(1e-12).log10();
    let err_db = (rms_db - (-18.0)).abs();
    ProbeResult::from_check(
        "MAC-053",
        err_db < 3.0,
        "pink_noise_rms_calibration_db",
        format!("measured_rms={rms_db:.2} dBFS at target -18.0 dBFS (err={err_db:.2} dB)"),
        "PinkNoise RMS calibrates within +/-3.0 dB of configured level_db",
    )
}

pub fn mac_054() -> ProbeResult {
    let mut gen = SignalGenerator::new(
        48_000.0,
        GeneratorConfig {
            waveform: GeneratorWaveform::Sine1kHz,
            level_db: 60.0,
        },
    );
    let mut peak = 0.0_f32;
    for _ in 0..64 {
        let (l, r) = gen.next_frame();
        peak = peak.max(l.abs()).max(r.abs());
    }
    gen.set_config(GeneratorConfig {
        waveform: GeneratorWaveform::Sine1kHz,
        level_db: f32::NAN,
    });
    let stored_nan = gen.config().level_db.is_nan();
    ProbeResult::from_check(
        "MAC-054",
        peak <= 1.001 && !stored_nan,
        "generator_level_clamp_and_nan",
        format!("peak_at_plus60db={peak:.2}, stored_nan_level={stored_nan}"),
        "SignalGenerator::new clamps level_db <= 0 dBFS and rejects NaN level_db",
    )
}
