#![forbid(unsafe_code)]
#![deny(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod repro_cases;

use repro_cases::{
    collect_all_probes, dsp_precision, emit_and_check, file_decode, metering, ring_concurrency,
    rt_audio, strict_mode, ui_and_lifecycle,
};

macro_rules! repro_test {
    ($fn_name:ident, $probe:path) => {
        #[test]
        fn $fn_name() -> Result<(), String> {
            emit_and_check($probe())
        }
    };
}

repro_test!(mac_001_output_err_callback_ignored, rt_audio::mac_001);
repro_test!(mac_002_input_err_callback_ignored, rt_audio::mac_002);
repro_test!(mac_003_rt_output_missing_finite_guard, rt_audio::mac_003);
repro_test!(mac_004_i16_output_truncation_bias, rt_audio::mac_004);
repro_test!(mac_005_i16_mono_mix_order, rt_audio::mac_005);
repro_test!(mac_006_output_sample_formats_limited, rt_audio::mac_006);
repro_test!(mac_007_input_sample_formats_limited, rt_audio::mac_007);
repro_test!(mac_008_source_toggle_step_click, rt_audio::mac_008);
repro_test!(mac_009_eq_profile_non_atomic_swap, rt_audio::mac_009);
repro_test!(mac_010_input_sanitize_and_multich, rt_audio::mac_010);
repro_test!(mac_011_input_output_rate_mismatch, rt_audio::mac_011);
repro_test!(mac_012_input_init_error_swallowed, rt_audio::mac_012);
repro_test!(mac_013_select_output_config_dead_engine, rt_audio::mac_013);
repro_test!(mac_014_switch_devices_wipes_dsp_state, rt_audio::mac_014);
repro_test!(mac_015_switch_devices_overlap_streams, rt_audio::mac_015);
repro_test!(mac_016_select_input_unsupported_format, rt_audio::mac_016);
repro_test!(mac_017_select_output_unsupported_format, rt_audio::mac_017);
repro_test!(
    mac_018_config_rate_proximity_and_ch_penalty,
    rt_audio::mac_018
);
repro_test!(
    mac_019_duplicate_device_names_and_loopbacks,
    rt_audio::mac_019
);
repro_test!(mac_020_redundant_coreaudio_hal_queries, rt_audio::mac_020);

repro_test!(
    mac_021_scalar_ring_lr_swap_hazard,
    ring_concurrency::mac_021
);
repro_test!(
    mac_022_per_frame_ring_push_overhead,
    ring_concurrency::mac_022
);
repro_test!(mac_023_file_underflow_uncounted, ring_concurrency::mac_023);
repro_test!(mac_024_input_underflow_uncounted, ring_concurrency::mac_024);
repro_test!(mac_025_input_overflow_uncounted, ring_concurrency::mac_025);
repro_test!(
    mac_026_stale_input_ring_on_switch,
    ring_concurrency::mac_026
);
repro_test!(mac_027_telemetry_drops_uncounted, ring_concurrency::mac_027);
repro_test!(
    mac_028_cmd_ring_overflow_silent_drop,
    ring_concurrency::mac_028
);
repro_test!(
    mac_029_sync_file_decode_on_ui_thread,
    ring_concurrency::mac_029
);
repro_test!(
    mac_030_fixed_telemetry_drain_192k_starve,
    ring_concurrency::mac_030
);
repro_test!(
    mac_031_limiter_gr_overwrites_transients,
    ring_concurrency::mac_031
);
repro_test!(
    mac_032_software_fallback_ignores_dt_and_file,
    ring_concurrency::mac_032
);
repro_test!(
    mac_033_refresh_devices_swallows_err_and_unplug,
    ring_concurrency::mac_033
);
repro_test!(
    mac_034_ring_capacities_ignore_sample_rate,
    ring_concurrency::mac_034
);

