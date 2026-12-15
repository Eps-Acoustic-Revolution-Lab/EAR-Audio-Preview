use std::time::Instant;

use ear_macos_monitor::audio_devices::{enumerate_devices, is_virtual_loopback_name};
use ear_macos_monitor::monitor_dsp::{
    builtin_harman_preset_text, MonitorDsp, MonitorMode, PreparedEqProfile,
};

use super::{extract_fn_body, read_app_file_or_empty, ProbeResult};

pub fn mac_001() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn build_output_stream");
    let swallows = body.contains("let err_fn = |_err: cpal::StreamError| {};");
    ProbeResult::from_check(
        "MAC-001",
        !swallows && !body.is_empty(),
        "output_err_fn_noop",
        format!("noop_err_callback={swallows}"),
        "output stream error callback records atomic error counter/flag",
    )
}

pub fn mac_002() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn build_input_stream");
    let swallows = body.contains("let err_fn = |_err: cpal::StreamError| {};");
    ProbeResult::from_check(
        "MAC-002",
        !swallows && !body.is_empty(),
        "input_err_fn_noop",
        format!("noop_err_callback={swallows}"),
        "input stream error callback records atomic error counter/flag",
    )
}

pub fn mac_003() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn write_output_frame_f32");
    let proc_body = extract_fn_body(&src, "fn process_output_f32");
    let guarded = body.contains("is_finite") || proc_body.contains("is_finite");
    let mut dsp = MonitorDsp::new(48_000.0);
    let (ol, or) = dsp.process_frame(f32::NAN, f32::INFINITY);
    let nan_escaped = !ol.is_finite() || !or.is_finite();
    ProbeResult::from_check(
        "MAC-003",
        guarded && !nan_escaped,
        "rt_output_finite_guard",
        format!("guarded={guarded}, nan_escaped_dsp={nan_escaped}"),
        "RT output callback sanitizes non-finite samples before DAC write",
    )
}

pub fn mac_004() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn process_output_i16");
    let truncates = body.contains("* 32_767.0) as i16");
    let rounds = body.contains(".round()");
    ProbeResult::from_check(
        "MAC-004",
        !truncates && rounds,
        "i16_rounding_quantization",
        format!("truncates_toward_zero={truncates}, has_round={rounds}"),
        "i16 output conversion uses rounded/dithered conversion instead of truncation",
    )
}

pub fn mac_005() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn process_output_i16");
    let quantizes_before_mix = body.contains("((i32::from(sl) + i32::from(sr)) / 2) as i16");
    ProbeResult::from_check(
        "MAC-005",
        !quantizes_before_mix && !body.is_empty(),
        "i16_mono_mix_order",
        format!("quantizes_before_average={quantizes_before_mix}"),
        "mono downmix averages f32 stereo pair before i16 quantization",
    )
}

pub fn mac_006() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn build_output_stream");
    let supports_i32 = body.contains("SampleFormat::I32");
    let supports_u16 = body.contains("SampleFormat::U16") || body.contains("SampleFormat::F64");
    ProbeResult::from_check(
        "MAC-006",
        supports_i32 && supports_u16,
        "output_sample_formats",
        format!("supports_i32={supports_i32}, supports_u16_or_f64={supports_u16}"),
        "build_output_stream handles F32, I16, I32, and U16/F64 formats",
    )
}

pub fn mac_007() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn build_input_stream");
    let supports_i32 = body.contains("SampleFormat::I32");
    let supports_u16 = body.contains("SampleFormat::U16") || body.contains("SampleFormat::F64");
    ProbeResult::from_check(
        "MAC-007",
        supports_i32 && supports_u16,
        "input_sample_formats",
        format!("supports_i32={supports_i32}, supports_u16_or_f64={supports_u16}"),
        "build_input_stream handles F32, I16, I32, and U16/F64 formats",
    )
}

pub fn mac_008() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn next_processed_frame");
    let hard_mute = body.contains("if self.file_playing {")
        && body.contains("let audible = match self.source_kind");
    let has_ramp = src.contains("declick")
        || src.contains("crossfade")
        || src.contains("mute_gain")
        || src.contains("audible_gain")
        || src.contains("ramp_gain");
    ProbeResult::from_check(
        "MAC-008",
        has_ramp || !hard_mute,
        "source_toggle_declick_ramp",
        format!("hard_step_toggle={hard_mute}, has_declick_ramp={has_ramp}"),
        "source/play/passthrough toggles apply short de-click gain ramp",
    )
}

