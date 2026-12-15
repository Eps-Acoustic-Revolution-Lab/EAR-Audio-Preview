#![forbid(unsafe_code)]

pub mod arena;
pub mod config;
pub mod streaming;
pub mod whole;

pub use arena::{OverlapTail, StftScratchArena};
pub use config::{
    CancelToken, FrequencyBinRange, StftConfig, StftError, StftMemoryStats, StftOutput,
    StftOutputMode,
};
pub use streaming::ChunkedStftProcessor;
pub use whole::compute_whole_stft;
