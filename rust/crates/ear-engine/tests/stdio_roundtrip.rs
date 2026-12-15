#![forbid(unsafe_code)]

use std::collections::HashMap;
use std::f32::consts::TAU;
use std::io::{Cursor, Write};
use std::process::{Command, Stdio};

use ear_core::{EarResult, JobId};
use ear_engine::{
    read_earb_frame, write_earb_frame, ComparisonJobKind, ComparisonJobRequest, EngineRequest,
    EngineResponse, EngineSession, StftRequestParams,
};
use ear_protocol::{
    pack_binary_frame, unpack_binary_frame, BinaryPayloadBuilder, BinaryPayloadReader, BinarySlice,
    EarbFrame, FrameFlags, FrameKind,
};

fn sine_wave(freq_hz: f32, sample_rate: u32, len: usize) -> Vec<f32> {
    let sr = sample_rate as f32;
    (0..len)
        .map(|i| 0.4 * (TAU * freq_hz * (i as f32) / sr).sin())
        .collect()
}

fn build_frame(job_id: u64, req: &EngineRequest, binary: &[u8]) -> EarResult<EarbFrame> {
    pack_binary_frame(
        FrameKind::Command,
        FrameFlags::FINAL_CHUNK.with(FrameFlags::LITTLE_ENDIAN_F32),
        JobId::new(job_id),
        req,
        binary,
    )
}

fn stft_request(pcm: BinarySlice, sr: u32, cache_key: &str, win: &str) -> EngineRequest {
    EngineRequest::ComputeStft(StftRequestParams {
        cache_key: cache_key.to_string(),
        path: None,
        pcm: Some(pcm),
        sample_rate: sr,
        window_size: 1024,
        window_type: win.to_string(),
        hop_size: 256,
        min_time: None,
        max_time: None,
        min_freq_hz: 0.0,
        max_freq_hz: 0.0,
        mel_bins: 0,
    })
}

fn comparison_request(
    kind: ComparisonJobKind,
    left: BinarySlice,
    right: Option<BinarySlice>,
    sr: u32,
) -> EngineRequest {
    EngineRequest::ComputeComparisonJob(ComparisonJobRequest {
        kind,
        left,
        right,
        sample_rate: sr,
        origin: 0.0,
        duration: Some(0.5),
        time: 0.0,
        end: Some(0.5),
        columns: Some(16),
        hop_ms: Some(20.0),
        window_ms: 20.0,
        window_type: "hann".to_string(),
        frequency_scale: "hybrid".to_string(),
        hybrid_ratio: Some(0.5),
        min_hz: 20.0,
        max_hz: 20_000.0,
        bins: 64,
        tilt_db_per_oct: 0.0,
        weighting: "a".to_string(),
    })
}

