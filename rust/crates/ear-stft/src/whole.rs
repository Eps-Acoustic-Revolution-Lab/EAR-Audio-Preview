use ear_dsp::{RealFftEngine, SparseMelFilterbank, WindowLut};

use crate::arena::{
    compute_frame_bins, convert_power_to_db_in_place, fill_frame_from_whole, StftScratchArena,
};
use crate::config::{StftConfig, StftError, StftMemoryStats, StftOutput, StftOutputMode};

pub fn compute_whole_stft(pcm: &[f32], config: &StftConfig) -> Result<StftOutput, StftError> {
    let bin_range = config.validate()?;
    let engine = RealFftEngine::new(config.window_size)?;
    let window = WindowLut::new(
        config.window_size,
        config.window_kind,
        config.window_symmetry,
    )?;
    let mel_bank = build_optional_mel(config)?;
    let out_bins = config.output_bins(bin_range);
    let frame_count = config.expected_frame_count(pcm.len());

    let mut values = vec![0.0_f32; frame_count * out_bins];
    let mut arena = StftScratchArena::new(&engine);
    let lead_offset = if config.center_padding {
        (config.window_size / 2) as isize
    } else {
        0
    };

    let mut max_power = f32::EPSILON;
    for frame_idx in 0..frame_count {
        let start = (frame_idx * config.hop_size) as isize - lead_offset;
        let row_start = frame_idx * out_bins;
        let out_row = &mut values[row_start..row_start + out_bins];

        let frame_max = if start >= 0 && (start as usize + config.window_size) <= pcm.len() {
            let s = start as usize;
            compute_frame_bins(
                &engine,
                window.coeffs(),
                bin_range,
                mel_bank.as_ref(),
                &pcm[s..s + config.window_size],
                &mut arena,
                out_row,
            )?
        } else {
            fill_frame_from_whole(pcm, start, &mut arena.frame);
            let tmp_arena = std::mem::take(&mut arena.frame);
            let res = compute_frame_bins(
                &engine,
                window.coeffs(),
                bin_range,
                mel_bank.as_ref(),
                &tmp_arena,
                &mut arena,
                out_row,
            );
            arena.frame = tmp_arena;
            res?
        };

        if frame_max > max_power {
            max_power = frame_max;
        }
    }

    match config.output_mode {
        StftOutputMode::LinearDb { floor_db } | StftOutputMode::MelDb { floor_db, .. } => {
            convert_power_to_db_in_place(&mut values, max_power, floor_db, false);
        }
        StftOutputMode::LinearPower | StftOutputMode::MelPower { .. } => {}
    }

    let output_bytes = values.capacity() * std::mem::size_of::<f32>();
    let pcm_bytes = std::mem::size_of_val(pcm);
    let working_buffer_bytes = pcm_bytes + arena.heap_bytes();

    Ok(StftOutput {
        frame_count,
        bin_count: out_bins,
        min_bin: bin_range.min_bin,
        max_power,
        values,
        memory_stats: StftMemoryStats {
            working_buffer_bytes,
            output_bytes,
            chunks_processed: 1,
            frames_emitted: frame_count,
        },
    })
}

pub(crate) fn build_optional_mel(
    config: &StftConfig,
) -> Result<Option<SparseMelFilterbank>, StftError> {
    match config.output_mode {
        StftOutputMode::MelPower { num_filters } | StftOutputMode::MelDb { num_filters, .. } => {
            Ok(Some(SparseMelFilterbank::new(
                num_filters,
                config.window_size,
                config.sample_rate_hz,
                config.min_frequency_hz,
                config.max_frequency_hz,
            )?))
        }
        StftOutputMode::LinearPower | StftOutputMode::LinearDb { .. } => Ok(None),
    }
}
