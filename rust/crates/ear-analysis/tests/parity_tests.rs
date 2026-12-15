use std::f32::consts::TAU;
use std::sync::atomic::{AtomicBool, Ordering};

use ear_analysis::{
    compare_residual, compute_adaptive_sequence_hop_sec, estimate_alignment,
    measure_true_peak_window, AlignmentOptions, AnalysisError, AnalysisResult, ChunkFramer,
    EqualLoudnessFilter, FramingMode, HarmonicAnalyzer, HpcpAnalyzer, HpcpConfig, LoudnessConfig,
    MelodiaConfig, PredominantPitchTracker, SequenceConfig, SequenceFeatureAnalyzer,
    StreamingLoudnessAnalyzer, HPCP_BINS,
};

fn generate_sine(sample_rate: u32, duration_sec: f32, freq_hz: f32, amp: f32) -> Vec<f32> {
    let n = (sample_rate as f32 * duration_sec).round() as usize;
    let inv_sr = 1.0_f32 / (sample_rate as f32);
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let t = (i as f32) * inv_sr;
        out.push(amp * (TAU * freq_hz * t).sin());
    }
    out
}

fn generate_harmonic_complex(
    sample_rate: u32,
    duration_sec: f32,
    f0_hz: f32,
    harmonics: usize,
) -> Vec<f32> {
    let n = (sample_rate as f32 * duration_sec).round() as usize;
    let inv_sr = 1.0_f32 / (sample_rate as f32);
    let mut out = vec![0.0_f32; n];
    for h in 1..=harmonics {
        let freq = f0_hz * (h as f32);
        if freq >= (sample_rate as f32) * 0.45 {
            break;
        }
        let weight = 0.5_f32 / (h as f32);
        for (i, slot) in out.iter_mut().enumerate() {
            let t = (i as f32) * inv_sr;
            *slot += weight * (TAU * freq * t).sin();
        }
    }
    out
}

fn generate_broadband(sample_rate: u32, duration_sec: f32, seed: u64) -> Vec<f32> {
    let n = (sample_rate as f32 * duration_sec).round() as usize;
    let mut state = seed.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let mut out = Vec::with_capacity(n);
    let inv_sr = 1.0_f32 / (sample_rate as f32);
    for i in 0..n {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1);
        let noise = (((state >> 33) as f32) / ((1_u64 << 31) as f32) - 1.0) * 0.35;
        let t = (i as f32) * inv_sr;
        let tone = 0.25 * (TAU * 217.0 * t).sin() + 0.15 * (TAU * 613.0 * t).sin();
        out.push(noise + tone);
    }
    out
}

fn shift_signal(src: &[f32], lag: isize, gain: f32) -> Vec<f32> {
    let n = src.len();
    let mut out = vec![0.0_f32; n];
    for (i, slot) in out.iter_mut().enumerate() {
        let src_idx = (i as isize) - lag;
        if src_idx >= 0 && (src_idx as usize) < n {
            *slot = src[src_idx as usize] * gain;
        }
    }
    out
}

fn median_finite(values: &[f32]) -> f32 {
    let mut finite: Vec<f32> = values.iter().copied().filter(|v| v.is_finite()).collect();
    if finite.is_empty() {
        return f32::NAN;
    }
    finite.sort_by(|a, b| a.total_cmp(b));
    finite[finite.len() / 2]
}

fn collect_framer_frames(
    signal: &[f32],
    hop: usize,
    mode: FramingMode,
    chunk_size: usize,
    cancel: &AtomicBool,
) -> AnalysisResult<Vec<(f64, Vec<f32>)>> {
    let mut framer = ChunkFramer::new(2048, hop, mode)?;
    let mut out: Vec<(f64, Vec<f32>)> = Vec::new();
    for chunk in signal.chunks(chunk_size) {
        framer.push_chunk(chunk, cancel, |_idx, center, frame| {
            out.push((center, frame.to_vec()));
            Ok(())
        })?;
    }
    framer.finish(cancel, |_idx, center, frame| {
        out.push((center, frame.to_vec()));
        Ok(())
    })?;
    Ok(out)
}

fn verify_framer_mode_hop(
    signal: &[f32],
    mode: FramingMode,
    hop: usize,
    cancel: &AtomicBool,
) -> AnalysisResult<()> {
    let ref_frames = collect_framer_frames(signal, hop, mode, signal.len(), cancel)?;
    for chunk_size in [137_usize, 1024, 8192] {
        let got = collect_framer_frames(signal, hop, mode, chunk_size, cancel)?;
        assert_eq!(got.len(), ref_frames.len());
        for (a, b) in got.iter().zip(ref_frames.iter()) {
            assert_eq!(a.0, b.0);
            assert_eq!(a.1, b.1);
        }
    }
    Ok(())
}

