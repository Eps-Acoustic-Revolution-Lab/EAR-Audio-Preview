use ear_core::CancellationToken;
use ear_dsp::{
    a_weighting_approx_db, Complex64, RealFftEngine64, RealFftScratch64, WindowLut, WindowSymmetry,
};
use ear_protocol::{BinaryPayloadBuilder, BinaryPayloadReader, FrameKind};
use rayon::prelude::*;

use crate::commands::{ComparisonJobKind, ComparisonJobRequest, EncodedResponse, EngineResponse};
use crate::stft_handler::{parse_window_kind, validate_finite_slice};

const MAX_STFT_FRAMES_PER_COLUMN: i64 = 100_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ComparisonScale {
    Linear,
    Log,
    Mel,
    Hybrid,
}

struct FrequencyPlan {
    frequencies: Vec<f64>,
    bin_indices: Vec<usize>,
    tilt_db: Vec<f64>,
    weight_db: Vec<f64>,
}

struct ComparisonContext {
    sample_rate: f64,
    origin: f64,
    duration: Option<f64>,
    window_ms: f64,
    count: usize,
    size: usize,
    window: WindowLut,
    fft: RealFftEngine64,
    plan: FrequencyPlan,
}

struct ComparisonScratch {
    fft: RealFftScratch64,
    spec_l: Vec<Complex64>,
    spec_r: Vec<Complex64>,
}

impl ComparisonScratch {
    fn new(fft: &RealFftEngine64) -> Self {
        let spec_len = fft.spectrum_len();
        Self {
            fft: fft.make_scratch(),
            spec_l: vec![Complex64::new(0.0, 0.0); spec_len],
            spec_r: vec![Complex64::new(0.0, 0.0); spec_len],
        }
    }
}

pub fn handle_comparison_job(
    token: &CancellationToken,
    req: &ComparisonJobRequest,
    binary: &[u8],
) -> Result<EncodedResponse, String> {
    token.check().map_err(|err| err.to_string())?;
    validate_comparison_request(req)?;
    let reader = BinaryPayloadReader::new(binary);
    let left = reader
        .read_f32_vec(req.left)
        .map_err(|err| err.to_string())?;
    validate_finite_slice(&left, "comparison left")?;
    let right = match req.right {
        Some(slice) => {
            let ch = reader.read_f32_vec(slice).map_err(|err| err.to_string())?;
            validate_finite_slice(&ch, "comparison right")?;
            Some(ch)
        }
        None => None,
    };

    let bins = match req.kind {
        ComparisonJobKind::Live => req.bins,
        ComparisonJobKind::Stft => req.bins.clamp(16, 512),
    };
    let ctx = build_context(req, bins)?;

    match req.kind {
        ComparisonJobKind::Live => run_live_job(&ctx, &left, right.as_deref(), req.time),
        ComparisonJobKind::Stft => run_stft_job(token, &ctx, &left, right.as_deref(), req),
    }
}

fn validate_comparison_request(req: &ComparisonJobRequest) -> Result<(), String> {
    if req.sample_rate == 0 {
        return Err("sample_rate must be > 0".to_string());
    }
    if !req.window_ms.is_finite() || req.window_ms <= 0.0 {
        return Err("window_ms must be finite and > 0".to_string());
    }
    if req.bins == 0 || req.bins > 4096 {
        return Err(format!("bins must be in 1..=4096, got {}", req.bins));
    }
    let scalars = [
        req.origin,
        req.time,
        req.min_hz,
        req.max_hz,
        req.tilt_db_per_oct,
    ];
    if !scalars.iter().all(|v| v.is_finite()) {
        return Err("comparison scalar parameters must be finite".to_string());
    }
    if let Some(d) = req.duration {
        if !d.is_finite() || d < 0.0 {
            return Err("duration must be finite and >= 0".to_string());
        }
    }
    if let Some(end) = req.end {
        if !end.is_finite() {
            return Err("end must be finite".to_string());
        }
    }
    if let Some(hop_ms) = req.hop_ms {
        if !hop_ms.is_finite() || hop_ms <= 0.0 {
            return Err("hop_ms must be finite and > 0".to_string());
        }
    }
    Ok(())
}

