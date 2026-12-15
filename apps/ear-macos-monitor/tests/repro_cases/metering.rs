use std::f64::consts::TAU;
use std::time::Instant;

use ear_dsp::weighting::WeightingKind;
use ear_macos_monitor::metering::{MeteringEngine, GONIOMETER_POINTS};

use super::{extract_fn_body, read_app_file_or_empty, ProbeResult};

fn make_sine_block(sr: u32, freq_hz: f64, frames: usize, amp: f32, start_idx: usize) -> Vec<f32> {
    let mut out = vec![0.0_f32; frames * 2];
    for i in 0..frames {
        let s = (TAU * freq_hz * ((start_idx + i) as f64) / f64::from(sr)).sin() as f32 * amp;
        out[i * 2] = s;
        out[i * 2 + 1] = s;
    }
    out
}

pub fn mac_055() -> ProbeResult {
    let src = read_app_file_or_empty("src/metering.rs");
    let body = extract_fn_body(&src, "fn update_fft_and_phase");
    let recomputes_weighting = body.contains("weighting_db(") && body.contains(".log2()");
    let mut elapsed_us = 0.0_f64;
    if let Ok(mut meter) = MeteringEngine::new(48_000) {
        meter.set_weighting(WeightingKind::K);
        let block = make_sine_block(48_000, 1000.0, 512, 0.25, 0);
        let t0 = Instant::now();
        for _ in 0..200 {
            meter.ingest_interleaved(&block);
        }
        elapsed_us = t0.elapsed().as_secs_f64() * 1_000_000.0;
    }
    ProbeResult::from_check(
        "MAC-055",
        !recomputes_weighting && !body.is_empty(),
        "spectrum_weighting_tilt_lut",
        format!("recomputes_weighting_per_frame={recomputes_weighting}, 200xK_us={elapsed_us:.1}"),
        "MeteringEngine caches 96-band tilt+weighting offset LUT instead of recomputing per ingest",
    )
}

pub fn mac_056() -> ProbeResult {
    let src = read_app_file_or_empty("src/metering.rs");
    let body = extract_fn_body(&src, "fn ingest_interleaved");
    let unconditional_fft = body.contains("self.update_fft_and_phase(dt_sec);")
        && !body.contains("fft_hop")
        && !body.contains("frames_since_fft");
    let mut small_us = 0.0_f64;
    if let Ok(mut meter) = MeteringEngine::new(48_000) {
        let tiny = make_sine_block(48_000, 1000.0, 64, 0.25, 0);
        let t0 = Instant::now();
        for _ in 0..300 {
            meter.ingest_interleaved(&tiny);
        }
        small_us = t0.elapsed().as_secs_f64() * 1_000_000.0;
    }
    ProbeResult::from_check(
        "MAC-056",
        !unconditional_fft && !body.is_empty(),
        "hop_gated_fft_scheduling",
        format!("unconditional_fft_every_ingest={unconditional_fft}, 300x64f_us={small_us:.1}"),
        "FFT executes on a bounded hop schedule rather than every tiny ingest call",
    )
}

pub fn mac_057() -> ProbeResult {
    let mut corr_with_dc = 1.0_f32;
    let mut low_bin_db = 0.0_f32;
    if let Ok(mut meter) = MeteringEngine::new(48_000) {
        meter.set_tilt_db_per_oct(0.0);
        meter.set_weighting(WeightingKind::Z);
        let mut block = vec![0.0_f32; 4096 * 2];
        for i in 0..4096 {
            let ac = (TAU * 1000.0 * (i as f64) / 48_000.0).sin() as f32 * 0.05;
            block[i * 2] = 0.35 + ac;
            block[i * 2 + 1] = 0.35 - ac;
        }
        for _ in 0..4 {
            meter.ingest_interleaved(&block);
        }
        let snap = meter.snapshot();
        corr_with_dc = snap.broadband_correlation;
        low_bin_db = snap.spectrum_db[0];
    }
    ProbeResult::from_check(
        "MAC-057",
        corr_with_dc < -0.5 && low_bin_db < -60.0,
        "dc_offset_leak_and_corr_bias",
        format!("corr_anti_phase_plus_dc={corr_with_dc:+.3}, band0_db={low_bin_db:.1}"),
        "DC mean is removed before FFT and correlation so anti-phase AC reads <-0.5",
    )
}