#[test]
fn chunk_framer_streaming_matches_monolithic_and_cancels() -> AnalysisResult<()> {
    let signal = generate_broadband(48_000, 0.5, 42);
    let cancel = AtomicBool::new(false);

    for mode in [FramingMode::ValidOnly, FramingMode::ZeroCentered] {
        for hop in [256_usize, 1024, 3000] {
            verify_framer_mode_hop(&signal, mode, hop, &cancel)?;
        }
    }

    let cancelled = AtomicBool::new(true);
    let mut framer = ChunkFramer::new(2048, 512, FramingMode::ValidOnly)?;
    let res = framer.push_chunk(&signal, &cancelled, |_, _, _| Ok(()));
    assert_eq!(res, Err(AnalysisError::Cancelled));
    Ok(())
}

#[test]
fn yin_fft_recovers_exact_f0_on_sines_and_harmonics() -> AnalysisResult<()> {
    let sr = 48_000;
    let cancel = AtomicBool::new(false);
    let config = SequenceConfig::with_hop_sec(sr, 0.02);

    for target_hz in [100.0_f32, 220.0, 440.0, 880.0, 1760.0, 3000.0] {
        let sine = generate_sine(sr, 0.4, target_hz, 0.5);
        let profile = SequenceFeatureAnalyzer::analyze_slice(&sine, config, &cancel)?;
        let med_hz = median_finite(&profile.f0_hz);
        let med_conf = median_finite(&profile.f0_confidence);
        let rel_err = (med_hz - target_hz).abs() / target_hz;
        assert!(
            rel_err <= 0.005,
            "sine {target_hz} Hz: got {med_hz} Hz (err {:.4}%)",
            rel_err * 100.0
        );
        assert!(med_conf >= 0.85, "sine {target_hz} Hz conf {med_conf}");
    }

    for target_hz in [110.0_f32, 261.6256, 440.0] {
        let complex = generate_harmonic_complex(sr, 0.4, target_hz, 6);
        let profile = SequenceFeatureAnalyzer::analyze_slice(&complex, config, &cancel)?;
        let med_hz = median_finite(&profile.f0_hz);
        let rel_err = (med_hz - target_hz).abs() / target_hz;
        assert!(
            rel_err <= 0.005,
            "harmonic {target_hz} Hz: got {med_hz} Hz (err {:.4}%)",
            rel_err * 100.0
        );
    }

    let silence = vec![0.0_f32; sr as usize / 2];
    let silent_profile = SequenceFeatureAnalyzer::analyze_slice(&silence, config, &cancel)?;
    assert!(silent_profile.f0_hz.iter().all(|v| v.is_nan()));
    assert!(silent_profile.f0_confidence.iter().all(|&v| v == 0.0));
    Ok(())
}

#[test]
fn sequence_onset_flux_recovers_impulse_timestamps_and_chunk_parity() -> AnalysisResult<()> {
    let sr = 48_000;
    let duration_sec = 2.5_f32;
    let n = (sr as f32 * duration_sec) as usize;
    let mut signal = vec![0.0_f32; n];
    let onset_times = [0.50_f32, 1.25, 2.00];
    for &t_sec in &onset_times {
        let start = (t_sec * sr as f32) as usize;
        for k in 0..2400 {
            if start + k < n {
                let env = (-(k as f32) / 600.0).exp();
                let t = (k as f32) / (sr as f32);
                signal[start + k] += env * 0.8 * (TAU * 1000.0 * t).sin();
            }
        }
    }

    let cancel = AtomicBool::new(false);
    let mut cfg_small = SequenceConfig::with_hop_sec(sr, 0.01);
    cfg_small.chunk_size = 2048;
    let mut cfg_large = cfg_small;
    cfg_large.chunk_size = 65_536;

    let p_small = SequenceFeatureAnalyzer::analyze_slice(&signal, cfg_small, &cancel)?;
    let p_large = SequenceFeatureAnalyzer::analyze_slice(&signal, cfg_large, &cancel)?;
    assert_eq!(p_small.time_sec, p_large.time_sec);
    assert_eq!(p_small.onset_flux, p_large.onset_flux);

    for &target_t in &onset_times {
        let mut best_flux = 0.0_f32;
        let mut best_t = 0.0_f32;
        for (&t, &flux) in p_large.time_sec.iter().zip(p_large.onset_flux.iter()) {
            if (t - target_t).abs() <= 0.15 && flux > best_flux {
                best_flux = flux;
                best_t = t;
            }
        }
        assert!(best_flux > 0.01, "missing onset peak at {target_t}s");
        assert!(
            (best_t - target_t).abs() <= 0.03,
            "onset at {target_t}s detected at {best_t}s"
        );
    }

    let hop_60 = compute_adaptive_sequence_hop_sec(60.0, 48_000);
    assert!((hop_60 - (60.0 / 3600.0)).abs() < 1e-9);
    let hop_300 = compute_adaptive_sequence_hop_sec(300.0, 48_000);
    assert!((hop_300 - (300.0 / 7200.0)).abs() < 1e-9);
    Ok(())
}

