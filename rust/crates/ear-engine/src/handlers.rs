use std::io::Cursor;
use std::path::Path;

use ear_analysis::{
    compare_residual, estimate_alignment, AlignmentOptions, HarmonicAnalyzer, LoudnessConfig,
    SequenceConfig, SequenceFeatureAnalyzer, StreamingLoudnessAnalyzer,
};
use ear_codecs::probe_file;
use ear_core::CancellationToken;
use ear_export::{export_planar_wav_streaming, OverloadPolicy, WavBitDepth};
use ear_protocol::{
    AlignmentEstimateSchema, AlignmentResidualSchema, AlignmentResultSchema, FrameKind,
    LoudnessSummary,
};
use ear_spatial::{FoaChannelOrder, FoaNormalization, FoaStereoProcessor};

use crate::commands::EngineResponse;

pub fn handle_probe(path: &str) -> Result<(FrameKind, EngineResponse), String> {
    let meta = probe_file(Path::new(path)).map_err(|err| err.to_string())?;
    Ok((
        FrameKind::Config,
        EngineResponse::ProbeReady {
            format: format!("{:?}", meta.format),
            sample_rate: meta.sample_rate,
            channels: meta.channels,
            bit_depth: meta.bit_depth,
            duration_sec: meta.duration_secs,
        },
    ))
}

pub fn handle_sequence(
    token: &CancellationToken,
    pcm: &[f32],
    sample_rate: u32,
    hop_sec: f32,
) -> Result<(FrameKind, EngineResponse), String> {
    let cfg = if hop_sec > 0.0 {
        SequenceConfig::with_hop_sec(sample_rate, hop_sec)
    } else {
        let duration = (pcm.len() as f64) / f64::from(sample_rate.max(1));
        SequenceConfig::for_duration(duration, sample_rate)
    };
    let flag = token.shared_flag();
    let profile =
        SequenceFeatureAnalyzer::analyze_slice(pcm, cfg, &flag).map_err(|err| err.to_string())?;
    Ok((
        FrameKind::SequenceProfile,
        EngineResponse::SequenceReady {
            frame_count: profile.time_sec.len(),
            sample_rate: profile.sample_rate,
            hop_sec: profile.hop_sec,
            f0_hz: profile.f0_hz,
            onset_flux: profile.onset_flux,
        },
    ))
}

pub fn handle_harmonic(
    token: &CancellationToken,
    pcm: &[f32],
    sample_rate: u32,
) -> Result<(FrameKind, EngineResponse), String> {
    let flag = token.shared_flag();
    let profile =
        HarmonicAnalyzer::analyze_slice(pcm, sample_rate, &flag).map_err(|err| err.to_string())?;
    Ok((
        FrameKind::HarmonicProfile,
        EngineResponse::HarmonicReady {
            chroma_frames: profile.chroma_time_sec.len(),
            melody_frames: profile.melody_hz.len(),
            melody_hop_sec: profile.melody_hop_sec,
        },
    ))
}

pub fn handle_loudness(
    token: &CancellationToken,
    channels: &[Vec<f32>],
    sample_rate: u32,
    hop_sec: f64,
) -> Result<(FrameKind, EngineResponse), String> {
    let mut cfg = LoudnessConfig::default_for(sample_rate, channels.len());
    if hop_sec > 0.0 {
        cfg.hop_sec = hop_sec;
    }
    let refs: Vec<&[f32]> = channels.iter().map(Vec::as_slice).collect();
    let flag = token.shared_flag();
    let profile = StreamingLoudnessAnalyzer::analyze_planar(&refs, cfg, &flag)
        .map_err(|err| err.to_string())?;
    Ok((
        FrameKind::LoudnessProfile,
        EngineResponse::LoudnessReady(LoudnessSummary {
            integrated_lufs: profile.integrated_lufs,
            loudness_range_lu: profile.loudness_range_lu,
            max_true_peak_dbtp: profile.max_true_peak_db_tp,
            plr_lu: profile.plr_lu,
            frame_count: profile.time_sec.len(),
            hop_sec: cfg.hop_sec,
        }),
    ))
}

pub fn handle_alignment(
    a_channels: &[Vec<f32>],
    b_channels: &[Vec<f32>],
    sample_rate: u32,
    max_lag_sec: f64,
    gain_match: bool,
) -> Result<(FrameKind, EngineResponse), String> {
    let a_refs: Vec<&[f32]> = a_channels.iter().map(Vec::as_slice).collect();
    let b_refs: Vec<&[f32]> = b_channels.iter().map(Vec::as_slice).collect();
    let options = AlignmentOptions {
        max_lag_seconds: max_lag_sec,
    };
    let est = estimate_alignment(&a_refs, &b_refs, sample_rate, options)
        .map_err(|err| err.to_string())?;
    let res = compare_residual(
        &a_refs,
        &b_refs,
        sample_rate,
        est.offset_samples,
        gain_match,
    )
    .map_err(|err| err.to_string())?;
    Ok((
        FrameKind::AlignmentResult,
        EngineResponse::AlignmentReady(AlignmentResultSchema {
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
        }),
    ))
}

pub fn handle_export_wav(
    channels: &[Vec<f32>],
    sample_rate: u32,
    bit_depth: u16,
    attenuate_overload: bool,
) -> Result<(FrameKind, EngineResponse), String> {
    let depth = WavBitDepth::from_bits(bit_depth).map_err(|err| err.to_string())?;
    let refs: Vec<&[f32]> = channels.iter().map(Vec::as_slice).collect();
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
    let wav_bytes = out.into_inner();
    let byte_len = wav_bytes.len();
    Ok((
        FrameKind::AudioChunk,
        EngineResponse::ExportWavReady {
            byte_len,
            wav_bytes,
        },
    ))
}

pub fn handle_foa_stereo(
    channels: &[Vec<f32>],
    yaw_deg: f64,
    pitch_deg: f64,
    roll_deg: f64,
) -> Result<(FrameKind, EngineResponse), String> {
    if channels.len() != 4 {
        return Err(format!("FOA requires 4 channels, got {}", channels.len()));
    }
    let processor = FoaStereoProcessor::with_rotation(
        FoaChannelOrder::Wyzx,
        FoaNormalization::Sn3d,
        yaw_deg,
        pitch_deg,
        roll_deg,
    );
    let frames = channels[0].len();
    let mut left = vec![0.0_f32; frames];
    let mut right = vec![0.0_f32; frames];
    let input = [
        channels[0].as_slice(),
        channels[1].as_slice(),
        channels[2].as_slice(),
        channels[3].as_slice(),
    ];
    processor
        .process_chunk(&input, &mut left, &mut right)
        .map_err(|err| err.to_string())?;
    Ok((
        FrameKind::AudioChunk,
        EngineResponse::FoaStereoReady { left, right },
    ))
}
