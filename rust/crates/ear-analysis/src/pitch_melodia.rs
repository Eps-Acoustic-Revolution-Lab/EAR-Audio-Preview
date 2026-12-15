use std::collections::VecDeque;
use std::f32::consts::PI;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use realfft::{RealFftPlanner, RealToComplex};
use rustfft::num_complex::Complex;

use crate::chunk_framer::{process_slice_in_chunks, ChunkFramer, FramingMode, DEFAULT_CHUNK_SIZE};
use crate::equal_loudness::EqualLoudnessFilter;
use crate::error::{AnalysisError, AnalysisResult};
use crate::harmonic_hpcp::{
    extract_spectral_peaks, HpcpAnalyzer, HpcpConfig, SpectralPeak, SpectralPeakConfig,
};
use crate::yin_fft::build_hann_window;

pub const MELODIA_FRAME_SIZE: usize = 2048;
pub const MELODIA_HOP_SIZE: usize = 128;
pub const SALIENCE_BINS: usize = 600;
const BINS_PER_OCTAVE: f32 = 120.0;
const SALIENCE_MIN_HZ: f32 = 55.0;
const SALIENCE_HALF_WIDTH: usize = 5;
const NUM_HARMONICS: usize = 8;
const MAX_FRAME_PEAKS: usize = 4;
const MAX_ACTIVE_CONTOURS: usize = 16;
const CONTOUR_LOOKAHEAD: usize = 64;
const CONTOUR_MAX_BIN_JUMP: f32 = 8.0;
const CONTOUR_MAX_GAP_FRAMES: u32 = 3;

const HARMONIC_WEIGHTS: [f32; NUM_HARMONICS] =
    [1.0, 0.8, 0.64, 0.512, 0.4096, 0.32768, 0.262144, 0.2097152];

const HARMONIC_BIN_OFFSETS: [f32; NUM_HARMONICS] = [
    0.0, 120.0, 190.195_5, 240.0, 278.631_38, 310.195_5, 336.882_6, 360.0,
];

const COS_SQ_LUT_LEN: usize = 129;

#[derive(Debug, Clone, Copy)]
pub struct MelodiaConfig {
    pub sample_rate: u32,
    pub frame_size: usize,
    pub hop_size: usize,
    pub min_hz: f32,
    pub max_hz: f32,
    pub chunk_size: usize,
}

impl MelodiaConfig {
    pub fn default_for_rate(sample_rate: u32) -> Self {
        let max_nyq = (sample_rate as f32 * 0.48).min(1760.0);
        Self {
            sample_rate,
            frame_size: MELODIA_FRAME_SIZE,
            hop_size: MELODIA_HOP_SIZE,
            min_hz: SALIENCE_MIN_HZ,
            max_hz: max_nyq.max(SALIENCE_MIN_HZ + 10.0),
            chunk_size: DEFAULT_CHUNK_SIZE,
        }
    }
}

#[derive(Debug, Clone)]
pub struct MelodyResult {
    pub melody_hz: Vec<f32>,
    pub melody_confidence: Vec<f32>,
    pub melody_hop_sec: f32,
}

#[derive(Debug, Clone)]
pub struct HarmonicProfile {
    pub chroma: Vec<f32>,
    pub chroma_time_sec: Vec<f32>,
    pub melody_hz: Vec<f32>,
    pub melody_confidence: Vec<f32>,
    pub melody_hop_sec: f32,
}

#[derive(Debug, Clone, Copy, Default)]
struct SaliencePeak {
    bin_pos: f32,
    salience: f32,
    contour_id: u64,
}

#[derive(Debug, Clone, Copy)]
struct ActiveContour {
    id: u64,
    last_bin: f32,
    total_salience: f32,
    frame_count: u32,
    gap_frames: u32,
    matched_this_frame: bool,
}

#[derive(Debug, Clone, Copy)]
struct ContourScore {
    id: u64,
    score: f32,
    frame_count: u32,
}

#[derive(Debug, Clone, Copy)]
struct PendingFrame {
    peaks: [SaliencePeak; MAX_FRAME_PEAKS],
    peak_count: usize,
}