#[test]
fn equal_loudness_chunked_bit_exact_and_curve_shape() -> AnalysisResult<()> {
    let sr = 48_000;
    let src = generate_broadband(sr, 0.5, 7);

    let mut whole = src.clone();
    let mut f_whole = EqualLoudnessFilter::new(sr)?;
    f_whole.process_in_place(&mut whole);

    for chunk_size in [257_usize, 4096, 65_536] {
        let mut chunked = src.clone();
        let mut f_chunk = EqualLoudnessFilter::new(sr)?;
        for chunk in chunked.chunks_mut(chunk_size) {
            f_chunk.process_in_place(chunk);
        }
        assert_eq!(whole, chunked);
    }

    let filter = EqualLoudnessFilter::new(sr)?;
    assert!(filter.magnitude_db_at(1000.0).abs() < 1e-6);
    assert!(filter.magnitude_db_at(20.0) < -15.0);
    let boost_3500 = filter.magnitude_db_at(3500.0);
    assert!((4.0..=9.0).contains(&boost_3500));

    for rate in [8000_u32, 32_000, 44_100, 48_000, 96_000] {
        let mut imp = vec![0.0_f32; 4096];
        imp[0] = 1.0;
        let mut f = EqualLoudnessFilter::new(rate)?;
        f.process_in_place(&mut imp);
        assert!(imp.iter().all(|v| v.is_finite()));
        assert!(imp[4095].abs() < 1e-4);
    }
    Ok(())
}

#[test]
fn hpcp_recovers_exact_chroma_bins_and_chunk_parity() -> AnalysisResult<()> {
    let sr = 48_000;
    let cancel = AtomicBool::new(false);
    let notes: [(f32, usize); 4] = [(261.6256, 0), (329.6276, 4), (391.9954, 7), (440.0, 9)];

    for (freq, expected_bin) in notes {
        let sine = generate_sine(sr, 0.4, freq, 0.6);
        let cfg = HpcpConfig::default_for_rate(sr);
        let res = HpcpAnalyzer::analyze_slice(&sine, cfg, &cancel)?;
        let mid_frame = res.time_sec.len() / 2;
        let slice = &res.chroma[mid_frame * HPCP_BINS..(mid_frame + 1) * HPCP_BINS];
        let mut best_bin = 0_usize;
        let mut best_val = -1.0_f32;
        for (bin, &v) in slice.iter().enumerate() {
            if v > best_val {
                best_val = v;
                best_bin = bin;
            }
        }
        assert_eq!(best_bin, expected_bin);
        assert!((best_val - 1.0).abs() < 1e-5);
    }

    let c4 = generate_sine(sr, 0.4, 261.6256, 0.3);
    let e4 = generate_sine(sr, 0.4, 329.6276, 0.3);
    let g4 = generate_sine(sr, 0.4, 391.9954, 0.3);
    let chord: Vec<f32> = c4
        .iter()
        .zip(e4.iter())
        .zip(g4.iter())
        .map(|((&a, &b), &c)| a + b + c)
        .collect();
    let mut cfg_a = HpcpConfig::default_for_rate(sr);
    cfg_a.chunk_size = 1024;
    let mut cfg_b = HpcpConfig::default_for_rate(sr);
    cfg_b.chunk_size = 65_536;
    let ra = HpcpAnalyzer::analyze_slice(&chord, cfg_a, &cancel)?;
    let rb = HpcpAnalyzer::analyze_slice(&chord, cfg_b, &cancel)?;
    assert_eq!(ra.chroma, rb.chroma);

    let mid = rb.time_sec.len() / 2;
    let slice = &rb.chroma[mid * HPCP_BINS..(mid + 1) * HPCP_BINS];
    assert!(slice[0] > 0.7 && slice[4] > 0.7 && slice[7] > 0.7);
    assert!(slice[1] < 0.1 && slice[6] < 0.1);
    Ok(())
}

