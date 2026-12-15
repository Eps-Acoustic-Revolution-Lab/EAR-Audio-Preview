use std::process::Command;

use super::{app_root, extract_fn_body, file_exists, read_app_file_or_empty, ProbeResult};

pub fn mac_081() -> ProbeResult {
    let src = read_app_file_or_empty("src/ui/app.rs");
    let body = extract_fn_body(&src, "fn update(");
    let unconditional_16ms = body.contains("ctx.request_repaint_after(Duration::from_millis(16));")
        && !body.contains("minimized")
        && !body.contains("occluded")
        && !body.contains("repaint_interval");
    ProbeResult::from_check(
        "MAC-081",
        !unconditional_16ms && !body.is_empty(),
        "ui_idle_minimized_repaint_throttle",
        format!("unconditional_60fps_repaint={unconditional_16ms}"),
        "update() throttles repaint rate when window is minimized/occluded or paused/idle",
    )
}

pub fn mac_082() -> ProbeResult {
    let src = read_app_file_or_empty("src/ui/spectrum_view.rs");
    let curve_body = extract_fn_body(&src, "fn paint_spectrum_curves");
    let clones_pts =
        curve_body.contains("peak_pts.clone()") || curve_body.contains("main_pts.clone()");
    let freq_body = extract_fn_body(&src, "fn freq_to_x");
    let runtime_ln_const = freq_body.contains("(SPEC_MAX_HZ / SPEC_MIN_HZ).ln()");
    ProbeResult::from_check(
        "MAC-082",
        !clones_pts && !runtime_ln_const,
        "spectrum_view_clones_and_log_const",
        format!(
            "clones_polyline_vecs={clones_pts}, recomputes_log_span_per_band={runtime_ln_const}"
        ),
        "spectrum_view avoids cloning polyline Vecs and precomputes log frequency span constant",
    )
}

pub fn mac_083() -> ProbeResult {
    let src = read_app_file_or_empty("src/ui/goniometer_view.rs");
    let body = extract_fn_body(&src, "fn paint_polar_dome");
    let per_pt_trig =
        body.contains(".atan2(") && body.contains("angle.sin()") && body.contains("angle.cos()");
    let arc_body = extract_fn_body(&src, "fn paint_upper_arc");
    let arc_line_loop = arc_body.contains("painter.line_segment(");
    ProbeResult::from_check(
        "MAC-083",
        !per_pt_trig && !arc_line_loop,
        "goniometer_polar_trig_and_arc_batching",
        format!(
            "per_point_atan2_sin_cos={per_pt_trig}, per_step_arc_line_segments={arc_line_loop}"
        ),
        "polar scope uses algebraic projection without atan2/sin/cos and batches arcs/dots",
    )
}

pub fn mac_084() -> ProbeResult {
    let src = read_app_file_or_empty("src/ui/goniometer_view.rs");
    let body = extract_fn_body(&src, "fn paint_polar_dome");
    let unnormalized =
        body.contains("let mag = (l * l + r * r).sqrt();") && body.contains("mag.clamp(0.0, 1.0)");
    let fixed = !unnormalized && !body.is_empty();
    ProbeResult::from_check(
        "MAC-084",
        fixed,
        "goniometer_polar_0dbfs_headroom",
        format!("unnormalized_polar_mag_clips_above_neg3dbfs={unnormalized}"),
        "polar dome scales sqrt(l^2+r^2) by FRAC_1_SQRT_2 so 0 dBFS stereo maps to radius=1.0",
    )
}

pub fn mac_085() -> ProbeResult {
    let src = read_app_file_or_empty("src/ui/top_bar.rs");
    let body = extract_fn_body(&src, "fn render_device_selectors");
    let clones_devices_every_frame = body.contains("let inputs: Vec<(String, bool)> = engine")
        && body.contains("let outputs: Vec<(String, bool)> = engine");
    ProbeResult::from_check(
        "MAC-085",
        !clones_devices_every_frame && !body.is_empty(),
        "top_bar_per_frame_device_vec_clones",
        format!("clones_device_lists_60fps={clones_devices_every_frame}"),
        "render_device_selectors caches device labels instead of cloning Vec<String> every frame",
    )
}

