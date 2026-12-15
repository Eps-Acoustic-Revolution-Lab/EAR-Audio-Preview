use thiserror::Error;

#[derive(Debug, Error)]
pub enum CodecError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("unsupported audio format: {0}")]
    UnsupportedFormat(String),
    #[error("invalid header: {0}")]
    InvalidHeader(String),
    #[error("invalid data: {0}")]
    InvalidData(String),
    #[error("unsupported coding: {0}")]
    UnsupportedCoding(String),
    #[error("truncated stream: {0}")]
    TruncatedStream(String),
    #[error("decode failed: {0}")]
    DecodeFailed(String),
    #[error("seek failed: {0}")]
    SeekFailed(String),
    #[error("dimension mismatch: {0}")]
    DimensionMismatch(String),
}
