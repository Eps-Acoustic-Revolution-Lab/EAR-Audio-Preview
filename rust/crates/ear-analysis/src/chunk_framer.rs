use std::sync::atomic::{AtomicBool, Ordering};

use crate::error::{AnalysisError, AnalysisResult};

pub const DEFAULT_CHUNK_SIZE: usize = 65_536;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FramingMode {
    ValidOnly,
    ZeroCentered,
}

#[derive(Debug, Clone)]
pub struct ChunkFramer {
    window_size: usize,
    hop_size: usize,
    mode: FramingMode,
    tail: Vec<f32>,
    frame_scratch: Vec<f32>,
    skip_samples: usize,
    total_input_samples: u64,
    frames_emitted: u64,
    initialized: bool,
}

impl ChunkFramer {
    pub fn new(window_size: usize, hop_size: usize, mode: FramingMode) -> AnalysisResult<Self> {
        if window_size < 2 || !window_size.is_multiple_of(2) {
            return Err(AnalysisError::InvalidParameter {
                name: "window_size",
            });
        }
        if hop_size == 0 {
            return Err(AnalysisError::InvalidParameter { name: "hop_size" });
        }
        let mut tail = Vec::with_capacity(window_size);
        if mode == FramingMode::ZeroCentered {
            tail.resize(window_size / 2, 0.0);
        }
        Ok(Self {
            window_size,
            hop_size,
            mode,
            tail,
            frame_scratch: vec![0.0; window_size],
            skip_samples: 0,
            total_input_samples: 0,
            frames_emitted: 0,
            initialized: true,
        })
    }

    pub fn window_size(&self) -> usize {
        self.window_size
    }

    pub fn hop_size(&self) -> usize {
        self.hop_size
    }

    pub fn total_input_samples(&self) -> u64 {
        self.total_input_samples
    }

    pub fn frames_emitted(&self) -> u64 {
        self.frames_emitted
    }

    pub fn reset(&mut self) {
        self.tail.clear();
        if self.mode == FramingMode::ZeroCentered {
            self.tail.resize(self.window_size / 2, 0.0);
        }
        self.skip_samples = 0;
        self.total_input_samples = 0;
        self.frames_emitted = 0;
        self.initialized = true;
    }

    pub fn push_chunk<F>(
        &mut self,
        chunk: &[f32],
        cancel: &AtomicBool,
        mut on_frame: F,
    ) -> AnalysisResult<()>
    where
        F: FnMut(u64, f64, &[f32]) -> AnalysisResult<()>,
    {
        if cancel.load(Ordering::Relaxed) {
            return Err(AnalysisError::Cancelled);
        }
        if chunk.is_empty() {
            return Ok(());
        }
        self.total_input_samples = self.total_input_samples.saturating_add(chunk.len() as u64);
        self.feed_internal(chunk, cancel, &mut on_frame)
    }

    pub fn finish<F>(&mut self, cancel: &AtomicBool, mut on_frame: F) -> AnalysisResult<()>
    where
        F: FnMut(u64, f64, &[f32]) -> AnalysisResult<()>,
    {
        if cancel.load(Ordering::Relaxed) {
            return Err(AnalysisError::Cancelled);
        }
        if self.mode != FramingMode::ZeroCentered || !self.initialized {
            return Ok(());
        }
        let target_frames = if self.total_input_samples == 0 {
            0
        } else {
            self.total_input_samples.div_ceil(self.hop_size as u64)
        };
        self.finish_to_frame_count(target_frames, cancel, &mut on_frame)
    }

    pub fn finish_with_frame_count<F>(
        &mut self,
        target_frames: u64,
        cancel: &AtomicBool,
        mut on_frame: F,
    ) -> AnalysisResult<()>
    where
        F: FnMut(u64, f64, &[f32]) -> AnalysisResult<()>,
    {
        if cancel.load(Ordering::Relaxed) {
            return Err(AnalysisError::Cancelled);
        }
        self.finish_to_frame_count(target_frames, cancel, &mut on_frame)
    }

