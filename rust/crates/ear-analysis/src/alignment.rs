use std::cmp::Ordering as CmpOrdering;
use std::f64::consts::PI;

use realfft::RealFftPlanner;
use rustfft::num_complex::Complex;

use crate::error::{AnalysisError, AnalysisResult};

#[derive(Debug, Clone, PartialEq)]
pub struct AlignmentEstimate {
    pub accepted: bool,
    pub offset_samples: isize,
    pub polarity: i8,
    pub confidence: f64,
    pub reason: &'static str,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AlignmentResidual {
    pub valid: bool,
    pub gain: f64,
    pub null_depth_db: Option<f64>,
    pub rms_diff: Option<f64>,
    pub peak_diff: Option<f64>,
    pub overlap_samples: usize,
}

#[derive(Debug, Clone, Copy)]
pub struct AlignmentOptions {
    pub max_lag_seconds: f64,
}

impl Default for AlignmentOptions {
    fn default() -> Self {
        Self {
            max_lag_seconds: 2.0,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct CoarsePeak {
    lag: isize,
    value: f64,
}

#[derive(Debug, Clone, Copy)]
struct RefinedCandidate {
    lag: isize,
    score: f64,
    rho: f64,
}

pub fn estimate_alignment(
    a_channels: &[&[f32]],
    b_channels: &[&[f32]],
    sample_rate: u32,
    options: AlignmentOptions,
) -> AnalysisResult<AlignmentEstimate> {
    validate_channels_shape(a_channels, sample_rate)?;
    validate_channels_shape(b_channels, sample_rate)?;
    validate_channels_finite(a_channels)?;
    validate_channels_finite(b_channels)?;

    if !options.max_lag_seconds.is_finite()
        || options.max_lag_seconds < 0.0
        || options.max_lag_seconds > 10.0
    {
        return Err(AnalysisError::InvalidParameter {
            name: "max_lag_seconds",
        });
    }

    let rate_f = f64::from(sample_rate);
    let available = a_channels[0]
        .len()
        .min(b_channels[0].len())
        .min((rate_f * 60.0).floor() as usize);
    if (available as f64) < rate_f * 0.1 {
        return Ok(rejected("too-short", 0.0));
    }

    let Some((a, b)) = select_channel_pair(a_channels, b_channels, available) else {
        return Ok(rejected("silent-or-constant", 0.0));
    };

    let factor = (sample_rate as usize / 2000).max(1);
    let max_lag = (rate_f * options.max_lag_seconds).floor() as isize;
    let anchor_len = (sample_rate as usize / 2).min(available);
    let anchor = loudest_start(a, anchor_len, available);
    let window_len =
        available.min((rate_f * (2.0 * options.max_lag_seconds + 0.5).max(4.0)).ceil() as usize);
    let max_start = available.saturating_sub(window_len);
    let start = anchor.saturating_sub(window_len / 2).min(max_start);
    let count = window_len / factor;
    if count < 4 {
        return Ok(rejected("too-short", 0.0));
    }

    let (ca, cb) = rayon::join(
        || decimate_blackman_sinc(a, start, count, factor),
        || decimate_blackman_sinc(b, start, count, factor),
    );
    let coarse_limit = ((max_lag as f64 / factor as f64).ceil() as usize).min(count - 1);
    let peaks = coarse_gcc_phat(&ca, &cb, coarse_limit, factor)?;
    if peaks.is_empty() {
        return Ok(rejected("no-peak", 0.0));
    }

    let refine_len = 16_384_usize.min(available);
    let refine_start = loudest_start(a, refine_len, available);
    let candidates = refine_peaks(a, b, &peaks, max_lag, factor, refine_start, refine_len);
    let Some(best) = candidates.first().copied() else {
        return Ok(rejected("no-peak", 0.0));
    };

    if best.score < 0.75 {
        return Ok(rejected("low-correlation", best.score));
    }
    if let Some(second) = candidates.get(1) {
        if second.score > best.score * 0.985 {
            return Ok(rejected("ambiguous-peaks", best.score));
        }
    }

    Ok(AlignmentEstimate {
        accepted: true,
        offset_samples: best.lag,
        polarity: if best.rho < 0.0 { -1 } else { 1 },
        confidence: best.score,
        reason: "accepted",
    })
}

pub fn compare_residual(
    a_channels: &[&[f32]],
    b_channels: &[&[f32]],
    sample_rate: u32,
    offset_samples: isize,
    gain_match: bool,
) -> AnalysisResult<AlignmentResidual> {
    validate_channels_shape(a_channels, sample_rate)?;
    validate_channels_shape(b_channels, sample_rate)?;

    let a_len = a_channels[0].len() as isize;
    let b_len = b_channels[0].len() as isize;
    let first = 0_isize.max(-offset_samples) as usize;
    let end = a_len.min(b_len - offset_samples).max(0) as usize;

    validate_non_overlap_regions(a_channels, b_channels, first, end, offset_samples)?;

    if end <= first {
        validate_channels_finite(a_channels)?;
        validate_channels_finite(b_channels)?;
        return Ok(AlignmentResidual {
            valid: false,
            gain: 1.0,
            null_depth_db: None,
            rms_diff: None,
            peak_diff: None,
            overlap_samples: 0,
        });
    }

    let channels = a_channels.len().max(b_channels.len());
    let overlap = end - first;
    let b_start = (first as isize + offset_samples) as usize;
    let b_end = b_start + overlap;

    let (aa, bb, ab, unscaled_res, unscaled_peak) = if channels == 2 && overlap >= 65_536 {
        let a0 = &a_channels[0][first..end];
        let b0 = &b_channels[0][b_start..b_end];
        let a1 = &a_channels[1.min(a_channels.len() - 1)][first..end];
        let b1 = &b_channels[1.min(b_channels.len() - 1)][b_start..b_end];
        let (s0, s1) = rayon::join(
            || fused_channel_stats(a0, b0),
            || fused_channel_stats(a1, b1),
        );
        (
            s0.aa + s1.aa,
            s0.bb + s1.bb,
            s0.ab + s1.ab,
            s0.unscaled_res + s1.unscaled_res,
            s0.unscaled_peak.max(s1.unscaled_peak),
        )
    } else {
        let mut aa = 0.0_f64;
        let mut bb = 0.0_f64;
        let mut ab = 0.0_f64;
        let mut unscaled_res = 0.0_f64;
        let mut unscaled_peak = 0.0_f64;
        for ch in 0..channels {
            let a_slice = &a_channels[ch.min(a_channels.len() - 1)][first..end];
            let b_slice = &b_channels[ch.min(b_channels.len() - 1)][b_start..b_end];
            let stats = fused_channel_stats(a_slice, b_slice);
            aa += stats.aa;
            bb += stats.bb;
            ab += stats.ab;
            unscaled_res += stats.unscaled_res;
            unscaled_peak = unscaled_peak.max(stats.unscaled_peak);
        }
        (aa, bb, ab, unscaled_res, unscaled_peak)
    };

    if !aa.is_finite() || !bb.is_finite() || !ab.is_finite() || !unscaled_res.is_finite() {
        return Err(AnalysisError::NonFiniteSample);
    }

    let gain = if gain_match && bb > 0.0 { ab / bb } else { 1.0 };
    let (residual, peak_diff) = if !gain_match {
        (unscaled_res, Some(unscaled_peak))
    } else {
        let algebraic = (aa - gain * ab).max(0.0);
        if algebraic > aa * 1e-9 {
            (algebraic, None)
        } else {
            let (exact_res, exact_peak) =
                exact_gain_residual(a_channels, b_channels, first, end, b_start, gain);
            (exact_res, Some(exact_peak))
        }
    };

    let null_depth_db = if aa > 0.0 {
        if residual > 0.0 {
            Some(10.0 * (aa / residual).log10())
        } else {
            Some(f64::INFINITY)
        }
    } else {
        None
    };

    let rms_diff = Some((residual / ((overlap * channels) as f64)).sqrt());
    Ok(AlignmentResidual {
        valid: true,
        gain,
        null_depth_db,
        rms_diff,
        peak_diff,
        overlap_samples: overlap,
    })
}

#[derive(Debug, Clone, Copy)]
struct FusedStats {
    aa: f64,
    bb: f64,
    ab: f64,
    unscaled_res: f64,
    unscaled_peak: f64,
}

fn fused_channel_stats(a: &[f32], b: &[f32]) -> FusedStats {
    let mut aa = 0.0_f64;
    let mut bb = 0.0_f64;
    let mut ab = 0.0_f64;
    let mut unscaled_res = 0.0_f64;
    let mut unscaled_peak = 0.0_f64;
    for (&av, &bv) in a.iter().zip(b.iter()) {
        let x = f64::from(av);
        let y = f64::from(bv);
        let d = x - y;
        aa += x * x;
        bb += y * y;
        ab += x * y;
        unscaled_res += d * d;
        let ad = d.abs();
        if ad > unscaled_peak {
            unscaled_peak = ad;
        }
    }
    FusedStats {
        aa,
        bb,
        ab,
        unscaled_res,
        unscaled_peak,
    }
}

fn exact_gain_residual(
    a_channels: &[&[f32]],
    b_channels: &[&[f32]],
    first: usize,
    end: usize,
    b_start: usize,
    gain: f64,
) -> (f64, f64) {
    let channels = a_channels.len().max(b_channels.len());
    let overlap = end - first;
    let mut residual = 0.0_f64;
    let mut peak = 0.0_f64;
    for ch in 0..channels {
        let a = &a_channels[ch.min(a_channels.len() - 1)][first..end];
        let b = &b_channels[ch.min(b_channels.len() - 1)][b_start..b_start + overlap];
        for (&av, &bv) in a.iter().zip(b.iter()) {
            let d = f64::from(av) - gain * f64::from(bv);
            residual += d * d;
            let ad = d.abs();
            if ad > peak {
                peak = ad;
            }
        }
    }
    (residual, peak)
}

fn rejected(reason: &'static str, confidence: f64) -> AlignmentEstimate {
    AlignmentEstimate {
        accepted: false,
        offset_samples: 0,
        polarity: 1,
        confidence,
        reason,
    }
}

fn validate_channels_shape(channels: &[&[f32]], sample_rate: u32) -> AnalysisResult<()> {
    if !(8000..=192_000).contains(&sample_rate) {
        return Err(AnalysisError::InvalidSampleRate { rate: sample_rate });
    }
    if channels.is_empty() || channels.len() > 2 {
        return Err(AnalysisError::InvalidChannelCount {
            channels: channels.len(),
        });
    }
    let len = channels[0].len();
    if channels.iter().any(|c| c.len() != len) {
        return Err(AnalysisError::ChannelLengthMismatch);
    }
    Ok(())
}

fn validate_channels_finite(channels: &[&[f32]]) -> AnalysisResult<()> {
    for &ch in channels {
        if ch.iter().any(|v| !v.is_finite()) {
            return Err(AnalysisError::NonFiniteSample);
        }
    }
    Ok(())
}

fn validate_non_overlap_regions(
    a_channels: &[&[f32]],
    b_channels: &[&[f32]],
    first: usize,
    end: usize,
    offset_samples: isize,
) -> AnalysisResult<()> {
    if end <= first {
        return Ok(());
    }
    let b_start = (first as isize + offset_samples) as usize;
    let b_end = b_start + (end - first);
    for &ch in a_channels {
        if ch[..first].iter().any(|v| !v.is_finite()) || ch[end..].iter().any(|v| !v.is_finite()) {
            return Err(AnalysisError::NonFiniteSample);
        }
    }
    for &ch in b_channels {
        if ch[..b_start].iter().any(|v| !v.is_finite())
            || ch[b_end..].iter().any(|v| !v.is_finite())
        {
            return Err(AnalysisError::NonFiniteSample);
        }
    }
    Ok(())
}

fn signal_variance(x: &[f32], start: usize, end: usize, stride: usize) -> f64 {
    let mut sum = 0.0_f64;
    let mut sq = 0.0_f64;
    let mut n = 0_usize;
    let mut i = start;
    while i < end {
        let v = f64::from(x[i]);
        sum += v;
        sq += v * v;
        n += 1;
        i += stride;
    }
    if n == 0 {
        return 0.0;
    }
    let nf = n as f64;
    (sq - (sum * sum) / nf).max(0.0) / nf
}

fn select_channel_pair<'a>(
    a_channels: &'a [&'a [f32]],
    b_channels: &'a [&'a [f32]],
    available: usize,
) -> Option<(&'a [f32], &'a [f32])> {
    let count = a_channels.len().max(b_channels.len());
    let mut best_pair = (a_channels[0], b_channels[0]);
    let mut best_power = -1.0_f64;
    for ch in 0..count {
        let ac = a_channels[ch.min(a_channels.len() - 1)];
        let bc = b_channels[ch.min(b_channels.len() - 1)];
        let p = signal_variance(ac, 0, available, 32).min(signal_variance(bc, 0, available, 32));
        if p > best_power {
            best_power = p;
            best_pair = (ac, bc);
        }
    }
    if best_power >= 1e-12 {
        return Some(best_pair);
    }
    for ch in 0..count {
        let ac = a_channels[ch.min(a_channels.len() - 1)];
        let bc = b_channels[ch.min(b_channels.len() - 1)];
        let p = signal_variance(ac, 0, available, 1).min(signal_variance(bc, 0, available, 1));
        if p > best_power {
            best_power = p;
            best_pair = (ac, bc);
        }
    }
    if best_power < 1e-12 {
        None
    } else {
        Some(best_pair)
    }
}