struct ContourTracker {
    next_id: u64,
    active: Vec<ActiveContour>,
    finalized: VecDeque<ContourScore>,
    pending: VecDeque<PendingFrame>,
    melody_hz: Vec<f32>,
    melody_confidence: Vec<f32>,
}

impl ContourTracker {
    fn new() -> Self {
        Self {
            next_id: 1,
            active: Vec::with_capacity(MAX_ACTIVE_CONTOURS),
            finalized: VecDeque::with_capacity(128),
            pending: VecDeque::with_capacity(CONTOUR_LOOKAHEAD + 2),
            melody_hz: Vec::new(),
            melody_confidence: Vec::new(),
        }
    }

    fn reserve(&mut self, frames: usize) {
        self.melody_hz.reserve(frames);
        self.melody_confidence.reserve(frames);
    }

    fn push_salience(&mut self, salience: &[f32; SALIENCE_BINS]) {
        let mut peaks = [SaliencePeak::default(); MAX_FRAME_PEAKS];
        let peak_count = extract_salience_peaks(salience, &mut peaks);

        for contour in &mut self.active {
            contour.matched_this_frame = false;
        }

        for peak in peaks.iter_mut().take(peak_count) {
            let assigned = self.assign_peak_to_contour(*peak);
            peak.contour_id = assigned;
        }

        self.age_unmatched_contours();
        self.pending.push_back(PendingFrame { peaks, peak_count });

        if self.pending.len() > CONTOUR_LOOKAHEAD {
            self.emit_oldest_frame(3);
        }
    }

    fn flush(&mut self) {
        let min_len = if self.melody_hz.len() + self.pending.len() < 8 {
            1
        } else {
            3
        };
        while !self.pending.is_empty() {
            self.emit_oldest_frame(min_len);
        }
    }

    fn assign_peak_to_contour(&mut self, peak: SaliencePeak) -> u64 {
        let mut best_idx: Option<usize> = None;
        let mut best_dist = CONTOUR_MAX_BIN_JUMP;
        for (idx, contour) in self.active.iter().enumerate() {
            if contour.matched_this_frame {
                continue;
            }
            let dist = (contour.last_bin - peak.bin_pos).abs();
            if dist <= best_dist {
                best_dist = dist;
                best_idx = Some(idx);
            }
        }
        if let Some(idx) = best_idx {
            let c = &mut self.active[idx];
            c.last_bin = peak.bin_pos;
            c.total_salience += peak.salience;
            c.frame_count += 1;
            c.gap_frames = 0;
            c.matched_this_frame = true;
            return c.id;
        }
        let id = self.next_id;
        self.next_id += 1;
        if self.active.len() >= MAX_ACTIVE_CONTOURS {
            self.evict_weakest_active();
        }
        self.active.push(ActiveContour {
            id,
            last_bin: peak.bin_pos,
            total_salience: peak.salience,
            frame_count: 1,
            gap_frames: 0,
            matched_this_frame: true,
        });
        id
    }

    fn evict_weakest_active(&mut self) {
        let mut worst_idx = 0_usize;
        let mut worst_score = f32::INFINITY;
        for (idx, c) in self.active.iter().enumerate() {
            let s = contour_metric(c.total_salience, c.frame_count);
            if s < worst_score {
                worst_score = s;
                worst_idx = idx;
            }
        }
        if worst_idx < self.active.len() {
            let removed = self.active.swap_remove(worst_idx);
            self.record_finalized(removed);
        }
    }

    fn age_unmatched_contours(&mut self) {
        let mut idx = 0_usize;
        while idx < self.active.len() {
            if self.active[idx].matched_this_frame {
                idx += 1;
                continue;
            }
            self.active[idx].gap_frames += 1;
            if self.active[idx].gap_frames > CONTOUR_MAX_GAP_FRAMES {
                let finished = self.active.swap_remove(idx);
                self.record_finalized(finished);
            } else {
                idx += 1;
            }
        }
    }