    fn finish_to_frame_count<F>(
        &mut self,
        target_frames: u64,
        cancel: &AtomicBool,
        on_frame: &mut F,
    ) -> AnalysisResult<()>
    where
        F: FnMut(u64, f64, &[f32]) -> AnalysisResult<()>,
    {
        if self.frames_emitted >= target_frames {
            return Ok(());
        }
        let remaining_frames = target_frames - self.frames_emitted;
        let pad_len = (remaining_frames as usize)
            .saturating_mul(self.hop_size)
            .saturating_add(self.window_size);
        let zero_block_len = pad_len.min(4096);
        let zeros = vec![0.0_f32; zero_block_len];
        let mut fed = 0_usize;
        while self.frames_emitted < target_frames && fed < pad_len {
            let take = (pad_len - fed).min(zeros.len());
            self.feed_capped(&zeros[..take], target_frames, cancel, on_frame)?;
            fed += take;
        }
        Ok(())
    }

    fn feed_internal<F>(
        &mut self,
        chunk: &[f32],
        cancel: &AtomicBool,
        on_frame: &mut F,
    ) -> AnalysisResult<()>
    where
        F: FnMut(u64, f64, &[f32]) -> AnalysisResult<()>,
    {
        self.feed_capped(chunk, u64::MAX, cancel, on_frame)
    }

    fn feed_capped<F>(
        &mut self,
        chunk: &[f32],
        max_frames: u64,
        cancel: &AtomicBool,
        on_frame: &mut F,
    ) -> AnalysisResult<()>
    where
        F: FnMut(u64, f64, &[f32]) -> AnalysisResult<()>,
    {
        let mut data = chunk;
        if self.skip_samples > 0 {
            if self.skip_samples >= data.len() {
                self.skip_samples -= data.len();
                return Ok(());
            }
            data = &data[self.skip_samples..];
            self.skip_samples = 0;
        }

        let tail_len = self.tail.len();
        let total = tail_len + data.len();
        let mut pos = 0_usize;

        while pos + self.window_size <= total && self.frames_emitted < max_frames {
            if (self.frames_emitted & 63) == 0 && cancel.load(Ordering::Relaxed) {
                return Err(AnalysisError::Cancelled);
            }
            let frame_idx = self.frames_emitted;
            let center_sample = self.frame_center_sample(frame_idx);
            if pos >= tail_len {
                let start = pos - tail_len;
                let frame = &data[start..start + self.window_size];
                on_frame(frame_idx, center_sample, frame)?;
            } else {
                let from_tail = (tail_len - pos).min(self.window_size);
                let from_data = self.window_size - from_tail;
                self.frame_scratch[..from_tail].copy_from_slice(&self.tail[pos..pos + from_tail]);
                self.frame_scratch[from_tail..].copy_from_slice(&data[..from_data]);
                on_frame(frame_idx, center_sample, &self.frame_scratch)?;
            }
            self.frames_emitted += 1;
            pos += self.hop_size;
        }

        self.update_tail(data, pos);
        Ok(())
    }

    fn update_tail(&mut self, data: &[f32], next_pos: usize) {
        let tail_len = self.tail.len();
        let total = tail_len + data.len();
        if next_pos >= total {
            self.tail.clear();
            self.skip_samples = next_pos - total;
            return;
        }
        if next_pos < tail_len {
            self.tail.drain(0..next_pos);
            self.tail.extend_from_slice(data);
        } else {
            let start = next_pos - tail_len;
            self.tail.clear();
            self.tail.extend_from_slice(&data[start..]);
        }
    }

    fn frame_center_sample(&self, frame_idx: u64) -> f64 {
        let base = match self.mode {
            FramingMode::ValidOnly => (self.window_size / 2) as f64,
            FramingMode::ZeroCentered => 0.0,
        };
        base + (frame_idx as f64) * (self.hop_size as f64)
    }
}

pub fn process_slice_in_chunks<F>(
    samples: &[f32],
    chunk_size: usize,
    cancel: &AtomicBool,
    mut on_chunk: F,
) -> AnalysisResult<()>
where
    F: FnMut(&[f32]) -> AnalysisResult<()>,
{
    if chunk_size == 0 {
        return Err(AnalysisError::InvalidParameter { name: "chunk_size" });
    }
    for chunk in samples.chunks(chunk_size) {
        if cancel.load(Ordering::Relaxed) {
            return Err(AnalysisError::Cancelled);
        }
        on_chunk(chunk)?;
    }
    Ok(())
}
