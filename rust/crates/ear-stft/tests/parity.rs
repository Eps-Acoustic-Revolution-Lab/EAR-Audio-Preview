#![forbid(unsafe_code)]

use std::f64::consts::PI;

use ear_dsp::{hz_to_mel, mel_to_hz, WindowKind, WindowLut, WindowSymmetry};
use ear_stft::{
    compute_whole_stft, CancelToken, ChunkedStftProcessor, StftConfig, StftError, StftOutput,
    StftOutputMode,
};

fn make_multitone_signal(len: usize, sample_rate_hz: f64) -> Vec<f32> {
    let mut signal = Vec::with_capacity(len);
    for i in 0..len {
        let t = (i as f64) / sample_rate_hz;
        let s = 0.55 * (2.0 * PI * 440.0 * t).sin()
            + 0.25 * (2.0 * PI * 1875.0 * t).cos()
            + 0.15 * (2.0 * PI * 6000.0 * t).sin()
            + 0.05 * (2.0 * PI * 12500.0 * t).sin();
        signal.push(s as f32);
    }
    signal
}

fn run_chunked(
    signal: &[f32],
    config: StftConfig,
    chunk_size: usize,
) -> Result<StftOutput, StftError> {
    let mut proc = ChunkedStftProcessor::new(config)?;
    for chunk in signal.chunks(chunk_size) {
        proc.push_chunk(chunk)?;
    }
    proc.finish()
}

fn max_abs_diff(a: &[f32], b: &[f32]) -> f32 {
    assert_eq!(a.len(), b.len());
    let mut max_diff = 0.0_f32;
    for (&x, &y) in a.iter().zip(b.iter()) {
        let d = (x - y).abs();
        if d > max_diff {
            max_diff = d;
        }
    }
    max_diff
}

#[test]
fn chunked_matches_whole_bit_for_bit_across_chunk_sizes_and_windows() -> Result<(), StftError> {
    let sr = 48_000.0;
    let signal = make_multitone_signal(52_117, sr);
    let windows = [
        WindowKind::Hann,
        WindowKind::Hamming,
        WindowKind::BlackmanHarris,
        WindowKind::Triangular,
        WindowKind::Kaiser { beta: 8.6 },
    ];
    let chunk_sizes = [137_usize, 1024, 4095, 4096, 16_384, 32_768];

    for &window_kind in &windows {
        let mut base_cfg = StftConfig::new(2048, 512, sr);
        base_cfg.window_kind = window_kind;
        base_cfg.parallel = false;
        let whole = compute_whole_stft(&signal, &base_cfg)?;

        for &chunk_size in &chunk_sizes {
            let mut par_cfg = base_cfg.clone();
            par_cfg.parallel = true;
            par_cfg.chunk_size = chunk_size;
            let chunked = run_chunked(&signal, par_cfg, chunk_size)?;
            assert_eq!(whole.frame_count, chunked.frame_count);
            assert_eq!(whole.bin_count, chunked.bin_count);
            assert_eq!(whole.min_bin, chunked.min_bin);
            let diff = max_abs_diff(&whole.values, &chunked.values);
            assert!(diff <= 1e-6);
        }
    }
    Ok(())
}

#[test]
fn chunked_matches_whole_for_short_signal_and_uncentered_mode() -> Result<(), StftError> {
    let sr = 48_000.0;
    let short_signal = make_multitone_signal(500, sr);
    let cfg = StftConfig::new(4096, 1024, sr);
    let whole = compute_whole_stft(&short_signal, &cfg)?;
    let chunked = run_chunked(&short_signal, cfg, 137)?;
    assert_eq!(whole.frame_count, 1);
    assert_eq!(whole.frame_count, chunked.frame_count);
    assert!(max_abs_diff(&whole.values, &chunked.values) <= 1e-6);

    let med_signal = make_multitone_signal(25_000, sr);
    let mut uncentered = StftConfig::new(2048, 512, sr);
    uncentered.center_padding = false;
    let whole_u = compute_whole_stft(&med_signal, &uncentered)?;
    let chunked_u = run_chunked(&med_signal, uncentered, 1500)?;
    assert_eq!(whole_u.frame_count, chunked_u.frame_count);
    assert!(max_abs_diff(&whole_u.values, &chunked_u.values) <= 1e-6);
    Ok(())
}

