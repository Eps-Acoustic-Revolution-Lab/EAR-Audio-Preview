use std::f64::consts::TAU;
use std::io::Cursor;
use std::time::Instant;

use ear_codecs::{SphereStreamDecoder, SymphoniaStreamDecoder};
use ear_dsp::weighting::WeightingKind;
use serde::Serialize;

use crate::audio_devices::enumerate_devices;
use crate::metering::{measure_offline_stereo_loudness, MeteringEngine};
use crate::monitor_dsp::{
    builtin_harman_preset_text, db_to_linear, gain_db_to_taper, taper_to_gain_db, MonitorDsp,
    MonitorMode, PreparedEqProfile,
};
use crate::signal_source::{
    build_test_sphere_bytes, build_test_wav_bytes, create_stereo_ring, GeneratorConfig,
    GeneratorWaveform, SignalGenerator,
};

#[derive(Debug, Serialize)]
pub struct SelfTestReport {
    pub passed: bool,
    pub checks: Vec<SelfTestCheck>,
}

#[derive(Debug, Serialize)]
pub struct SelfTestCheck {
    pub name: &'static str,
    pub passed: bool,
    pub detail: String,
}

#[derive(Debug, Serialize)]
pub struct BenchBlockResult {
    pub block_frames: usize,
    pub sample_rate_hz: u32,
    pub iterations: usize,
    pub budget_us: f64,
    pub min_us: f64,
    pub mean_us: f64,
    pub p95_us: f64,
    pub p99_us: f64,
    pub max_us: f64,
    pub mean_budget_pct: f64,
    pub p99_budget_pct: f64,
}

#[derive(Debug, Serialize)]
pub struct BenchReport {
    pub scenario: &'static str,
    pub results: Vec<BenchBlockResult>,
}

pub fn run_list_devices() -> Result<(), String> {
    let inventory = enumerate_devices().map_err(|err| err.to_string())?;
    let json = serde_json::to_string_pretty(&inventory).map_err(|err| err.to_string())?;
    println!("{json}");
    Ok(())
}

pub fn run_self_test() -> Result<(), String> {
    let checks = vec![
        check_monitor_matrix(),
        check_crossover_solo_mute(),
        check_eq_hpf_lpf_and_limiter()?,
        check_signal_generator_and_ring_buffer(),
        check_metering_and_offline_loudness()?,
        check_file_decoders()?,
        check_sustained_streaming_soak()?,
    ];
    let passed = checks.iter().all(|c| c.passed);
    let report = SelfTestReport { passed, checks };
    let json = serde_json::to_string_pretty(&report).map_err(|err| err.to_string())?;
    println!("{json}");
    if passed {
        Ok(())
    } else {
        Err("one or more self-test checks failed".to_string())
    }
}

pub fn run_bench_rt() -> Result<(), String> {
    let results = vec![
        bench_block_size(128, 44_100, 3000)?,
        bench_block_size(128, 48_000, 3000)?,
        bench_block_size(256, 48_000, 3000)?,
        bench_block_size(256, 96_000, 3000)?,
        bench_block_size(512, 192_000, 2000)?,
    ];
    let report = BenchReport {
        scenario: "Isolated RT chain (pre-generated input): HPF + LPF + 5-band AutoEq PEQ + LR4 5-band crossover + Matrix + True-Peak Limiter + rtrb push",
        results,
    };
    let json = serde_json::to_string_pretty(&report).map_err(|err| err.to_string())?;
    println!("{json}");
    Ok(())
}

fn check_monitor_matrix() -> SelfTestCheck {
    let (l, r) = (0.6_f32, -0.2_f32);
    let ok = MonitorMode::Lr.apply(l, r) == (0.6, -0.2)
        && MonitorMode::Swap.apply(l, r) == (-0.2, 0.6)
        && MonitorMode::Left.apply(l, r) == (0.6, 0.6)
        && MonitorMode::Right.apply(l, r) == (-0.2, -0.2)
        && (MonitorMode::Mid.apply(l, r).0 - 0.2).abs() < 1e-6
        && (MonitorMode::Side.apply(l, r).0 - 0.4).abs() < 1e-6
        && (taper_to_gain_db(gain_db_to_taper(-12.0)) - (-12.0)).abs() < 1e-3;
    SelfTestCheck {
        name: "monitor_matrix_and_gain_taper",
        passed: ok,
        detail:
            "Verified all 6 routing modes (L/R, Swap, L, R, Mid, Side) and gain taper round-trip"
                .to_string(),
    }
}

