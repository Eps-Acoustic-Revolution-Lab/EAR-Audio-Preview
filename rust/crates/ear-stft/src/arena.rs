use ear_dsp::{RealFftEngine, RealFftScratch, SparseMelFilterbank};
use rayon::prelude::*;

use crate::config::{FrequencyBinRange, StftError};

pub struct StftScratchArena {
    window_size: usize,
    pub frame: Vec<f32>,
    pub full_power: Vec<f32>,
    pub fft_scratch: RealFftScratch,
}

impl StftScratchArena {
    pub fn new(engine: &RealFftEngine) -> Self {
        let window_size = engine.size();
        Self {
            window_size,
            frame: vec![0.0_f32; window_size],
            full_power: vec![0.0_f32; engine.spectrum_len()],
            fft_scratch: engine.make_scratch(),
        }
    }

    pub fn window_size(&self) -> usize {
        self.window_size
    }

    pub fn heap_bytes(&self) -> usize {
        self.frame.capacity() * std::mem::size_of::<f32>()
            + self.full_power.capacity() * std::mem::size_of::<f32>()
            + self.fft_scratch.heap_bytes()
    }
}

pub struct OverlapTail {
    capacity: usize,
    data: Vec<f32>,
}

impl OverlapTail {
    pub fn new(capacity: usize) -> Self {
        Self {
            capacity,
            data: Vec::with_capacity(capacity),
        }
    }

    pub fn len(&self) -> usize {
        self.data.len()
    }

    pub fn is_empty(&self) -> bool {
        self.data.is_empty()
    }

    pub fn as_slice(&self) -> &[f32] {
        &self.data
    }

    pub fn heap_bytes(&self) -> usize {
        self.data.capacity() * std::mem::size_of::<f32>()
    }

    pub fn clear(&mut self) {
        self.data.clear();
    }

    pub fn update_from_chunk(&mut self, chunk: &[f32]) {
        if self.capacity == 0 || chunk.is_empty() {
            return;
        }
        if chunk.len() >= self.capacity {
            let tail_start = chunk.len() - self.capacity;
            self.data.clear();
            self.data.extend_from_slice(&chunk[tail_start..]);
            return;
        }
        let needed_old = self.capacity - chunk.len();
        if self.data.len() > needed_old {
            let drop_count = self.data.len() - needed_old;
            self.data.drain(..drop_count);
        }
        self.data.extend_from_slice(chunk);
    }
}

pub fn fill_frame_from_whole(pcm: &[f32], start: isize, out_frame: &mut [f32]) {
    let window_size = out_frame.len();
    let pcm_len = pcm.len() as isize;
    let valid_start = (-start).max(0).min(window_size as isize) as usize;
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

pub fn fill_frame_from_overlap_and_chunk(
    overlap: &[f32],
    overlap_start: usize,
    chunk: &[f32],
    chunk_start: usize,
    frame_start: isize,
    out_frame: &mut [f32],
) {
    let window_size = out_frame.len();
    let frame_end = frame_start + window_size as isize;
    let total_end = (chunk_start + chunk.len()) as isize;

    let lead_zeros = (-frame_start).clamp(0, window_size as isize) as usize;
    if lead_zeros > 0 {
        out_frame[..lead_zeros].fill(0.0);
    }

    let valid_end = (total_end - frame_start).clamp(0, window_size as isize) as usize;
    if valid_end < window_size {
        out_frame[valid_end..].fill(0.0);
    }

    let ov_start_i = overlap_start as isize;
    let ch_start_i = chunk_start as isize;

    let ov_from = frame_start.max(ov_start_i);
    let ov_to = frame_end.min(ch_start_i);
    if ov_from < ov_to {
        let dst_off = (ov_from - frame_start) as usize;
        let src_off = (ov_from - ov_start_i) as usize;
        let len = (ov_to - ov_from) as usize;
        out_frame[dst_off..dst_off + len].copy_from_slice(&overlap[src_off..src_off + len]);
    }

    let ch_from = frame_start.max(ch_start_i);
    let ch_to = frame_end.min(total_end);
    if ch_from < ch_to {
        let dst_off = (ch_from - frame_start) as usize;
        let src_off = (ch_from - ch_start_i) as usize;
        let len = (ch_to - ch_from) as usize;
        out_frame[dst_off..dst_off + len].copy_from_slice(&chunk[src_off..src_off + len]);
    }
}

pub fn compute_frame_bins(
    engine: &RealFftEngine,
    window: &[f32],
    bin_range: FrequencyBinRange,
    mel_bank: Option<&SparseMelFilterbank>,
    frame_samples: &[f32],
    arena: &mut StftScratchArena,
    out_row: &mut [f32],
) -> Result<f32, StftError> {
    match mel_bank {
        None => Ok(engine.forward_windowed_power(
            frame_samples,
            window,
            &mut arena.fft_scratch,
            bin_range.min_bin,
            bin_range.max_bin,
            out_row,
        )?),
        Some(bank) => {
            let spectrum =
                engine.forward_windowed_spectrum(frame_samples, window, &mut arena.fft_scratch)?;
            for (dst, bin) in arena.full_power.iter_mut().zip(spectrum.iter()) {
                *dst = bin.re * bin.re + bin.im * bin.im;
            }
            Ok(bank.project_into(&arena.full_power, out_row)?)
        }
    }
}

pub fn convert_power_to_db_in_place(
    values: &mut [f32],
    max_power: f32,
    floor_db: f32,
    parallel: bool,
) {
    let ref_power = max_power.max(f32::EPSILON);
    let inv_max = 1.0_f32 / ref_power;
    if parallel && values.len() >= 32_768 {
        values.par_chunks_mut(16_384).for_each(|slice| {
            convert_slice_power_to_db(slice, inv_max, floor_db);
        });
    } else {
        convert_slice_power_to_db(values, inv_max, floor_db);
    }
}

fn convert_slice_power_to_db(slice: &mut [f32], inv_max: f32, floor_db: f32) {
    for value in slice.iter_mut() {
        let normalized = (*value) * inv_max;
        let db = if normalized > 0.0 {
            10.0_f32 * normalized.log10()
        } else {
            floor_db
        };
        *value = db.max(floor_db);
    }
}
