use ear_core::JobId;
use ear_protocol::{AlignmentResultSchema, LoudnessSummary};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct StftCacheKey {
    pub cache_key: String,
    pub window_size: usize,
    pub hop_size: usize,
    pub min_freq_millihz: u64,
    pub max_freq_millihz: u64,
    pub mel_bins: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StftTilePayload {
    pub frame_count: usize,
    pub bin_count: usize,
    pub cache_hit: bool,
    pub values: Vec<f32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum EngineRequest {
    ProbeFile {
        path: String,
    },
    ComputeStft {
        cache_key: String,
        path: Option<String>,
        pcm: Option<Vec<f32>>,
        sample_rate: u32,
        window_size: usize,
        hop_size: usize,
        min_freq_hz: f64,
        max_freq_hz: f64,
        mel_bins: usize,
    },
    ComputeSequence {
        pcm: Vec<f32>,
        sample_rate: u32,
        hop_sec: f32,
    },
    ComputeHarmonic {
        pcm: Vec<f32>,
        sample_rate: u32,
    },
    ComputeLoudness {
        channels: Vec<Vec<f32>>,
        sample_rate: u32,
        hop_sec: f64,
    },
    ComputeAlignment {
        a_channels: Vec<Vec<f32>>,
        b_channels: Vec<Vec<f32>>,
        sample_rate: u32,
        max_lag_sec: f64,
        gain_match: bool,
    },
    ExportWav {
        channels: Vec<Vec<f32>>,
        sample_rate: u32,
        bit_depth: u16,
        attenuate_overload: bool,
    },
    RenderFoaStereo {
        channels: Vec<Vec<f32>>,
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
#[serde(tag = "status", rename_all = "snake_case")]
pub enum EngineResponse {
    ProbeReady {
        format: String,
        sample_rate: u32,
        channels: u16,
        bit_depth: Option<u16>,
        duration_sec: Option<f64>,
    },
    StftReady(StftTilePayload),
    SequenceReady {
        frame_count: usize,
        sample_rate: u32,
        hop_sec: f32,
        f0_hz: Vec<f32>,
        onset_flux: Vec<f32>,
    },
    HarmonicReady {
        chroma_frames: usize,
        melody_frames: usize,
        melody_hop_sec: f32,
    },
    LoudnessReady(LoudnessSummary),
    AlignmentReady(AlignmentResultSchema),
    ExportWavReady {
        byte_len: usize,
        wav_bytes: Vec<u8>,
    },
    FoaStereoReady {
        left: Vec<f32>,
        right: Vec<f32>,
    },
    Cancelled {
        target_job_id: JobId,
    },
    ShutdownAck,
    Error {
        message: String,
    },
}
