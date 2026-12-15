#![forbid(unsafe_code)]

use std::f64::consts::PI;
use std::process::Command;
use std::time::Instant;

use ear_dsp::WindowKind;
use ear_stft::{compute_whole_stft, ChunkedStftProcessor, StftConfig, StftError, StftOutputMode};

fn read_current_rss_kib() -> Option<u64> {
    let pid = std::process::id().to_string();
    let output = Command::new("ps")
        .args(["-o", "rss=", "-p", &pid])
        .output()
        .ok()?;
    let text = String::from_utf8(output.stdout).ok()?;
    text.trim().parse::<u64>().ok()
}

fn fill_synth_chunk(buf: &mut [f32], start_sample: usize, sample_rate_hz: f64) {
    let inv_sr = 1.0 / sample_rate_hz;
    let w1 = 2.0 * PI * 440.0;
    let w2 = 2.0 * PI * 1760.0;
    let w3 = 2.0 * PI * 6200.0;
    for (i, dst) in buf.iter_mut().enumerate() {
        let t = ((start_sample + i) as f64) * inv_sr;
        *dst = (0.5 * (w1 * t).sin() + 0.3 * (w2 * t).cos() + 0.2 * (w3 * t).sin()) as f32;
    }
}

fn build_whole_signal(total_samples: usize, sample_rate_hz: f64) -> Vec<f32> {
    let mut pcm = vec![0.0_f32; total_samples];
    fill_synth_chunk(&mut pcm, 0, sample_rate_hz);
    pcm
}

struct CaseSpec {
    label: &'static str,
    duration_sec: usize,
    window_size: usize,
    hop_size: usize,
    chunk_size: usize,
    mel_filters: Option<usize>,
    repeats: usize,
}

struct BenchMetrics {
    wall_ms: f64,
    realtime_x: f64,
    msamples_per_sec: f64,
    working_kb: f64,
    output_kb: f64,
    rss_before_mb: f64,
    rss_after_mb: f64,
    frames: usize,
    bins: usize,
    checksum: f64,
}

fn make_config(spec: &CaseSpec, sample_rate_hz: f64, parallel: bool) -> StftConfig {
    let mut cfg = StftConfig::new(spec.window_size, spec.hop_size, sample_rate_hz);
    cfg.window_kind = WindowKind::Hann;
    cfg.chunk_size = spec.chunk_size;
    cfg.parallel = parallel;
    if let Some(num_filters) = spec.mel_filters {
        cfg.min_frequency_hz = 20.0;
        cfg.max_frequency_hz = 20_000.0;
        cfg.output_mode = StftOutputMode::MelDb {
            num_filters,
            floor_db: -160.0,
        };
    }
    cfg
}

fn bench_whole(spec: &CaseSpec, sample_rate_hz: f64) -> Result<BenchMetrics, StftError> {
    let total_samples = spec.duration_sec * (sample_rate_hz as usize);
    let cfg = make_config(spec, sample_rate_hz, false);
    let rss_before_mb = (read_current_rss_kib().unwrap_or(0) as f64) / 1024.0;
    let pcm = build_whole_signal(total_samples, sample_rate_hz);

    let warmup = compute_whole_stft(&pcm, &cfg)?;
    std::hint::black_box(warmup.values.first());

    let mut total_ms = 0.0_f64;
    let mut last_frames = 0_usize;
    let mut last_bins = 0_usize;
    let mut working_bytes = 0_usize;
    let mut output_bytes = 0_usize;
    let mut checksum = 0.0_f64;

    for _ in 0..spec.repeats {
        let t0 = Instant::now();
        let out = compute_whole_stft(&pcm, &cfg)?;
        total_ms += t0.elapsed().as_secs_f64() * 1000.0;
        last_frames = out.frame_count;
        last_bins = out.bin_count;
        working_bytes = out.memory_stats.working_buffer_bytes;
        output_bytes = out.memory_stats.output_bytes;
        checksum = out.values.iter().step_by(997).map(|&v| f64::from(v)).sum();
    }

    let rss_after_mb = (read_current_rss_kib().unwrap_or(0) as f64) / 1024.0;
    let wall_ms = total_ms / (spec.repeats as f64);
    let secs = wall_ms / 1000.0;

    Ok(BenchMetrics {
        wall_ms,
        realtime_x: (spec.duration_sec as f64) / secs,
        msamples_per_sec: (total_samples as f64) / secs / 1_000_000.0,
        working_kb: (working_bytes as f64) / 1024.0,
        output_kb: (output_bytes as f64) / 1024.0,
        rss_before_mb,
        rss_after_mb,
        frames: last_frames,
        bins: last_bins,
        checksum,
    })
}