pub fn mac_086() -> ProbeResult {
    let src = read_app_file_or_empty("src/ui/loudness_view.rs");
    let strip_body = extract_fn_body(&src, "fn paint_compact_r128_strip");
    let dup_layout = strip_body.matches("layout_no_wrap(").count() >= 3;
    let hist_body = extract_fn_body(&src, "fn paint_loudness_history");
    let clones_trace = hist_body.contains("scratch.loudness_m.clone()");
    ProbeResult::from_check(
        "MAC-086",
        !dup_layout && !clones_trace,
        "loudness_view_dup_galley_and_trace_clone",
        format!("duplicate_label_galley_layout={dup_layout}, clones_trace_vecs={clones_trace}"),
        "loudness_view reuses measured label width once and avoids per-frame trace Vec clones",
    )
}

pub fn mac_087() -> ProbeResult {
    let src = read_app_file_or_empty("src/ui/level_meter.rs");
    let body = extract_fn_body(&src, "fn render_level_meter");
    let formats_static_ticks = body.contains("format!(\"+{tick_db:.0}\")");
    let col_body = extract_fn_body(&src, "fn paint_channel_column");
    let per_cell_rects = col_body.contains("painter.rect_filled(r_left")
        && col_body.contains("painter.rect_filled(r_right");
    ProbeResult::from_check(
        "MAC-087",
        !formats_static_ticks && !per_cell_rects,
        "level_meter_static_ticks_and_mesh_batch",
        format!(
            "formats_static_ticks={formats_static_ticks}, per_cell_rect_filled={per_cell_rects}"
        ),
        "level_meter uses static tick labels and batches LED cells into a mesh",
    )
}

pub fn mac_088() -> ProbeResult {
    let src = read_app_file_or_empty("src/ui/pixel_canvas.rs");
    let dash_body = extract_fn_body(&src, "fn paint_dashed_segment");
    let many_segments =
        dash_body.contains("while dist < len {") && dash_body.contains("painter.line_segment(");
    let area_body = extract_fn_body(&src, "fn paint_area_mesh");
    let copies_into_new_mesh =
        area_body.contains("mesh.vertices.extend_from_slice(&self.vertices)");
    ProbeResult::from_check(
        "MAC-088",
        !many_segments && !copies_into_new_mesh,
        "pixel_canvas_mesh_and_dashed_batching",
        format!("per_dash_line_segment={many_segments}, copies_scratch_into_new_mesh={copies_into_new_mesh}"),
        "pixel_canvas builds Mesh directly without extra slice copy and batches dashed strokes",
    )
}

pub fn mac_089() -> ProbeResult {
    let src = read_app_file_or_empty("src/ui/app.rs");
    let body = extract_fn_body(&src, "fn load_dropped_path");
    let unbounded_read = body.contains("fs::read_to_string(path)")
        && !body.contains("metadata")
        && !body.contains("MAX_PRESET")
        && !body.contains("take(");
    ProbeResult::from_check(
        "MAC-089",
        !unbounded_read && !body.is_empty(),
        "dropped_preset_file_size_guard",
        format!("unbounded_read_to_string={unbounded_read}"),
        "load_dropped_path enforces max file size before reading dropped .txt/.json presets",
    )
}

pub fn mac_090() -> ProbeResult {
    let src = read_app_file_or_empty("src/ui/top_bar.rs");
    let body = extract_fn_body(&src, "fn render_file_controls");
    let seeks_every_drag_frame = body.contains("ui.add(seek_slider).changed()")
        && body.contains("seek_file_seconds(seek_pos)")
        && !body.contains("drag_stopped");
    let plays_without_file =
        body.contains("if icon_button(ui, play_icon") && !body.contains("file_info().is_some()");
    ProbeResult::from_check(
        "MAC-090",
        !seeks_every_drag_frame && !plays_without_file,
        "seek_slider_throttle_and_empty_play_guard",
        format!("seeks_every_drag_frame={seeks_every_drag_frame}, allows_play_without_file={plays_without_file}"),
        "seek slider commits on drag release/throttle and play button guards empty file_info",
    )
}

