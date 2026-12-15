#![forbid(unsafe_code)]

pub mod frame;
pub mod message;
pub mod schema;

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
