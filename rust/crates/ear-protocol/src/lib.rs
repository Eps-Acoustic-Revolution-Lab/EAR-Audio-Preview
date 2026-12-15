#![forbid(unsafe_code)]

pub mod envelope;
pub mod frame;
pub mod message;
pub mod schema;

pub use envelope::{
    pack_binary_frame, unpack_binary_frame, BinaryPayloadBuilder, BinaryPayloadReader, BinarySlice,
    META_LEN_PREFIX_BYTES,
};
pub use frame::{
    decode_f32_payload, encode_f32_payload, EarbFrame, EarbHeader, FrameFlags, FrameKind,
    EARB_HEADER_SIZE, EARB_MAGIC, EARB_PROTOCOL_VERSION,
};
pub use message::{
    pack_json_frame, unpack_json_frame, ProtocolCommand, ProtocolEvent, RequestEnvelope,
    ResponseEnvelope,
};
pub use schema::{
    AlignmentEstimateSchema, AlignmentRequest, AlignmentResidualSchema, AlignmentResultSchema,
    EngineConfig, FrequencyScale, HarmonicRequest, HarmonicResultHeader, LoudnessRequest,
    LoudnessSummary, SequenceRequest, SequenceResultHeader, StftRequest, StftResultHeader,
    WindowKind,
};