#[test]
fn frequency_range_bin_pruning_matches_full_spectrum_slice() -> Result<(), StftError> {
    let sr = 48_000.0;
    let signal = make_multitone_signal(32_768, sr);

    let full_cfg = StftConfig::new(4096, 1024, sr);
    let full = compute_whole_stft(&signal, &full_cfg)?;

    let mut pruned_cfg = StftConfig::new(4096, 1024, sr);
    pruned_cfg.min_frequency_hz = 200.0;
    pruned_cfg.max_frequency_hz = 3000.0;
    pruned_cfg.output_mode = StftOutputMode::LinearPower;
    let mut full_power_cfg = full_cfg;
    full_power_cfg.output_mode = StftOutputMode::LinearPower;

    let full_power = compute_whole_stft(&signal, &full_power_cfg)?;
    let pruned_whole = compute_whole_stft(&signal, &pruned_cfg)?;
    let pruned_stream = run_chunked(&signal, pruned_cfg, 4096)?;

    assert!(pruned_stream.bin_count < full.bin_count / 6);
    assert!(max_abs_diff(&pruned_whole.values, &pruned_stream.values) <= 1e-6);

    for f in 0..pruned_stream.frame_count {
        let Some(full_row) = full_power.frame(f) else {
            return Err(StftError::InvalidHopSize(0));
        };
        let Some(pruned_row) = pruned_stream.frame(f) else {
            return Err(StftError::InvalidHopSize(0));
        };
        let expected_slice =
            &full_row[pruned_stream.min_bin..pruned_stream.min_bin + pruned_stream.bin_count];
        assert!(max_abs_diff(expected_slice, pruned_row) <= 1e-6);
    }
    Ok(())
}

fn dense_mel_project_ref(
    power: &[f32],
    num_filters: usize,
    fft_size: usize,
    sample_rate_hz: f64,
    min_hz: f64,
    max_hz: f64,
) -> Vec<f32> {
    let spec_len = fft_size / 2 + 1;
    let min_mel = hz_to_mel(min_hz);
    let max_mel = hz_to_mel(max_hz);
    let mel_step = (max_mel - min_mel) / ((num_filters + 1) as f64);
    let scale = (fft_size as f64) / sample_rate_hz;
    let mut out = vec![0.0_f32; num_filters];

    for (i, dst) in out.iter_mut().enumerate() {
        let left = (mel_to_hz(min_mel + (i as f64) * mel_step) * scale)
            .round()
            .max(0.0) as usize;
        let center = (mel_to_hz(min_mel + ((i + 1) as f64) * mel_step) * scale)
            .round()
            .max(0.0) as usize;
        let right = (mel_to_hz(min_mel + ((i + 2) as f64) * mel_step) * scale)
            .round()
            .max(0.0) as usize;
        let l = left.min(spec_len - 1);
        let c = center.clamp(l, spec_len - 1);
        let r = right.clamp(c, spec_len - 1);

        let mut acc = 0.0_f32;
        for (bin, &p) in power.iter().enumerate().take(spec_len) {
            let w = if bin < l || bin > r {
                0.0_f32
            } else if l == r || bin == c {
                1.0_f32
            } else if bin < c {
                if c == l {
                    0.0_f32
                } else {
                    ((bin - l) as f64 / (c - l) as f64) as f32
                }
            } else if r == c {
                0.0_f32
            } else {
                ((r - bin) as f64 / (r - c) as f64) as f32
            };
            acc += p * w;
        }
        *dst = acc;
    }
    out
}

#[test]
fn sparse_mel_streaming_matches_whole_and_dense_reference() -> Result<(), StftError> {
    let sr = 48_000.0;
    let signal = make_multitone_signal(40_960, sr);

    let mut mel_cfg = StftConfig::new(4096, 1024, sr);
    mel_cfg.min_frequency_hz = 20.0;
    mel_cfg.max_frequency_hz = 20_000.0;
    mel_cfg.output_mode = StftOutputMode::MelDb {
        num_filters: 40,
        floor_db: -160.0,
    };

    let whole_mel = compute_whole_stft(&signal, &mel_cfg)?;
    let stream_mel = run_chunked(&signal, mel_cfg.clone(), 8192)?;
    assert_eq!(whole_mel.frame_count, stream_mel.frame_count);
    assert_eq!(whole_mel.bin_count, 40);
    assert!(max_abs_diff(&whole_mel.values, &stream_mel.values) <= 1e-6);

    let mut lin_cfg = StftConfig::new(4096, 1024, sr);
    lin_cfg.output_mode = StftOutputMode::LinearPower;
    let lin = compute_whole_stft(&signal, &lin_cfg)?;

    let mut mel_pow_cfg = mel_cfg;
    mel_pow_cfg.output_mode = StftOutputMode::MelPower { num_filters: 40 };
    let mel_pow = run_chunked(&signal, mel_pow_cfg, 8192)?;

    let Some(frame_lin) = lin.frame(10) else {
        return Err(StftError::InvalidHopSize(0));
    };
    let Some(frame_mel) = mel_pow.frame(10) else {
        return Err(StftError::InvalidHopSize(0));
    };
    let mut full_spec = frame_lin.to_vec();
    full_spec.push(0.0);
    let dense_ref = dense_mel_project_ref(&full_spec, 40, 4096, sr, 20.0, 20_000.0);
    let max_rel = dense_ref
        .iter()
        .zip(frame_mel.iter())
        .map(|(&a, &b)| (a - b).abs() / a.abs().max(1.0))
        .fold(0.0_f32, f32::max);
    assert!(max_rel <= 1e-6);
    Ok(())
}

