use std::cell::RefCell;
use std::sync::Arc;

use ear_dsp::{RealFftEngine, SparseMelFilterbank, WindowLut};
use rayon::prelude::*;

use crate::arena::{
    compute_frame_bins, convert_power_to_db_in_place, fill_frame_from_overlap_and_chunk,
    OverlapTail, StftScratchArena,
};
use crate::config::{
    CancelToken, FrequencyBinRange, StftConfig, StftError, StftMemoryStats, StftOutput,
    StftOutputMode,
};
use crate::whole::build_optional_mel;

thread_local! {
    static THREAD_ARENA: RefCell<Option<StftScratchArena>> = const { RefCell::new(None) };
}

fn with_thread_arena<R>(
    engine: &RealFftEngine,
    f: impl FnOnce(&mut StftScratchArena) -> Result<R, StftError>,
) -> Result<R, StftError> {
    THREAD_ARENA.with(|cell| {
        if let Ok(mut slot) = cell.try_borrow_mut() {
            let needs_init = match slot.as_ref() {
                Some(existing) => existing.window_size() != engine.size(),
                None => true,
            };
            if needs_init {
                *slot = Some(StftScratchArena::new(engine));
            }
            if let Some(arena) = slot.as_mut() {
                return f(arena);
            }
        }
        let mut fallback = StftScratchArena::new(engine);
        f(&mut fallback)
    })
}

pub struct ChunkedStftProcessor {
    config: StftConfig,
    bin_range: FrequencyBinRange,
    out_bins: usize,
    engine: Arc<RealFftEngine>,
    window: WindowLut,
    mel_bank: Option<SparseMelFilterbank>,
    overlap: OverlapTail,
    scratch: StftScratchArena,
    batch_buffer: Vec<f32>,
    collected: Vec<f32>,
    total_received: usize,
    next_frame_idx: usize,
    max_power: f32,
    chunks_processed: usize,
    cancel: CancelToken,
}

impl ChunkedStftProcessor {
    pub fn new(config: StftConfig) -> Result<Self, StftError> {
        Self::with_cancel(config, CancelToken::new())
    }

    pub fn with_cancel(config: StftConfig, cancel: CancelToken) -> Result<Self, StftError> {
        let bin_range = config.validate()?;
        let engine = Arc::new(RealFftEngine::new(config.window_size)?);
        let window = WindowLut::new(
            config.window_size,
            config.window_kind,
            config.window_symmetry,
        )?;
        let mel_bank = build_optional_mel(&config)?;
        let out_bins = config.output_bins(bin_range);
        let scratch = StftScratchArena::new(&engine);
        let overlap = OverlapTail::new(config.window_size);

        Ok(Self {
            config,
            bin_range,
            out_bins,
            engine,
            window,
            mel_bank,
            overlap,
            scratch,
            batch_buffer: Vec::new(),
            collected: Vec::new(),
            total_received: 0,
            next_frame_idx: 0,
            max_power: f32::EPSILON,
            chunks_processed: 0,
            cancel,
        })
    }

    pub fn reserve_samples(&mut self, total_samples: usize) {
        let expected_frames = self.config.expected_frame_count(total_samples);
        let needed = expected_frames.saturating_mul(self.out_bins);
        if needed > self.collected.capacity() {
            self.collected.reserve_exact(needed - self.collected.len());
        }
    }

    pub fn config(&self) -> &StftConfig {
        &self.config
    }

    pub fn bin_range(&self) -> FrequencyBinRange {
        self.bin_range
    }

    pub fn out_bins(&self) -> usize {
        self.out_bins
    }

    pub fn frames_emitted(&self) -> usize {
        self.next_frame_idx
    }

    pub fn max_power(&self) -> f32 {
        self.max_power
    }

    pub fn working_buffer_bytes(&self) -> usize {
        self.overlap.heap_bytes()
            + self.scratch.heap_bytes()
            + self.batch_buffer.capacity() * std::mem::size_of::<f32>()
    }

    pub fn reset(&mut self) {
        self.overlap.clear();
        self.collected.clear();
        self.total_received = 0;
        self.next_frame_idx = 0;
        self.max_power = f32::EPSILON;
        self.chunks_processed = 0;
    }

    pub fn push_chunk(&mut self, chunk: &[f32]) -> Result<usize, StftError> {
        if self.cancel.is_cancelled() {
            return Err(StftError::Cancelled);
        }
        if chunk.is_empty() {
            return Ok(0);
        }
        self.chunks_processed += 1;
        let chunk_start = self.total_received;
        let chunk_end = chunk_start + chunk.len();
        let ready_count = self.ready_frames_at(chunk_end);

        if ready_count > 0 {
            let prev_len = self.collected.len();
            self.collected
                .resize(prev_len + ready_count * self.out_bins, 0.0);
            let mut collected = std::mem::take(&mut self.collected);
            let res = self.compute_batch(
                chunk,
                chunk_start,
                self.next_frame_idx,
                ready_count,
                &mut collected[prev_len..],
            );
            self.collected = collected;
            let batch_max = res?;
            if batch_max > self.max_power {
                self.max_power = batch_max;
            }
            self.next_frame_idx += ready_count;
        }

        self.overlap.update_from_chunk(chunk);
        self.total_received = chunk_end;
        Ok(ready_count)
    }

