use thiserror::Error;

#[derive(Debug, Error)]
pub enum ExportError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("cannot export non-finite audio samples")]
    NonFiniteSample,
    #[error("invalid audio layout: {0}")]
    InvalidLayout(String),
    #[error("invalid export region: {0}")]
    InvalidRegion(String),
    #[error("mix exceeds 0 dBFS with peak {peak}")]
    OverloadRequiresAction { peak: f32 },
    #[error("unsupported WAV bit depth: {0}")]
    UnsupportedBitDepth(u16),
    #[error("WAV payload exceeds 4 GiB RIFF limit")]
    RiffSizeOverflow,
}
