use serde::{Deserialize, Serialize};

use crate::error::DspError;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct LodPeak {
    pub min: f32,
    pub max: f32,
}

impl LodPeak {
    pub fn empty() -> Self {
        Self {
            min: f32::INFINITY,
            max: f32::NEG_INFINITY,
        }
    }

    pub fn from_sample(sample: f32) -> Self {
        Self {
            min: sample,
            max: sample,
        }
    }

    pub fn push_sample(&mut self, sample: f32) {
        if sample < self.min {
            self.min = sample;
        }
        if sample > self.max {
            self.max = sample;
        }
    }

    pub fn merge(&mut self, other: Self) {
        if other.min < self.min {
            self.min = other.min;
        }
        if other.max > self.max {
            self.max = other.max;
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WaveformLodPyramid {
    pub base_block_size: usize,
    pub total_samples: u64,
    pub levels: Vec<Vec<LodPeak>>,
}

impl WaveformLodPyramid {
    pub fn level_block_size(&self, level: usize) -> usize {
        self.base_block_size
            .saturating_mul(1_usize << level.min(30))
    }

    pub fn query_range(
        &self,
        start_sample: u64,
        end_sample: u64,
        target_buckets: usize,
    ) -> Vec<LodPeak> {
        if target_buckets == 0 || self.levels.is_empty() || end_sample <= start_sample {
            return Vec::new();
        }
        let clamped_end = end_sample.min(self.total_samples);
        if clamped_end <= start_sample {
            return Vec::new();
        }
        let span = clamped_end - start_sample;
        let samples_per_bucket = (span as f64) / (target_buckets as f64);

        let mut chosen_level = 0_usize;
        for level_idx in 0..self.levels.len() {
            let block = self.level_block_size(level_idx) as f64;
            if block <= samples_per_bucket {
                chosen_level = level_idx;
            } else {
                break;
            }
        }

        let level_data = &self.levels[chosen_level];
        if level_data.is_empty() {
            return Vec::new();
        }
        let block_size = self.level_block_size(chosen_level) as u64;
        let mut out = Vec::with_capacity(target_buckets);

        for bucket_idx in 0..target_buckets {
            let b_start = start_sample + ((bucket_idx as u64) * span) / (target_buckets as u64);
            let b_end = start_sample + (((bucket_idx + 1) as u64) * span) / (target_buckets as u64);
            let idx_start = ((b_start / block_size) as usize).min(level_data.len() - 1);
            let idx_end =
                ((b_end.saturating_sub(1) / block_size) as usize).min(level_data.len() - 1);
            let merged = merge_peak_slice(&level_data[idx_start..=idx_end.max(idx_start)]);
            out.push(merged);
        }
        out
    }
}

fn merge_peak_slice(slice: &[LodPeak]) -> LodPeak {
    let mut acc = LodPeak::empty();
    for &peak in slice {
        acc.merge(peak);
    }
    if acc.min.is_infinite() {
        LodPeak { min: 0.0, max: 0.0 }
    } else {
        acc
    }
}

#[derive(Debug, Clone)]
struct LevelAccumulator {
    current: LodPeak,
    count: usize,
    pending_pair: Option<LodPeak>,
}

impl LevelAccumulator {
    fn new() -> Self {
        Self {
            current: LodPeak::empty(),
            count: 0,
            pending_pair: None,
        }
    }
}

pub struct StreamingWaveformLodBuilder {
    base_block_size: usize,
    max_levels: usize,
    total_samples: u64,
    base_acc: LevelAccumulator,
    higher_accs: Vec<LevelAccumulator>,
    levels: Vec<Vec<LodPeak>>,
}

impl StreamingWaveformLodBuilder {
    pub fn new(base_block_size: usize, max_levels: usize) -> Result<Self, DspError> {
        if base_block_size == 0 {
            return Err(DspError::InvalidParameter("base_block_size must be > 0"));
        }
        if max_levels == 0 || max_levels > 24 {
            return Err(DspError::InvalidParameter("max_levels must be in 1..=24"));
        }
        let mut levels = Vec::with_capacity(max_levels);
        for _ in 0..max_levels {
            levels.push(Vec::new());
        }
        let mut higher_accs = Vec::with_capacity(max_levels.saturating_sub(1));
        for _ in 1..max_levels {
            higher_accs.push(LevelAccumulator::new());
        }
        Ok(Self {
            base_block_size,
            max_levels,
            total_samples: 0,
            base_acc: LevelAccumulator::new(),
            higher_accs,
            levels,
        })
    }

    pub fn scratch_bytes(&self) -> usize {
        std::mem::size_of::<LevelAccumulator>() * (1 + self.higher_accs.capacity())
    }

    pub fn push_chunk(&mut self, samples: &[f32]) {
        for &sample in samples {
            self.base_acc.current.push_sample(sample);
            self.base_acc.count += 1;
            self.total_samples += 1;
            if self.base_acc.count == self.base_block_size {
                let completed = self.base_acc.current;
                self.base_acc.current = LodPeak::empty();
                self.base_acc.count = 0;
                self.emit_base_peak(completed);
            }
        }
    }

    fn emit_base_peak(&mut self, peak: LodPeak) {
        self.levels[0].push(peak);
        let mut carry = peak;
        for level_idx in 1..self.max_levels {
            let acc = &mut self.higher_accs[level_idx - 1];
            match acc.pending_pair.take() {
                None => {
                    acc.pending_pair = Some(carry);
                    break;
                }
                Some(mut first) => {
                    first.merge(carry);
                    self.levels[level_idx].push(first);
                    carry = first;
                }
            }
        }
    }

    pub fn finish(mut self) -> WaveformLodPyramid {
        if self.base_acc.count > 0 {
            let partial = self.base_acc.current;
            self.base_acc.count = 0;
            self.levels[0].push(partial);
            let mut carry = Some(partial);
            for level_idx in 1..self.max_levels {
                let acc = &mut self.higher_accs[level_idx - 1];
                carry = match (acc.pending_pair.take(), carry) {
                    (Some(mut a), Some(b)) => {
                        a.merge(b);
                        self.levels[level_idx].push(a);
                        Some(a)
                    }
                    (Some(a), None) => {
                        self.levels[level_idx].push(a);
                        Some(a)
                    }
                    (None, Some(b)) => {
                        self.levels[level_idx].push(b);
                        Some(b)
                    }
                    (None, None) => None,
                };
            }
        } else {
            let mut carry: Option<LodPeak> = None;
            for level_idx in 1..self.max_levels {
                let acc = &mut self.higher_accs[level_idx - 1];
                carry = match (acc.pending_pair.take(), carry) {
                    (Some(mut a), Some(b)) => {
                        a.merge(b);
                        self.levels[level_idx].push(a);
                        Some(a)
                    }
                    (Some(a), None) => {
                        self.levels[level_idx].push(a);
                        Some(a)
                    }
                    (None, Some(b)) => {
                        self.levels[level_idx].push(b);
                        Some(b)
                    }
                    (None, None) => None,
                };
            }
        }

        WaveformLodPyramid {
            base_block_size: self.base_block_size,
            total_samples: self.total_samples,
            levels: self.levels,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streaming_chunks_match_whole_signal_pyramid() -> Result<(), DspError> {
        let signal: Vec<f32> = (0..10_003)
            .map(|i| ((i as f32) * 0.07).sin() * 0.8 + ((i as f32) * 0.013).cos() * 0.2)
            .collect();

        let mut whole = StreamingWaveformLodBuilder::new(64, 6)?;
        whole.push_chunk(&signal);
        let pyramid_whole = whole.finish();

        let mut chunked = StreamingWaveformLodBuilder::new(64, 6)?;
        for chunk in signal.chunks(137) {
            chunked.push_chunk(chunk);
        }
        assert!(chunked.scratch_bytes() < 512);
        let pyramid_chunked = chunked.finish();

        assert_eq!(pyramid_whole, pyramid_chunked);

        let view = pyramid_chunked.query_range(0, signal.len() as u64, 32);
        assert_eq!(view.len(), 32);
        let global_min = signal.iter().copied().fold(f32::INFINITY, f32::min);
        let global_max = signal.iter().copied().fold(f32::NEG_INFINITY, f32::max);
        let view_min = view.iter().map(|p| p.min).fold(f32::INFINITY, f32::min);
        let view_max = view.iter().map(|p| p.max).fold(f32::NEG_INFINITY, f32::max);
        assert!((global_min - view_min).abs() < 1e-6);
        assert!((global_max - view_max).abs() < 1e-6);
        Ok(())
    }
}