fn loudest_start(x: &[f32], length: usize, limit: usize) -> usize {
    let end = limit.min(x.len()).saturating_sub(length);
    let step = (length / 2).max(1);
    let mut best = 0_usize;
    let mut power = -1.0_f64;
    let mut start = 0_usize;
    while start <= end {
        let e = signal_variance(x, start, start + length, 16);
        if e > power {
            power = e;
            best = start;
        }
        start += step;
    }
    if power < 1e-12 {
        let mut s = 0_usize;
        while s <= end {
            let e = signal_variance(x, s, s + length, 1);
            if e > power {
                power = e;
                best = s;
            }
            s += step;
        }
        let tail_power = signal_variance(x, end, end + length, 1);
        if tail_power > power {
            best = end;
        }
    }
    best
}

fn decimate_blackman_sinc(x: &[f32], start: usize, count: usize, factor: usize) -> Vec<f64> {
    let radius = (4 * factor) as isize;
    let taps = (2 * radius + 1) as usize;
    let mut kernel = vec![0.0_f64; taps];
    let mut total = 0.0_f64;
    let rf = radius as f64;
    let ff = factor as f64;

    for j in -radius..=radius {
        let jf = j as f64;
        let z = (jf * 0.8) / ff;
        let sinc = if z == 0.0 {
            1.0
        } else {
            (PI * z).sin() / (PI * z)
        };
        let window = 0.42 + 0.5 * (PI * jf / rf).cos() + 0.08 * (2.0 * PI * jf / rf).cos();
        let val = sinc * window;
        kernel[(j + radius) as usize] = val;
        total += val;
    }

    let inv_total = if total.abs() > 1e-12 {
        1.0 / total
    } else {
        1.0
    };
    let mut out = vec![0.0_f64; count];
    let mut mean = 0.0_f64;
    let x_len = x.len() as isize;

    for (i, slot) in out.iter_mut().enumerate() {
        let center = (start + i * factor) as isize;
        let first = (-radius).max(-center);
        let last = radius.min(x_len - center - 1);
        let mut sum = 0.0_f64;
        for j in first..=last {
            sum += f64::from(x[(center + j) as usize]) * kernel[(j + radius) as usize];
        }
        let v = sum * inv_total;
        *slot = v;
        mean += v;
    }

    mean /= count.max(1) as f64;
    for v in &mut out {
        *v -= mean;
    }
    out
}