    pub fn push_chunk_with_sink<F>(
        &mut self,
        chunk: &[f32],
        mut on_frame: F,
    ) -> Result<usize, StftError>
    where
        F: FnMut(usize, &[f32]),
    {
        if self.cancel.is_cancelled() {
            return Err(StftError::Cancelled);
        }
        if chunk.is_empty() {
            return Ok(0);
        }
        self.chunks_processed += 1;
        let chunk_start = self.total_received;
        let chunk_end = chunk_start + chunk.len();
        let ready_count = self.ready_frames_at(chunk_end);

        if ready_count > 0 {
            let needed = ready_count * self.out_bins;
            if self.batch_buffer.len() < needed {
                self.batch_buffer.resize(needed, 0.0);
            }
            let first_frame = self.next_frame_idx;
            let mut batch_buf = std::mem::take(&mut self.batch_buffer);
            let res = self.compute_batch(
                chunk,
                chunk_start,
                first_frame,
                ready_count,
                &mut batch_buf[..needed],
            );
            self.batch_buffer = batch_buf;
            let batch_max = res?;
            if batch_max > self.max_power {
                self.max_power = batch_max;
            }
            for i in 0..ready_count {
                let row = &self.batch_buffer[i * self.out_bins..(i + 1) * self.out_bins];
                on_frame(first_frame + i, row);
            }
            self.next_frame_idx += ready_count;
        }

        self.overlap.update_from_chunk(chunk);
        self.total_received = chunk_end;
        Ok(ready_count)
    }

    pub fn finish(mut self) -> Result<StftOutput, StftError> {
        if self.cancel.is_cancelled() {
            return Err(StftError::Cancelled);
        }
        let target_frames = self.config.expected_frame_count(self.total_received);
        let remaining = target_frames.saturating_sub(self.next_frame_idx);

        if remaining > 0 {
            let prev_len = self.collected.len();
            self.collected
                .resize(prev_len + remaining * self.out_bins, 0.0);
            let mut collected = std::mem::take(&mut self.collected);
            let res = self.compute_batch(
                &[],
                self.total_received,
                self.next_frame_idx,
                remaining,
                &mut collected[prev_len..],
            );
            self.collected = collected;
            let tail_max = res?;
            if tail_max > self.max_power {
                self.max_power = tail_max;
            }
            self.next_frame_idx += remaining;
        }

        match self.config.output_mode {
            StftOutputMode::LinearDb { floor_db } | StftOutputMode::MelDb { floor_db, .. } => {
                convert_power_to_db_in_place(
                    &mut self.collected,
                    self.max_power,
                    floor_db,
                    self.config.parallel,
                );
            }
            StftOutputMode::LinearPower | StftOutputMode::MelPower { .. } => {}
        }

        let stats = StftMemoryStats {
            working_buffer_bytes: self.working_buffer_bytes(),
            output_bytes: self.collected.capacity() * std::mem::size_of::<f32>(),
            chunks_processed: self.chunks_processed,
            frames_emitted: self.next_frame_idx,
        };

        Ok(StftOutput {
            frame_count: self.next_frame_idx,
            bin_count: self.out_bins,
            min_bin: self.bin_range.min_bin,
            max_power: self.max_power,
            values: self.collected,
            memory_stats: stats,
        })
    }

    pub fn finish_with_sink<F>(mut self, mut on_frame: F) -> Result<StftMemoryStats, StftError>
    where
        F: FnMut(usize, &[f32]),
    {
        if self.cancel.is_cancelled() {
            return Err(StftError::Cancelled);
        }
        let target_frames = self.config.expected_frame_count(self.total_received);
        let remaining = target_frames.saturating_sub(self.next_frame_idx);

        if remaining > 0 {
            let needed = remaining * self.out_bins;
            if self.batch_buffer.len() < needed {
                self.batch_buffer.resize(needed, 0.0);
            }
            let first_frame = self.next_frame_idx;
            let mut batch_buf = std::mem::take(&mut self.batch_buffer);
            let res = self.compute_batch(
                &[],
                self.total_received,
                first_frame,
                remaining,
                &mut batch_buf[..needed],
            );
            self.batch_buffer = batch_buf;
            let tail_max = res?;
            if tail_max > self.max_power {
                self.max_power = tail_max;
            }
            for i in 0..remaining {
                let row = &self.batch_buffer[i * self.out_bins..(i + 1) * self.out_bins];
                on_frame(first_frame + i, row);
            }
            self.next_frame_idx += remaining;
        }

        Ok(StftMemoryStats {
            working_buffer_bytes: self.working_buffer_bytes(),
            output_bytes: 0,
            chunks_processed: self.chunks_processed,
            frames_emitted: self.next_frame_idx,
        })
    }

