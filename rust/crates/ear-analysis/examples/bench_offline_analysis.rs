use std::f32::consts::TAU;
use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use ear_analysis::{
    compare_residual, estimate_alignment, AlignmentOptions, AnalysisResult, EqualLoudnessFilter,
    HarmonicAnalyzer, LoudnessConfig, SequenceConfig, SequenceFeatureAnalyzer,
    StreamingLoudnessAnalyzer, DEFAULT_CHUNK_SIZE,
};

fn current_rss_mb() -> f64 {
    let pid = std::process::id().to_string();
    let Ok(out) = Command::new("ps").args(["-o", "rss=", "-p", &pid]).output() else {
        return 0.0;
    };
    let text = String::from_utf8_lossy(&out.stdout);
    let kb: f64 = text.trim().parse().unwrap_or(0.0);
    kb / 1024.0
}

fn generate_test_audio(sample_rate: u32, duration_sec: usize, seed: u64) -> Vec<f32> {
    let n = (sample_rate as usize) * duration_sec;
    let mut out = Vec::with_capacity(n);
    let mut state = seed.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let inv_sr = 1.0_f32 / (sample_rate as f32);
    for i in 0..n {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1);
        let noise = (((state >> 33) as f32) / ((1_u64 << 31) as f32) - 1.0) * 0.05;
        let t = (i as f32) * inv_sr;
        let f0 = if (i / (sample_rate as usize)).is_multiple_of(2) {
            220.0
        } else {
            329.6276
        };
        let s = 0.35 * (TAU * f0 * t).sin()
            + 0.18 * (TAU * 2.0 * f0 * t).sin()
            + 0.09 * (TAU * 3.0 * f0 * t).sin()
            + noise;
        out.push(s);
    }
    out
}

fn bench_sequence(
    samples: &[f32],
    sr: u32,
    duration_sec: usize,
    baseline_ms: Option<f64>,
) -> AnalysisResult<()> {
    let cancel = AtomicBool::new(false);
    let cfg_chunk = if duration_sec == 5 {
        SequenceConfig::with_hop_sec(sr, 0.02)
    } else {
        SequenceConfig::for_duration(duration_sec as f64, sr)
    };
    let mut cfg_whole = cfg_chunk;
    cfg_whole.chunk_size = samples.len().max(2048);

    let rss_before = current_rss_mb();
    let t0 = Instant::now();
    let prof_chunk = SequenceFeatureAnalyzer::analyze_slice(samples, cfg_chunk, &cancel)?;
    let chunk_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let rss_after = current_rss_mb();

    let t1 = Instant::now();
    let prof_whole = SequenceFeatureAnalyzer::analyze_slice(samples, cfg_whole, &cancel)?;
    let whole_ms = t1.elapsed().as_secs_f64() * 1000.0;

    let speedup = baseline_ms.map_or(0.0, |b| b / chunk_ms.max(1e-6));
    println!(
        "sequence {:>3}s | frames={:<4} | chunked={:>7.2}ms | whole={:>7.2}ms | rss_delta={:>+6.2}MB | node_base={:>7.2}ms | speedup={:>6.1}x",
        duration_sec,
        prof_chunk.time_sec.len().min(prof_whole.time_sec.len()),
        chunk_ms,
        whole_ms,
        rss_after - rss_before,
        baseline_ms.unwrap_or(0.0),
        speedup
    );
    Ok(())
}

fn bench_harmonic(
    samples: &[f32],
    sr: u32,
    duration_sec: usize,
    baseline_ms: Option<f64>,
) -> AnalysisResult<()> {
    let cancel = AtomicBool::new(false);
    let rss_before = current_rss_mb();
    let t0 = Instant::now();
    let prof = HarmonicAnalyzer::analyze_slice(samples, sr, &cancel)?;
    let chunk_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let rss_after = current_rss_mb();

    let mut whole_eq = samples.to_vec();
    let t_eq_whole = Instant::now();
    let mut eq_w = EqualLoudnessFilter::new(sr)?;
    eq_w.process_in_place(&mut whole_eq);
    let eq_whole_ms = t_eq_whole.elapsed().as_secs_f64() * 1000.0;

    let t_eq_chunk = Instant::now();
    let mut eq_c = EqualLoudnessFilter::new(sr)?;
    let mut scratch = vec![0.0_f32; DEFAULT_CHUNK_SIZE];
    for chunk in samples.chunks(DEFAULT_CHUNK_SIZE) {
        eq_c.process_chunk(chunk, &mut scratch[..chunk.len()])?;
    }
    let eq_chunk_ms = t_eq_chunk.elapsed().as_secs_f64() * 1000.0;

    let speedup = baseline_ms.map_or(0.0, |b| b / chunk_ms.max(1e-6));
    println!(
        "harmonic {:>3}s | chroma={:<4} mel={:<6} | chunked={:>7.2}ms | eq_chunk={:>5.2}ms eq_whole={:>5.2}ms | rss_delta={:>+6.2}MB | node_base={:>7.2}ms | speedup={:>6.1}x",
        duration_sec,
        prof.chroma_time_sec.len(),
        prof.melody_hz.len(),
        chunk_ms,
        eq_chunk_ms,
        eq_whole_ms,
        rss_after - rss_before,
        baseline_ms.unwrap_or(0.0),
        speedup
    );
    Ok(())
}

