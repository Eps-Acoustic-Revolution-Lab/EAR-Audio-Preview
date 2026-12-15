#![forbid(unsafe_code)]
#![deny(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

pub mod error;
pub mod gain;
pub mod transforms;
pub mod wav_writer;

pub use error::ExportError;
pub use gain::{
    apply_gain_chunked_in_place, apply_gain_in_place, resolve_overload, scan_peak, scan_peak_chunk,
    scan_peak_chunked, OverloadPolicy, OverloadResolution, PeakScanResult,
};
pub use transforms::{
    apply_channel_mode_chunk, decode_mid_side_chunk, encode_mid_side_chunk, output_channel_count,
    resolve_export_channel_mode, slice_region, trim_region_bounds, ExportChannelMode,
};
pub use wav_writer::{export_planar_wav_streaming, StreamingWavWriter, WavBitDepth, WavSpec};
