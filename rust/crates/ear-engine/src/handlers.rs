use std::io::Cursor;
use std::path::Path;

use ear_analysis::{
    compare_residual, estimate_alignment, AlignmentOptions, HarmonicAnalyzer, HarmonicProfile,
    LoudnessConfig, SequenceConfig, SequenceFeatureAnalyzer, StreamingLoudnessAnalyzer, HPCP_BINS,
    MELODIA_HOP_SIZE, SEQUENCE_F0_MAX_HZ, SEQUENCE_F0_MIN_HZ,
};
use ear_codecs::probe_file;
use ear_core::CancellationToken;
use ear_export::{export_planar_wav_streaming, OverloadPolicy, WavBitDepth};
use ear_protocol::{
    AlignmentEstimateSchema, AlignmentResidualSchema, AlignmentResultSchema, BinaryPayloadBuilder,
    BinaryPayloadReader, BinarySlice, FrameKind, LoudnessSummary,
};
use ear_spatial::{FoaChannelOrder, FoaNormalization, FoaStereoProcessor};

use crate::commands::{EncodedResponse, EngineResponse, HarmonicMeta};
use crate::stft_handler::validate_finite_slice;

const HARMONIC_MAX_DURATION_SEC: f64 = 300.0;
const KEY_NAMES: [&str; 12] = [
    "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
];
const MAJOR_PROFILE: [f64; 12] = [
    6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
const MINOR_PROFILE: [f64; 12] = [
    6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];

fn decode_channel_vecs(
    slices: &[BinarySlice],
    binary: &[u8],
    label: &str,
) -> Result<Vec<Vec<f32>>, String> {
    if slices.is_empty() {
        return Err(format!("{label} requires at least one channel"));
    }
    let reader = BinaryPayloadReader::new(binary);
    let mut channels = Vec::with_capacity(slices.len());
    for (idx, &slice) in slices.iter().enumerate() {
        let ch = reader.read_f32_vec(slice).map_err(|err| err.to_string())?;
        validate_finite_slice(&ch, &format!("{label}[{idx}]"))?;
        channels.push(ch);
    }
    Ok(channels)
}

pub fn handle_probe(path: &str) -> Result<EncodedResponse, String> {
    if path.is_empty() {
        return Err("probe_file requires a non-empty path".to_string());
    }
    let meta = probe_file(Path::new(path)).map_err(|err| err.to_string())?;
    Ok(EncodedResponse::ok(
        FrameKind::Config,
        EngineResponse::ProbeReady {
            format: format!("{:?}", meta.format),
            sample_rate: meta.sample_rate,
            channels: meta.channels,
            bit_depth: meta.bit_depth,
            duration_sec: meta.duration_secs,
        },
        Vec::new(),
        false,
    ))
}

pub fn handle_sequence(
    token: &CancellationToken,
    pcm_slice: BinarySlice,
    sample_rate: u32,
    hop_sec: f32,
    include_harmonic: bool,
    binary: &[u8],
) -> Result<EncodedResponse, String> {
    token.check().map_err(|err| err.to_string())?;
    if sample_rate == 0 {
        return Err("sample_rate must be > 0".to_string());
    }
    if !hop_sec.is_finite() {
        return Err("hop_sec must be finite".to_string());
    }
    let reader = BinaryPayloadReader::new(binary);
    let pcm = reader
        .read_f32_vec(pcm_slice)
        .map_err(|err| err.to_string())?;
    validate_finite_slice(&pcm, "sequence pcm")?;

    let cfg = if hop_sec > 0.0 {
        SequenceConfig::with_hop_sec(sample_rate, hop_sec)
    } else {
        let duration = (pcm.len() as f64) / f64::from(sample_rate);
        SequenceConfig::for_duration(duration, sample_rate)
    };
    let flag = token.shared_flag();
    let profile =
        SequenceFeatureAnalyzer::analyze_slice(&pcm, cfg, &flag).map_err(|err| err.to_string())?;

    let harmonic_profile = if include_harmonic {
        Some(compute_harmonic_checked(&pcm, sample_rate, token)?)
    } else {
        None
    };

    let mut builder = BinaryPayloadBuilder::with_capacity(profile.time_sec.len() * 16);
    let time_sec = builder.push_f32_slice(&profile.time_sec);
    let f0_hz = builder.push_f32_slice(&profile.f0_hz);
    let f0_confidence = builder.push_f32_slice(&profile.f0_confidence);
    let onset_strength = builder.push_f32_slice(&profile.onset_flux);
    let harmonic = harmonic_profile
        .as_ref()
        .map(|h| pack_harmonic_meta(h, sample_rate, &mut builder));

    Ok(EncodedResponse::ok(
        FrameKind::SequenceProfile,
        EngineResponse::SequenceReady {
            frame_count: profile.time_sec.len(),
            sample_rate: profile.sample_rate,
            hop_sec: profile.hop_sec,
            f0_min_hz: SEQUENCE_F0_MIN_HZ,
            f0_max_hz: SEQUENCE_F0_MAX_HZ,
            time_sec,
            f0_hz,
            f0_confidence,
            onset_strength,
            harmonic,
        },
        builder.into_bytes(),
        true,
    ))
}

pub fn handle_harmonic(
    token: &CancellationToken,
    pcm_slice: BinarySlice,
    sample_rate: u32,
    binary: &[u8],
) -> Result<EncodedResponse, String> {
    token.check().map_err(|err| err.to_string())?;
    let reader = BinaryPayloadReader::new(binary);
    let pcm = reader
        .read_f32_vec(pcm_slice)
        .map_err(|err| err.to_string())?;
    validate_finite_slice(&pcm, "harmonic pcm")?;
    let profile = compute_harmonic_checked(&pcm, sample_rate, token)?;
    let mut builder = BinaryPayloadBuilder::new();
    let meta = pack_harmonic_meta(&profile, sample_rate, &mut builder);
    Ok(EncodedResponse::ok(
        FrameKind::HarmonicProfile,
        EngineResponse::HarmonicReady(meta),
        builder.into_bytes(),
        true,
    ))
}

fn compute_harmonic_checked(
    pcm: &[f32],
    sample_rate: u32,
    token: &CancellationToken,
) -> Result<HarmonicProfile, String> {
    if !matches!(sample_rate, 8_000 | 32_000 | 44_100 | 48_000) {
        return Err("Harmonic analysis supports 8, 32, 44.1 and 48 kHz audio.".to_string());
    }
    let duration = (pcm.len() as f64) / f64::from(sample_rate);
    if !duration.is_finite() || !(0.1..=HARMONIC_MAX_DURATION_SEC).contains(&duration) {
        return Err(
            "Harmonic analysis supports clips from 0.1 seconds up to 5 minutes.".to_string(),
        );
    }
    let peak = pcm.iter().fold(0.0_f32, |acc, &s| acc.max(s.abs()));
    if peak == 0.0 {
        let hop = ((0.05_f64 * f64::from(sample_rate)).round() as usize).max(1);
        let chroma_frames = pcm.len().div_ceil(hop);
        let chroma_time_sec = (0..chroma_frames)
            .map(|i| ((i * hop) as f32) / (sample_rate as f32))
            .collect();
        let melody_frames = pcm.len().div_ceil(MELODIA_HOP_SIZE) + 1;
        return Ok(HarmonicProfile {
            chroma: vec![0.0_f32; chroma_frames * HPCP_BINS],
            chroma_time_sec,
            melody_hz: vec![f32::NAN; melody_frames],
            melody_confidence: vec![0.0_f32; melody_frames],
            melody_hop_sec: (MELODIA_HOP_SIZE as f32) / (sample_rate as f32),
        });
    }
    let flag = token.shared_flag();
    HarmonicAnalyzer::analyze_slice(pcm, sample_rate, &flag).map_err(|err| err.to_string())
}

fn pack_harmonic_meta(
    profile: &HarmonicProfile,
    sample_rate: u32,
    builder: &mut BinaryPayloadBuilder,
) -> HarmonicMeta {
    let hop = ((0.05_f64 * f64::from(sample_rate)).round() as usize).max(1);
    let chroma_hop_sec = (hop as f32) / (sample_rate as f32);
    let (key, scale, key_strength) = estimate_key_from_chroma(&profile.chroma);
    let chroma = builder.push_f32_slice(&profile.chroma);
    let chroma_time_sec = builder.push_f32_slice(&profile.chroma_time_sec);
    let melody_hz = builder.push_f32_slice(&profile.melody_hz);
    let melody_confidence = builder.push_f32_slice(&profile.melody_confidence);
    HarmonicMeta {
        chroma_frames: profile.chroma_time_sec.len(),
        chroma_hop_sec,
        melody_frames: profile.melody_hz.len(),
        melody_hop_sec: profile.melody_hop_sec,
        key,
        scale,
        key_strength,
        chroma,
        chroma_time_sec,
        melody_hz,
        melody_confidence,
    }
}

fn estimate_key_from_chroma(chroma: &[f32]) -> (String, String, f32) {
    let frames = chroma.len() / HPCP_BINS;
    if frames == 0 {
        return (String::new(), String::new(), 0.0);
    }
    let mut mean = [0.0_f64; HPCP_BINS];
    let (frames_chunks, _) = chroma.as_chunks::<HPCP_BINS>();
    for frame in frames_chunks {
        for (dst, &v) in mean.iter_mut().zip(frame.iter()) {
            if v.is_finite() {
                *dst += f64::from(v);
            }
        }
    }
    let total: f64 = mean.iter().sum();
    if total <= 1e-9 {
        return (String::new(), String::new(), 0.0);
    }

    let mut best_key = 0_usize;
    let mut best_major = true;
    let mut best_corr = f64::NEG_INFINITY;
    for tonic in 0..HPCP_BINS {
        let maj = pearson_rotated(&mean, &MAJOR_PROFILE, tonic);
        if maj > best_corr {
            best_corr = maj;
            best_key = tonic;
            best_major = true;
        }
        let min = pearson_rotated(&mean, &MINOR_PROFILE, tonic);
        if min > best_corr {
            best_corr = min;
            best_key = tonic;
            best_major = false;
        }
    }
    let strength = best_corr.clamp(0.0, 1.0) as f32;
    let scale = if best_major { "major" } else { "minor" };
    (KEY_NAMES[best_key].to_string(), scale.to_string(), strength)
}

fn pearson_rotated(chroma: &[f64; 12], template: &[f64; 12], tonic: usize) -> f64 {
    let mean_c = chroma.iter().sum::<f64>() / 12.0;
    let mean_t = template.iter().sum::<f64>() / 12.0;
    let mut num = 0.0_f64;
    let mut den_c = 0.0_f64;
    let mut den_t = 0.0_f64;
    for step in 0..12 {
        let dc = chroma[(tonic + step) % 12] - mean_c;
        let dt = template[step] - mean_t;
        num += dc * dt;
        den_c += dc * dc;
        den_t += dt * dt;
    }
    let denom = (den_c * den_t).sqrt();
    if denom > 1e-12 {
        num / denom
    } else {
        0.0
    }
}

pub fn handle_loudness(
    token: &CancellationToken,
    channel_slices: &[BinarySlice],
    sample_rate: u32,
    hop_sec: f64,
    binary: &[u8],
) -> Result<EncodedResponse, String> {
    token.check().map_err(|err| err.to_string())?;
    if sample_rate == 0 {
        return Err("sample_rate must be > 0".to_string());
    }
    if !hop_sec.is_finite() {
        return Err("hop_sec must be finite".to_string());
    }
    let channels = decode_channel_vecs(channel_slices, binary, "loudness channels")?;
    let mut cfg = LoudnessConfig::default_for(sample_rate, channels.len());
    if hop_sec > 0.0 {
        cfg.hop_sec = hop_sec;
    }
    let refs: Vec<&[f32]> = channels.iter().map(Vec::as_slice).collect();
    let flag = token.shared_flag();
    let profile = StreamingLoudnessAnalyzer::analyze_planar(&refs, cfg, &flag)
        .map_err(|err| err.to_string())?;
    let mut builder = BinaryPayloadBuilder::with_capacity(profile.time_sec.len() * 16);
    let time_sec = builder.push_f32_slice(&profile.time_sec);
    let momentary_lufs = builder.push_f32_slice(&profile.momentary_lufs);
    let short_term_lufs = builder.push_f32_slice(&profile.short_term_lufs);
    let true_peak_dbtp = builder.push_f32_slice(&profile.true_peak_db_tp);
    Ok(EncodedResponse::ok(
        FrameKind::LoudnessProfile,
        EngineResponse::LoudnessReady {
            summary: LoudnessSummary {
                integrated_lufs: sanitize_json_f64(profile.integrated_lufs, -120.0),
                loudness_range_lu: sanitize_json_f64(profile.loudness_range_lu, 0.0),
                max_true_peak_dbtp: sanitize_json_f64(profile.max_true_peak_db_tp, -120.0),
                plr_lu: sanitize_json_f64(profile.plr_lu, 0.0),
                frame_count: profile.time_sec.len(),
                hop_sec: cfg.hop_sec,
            },
            time_sec,
            momentary_lufs,
            short_term_lufs,
            true_peak_dbtp,
        },
        builder.into_bytes(),
        true,
    ))
}

fn sanitize_json_f64(value: f64, fallback: f64) -> f64 {
    if value.is_finite() {
        value
    } else {
        fallback
    }
}

pub fn handle_alignment(
    a_slices: &[BinarySlice],
    b_slices: &[BinarySlice],
    sample_rate: u32,
    max_lag_sec: f64,
    gain_match: bool,
    binary: &[u8],
) -> Result<EncodedResponse, String> {
    if sample_rate == 0 {
        return Err("sample_rate must be > 0".to_string());
    }
    if !max_lag_sec.is_finite() || max_lag_sec < 0.0 {
        return Err("max_lag_sec must be finite and >= 0".to_string());
    }
    let a_channels = decode_channel_vecs(a_slices, binary, "alignment a_channels")?;
    let b_channels = decode_channel_vecs(b_slices, binary, "alignment b_channels")?;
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
    Ok(EncodedResponse::ok(
        FrameKind::AlignmentResult,
        EngineResponse::AlignmentReady(AlignmentResultSchema {
            estimate: AlignmentEstimateSchema {
                accepted: est.accepted,
                offset_samples: est.offset_samples as i64,
                polarity: est.polarity,
                confidence: sanitize_json_f64(est.confidence, 0.0),
                reason: est.reason.to_string(),
            },
            residual: AlignmentResidualSchema {
                valid: res.valid,
                gain: sanitize_json_f64(res.gain, 1.0),
                null_depth_db: res.null_depth_db.filter(|v| v.is_finite()),
                rms_diff: res.rms_diff.filter(|v| v.is_finite()),
                peak_diff: res.peak_diff.filter(|v| v.is_finite()),
                overlap_samples: Some(res.overlap_samples),
            },
        }),
        Vec::new(),
        false,
    ))
}

pub fn handle_export_wav(
    channel_slices: &[BinarySlice],
    sample_rate: u32,
    bit_depth: u16,
    attenuate_overload: bool,
    binary: &[u8],
) -> Result<EncodedResponse, String> {
    if sample_rate == 0 {
        return Err("sample_rate must be > 0".to_string());
    }
    let channels = decode_channel_vecs(channel_slices, binary, "export_wav channels")?;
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
    let wav_data = out.into_inner();
    let byte_len = wav_data.len();
    let mut builder = BinaryPayloadBuilder::with_capacity(byte_len);
    let wav_bytes = builder.push_bytes(&wav_data);
    Ok(EncodedResponse::ok(
        FrameKind::AudioChunk,
        EngineResponse::ExportWavReady {
            byte_len,
            wav_bytes,
        },
        builder.into_bytes(),
        false,
    ))
}

pub fn handle_foa_stereo(
    channel_slices: &[BinarySlice],
    yaw_deg: f64,
    pitch_deg: f64,
    roll_deg: f64,
    binary: &[u8],
) -> Result<EncodedResponse, String> {
    if !yaw_deg.is_finite() || !pitch_deg.is_finite() || !roll_deg.is_finite() {
        return Err("FOA orientation angles must be finite".to_string());
    }
    let channels = decode_channel_vecs(channel_slices, binary, "foa channels")?;
    if channels.len() != 4 {
        return Err(format!("FOA requires 4 channels, got {}", channels.len()));
    }
    let frames = channels[0].len();
    if channels.iter().any(|ch| ch.len() != frames) {
        return Err("FOA channels must have equal length".to_string());
    }
    let processor = FoaStereoProcessor::with_rotation(
        FoaChannelOrder::Wyzx,
        FoaNormalization::Sn3d,
        yaw_deg,
        pitch_deg,
        roll_deg,
    );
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
    let mut builder = BinaryPayloadBuilder::with_capacity(frames * 8);
    let left_slice = builder.push_f32_slice(&left);
    let right_slice = builder.push_f32_slice(&right);
    Ok(EncodedResponse::ok(
        FrameKind::AudioChunk,
        EngineResponse::FoaStereoReady {
            frame_count: frames,
            left: left_slice,
            right: right_slice,
        },
        builder.into_bytes(),
        true,
    ))
}