pub fn mac_009() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn apply_eq_profile");
    let multi_cmd_loop =
        body.contains("for (idx, &coeffs)") && body.contains("RtCommand::SetEqBand");
    let mut dsp = MonitorDsp::new(48_000.0);
    let mut transient_peak = 0.0_f32;
    if let Ok(p) = PreparedEqProfile::from_preset_text(
        builtin_harman_preset_text(),
        Some("H.txt"),
        48_000.0,
        true,
    ) {
        dsp.apply_prepared_eq(&p, true);
        for _ in 0..256 {
            let _ = dsp.process_frame(0.5, 0.5);
        }
        dsp.set_eq_band_coeffs(0, p.coeffs[2]);
        let (ol, _) = dsp.process_frame(0.5, 0.5);
        transient_peak = ol.abs();
    }
    ProbeResult::from_check(
        "MAC-009",
        !multi_cmd_loop,
        "atomic_eq_profile_swap",
        format!("non_atomic_27_cmd_push={multi_cmd_loop}, mid_swap_sample={transient_peak:.4}"),
        "apply_eq_profile swaps full EQ profile atomically in one RT command",
    )
}

pub fn mac_010() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn build_input_stream");
    let sanitizes = body.contains("is_finite");
    let handles_multich =
        body.contains("channel_offset") || body.contains("fold") || body.contains("downmix");
    ProbeResult::from_check(
        "MAC-010",
        sanitizes && handles_multich,
        "input_sanitize_and_multichannel",
        format!("finite_sanitized={sanitizes}, multich_routing={handles_multich}"),
        "input callback sanitizes non-finite hardware samples and handles >2ch safely",
    )
}

pub fn mac_011() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn build_with_devices");
    let input_fn = extract_fn_body(&src, "fn build_input_stream");
    let checks_rate_mismatch = body.contains("input_rate")
        || body.contains("in_rate")
        || input_fn.contains("resampl")
        || input_fn.contains("target_rate");
    ProbeResult::from_check(
        "MAC-011",
        checks_rate_mismatch,
        "input_output_rate_mismatch_handling",
        format!("handles_input_rate_mismatch={checks_rate_mismatch}"),
        "live input resamples or reconciles when input SR differs from output SR",
    )
}

pub fn mac_012() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn build_with_devices");
    let swallowed =
        body.contains(".and_then(|cfg| build_input_stream(&dev, cfg, input_prod).ok())");
    ProbeResult::from_check(
        "MAC-012",
        !swallowed && !body.is_empty(),
        "input_stream_init_error_visibility",
        format!("input_init_err_swallowed_by_ok={swallowed}"),
        "input stream build failure updates status/error instead of silently returning None",
    )
}

pub fn mac_013() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn build_with_devices");
    let has_nested_if_without_else = body.contains("if let Ok(out_cfg) = select_output_config")
        && !body.contains("output_stream.is_none() && software_fallback.is_none()");
    let checks_output_fallback = body.contains("if output_stream.is_none()")
        || body.contains("Err(err) => {") && !has_nested_if_without_else;
    let bug_present = body.contains("if let Ok(out_dev) = find_output_device")
        && body.contains("if let Ok(out_cfg) = select_output_config")
        && !body.contains("if output_stream.is_none()");
    ProbeResult::from_check(
        "MAC-013",
        !bug_present && checks_output_fallback,
        "select_output_config_fallback",
        format!("missing_fallback_when_config_err={bug_present}"),
        "software_fallback activates whenever output stream creation fails at any step",
    )
}

pub fn mac_014() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn switch_devices");
    let restores_dsp = body.contains("SetMode")
        || body.contains("restore_dsp")
        || body.contains("dsp_snapshot")
        || body.contains("reapply_dsp")
        || body.contains("SetMasterGainDb");
    let mut dsp = MonitorDsp::new(48_000.0);
    dsp.set_mode(MonitorMode::Mid);
    let fresh = MonitorDsp::new(48_000.0);
    let lost_mode = dsp.mode() != fresh.mode();
    ProbeResult::from_check(
        "MAC-014",
        restores_dsp,
        "switch_devices_preserves_dsp",
        format!("restores_dsp_state={restores_dsp}, default_resets_mode={lost_mode}"),
        "switch_devices replays full cached DSP state (mode/bands/HPF/LPF/gain/limiter/EQ)",
    )
}

