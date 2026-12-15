use std::sync::atomic::{AtomicBool, Ordering};

use ebur128::{EbuR128, Mode};

use crate::chunk_framer::DEFAULT_CHUNK_SIZE;
use crate::error::{AnalysisError, AnalysisResult};

const SILENCE_LUFS: f64 = -70.0;
const LINEAR_EPSILON: f64 = 1e-12;

#[derive(Debug, Clone, Copy)]
pub struct LoudnessConfig {
    pub sample_rate: u32,
    pub channels: usize,
    pub hop_sec: f64,
    pub chunk_size: usize,
}

impl LoudnessConfig {
    pub fn default_for(sample_rate: u32, channels: usize) -> Self {
        Self {
            sample_rate,
            channels,
            hop_sec: 0.1,
            chunk_size: DEFAULT_CHUNK_SIZE,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TruePeakWindowResult {
    pub left_db_tp: f32,
    pub right_db_tp: f32,
    pub max_db_tp: f32,
}

#[derive(Debug, Clone)]
pub struct TruePeakBlockCache {
    sample_rate: u32,
    block_samples: usize,
    channels: usize,
    block_count: usize,
    sparse_tables: Vec<Vec<Vec<f32>>>,
}

impl TruePeakBlockCache {
    fn from_blocks(sample_rate: u32, block_samples: usize, channel_blocks: Vec<Vec<f32>>) -> Self {
        let channels = channel_blocks.len();
        let block_count = channel_blocks.first().map_or(0, Vec::len);
        let mut sparse_tables = Vec::with_capacity(channels);
        for blocks in channel_blocks {
            sparse_tables.push(build_max_sparse_table(blocks));
        }
        Self {
            sample_rate,
            block_samples,
            channels,
            block_count,
            sparse_tables,
        }
    }

    pub fn block_count(&self) -> usize {
        self.block_count
    }

    pub fn block_samples(&self) -> usize {
        self.block_samples
    }

    pub fn query_channel_range(&self, channel: usize, lo: usize, hi: usize) -> f32 {
        if channel >= self.channels || self.block_count == 0 || lo > hi {
            return f32::NAN;
        }
        let end = hi.min(self.block_count - 1);
        let start = lo.min(end);
        let span = end - start + 1;
        let level = span.ilog2() as usize;
        let step = 1_usize << level;
        let row = &self.sparse_tables[channel][level];
        max_finite_f32(row[start], row[end + 1 - step])
    }

    pub fn query_window_sec(&self, start_sec: f64, end_sec: f64) -> TruePeakWindowResult {
        if self.block_count == 0
            || self.channels == 0
            || !start_sec.is_finite()
            || !end_sec.is_finite()
        {
            return TruePeakWindowResult {
                left_db_tp: f32::NAN,
                right_db_tp: f32::NAN,
                max_db_tp: f32::NAN,
            };
        }
        let lo_sec = start_sec.min(end_sec).max(0.0);
        let hi_sec = start_sec.max(end_sec).max(lo_sec);
        let sr = f64::from(self.sample_rate);
        let lo = ((lo_sec * sr).floor() as usize) / self.block_samples;
        let hi = ((hi_sec * sr).floor() as usize) / self.block_samples;

        let left = self.query_channel_range(0, lo, hi);
        let right = if self.channels >= 2 {
            self.query_channel_range(1, lo, hi)
        } else {
            f32::NAN
        };
        let max_val = max_finite_f32(left, right);
        TruePeakWindowResult {
            left_db_tp: left,
            right_db_tp: right,
            max_db_tp: max_val,
        }
    }
}

#[derive(Debug, Clone)]
pub struct LoudnessProfile {
    pub time_sec: Vec<f32>,
    pub momentary_lufs: Vec<f32>,
    pub short_term_lufs: Vec<f32>,
    pub true_peak_db_tp: Vec<f32>,
    pub integrated_lufs: f64,
    pub loudness_range_lu: f64,
    pub max_true_peak_db_tp: f64,
    pub channel_true_peak_db_tp: Vec<f64>,
    pub plr_lu: f64,
    pub true_peak_cache: TruePeakBlockCache,
}

pub struct StreamingLoudnessAnalyzer {
    config: LoudnessConfig,
    state: EbuR128,
    hop_samples: usize,
    frames_in_current_hop: usize,
    total_frames: u64,
    prev_max_tp_db: f64,
    current_block_peak_lin: Vec<f64>,
    channel_blocks_db: Vec<Vec<f32>>,
    time_sec: Vec<f32>,
    momentary_lufs: Vec<f32>,
    short_term_lufs: Vec<f32>,
    true_peak_db_tp: Vec<f32>,
}

impl StreamingLoudnessAnalyzer {
    pub fn new(config: LoudnessConfig) -> AnalysisResult<Self> {
        if config.sample_rate < 8000 || config.sample_rate > 192_000 {
            return Err(AnalysisError::InvalidSampleRate {
                rate: config.sample_rate,
            });
        }
        if config.channels == 0 || config.channels > 8 {
            return Err(AnalysisError::InvalidChannelCount {
                channels: config.channels,
            });
        }
        if !config.hop_sec.is_finite() || config.hop_sec <= 0.0 {
            return Err(AnalysisError::InvalidParameter { name: "hop_sec" });
        }
        let hop_samples =
            ((config.hop_sec * f64::from(config.sample_rate)).round() as usize).max(1);
        let mode = Mode::M | Mode::S | Mode::I | Mode::LRA | Mode::TRUE_PEAK;
        let state = EbuR128::new(config.channels as u32, config.sample_rate, mode)
            .map_err(|e| AnalysisError::LoudnessBackend(e.to_string()))?;

        Ok(Self {
            config,
            state,
            hop_samples,
            frames_in_current_hop: 0,
            total_frames: 0,
            prev_max_tp_db: f64::NEG_INFINITY,
            current_block_peak_lin: vec![0.0; config.channels],
            channel_blocks_db: (0..config.channels).map(|_| Vec::new()).collect(),
            time_sec: Vec::new(),
            momentary_lufs: Vec::new(),
            short_term_lufs: Vec::new(),
            true_peak_db_tp: Vec::new(),
        })
    }

    pub fn reserve_hops(&mut self, hops: usize) {
        self.time_sec.reserve(hops);
        self.momentary_lufs.reserve(hops);
        self.short_term_lufs.reserve(hops);
        self.true_peak_db_tp.reserve(hops);
        for blocks in &mut self.channel_blocks_db {
            blocks.reserve(hops);
        }
    }

    pub fn push_planar_chunk(
        &mut self,
        channels: &[&[f32]],
        cancel: &AtomicBool,
    ) -> AnalysisResult<()> {
        if cancel.load(Ordering::Relaxed) {
            return Err(AnalysisError::Cancelled);
        }
        if channels.len() != self.config.channels {
            return Err(AnalysisError::InvalidChannelCount {
                channels: channels.len(),
            });
        }
        let len = channels.first().map_or(0, |c| c.len());
        if channels.iter().any(|c| c.len() != len) {
            return Err(AnalysisError::ChannelLengthMismatch);
        }
        if len == 0 {
            return Ok(());
        }

        let mut offset = 0_usize;
        let mut slice_ptrs: Vec<&[f32]> = Vec::with_capacity(self.config.channels);
        while offset < len {
            if cancel.load(Ordering::Relaxed) {
                return Err(AnalysisError::Cancelled);
            }
            let remaining_in_hop = self.hop_samples - self.frames_in_current_hop;
            let take = (len - offset).min(remaining_in_hop);
            slice_ptrs.clear();
            for ch in channels {
                slice_ptrs.push(&ch[offset..offset + take]);
            }
            self.state
                .add_frames_planar_f32(&slice_ptrs)
                .map_err(|e| AnalysisError::LoudnessBackend(e.to_string()))?;
            self.accumulate_block_peaks()?;

            offset += take;
            self.frames_in_current_hop += take;
            self.total_frames += take as u64;

            if self.frames_in_current_hop >= self.hop_samples {
                self.record_hop_snapshot()?;
                self.frames_in_current_hop = 0;
            }
        }
        Ok(())
    }

    pub fn finish(mut self, cancel: &AtomicBool) -> AnalysisResult<LoudnessProfile> {
        if cancel.load(Ordering::Relaxed) {
            return Err(AnalysisError::Cancelled);
        }
        if self.frames_in_current_hop > 0 {
            self.record_hop_snapshot()?;
            self.frames_in_current_hop = 0;
        }

        let integrated_raw = self
            .state
            .loudness_global()
            .map_err(|e| AnalysisError::LoudnessBackend(e.to_string()))?;
        let lra_raw = self
            .state
            .loudness_range()
            .map_err(|e| AnalysisError::LoudnessBackend(e.to_string()))?;

        let integrated_lufs = sanitize_lufs_f64(integrated_raw);
        let loudness_range_lu = if lra_raw.is_finite() {
            lra_raw
        } else {
            f64::NAN
        };

        let mut channel_true_peak_db_tp = Vec::with_capacity(self.config.channels);
        let mut max_tp_lin = 0.0_f64;
        for ch in 0..self.config.channels {
            let lin = self
                .state
                .true_peak(ch as u32)
                .map_err(|e| AnalysisError::LoudnessBackend(e.to_string()))?;
            if lin.is_finite() && lin > max_tp_lin {
                max_tp_lin = lin;
            }
            channel_true_peak_db_tp.push(linear_to_db_f64(lin));
        }

        let max_true_peak_db_tp = linear_to_db_f64(max_tp_lin);
        let plr_lu = if integrated_lufs.is_finite() && max_true_peak_db_tp.is_finite() {
            max_true_peak_db_tp - integrated_lufs
        } else {
            f64::NAN
        };

        let true_peak_cache = TruePeakBlockCache::from_blocks(
            self.config.sample_rate,
            self.hop_samples,
            self.channel_blocks_db,
        );

        Ok(LoudnessProfile {
            time_sec: self.time_sec,
            momentary_lufs: self.momentary_lufs,
            short_term_lufs: self.short_term_lufs,
            true_peak_db_tp: self.true_peak_db_tp,
            integrated_lufs,
            loudness_range_lu,
            max_true_peak_db_tp,
            channel_true_peak_db_tp,
            plr_lu,
            true_peak_cache,
        })
    }

    pub fn analyze_planar(
        channels: &[&[f32]],
        config: LoudnessConfig,
        cancel: &AtomicBool,
    ) -> AnalysisResult<LoudnessProfile> {
        let len = channels.first().map_or(0, |c| c.len());
        let mut analyzer = Self::new(config)?;
        let hops = len.div_ceil(analyzer.hop_samples);
        analyzer.reserve_hops(hops);

        let chunk_size = config.chunk_size.max(analyzer.hop_samples);
        let mut offset = 0_usize;
        let mut chunk_slices: Vec<&[f32]> = Vec::with_capacity(channels.len());
        while offset < len {
            let end = (offset + chunk_size).min(len);
            chunk_slices.clear();
            for ch in channels {
                chunk_slices.push(&ch[offset..end]);
            }
            analyzer.push_planar_chunk(&chunk_slices, cancel)?;
            offset = end;
        }
        analyzer.finish(cancel)
    }

    fn accumulate_block_peaks(&mut self) -> AnalysisResult<()> {
        for (ch, slot) in self.current_block_peak_lin.iter_mut().enumerate() {
            let prev = self
                .state
                .prev_true_peak(ch as u32)
                .map_err(|e| AnalysisError::LoudnessBackend(e.to_string()))?;
            if prev.is_finite() && prev > *slot {
                *slot = prev;
            }
        }
        Ok(())
    }

    fn record_hop_snapshot(&mut self) -> AnalysisResult<()> {
        let m = self
            .state
            .loudness_momentary()
            .map_err(|e| AnalysisError::LoudnessBackend(e.to_string()))?;
        let s = self
            .state
            .loudness_shortterm()
            .map_err(|e| AnalysisError::LoudnessBackend(e.to_string()))?;

        let mut cumulative_max_lin = 0.0_f64;
        for ch in 0..self.config.channels {
            let block_db = linear_to_db_f64(self.current_block_peak_lin[ch]) as f32;
            self.channel_blocks_db[ch].push(block_db);
            self.current_block_peak_lin[ch] = 0.0;

            let cum_lin = self
                .state
                .true_peak(ch as u32)
                .map_err(|e| AnalysisError::LoudnessBackend(e.to_string()))?;
            if cum_lin.is_finite() && cum_lin > cumulative_max_lin {
                cumulative_max_lin = cum_lin;
            }
        }

        let current_max_tp_db = linear_to_db_f64(cumulative_max_lin);
        let tp_marker =
            if current_max_tp_db.is_finite() && current_max_tp_db > self.prev_max_tp_db + 1e-6 {
                current_max_tp_db as f32
            } else {
                f32::NAN
            };
        if current_max_tp_db.is_finite() && current_max_tp_db > self.prev_max_tp_db {
            self.prev_max_tp_db = current_max_tp_db;
        }

        self.time_sec
            .push((self.total_frames as f64 / f64::from(self.config.sample_rate)) as f32);
        self.momentary_lufs.push(sanitize_lufs_f64(m) as f32);
        self.short_term_lufs.push(sanitize_lufs_f64(s) as f32);
        self.true_peak_db_tp.push(tp_marker);
        Ok(())
    }
}

pub fn measure_true_peak_window(
    channels: &[&[f32]],
    sample_rate: u32,
) -> AnalysisResult<TruePeakWindowResult> {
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
    if len == 0 {
        return Ok(TruePeakWindowResult {
            left_db_tp: f32::NAN,
            right_db_tp: f32::NAN,
            max_db_tp: f32::NAN,
        });
    }

    let mut state = EbuR128::new(channels.len() as u32, sample_rate, Mode::TRUE_PEAK)
        .map_err(|e| AnalysisError::LoudnessBackend(e.to_string()))?;
    state
        .add_frames_planar_f32(channels)
        .map_err(|e| AnalysisError::LoudnessBackend(e.to_string()))?;

    let left_lin = state
        .true_peak(0)
        .map_err(|e| AnalysisError::LoudnessBackend(e.to_string()))?;
    let left_db = linear_to_db_f64(left_lin) as f32;
    let right_db = if channels.len() >= 2 {
        let right_lin = state
            .true_peak(1)
            .map_err(|e| AnalysisError::LoudnessBackend(e.to_string()))?;
        linear_to_db_f64(right_lin) as f32
    } else {
        f32::NAN
    };
    Ok(TruePeakWindowResult {
        left_db_tp: left_db,
        right_db_tp: right_db,
        max_db_tp: max_finite_f32(left_db, right_db),
    })
}

fn sanitize_lufs_f64(v: f64) -> f64 {
    if !v.is_finite() || v <= SILENCE_LUFS {
        f64::NAN
    } else {
        v
    }
}

fn linear_to_db_f64(lin: f64) -> f64 {
    if !lin.is_finite() || lin <= LINEAR_EPSILON {
        f64::NAN
    } else {
        20.0 * lin.log10()
    }
}

fn max_finite_f32(a: f32, b: f32) -> f32 {
    match (a.is_finite(), b.is_finite()) {
        (true, true) => a.max(b),
        (true, false) => a,
        (false, true) => b,
        (false, false) => f32::NAN,
    }
}

fn build_max_sparse_table(level0: Vec<f32>) -> Vec<Vec<f32>> {
    let n = level0.len();
    if n == 0 {
        return Vec::new();
    }
    let levels = (n.ilog2() as usize) + 1;
    let mut table = Vec::with_capacity(levels);
    table.push(level0);
    for k in 1..levels {
        let half = 1_usize << (k - 1);
        let prev = &table[k - 1];
        let next_len = n + 1 - (1_usize << k);
        let mut row = Vec::with_capacity(next_len);
        for i in 0..next_len {
            row.push(max_finite_f32(prev[i], prev[i + half]));
        }
        table.push(row);
    }
    table
}