pub fn mac_091() -> ProbeResult {
    let top = read_app_file_or_empty("src/ui/top_bar.rs");
    let sel_body = extract_fn_body(&top, "fn render_device_selectors");
    let rolls_back = sel_body.contains("selected_input = engine")
        || sel_body.contains("prev_input")
        || sel_body.contains("sync_from_engine");
    let mat = read_app_file_or_empty("src/ui/matrix_bar.rs");
    let eq_body = extract_fn_body(&mat, "fn render_eq_row");
    let swallows_eq_err = eq_body.contains("let _ = state.load_eq_preset_text(");
    ProbeResult::from_check(
        "MAC-091",
        rolls_back && !swallows_eq_err,
        "device_switch_rollback_and_eq_err_surface",
        format!(
            "rolls_back_failed_device_select={rolls_back}, swallows_eq_load_err={swallows_eq_err}"
        ),
        "failed device switch restores UI selection and EQ load errors surface instead of let _ =",
    )
}

pub fn mac_092() -> ProbeResult {
    let src = read_app_file_or_empty("src/ui/app.rs");
    let sc_body = extract_fn_body(&src, "fn handle_shortcuts");
    let checks_modifiers = sc_body.contains("modifiers.any()")
        || sc_body.contains("modifiers.command")
        || sc_body.contains("modifiers.ctrl");
    let upd_body = extract_fn_body(&src, "fn update(");
    let overflows_narrow = upd_body.contains("let left_w = (avail_w *")
        && upd_body.contains(".max(340.0);")
        && upd_body.contains("let right_w = (avail_w - left_w - gap).max(");
    ProbeResult::from_check(
        "MAC-092",
        checks_modifiers && !overflows_narrow,
        "shortcut_modifier_guard_and_layout_clamp",
        format!("checks_modifiers={checks_modifiers}, narrow_width_overflow={overflows_narrow}"),
        "Num1..6 shortcuts ignore modifier chords and CentralPanel widths sum <= avail_w",
    )
}

pub fn mac_093() -> ProbeResult {
    let src = read_app_file_or_empty("src/main.rs");
    let handles_psn = src.contains("-psn_");
    let rejects_unknown_flag = src.contains("starts_with('-')") || src.contains("unknown flag");
    let mut exit_ok_on_unknown = true;
    let bin = app_root().join("target/release/ear-macos-monitor");
    let debug_bin = app_root().join("target/debug/ear-macos-monitor");
    let exe = if bin.exists() { bin } else { debug_bin };
    if exe.exists() && rejects_unknown_flag {
        if let Ok(out) = Command::new(&exe).arg("--definitely-unknown-flag").output() {
            exit_ok_on_unknown = out.status.success();
        }
    }
    ProbeResult::from_check(
        "MAC-093",
        handles_psn && rejects_unknown_flag && !exit_ok_on_unknown,
        "cli_unknown_flag_and_macos_psn",
        format!("handles_macos_psn={handles_psn}, rejects_unknown_flags={rejects_unknown_flag}"),
        "main() ignores macOS -psn_* args and exits non-zero on unknown --flags",
    )
}

pub fn mac_094() -> ProbeResult {
    let src = read_app_file_or_empty("src/main.rs");
    let has_version = src.contains("--version") || src.contains("-V");
    let validates_arity = src.contains("args.len() > 1")
        || src.contains("args.as_slice()")
        || src.contains("unexpected argument");
    ProbeResult::from_check(
        "MAC-094",
        has_version && validates_arity,
        "cli_version_flag_and_extra_arg_check",
        format!("has_version_flag={has_version}, validates_arg_count={validates_arity}"),
        "main() supports --version/-V and rejects unexpected extra CLI arguments",
    )
}

pub fn mac_095() -> ProbeResult {
    let src = read_app_file_or_empty("src/cli.rs");
    let body = extract_fn_body(&src, "fn run_bench_rt");
    let bench_body = extract_fn_body(&src, "fn bench_block_size");
    let sweeps_rates =
        body.contains("96_000") || body.contains("192_000") || body.contains("44_100");
    let isolates_gen = !bench_body.contains("let start = Instant::now();\n        for pair in buf.as_chunks_mut::<2>().0 {\n            let (l, r) = gen.next_frame();");
    ProbeResult::from_check(
        "MAC-095",
        sweeps_rates && isolates_gen,
        "bench_rt_multi_rate_and_dsp_isolation",
        format!("sweeps_multiple_rates={sweeps_rates}, isolates_generator_from_dsp_timing={isolates_gen}"),
        "--bench-rt benchmarks multiple sample rates/buffer sizes and excludes generator from DSP timing",
    )
}

