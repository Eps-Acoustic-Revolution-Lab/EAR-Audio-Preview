use std::f64::consts::PI;
use std::path::Path;

use ear_codecs::SymphoniaStreamDecoder;
use ear_core::CancellationToken;
use ear_dsp::{RealFftEngine, SparseMelFilterbank, WindowKind, WindowLut, WindowSymmetry};
use ear_protocol::{BinaryPayloadBuilder, BinaryPayloadReader, BinarySlice, FrameKind};
use ear_stft::{CancelToken, ChunkedStftProcessor, StftConfig, StftOutputMode};
use rayon::prelude::*;

use crate::cache::LruTileCache;
use crate::commands::{
    CachedStftTile, EncodedResponse, EngineResponse, StftCacheKey, StftRequestParams,
};

const STREAM_CHUNK_FRAMES: usize = 32_768;
const MAX_STFT_OUTPUT_FLOATS: usize = 60_000_000;
const STFT_FLOOR_DB: f32 = -160.0;

#[derive(Debug, Clone, Copy, PartialEq)]
enum StftWindowSpec {
    Standard(WindowKind),
    EssentiaHamming,
    BlackmanHarris62,
}

pub fn parse_window_kind(raw: &str) -> Result<WindowKind, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "hann" => Ok(WindowKind::Hann),
        "hamming" => Ok(WindowKind::Hamming),
        "blackmanharris" | "blackman-harris" | "blackmanharris62" | "blackmanharris92"
        | "blackman_harris" => Ok(WindowKind::BlackmanHarris),
        "triangular" => Ok(WindowKind::Triangular),
        other => Err(format!("unsupported window_type: {other}")),
    }
}

fn parse_stft_window_spec(raw: &str) -> Result<StftWindowSpec, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "hann" => Ok(StftWindowSpec::Standard(WindowKind::Hann)),
        "hamming" => Ok(StftWindowSpec::EssentiaHamming),
        "blackmanharris62" => Ok(StftWindowSpec::BlackmanHarris62),
        "blackmanharris" | "blackman-harris" | "blackmanharris92" | "blackman_harris" => {
            Ok(StftWindowSpec::Standard(WindowKind::BlackmanHarris))
        }
        "triangular" => Ok(StftWindowSpec::Standard(WindowKind::Triangular)),
        other => Err(format!("unsupported window_type: {other}")),
    }
}

fn build_stft_window_coeffs(size: usize, spec: StftWindowSpec) -> Result<Vec<f32>, String> {
    match spec {
        StftWindowSpec::Standard(kind) => {
            let lut = WindowLut::new(size, kind, WindowSymmetry::Symmetric)
                .map_err(|err| err.to_string())?;
            Ok(lut.coeffs().to_vec())
        }
        StftWindowSpec::EssentiaHamming => {
            let denom = size.saturating_sub(1).max(1) as f64;
            let mut coeffs = Vec::with_capacity(size);
            for i in 0..size {
                let phase = 2.0 * PI * (i as f64) / denom;
                let v = 0.53836 - 0.46164 * phase.cos();
                coeffs.push(v as f32);
            }
            Ok(coeffs)
        }
        StftWindowSpec::BlackmanHarris62 => {
            let denom = size.saturating_sub(1).max(1) as f64;
            let mut coeffs = Vec::with_capacity(size);
            for i in 0..size {
                let phase = 2.0 * PI * (i as f64) / denom;
                let v = 0.44959 - 0.49364 * phase.cos() + 0.05677 * (2.0 * phase).cos();
                coeffs.push(v as f32);
            }
            Ok(coeffs)
        }
    }
}

pub fn validate_finite_slice(samples: &[f32], label: &str) -> Result<(), String> {
    if samples.iter().all(|s| s.is_finite()) {
        Ok(())
    } else {
        Err(format!("{label} contains non-finite (NaN or Inf) samples"))
    }
}

