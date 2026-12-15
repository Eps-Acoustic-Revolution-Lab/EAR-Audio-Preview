use std::time::Instant;

use ear_macos_monitor::signal_source::create_stereo_ring;

use super::{extract_fn_body, read_app_file_or_empty, ProbeResult};

pub fn mac_021() -> ProbeResult {
    let src = read_app_file_or_empty("src/signal_source.rs");
    let uses_scalar_ring = src.contains("RingBuffer::<f32>::new")
        && src.contains("producer: Producer<f32>")
        && src.contains("consumer: Consumer<f32>");
    ProbeResult::from_check(
        "MAC-021",
        !uses_scalar_ring && !src.is_empty(),
        "atomic_stereo_pair_ring",
        format!("uses_scalar_f32_ring={uses_scalar_ring}"),
        "stereo ring stores (f32, f32) frames atomically to prevent L/R channel swap",
    )
}

pub fn mac_022() -> ProbeResult {
    let src = read_app_file_or_empty("src/signal_source.rs");
    let body = extract_fn_body(&src, "fn push_interleaved");
    let per_frame_push = body.contains("self.push_frame(") && !body.contains("write_chunk");
    let (mut prod, mut cons) = create_stereo_ring(4096);
    let chunk = vec![0.25_f32; 2048];
    let t0 = Instant::now();
    let mut pushed_total = 0_usize;
    for _ in 0..500 {
        pushed_total += prod.push_interleaved(&chunk);
        cons.clear();
    }
    let elapsed_us = t0.elapsed().as_secs_f64() * 1_000_000.0;
    ProbeResult::from_check(
        "MAC-022",
        !per_frame_push && !body.is_empty(),
        "bulk_ring_push_chunk",
        format!(
            "per_frame_push={per_frame_push}, 500x1024_us={elapsed_us:.1}, pushed={pushed_total}"
        ),
        "push_interleaved uses rtrb::write_chunk_uninit bulk transfer",
    )
}

pub fn mac_023() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn next_processed_frame");
    let tracks_file_underflow =
        body.contains("underflow") || src.contains("file_underflows") || src.contains("xrun");
    ProbeResult::from_check(
        "MAC-023",
        tracks_file_underflow,
        "file_ring_underflow_counter",
        format!("tracks_file_underflow={tracks_file_underflow}"),
        "file ring underflow increments atomic counter and exposes xrun telemetry",
    )
}

pub fn mac_024() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn next_processed_frame");
    let raw_unwrap = body.contains("self.input_cons.pop_frame().unwrap_or((0.0, 0.0))");
    let has_input_underflow = src.contains("input_underflows") || src.contains("input_xruns");
    ProbeResult::from_check(
        "MAC-024",
        !raw_unwrap && has_input_underflow,
        "live_input_underflow_telemetry",
        format!("raw_zero_unwrap={raw_unwrap}, has_counter={has_input_underflow}"),
        "live input ring underflow tracks atomic xruns and handles jitter smoothly",
    )
}

pub fn mac_025() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn build_input_stream");
    let drops_silently = body.contains("let _ = producer.push_frame(l, r);");
    let tracks_overflow = src.contains("input_overflows") || src.contains("dropped_input");
    ProbeResult::from_check(
        "MAC-025",
        !drops_silently && tracks_overflow,
        "live_input_overflow_counter",
        format!("silent_push_drop={drops_silently}, tracks_overflow={tracks_overflow}"),
        "input callback counts overflow drops via AtomicU64",
    )
}

pub fn mac_026() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn apply_command");
    let drains_on_switch = body.contains("input_cons.clear()")
        || (body.contains("SetSourceKind") && body.contains("clear()"));
    let (mut prod, cons) = create_stereo_ring(256);
    for _ in 0..128 {
        let _ = prod.push_frame(0.9, 0.9);
    }
    let stale_frames = cons.available_frames();
    ProbeResult::from_check(
        "MAC-026",
        drains_on_switch,
        "flush_stale_input_on_source_switch",
        format!(
            "drains_input_ring_on_switch={drains_on_switch}, simulated_stale_frames={stale_frames}"
        ),
        "switching to LiveInput clears stale pre-buffered input frames",
    )
}

pub fn mac_027() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn next_processed_frame");
    let silent_drop = body.contains("let _ = self.telemetry_prod.push_frame(out_l, out_r);");
    let tracks_drops = src.contains("telemetry_drops") || src.contains("dropped_telemetry");
    ProbeResult::from_check(
        "MAC-027",
        !silent_drop && tracks_drops,
        "telemetry_overflow_counter",
        format!("silent_telemetry_drop={silent_drop}, tracks_drops={tracks_drops}"),
        "RT callback tracks dropped telemetry frames via AtomicU64",
    )
}