fn coarse_gcc_phat(
    a: &[f64],
    b: &[f64],
    limit: usize,
    factor: usize,
) -> AnalysisResult<Vec<CoarsePeak>> {
    let n = (a.len() + b.len()).next_power_of_two().max(8);
    let mut planner = RealFftPlanner::<f64>::new();
    let rfft = planner.plan_fft_forward(n);
    let irfft = planner.plan_fft_inverse(n);

    let mut a_in = rfft.make_input_vec();
    let mut b_in = rfft.make_input_vec();
    a_in[..a.len()].copy_from_slice(a);
    b_in[..b.len()].copy_from_slice(b);

    let mut a_spec = rfft.make_output_vec();
    let mut b_spec = rfft.make_output_vec();
    let mut fwd_scratch = rfft.make_scratch_vec();

    rfft.process_with_scratch(&mut a_in, &mut a_spec, &mut fwd_scratch)
        .map_err(|_| AnalysisError::FftFailure)?;
    rfft.process_with_scratch(&mut b_in, &mut b_spec, &mut fwd_scratch)
        .map_err(|_| AnalysisError::FftFailure)?;

    let mut max_power = 0.0_f64;
    for (ac, bc) in a_spec.iter().zip(b_spec.iter()) {
        let p = ac.norm() * bc.norm();
        if p > max_power {
            max_power = p;
        }
    }
    let floor = (max_power * 1e-5).max(1e-20);

    let last_bin = a_spec.len() - 1;
    for (idx, (ac, bc)) in a_spec.iter_mut().zip(b_spec.iter()).enumerate() {
        let cross = ac.conj() * (*bc);
        let weight = cross.norm().max(floor).sqrt();
        let mut weighted = cross / weight;
        if idx == 0 || idx == last_bin {
            weighted = Complex::new(weighted.re, 0.0);
        }
        *ac = weighted;
    }

    let mut corr = irfft.make_output_vec();
    let mut inv_scratch = irfft.make_scratch_vec();
    irfft
        .process_with_scratch(&mut a_spec, &mut corr, &mut inv_scratch)
        .map_err(|_| AnalysisError::FftFailure)?;

    let mut peaks = Vec::new();
    let lim = limit as isize;
    for lag in -lim..=lim {
        let at = if lag < 0 {
            (n as isize + lag) as usize
        } else {
            lag as usize
        };
        let v = corr[at].abs();
        let prev = corr[(at + n - 1) % n].abs();
        let next = corr[(at + 1) % n].abs();
        if v >= prev && v >= next {
            peaks.push(CoarsePeak {
                lag: lag * (factor as isize),
                value: v,
            });
        }
    }
    peaks.sort_unstable_by(|x, y| y.value.partial_cmp(&x.value).unwrap_or(CmpOrdering::Equal));
    peaks.truncate(3);
    Ok(peaks)
}