fn bench_streaming_collect(
    spec: &CaseSpec,
    sample_rate_hz: f64,
    parallel: bool,
) -> Result<BenchMetrics, StftError> {
    let total_samples = spec.duration_sec * (sample_rate_hz as usize);
    let cfg = make_config(spec, sample_rate_hz, parallel);
    let rss_before_mb = (read_current_rss_kib().unwrap_or(0) as f64) / 1024.0;
    let mut chunk_buf = vec![0.0_f32; spec.chunk_size];
    fill_synth_chunk(&mut chunk_buf, 0, sample_rate_hz);

    let warmup = run_stream_collect_pass(&cfg, total_samples, &chunk_buf)?;
    std::hint::black_box(warmup.values.first());

    let mut total_ms = 0.0_f64;
    let mut last_frames = 0_usize;
    let mut last_bins = 0_usize;
    let mut working_bytes = 0_usize;
    let mut output_bytes = 0_usize;
    let mut checksum = 0.0_f64;

    for _ in 0..spec.repeats {
        let t0 = Instant::now();
        let out = run_stream_collect_pass(&cfg, total_samples, &chunk_buf)?;
        total_ms += t0.elapsed().as_secs_f64() * 1000.0;
        last_frames = out.frame_count;
        last_bins = out.bin_count;
        working_bytes =
            out.memory_stats.working_buffer_bytes + std::mem::size_of_val(chunk_buf.as_slice());
        output_bytes = out.memory_stats.output_bytes;
        checksum = out.values.iter().step_by(997).map(|&v| f64::from(v)).sum();
    }

    let rss_after_mb = (read_current_rss_kib().unwrap_or(0) as f64) / 1024.0;
    let wall_ms = total_ms / (spec.repeats as f64);
    let secs = wall_ms / 1000.0;

    Ok(BenchMetrics {
        wall_ms,
        realtime_x: (spec.duration_sec as f64) / secs,
        msamples_per_sec: (total_samples as f64) / secs / 1_000_000.0,
        working_kb: (working_bytes as f64) / 1024.0,
        output_kb: (output_bytes as f64) / 1024.0,
        rss_before_mb,
        rss_after_mb,
        frames: last_frames,
        bins: last_bins,
        checksum,
    })
}

fn run_stream_collect_pass(
    cfg: &StftConfig,
    total_samples: usize,
    chunk_buf: &[f32],
) -> Result<ear_stft::StftOutput, StftError> {
    let mut proc = ChunkedStftProcessor::new(cfg.clone())?;
    proc.reserve_samples(total_samples);
    let mut sent = 0_usize;
    while sent < total_samples {
        let take = (total_samples - sent).min(chunk_buf.len());
        proc.push_chunk(&chunk_buf[..take])?;
        sent += take;
    }
    proc.finish()
}

fn bench_streaming_sink(
    spec: &CaseSpec,
    sample_rate_hz: f64,
    parallel: bool,
) -> Result<BenchMetrics, StftError> {
    let total_samples = spec.duration_sec * (sample_rate_hz as usize);
    let mut cfg = make_config(spec, sample_rate_hz, parallel);
    cfg.output_mode = match spec.mel_filters {
        Some(num_filters) => StftOutputMode::MelPower { num_filters },
        None => StftOutputMode::LinearPower,
    };
    let rss_before_mb = (read_current_rss_kib().unwrap_or(0) as f64) / 1024.0;
    let mut chunk_buf = vec![0.0_f32; spec.chunk_size];
    fill_synth_chunk(&mut chunk_buf, 0, sample_rate_hz);

    let (warmup_stats, _) = run_stream_sink_pass(&cfg, total_samples, &chunk_buf)?;
    std::hint::black_box(warmup_stats.frames_emitted);

    let mut total_ms = 0.0_f64;
    let mut last_frames = 0_usize;
    let mut working_bytes = 0_usize;
    let mut checksum = 0.0_f64;

    let bin_range = cfg.validate()?;
    let bins = cfg.output_bins(bin_range);

    for _ in 0..spec.repeats {
        let t0 = Instant::now();
        let (stats, acc) = run_stream_sink_pass(&cfg, total_samples, &chunk_buf)?;
        total_ms += t0.elapsed().as_secs_f64() * 1000.0;
        last_frames = stats.frames_emitted;
        working_bytes = stats.working_buffer_bytes + std::mem::size_of_val(chunk_buf.as_slice());
        checksum = acc;
    }

    let rss_after_mb = (read_current_rss_kib().unwrap_or(0) as f64) / 1024.0;
    let wall_ms = total_ms / (spec.repeats as f64);
    let secs = wall_ms / 1000.0;

    Ok(BenchMetrics {
        wall_ms,
        realtime_x: (spec.duration_sec as f64) / secs,
        msamples_per_sec: (total_samples as f64) / secs / 1_000_000.0,
        working_kb: (working_bytes as f64) / 1024.0,
        output_kb: 0.0,
        rss_before_mb,
        rss_after_mb,
        frames: last_frames,
        bins,
        checksum,
    })
}