#[test]
fn in_process_binary_ipc_covers_all_domains_cache_and_cancel() -> EarResult<()> {
    let sr = 48_000_u32;
    let mono = sine_wave(440.0, sr, 24_000);
    let mut b1 = BinaryPayloadBuilder::new();
    let s1 = b1.push_f32_slice(&mono);
    let mono_bin = b1.into_bytes();

    let mut b2 = BinaryPayloadBuilder::new();
    let c0 = b2.push_f32_slice(&mono);
    let c1 = b2.push_f32_slice(&mono);
    let stereo_bin = b2.into_bytes();

    let mut b4 = BinaryPayloadBuilder::new();
    let f0 = b4.push_f32_slice(&mono);
    let f1 = b4.push_f32_slice(&mono);
    let f2 = b4.push_f32_slice(&mono);
    let f3 = b4.push_f32_slice(&mono);
    let foa_bin = b4.into_bytes();

    let frames = vec![
        build_frame(1, &stft_request(s1, sr, "track-a", "hann"), &mono_bin)?,
        build_frame(2, &stft_request(s1, sr, "track-a", "hann"), &mono_bin)?,
        build_frame(
            3,
            &EngineRequest::ComputeStft(StftRequestParams {
                cache_key: String::new(),
                path: None,
                pcm: Some(s1),
                sample_rate: sr,
                window_size: 1024,
                window_type: "blackmanharris62".to_string(),
                hop_size: 256,
                min_time: Some(0.1),
                max_time: Some(0.4),
                min_freq_hz: 0.0,
                max_freq_hz: 0.0,
                mel_bins: 0,
            }),
            &mono_bin,
        )?,
        build_frame(
            4,
            &EngineRequest::ComputeSequence {
                pcm: s1,
                sample_rate: sr,
                hop_sec: 0.05,
                include_harmonic: true,
            },
            &mono_bin,
        )?,
        build_frame(
            5,
            &comparison_request(ComparisonJobKind::Live, c0, Some(c1), sr),
            &stereo_bin,
        )?,
        build_frame(
            6,
            &comparison_request(ComparisonJobKind::Stft, c0, Some(c1), sr),
            &stereo_bin,
        )?,
        build_frame(
            7,
            &EngineRequest::ComputeLoudness {
                channels: vec![c0, c1],
                sample_rate: sr,
                hop_sec: 0.1,
            },
            &stereo_bin,
        )?,
        build_frame(
            8,
            &EngineRequest::ComputeAlignment {
                a_channels: vec![c0],
                b_channels: vec![c1],
                sample_rate: sr,
                max_lag_sec: 0.25,
                gain_match: true,
            },
            &stereo_bin,
        )?,
        build_frame(
            9,
            &EngineRequest::RenderFoaStereo {
                channels: vec![f0, f1, f2, f3],
                yaw_deg: 30.0,
                pitch_deg: 0.0,
                roll_deg: 0.0,
            },
            &foa_bin,
        )?,
        build_frame(
            10,
            &EngineRequest::ExportWav {
                channels: vec![s1],
                sample_rate: sr,
                bit_depth: 16,
                attenuate_overload: true,
            },
            &mono_bin,
        )?,
        build_frame(
            11,
            &EngineRequest::CancelJob {
                target_job_id: JobId::new(99),
            },
            &[],
        )?,
        build_frame(99, &stft_request(s1, sr, "cancelled", "hann"), &mono_bin)?,
        build_frame(12, &EngineRequest::Shutdown, &[])?,
    ];

    let mut input_wire = Vec::new();
    for frame in &frames {
        write_earb_frame(&mut input_wire, frame)?;
    }

    let mut reader = Cursor::new(input_wire);
    let mut output_wire = Vec::new();
    let mut session = EngineSession::default();
    let processed = session.serve_stdio(&mut reader, &mut output_wire)?;
    assert_eq!(processed, frames.len());
    assert_eq!(session.cache_misses(), 1);
    assert_eq!(session.cache_hits(), 1);

    let mut resp_reader = Cursor::new(output_wire);
    let mut by_id: HashMap<u64, (EngineResponse, Vec<u8>)> = HashMap::new();
    while let Some(frame) = read_earb_frame(&mut resp_reader)? {
        assert!(frame.header.flags.contains(FrameFlags::BINARY_ENVELOPE));
        let (resp, bin): (EngineResponse, &[u8]) = unpack_binary_frame(&frame)?;
        by_id.insert(frame.header.job_id.as_u64(), (resp, bin.to_vec()));
    }
    assert_eq!(by_id.len(), frames.len());

    verify_domain_responses(&by_id)?;
    Ok(())
}

