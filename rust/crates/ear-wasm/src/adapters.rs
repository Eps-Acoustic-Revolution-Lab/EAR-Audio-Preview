use std::io::Cursor;
use std::sync::atomic::AtomicBool;

use ear_analysis::{
    compare_residual, estimate_alignment, HarmonicAnalyzer, LoudnessConfig, SequenceConfig,
    SequenceFeatureAnalyzer, StreamingLoudnessAnalyzer,
};
use ear_core::{ChannelCount, FrameIndex, PlanarAudioChunk, SampleRateHz};
use ear_export::{export_planar_wav_streaming, OverloadPolicy, WavBitDepth};
use ear_protocol::{AlignmentEstimateSchema, AlignmentResidualSchema, AlignmentResultSchema};
use ear_stft::{ChunkedStftProcessor, StftConfig, StftOutput, StftOutputMode};
use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct WasmSequenceOutput {
    pub sample_rate: u32,
    pub hop_sec: f32,
    pub time_sec: Vec<f32>,
    pub f0_hz: Vec<f32>,
    pub f0_confidence: Vec<f32>,
    pub onset_flux: Vec<f32>,
}

#[derive(Debug, Serialize)]
pub struct WasmHarmonicOutput {
    pub chroma: Vec<f32>,
    pub chroma_time_sec: Vec<f32>,
    pub melody_hz: Vec<f32>,
    pub melody_confidence: Vec<f32>,
    pub melody_hop_sec: f32,
}

#[derive(Debug, Serialize)]
pub struct WasmLoudnessOutput {
    pub time_sec: Vec<f32>,
    pub momentary_lufs: Vec<f32>,
    pub short_term_lufs: Vec<f32>,
    pub true_peak_db_tp: Vec<f32>,
    pub integrated_lufs: f64,
    pub loudness_range_lu: f64,
    pub max_true_peak_db_tp: f64,
    pub plr_lu: f64,
}

pub fn build_stft_processor(
    sample_rate: u32,
    window_size: usize,
    hop_size: usize,
    min_freq_hz: f64,
    max_freq_hz: f64,
    mel_bins: usize,
) -> Result<ChunkedStftProcessor, String> {
    let mut cfg = StftConfig::new(window_size, hop_size, f64::from(sample_rate));
    cfg.min_frequency_hz = min_freq_hz;
    cfg.max_frequency_hz = max_freq_hz;
    cfg.parallel = !cfg!(target_arch = "wasm32");
    if mel_bins > 0 {
        cfg.output_mode = StftOutputMode::MelDb {
            num_filters: mel_bins,
            floor_db: -160.0,
        };
    }
    ChunkedStftProcessor::new(cfg).map_err(|err| err.to_string())
}

pub fn run_chunked_stft(
    samples: &[f32],
    sample_rate: u32,
    window_size: usize,
    hop_size: usize,
    min_freq_hz: f64,
    max_freq_hz: f64,
    mel_bins: usize,
) -> Result<StftOutput, String> {
    let mut processor = build_stft_processor(
        sample_rate,
        window_size,
        hop_size,
        min_freq_hz,
        max_freq_hz,
        mel_bins,
    )?;
    processor.reserve_samples(samples.len());
    for chunk in samples.chunks(32_768) {
        processor.push_chunk(chunk).map_err(|err| err.to_string())?;
    }
    processor.finish().map_err(|err| err.to_string())
}

pub fn run_sequence_json(
    samples: &[f32],
    sample_rate: u32,
    hop_sec: f32,
) -> Result<String, String> {
    let config = if hop_sec > 0.0 {
        SequenceConfig::with_hop_sec(sample_rate, hop_sec)
    } else {
        let duration = (samples.len() as f64) / f64::from(sample_rate.max(1));
        SequenceConfig::for_duration(duration, sample_rate)
    };
    let cancel = AtomicBool::new(false);
    let profile = SequenceFeatureAnalyzer::analyze_slice(samples, config, &cancel)
        .map_err(|err| err.to_string())?;
    let payload = WasmSequenceOutput {
        sample_rate: profile.sample_rate,
        hop_sec: profile.hop_sec,
        time_sec: profile.time_sec,
        f0_hz: profile.f0_hz,
        f0_confidence: profile.f0_confidence,
        onset_flux: profile.onset_flux,
    };
    serde_json::to_string(&payload).map_err(|err| err.to_string())
}

pub fn run_harmonic_json(samples: &[f32], sample_rate: u32) -> Result<String, String> {
    let cancel = AtomicBool::new(false);
    let profile = HarmonicAnalyzer::analyze_slice(samples, sample_rate, &cancel)
        .map_err(|e| e.to_string())?;
    let payload = WasmHarmonicOutput {
        chroma: profile.chroma,
        chroma_time_sec: profile.chroma_time_sec,
        melody_hz: profile.melody_hz,
        melody_confidence: profile.melody_confidence,
        melody_hop_sec: profile.melody_hop_sec,
    };
    serde_json::to_string(&payload).map_err(|err| err.to_string())
}

pub fn build_loudness_analyzer(
    sample_rate: u32,
    channels: usize,
    hop_sec: f64,
) -> Result<StreamingLoudnessAnalyzer, String> {
    let mut cfg = LoudnessConfig::default_for(sample_rate, channels);
    if hop_sec > 0.0 {
        cfg.hop_sec = hop_sec;
    }
    StreamingLoudnessAnalyzer::new(cfg).map_err(|err| err.to_string())
}

