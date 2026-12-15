use thiserror::Error;

#[derive(Debug, Error, Clone, PartialEq)]
pub enum DspError {
    #[error("invalid window or fft size: {0}")]
    InvalidWindowSize(usize),
    #[error("invalid sample rate: {0}")]
    InvalidSampleRate(f64),
    #[error("buffer length mismatch: expected {expected}, actual {actual}")]
    InvalidLength { expected: usize, actual: usize },
    #[error("invalid parameter: {0}")]
    InvalidParameter(&'static str),
    #[error("fft processing error: {0}")]
    FftFailed(String),
    #[error("eq preset parse error: {0}")]
    PresetParse(String),
}