pub fn mac_058() -> ProbeResult {
    let mut lufs_after_recovery = -70.0_f32;
    if let Ok(mut meter) = MeteringEngine::new(48_000) {
        meter.ingest_interleaved(&[f32::NAN, f32::INFINITY, 0.0, 0.0]);
        for rep in 0..12 {
            let block = make_sine_block(48_000, 1000.0, 4800, 0.25, rep * 4800);
            meter.ingest_interleaved(&block);
        }
        lufs_after_recovery = meter.snapshot().loudness.momentary_lufs;
    }
    ProbeResult::from_check(
        "MAC-058",
        lufs_after_recovery > -25.0,
        "metering_nan_ebur128_poisoning",
        format!("lufs_m_after_nan_then_1.2s_sine={lufs_after_recovery:.2} LUFS"),
        "non-finite samples are sanitized before EBU R128 and FFT ingestion",
    )
}

pub fn mac_059() -> ProbeResult {
    let mut chronological = false;
    let mut first_val = 0.0_f32;
    let mut last_val = 0.0_f32;
    if let Ok(mut meter) = MeteringEngine::new(48_000) {
        let total = GONIOMETER_POINTS + 100;
        let mut block = Vec::with_capacity(total * 2);
        for i in 0..total {
            let v = (i as f32) / (total as f32);
            block.push(v);
            block.push(v);
        }
        meter.ingest_interleaved(&block);
        let snap = meter.snapshot();
        if let (Some(f), Some(l)) = (
            snap.goniometer_points.first(),
            snap.goniometer_points.last(),
        ) {
            first_val = f.0;
            last_val = l.0;
            chronological =
                last_val > first_val && snap.goniometer_points.windows(2).all(|w| w[1].0 >= w[0].0);
        }
    }
    ProbeResult::from_check(
        "MAC-059",
        chronological,
        "goniometer_chronological_order",
        format!("chronological={chronological}, first={first_val:.3}, last={last_val:.3}"),
        "snapshot exports goniometer_points unwrapped from oldest to newest",
    )
}

pub fn mac_060() -> ProbeResult {
    let src = read_app_file_or_empty("src/metering.rs");
    let body = extract_fn_body(&src, "fn snapshot");
    let clone_count = body.matches(".clone()").count();
    let mut snap_us = 0.0_f64;
    if let Ok(meter) = MeteringEngine::new(48_000) {
        let t0 = Instant::now();
        for _ in 0..2000 {
            let s = meter.snapshot();
            std::hint::black_box(s.total_frames_processed);
        }
        snap_us = t0.elapsed().as_secs_f64() * 1_000_000.0;
    }
    let has_in_place = src.contains("snapshot_into(") || clone_count == 0;
    ProbeResult::from_check(
        "MAC-060",
        has_in_place,
        "snapshot_heap_clones_per_frame",
        format!("vec_clones_in_snapshot={clone_count}, 2000_snapshots_us={snap_us:.1}"),
        "MeteringEngine provides zero-allocation snapshot_into or fixed-array TelemetrySnapshot",
    )
}

pub fn mac_061() -> ProbeResult {
    let src = read_app_file_or_empty("src/metering.rs");
    let under_allocated = src.contains("drain_scratch: Vec::with_capacity(8192)");
    ProbeResult::from_check(
        "MAC-061",
        !under_allocated && !src.is_empty(),
        "drain_scratch_capacity",
        format!("under_allocated_8192_floats={under_allocated}"),
        "drain_scratch pre-allocates >= 16384 floats (or matches max_frames * 2)",
    )
}

