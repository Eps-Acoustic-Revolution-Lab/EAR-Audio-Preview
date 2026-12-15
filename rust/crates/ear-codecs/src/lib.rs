#![forbid(unsafe_code)]
#![deny(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

pub mod error;
pub mod m4a;
pub mod ogg_opus;
pub mod probe;
pub mod sphere;
pub mod symphonia_stream;

pub use error::CodecError;
pub use m4a::{m4a_presentation, M4aPresentation};
pub use ogg_opus::{
    compute_ogg_page_crc, scan_ogg_opus_single_pass, single_ogg_opus_length, OggOpusLogicalStream,
    OggOpusScanResult, StreamingOpusTrimmer,
};
pub use probe::{probe_bytes, probe_file, AudioFormat, AudioMetadata};
pub use sphere::{parse_sphere_header, SphereHeader, SpherePlanarChunk, SphereStreamDecoder};
pub use symphonia_stream::{PlanarChunk, SymphoniaStreamDecoder};