pub fn mac_096() -> ProbeResult {
    let script = read_app_file_or_empty("scripts/bundle-macos-app.sh");
    let swallows_codesign = script
        .contains("codesign --force --deep --sign - \"${BUNDLE_DIR}\" >/dev/null 2>&1 || true");
    let runs_plutil = script.contains("plutil -lint");
    let verifies_codesign = script.contains("codesign --verify");
    ProbeResult::from_check(
        "MAC-096",
        !swallows_codesign && runs_plutil && verifies_codesign,
        "bundle_script_plutil_and_codesign_verify",
        format!("swallows_codesign={swallows_codesign}, runs_plutil={runs_plutil}, verifies_codesign={verifies_codesign}"),
        "bundle-macos-app.sh validates Info.plist via plutil -lint and verifies codesign strictly",
    )
}

pub fn mac_097() -> ProbeResult {
    let script = read_app_file_or_empty("scripts/bundle-macos-app.sh");
    let has_icon = script.contains("CFBundleIconFile");
    let has_cat = script.contains("LSApplicationCategoryType");
    let has_gpu = script.contains("NSSupportsAutomaticGraphicsSwitching");
    let has_principal = script.contains("NSPrincipalClass");
    ProbeResult::from_check(
        "MAC-097",
        has_icon && has_cat && has_gpu && has_principal,
        "info_plist_macos_hygiene_keys",
        format!("icon={has_icon}, category={has_cat}, auto_gpu={has_gpu}, principal={has_principal}"),
        "Info.plist includes CFBundleIconFile, LSApplicationCategoryType, NSSupportsAutomaticGraphicsSwitching, NSPrincipalClass",
    )
}

pub fn mac_098() -> ProbeResult {
    let script = read_app_file_or_empty("scripts/bundle-macos-app.sh");
    let hardcoded_ver = script.contains("<string>0.1.0</string>");
    let declares_sph = script.contains("sph") && script.contains("CFBundleTypeExtensions");
    ProbeResult::from_check(
        "MAC-098",
        !hardcoded_ver && declares_sph,
        "bundle_dynamic_version_and_audio_extensions",
        format!("hardcoded_version_0_1_0={hardcoded_ver}, declares_sph_extensions={declares_sph}"),
        "bundle script derives CFBundleShortVersionString from Cargo.toml and declares audio/sph extensions",
    )
}

pub fn mac_099() -> ProbeResult {
    let script = read_app_file_or_empty("scripts/bundle-macos-app.sh");
    let cleans_xattr = script.contains("xattr -cr");
    let cleans_ds_store = script.contains(".DS_Store");
    let ds_store_present = file_exists("dist/.DS_Store") || file_exists(".DS_Store");
    ProbeResult::from_check(
        "MAC-099",
        cleans_xattr && cleans_ds_store,
        "bundle_xattr_and_ds_store_hygiene",
        format!("cleans_xattr={cleans_xattr}, cleans_ds_store={cleans_ds_store}, ds_store_in_tree={ds_store_present}"),
        "bundle script strips .DS_Store and extended attributes (xattr -cr) before codesign",
    )
}

pub fn mac_100() -> ProbeResult {
    let cargo = read_app_file_or_empty("Cargo.toml");
    let strips_symbols = cargo.contains("strip = \"symbols\"") || cargo.contains("strip = true");
    let cli = read_app_file_or_empty("src/cli.rs");
    let has_sustained_mem_check =
        cli.contains("sustained") || cli.contains("soak") || cli.contains("memory_growth");
    ProbeResult::from_check(
        "MAC-100",
        strips_symbols && has_sustained_mem_check,
        "release_strip_and_sustained_stream_check",
        format!("release_strip_symbols={strips_symbols}, sustained_stream_selftest={has_sustained_mem_check}"),
        "Cargo.toml strips release symbols and --self-test verifies sustained streaming without unbounded growth",
    )
}

pub fn run_all() -> Vec<ProbeResult> {
    vec![
        mac_081(),
        mac_082(),
        mac_083(),
        mac_084(),
        mac_085(),
        mac_086(),
        mac_087(),
        mac_088(),
        mac_089(),
        mac_090(),
        mac_091(),
        mac_092(),
        mac_093(),
        mac_094(),
        mac_095(),
        mac_096(),
        mac_097(),
        mac_098(),
        mac_099(),
        mac_100(),
    ]
}