fn parse_scale(raw: &str) -> Result<ComparisonScale, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "linear" => Ok(ComparisonScale::Linear),
        "log" => Ok(ComparisonScale::Log),
        "mel" => Ok(ComparisonScale::Mel),
        "hybrid" => Ok(ComparisonScale::Hybrid),
        other => Err(format!("unsupported frequency_scale: {other}")),
    }
}

fn parse_a_weighting(raw: &str) -> Result<bool, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "none" => Ok(false),
        "a" => Ok(true),
        other => Err(format!("unsupported weighting: {other}")),
    }
}

fn build_context(req: &ComparisonJobRequest, bins: usize) -> Result<ComparisonContext, String> {
    let sr = f64::from(req.sample_rate);
    let count = ((req.window_ms * sr) / 1000.0).round().clamp(8.0, 65_536.0) as usize;
    let size = count.next_power_of_two();
    let window_kind = parse_window_kind(&req.window_type)?;
    let window =
        WindowLut::new(count, window_kind, WindowSymmetry::Symmetric).map_err(|e| e.to_string())?;
    let fft = RealFftEngine64::new(size).map_err(|e| e.to_string())?;
    let scale = parse_scale(&req.frequency_scale)?;
    let use_a_weight = parse_a_weighting(&req.weighting)?;
    let hybrid_ratio = req
        .hybrid_ratio
        .filter(|v| v.is_finite())
        .map_or(0.5, |v| v.clamp(0.0, 1.0));
    let low = req.min_hz.max(0.0);
    let high = req.max_hz.max(low + 1.0);
    let log_bounds = if scale == ComparisonScale::Log {
        piecewise_log_axis_boundaries(low, high)
    } else {
        Vec::new()
    };

    let spec_max = fft.spectrum_len().saturating_sub(1);
    let denom = bins.saturating_sub(1).max(1) as f64;
    let mut frequencies = Vec::with_capacity(bins);
    let mut bin_indices = Vec::with_capacity(bins);
    let mut tilt_db = Vec::with_capacity(bins);
    let mut weight_db = Vec::with_capacity(bins);

    for i in 0..bins {
        let t = (i as f64) / denom;
        let hz = comparison_frequency_at(t, low, high, scale, hybrid_ratio, &log_bounds);
        let idx = ((hz * (size as f64)) / sr)
            .round()
            .clamp(1.0, spec_max as f64) as usize;
        frequencies.push(hz);
        bin_indices.push(idx);
        tilt_db.push(req.tilt_db_per_oct * (hz.max(1.0) / 1000.0).log2());
        weight_db.push(if use_a_weight {
            a_weighting_approx_db(hz)
        } else {
            0.0
        });
    }

    Ok(ComparisonContext {
        sample_rate: sr,
        origin: req.origin,
        duration: req.duration,
        window_ms: req.window_ms,
        count,
        size,
        window,
        fft,
        plan: FrequencyPlan {
            frequencies,
            bin_indices,
            tilt_db,
            weight_db,
        },
    })
}

fn piecewise_log_axis_boundaries(min_f: f64, max_f: f64) -> Vec<f64> {
    let mut bounds = vec![min_f, max_f];
    let mut x = 100.0_f64;
    while x <= max_f + 1e-9 {
        if x > min_f + 1e-9 && x < max_f - 1e-9 {
            bounds.push(x);
        }
        x *= 2.0;
    }
    bounds.sort_by(f64::total_cmp);
    bounds.dedup_by(|a, b| (*a - *b).abs() <= 1e-12);
    bounds
}