    fn record_finalized(&mut self, c: ActiveContour) {
        if self.finalized.len() >= 256 {
            self.finalized.pop_front();
        }
        self.finalized.push_back(ContourScore {
            id: c.id,
            score: contour_metric(c.total_salience, c.frame_count),
            frame_count: c.frame_count,
        });
    }

    fn lookup_contour(&self, id: u64) -> Option<(f32, u32)> {
        for c in &self.active {
            if c.id == id {
                return Some((
                    contour_metric(c.total_salience, c.frame_count),
                    c.frame_count,
                ));
            }
        }
        for c in self.finalized.iter().rev() {
            if c.id == id {
                return Some((c.score, c.frame_count));
            }
        }
        None
    }

    fn emit_oldest_frame(&mut self, min_len: u32) {
        let Some(frame) = self.pending.pop_front() else {
            return;
        };
        if frame.peak_count == 0 {
            self.melody_hz.push(f32::NAN);
            self.melody_confidence.push(0.0);
            return;
        }
        let mut best_peak: Option<SaliencePeak> = None;
        let mut best_rank = -1.0_f32;
        for peak in frame.peaks.iter().take(frame.peak_count) {
            let (score, count) = self
                .lookup_contour(peak.contour_id)
                .unwrap_or((peak.salience, 1));
            if count < min_len {
                continue;
            }
            let rank = score * 0.65 + peak.salience * 0.35;
            if rank > best_rank {
                best_rank = rank;
                best_peak = Some(*peak);
            }
        }
        if let Some(winner) = best_peak {
            let hz = bin_to_hz(winner.bin_pos);
            self.melody_hz.push(hz);
            self.melody_confidence.push(winner.salience);
        } else {
            self.melody_hz.push(f32::NAN);
            self.melody_confidence.push(0.0);
        }
    }
}

fn contour_metric(total_salience: f32, frame_count: u32) -> f32 {
    let mean = total_salience / (frame_count.max(1) as f32);
    let dur_bonus = (frame_count as f32).min(32.0).sqrt() / 32.0_f32.sqrt();
    mean * (0.5 + 0.5 * dur_bonus)
}

fn hz_to_bin(freq_hz: f32) -> f32 {
    BINS_PER_OCTAVE * (freq_hz / SALIENCE_MIN_HZ).log2()
}

fn bin_to_hz(bin_pos: f32) -> f32 {
    SALIENCE_MIN_HZ * 2.0_f32.powf(bin_pos / BINS_PER_OCTAVE)
}

fn extract_salience_peaks(
    salience: &[f32; SALIENCE_BINS],
    out: &mut [SaliencePeak; MAX_FRAME_PEAKS],
) -> usize {
    let mut frame_max = 0.0_f32;
    for &v in salience {
        if v > frame_max {
            frame_max = v;
        }
    }
    if frame_max <= 1e-5 {
        return 0;
    }
    let threshold = frame_max * 0.45;
    let mut count = 0_usize;

    for bin in 1..(SALIENCE_BINS - 1) {
        let s0 = salience[bin - 1];
        let s1 = salience[bin];
        let s2 = salience[bin + 1];
        if s1 < threshold || s1 <= s0 || s1 < s2 {
            continue;
        }
        let denom = s0 - 2.0 * s1 + s2;
        let delta = if denom.abs() > 1e-12 {
            (0.5 * (s0 - s2) / denom).clamp(-0.5, 0.5)
        } else {
            0.0
        };
        let cand = SaliencePeak {
            bin_pos: (bin as f32) + delta,
            salience: s1,
            contour_id: 0,
        };
        insert_top_salience_peak(out, &mut count, cand);
    }
    count
}

fn insert_top_salience_peak(
    out: &mut [SaliencePeak; MAX_FRAME_PEAKS],
    count: &mut usize,
    cand: SaliencePeak,
) {
    if *count < MAX_FRAME_PEAKS {
        out[*count] = cand;
        *count += 1;
        return;
    }
    let mut min_idx = 0_usize;
    let mut min_val = out[0].salience;
    for (idx, item) in out.iter().enumerate().skip(1) {
        if item.salience < min_val {
            min_val = item.salience;
            min_idx = idx;
        }
    }
    if cand.salience > min_val {
        out[min_idx] = cand;
    }
}