fn run_stream_sink_pass(
    cfg: &StftConfig,
    total_samples: usize,
    chunk_buf: &[f32],
) -> Result<(ear_stft::StftMemoryStats, f64), StftError> {
    let mut proc = ChunkedStftProcessor::new(cfg.clone())?;
    let mut sent = 0_usize;
    let mut acc = 0.0_f64;
    while sent < total_samples {
        let take = (total_samples - sent).min(chunk_buf.len());
        proc.push_chunk_with_sink(&chunk_buf[..take], |_idx, row| {
            if let Some(&first) = row.first() {
                acc += f64::from(first);
            }
        })?;
        sent += take;
    }
    let stats = proc.finish_with_sink(|_idx, row| {
        if let Some(&first) = row.first() {
            acc += f64::from(first);
        }
    })?;
    Ok((stats, acc))
}

fn print_row(case_label: &str, mode: &str, m: &BenchMetrics) {
    println!(
        "{:<24} | {:<18} | {:>8.2} ms | {:>7.1}x RT | {:>7.1} MS/s | work {:>8.1} KiB | out {:>9.1} KiB | rss {:>5.1}->{:>5.1} MB | {}x{} (chk {:.1})",
        case_label,
        mode,
        m.wall_ms,
        m.realtime_x,
        m.msamples_per_sec,
        m.working_kb,
        m.output_kb,
        m.rss_before_mb,
        m.rss_after_mb,
        m.frames,
        m.bins,
        m.checksum
    );
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().collect();
    let mode = args.get(1).map(String::as_str).unwrap_or("all");
    let duration_filter = args.get(2).and_then(|s| s.parse::<usize>().ok());

    let sr = 48_000.0;
    let cases = [
        CaseSpec {
            label: "5s_w2048_h512",
            duration_sec: 5,
            window_size: 2048,
            hop_size: 512,
            chunk_size: 32_768,
            mel_filters: None,
            repeats: 5,
        },
        CaseSpec {
            label: "30s_mel40_w4096_h1024",
            duration_sec: 30,
            window_size: 4096,
            hop_size: 1024,
            chunk_size: 65_536,
            mel_filters: Some(40),
            repeats: 3,
        },
        CaseSpec {
            label: "60s_w4096_h1024",
            duration_sec: 60,
            window_size: 4096,
            hop_size: 1024,
            chunk_size: 65_536,
            mel_filters: None,
            repeats: 3,
        },
        CaseSpec {
            label: "300s_w4096_h1024",
            duration_sec: 300,
            window_size: 4096,
            hop_size: 1024,
            chunk_size: 65_536,
            mel_filters: None,
            repeats: 2,
        },
    ];

    println!("EAR-Audio-Preview Rust Whole-Buffer vs Chunked-Streaming STFT Benchmark (48kHz)");
    for spec in &cases {
        if let Some(target_sec) = duration_filter {
            if spec.duration_sec != target_sec {
                continue;
            }
        }
        if mode == "all" || mode == "whole" {
            let m = bench_whole(spec, sr)?;
            print_row(spec.label, "whole-1t", &m);
        }
        if mode == "all" || mode == "stream-1t" {
            let m = bench_streaming_collect(spec, sr, false)?;
            print_row(spec.label, "chunk-collect-1t", &m);
        }
        if mode == "all" || mode == "stream-par" {
            let m = bench_streaming_collect(spec, sr, true)?;
            print_row(spec.label, "chunk-collect-par", &m);
        }
        if mode == "all" || mode == "stream-sink" {
            let m = bench_streaming_sink(spec, sr, true)?;
            print_row(spec.label, "chunk-sink-par", &m);
        }
    }
    Ok(())
}