pub fn mac_062() -> ProbeResult {
    let mut db_1k = -120.0_f32;
    let mut db_12k = -120.0_f32;
    if let Ok(mut m1) = MeteringEngine::new(48_000) {
        m1.set_tilt_db_per_oct(0.0);
        m1.set_weighting(WeightingKind::Z);
        let b1 = make_sine_block(48_000, 1000.0, 4096, 0.25, 0);
        m1.ingest_interleaved(&b1);
        db_1k = m1
            .snapshot()
            .spectrum_db
            .iter()
            .copied()
            .fold(-120.0_f32, f32::max);
    }
    if let Ok(mut m2) = MeteringEngine::new(48_000) {
        m2.set_tilt_db_per_oct(0.0);
        m2.set_weighting(WeightingKind::Z);
        let b2 = make_sine_block(48_000, 12_000.0, 4096, 0.25, 0);
        m2.ingest_interleaved(&b2);
        db_12k = m2
            .snapshot()
            .spectrum_db
            .iter()
            .copied()
            .fold(-120.0_f32, f32::max);
    }
    let droop_db = (db_1k - db_12k).abs();
    ProbeResult::from_check(
        "MAC-062",
        droop_db < 3.0,
        "spectrum_high_freq_tone_droop_db",
        format!("peak_1k={db_1k:.2} dB, peak_12k={db_12k:.2} dB, diff={droop_db:.2} dB"),
        "equal-amplitude 1 kHz and 12 kHz tones display within 3.0 dB (peak/sum pooling)",
    )
}

pub fn mac_063() -> ProbeResult {
    let src = read_app_file_or_empty("src/metering.rs");
    let body = extract_fn_body(&src, "fn build_log_ranges");
    let overlapping_ceil =
        body.contains("(f0 / bin_hz).floor()") && body.contains("(f1 / bin_hz).ceil()");
    let mut dup_low_bands = 0_usize;
    if let Ok(mut m) = MeteringEngine::new(192_000) {
        m.set_tilt_db_per_oct(0.0);
        m.set_weighting(WeightingKind::Z);
        let b = make_sine_block(192_000, 94.0, 4096, 0.5, 0);
        m.ingest_interleaved(&b);
        let snap = m.snapshot();
        for w in snap.spectrum_db[..24].windows(2) {
            if (w[0] - w[1]).abs() < 1e-4 && w[0] > -40.0 {
                dup_low_bands += 1;
            }
        }
    }
    ProbeResult::from_check(
        "MAC-063",
        !overlapping_ceil && dup_low_bands < 10,
        "spectrum_low_bin_collapse_and_overlap",
        format!("overlapping_floor_ceil={overlapping_ceil}, identical_low_bands_at_192k={dup_low_bands}"),
        "log spectrum avoids bin overlap and improves low-frequency resolution (larger FFT or interpolation)",
    )
}

pub fn mac_064() -> ProbeResult {
    let mut rms_small = -120.0_f32;
    let mut rms_large = -120.0_f32;
    if let (Ok(mut m_small), Ok(mut m_large)) =
        (MeteringEngine::new(48_000), MeteringEngine::new(48_000))
    {
        for i in 0..75 {
            let b = make_sine_block(48_000, 1000.0, 64, 0.5, i * 64);
            m_small.ingest_interleaved(&b);
        }
        for i in 0..5 {
            let b = make_sine_block(48_000, 1000.0, 960, 0.5, i * 960);
            m_large.ingest_interleaved(&b);
        }
        rms_small = m_small.snapshot().lr_meters[0].rms_db;
        rms_large = m_large.snapshot().lr_meters[0].rms_db;
    }
    let diff_db = (rms_small - rms_large).abs();
    ProbeResult::from_check(
        "MAC-064",
        diff_db < 1.5,
        "ballistics_block_size_invariance_db",
        format!("rms_64f={rms_small:.2} dB vs rms_960f={rms_large:.2} dB (diff={diff_db:.2} dB)"),
        "RMS and correlation smoothing alphas are time-constant invariant without 0.05/0.1 floor clamps",
    )
}