fn check_crossover_solo_mute() -> SelfTestCheck {
    let sr = 48_000.0;
    let mut dsp = MonitorDsp::new(sr);
    dsp.set_limiter(false, 0.0);
    dsp.set_band_masks(0b00001, 0);

    let sub_energy = measure_tone_energy(&mut dsp, sr, 40.0, 4800);
    dsp.reset_states();
    let high_energy = measure_tone_energy(&mut dsp, sr, 4000.0, 4800);

    dsp.set_band_masks(0, 0b11111);
    let muted_energy = measure_tone_energy(&mut dsp, sr, 40.0, 512);

    let isolation_db = 10.0 * (sub_energy / high_energy.max(1e-18)).log10();
    let passed = isolation_db > 35.0 && muted_energy < 1e-12;
    SelfTestCheck {
        name: "five_band_crossover_solo_mute",
        passed,
        detail: format!(
            "Sub-band solo isolation vs 4 kHz = {isolation_db:.1} dB; all-mute energy = {muted_energy:.2e}"
        ),
    }
}

fn measure_tone_energy(dsp: &mut MonitorDsp, sr: f64, freq_hz: f64, frames: usize) -> f64 {
    let mut energy = 0.0_f64;
    let skip = frames / 4;
    for i in 0..frames {
        let s = (TAU * freq_hz * (i as f64) / sr).sin() as f32;
        let (ol, _) = dsp.process_frame(s, s);
        if i >= skip {
            energy += f64::from(ol) * f64::from(ol);
        }
    }
    energy / ((frames - skip).max(1) as f64)
}

fn check_eq_hpf_lpf_and_limiter() -> Result<SelfTestCheck, String> {
    let sr = 48_000.0;
    let mut dsp = MonitorDsp::new(sr);
    let profile = PreparedEqProfile::from_preset_text(
        builtin_harman_preset_text(),
        Some("Harman.txt"),
        sr,
        true,
    )
    .map_err(|err| err.to_string())?;
    dsp.apply_prepared_eq(&profile, true);
    dsp.set_hpf(true, 30.0);
    dsp.set_lpf(true, 18_000.0);
    dsp.set_master_gain_db_immediate(12.0);
    dsp.set_limiter(true, -0.3);

    let ceiling = db_to_linear(-0.3);
    let mut max_abs = 0.0_f32;
    for i in 0..2048 {
        let s = (TAU * 1000.0 * (i as f64) / sr).sin() as f32;
        let (ol, or) = dsp.process_frame(s, s);
        max_abs = max_abs.max(ol.abs()).max(or.abs());
    }
    let gr = dsp.last_gain_reduction_db();
    let passed = profile.band_count == 5 && max_abs <= ceiling + 1e-5 && gr < -1.0;
    Ok(SelfTestCheck {
        name: "eq_preset_filters_and_brickwall_limiter",
        passed,
        detail: format!(
            "Loaded {} ({} bands, listen_match={:+.2} dB), max_abs={max_abs:.5} <= ceiling={ceiling:.5}, GR={gr:+.2} dB",
            profile.name, profile.band_count, profile.listen_match_db
        ),
    })
}

fn check_signal_generator_and_ring_buffer() -> SelfTestCheck {
    let mut gen = SignalGenerator::new(
        48_000.0,
        GeneratorConfig {
            waveform: GeneratorWaveform::PhaseInverted1kHz,
            level_db: -18.0,
        },
    );
    let (mut prod, mut cons) = create_stereo_ring(1024);
    for _ in 0..512 {
        let (l, r) = gen.next_frame();
        let _ = prod.push_frame(l, r);
    }
    let mut max_sum_err = 0.0_f32;
    let mut popped = 0_usize;
    while let Some((l, r)) = cons.pop_frame() {
        max_sum_err = max_sum_err.max((l + r).abs());
        popped += 1;
    }

    let mut pink = SignalGenerator::new(
        48_000.0,
        GeneratorConfig {
            waveform: GeneratorWaveform::PinkNoise,
            level_db: -18.0,
        },
    );
    let mut pink_energy = 0.0_f64;
    for _ in 0..4096 {
        let (l, r) = pink.next_frame();
        pink_energy += 0.5 * (f64::from(l * l) + f64::from(r * r));
    }
    let pink_rms = (pink_energy / 4096.0).sqrt();
    let passed = popped == 512 && max_sum_err < 1e-6 && pink_rms > 0.01 && pink_rms < 0.5;
    SelfTestCheck {
        name: "signal_generator_and_rtrb_ring",
        passed,
        detail: format!(
            "rtrb round-trip {popped}/512 frames, phase-inv err={max_sum_err:.2e}, pink RMS={pink_rms:.4}"
        ),
    }
}