repro_test!(mac_035_crossover_sum_phase_ripple, dsp_precision::mac_035);
repro_test!(
    mac_036_crossover_stale_state_discharge,
    dsp_precision::mac_036
);
repro_test!(
    mac_037_butterworth_low_sr_panic_and_nan,
    dsp_precision::mac_037
);
repro_test!(mac_038_iir_denormal_subnormal_decay, dsp_precision::mac_038);
repro_test!(mac_039_nan_inf_poisons_dsp_forever, dsp_precision::mac_039);
repro_test!(
    mac_040_limiter_intersample_true_peak_overshoot,
    dsp_precision::mac_040
);
repro_test!(
    mac_041_limiter_zero_lookahead_hard_attack,
    dsp_precision::mac_041
);
repro_test!(
    mac_042_limiter_per_sample_log10_in_rt,
    dsp_precision::mac_042
);
repro_test!(
    mac_043_nan_gain_or_ceiling_silently_mutes,
    dsp_precision::mac_043
);
repro_test!(mac_044_unstable_eq_poles_diverge_rt, dsp_precision::mac_044);
repro_test!(mac_045_hpf_lpf_sweep_zipper_click, dsp_precision::mac_045);
repro_test!(
    mac_046_eq_preamp_ignored_with_zero_bands,
    dsp_precision::mac_046
);
repro_test!(
    mac_047_eq_disable_retains_stale_states,
    dsp_precision::mac_047
);
repro_test!(
    mac_048_eq_take_before_enabled_drops_bands,
    dsp_precision::mac_048
);
repro_test!(
    mac_049_listen_match_ignores_low_sr_nyquist,
    dsp_precision::mac_049
);
repro_test!(
    mac_050_gain_taper_36db_cliff_discontinuity,
    dsp_precision::mac_050
);
repro_test!(mac_051_db_linear_asymmetric_floor, dsp_precision::mac_051);
repro_test!(
    mac_052_mask_recompute_and_f32_pre_limiter,
    dsp_precision::mac_052
);
repro_test!(mac_053_pink_noise_rms_miscalibrated, dsp_precision::mac_053);
repro_test!(
    mac_054_generator_unclamped_new_and_nan,
    dsp_precision::mac_054
);

repro_test!(
    mac_055_spectrum_weighting_recomputed_per_frame,
    metering::mac_055
);
repro_test!(mac_056_unconditional_fft_every_ingest, metering::mac_056);
repro_test!(mac_057_dc_offset_fft_leak_and_corr_bias, metering::mac_057);
repro_test!(mac_058_nan_poisons_ebur128_forever, metering::mac_058);
repro_test!(mac_059_goniometer_ring_unrotated_age_bug, metering::mac_059);
repro_test!(
    mac_060_snapshot_allocates_three_vecs_per_frame,
    metering::mac_060
);
repro_test!(
    mac_061_drain_scratch_under_allocated_by_2x,
    metering::mac_061
);
repro_test!(
    mac_062_spectrum_high_freq_tone_averaging_droop,
    metering::mac_062
);
repro_test!(
    mac_063_spectrum_low_bin_collapse_and_overlap,
    metering::mac_063
);
repro_test!(
    mac_064_ballistics_alpha_floor_breaks_dt_invariance,
    metering::mac_064
);
repro_test!(
    mac_065_peak_hold_dt_unclamped_and_no_rollover,
    metering::mac_065
);
repro_test!(
    mac_066_loudness_history_drops_multi_hop_batches,
    metering::mac_066
);
repro_test!(
    mac_067_metering_silently_clamps_invalid_sr,
    metering::mac_067
);
repro_test!(mac_068_clear_clips_and_reset_incomplete, metering::mac_068);