pub fn push_interleaved_loudness(
    analyzer: &mut StreamingLoudnessAnalyzer,
    interleaved: &[f32],
    sample_rate: u32,
    channels: u16,
) -> Result<(), String> {
    let sr = SampleRateHz::new(sample_rate).map_err(|err| err.to_string())?;
    let ch = ChannelCount::new(channels).map_err(|err| err.to_string())?;
    let planar = PlanarAudioChunk::from_interleaved(sr, ch, interleaved, FrameIndex::ZERO)
        .map_err(|err| err.to_string())?;
    let mut refs = Vec::with_capacity(ch.as_usize());
    for idx in 0..ch.as_usize() {
        refs.push(planar.channel(idx).map_err(|err| err.to_string())?);
    }
    let cancel = AtomicBool::new(false);
    analyzer
        .push_planar_chunk(&refs, &cancel)
        .map_err(|err| err.to_string())
}

pub fn finish_loudness_json(analyzer: StreamingLoudnessAnalyzer) -> Result<String, String> {
    let cancel = AtomicBool::new(false);
    let profile = analyzer.finish(&cancel).map_err(|err| err.to_string())?;
    let payload = WasmLoudnessOutput {
        time_sec: profile.time_sec,
        momentary_lufs: profile.momentary_lufs,
        short_term_lufs: profile.short_term_lufs,
        true_peak_db_tp: profile.true_peak_db_tp,
        integrated_lufs: profile.integrated_lufs,
        loudness_range_lu: profile.loudness_range_lu,
        max_true_peak_db_tp: profile.max_true_peak_db_tp,
        plr_lu: profile.plr_lu,
    };
    serde_json::to_string(&payload).map_err(|err| err.to_string())
}

pub fn run_alignment_json(
    a_mono: &[f32],
    b_mono: &[f32],
    sample_rate: u32,
    max_lag_sec: f64,
    gain_match: bool,
) -> Result<String, String> {
    let options = ear_analysis::AlignmentOptions {
        max_lag_seconds: max_lag_sec,
    };
    let est = estimate_alignment(&[a_mono], &[b_mono], sample_rate, options)
        .map_err(|err| err.to_string())?;
    let res = compare_residual(
        &[a_mono],
        &[b_mono],
        sample_rate,
        est.offset_samples,
        gain_match,
    )
    .map_err(|err| err.to_string())?;
    let schema = AlignmentResultSchema {
        estimate: AlignmentEstimateSchema {
            accepted: est.accepted,
            offset_samples: est.offset_samples as i64,
            polarity: est.polarity,
            confidence: est.confidence,
            reason: est.reason.to_string(),
        },
        residual: AlignmentResidualSchema {
            valid: res.valid,
            gain: res.gain,
            null_depth_db: res.null_depth_db,
            rms_diff: res.rms_diff,
            peak_diff: res.peak_diff,
            overlap_samples: Some(res.overlap_samples),
        },
    };
    serde_json::to_string(&schema).map_err(|err| err.to_string())
}

pub fn run_export_wav_interleaved(
    interleaved: &[f32],
    sample_rate: u32,
    channels: u16,
    bit_depth: u16,
    attenuate_overload: bool,
) -> Result<Vec<u8>, String> {
    let sr = SampleRateHz::new(sample_rate).map_err(|err| err.to_string())?;
    let ch = ChannelCount::new(channels).map_err(|err| err.to_string())?;
    let depth = WavBitDepth::from_bits(bit_depth).map_err(|err| err.to_string())?;
    let planar = PlanarAudioChunk::from_interleaved(sr, ch, interleaved, FrameIndex::ZERO)
        .map_err(|err| err.to_string())?;
    let mut refs = Vec::with_capacity(ch.as_usize());
    for idx in 0..ch.as_usize() {
        refs.push(planar.channel(idx).map_err(|err| err.to_string())?);
    }
    let policy = if attenuate_overload {
        OverloadPolicy::AttenuateToUnity
    } else {
        OverloadPolicy::PromoteFloat32
    };
    let cursor = Cursor::new(Vec::new());
    let exported = export_planar_wav_streaming(cursor, &refs, sample_rate, depth, policy, 8_192)
        .map_err(|err| err.to_string())?;
    let Some((out, _scratch)) = exported else {
        return Err("WAV export cancelled".to_string());
    };
    Ok(out.into_inner())
}

#[cfg(test)]
mod tests {
    use std::f32::consts::TAU;

    use super::*;

    fn sine_wave(freq_hz: f32, sample_rate: u32, len: usize) -> Vec<f32> {
        let sr = sample_rate as f32;
        (0..len)
            .map(|i| 0.5 * (TAU * freq_hz * (i as f32) / sr).sin())
            .collect()
    }

    #[test]
    fn wasm_adapters_run_all_five_pipelines() -> Result<(), String> {
        let sr = 48_000_u32;
        let mono = sine_wave(440.0, sr, 24_000);
        let stft = run_chunked_stft(&mono, sr, 1024, 256, 20.0, 20_000.0, 0)?;
        assert!(stft.frame_count > 0 && stft.bin_count > 0);

        let seq_json = run_sequence_json(&mono, sr, 0.05)?;
        assert!(seq_json.contains("\"f0_hz\""));

        let harm_json = run_harmonic_json(&mono, sr)?;
        assert!(harm_json.contains("\"chroma\""));

        let mut loudness = build_loudness_analyzer(sr, 1, 0.1)?;
        push_interleaved_loudness(&mut loudness, &mono, sr, 1)?;
        let loud_json = finish_loudness_json(loudness)?;
        assert!(loud_json.contains("\"integrated_lufs\""));

        let align_json = run_alignment_json(&mono, &mono, sr, 0.5, true)?;
        assert!(align_json.contains("\"accepted\":true"));

        let wav = run_export_wav_interleaved(&mono, sr, 1, 16, true)?;
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        Ok(())
    }
}
