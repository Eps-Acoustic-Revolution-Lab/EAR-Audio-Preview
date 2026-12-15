use std::f64::consts::PI;
use std::fs::File;
use std::io::Read;
use std::path::Path;

use ear_codecs::{SphereStreamDecoder, SymphoniaStreamDecoder};
use ear_core::CancellationToken;
use ear_dsp::{RealFftEngine, SparseMelFilterbank, WindowKind, WindowLut, WindowSymmetry};
use ear_protocol::{BinaryPayloadBuilder, BinaryPayloadReader, BinarySlice, FrameKind};
use ear_stft::{CancelToken, ChunkedStftProcessor, StftConfig, StftOutputMode};
use rayon::prelude::*;

use crate::cache::LruTileCache;
use crate::commands::{
    CachedStftTile, EncodedResponse, EngineResponse, FileStftRequestParams, StftCacheKey,
    StftRequestParams,
};

const STREAM_CHUNK_FRAMES: usize = 32_768;
const MAX_STFT_OUTPUT_FLOATS: usize = 60_000_000;
const MAX_PREALLOC_FRAMES: usize = 32_000_000;
const STFT_FLOOR_DB: f32 = -160.0;
const ALLOWED_FFT_WINDOWS: [usize; 8] = [256, 512, 1024, 2048, 4096, 8192, 16384, 32768];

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
        compute_stft_from_file(file_path, req, &cfg, window_spec, token)?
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

    compute_stft_with_plan(
        samples,
        &engine,
        &window_coeffs,
        mel_bank.as_ref(),
        cfg.hop_size,
        min_bin,
        max_bin,
        out_bins,
        start_index,
        frame_count,
        token,
    )
}