repro_test!(
    mac_069_stateless_linear_resampler_chunk_clicks,
    file_decode::mac_069
);
repro_test!(
    mac_070_downsample_no_antialiasing_filter,
    file_decode::mac_070
);
repro_test!(
    mac_071_upsample_pump_truncates_expanded_frames,
    file_decode::mac_071
);
repro_test!(
    mac_072_seek_leaves_stale_buffered_ring,
    file_decode::mac_072
);
repro_test!(
    mac_073_open_file_leaks_previous_track_and_r128,
    file_decode::mac_073
);
repro_test!(mac_074_non_looping_eof_truncates_tail, file_decode::mac_074);
repro_test!(
    mac_075_midstream_decode_error_infinite_retry,
    file_decode::mac_075
);
repro_test!(
    mac_076_playhead_reports_readahead_not_audible,
    file_decode::mac_076
);
repro_test!(
    mac_077_foa_allocates_two_vecs_per_chunk,
    file_decode::mac_077
);
repro_test!(
    mac_078_multichannel_drops_ch2_and_forces_foa,
    file_decode::mac_078
);
repro_test!(
    mac_079_oob_seek_corrupts_position_frames,
    file_decode::mac_079
);
repro_test!(
    mac_080_test_builders_zero_sr_and_u32_trunc,
    file_decode::mac_080
);

repro_test!(
    mac_081_unconditional_60fps_repaint_when_idle,
    ui_and_lifecycle::mac_081
);
repro_test!(
    mac_082_spectrum_view_clones_and_log_span,
    ui_and_lifecycle::mac_082
);
repro_test!(
    mac_083_goniometer_polar_trig_and_arc_segments,
    ui_and_lifecycle::mac_083
);
repro_test!(
    mac_084_polar_dome_clips_above_neg3dbfs,
    ui_and_lifecycle::mac_084
);
repro_test!(
    mac_085_top_bar_clones_device_vecs_60fps,
    ui_and_lifecycle::mac_085
);
repro_test!(
    mac_086_loudness_strip_duplicate_galley_and_clone,
    ui_and_lifecycle::mac_086
);
repro_test!(
    mac_087_level_meter_static_ticks_and_cell_rects,
    ui_and_lifecycle::mac_087
);
repro_test!(
    mac_088_pixel_canvas_mesh_copy_and_dash_segments,
    ui_and_lifecycle::mac_088
);
repro_test!(
    mac_089_dropped_preset_unbounded_read_to_string,
    ui_and_lifecycle::mac_089
);
repro_test!(
    mac_090_seek_slider_storm_and_empty_play,
    ui_and_lifecycle::mac_090
);
repro_test!(
    mac_091_failed_device_switch_desync_and_eq_err,
    ui_and_lifecycle::mac_091
);
repro_test!(
    mac_092_shortcut_modifier_leak_and_narrow_overflow,
    ui_and_lifecycle::mac_092
);

repro_test!(
    mac_093_cli_unknown_flag_and_macos_psn_arg,
    ui_and_lifecycle::mac_093
);
repro_test!(
    mac_094_cli_missing_version_and_extra_arg_check,
    ui_and_lifecycle::mac_094
);
repro_test!(
    mac_095_bench_rt_single_rate_and_gen_overhead,
    ui_and_lifecycle::mac_095
);
repro_test!(
    mac_096_bundle_swallows_codesign_and_no_plutil,
    ui_and_lifecycle::mac_096
);
repro_test!(
    mac_097_info_plist_missing_icon_cat_gpu_principal,
    ui_and_lifecycle::mac_097
);
repro_test!(
    mac_098_bundle_hardcoded_version_and_sph_ext,
    ui_and_lifecycle::mac_098
);
repro_test!(
    mac_099_bundle_missing_xattr_and_ds_store_clean,
    ui_and_lifecycle::mac_099
);
repro_test!(
    mac_100_release_unstripped_and_no_soak_check,
    ui_and_lifecycle::mac_100
);

#[test]
fn run_all_100_repro_probes() -> Result<(), String> {
    let results = collect_all_probes();
    if results.len() != 100 {
        return Err(format!("expected 100 probes, got {}", results.len()));
    }
    let fixed_count = results.iter().filter(|r| r.fixed).count();
    let repro_count = results.len() - fixed_count;
    for res in &results {
        if let Ok(json) = serde_json::to_string(res) {
            println!("EAR_REPRO_JSON:{json}");
        }
    }
    println!(
        "EAR_REPRO_SUMMARY:{{\"total\":100,\"reproduced\":{repro_count},\"fixed\":{fixed_count}}}"
    );
    if strict_mode() && repro_count > 0 {
        return Err(format!("{repro_count}/100 issues are still reproduced"));
    }
    Ok(())
}