fn bench_loudness(
    left: &[f32],
    right: &[f32],
    sr: u32,
    duration_sec: usize,
    baseline_ms: Option<f64>,
) -> AnalysisResult<()> {
    let cancel = AtomicBool::new(false);
    let cfg = LoudnessConfig::default_for(sr, 2);
    let rss_before = current_rss_mb();
    let t0 = Instant::now();
    let prof = StreamingLoudnessAnalyzer::analyze_planar(&[left, right], cfg, &cancel)?;
    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let rss_after = current_rss_mb();

    let t_hover = Instant::now();
    let mut hover_sum = 0.0_f64;
    for i in 0..60 {
        let s = (i as f64) * 0.05;
        let q = prof.true_peak_cache.query_window_sec(s, s + 0.34);
        if q.max_db_tp.is_finite() {
            hover_sum += f64::from(q.max_db_tp);
        }
    }
    let hover_us = t_hover.elapsed().as_secs_f64() * 1_000_000.0;

    let speedup = baseline_ms.map_or(0.0, |b| b / elapsed_ms.max(1e-6));
    println!(
        "loudness {:>3}s | LUFS={:>6.2} dBTP={:>6.2} | 1pass={:>7.2}ms | hover60={:>6.2}us (sum={:.1}) | rss_delta={:>+6.2}MB | node_base={:>7.2}ms | speedup={:>6.1}x",
        duration_sec,
        prof.integrated_lufs,
        prof.max_true_peak_db_tp,
        elapsed_ms,
        hover_us,
        hover_sum,
        rss_after - rss_before,
        baseline_ms.unwrap_or(0.0),
        speedup
    );
    Ok(())
}

fn generate_broadband_fixture(sample_rate: u32, duration_sec: usize, seed: u64) -> Vec<f32> {
    let n = (sample_rate as usize) * duration_sec;
    let mut out = Vec::with_capacity(n);
    let mut state = seed.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let inv_sr = 1.0_f32 / (sample_rate as f32);
    for i in 0..n {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1);
        let noise = (((state >> 33) as f32) / ((1_u64 << 31) as f32) - 1.0) * 0.4;
        let t = (i as f32) * inv_sr;
        let mod_env = 0.6 + 0.4 * (TAU * 0.37 * t).sin();
        out.push(mod_env * (noise + 0.15 * (TAU * 183.0 * t).sin()));
    }
    out
}

fn bench_alignment(sr: u32, duration_sec: usize) -> AnalysisResult<()> {
    let left = generate_broadband_fixture(sr, duration_sec, 71);
    let right = generate_broadband_fixture(sr, duration_sec, 89);
    let lag = 2417_isize;
    let n = left.len();
    let mut b_left = vec![0.0_f32; n];
    let mut b_right = vec![0.0_f32; n];
    let u_lag = lag as usize;
    if u_lag < n {
        b_left[u_lag..].copy_from_slice(&left[..n - u_lag]);
        b_right[u_lag..].copy_from_slice(&right[..n - u_lag]);
    }
    for (dst, &src) in b_left.iter_mut().zip(left.iter()) {
        *dst = *dst * 0.9 + src * 0.005;
    }

    let t_est = Instant::now();
    let est2 = estimate_alignment(
        &[&left, &right],
        &[&b_left, &b_right],
        sr,
        AlignmentOptions {
            max_lag_seconds: 2.0,
        },
    )?;
    let est2_ms = t_est.elapsed().as_secs_f64() * 1000.0;

    let t_est10 = Instant::now();
    let est10 = estimate_alignment(
        &[&left, &right],
        &[&b_left, &b_right],
        sr,
        AlignmentOptions {
            max_lag_seconds: 10.0,
        },
    )?;
    let est10_ms = t_est10.elapsed().as_secs_f64() * 1000.0;

    let t_res = Instant::now();
    let res = compare_residual(
        &[&left, &right],
        &[&b_left, &b_right],
        sr,
        est2.offset_samples,
        true,
    )?;
    let res_ms = t_res.elapsed().as_secs_f64() * 1000.0;

    println!(
        "align    {:>3}s | ok={} lag2={} ({:>5.2}ms) | lag10={} ({:>5.2}ms) | residual_1pass={:>5.2}ms (null={:.2}dB)",
        duration_sec,
        est2.accepted,
        est2.offset_samples,
        est2_ms,
        est10.offset_samples,
        est10_ms,
        res_ms,
        res.null_depth_db.unwrap_or(0.0)
    );
    Ok(())
}

fn main() -> AnalysisResult<()> {
    let sr = 48_000_u32;
    println!("=== EAR-Analysis Pure-Rust Chunked Offline Benchmarks (48kHz) ===");
    println!("Initial RSS: {:.2} MB", current_rss_mb());

    let audio_300_l = generate_test_audio(sr, 300, 11);
    let audio_300_r = generate_test_audio(sr, 300, 29);
    let len_5 = (sr as usize) * 5;
    let len_60 = (sr as usize) * 60;

    println!("After fixture allocation RSS: {:.2} MB", current_rss_mb());

    bench_sequence(&audio_300_l[..len_5], sr, 5, Some(69.92))?;
    bench_sequence(&audio_300_l[..len_60], sr, 60, Some(1000.81))?;
    bench_sequence(&audio_300_l, sr, 300, None)?;

    bench_harmonic(&audio_300_l[..len_5], sr, 5, Some(403.32))?;
    bench_harmonic(&audio_300_l[..len_60], sr, 60, Some(4779.43))?;
    bench_harmonic(&audio_300_l, sr, 300, None)?;

    bench_loudness(&audio_300_l[..len_5], &audio_300_r[..len_5], sr, 5, None)?;
    bench_loudness(
        &audio_300_l[..len_60],
        &audio_300_r[..len_60],
        sr,
        60,
        Some(413.56),
    )?;
    bench_loudness(&audio_300_l, &audio_300_r, sr, 300, Some(2038.94))?;

    bench_alignment(sr, 60)?;
    bench_alignment(sr, 300)?;

    println!("Final RSS: {:.2} MB", current_rss_mb());
    Ok(())
}