pub fn handle_stft(
    cache: &mut LruTileCache<StftCacheKey, CachedStftTile>,
    token: &CancellationToken,
    req: &StftRequestParams,
    binary: &[u8],
) -> Result<EncodedResponse, String> {
    token.check().map_err(|err| err.to_string())?;
    validate_stft_params(req)?;
    let window_spec = parse_stft_window_spec(&req.window_type)?;
    let sr_f64 = f64::from(req.sample_rate);
    let nyquist = sr_f64 * 0.5;
    let effective_max_freq = if req.max_freq_hz <= 0.0 {
        nyquist
    } else {
        req.max_freq_hz.min(nyquist)
    };
    let cache_key = build_cache_key(req, effective_max_freq);
    if !req.cache_key.is_empty() {
        if let Some(cached) = cache.get(&cache_key) {
            return Ok(pack_stft_response(cached, true));
        }
    }

    let mut cfg = StftConfig::new(req.window_size, req.hop_size, sr_f64);
    cfg.window_kind = match window_spec {
        StftWindowSpec::Standard(kind) => kind,
        StftWindowSpec::EssentiaHamming => WindowKind::Hamming,
        StftWindowSpec::BlackmanHarris62 => WindowKind::BlackmanHarris,
    };
    cfg.window_symmetry = WindowSymmetry::Symmetric;
    cfg.min_frequency_hz = req.min_freq_hz;
    cfg.max_frequency_hz = effective_max_freq;
    if req.mel_bins > 0 {
        cfg.output_mode = StftOutputMode::MelDb {
            num_filters: req.mel_bins,
            floor_db: STFT_FLOOR_DB,
        };
    }

    let tile = if let Some(pcm_slice) = req.pcm {
        let reader = BinaryPayloadReader::new(binary);
        let samples = reader
            .read_f32_vec(pcm_slice)
            .map_err(|err| err.to_string())?;
        validate_finite_slice(&samples, "stft pcm")?;
        compute_stft_from_pcm(&samples, req, &cfg, window_spec, token)?
    } else if let Some(file_path) = req.path.as_deref() {
        compute_stft_from_file(file_path, &cfg, token)?
    } else {
        return Err("compute_stft requires either 'pcm' or 'path'".to_string());
    };

    if !req.cache_key.is_empty() {
        let weight = tile.db_values.len() * core::mem::size_of::<f32>();
        cache.insert(cache_key, tile.clone(), weight);
    }
    Ok(pack_stft_response(&tile, false))
}

fn validate_stft_params(req: &StftRequestParams) -> Result<(), String> {
    if req.sample_rate == 0 {
        return Err("sample_rate must be > 0".to_string());
    }
    if req.window_size < 2 || !req.window_size.is_multiple_of(2) || req.window_size > 65_536 {
        return Err(format!("invalid window_size: {}", req.window_size));
    }
    if req.hop_size == 0 {
        return Err("hop_size must be > 0".to_string());
    }
    if !req.min_freq_hz.is_finite() || !req.max_freq_hz.is_finite() || req.min_freq_hz < 0.0 {
        return Err("frequency bounds must be finite and non-negative".to_string());
    }
    if let Some(min_t) = req.min_time {
        if !min_t.is_finite() || min_t < 0.0 {
            return Err("min_time must be finite and >= 0".to_string());
        }
    }
    if let Some(max_t) = req.max_time {
        if !max_t.is_finite() || max_t < 0.0 {
            return Err("max_time must be finite and >= 0".to_string());
        }
    }
    Ok(())
}

fn build_cache_key(req: &StftRequestParams, effective_max_freq: f64) -> StftCacheKey {
    StftCacheKey {
        cache_key: req.cache_key.clone(),
        sample_rate: req.sample_rate,
        window_size: req.window_size,
        window_type: req.window_type.to_ascii_lowercase(),
        hop_size: req.hop_size,
        min_time_ms: req.min_time.map(|t| (t * 1000.0).round() as i64),
        max_time_ms: req.max_time.map(|t| (t * 1000.0).round() as i64),
        min_freq_millihz: (req.min_freq_hz.max(0.0) * 1000.0).round() as u64,
        max_freq_millihz: (effective_max_freq.max(0.0) * 1000.0).round() as u64,
        mel_bins: req.mel_bins,
    }
}