fn refine_peaks(
    a: &[f32],
    b: &[f32],
    peaks: &[CoarsePeak],
    max_lag: isize,
    factor: usize,
    refine_start: usize,
    refine_len: usize,
) -> Vec<RefinedCandidate> {
    let radius = (factor * 2) as isize;
    let mut candidates: Vec<RefinedCandidate> = Vec::with_capacity(peaks.len());
    for peak in peaks {
        let lo = (peak.lag - radius).max(-max_lag);
        let hi = (peak.lag + radius).min(max_lag);
        let best = search_lag_window(a, b, lo, hi, refine_start, refine_len);
        let near_existing = candidates
            .iter()
            .any(|c| (c.lag - best.lag).abs() <= radius);
        if !near_existing {
            candidates.push(best);
        }
        let second_val = peaks.get(1).map_or(0.0, |p| p.value);
        if candidates.len() == 1 && best.score > 0.999 && second_val < peaks[0].value * 0.5 {
            break;
        }
    }
    candidates.sort_unstable_by(|x, y| y.score.partial_cmp(&x.score).unwrap_or(CmpOrdering::Equal));
    candidates
}

fn search_lag_window(
    a: &[f32],
    b: &[f32],
    lo: isize,
    hi: isize,
    start: usize,
    count: usize,
) -> RefinedCandidate {
    let mut best = RefinedCandidate {
        lag: 0,
        score: -1.0,
        rho: 0.0,
    };
    for lag in lo..=hi {
        let rho = pearson_correlate(a, b, lag, start, count);
        let score = rho.abs();
        if score > best.score {
            best = RefinedCandidate { lag, score, rho };
        }
    }
    best
}