pub fn mac_065() -> ProbeResult {
    let mut hold_after_3s_silence = 0.0_f32;
    if let Ok(mut meter) = MeteringEngine::new(48_000) {
        let burst = make_sine_block(48_000, 1000.0, 512, 0.9, 0);
        meter.ingest_interleaved(&burst);
        let silence_3s = vec![0.0_f32; 48_000 * 3 * 2];
        meter.ingest_interleaved(&silence_3s);
        hold_after_3s_silence = meter.snapshot().lr_meters[0].peak_hold_db;
    }
    let src = read_app_file_or_empty("src/metering.rs");
    let body = extract_fn_body(&src, "impl ChannelTracker");
    let clamps_dt = body.contains("dt_sec.clamp(") || body.contains("dt.clamp(");
    ProbeResult::from_check(
        "MAC-065",
        clamps_dt && hold_after_3s_silence < -3.0,
        "peak_hold_dt_clamping_and_rollover",
        format!("clamps_dt={clamps_dt}, hold_after_3s_silence_db={hold_after_3s_silence:.2}"),
        "ChannelTracker clamps dt_sec and decays peak_hold_db once 2.0s hold expires within a batch",
    )
}

pub fn mac_066() -> ProbeResult {
    let mut updated_points = 0_usize;
    if let Ok(mut meter) = MeteringEngine::new(48_000) {
        let block = make_sine_block(48_000, 1000.0, 48_000, 0.25, 0);
        meter.ingest_interleaved(&block);
        let snap = meter.snapshot();
        updated_points = snap
            .loudness_history_m
            .iter()
            .filter(|&&v| v > -69.0)
            .count();
    }
    ProbeResult::from_check(
        "MAC-066",
        updated_points >= 5,
        "loudness_history_multi_hop_ingest",
        format!("history_points_for_1s_batch={updated_points} (expected ~6..10)"),
        "1-second batch advances loudness history across all 100ms hops instead of only 1 point",
    )
}

pub fn mac_067() -> ProbeResult {
    let zero_accepted = MeteringEngine::new(0).is_ok();
    let high_sr_clamped = MeteringEngine::new(384_000).is_ok();
    let src = read_app_file_or_empty("src/metering.rs");
    let silently_clamps = src.contains("sample_rate_hz.clamp(8_000, 192_000)");
    ProbeResult::from_check(
        "MAC-067",
        !zero_accepted && !silently_clamps,
        "metering_sample_rate_validation",
        format!("accepts_sr_0={zero_accepted}, accepts_384k={high_sr_clamped}, silently_clamps={silently_clamps}"),
        "MeteringEngine::new rejects invalid sample_rate_hz (0) instead of silently clamping",
    )
}

pub fn mac_068() -> ProbeResult {
    let src = read_app_file_or_empty("src/metering.rs");
    let clear_body = extract_fn_body(&src, "fn clear_clips");
    let reset_body = extract_fn_body(&src, "fn reset_loudness");
    let resets_hold = clear_body.contains("spectrum_hold_sec");
    let resets_frames_or_corr = reset_body.contains("total_frames_processed")
        || reset_body.contains("broadband_correlation");
    ProbeResult::from_check(
        "MAC-068",
        resets_hold && resets_frames_or_corr,
        "clear_clips_and_reset_completeness",
        format!(
            "clears_spectrum_hold={resets_hold}, resets_loudness_counters={resets_frames_or_corr}"
        ),
        "clear_clips resets spectrum_hold_sec timers and reset_loudness resets stale state",
    )
}

pub fn run_all() -> Vec<ProbeResult> {
    vec![
        mac_055(),
        mac_056(),
        mac_057(),
        mac_058(),
        mac_059(),
        mac_060(),
        mac_061(),
        mac_062(),
        mac_063(),
        mac_064(),
        mac_065(),
        mac_066(),
        mac_067(),
        mac_068(),
    ]
}