fn pack_stft_response(tile: &CachedStftTile, cache_hit: bool) -> EncodedResponse {
    let mut builder =
        BinaryPayloadBuilder::with_capacity(tile.db_values.len() * core::mem::size_of::<f32>());
    let db_values = if tile.db_values.is_empty() {
        BinarySlice::EMPTY
    } else {
        builder.push_f32_slice(&tile.db_values)
    };
    EncodedResponse::ok(
        FrameKind::StftTile,
        EngineResponse::StftReady {
            frame_count: tile.frame_count,
            bin_count: tile.bin_count,
            cache_hit,
            db_values,
        },
        builder.into_bytes(),
        true,
    )
}

fn compute_stft_from_pcm(
    samples: &[f32],
    req: &StftRequestParams,
    cfg: &StftConfig,
    window_spec: StftWindowSpec,
    token: &CancellationToken,
) -> Result<CachedStftTile, String> {
    let bin_range = cfg.validate().map_err(|err| err.to_string())?;
    let out_bins = cfg.output_bins(bin_range);
    let sr = f64::from(req.sample_rate);
    let start_index = req
        .min_time
        .map(|t| (t * sr).floor().max(0.0) as usize)
        .unwrap_or(0);
    let end_index = req
        .max_time
        .map(|t| (t * sr).floor().max(0.0) as usize)
        .unwrap_or(samples.len());
    if end_index <= start_index {
        return Ok(CachedStftTile {
            frame_count: 0,
            bin_count: out_bins,
            db_values: Vec::new(),
        });
    }
    let frame_count = (end_index - start_index).div_ceil(cfg.hop_size);
    let total_floats = frame_count.saturating_mul(out_bins);
    if total_floats > MAX_STFT_OUTPUT_FLOATS {
        return Err(format!(
            "STFT output size {total_floats} floats exceeds limit {MAX_STFT_OUTPUT_FLOATS}"
        ));
    }

    if matches!(window_spec, StftWindowSpec::Standard(_))
        && start_index == 0
        && end_index == samples.len()
    {
        let stft_cancel = CancelToken::new();
        let mut processor = ChunkedStftProcessor::with_cancel(cfg.clone(), stft_cancel.clone())
            .map_err(|err| err.to_string())?;
        processor.reserve_samples(samples.len());
        for chunk in samples.chunks(STREAM_CHUNK_FRAMES) {
            if token.is_cancelled() {
                stft_cancel.cancel();
            }
            processor.push_chunk(chunk).map_err(|err| err.to_string())?;
        }
        let output = processor.finish().map_err(|err| err.to_string())?;
        return Ok(CachedStftTile {
            frame_count: output.frame_count,
            bin_count: output.bin_count,
            db_values: output.values,
        });
    }

    compute_stft_with_window_coeffs(
        samples,
        cfg,
        window_spec,
        bin_range.min_bin,
        bin_range.max_bin,
        out_bins,
        start_index,
        frame_count,
        token,
    )
}