#[test]
fn melodia_tracks_predominant_pitch_and_harmonic_analyzer_matches() -> AnalysisResult<()> {
    let sr = 48_000;
    let cancel = AtomicBool::new(false);

    let part1 = generate_harmonic_complex(sr, 0.8, 220.0, 5);
    let part2 = generate_harmonic_complex(sr, 0.8, 440.0, 5);
    let mut melody_sig = Vec::with_capacity(part1.len() + part2.len());
    melody_sig.extend_from_slice(&part1);
    melody_sig.extend_from_slice(&part2);

    let mut cfg_small = MelodiaConfig::default_for_rate(sr);
    cfg_small.chunk_size = 2048;
    let mut cfg_large = MelodiaConfig::default_for_rate(sr);
    cfg_large.chunk_size = 65_536;

    let r_small = PredominantPitchTracker::analyze_slice(&melody_sig, cfg_small, &cancel)?;
    let r_large = PredominantPitchTracker::analyze_slice(&melody_sig, cfg_large, &cancel)?;
    assert_eq!(r_small.melody_hz.len(), r_large.melody_hz.len());
    for (&a, &b) in r_small.melody_hz.iter().zip(r_large.melody_hz.iter()) {
        assert!((a.is_nan() && b.is_nan()) || (a - b).abs() < 1e-6);
    }

    let hop_frames_per_sec = (sr as f32) / 128.0;
    let seg1_start = (0.2 * hop_frames_per_sec) as usize;
    let seg1_end = (0.6 * hop_frames_per_sec) as usize;
    let seg2_start = (1.0 * hop_frames_per_sec) as usize;
    let seg2_end = (1.4 * hop_frames_per_sec) as usize;

    let med1 = median_finite(&r_large.melody_hz[seg1_start..seg1_end]);
    let med2 = median_finite(&r_large.melody_hz[seg2_start..seg2_end]);
    assert!(
        (med1 - 220.0).abs() / 220.0 <= 0.005,
        "segment 1 expected 220 Hz, got {med1}"
    );
    assert!(
        (med2 - 440.0).abs() / 440.0 <= 0.005,
        "segment 2 expected 440 Hz, got {med2}"
    );

    let profile = HarmonicAnalyzer::analyze_slice(&melody_sig, sr, &cancel)?;
    assert!(!profile.chroma.is_empty());
    assert_eq!(profile.melody_hz.len(), r_large.melody_hz.len());

    let silence = vec![0.0_f32; sr as usize / 2];
    let silent_profile = HarmonicAnalyzer::analyze_slice(&silence, sr, &cancel)?;
    assert!(silent_profile.melody_hz.iter().all(|v| v.is_nan()));
    assert!(silent_profile.melody_confidence.iter().all(|&v| v == 0.0));
    Ok(())
}