fn comparison_frequency_at(
    fraction: f64,
    min_hz: f64,
    max_hz: f64,
    scale: ComparisonScale,
    hybrid_ratio: f64,
    log_bounds: &[f64],
) -> f64 {
    let t = fraction.clamp(0.0, 1.0);
    match scale {
        ComparisonScale::Linear => min_hz + (max_hz - min_hz) * t,
        ComparisonScale::Mel => {
            let low = (min_hz / 700.0).ln_1p();
            let high = (max_hz / 700.0).ln_1p();
            700.0 * (low + (high - low) * t).exp_m1()
        }
        ComparisonScale::Log => {
            let n = log_bounds.len();
            if n < 2 {
                return log_bounds.first().copied().unwrap_or(0.0);
            }
            let span = (n - 1) as f64;
            let pos = (t * span).clamp(0.0, span - 1e-12);
            let idx = (pos.floor() as usize).min(n - 2);
            let frac = pos - (idx as f64);
            let l0 = log_bounds[idx].max(1e-6).log10();
            let l1 = log_bounds[idx + 1].max(1e-6).log10();
            10.0_f64.powf(l0 + frac * (l1 - l0))
        }
        ComparisonScale::Hybrid => {
            let hz_lin = min_hz + (max_hz - min_hz) * t;
            let l0 = min_hz.max(1e-6).log10();
            let l1 = max_hz.max(1e-6).log10();
            let hz_log = 10.0_f64.powf(l0 + (l1 - l0) * t);
            hz_lin * (1.0 - hybrid_ratio) + hz_log * hybrid_ratio
        }
    }
}

fn run_channel_fft(
    ctx: &ComparisonContext,
    channel: &[f32],
    first: isize,
    fft_scratch: &mut RealFftScratch64,
    out_spec: &mut [Complex64],
) -> Result<(), String> {
    fft_scratch.input.fill(0.0);
    let win = ctx.window.coeffs_f64();
    let ch_len = channel.len() as isize;
    for (i, &w) in win.iter().enumerate() {
        let idx = first + (i as isize);
        if idx >= 0 && idx < ch_len {
            fft_scratch.input[i] = f64::from(channel[idx as usize]) * w;
        }
    }
    ctx.fft
        .forward_into(
            &mut fft_scratch.input,
            out_spec,
            &mut fft_scratch.forward_scratch,
        )
        .map_err(|err| err.to_string())
}

fn run_live_job(
    ctx: &ComparisonContext,
    left: &[f32],
    right: Option<&[f32]>,
    end_time: f64,
) -> Result<EncodedResponse, String> {
    let bins = ctx.plan.frequencies.len();
    let mut db = vec![f32::NAN; bins];
    let mut rho = vec![f32::NAN; bins];

    if ctx
        .duration
        .is_some_and(|d| end_time - ctx.window_ms / 2000.0 >= d)
    {
        return Ok(pack_live_response(&db, &rho, &[], &[], 0.0));
    }

    let mut scratch = ComparisonScratch::new(&ctx.fft);
    let first = ((end_time - ctx.origin) * ctx.sample_rate).round() as isize - (ctx.count as isize);
    run_channel_fft(ctx, left, first, &mut scratch.fft, &mut scratch.spec_l)?;
    if let Some(r_ch) = right {
        run_channel_fft(ctx, r_ch, first, &mut scratch.fft, &mut scratch.spec_r)?;
    } else {
        scratch.spec_r.copy_from_slice(&scratch.spec_l);
    }

    let nyquist = ctx.sample_rate * 0.5;
    let sum = ctx.window.coherent_sum().max(1e-12);
    for i in 0..bins {
        let hz = ctx.plan.frequencies[i];
        if hz > nyquist {
            db[i] = f32::NAN;
            rho[i] = f32::NAN;
            continue;
        }
        let bin = ctx.plan.bin_indices[i];
        let l = scratch.spec_l[bin];
        let r = scratch.spec_r[bin];
        let lp = l.re * l.re + l.im * l.im;
        let rp = r.re * r.re + r.im * r.im;
        let amplitude = (((lp + rp) * 0.5).sqrt() * 2.0) / sum;
        db[i] = (20.0 * amplitude.max(1e-8).log10() + ctx.plan.tilt_db[i] + ctx.plan.weight_db[i])
            as f32;
        let prod = lp * rp;
        rho[i] = if prod > 1e-20 {
            ((l.re * r.re + l.im * r.im) / prod.sqrt()).clamp(-1.0, 1.0) as f32
        } else {
            f32::NAN
        };
    }

    let broadband_rho = compute_broadband_rho(ctx, &scratch.spec_l, &scratch.spec_r);
    let points = ctx.count.min(512);
    let mut polar_l = vec![0.0_f32; points];
    let mut polar_r = vec![0.0_f32; points];
    let right_ref = right.unwrap_or(left);
    for i in 0..points {
        let idx = first + ((i * ctx.count) / points) as isize;
        if idx >= 0 {
            let u = idx as usize;
            if u < left.len() {
                polar_l[i] = left[u];
            }
            if u < right_ref.len() {
                polar_r[i] = right_ref[u];
            }
        }
    }

    Ok(pack_live_response(
        &db,
        &rho,
        &polar_l,
        &polar_r,
        broadband_rho,
    ))
}