pub fn mac_015() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn switch_devices");
    let drops_before_rebuild = body.find("_output_stream = None").is_some_and(|drop_pos| {
        body.find("build_with_devices")
            .is_some_and(|build_pos| drop_pos < build_pos)
    }) || body.find(".take()").is_some_and(|drop_pos| {
        body.find("build_with_devices")
            .is_some_and(|build_pos| drop_pos < build_pos)
    });
    ProbeResult::from_check(
        "MAC-015",
        drops_before_rebuild,
        "drop_streams_before_reopen",
        format!("drops_old_streams_before_rebuild={drops_before_rebuild}"),
        "switch_devices drops existing CoreAudio streams before opening replacement streams",
    )
}

pub fn mac_016() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_devices.rs");
    let body = extract_fn_body(&src, "fn select_input_config");
    let filters_unsupported = body.contains("is_supported_sample_format")
        || (body.contains("SampleFormat::I16") && body.contains("continue"));
    ProbeResult::from_check(
        "MAC-016",
        filters_unsupported,
        "select_input_filters_format",
        format!("filters_unsupported_formats={filters_unsupported}"),
        "select_input_config filters out unsupported SampleFormats before scoring",
    )
}

pub fn mac_017() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_devices.rs");
    let body = extract_fn_body(&src, "fn select_output_config");
    let filters_unsupported = body.contains("is_supported_sample_format")
        || (body.contains("SampleFormat::I16") && body.contains("continue"));
    ProbeResult::from_check(
        "MAC-017",
        filters_unsupported,
        "select_output_filters_format",
        format!("filters_unsupported_formats={filters_unsupported}"),
        "select_output_config filters out unsupported SampleFormats before scoring",
    )
}

pub fn mac_018() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_devices.rs");
    let body = extract_fn_body(&src, "fn select_input_config");
    let binary_rate_only = body.contains("if rate == preferred_rate_hz {")
        && !body.contains("abs_diff")
        && !body.contains("distance");
    let flat_gt2_channels =
        body.contains("else if range.channels() > 2 {\n                score += 20;");
    ProbeResult::from_check(
        "MAC-018",
        !binary_rate_only && !flat_gt2_channels,
        "config_scoring_proximity_and_channels",
        format!("binary_rate_only={binary_rate_only}, flat_gt2_channels={flat_gt2_channels}"),
        "config selection ranks sample-rate proximity and penalizes excess >2ch counts",
    )
}

pub fn mac_019() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_devices.rs");
    let body = extract_fn_body(&src, "fn inspect_device");
    let disambiguates = src.contains("device_uid")
        || src.contains("occurrence")
        || src.contains("duplicate")
        || body.contains("id_index");
    let missed_loopbacks = ["SoundSource", "GroundControl", "ZoomAudioDevice"]
        .iter()
        .filter(|n| !is_virtual_loopback_name(n))
        .count();
    ProbeResult::from_check(
        "MAC-019",
        disambiguates && missed_loopbacks == 0,
        "device_disambiguation_and_loopback_list",
        format!(
            "disambiguates_duplicate_names={disambiguates}, missed_loopbacks={missed_loopbacks}"
        ),
        "duplicate CoreAudio device names disambiguated and common virtual drivers recognized",
    )
}

pub fn mac_020() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_devices.rs");
    let body = extract_fn_body(&src, "fn inspect_device");
    let default_in_calls = body.matches("default_input_config()").count();
    let default_out_calls = body.matches("default_output_config()").count();
    let t0 = Instant::now();
    let inv = enumerate_devices();
    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let count = inv.map_or(0, |i| i.inputs.len() + i.outputs.len());
    let has_low_rates = src.contains("16_000") || src.contains("384_000");
    let fixed = default_in_calls <= 1 && default_out_calls <= 1 && has_low_rates;
    ProbeResult::from_check(
        "MAC-020",
        fixed,
        "device_enumeration_redundancy",
        format!("default_in_calls={default_in_calls}, default_out_calls={default_out_calls}, extra_rates={has_low_rates}, enum_ms={elapsed_ms:.2}, devs={count}"),
        "inspect_device queries default configs once and covers 8k..384k rates",
    )
}

pub fn run_all() -> Vec<ProbeResult> {
    vec![
        mac_001(),
        mac_002(),
        mac_003(),
        mac_004(),
        mac_005(),
        mac_006(),
        mac_007(),
        mac_008(),
        mac_009(),
        mac_010(),
        mac_011(),
        mac_012(),
        mac_013(),
        mac_014(),
        mac_015(),
        mac_016(),
        mac_017(),
        mac_018(),
        mac_019(),
        mac_020(),
    ]
}