fn build_cos_sq_lut() -> [f32; COS_SQ_LUT_LEN] {
    let mut lut = [0.0_f32; COS_SQ_LUT_LEN];
    let denom = (COS_SQ_LUT_LEN - 1) as f32;
    for (i, slot) in lut.iter_mut().enumerate() {
        let dist = (i as f32) / denom;
        let c = (0.5 * PI * dist).cos();
        *slot = c * c;
    }
    lut
}

fn accumulate_salience(
    peaks: &[SpectralPeak],
    min_bin: f32,
    max_bin: f32,
    cos_sq_lut: &[f32; COS_SQ_LUT_LEN],
    salience: &mut [f32; SALIENCE_BINS],
) {
    salience.fill(0.0);
    let mut max_mag = 0.0_f32;
    for peak in peaks {
        if peak.magnitude > max_mag {
            max_mag = peak.magnitude;
        }
    }
    if max_mag <= 1e-5 {
        return;
    }
    let min_mag = (max_mag * 0.01).max(1e-5);
    for peak in peaks {
        if peak.magnitude < min_mag {
            continue;
        }
        scatter_peak_harmonics(peak, min_bin, max_bin, cos_sq_lut, salience);
    }
}

fn scatter_peak_harmonics(
    peak: &SpectralPeak,
    min_bin: f32,
    max_bin: f32,
    cos_sq_lut: &[f32; COS_SQ_LUT_LEN],
    salience: &mut [f32; SALIENCE_BINS],
) {
    let base_bin = hz_to_bin(peak.freq_hz);
    for (&offset, &weight) in HARMONIC_BIN_OFFSETS.iter().zip(HARMONIC_WEIGHTS.iter()) {
        let bin_f = base_bin - offset;
        if bin_f < min_bin || bin_f > max_bin {
            continue;
        }
        let center = bin_f.round() as isize;
        let lo = (center - SALIENCE_HALF_WIDTH as isize).max(0) as usize;
        let hi = (center + SALIENCE_HALF_WIDTH as isize).min((SALIENCE_BINS - 1) as isize) as usize;
        let contrib = peak.magnitude * weight;
        scatter_window(salience, lo, hi, bin_f, contrib, cos_sq_lut);
    }
}

fn scatter_window(
    salience: &mut [f32; SALIENCE_BINS],
    lo: usize,
    hi: usize,
    bin_f: f32,
    contrib: f32,
    cos_sq_lut: &[f32; COS_SQ_LUT_LEN],
) {
    let scale = ((COS_SQ_LUT_LEN - 1) as f32) / (SALIENCE_HALF_WIDTH as f32);
    for (bin, slot) in salience.iter_mut().enumerate().take(hi + 1).skip(lo) {
        let lut_pos = ((bin as f32) - bin_f).abs() * scale;
        let idx = lut_pos as usize;
        if idx < COS_SQ_LUT_LEN {
            *slot += contrib * cos_sq_lut[idx];
        }
    }
}

struct MelodiaFrameState {
    config: MelodiaConfig,
    peak_config: SpectralPeakConfig,
    min_bin: f32,
    max_bin: f32,
    cos_sq_lut: [f32; COS_SQ_LUT_LEN],
    rfft: Arc<dyn RealToComplex<f32>>,
    hann_window: Vec<f32>,
    fft_in: Vec<f32>,
    fft_out: Vec<Complex<f32>>,
    fft_scratch: Vec<Complex<f32>>,
    magnitudes: Vec<f32>,
    peaks: Vec<SpectralPeak>,
    salience: [f32; SALIENCE_BINS],
    tracker: ContourTracker,
}