    fn ready_frames_at(&self, chunk_end: usize) -> usize {
        let need_end_0 = if self.config.center_padding {
            self.config.window_size / 2
        } else {
            self.config.window_size
        };
        if chunk_end < need_end_0 {
            return 0;
        }
        let max_ready_plus_one = (chunk_end - need_end_0) / self.config.hop_size + 1;
        max_ready_plus_one.saturating_sub(self.next_frame_idx)
    }

    fn compute_batch(
        &mut self,
        chunk: &[f32],
        chunk_start: usize,
        first_frame: usize,
        count: usize,
        out_slice: &mut [f32],
    ) -> Result<f32, StftError> {
        let overlap_slice = self.overlap.as_slice();
        let overlap_start = chunk_start - overlap_slice.len();
        let lead_offset = if self.config.center_padding {
            (self.config.window_size / 2) as isize
        } else {
            0
        };

        if self.config.parallel && count >= 4 {
            let engine = &self.engine;
            let window = self.window.coeffs();
            let bin_range = self.bin_range;
            let mel_bank = self.mel_bank.as_ref();
            let hop_size = self.config.hop_size;
            let window_size = self.config.window_size;
            let cancel = &self.cancel;

            return out_slice
                .par_chunks_exact_mut(self.out_bins)
                .with_min_len(4)
                .enumerate()
                .try_fold(
                    || 0.0_f32,
                    |acc_max, (local_idx, out_row)| {
                        if cancel.is_cancelled() {
                            return Err(StftError::Cancelled);
                        }
                        let frame_idx = first_frame + local_idx;
                        let frame_start = (frame_idx * hop_size) as isize - lead_offset;
                        let frame_max = with_thread_arena(engine, |arena| {
                            eval_single_frame(
                                engine,
                                window,
                                bin_range,
                                mel_bank,
                                overlap_slice,
                                overlap_start,
                                chunk,
                                chunk_start,
                                frame_start,
                                window_size,
                                arena,
                                out_row,
                            )
                        })?;
                        Ok(acc_max.max(frame_max))
                    },
                )
                .try_reduce(|| 0.0_f32, |a, b| Ok(a.max(b)));
        }

        let mut max_power = 0.0_f32;
        for local_idx in 0..count {
            if self.cancel.is_cancelled() {
                return Err(StftError::Cancelled);
            }
            let frame_idx = first_frame + local_idx;
            let frame_start = (frame_idx * self.config.hop_size) as isize - lead_offset;
            let row_start = local_idx * self.out_bins;
            let out_row = &mut out_slice[row_start..row_start + self.out_bins];
            let frame_max = eval_single_frame(
                &self.engine,
                self.window.coeffs(),
                self.bin_range,
                self.mel_bank.as_ref(),
                overlap_slice,
                overlap_start,
                chunk,
                chunk_start,
                frame_start,
                self.config.window_size,
                &mut self.scratch,
                out_row,
            )?;
            if frame_max > max_power {
                max_power = frame_max;
            }
        }
        Ok(max_power)
    }
}

#[allow(clippy::too_many_arguments)]
fn eval_single_frame(
    engine: &RealFftEngine,
    window: &[f32],
    bin_range: FrequencyBinRange,
    mel_bank: Option<&SparseMelFilterbank>,
    overlap: &[f32],
    overlap_start: usize,
    chunk: &[f32],
    chunk_start: usize,
    frame_start: isize,
    window_size: usize,
    arena: &mut StftScratchArena,
    out_row: &mut [f32],
) -> Result<f32, StftError> {
    let chunk_start_i = chunk_start as isize;
    let chunk_end_i = (chunk_start + chunk.len()) as isize;
    if frame_start >= chunk_start_i && frame_start + (window_size as isize) <= chunk_end_i {
        let local_start = (frame_start - chunk_start_i) as usize;
        return compute_frame_bins(
            engine,
            window,
            bin_range,
            mel_bank,
            &chunk[local_start..local_start + window_size],
            arena,
            out_row,
        );
    }

    let mut frame_buf = std::mem::take(&mut arena.frame);
    fill_frame_from_overlap_and_chunk(
        overlap,
        overlap_start,
        chunk,
        chunk_start,
        frame_start,
        &mut frame_buf,
    );
    let res = compute_frame_bins(
        engine, window, bin_range, mel_bank, &frame_buf, arena, out_row,
    );
    arena.frame = frame_buf;
    res
}