fn verify_domain_responses(by_id: &HashMap<u64, (EngineResponse, Vec<u8>)>) -> EarResult<()> {
    let (r1, bin1) = by_id
        .get(&1)
        .ok_or_else(|| ear_core::EarError::ProtocolError("missing 1".to_string()))?;
    match r1 {
        EngineResponse::StftReady {
            frame_count,
            bin_count,
            cache_hit,
            db_values,
        } => {
            assert!(!cache_hit);
            assert_eq!(*bin_count, 512);
            assert_eq!(*frame_count, 24_000_usize.div_ceil(256));
            let vals = BinaryPayloadReader::new(bin1).read_f32_vec(*db_values)?;
            assert_eq!(vals.len(), frame_count * bin_count);
            assert!(vals.iter().all(|v| v.is_finite()));
        }
        other => panic_free_fail(format!("unexpected r1: {other:?}"))?,
    }

    let (r2, _) = by_id
        .get(&2)
        .ok_or_else(|| ear_core::EarError::ProtocolError("missing 2".to_string()))?;
    assert!(matches!(
        r2,
        EngineResponse::StftReady {
            cache_hit: true,
            ..
        }
    ));

    let (r3, bin3) = by_id
        .get(&3)
        .ok_or_else(|| ear_core::EarError::ProtocolError("missing 3".to_string()))?;
    match r3 {
        EngineResponse::StftReady {
            frame_count,
            bin_count,
            db_values,
            ..
        } => {
            assert_eq!(*bin_count, 512);
            assert_eq!(*frame_count, (19_200 - 4_800_usize).div_ceil(256));
            let vals = BinaryPayloadReader::new(bin3).read_f32_vec(*db_values)?;
            assert_eq!(vals.len(), frame_count * bin_count);
        }
        other => panic_free_fail(format!("unexpected r3: {other:?}"))?,
    }

    let (r4, bin4) = by_id
        .get(&4)
        .ok_or_else(|| ear_core::EarError::ProtocolError("missing 4".to_string()))?;
    match r4 {
        EngineResponse::SequenceReady {
            frame_count,
            f0_hz,
            f0_confidence,
            onset_strength,
            harmonic,
            ..
        } => {
            let reader = BinaryPayloadReader::new(bin4);
            assert_eq!(reader.read_f32_vec(*f0_hz)?.len(), *frame_count);
            assert_eq!(reader.read_f32_vec(*f0_confidence)?.len(), *frame_count);
            assert_eq!(reader.read_f32_vec(*onset_strength)?.len(), *frame_count);
            let harm = harmonic
                .as_ref()
                .ok_or_else(|| ear_core::EarError::ProtocolError("missing harmonic".to_string()))?;
            assert!(harm.chroma_frames > 0 && harm.melody_frames > 0);
            assert!(!harm.key.is_empty());
            assert_eq!(
                reader.read_f32_vec(harm.chroma)?.len(),
                harm.chroma_frames * 12
            );
            assert_eq!(
                reader.read_f32_vec(harm.melody_hz)?.len(),
                harm.melody_frames
            );
            assert_eq!(
                reader.read_f32_vec(harm.melody_confidence)?.len(),
                harm.melody_frames
            );
        }
        other => panic_free_fail(format!("unexpected r4: {other:?}"))?,
    }

    let (r5, bin5) = by_id
        .get(&5)
        .ok_or_else(|| ear_core::EarError::ProtocolError("missing 5".to_string()))?;
    match r5 {
        EngineResponse::ComparisonLiveReady { bins, db, rho, .. } => {
            let reader = BinaryPayloadReader::new(bin5);
            assert_eq!(reader.read_f32_vec(*db)?.len(), *bins);
            assert_eq!(reader.read_f32_vec(*rho)?.len(), *bins);
        }
        other => panic_free_fail(format!("unexpected r5: {other:?}"))?,
    }

    let (r6, bin6) = by_id
        .get(&6)
        .ok_or_else(|| ear_core::EarError::ProtocolError("missing 6".to_string()))?;
    match r6 {
        EngineResponse::ComparisonStftReady {
            columns,
            bins,
            values,
            ..
        } => {
            let vals = BinaryPayloadReader::new(bin6).read_f32_vec(*values)?;
            assert_eq!(vals.len(), columns * bins);
        }
        other => panic_free_fail(format!("unexpected r6: {other:?}"))?,
    }

    let (r10, bin10) = by_id
        .get(&10)
        .ok_or_else(|| ear_core::EarError::ProtocolError("missing 10".to_string()))?;
    match r10 {
        EngineResponse::ExportWavReady {
            byte_len,
            wav_bytes,
        } => {
            let bytes = BinaryPayloadReader::new(bin10).read_bytes(*wav_bytes)?;
            assert_eq!(bytes.len(), *byte_len);
            assert_eq!(&bytes[0..4], b"RIFF");
        }
        other => panic_free_fail(format!("unexpected r10: {other:?}"))?,
    }

    assert!(matches!(
        by_id.get(&11),
        Some((EngineResponse::Cancelled { .. }, _))
    ));
    assert!(matches!(
        by_id.get(&99),
        Some((EngineResponse::Error { message }, _)) if message.contains("cancelled")
    ));
    assert!(matches!(
        by_id.get(&12),
        Some((EngineResponse::ShutdownAck, _))
    ));
    Ok(())
}

fn panic_free_fail(msg: String) -> EarResult<()> {
    Err(ear_core::EarError::ProtocolError(msg))
}