fn compute_broadband_rho(
    ctx: &ComparisonContext,
    spec_l: &[Complex64],
    spec_r: &[Complex64],
) -> f64 {
    let max_hz = (ctx.sample_rate * 0.5).min(20_000.0);
    let mut weight_sum = 0.0_f64;
    let mut cross_sum = 0.0_f64;
    for bin in 1..spec_l.len() {
        let hz = ((bin as f64) + 0.5) * ctx.sample_rate / (ctx.size as f64);
        if hz < 10.0 || hz > max_hz {
            continue;
        }
        let l = spec_l[bin];
        let r = spec_r[bin];
        let weight = l.re.hypot(l.im) * r.re.hypot(r.im);
        if weight > 1e-12 {
            weight_sum += weight;
            cross_sum += l.re * r.re + l.im * r.im;
        }
    }
    if weight_sum > 1e-12 {
        (cross_sum / weight_sum).clamp(-1.0, 1.0)
    } else {
        0.0
    }
}

fn pack_live_response(
    db: &[f32],
    rho: &[f32],
    polar_l: &[f32],
    polar_r: &[f32],
    broadband_rho: f64,
) -> EncodedResponse {
    let mut builder = BinaryPayloadBuilder::with_capacity(
        (db.len() + rho.len() + polar_l.len() + polar_r.len()) * 4,
    );
    let db_slice = builder.push_f32_slice(db);
    let rho_slice = builder.push_f32_slice(rho);
    let polar_l_slice = builder.push_f32_slice(polar_l);
    let polar_r_slice = builder.push_f32_slice(polar_r);
    EncodedResponse::ok(
        FrameKind::ComparisonResult,
        EngineResponse::ComparisonLiveReady {
            bins: db.len(),
            polar_points: polar_l.len(),
            broadband_rho,
            db: db_slice,
            rho: rho_slice,
            polar_l: polar_l_slice,
            polar_r: polar_r_slice,
        },
        builder.into_bytes(),
        true,
    )
}

fn run_stft_job(
    token: &CancellationToken,
    ctx: &ComparisonContext,
    left: &[f32],
    right: Option<&[f32]>,
    req: &ComparisonJobRequest,
) -> Result<EncodedResponse, String> {
    let columns = req.columns.unwrap_or(600).clamp(1, 2048);
    let bins = ctx.plan.frequencies.len();
    let start = req.time;
    let end = req.end.unwrap_or(req.time);
    let hop = (req.hop_ms.unwrap_or(20.0) / 1000.0).max(0.005);

    let mut values = vec![f32::NAN; columns * bins];
    values
        .par_chunks_exact_mut(bins)
        .enumerate()
        .try_for_each_init(
            || ComparisonScratch::new(&ctx.fft),
            |scratch, (col, col_out)| {
                eval_stft_column(
                    token, ctx, left, right, start, end, columns, hop, col, scratch, col_out,
                )
            },
        )?;

    let mut builder = BinaryPayloadBuilder::with_capacity(values.len() * 4);
    let slice = builder.push_f32_slice(&values);
    Ok(EncodedResponse::ok(
        FrameKind::ComparisonResult,
        EngineResponse::ComparisonStftReady {
            columns,
            bins,
            start,
            end,
            values: slice,
        },
        builder.into_bytes(),
        true,
    ))
}