impl MelodiaFrameState {
    fn process_frame(&mut self, frame: &[f32]) -> AnalysisResult<()> {
        let inv_n = 1.0_f32 / (self.config.frame_size as f32);
        for ((dst, &sample), &w) in self
            .fft_in
            .iter_mut()
            .zip(frame.iter())
            .zip(self.hann_window.iter())
        {
            *dst = sample * w;
        }
        self.rfft
            .process_with_scratch(&mut self.fft_in, &mut self.fft_out, &mut self.fft_scratch)
            .map_err(|_| AnalysisError::FftFailure)?;

        for (dst, c) in self.magnitudes.iter_mut().zip(self.fft_out.iter()) {
            *dst = c.norm() * inv_n;
        }

        extract_spectral_peaks(
            &self.magnitudes,
            self.config.sample_rate,
            self.config.frame_size,
            self.peak_config,
            &mut self.peaks,
        )?;
        accumulate_salience(
            &self.peaks,
            self.min_bin,
            self.max_bin,
            &self.cos_sq_lut,
            &mut self.salience,
        );
        self.tracker.push_salience(&self.salience);
        Ok(())
    }
}

pub struct PredominantPitchTracker {
    eq_filter: EqualLoudnessFilter,
    filtered_scratch: Vec<f32>,
    framer: ChunkFramer,
    state: MelodiaFrameState,
}

impl PredominantPitchTracker {
    pub fn new(config: MelodiaConfig) -> AnalysisResult<Self> {
        if config.sample_rate < 8000 || config.sample_rate > 192_000 {
            return Err(AnalysisError::InvalidSampleRate {
                rate: config.sample_rate,
            });
        }
        if config.frame_size < 64 || !config.frame_size.is_power_of_two() {
            return Err(AnalysisError::InvalidParameter { name: "frame_size" });
        }
        if config.hop_size == 0 {
            return Err(AnalysisError::InvalidParameter { name: "hop_size" });
        }

        let eq_filter = EqualLoudnessFilter::new(config.sample_rate)?;
        let framer = ChunkFramer::new(
            config.frame_size,
            config.hop_size,
            FramingMode::ZeroCentered,
        )?;
        let mut planner = RealFftPlanner::<f32>::new();
        let rfft = planner.plan_fft_forward(config.frame_size);
        let fft_in = rfft.make_input_vec();
        let fft_out = rfft.make_output_vec();
        let fft_scratch = rfft.make_scratch_vec();
        let bin_count = config.frame_size / 2 + 1;
        let max_peak_hz = (config.sample_rate as f32 * 0.5 - 1.0).min(5000.0);

        Ok(Self {
            eq_filter,
            filtered_scratch: Vec::with_capacity(config.chunk_size.max(config.frame_size)),
            framer,
            state: MelodiaFrameState {
                config,
                peak_config: SpectralPeakConfig {
                    min_hz: config.min_hz,
                    max_hz: max_peak_hz.max(config.min_hz + 10.0),
                    magnitude_threshold: 1e-5,
                    max_peaks: 100,
                },
                min_bin: hz_to_bin(config.min_hz).max(0.0),
                max_bin: hz_to_bin(config.max_hz).min((SALIENCE_BINS - 1) as f32),
                cos_sq_lut: build_cos_sq_lut(),
                rfft,
                hann_window: build_hann_window(config.frame_size),
                fft_in,
                fft_out,
                fft_scratch,
                magnitudes: vec![0.0; bin_count],
                peaks: Vec::with_capacity(128),
                salience: [0.0; SALIENCE_BINS],
                tracker: ContourTracker::new(),
            },
        })
    }

    pub fn reserve_frames(&mut self, frame_count: usize) {
        self.state.tracker.reserve(frame_count);
    }

    pub fn push_chunk(&mut self, samples: &[f32], cancel: &AtomicBool) -> AnalysisResult<()> {
        if samples.is_empty() {
            return Ok(());
        }
        self.filtered_scratch.resize(samples.len(), 0.0);
        self.eq_filter
            .process_chunk(samples, &mut self.filtered_scratch)?;
        let state = &mut self.state;
        self.framer
            .push_chunk(&self.filtered_scratch, cancel, |_idx, _center, frame| {
                state.process_frame(frame)
            })
    }