#[test]
fn sidecar_handles_malformed_nan_empty_inputs_without_exiting(
) -> Result<(), Box<dyn std::error::Error>> {
    let bin_path = env!("CARGO_BIN_EXE_ear-engine");
    let mut child = Command::new(bin_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;

    let mut bad_json_payload = Vec::new();
    bad_json_payload.extend_from_slice(&(7_u32).to_le_bytes());
    bad_json_payload.extend_from_slice(b"{broken");
    let bad_json_frame = EarbFrame::new(
        FrameKind::Command,
        FrameFlags::FINAL_CHUNK.with(FrameFlags::BINARY_ENVELOPE),
        JobId::new(1),
        bad_json_payload,
    )?;

    let mut nan_builder = BinaryPayloadBuilder::new();
    let nan_slice = nan_builder.push_f32_slice(&[0.0, f32::NAN, f32::INFINITY, 0.25]);
    let nan_bin = nan_builder.into_bytes();

    let mut zero_builder = BinaryPayloadBuilder::new();
    let zero_slice = zero_builder.push_f32_slice(&vec![0.0_f32; 8_000]);
    let zero_bin = zero_builder.into_bytes();

    let mut valid_builder = BinaryPayloadBuilder::new();
    let valid_slice = valid_builder.push_f32_slice(&sine_wave(440.0, 48_000, 4_800));
    let valid_bin = valid_builder.into_bytes();

    let seq = vec![
        bad_json_frame,
        build_frame(2, &stft_request(nan_slice, 48_000, "", "hann"), &nan_bin)?,
        build_frame(3, &stft_request(BinarySlice::EMPTY, 0, "", "hann"), &[])?,
        build_frame(
            4,
            &stft_request(BinarySlice::new(0, 9999), 48_000, "", "hann"),
            &[],
        )?,
        build_frame(
            5,
            &stft_request(BinarySlice::EMPTY, 48_000, "", "hann"),
            &[],
        )?,
        build_frame(
            6,
            &EngineRequest::ComputeSequence {
                pcm: zero_slice,
                sample_rate: 48_000,
                hop_sec: 0.05,
                include_harmonic: true,
            },
            &zero_bin,
        )?,
        build_frame(
            7,
            &stft_request(valid_slice, 48_000, "", "triangular"),
            &valid_bin,
        )?,
        build_frame(8, &EngineRequest::Shutdown, &[])?,
    ];

    if let Some(mut stdin) = child.stdin.take() {
        for frame in &seq {
            write_earb_frame(&mut stdin, frame)?;
        }
        stdin.flush()?;
    }

    let output = child.wait_with_output()?;
    assert!(output.status.success());

    let mut cursor = Cursor::new(output.stdout);
    let mut map: HashMap<u64, EngineResponse> = HashMap::new();
    while let Some(frame) = read_earb_frame(&mut cursor)? {
        let (resp, _): (EngineResponse, &[u8]) = unpack_binary_frame(&frame)?;
        map.insert(frame.header.job_id.as_u64(), resp);
    }

    assert!(matches!(map.get(&1), Some(EngineResponse::Error { .. })));
    assert!(matches!(map.get(&2), Some(EngineResponse::Error { .. })));
    assert!(matches!(map.get(&3), Some(EngineResponse::Error { .. })));
    assert!(matches!(map.get(&4), Some(EngineResponse::Error { .. })));
    assert!(matches!(
        map.get(&5),
        Some(EngineResponse::StftReady { frame_count: 0, .. })
    ));
    assert!(matches!(
        map.get(&6),
        Some(EngineResponse::SequenceReady {
            harmonic: Some(_),
            ..
        })
    ));
    assert!(
        matches!(map.get(&7), Some(EngineResponse::StftReady { frame_count, .. }) if *frame_count > 0)
    );
    assert!(matches!(map.get(&8), Some(EngineResponse::ShutdownAck)));
    Ok(())
}

#[test]
fn sidecar_survives_burst_100_mixed_binary_requests() -> Result<(), Box<dyn std::error::Error>> {
    let bin_path = env!("CARGO_BIN_EXE_ear-engine");
    let mut child = Command::new(bin_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;

    let sr = 48_000_u32;
    let mut builder = BinaryPayloadBuilder::new();
    let pcm_slice = builder.push_f32_slice(&sine_wave(440.0, sr, 8_192));
    let bin = builder.into_bytes();

    if let Some(mut stdin) = child.stdin.take() {
        for i in 1..=100_u64 {
            let req = match i % 3 {
                0 => stft_request(pcm_slice, sr, "", "hann"),
                1 => EngineRequest::ComputeSequence {
                    pcm: pcm_slice,
                    sample_rate: sr,
                    hop_sec: 0.05,
                    include_harmonic: false,
                },
                _ => comparison_request(ComparisonJobKind::Live, pcm_slice, None, sr),
            };
            let frame = build_frame(i, &req, &bin)?;
            write_earb_frame(&mut stdin, &frame)?;
        }
        let shut = build_frame(101, &EngineRequest::Shutdown, &[])?;
        write_earb_frame(&mut stdin, &shut)?;
        stdin.flush()?;
    }

    let output = child.wait_with_output()?;
    assert!(output.status.success());

    let mut cursor = Cursor::new(output.stdout);
    let mut ok_count = 0_usize;
    let mut saw_shutdown = false;
    while let Some(frame) = read_earb_frame(&mut cursor)? {
        let (resp, _): (EngineResponse, &[u8]) = unpack_binary_frame(&frame)?;
        match resp {
            EngineResponse::StftReady { .. }
            | EngineResponse::SequenceReady { .. }
            | EngineResponse::ComparisonLiveReady { .. } => ok_count += 1,
            EngineResponse::ShutdownAck => saw_shutdown = true,
            other => return Err(format!("unexpected response: {other:?}").into()),
        }
    }
    assert_eq!(ok_count, 100);
    assert!(saw_shutdown);
    Ok(())
}
