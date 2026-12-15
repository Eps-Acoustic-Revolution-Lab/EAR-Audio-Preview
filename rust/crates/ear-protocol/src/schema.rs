use ear_core::{ChannelCount, DbFs, SampleRateHz, Seconds};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WindowKind {
    Hann,
    Hamming,
    BlackmanHarris,
    Triangular,
    Kaiser,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FrequencyScale {
    Linear,
    Log,
    Mel,
    Hybrid,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EngineConfig {
    pub sample_rate: SampleRateHz,
    pub channels: ChannelCount,
    pub chunk_frames: usize,
    pub max_threads: usize,
    pub default_window_size: usize,
    pub default_hop_size: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StftRequest {
    pub sample_rate: SampleRateHz,
    pub window_size: usize,
    pub window_type: WindowKind,
    pub hop_size: usize,
    pub min_time: Seconds,
    pub max_time: Seconds,
    pub min_freq_hz: f32,
    pub max_freq_hz: f32,
    pub frequency_scale: FrequencyScale,
    pub mel_bins: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StftResultHeader {
    pub frame_count: usize,
    pub bin_count: usize,
    pub sample_rate: SampleRateHz,
    pub hop_size: usize,
    pub min_freq_hz: f32,
    pub max_freq_hz: f32,
    pub db_floor: DbFs,
    pub db_ceiling: DbFs,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LoudnessRequest {
    pub sample_rate: SampleRateHz,
    pub channels: ChannelCount,
    pub hop_ms: u32,
    pub compute_true_peak: bool,
    pub compute_lra: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LoudnessSummary {
    pub integrated_lufs: f64,
    pub loudness_range_lu: f64,
    pub max_true_peak_dbtp: f64,
    pub plr_lu: f64,
    pub frame_count: usize,
    pub hop_sec: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SequenceRequest {
    pub sample_rate: SampleRateHz,
    pub frame_size: usize,
    pub hop_size: usize,
    pub f0_min_hz: f32,
    pub f0_max_hz: f32,
    pub confidence_threshold: f32,
    pub include_harmonic: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SequenceResultHeader {
    pub frame_count: usize,
    pub sample_rate: SampleRateHz,
    pub hop_sec: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HarmonicRequest {
    pub sample_rate: SampleRateHz,
    pub chroma_bins: usize,
    pub reference_hz: f32,
    pub melody_hop_samples: usize,
    pub min_freq_hz: f32,
    pub max_freq_hz: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HarmonicResultHeader {
    pub chroma_frame_count: usize,
    pub chroma_bins: usize,
    pub melody_frame_count: usize,
    pub melody_hop_sec: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AlignmentRequest {
    pub sample_rate: SampleRateHz,
    pub max_lag_samples: usize,
    pub allow_polarity_inversion: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AlignmentEstimateSchema {
    pub accepted: bool,
    pub offset_samples: i64,
    pub polarity: i8,
    pub confidence: f64,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AlignmentResidualSchema {
    pub valid: bool,
    pub gain: f64,
    pub null_depth_db: Option<f64>,
    pub rms_diff: Option<f64>,
    pub peak_diff: Option<f64>,
    pub overlap_samples: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AlignmentResultSchema {
    pub estimate: AlignmentEstimateSchema,
    pub residual: AlignmentResidualSchema,
}
