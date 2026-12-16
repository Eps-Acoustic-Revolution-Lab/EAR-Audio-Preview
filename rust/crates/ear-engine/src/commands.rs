use ear_core::JobId;
use ear_protocol::{AlignmentResultSchema, BinarySlice, FrameFlags, FrameKind, LoudnessSummary};
use serde::{Deserialize, Serialize};

fn default_window_type() -> String {
    "hann".to_string()
}

fn default_window_size_index() -> usize {
    2
}

fn default_frequency_scale() -> String {
    "linear".to_string()
}

fn default_weighting() -> String {
    "none".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct StftCacheKey {
    pub cache_key: String,
    pub sample_rate: u32,
    pub window_size: usize,
    pub window_type: String,
    pub hop_size: usize,
    pub min_time_ms: Option<i64>,
    pub max_time_ms: Option<i64>,
    pub min_freq_millihz: u64,
    pub max_freq_millihz: u64,
    pub mel_bins: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CachedStftTile {
    pub frame_count: usize,
    pub bin_count: usize,
    pub db_values: Vec<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ComparisonJobKind {
    Live,
    Stft,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StftRequestParams {
    #[serde(default)]
    pub cache_key: String,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub pcm: Option<BinarySlice>,
    pub sample_rate: u32,
    pub window_size: usize,
    #[serde(default = "default_window_type")]
    pub window_type: String,
    pub hop_size: usize,
    #[serde(default)]
    pub min_time: Option<f64>,
    #[serde(default)]
    pub max_time: Option<f64>,
    #[serde(default)]
    pub min_freq_hz: f64,
    #[serde(default)]
    pub max_freq_hz: f64,
    #[serde(default)]
    pub mel_bins: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FileStftRequestParams {
    pub path: String,
    #[serde(default = "default_window_type")]
    pub window_type: String,
    #[serde(default)]
    pub window_size: Option<usize>,
    #[serde(default)]
    pub hop_size: Option<usize>,
    #[serde(default = "default_window_size_index")]
    pub window_size_index: usize,
    #[serde(default)]
    pub fft_window_auto: bool,
    #[serde(default)]
    pub high_resolution_spectrogram: bool,
    #[serde(default)]
    pub channel: Option<usize>,
    #[serde(default)]
    pub min_time: Option<f64>,
    #[serde(default)]
    pub max_time: Option<f64>,
    #[serde(default)]
    pub min_freq_hz: f64,
    #[serde(default)]
    pub max_freq_hz: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ComparisonJobRequest {
    pub kind: ComparisonJobKind,
    pub left: BinarySlice,
    #[serde(default)]
    pub right: Option<BinarySlice>,
    pub sample_rate: u32,
    #[serde(default)]
    pub origin: f64,
    #[serde(default)]
    pub duration: Option<f64>,
    pub time: f64,
    #[serde(default)]
    pub end: Option<f64>,
    #[serde(default)]
    pub columns: Option<usize>,
    #[serde(default)]
    pub hop_ms: Option<f64>,
    pub window_ms: f64,
    #[serde(default = "default_window_type")]
    pub window_type: String,
    #[serde(default = "default_frequency_scale")]
    pub frequency_scale: String,
    #[serde(default)]
    pub hybrid_ratio: Option<f64>,
    pub min_hz: f64,
    pub max_hz: f64,
    pub bins: usize,
    #[serde(default)]
    pub tilt_db_per_oct: f64,
    #[serde(default = "default_weighting")]
    pub weighting: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum EngineRequest {
    ProbeFile {
        path: String,
    },
    ComputeStft(StftRequestParams),
    ComputeFileStft(FileStftRequestParams),
    ComputeSequence {
        pcm: BinarySlice,
        sample_rate: u32,
        #[serde(default)]
        hop_sec: f32,
        #[serde(default)]
        include_harmonic: bool,
    },
    ComputeHarmonic {
        pcm: BinarySlice,
        sample_rate: u32,
    },
    ComputeComparisonJob(ComparisonJobRequest),
    ComputeLoudness {
        channels: Vec<BinarySlice>,
        sample_rate: u32,
        #[serde(default)]
        hop_sec: f64,
    },
    ComputeAlignment {
        a_channels: Vec<BinarySlice>,
        b_channels: Vec<BinarySlice>,
        sample_rate: u32,
        max_lag_sec: f64,
        gain_match: bool,
    },
    ExportWav {
        channels: Vec<BinarySlice>,
        sample_rate: u32,
        bit_depth: u16,
        attenuate_overload: bool,
    },
    RenderFoaStereo {
        channels: Vec<BinarySlice>,
        yaw_deg: f64,
        pitch_deg: f64,
        roll_deg: f64,
    },
    CancelJob {
        target_job_id: JobId,
    },
    Shutdown,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HarmonicMeta {
    pub chroma_frames: usize,
    pub chroma_hop_sec: f32,
    pub melody_frames: usize,
    pub melody_hop_sec: f32,
    pub key: String,
    pub scale: String,
    pub key_strength: f32,
    pub chroma: BinarySlice,
    pub chroma_time_sec: BinarySlice,
    pub melody_hz: BinarySlice,
    pub melody_confidence: BinarySlice,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum EngineResponse {
    ProbeReady {
        format: String,
        sample_rate: u32,
        channels: u16,
        bit_depth: Option<u16>,
        duration_sec: Option<f64>,
    },
    StftReady {
        frame_count: usize,
        bin_count: usize,
        cache_hit: bool,
        db_values: BinarySlice,
    },
    FileStftReady {
        sample_rate: u32,
        total_samples: usize,
        channel_count: usize,
        window_size: usize,
        hop_size: usize,
        frame_count: usize,
        bin_count: usize,
        channels: Vec<BinarySlice>,
    },
    SequenceReady {
        frame_count: usize,
        sample_rate: u32,
        hop_sec: f32,
        f0_min_hz: f32,
        f0_max_hz: f32,
        time_sec: BinarySlice,
        f0_hz: BinarySlice,
        f0_confidence: BinarySlice,
        onset_strength: BinarySlice,
        #[serde(skip_serializing_if = "Option::is_none")]
        harmonic: Option<HarmonicMeta>,
    },
    HarmonicReady(HarmonicMeta),
    ComparisonLiveReady {
        bins: usize,
        polar_points: usize,
        broadband_rho: f64,
        db: BinarySlice,
        rho: BinarySlice,
        polar_l: BinarySlice,
        polar_r: BinarySlice,
    },
    ComparisonStftReady {
        columns: usize,
        bins: usize,
        start: f64,
        end: f64,
        values: BinarySlice,
    },
    LoudnessReady {
        #[serde(flatten)]
        summary: LoudnessSummary,
        time_sec: BinarySlice,
        momentary_lufs: BinarySlice,
        short_term_lufs: BinarySlice,
        true_peak_dbtp: BinarySlice,
    },
    AlignmentReady(AlignmentResultSchema),
    ExportWavReady {
        byte_len: usize,
        wav_bytes: BinarySlice,
    },
    FoaStereoReady {
        frame_count: usize,
        left: BinarySlice,
        right: BinarySlice,
    },
    Cancelled {
        target_job_id: JobId,
    },
    ShutdownAck,
    Error {
        message: String,
    },
}

#[derive(Debug, Clone)]
pub struct EncodedResponse {
    pub kind: FrameKind,
    pub flags: FrameFlags,
    pub meta: EngineResponse,
    pub binary: Vec<u8>,
}

impl EncodedResponse {
    pub fn ok(kind: FrameKind, meta: EngineResponse, binary: Vec<u8>, has_f32: bool) -> Self {
        let mut flags = FrameFlags::FINAL_CHUNK.with(FrameFlags::BINARY_ENVELOPE);
        if has_f32 {
            flags = flags.with(FrameFlags::LITTLE_ENDIAN_F32);
        }
        Self {
            kind,
            flags,
            meta,
            binary,
        }
    }

    pub fn error(message: impl Into<String>) -> Self {
        Self {
            kind: FrameKind::Error,
            flags: FrameFlags::FINAL_CHUNK.with(FrameFlags::BINARY_ENVELOPE),
            meta: EngineResponse::Error {
                message: message.into(),
            },
            binary: Vec::new(),
        }
    }
}
