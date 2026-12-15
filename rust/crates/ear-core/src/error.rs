use thiserror::Error;

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum EarError {
    #[error("invalid sample rate: {value} Hz")]
    InvalidSampleRate { value: u32 },

    #[error("invalid channel count: {value}")]
    InvalidChannelCount { value: u16 },

    #[error("non-finite value in field '{field}'")]
    NonFiniteValue { field: &'static str },

    #[error("invalid range in field '{field}': {detail}")]
    InvalidRange { field: &'static str, detail: String },

    #[error("buffer length mismatch: expected {expected}, actual {actual}")]
    BufferLengthMismatch { expected: usize, actual: usize },

    #[error("channel {channel} length mismatch: expected {expected}, actual {actual}")]
    ChannelLengthMismatch {
        channel: usize,
        expected: usize,
        actual: usize,
    },

    #[error("channel index {index} out of bounds for {channel_count} channels")]
    ChannelOutOfBounds { index: usize, channel_count: usize },

    #[error("capacity exceeded: requested {requested}, capacity {capacity}")]
    CapacityExceeded { requested: usize, capacity: usize },

    #[error("insufficient samples: requested {requested}, available {available}")]
    InsufficientSamples { requested: usize, available: usize },

    #[error("empty input")]
    EmptyInput,

    #[error("job {job_id} cancelled")]
    Cancelled { job_id: u64 },

    #[error("protocol error: {0}")]
    ProtocolError(String),

    #[error("codec error: {0}")]
    CodecError(String),

    #[error("io error: {0}")]
    IoError(String),
}

pub type EarResult<T> = Result<T, EarError>;

impl From<std::io::Error> for EarError {
    fn from(value: std::io::Error) -> Self {
        Self::IoError(value.to_string())
    }
}