fn check_metering_and_offline_loudness() -> Result<SelfTestCheck, String> {
    let sr = 48_000_u32;
    let mut meter = MeteringEngine::new(sr).map_err(|err| err.to_string())?;
    meter.set_tilt_db_per_oct(0.0);
    meter.set_weighting(WeightingKind::Z);
    let mut gen = SignalGenerator::new(
        f64::from(sr),
        GeneratorConfig {
            waveform: GeneratorWaveform::Sine1kHz,
            level_db: -18.0,
        },
    );
    let total_frames = 48_000_usize;
    let mut left = Vec::with_capacity(total_frames);
    let mut right = Vec::with_capacity(total_frames);
    let mut interleaved = vec![0.0_f32; 4800 * 2];
    for _ in 0..10 {
        for pair in interleaved.as_chunks_mut::<2>().0 {
            let (l, r) = gen.next_frame();
            pair[0] = l;
            pair[1] = r;
            left.push(l);
            right.push(r);
        }
        meter.ingest_interleaved(&interleaved);
    }
    let snap = meter.snapshot();
    let offline = measure_offline_stereo_loudness(&left, &right, sr).map_err(|e| e.to_string())?;

    let mut peak_idx = 0_usize;
    let mut peak_db = -200.0_f32;
    for (idx, &db) in snap.spectrum_db.iter().enumerate() {
        if db > peak_db {
            peak_db = db;
            peak_idx = idx;
        }
    }
    let peak_hz = snap.spectrum_freqs_hz[peak_idx];
    let lufs_diff = (f64::from(snap.loudness.integrated_lufs) - offline.integrated_lufs).abs();
    let passed =
        snap.broadband_correlation > 0.98 && (peak_hz - 1000.0).abs() < 120.0 && lufs_diff < 0.25;
    Ok(SelfTestCheck {
        name: "metering_ebur128_fft_phase_and_offline_parity",
        passed,
        detail: format!(
            "LUFS-I={:.2} (offline={:.2}, diff={lufs_diff:.3}), TP={:.2} dBTP, peak_bin={peak_hz:.0} Hz, corr={:+.3}",
            snap.loudness.integrated_lufs,
            offline.integrated_lufs,
            snap.loudness.true_peak_max_dbtp,
            snap.broadband_correlation
        ),
    })
}

fn check_file_decoders() -> Result<SelfTestCheck, String> {
    let wav_bytes = build_test_wav_bytes(48_000, 1000.0, 4096);
    let mut wav_dec =
        SymphoniaStreamDecoder::from_bytes(wav_bytes, Some("wav")).map_err(|e| e.to_string())?;
    let wav_all = wav_dec.decode_all(1024).map_err(|e| e.to_string())?;

    let sph_bytes = build_test_sphere_bytes(48_000, 440.0, 4096);
    let mut sph_dec =
        SphereStreamDecoder::new(Cursor::new(sph_bytes)).map_err(|e| e.to_string())?;
    let sph_all = sph_dec.decode_all().map_err(|e| e.to_string())?;

    let passed = wav_all.frames == 4096
        && wav_all.channels.len() == 2
        && sph_all.frames == 4096
        && sph_all.channels.len() == 2;
    Ok(SelfTestCheck {
        name: "ear_codecs_symphonia_and_sphere_streaming",
        passed,
        detail: format!(
            "WAV decoded {} frames ({}ch), SPHERE decoded {} frames ({}ch)",
            wav_all.frames,
            wav_all.channels.len(),
            sph_all.frames,
            sph_all.channels.len()
        ),
    })
}