fn pearson_correlate(a: &[f32], b: &[f32], lag: isize, start: usize, count: usize) -> f64 {
    let first = (start as isize).max(0).max(-lag) as usize;
    let end = (a.len() as isize)
        .min(b.len() as isize - lag)
        .min((start + count) as isize);
    if end <= first as isize {
        return 0.0;
    }
    let end_u = end as usize;
    let n = end_u - first;
    if n < 128 {
        return 0.0;
    }

    let b_first = (first as isize + lag) as usize;
    let mut sa = 0.0_f64;
    let mut sb = 0.0_f64;
    let mut aa = 0.0_f64;
    let mut bb = 0.0_f64;
    let mut ab = 0.0_f64;
    for (&av, &bv) in a[first..end_u].iter().zip(b[b_first..b_first + n].iter()) {
        let x = f64::from(av);
        let y = f64::from(bv);
        sa += x;
        sb += y;
        aa += x * x;
        bb += y * y;
        ab += x * y;
    }
    let nf = n as f64;
    let va = (aa - (sa * sa) / nf).max(0.0);
    let vb = (bb - (sb * sb) / nf).max(0.0);
    let norm = (va * vb).sqrt();
    if norm > nf * 1e-14 {
        ((ab - (sa * sb) / nf) / norm).clamp(-1.0, 1.0)
    } else {
        0.0
    }
}
