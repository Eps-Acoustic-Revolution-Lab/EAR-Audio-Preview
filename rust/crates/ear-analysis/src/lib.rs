#![forbid(unsafe_code)]

pub mod alignment;
pub mod chunk_framer;
pub mod equal_loudness;
pub mod error;
pub mod harmonic_hpcp;
pub mod loudness_r128;
pub mod onset_flux;
pub mod pitch_melodia;
pub mod sequence;
pub mod yin_fft;

pub use alignment::{
    compare_residual, estimate_alignment, AlignmentEstimate, AlignmentOptions, AlignmentResidual,
};
pub use chunk_framer::{process_slice_in_chunks, ChunkFramer, FramingMode, DEFAULT_CHUNK_SIZE};
pub use equal_loudness::EqualLoudnessFilter;
pub use error::{AnalysisError, AnalysisResult};
pub use harmonic_hpcp::{
    compute_hpcp_frame, extract_spectral_peaks, HpcpAnalyzer, HpcpConfig, HpcpResult, SpectralPeak,
    SpectralPeakConfig, HPCP_BINS, HPCP_FRAME_SIZE, HPCP_REFERENCE_HZ,
};
pub use loudness_r128::{
    measure_true_peak_window, LoudnessConfig, LoudnessProfile, StreamingLoudnessAnalyzer,
    TruePeakBlockCache, TruePeakWindowResult,
};
pub use onset_flux::OnsetFlux;
pub use pitch_melodia::{
    HarmonicAnalyzer, HarmonicProfile, MelodiaConfig, MelodyResult, PredominantPitchTracker,
    MELODIA_FRAME_SIZE, MELODIA_HOP_SIZE, SALIENCE_BINS,
};
pub use sequence::{
    compute_adaptive_sequence_hop_sec, SequenceConfig, SequenceFeatureAnalyzer,
    SequenceFeatureProfile, SEQUENCE_F0_CONFIDENCE_THRESHOLD, SEQUENCE_F0_MAX_HZ,
    SEQUENCE_F0_MIN_HZ, SEQUENCE_FRAME_SIZE,
};
pub use yin_fft::{build_hann_window, PitchEstimate, PitchYinFft, PitchYinFftConfig};