pub fn mac_028() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn send_command");
    let drops_cmd = body.contains("let _ = self.cmd_prod.push(cmd);");
    ProbeResult::from_check(
        "MAC-028",
        !drops_cmd && !body.is_empty(),
        "command_ring_overflow_handling",
        format!("silently_discards_cmd_push_err={drops_cmd}"),
        "send_command tracks or queues commands when RT command ring is full",
    )
}

pub fn mac_029() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let has_decode_thread = src.contains("std::thread") || src.contains("JoinHandle");
    let pump_in_ui =
        extract_fn_body(&src, "fn pump_and_snapshot").contains("self.pump_file_ring();");
    ProbeResult::from_check(
        "MAC-029",
        has_decode_thread && !pump_in_ui,
        "background_file_decode_thread",
        format!("has_decode_thread={has_decode_thread}, decodes_on_ui_thread={pump_in_ui}"),
        "local file decode/resample runs on a dedicated worker thread with clean join",
    )
}

pub fn mac_030() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn pump_and_snapshot");
    let fixed_8192 = body.contains("drain_ring(&mut self.telemetry_cons, 8192)");
    ProbeResult::from_check(
        "MAC-030",
        !fixed_8192 && !body.is_empty(),
        "sample_rate_scaled_telemetry_drain",
        format!("hardcoded_8192_drain_cap={fixed_8192}"),
        "telemetry drain budget scales with sample_rate_hz to sustain 192 kHz",
    )
}

pub fn mac_031() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn process_output_f32");
    let plain_store = body.contains("limiter_gr_bits\n            .store(worst_gr.to_bits()")
        || body.contains("limiter_gr_bits.store(worst_gr.to_bits()");
    let atomic_latch =
        src.contains("compare_exchange") || src.contains("fetch_min") || src.contains("swap(");
    ProbeResult::from_check(
        "MAC-031",
        !plain_store && atomic_latch,
        "limiter_gr_atomic_min_latch",
        format!("overwrites_per_callback={plain_store}, atomic_latch={atomic_latch}"),
        "limiter GR uses atomic min-latch + UI swap-reset so transient hits are never missed",
    )
}

pub fn mac_032() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn pump_and_snapshot");
    let hardcoded_800 = body.contains("[0.0_f32; 800 * 2]");
    let ignores_file = !body.contains("ActiveSourceKind::LocalFile") && hardcoded_800;
    ProbeResult::from_check(
        "MAC-032",
        !hardcoded_800 && !ignores_file,
        "software_fallback_dt_and_file_source",
        format!("hardcoded_800_frames={hardcoded_800}, ignores_local_file={ignores_file}"),
        "software_fallback paces by elapsed dt * sample_rate and supports LocalFile source",
    )
}

pub fn mac_033() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn refresh_devices");
    let ignores_err =
        body.contains("if let Ok(inv) = enumerate_devices()") && !body.contains("Err(");
    let checks_unplug =
        body.contains("selected_input_name") || body.contains("selected_output_name");
    ProbeResult::from_check(
        "MAC-033",
        !ignores_err && checks_unplug,
        "refresh_devices_err_and_unplug_detection",
        format!("ignores_enum_err={ignores_err}, checks_selected_unplug={checks_unplug}"),
        "refresh_devices reports enumeration failures and flags unplugged active devices",
    )
}

pub fn mac_034() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn build_with_devices");
    let fixed_caps = body.contains("create_stereo_ring(FILE_RING_CAPACITY_FRAMES)")
        && body.contains("create_stereo_ring(TELEMETRY_RING_CAPACITY_FRAMES)");
    ProbeResult::from_check(
        "MAC-034",
        !fixed_caps && !body.is_empty(),
        "sample_rate_scaled_ring_capacities",
        format!("hardcoded_ring_capacities={fixed_caps}"),
        "ring buffer frame capacities scale proportionally with sample_rate_hz",
    )
}

pub fn run_all() -> Vec<ProbeResult> {
    vec![
        mac_021(),
        mac_022(),
        mac_023(),
        mac_024(),
        mac_025(),
        mac_026(),
        mac_027(),
        mac_028(),
        mac_029(),
        mac_030(),
        mac_031(),
        mac_032(),
        mac_033(),
        mac_034(),
    ]
}
