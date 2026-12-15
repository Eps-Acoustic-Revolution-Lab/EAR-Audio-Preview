use thiserror::Error;

#[derive(Debug, Error)]
pub enum SpatialError {
    #[error("FOA requires exactly 4 input channels, got {0}")]
    InvalidChannelCount(usize),
    #[error("channel buffer lengths do not match")]
    MismatchedLengths,
    #[error("chunk size must be positive")]
    InvalidChunkSize,
}