#[test]
fn loudness_r128_matches_itu_bs1770_and_o1_hover_cache() -> AnalysisResult<()> {
    let sr = 48_000;
    let cancel = AtomicBool::new(false);
    let amp_minus_23 = 10.0_f32.powf(-23.0 / 20.0);
    let sine_l = generate_sine(sr, 4.0, 997.0, amp_minus_23);
    let sine_r = sine_l.clone();

    let cfg = LoudnessConfig::default_for(sr, 2);
    let profile = StreamingLoudnessAnalyzer::analyze_planar(&[&sine_l, &sine_r], cfg, &cancel)?;
    assert!(
        (profile.integrated_lufs - (-23.0)).abs() <= 0.05,
        "expected -23.0 LUFS, got {}",
        profile.integrated_lufs
    );
    assert!(
        (profile.max_true_peak_db_tp - (-23.0)).abs() <= 0.05,
        "expected -23.0 dBTP, got {}",
        profile.max_true_peak_db_tp
    );

    let mut cfg_small = cfg;
    cfg_small.chunk_size = 512;
    let p_small =
        StreamingLoudnessAnalyzer::analyze_planar(&[&sine_l, &sine_r], cfg_small, &cancel)?;
    assert!((p_small.integrated_lufs - profile.integrated_lufs).abs() < 1e-9);
    assert!((p_small.max_true_peak_db_tp - profile.max_true_peak_db_tp).abs() < 1e-9);

    let amp_l = 10.0_f32.powf(-6.0 / 20.0);
    let amp_r = 10.0_f32.powf(-12.0 / 20.0);
    let asym_l = generate_sine(sr, 2.0, 997.0, amp_l);
    let asym_r = generate_sine(sr, 2.0, 997.0, amp_r);
    let asym_prof = StreamingLoudnessAnalyzer::analyze_planar(&[&asym_l, &asym_r], cfg, &cancel)?;
    assert!((asym_prof.channel_true_peak_db_tp[0] - (-6.0)).abs() <= 0.05);
    assert!((asym_prof.channel_true_peak_db_tp[1] - (-12.0)).abs() <= 0.05);
    assert!((asym_prof.max_true_peak_db_tp - (-6.0)).abs() <= 0.05);

    let hover = asym_prof.true_peak_cache.query_window_sec(0.5, 1.5);
    assert!((hover.left_db_tp - (-6.0)).abs() <= 0.1);
    assert!((hover.right_db_tp - (-12.0)).abs() <= 0.1);
    assert!((hover.max_db_tp - (-6.0)).abs() <= 0.1);

    let direct = measure_true_peak_window(&[&asym_l[24_000..72_000], &asym_r[24_000..72_000]], sr)?;
    assert!((direct.left_db_tp - hover.left_db_tp).abs() <= 0.1);
    assert!((direct.right_db_tp - hover.right_db_tp).abs() <= 0.1);

    let cancelled = AtomicBool::new(true);
    let err = StreamingLoudnessAnalyzer::analyze_planar(&[&sine_l, &sine_r], cfg, &cancelled);
    assert!(matches!(err, Err(AnalysisError::Cancelled)));
    Ok(())
}

#[test]
fn alignment_recovers_exact_lag_polarity_and_fused_residual() -> AnalysisResult<()> {
    let sr = 48_000;
    let a0 = generate_broadband(sr, 5.0, 101);
    let a1 = generate_broadband(sr, 5.0, 202);

    for (lag, polarity, gain) in [
        (1373_isize, 1_i8, 1.0_f32),
        (-2417, 1, 0.75),
        (777, -1, 0.5),
    ] {
        let signed_gain = gain * (polarity as f32);
        let b0 = shift_signal(&a0, lag, signed_gain);
        let b1 = shift_signal(&a1, lag, signed_gain);
        let est = estimate_alignment(&[&a0, &a1], &[&b0, &b1], sr, AlignmentOptions::default())?;
        assert!(est.accepted, "lag {lag} rejected: {}", est.reason);
        assert_eq!(est.offset_samples, lag);
        assert_eq!(est.polarity, polarity);
        assert!(est.confidence > 0.99);

        let res = compare_residual(&[&a0, &a1], &[&b0, &b1], sr, est.offset_samples, true)?;
        assert!(res.valid);
        let expected_gain = 1.0 / f64::from(signed_gain);
        assert!((res.gain - expected_gain).abs() < 1e-5);
        assert!(res.null_depth_db.is_some_and(|db| db > 100.0));
        assert!(res.rms_diff.is_some_and(|rms| rms < 1e-6));
    }

    let noise = generate_broadband(sr, 5.0, 999);
    let b_noisy: Vec<f32> = a0
        .iter()
        .zip(noise.iter())
        .map(|(&s, &n)| 0.8 * s + 0.01 * n)
        .collect();
    let res_noisy = compare_residual(&[&a0], &[&b_noisy], sr, 0, true)?;
    assert!(res_noisy.valid);
    let g = res_noisy.gain;
    let mut ref_res = 0.0_f64;
    let mut ref_aa = 0.0_f64;
    for (&x, &y) in a0.iter().zip(b_noisy.iter()) {
        let d = f64::from(x) - g * f64::from(y);
        ref_res += d * d;
        ref_aa += f64::from(x) * f64::from(x);
    }
    let ref_null_db = 10.0 * (ref_aa / ref_res).log10();
    let got_null_db = res_noisy.null_depth_db.unwrap_or(0.0);
    assert!((got_null_db - ref_null_db).abs() < 1e-6);

    let mut bad = a0.clone();
    bad[100] = f32::NAN;
    let bad_err = compare_residual(&[&bad], &[&a0], sr, 0, true);
    assert_eq!(bad_err, Err(AnalysisError::NonFiniteSample));

    let cancel_check = AtomicBool::new(false);
    cancel_check.store(false, Ordering::Relaxed);
    Ok(())
}