#[allow(clippy::too_many_arguments)]
fn compute_stft_with_plan(
    samples: &[f32],
    engine: &RealFftEngine,
    window_coeffs: &[f32],
    mel_bank: Option<&SparseMelFilterbank>,
    hop_size: usize,
    min_bin: usize,
    max_bin: usize,
    out_bins: usize,
    start_index: usize,
    frame_count: usize,
    token: &CancellationToken,
) -> Result<CachedStftTile, String> {
    let window_size = window_coeffs.len();
    let mut values = vec![0.0_f32; frame_count * out_bins];
    let half_w = (window_size / 2) as isize;
    let max_power = values
        .par_chunks_exact_mut(out_bins)
        .enumerate()
        .try_fold(
            || {
                (
                    0.0_f32,
                    vec![0.0_f32; window_size],
                    engine.make_scratch(),
                    vec![0.0_f32; engine.spectrum_len()],
                )
            },
            |(acc_max, mut frame_buf, mut fft_scratch, mut full_power), (frame_idx, out_row)| {
                if token.is_cancelled() {
                    return Err("stft computation cancelled".to_string());
                }
                let center = start_index + frame_idx * hop_size;
                fill_centered_frame(samples, center as isize - half_w, &mut frame_buf);
                let frame_max = match mel_bank {
                    None => engine
                        .forward_windowed_power(
                            &frame_buf,
                            window_coeffs,
                            &mut fft_scratch,
                            min_bin,
                            max_bin,
                            out_row,
                        )
                        .map_err(|err| err.to_string())?,
                    Some(bank) => {
                        let spectrum = engine
                            .forward_windowed_spectrum(&frame_buf, window_coeffs, &mut fft_scratch)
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

struct DecodedFilePlanar {
    sample_rate: u32,
    total_samples: usize,
    channels: Vec<Vec<f32>>,
}

fn is_sphere_magic(path: &Path) -> bool {
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let mut magic = [0_u8; 8];
    file.read_exact(&mut magic).is_ok() && &magic == b"NIST_1A\n"
}

fn decode_sphere_file(
    path: &Path,
    token: &CancellationToken,
) -> Result<DecodedFilePlanar, String> {
    let file = File::open(path).map_err(|err| err.to_string())?;
    let mut decoder = SphereStreamDecoder::new(file).map_err(|err| err.to_string())?;
    let header = decoder.header().clone();
    let reserve_frames = header.sample_count.min(MAX_PREALLOC_FRAMES);
    let mut channels = vec![Vec::with_capacity(reserve_frames); header.channels];
    let mut chunk_buf: Vec<Vec<f32>> = Vec::new();
    let mut total_samples = 0_usize;
    loop {
        token.check().map_err(|err| err.to_string())?;
        let read = decoder
            .next_chunk_into(STREAM_CHUNK_FRAMES, &mut chunk_buf)
            .map_err(|err| err.to_string())?;
        if read == 0 {
            break;
        }
        for (dst, src) in channels.iter_mut().zip(chunk_buf.iter()) {
            dst.extend_from_slice(&src[..read]);
        }
        total_samples += read;
    }
    Ok(DecodedFilePlanar {
        sample_rate: header.sample_rate,
        total_samples,
        channels,
    })
}

fn decode_symphonia_file(
    path: &Path,
    token: &CancellationToken,
) -> Result<DecodedFilePlanar, String> {
    let mut decoder = SymphoniaStreamDecoder::from_path(path).map_err(|err| err.to_string())?;
    let meta = decoder.metadata().clone();
    let ch_count = usize::from(meta.channels);
    let reserve_frames = meta
        .total_frames
        .map(|f| (f as usize).min(MAX_PREALLOC_FRAMES))
        .unwrap_or(0);
    let mut channels = vec![Vec::with_capacity(reserve_frames); ch_count];
    let mut total_samples = 0_usize;
    while let Some(chunk) = decoder
        .next_chunk(STREAM_CHUNK_FRAMES)
        .map_err(|err| err.to_string())?
    {
        token.check().map_err(|err| err.to_string())?;
        if channels.is_empty() && !chunk.channels.is_empty() {
            channels = vec![Vec::new(); chunk.channels.len()];
        }
        for (dst, src) in channels.iter_mut().zip(chunk.channels.iter()) {
            dst.extend_from_slice(src);
        }
        total_samples += chunk.frames;
    }
    Ok(DecodedFilePlanar {
        sample_rate: decoder.metadata().sample_rate,
        total_samples,
        channels,
    })
}

fn decode_file_planar(
    file_path: &str,
    token: &CancellationToken,
) -> Result<DecodedFilePlanar, String> {
    if file_path.is_empty() {
        return Err("file path must not be empty".to_string());
    }
    let path = Path::new(file_path);
    let decoded = if is_sphere_magic(path) {
        decode_sphere_file(path, token)?
    } else {
        decode_symphonia_file(path, token)?
    };
    if decoded.sample_rate == 0 {
        return Err("decoded audio sample_rate must be > 0".to_string());
    }
    if decoded.channels.is_empty() {
        return Err("decoded audio contains no channels".to_string());
    }
    Ok(decoded)
}

fn snap_fft_window_samples(ideal: f64) -> usize {
    let clamped = ideal.clamp(256.0, 32_768.0);
    let mut best = ALLOWED_FFT_WINDOWS[0];
    let mut best_score = f64::INFINITY;
    for candidate in ALLOWED_FFT_WINDOWS {
        let score = ((candidate as f64) - clamped).abs();
        if score < best_score {
            best_score = score;
            best = candidate;
        }
    }
    best
}

fn infer_fft_window_samples(time_range_sec: f64, sample_rate: u32, render_width: usize) -> usize {
    let t_val = time_range_sec.max(1e-6);
    let fs = f64::from(sample_rate).max(8000.0);
    let w_val = (render_width as f64).max(512.0);
    let tau_lo = 0.009;
    let tau_hi = 0.051;
    let tau_s = 138.0;
    let tau_stat = tau_lo + (tau_hi - tau_lo) * (1.0 - (-t_val / tau_s).exp());
    let n_stationary = tau_stat * fs;
    let k_floor = 410.0_f64;
    let k_screen = k_floor.max(
        735.0
            + 1520.0 * (-t_val / 7.1).exp()
            + 785.0 * (-t_val / 98.0).exp()
            + 1.1 * t_val,
    );
    let n_canvas = (w_val * 1024.0) / (2.0 * k_screen);
    let mut n_ideal = n_stationary.min(n_canvas);
    if t_val > 275.0 {
        n_ideal = n_ideal.max(n_stationary.min((39.2 / 1000.0) * fs));
    }
    snap_fft_window_samples(n_ideal.clamp(256.0, 8192.0))
}

fn calc_default_hop_size(
    window_size: usize,
    total_samples: usize,
    sample_rate: u32,
    high_resolution: bool,
) -> usize {
    let render_width = if high_resolution { 3600.0 } else { 1800.0 };
    let column_density = 2.0;
    let n = window_size as f64;
    let min_rect_width = (2.0 * n) / 1024.0;
    let sr = f64::from(sample_rate);
    let duration = (total_samples as f64) / sr;
    let full_sample_num = duration * sr;
    let enough_hop_size =
        ((min_rect_width * full_sample_num) / (render_width * column_density)).trunc();
    let min_hop_size = n / 32.0;
    (enough_hop_size.max(min_hop_size) as usize).max(1)
}

fn resolve_file_window_size(
    req: &FileStftRequestParams,
    total_samples: usize,
    sample_rate: u32,
) -> Result<usize, String> {
    if let Some(ws) = req.window_size {
        if ws < 2 || !ws.is_multiple_of(2) || ws > 65_536 {
            return Err(format!("invalid window_size: {ws}"));
        }
        return Ok(ws);
    }
    if req.fft_window_auto {
        let render_width = if req.high_resolution_spectrogram {
            3600
        } else {
            1800
        };
        let duration = (total_samples as f64) / f64::from(sample_rate);
        return Ok(infer_fft_window_samples(
            duration,
            sample_rate,
            render_width,
        ));
    }
    let idx = if req.window_size_index <= 7 {
        req.window_size_index
    } else {
        2
    };
    Ok(1_usize << (idx + 8))
}

fn resolve_file_hop_size(
    req: &FileStftRequestParams,
    window_size: usize,
    total_samples: usize,
    sample_rate: u32,
) -> Result<usize, String> {
    if let Some(hs) = req.hop_size {
        if hs == 0 {
            return Err("hop_size must be > 0".to_string());
        }
        return Ok(hs);
    }
    Ok(calc_default_hop_size(
        window_size,
        total_samples,
        sample_rate,
        req.high_resolution_spectrogram,
    ))
}

fn validate_file_stft_bounds(req: &FileStftRequestParams) -> Result<(), String> {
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

fn compute_stft_from_file(
    file_path: &str,
    req: &StftRequestParams,
    cfg: &StftConfig,
    window_spec: StftWindowSpec,
    token: &CancellationToken,
) -> Result<CachedStftTile, String> {
    let decoded = decode_file_planar(file_path, token)?;
    let ch0 = decoded
        .channels
        .first()
        .ok_or_else(|| "decoded audio contains no channels".to_string())?;
    validate_finite_slice(ch0, "stft file pcm")?;
    let mut file_req = req.clone();
    file_req.sample_rate = decoded.sample_rate;
    let mut file_cfg = cfg.clone();
    file_cfg.sample_rate_hz = f64::from(decoded.sample_rate);
    let nyquist = file_cfg.sample_rate_hz * 0.5;
    file_cfg.max_frequency_hz = if req.max_freq_hz <= 0.0 {
        nyquist
    } else {
        req.max_freq_hz.min(nyquist)
    };
    compute_stft_from_pcm(ch0, &file_req, &file_cfg, window_spec, token)
}

pub fn handle_file_stft(
    token: &CancellationToken,
    req: &FileStftRequestParams,
) -> Result<EncodedResponse, String> {
    token.check().map_err(|err| err.to_string())?;
    validate_file_stft_bounds(req)?;
    let window_spec = parse_stft_window_spec(&req.window_type)?;
    let decoded = decode_file_planar(&req.path, token)?;
    let sample_rate = decoded.sample_rate;
    let total_samples = decoded.total_samples;
    let channel_count = decoded.channels.len();

    let window_size = resolve_file_window_size(req, total_samples, sample_rate)?;
    let hop_size = resolve_file_hop_size(req, window_size, total_samples, sample_rate)?;

    let sr_f64 = f64::from(sample_rate);
    let nyquist = sr_f64 * 0.5;
    let effective_max_freq = if req.max_freq_hz <= 0.0 {
        nyquist
    } else {
        req.max_freq_hz.min(nyquist)
    };

    let mut cfg = StftConfig::new(window_size, hop_size, sr_f64);
    cfg.window_symmetry = WindowSymmetry::Symmetric;
    cfg.min_frequency_hz = req.min_freq_hz;
    cfg.max_frequency_hz = effective_max_freq;
    let bin_range = cfg.validate().map_err(|err| err.to_string())?;
    let out_bins = cfg.output_bins(bin_range);

    let selected_indices: Vec<usize> = match req.channel {
        Some(ch) => {
            if ch >= channel_count {
                return Err(format!(
                    "requested channel {ch} out of range for {channel_count}-channel file"
                ));
            }
            vec![ch]
        }
        None => (0..channel_count).collect(),
    };

    let start_index = req
        .min_time
        .map(|t| (t * sr_f64).floor().max(0.0) as usize)
        .unwrap_or(0);
    let end_index = req
        .max_time
        .map(|t| (t * sr_f64).floor().max(0.0) as usize)
        .unwrap_or(total_samples);

    if end_index <= start_index {
        let empty_slices = vec![BinarySlice::EMPTY; selected_indices.len()];
        return Ok(EncodedResponse::ok(
            FrameKind::StftTile,
            EngineResponse::FileStftReady {
                sample_rate,
                total_samples,
                channel_count,
                window_size,
                hop_size,
                frame_count: 0,
                bin_count: out_bins,
                channels: empty_slices,
            },
            Vec::new(),
            true,
        ));
    }

    let frame_count = (end_index - start_index).div_ceil(hop_size);
    let total_floats = frame_count
        .saturating_mul(out_bins)
        .saturating_mul(selected_indices.len());
    if total_floats > MAX_STFT_OUTPUT_FLOATS {
        return Err(format!(
            "multi-channel STFT output size {total_floats} floats exceeds limit {MAX_STFT_OUTPUT_FLOATS}"
        ));
    }

    for &idx in &selected_indices {
        validate_finite_slice(&decoded.channels[idx], &format!("file channel {idx}"))?;
    }

    let engine = RealFftEngine::new(window_size).map_err(|err| err.to_string())?;
    let window_coeffs = build_stft_window_coeffs(window_size, window_spec)?;

    let tiles: Vec<CachedStftTile> = selected_indices
        .par_iter()
        .map(|&ch_idx| {
            compute_stft_with_plan(
                &decoded.channels[ch_idx],
                &engine,
                &window_coeffs,
                None,
                hop_size,
                bin_range.min_bin,
                bin_range.max_bin,
                out_bins,
                start_index,
                frame_count,
                token,
            )
        })
        .collect::<Result<Vec<_>, _>>()?;

    let mut builder =
        BinaryPayloadBuilder::with_capacity(total_floats * core::mem::size_of::<f32>());
    let mut channel_slices = Vec::with_capacity(tiles.len());
    for tile in &tiles {
        let slice = if tile.db_values.is_empty() {
            BinarySlice::EMPTY
        } else {
            builder.push_f32_slice(&tile.db_values)
        };
        channel_slices.push(slice);
    }

    Ok(EncodedResponse::ok(
        FrameKind::StftTile,
        EngineResponse::FileStftReady {
            sample_rate,
            total_samples,
            channel_count,
            window_size,
            hop_size,
            frame_count,
            bin_count: out_bins,
            channels: channel_slices,
        },
        builder.into_bytes(),
        true,
    ))
}