fn check_sustained_streaming_soak() -> Result<SelfTestCheck, String> {
    let sr = 48_000_u32;
    let mut dsp = MonitorDsp::new(f64::from(sr));
    let mut meter = MeteringEngine::new(sr).map_err(|err| err.to_string())?;
    let mut gen = SignalGenerator::new(
        f64::from(sr),
        GeneratorConfig {
            waveform: GeneratorWaveform::PinkNoise,
            level_db: -18.0,
        },
    );
    let block_frames = 1024_usize;
    let total_blocks = 300_usize;
    let mut buf = vec![0.0_f32; block_frames * 2];
    let mut snap = meter.snapshot();
    let init_hist_cap = snap.loudness_history_m.capacity();
    let init_gonio_cap = snap.goniometer_points.capacity();
    let mut all_finite = true;

    for _ in 0..total_blocks {
        for pair in buf.as_chunks_mut::<2>().0 {
            let (l, r) = gen.next_frame();
            let (ol, or) = dsp.process_frame(l, r);
            if !ol.is_finite() || !or.is_finite() {
                all_finite = false;
            }
            pair[0] = ol;
            pair[1] = or;
        }
        meter.ingest_interleaved(&buf);
        meter.snapshot_into(&mut snap);
    }

    let cap_stable = snap.loudness_history_m.capacity() == init_hist_cap
        && snap.goniometer_points.capacity() == init_gonio_cap;
    let lufs_finite = snap.loudness.integrated_lufs.is_finite();
    let passed = all_finite && cap_stable && lufs_finite;
    Ok(SelfTestCheck {
        name: "sustained_streaming_soak_memory_growth",
        passed,
        detail: format!(
            "Processed {} frames ({} blocks), finite={all_finite}, cap_stable={cap_stable}, LUFS-I={:.2}",
            total_blocks * block_frames,
            total_blocks,
            snap.loudness.integrated_lufs
        ),
    })
}

fn bench_block_size(
    block_frames: usize,
    sample_rate_hz: u32,
    iterations: usize,
) -> Result<BenchBlockResult, String> {
    let sr = f64::from(sample_rate_hz);
    let mut dsp = MonitorDsp::new(sr);
    let profile = PreparedEqProfile::from_preset_text(
        builtin_harman_preset_text(),
        Some("Harman.txt"),
        sr,
        true,
    )
    .map_err(|err| err.to_string())?;
    dsp.apply_prepared_eq(&profile, true);
    dsp.set_hpf(true, 35.0);
    dsp.set_lpf(true, 18_500.0);
    dsp.set_band_masks(0b01110, 0);
    dsp.set_mode(MonitorMode::Mid);
    dsp.set_limiter(true, -0.3);

    let mut gen = SignalGenerator::new(
        sr,
        GeneratorConfig {
            waveform: GeneratorWaveform::PinkNoise,
            level_db: -12.0,
        },
    );
    let mut input_buf = vec![0.0_f32; block_frames * 2];
    for pair in input_buf.as_chunks_mut::<2>().0 {
        let (l, r) = gen.next_frame();
        pair[0] = l;
        pair[1] = r;
    }

    let (mut prod, mut cons) = create_stereo_ring(block_frames * 8);
    let mut out_buf = vec![0.0_f32; block_frames * 2];

    for _ in 0..200 {
        for (in_p, out_p) in input_buf
            .as_chunks::<2>()
            .0
            .iter()
            .zip(out_buf.as_chunks_mut::<2>().0.iter_mut())
        {
            let (ol, or) = dsp.process_frame(in_p[0], in_p[1]);
            out_p[0] = ol;
            out_p[1] = or;
        }
    }

    let mut samples_us = Vec::with_capacity(iterations);
    for _ in 0..iterations {
        cons.clear();
        let start = Instant::now();
        for (in_p, out_p) in input_buf
            .as_chunks::<2>()
            .0
            .iter()
            .zip(out_buf.as_chunks_mut::<2>().0.iter_mut())
        {
            let (ol, or) = dsp.process_frame(in_p[0], in_p[1]);
            out_p[0] = ol;
            out_p[1] = or;
            let _ = prod.push_frame(ol, or);
        }
        let elapsed_us = start.elapsed().as_secs_f64() * 1_000_000.0;
        samples_us.push(elapsed_us);
    }

    samples_us.sort_by(f64::total_cmp);
    let sum_us: f64 = samples_us.iter().sum();
    let mean_us = sum_us / (iterations.max(1) as f64);
    let min_us = samples_us.first().copied().unwrap_or(0.0);
    let max_us = samples_us.last().copied().unwrap_or(0.0);
    let p95_idx = ((iterations as f64) * 0.95).floor() as usize;
    let p99_idx = ((iterations as f64) * 0.99).floor() as usize;
    let p95_us = samples_us
        .get(p95_idx.min(iterations.saturating_sub(1)))
        .copied()
        .unwrap_or(max_us);
    let p99_us = samples_us
        .get(p99_idx.min(iterations.saturating_sub(1)))
        .copied()
        .unwrap_or(max_us);

    let budget_us = (block_frames as f64 / sr) * 1_000_000.0;
    Ok(BenchBlockResult {
        block_frames,
        sample_rate_hz,
        iterations,
        budget_us,
        min_us,
        mean_us,
        p95_us,
        p99_us,
        max_us,
        mean_budget_pct: (mean_us / budget_us) * 100.0,
        p99_budget_pct: (p99_us / budget_us) * 100.0,
    })
}
