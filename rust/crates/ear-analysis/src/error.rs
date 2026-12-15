use thiserror::Error;

#[derive(Debug, Error, Clone, PartialEq)]
pub enum AnalysisError {
    #[error("invalid sample rate: {rate}")]
    InvalidSampleRate { rate: u32 },
    #[error("invalid channel count: {channels}")]
    InvalidChannelCount { channels: usize },
    #[error("invalid parameter: {name}")]
    InvalidParameter { name: &'static str },
    #[error("channel length mismatch")]
    ChannelLengthMismatch,
    #[error("non-finite audio sample detected")]
    NonFiniteSample,
    #[error("analysis cancelled")]
    Cancelled,
    #[error("fft computation failed")]
    FftFailure,
    #[error("loudness engine error: {0}")]
    LoudnessBackend(String),
}

pub type AnalysisResult<T> = Result<T, AnalysisError>;
