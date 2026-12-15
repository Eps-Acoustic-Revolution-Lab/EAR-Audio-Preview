use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use ear_dsp::{DspError, WindowKind, WindowSymmetry};
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error, Clone, PartialEq)]
pub enum StftError {
    #[error("dsp error: {0}")]
    Dsp(#[from] DspError),
    #[error("invalid hop size: {0}")]
    InvalidHopSize(usize),
    #[error("invalid window size (must be even and >= 2): {0}")]
    InvalidWindowSize(usize),
    #[error("invalid frequency range: min={min_hz}, max={max_hz}")]
    InvalidFrequencyRange { min_hz: f64, max_hz: f64 },
    #[error("invalid chunk size: {0}")]
    InvalidChunkSize(usize),
    #[error("stft computation cancelled")]
    Cancelled,
}

#[derive(Debug, Clone, Default)]
pub struct CancelToken {
    flag: Arc<AtomicBool>,
}

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.flag.store(true, Ordering::Release);
    }

    pub fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::Acquire)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub enum StftOutputMode {
    LinearPower,
    LinearDb { floor_db: f32 },
    MelPower { num_filters: usize },
    MelDb { num_filters: usize, floor_db: f32 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FrequencyBinRange {
    pub min_bin: usize,
    pub max_bin: usize,
}

impl FrequencyBinRange {
    pub fn bin_count(&self) -> usize {
        self.max_bin.saturating_sub(self.min_bin)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StftConfig {
    pub window_size: usize,
    pub hop_size: usize,
    pub sample_rate_hz: f64,
    pub window_kind: WindowKind,
    pub window_symmetry: WindowSymmetry,
    pub min_frequency_hz: f64,
    pub max_frequency_hz: f64,
    pub output_mode: StftOutputMode,
    pub center_padding: bool,
    pub chunk_size: usize,
    pub parallel: bool,
}

impl StftConfig {
    pub fn new(window_size: usize, hop_size: usize, sample_rate_hz: f64) -> Self {
        Self {
            window_size,
            hop_size,
            sample_rate_hz,
            window_kind: WindowKind::Hann,
            window_symmetry: WindowSymmetry::Periodic,
            min_frequency_hz: 0.0,
            max_frequency_hz: sample_rate_hz * 0.5,
            output_mode: StftOutputMode::LinearDb { floor_db: -160.0 },
            center_padding: true,
            chunk_size: 32_768,
            parallel: true,
        }
    }

    pub fn validate(&self) -> Result<FrequencyBinRange, StftError> {
        if self.window_size < 2 || !self.window_size.is_multiple_of(2) {
            return Err(StftError::InvalidWindowSize(self.window_size));
        }
        if self.hop_size == 0 {
            return Err(StftError::InvalidHopSize(self.hop_size));
        }
        if !self.sample_rate_hz.is_finite() || self.sample_rate_hz <= 0.0 {
            return Err(StftError::Dsp(DspError::InvalidSampleRate(
                self.sample_rate_hz,
            )));
        }
        if self.chunk_size == 0 {
            return Err(StftError::InvalidChunkSize(self.chunk_size));
        }
        if !self.min_frequency_hz.is_finite()
            || !self.max_frequency_hz.is_finite()
            || self.min_frequency_hz < 0.0
            || self.max_frequency_hz <= self.min_frequency_hz
        {
            return Err(StftError::InvalidFrequencyRange {
                min_hz: self.min_frequency_hz,
                max_hz: self.max_frequency_hz,
            });
        }

        let df = self.sample_rate_hz / (self.window_size as f64);
        let half = self.window_size / 2;
        let min_bin = ((self.min_frequency_hz / df).floor().max(0.0) as usize).min(half);
        let max_bin = ((self.max_frequency_hz / df).floor().max(0.0) as usize).min(half);
        let clamped_max = max_bin.max(min_bin);
        if clamped_max <= min_bin {
            return Err(StftError::InvalidFrequencyRange {
                min_hz: self.min_frequency_hz,
                max_hz: self.max_frequency_hz,
            });
        }
        Ok(FrequencyBinRange {
            min_bin,
            max_bin: clamped_max,
        })
    }

    pub fn output_bins(&self, bin_range: FrequencyBinRange) -> usize {
        match self.output_mode {
            StftOutputMode::LinearPower | StftOutputMode::LinearDb { .. } => bin_range.bin_count(),
            StftOutputMode::MelPower { num_filters }
            | StftOutputMode::MelDb { num_filters, .. } => num_filters,
        }
    }

    pub fn expected_frame_count(&self, total_samples: usize) -> usize {
        if total_samples == 0 || self.hop_size == 0 {
            return 0;
        }
        if self.center_padding {
            total_samples.div_ceil(self.hop_size)
        } else if total_samples < self.window_size {
            0
        } else {
            (total_samples - self.window_size) / self.hop_size + 1
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct StftMemoryStats {
    pub working_buffer_bytes: usize,
    pub output_bytes: usize,
    pub chunks_processed: usize,
    pub frames_emitted: usize,
}

#[derive(Debug, Clone)]
pub struct StftOutput {
    pub frame_count: usize,
    pub bin_count: usize,
    pub min_bin: usize,
    pub max_power: f32,
    pub values: Vec<f32>,
    pub memory_stats: StftMemoryStats,
}

impl StftOutput {
    pub fn frame(&self, index: usize) -> Option<&[f32]> {
        let start = index.checked_mul(self.bin_count)?;
        let end = start.checked_add(self.bin_count)?;
        self.values.get(start..end)
    }
}