    pub fn finish(mut self, cancel: &AtomicBool) -> AnalysisResult<MelodyResult> {
        let total = self.framer.total_input_samples();
        let target_frames = if total == 0 {
            0
        } else {
            total.div_ceil(self.state.config.hop_size as u64) + 1
        };
        let state = &mut self.state;
        self.framer
            .finish_with_frame_count(target_frames, cancel, |_idx, _center, frame| {
                state.process_frame(frame)
            })?;
        self.state.tracker.flush();
        Ok(MelodyResult {
            melody_hz: self.state.tracker.melody_hz,
            melody_confidence: self.state.tracker.melody_confidence,
            melody_hop_sec: (self.state.config.hop_size as f32)
                / (self.state.config.sample_rate as f32),
        })
    }

    pub fn analyze_slice(
        samples: &[f32],
        config: MelodiaConfig,
        cancel: &AtomicBool,
    ) -> AnalysisResult<MelodyResult> {
        let mut tracker = Self::new(config)?;
        let estimated = samples.len().div_ceil(config.hop_size) + 1;
        tracker.reserve_frames(estimated);
        let chunk_size = config.chunk_size.max(config.frame_size);
        process_slice_in_chunks(samples, chunk_size, cancel, |chunk| {
            tracker.push_chunk(chunk, cancel)
        })?;
        tracker.finish(cancel)
    }
}

pub struct HarmonicAnalyzer {
    hpcp: HpcpAnalyzer,
    melodia: PredominantPitchTracker,
}

impl HarmonicAnalyzer {
    pub fn new(sample_rate: u32, chunk_size: usize) -> AnalysisResult<Self> {
        let mut hpcp_cfg = HpcpConfig::default_for_rate(sample_rate);
        hpcp_cfg.chunk_size = chunk_size;
        let mut mel_cfg = MelodiaConfig::default_for_rate(sample_rate);
        mel_cfg.chunk_size = chunk_size;
        Ok(Self {
            hpcp: HpcpAnalyzer::new(hpcp_cfg)?,
            melodia: PredominantPitchTracker::new(mel_cfg)?,
        })
    }

    pub fn push_chunk(&mut self, samples: &[f32], cancel: &AtomicBool) -> AnalysisResult<()> {
        for &s in samples {
            if !s.is_finite() {
                return Err(AnalysisError::NonFiniteSample);
            }
        }
        self.hpcp.push_chunk(samples, cancel)?;
        self.melodia.push_chunk(samples, cancel)
    }

    pub fn finish(self, cancel: &AtomicBool) -> AnalysisResult<HarmonicProfile> {
        let hpcp = self.hpcp.finish(cancel)?;
        let melody = self.melodia.finish(cancel)?;
        Ok(HarmonicProfile {
            chroma: hpcp.chroma,
            chroma_time_sec: hpcp.time_sec,
            melody_hz: melody.melody_hz,
            melody_confidence: melody.melody_confidence,
            melody_hop_sec: melody.melody_hop_sec,
        })
    }

    pub fn analyze_slice(
        samples: &[f32],
        sample_rate: u32,
        cancel: &AtomicBool,
    ) -> AnalysisResult<HarmonicProfile> {
        for &s in samples {
            if !s.is_finite() {
                return Err(AnalysisError::NonFiniteSample);
            }
        }
        let hpcp_cfg = HpcpConfig::default_for_rate(sample_rate);
        let mel_cfg = MelodiaConfig::default_for_rate(sample_rate);
        let (hpcp_res, mel_res) = rayon::join(
            || HpcpAnalyzer::analyze_slice(samples, hpcp_cfg, cancel),
            || PredominantPitchTracker::analyze_slice(samples, mel_cfg, cancel),
        );
        let hpcp = hpcp_res?;
        let melody = mel_res?;
        Ok(HarmonicProfile {
            chroma: hpcp.chroma,
            chroma_time_sec: hpcp.time_sec,
            melody_hz: melody.melody_hz,
            melody_confidence: melody.melody_confidence,
            melody_hop_sec: melody.melody_hop_sec,
        })
    }
}