#[allow(clippy::too_many_arguments)]
fn compute_stft_with_window_coeffs(
    samples: &[f32],
    cfg: &StftConfig,
    window_spec: StftWindowSpec,
    min_bin: usize,
    max_bin: usize,
    out_bins: usize,
    start_index: usize,
    frame_count: usize,
    token: &CancellationToken,
) -> Result<CachedStftTile, String> {
    let engine = RealFftEngine::new(cfg.window_size).map_err(|err| err.to_string())?;
    let window_coeffs = build_stft_window_coeffs(cfg.window_size, window_spec)?;
    let mel_bank = match cfg.output_mode {
        StftOutputMode::MelDb { num_filters, .. } | StftOutputMode::MelPower { num_filters } => {
            Some(
                SparseMelFilterbank::new(
                    num_filters,
                    cfg.window_size,
                    cfg.sample_rate_hz,
                    cfg.min_frequency_hz,
                    cfg.max_frequency_hz,
                )
                .map_err(|err| err.to_string())?,
            )
        }
        StftOutputMode::LinearDb { .. } | StftOutputMode::LinearPower => None,
    };

    let mut values = vec![0.0_f32; frame_count * out_bins];
    let half_w = (cfg.window_size / 2) as isize;
    let max_power = values
        .par_chunks_exact_mut(out_bins)
        .enumerate()
        .try_fold(
            || {
                (
                    0.0_f32,
                    vec![0.0_f32; cfg.window_size],
                    engine.make_scratch(),
                    vec![0.0_f32; engine.spectrum_len()],
                )
            },
            |(acc_max, mut frame_buf, mut fft_scratch, mut full_power), (frame_idx, out_row)| {
                if token.is_cancelled() {
                    return Err("stft computation cancelled".to_string());
                }
                let center = start_index + frame_idx * cfg.hop_size;
                fill_centered_frame(samples, center as isize - half_w, &mut frame_buf);
                let frame_max = match mel_bank.as_ref() {
                    None => engine
                        .forward_windowed_power(
                            &frame_buf,
                            &window_coeffs,
                            &mut fft_scratch,
                            min_bin,
                            max_bin,
                            out_row,
                        )
                        .map_err(|err| err.to_string())?,
                    Some(bank) => {
                        let spectrum = engine
                            .forward_windowed_spectrum(&frame_buf, &window_coeffs, &mut fft_scratch)
                            .map_err(|err| err.to_string())?;
                        for (dst, bin) in full_power.iter_mut().zip(spectrum.iter()) {
                            *dst = bin.re * bin.re + bin.im * bin.im;
                        }
                        bank.project_into(&full_power, out_row)
                            .map_err(|err| err.to_string())?
                    }
                };
                Ok((acc_max.max(frame_max), frame_buf, fft_scratch, full_power))
            },
        )
        .map(|res| res.map(|(m, _, _, _)| m))
        .try_reduce(|| 0.0_f32, |a, b| Ok(a.max(b)))?;

    let inv_max = 1.0_f32 / max_power.max(f32::EPSILON);
    values.par_chunks_mut(16_384).for_each(|slice| {
        for v in slice.iter_mut() {
            let norm = (*v) * inv_max;
            let db = if norm > 0.0 {
                10.0_f32 * norm.log10()
            } else {
                STFT_FLOOR_DB
            };
            *v = db.max(STFT_FLOOR_DB);
        }
    });

    Ok(CachedStftTile {
        frame_count,
        bin_count: out_bins,
        db_values: values,
    })
}

fn fill_centered_frame(pcm: &[f32], start: isize, out_frame: &mut [f32]) {
    let window_size = out_frame.len();
    let pcm_len = pcm.len() as isize;
    let valid_start = (-start).clamp(0, window_size as isize) as usize;
    let valid_end = (pcm_len - start).clamp(0, window_size as isize) as usize;
    if valid_start > 0 {
        out_frame[..valid_start].fill(0.0);
    }
    if valid_end < window_size {
        out_frame[valid_end..].fill(0.0);
    }
    if valid_start < valid_end {
        let src_start = (start + valid_start as isize) as usize;
        let len = valid_end - valid_start;
        out_frame[valid_start..valid_end].copy_from_slice(&pcm[src_start..src_start + len]);
    }
}

fn compute_stft_from_file(
    file_path: &str,
    cfg: &StftConfig,
    token: &CancellationToken,
) -> Result<CachedStftTile, String> {
    let stft_cancel = CancelToken::new();
    let mut processor = ChunkedStftProcessor::with_cancel(cfg.clone(), stft_cancel.clone())
        .map_err(|err| err.to_string())?;
    let mut decoder =
        SymphoniaStreamDecoder::from_path(Path::new(file_path)).map_err(|err| err.to_string())?;
    while let Some(chunk) = decoder
        .next_chunk(STREAM_CHUNK_FRAMES)
        .map_err(|err| err.to_string())?
    {
        if token.is_cancelled() {
            stft_cancel.cancel();
        }
        if let Some(ch0) = chunk.channels.first() {
            processor.push_chunk(ch0).map_err(|err| err.to_string())?;
        }
    }
    let output = processor.finish().map_err(|err| err.to_string())?;
    Ok(CachedStftTile {
        frame_count: output.frame_count,
        bin_count: output.bin_count,
        db_values: output.values,
    })
}