#[allow(clippy::too_many_arguments)]
fn eval_stft_column(
    token: &CancellationToken,
    ctx: &ComparisonContext,
    left: &[f32],
    right: Option<&[f32]>,
    start: f64,
    end: f64,
    columns: usize,
    hop: f64,
    col: usize,
    scratch: &mut ComparisonScratch,
    col_out: &mut [f32],
) -> Result<(), String> {
    if token.is_cancelled() {
        return Err("comparison stft cancelled".to_string());
    }
    col_out.fill(f32::NAN);
    let cols_f = columns as f64;
    let from = start + ((end - start) * (col as f64)) / cols_f;
    let to = start + ((end - start) * ((col + 1) as f64)) / cols_f;
    let first_frame = (from / hop - 1e-9).ceil() as i64;
    let last_frame = (to / hop - 1e-9).ceil() as i64;
    let frames = (last_frame - first_frame).max(1);
    if frames > MAX_STFT_FRAMES_PER_COLUMN {
        return Err(format!(
            "comparison stft frames per column {frames} exceeds limit {MAX_STFT_FRAMES_PER_COLUMN}"
        ));
    }
    for n in 0..frames {
        if (n & 63) == 0 && token.is_cancelled() {
            return Err("comparison stft cancelled".to_string());
        }
        let center = if last_frame > first_frame {
            ((first_frame + n) as f64) * hop
        } else {
            (from + to) * 0.5
        };
        let end_time = center + ctx.window_ms / 2000.0;
        eval_stft_hop(ctx, left, right, end_time, scratch, col_out)?;
    }
    Ok(())
}

fn eval_stft_hop(
    ctx: &ComparisonContext,
    left: &[f32],
    right: Option<&[f32]>,
    end_time: f64,
    scratch: &mut ComparisonScratch,
    col_out: &mut [f32],
) -> Result<(), String> {
    if ctx
        .duration
        .is_some_and(|d| end_time - ctx.window_ms / 2000.0 >= d)
    {
        return Ok(());
    }
    let first = ((end_time - ctx.origin) * ctx.sample_rate).round() as isize - (ctx.count as isize);
    run_channel_fft(ctx, left, first, &mut scratch.fft, &mut scratch.spec_l)?;
    if let Some(r_ch) = right {
        run_channel_fft(ctx, r_ch, first, &mut scratch.fft, &mut scratch.spec_r)?;
    } else {
        scratch.spec_r.copy_from_slice(&scratch.spec_l);
    }

    let nyquist = ctx.sample_rate * 0.5;
    let sum = ctx.window.coherent_sum().max(1e-12);
    for (i, slot) in col_out.iter_mut().enumerate() {
        let hz = ctx.plan.frequencies[i];
        if hz > nyquist {
            continue;
        }
        let bin = ctx.plan.bin_indices[i];
        let l = scratch.spec_l[bin];
        let r = scratch.spec_r[bin];
        let lp = l.re * l.re + l.im * l.im;
        let rp = r.re * r.re + r.im * r.im;
        let amplitude = (((lp + rp) * 0.5).sqrt() * 2.0) / sum;
        let db = (20.0 * amplitude.max(1e-8).log10() + ctx.plan.tilt_db[i] + ctx.plan.weight_db[i])
            as f32;
        if db.is_finite() {
            *slot = if slot.is_nan() { db } else { slot.max(db) };
        }
    }
    Ok(())
}
