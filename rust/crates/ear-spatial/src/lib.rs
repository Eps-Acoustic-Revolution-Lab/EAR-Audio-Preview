#![forbid(unsafe_code)]
#![deny(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

pub mod error;
pub mod foa_math;

pub use error::SpatialError;
pub use foa_math::{
    apply_foa_orientation, canonical_input_map, clamp_pitch_deg, foa_acn_rotation_matrix,
    foa_canonical_taps, foa_orientation_elements, foa_orientation_elements_ypr, foa_stereo_matrix,
    normalization_gains, normalize_roll_deg, normalize_yaw_deg, FoaCanonicalAxis, FoaCanonicalTap,
    FoaChannelOrder, FoaNormalization, FoaStereoProcessor, FOA_CANONICAL_AXES,
    FOA_MONITOR_FADE_SECONDS, FOA_N3D_DIRECTION_SCALE, FOA_PITCH_LIMIT_DEG,
    FOA_STEREO_DIRECTION_GAIN, FOA_STEREO_FLOOR_GAIN, FOA_YAW_LIMIT_DEG,
};
