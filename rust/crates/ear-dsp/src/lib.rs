#![forbid(unsafe_code)]

pub mod biquad;
pub mod eq_preset;
pub mod error;
pub mod fft;
pub mod interpolation;
pub mod mel;
pub mod waveform_lod;
pub mod weighting;
pub mod window;

pub use biquad::{
    band_frequency_response_db, compute_listen_match_db, total_eq_response_db, BiquadCoeffs,
    BiquadState, EqFilterBand, EqFilterType, LISTEN_MATCH_CLAMP_DB,
};
pub use eq_preset::{parse_eq_preset, sanitize_preset_file_name, EqPreset};
pub use error::DspError;
pub use fft::{
    Complex32, Complex64, RealFftCache, RealFftEngine, RealFftEngine64, RealFftScratch,
    RealFftScratch64,
};
pub use interpolation::{quintic_bspline_smooth, quintic_bspline_smooth_into, ModifiedAkima};
pub use mel::{hz_to_mel, mel_to_hz, SparseMelBand, SparseMelFilterbank};
pub use waveform_lod::{LodPeak, StreamingWaveformLodBuilder, WaveformLodPyramid};
pub use weighting::{
    a_weighting_approx_db, a_weighting_db, k_weighting_analog_db, k_weighting_biquads,
    k_weighting_magnitude_db, weighting_db, weighting_gain_linear, WeightingKind,
};
pub use window::{WindowKind, WindowLut, WindowSymmetry};