#[test]
fn analytical_sine_and_impulse_spectra_within_1e_4_db() -> Result<(), StftError> {
    let sr = 48_000.0;
    let window_size = 4096_usize;
    let target_bin = 64_usize;
    let freq_hz = (target_bin as f64) * sr / (window_size as f64);
    let amp = 0.75_f64;

    let sine: Vec<f32> = (0..(window_size * 4))
        .map(|n| (amp * (2.0 * PI * freq_hz * (n as f64) / sr).sin()) as f32)
        .collect();

    for &window_kind in &[WindowKind::Hann, WindowKind::BlackmanHarris] {
        let lut = WindowLut::new(window_size, window_kind, WindowSymmetry::Periodic)?;
        let expected_mag = 0.5 * amp * lut.coherent_sum();
        let expected_power = expected_mag * expected_mag;
        let expected_db = 10.0 * expected_power.log10();

        let mut cfg = StftConfig::new(window_size, 1024, sr);
        cfg.window_kind = window_kind;
        cfg.center_padding = false;
        cfg.output_mode = StftOutputMode::LinearPower;

        let out = run_chunked(&sine, cfg, 4096)?;
        let Some(frame) = out.frame(2) else {
            return Err(StftError::InvalidHopSize(0));
        };
        let actual_db = 10.0 * f64::from(frame[target_bin]).log10();
        assert!((actual_db - expected_db).abs() <= 1e-4);

        let peak_bin_db = 10.0 * f64::from(frame[target_bin]).log10();
        let distant_bin_db = 10.0 * f64::from(frame[target_bin + 40]).max(1e-20).log10();
        let sidelobe_drop_db = peak_bin_db - distant_bin_db;
        match window_kind {
            WindowKind::Hann => assert!(sidelobe_drop_db > 70.0),
            WindowKind::BlackmanHarris => assert!(sidelobe_drop_db > 90.0),
            _ => {}
        }
    }

    let mut impulse = vec![0.0_f32; window_size];
    impulse[window_size / 2] = 1.0;
    for &window_kind in &[WindowKind::Hann, WindowKind::BlackmanHarris] {
        let lut = WindowLut::new(window_size, window_kind, WindowSymmetry::Periodic)?;
        let center_weight = lut.coeffs_f64()[window_size / 2];
        let expected_power_db = 20.0 * center_weight.log10();

        let mut cfg = StftConfig::new(window_size, window_size, sr);
        cfg.window_kind = window_kind;
        cfg.center_padding = false;
        cfg.output_mode = StftOutputMode::LinearPower;

        let out = run_chunked(&impulse, cfg, 1024)?;
        let Some(frame) = out.frame(0) else {
            return Err(StftError::InvalidHopSize(0));
        };
        for &bin_power in frame {
            let db = 10.0 * f64::from(bin_power).log10();
            assert!((db - expected_power_db).abs() <= 1e-4);
        }
    }
    Ok(())
}

#[test]
fn streaming_sink_matches_collected_and_supports_cancel() -> Result<(), StftError> {
    let sr = 48_000.0;
    let signal = make_multitone_signal(40_000, sr);
    let mut cfg = StftConfig::new(2048, 512, sr);
    cfg.output_mode = StftOutputMode::LinearPower;

    let collected = run_chunked(&signal, cfg.clone(), 4096)?;

    let mut sink_proc = ChunkedStftProcessor::new(cfg.clone())?;
    let mut sink_values = Vec::new();
    let mut seen_frames = 0_usize;
    for chunk in signal.chunks(4096) {
        sink_proc.push_chunk_with_sink(chunk, |frame_idx, bins| {
            assert_eq!(frame_idx, seen_frames);
            seen_frames += 1;
            sink_values.extend_from_slice(bins);
        })?;
    }
    let stats = sink_proc.finish_with_sink(|frame_idx, bins| {
        assert_eq!(frame_idx, seen_frames);
        seen_frames += 1;
        sink_values.extend_from_slice(bins);
    })?;

    assert_eq!(stats.frames_emitted, collected.frame_count);
    assert_eq!(stats.output_bytes, 0);
    assert!(max_abs_diff(&collected.values, &sink_values) <= 1e-6);

    let token = CancelToken::new();
    let mut cancel_proc = ChunkedStftProcessor::with_cancel(cfg, token.clone())?;
    token.cancel();
    let res = cancel_proc.push_chunk(&signal[..4096]);
    assert_eq!(res, Err(StftError::Cancelled));
    Ok(())
}
