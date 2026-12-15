#![forbid(unsafe_code)]

use std::f32::consts::TAU;
use std::io::{Cursor, Write};
use std::process::{Command, Stdio};

use ear_core::{EarResult, JobId};
use ear_engine::{read_earb_frame, write_earb_frame, EngineRequest, EngineResponse, EngineSession};
use ear_protocol::{pack_json_frame, unpack_json_frame, FrameFlags, FrameKind};

fn sine_wave(freq_hz: f32, sample_rate: u32, len: usize) -> Vec<f32> {
    let sr = sample_rate as f32;
    (0..len)
        .map(|i| 0.4 * (TAU * freq_hz * (i as f32) / sr).sin())
        .collect()
}

#[test]
fn in_process_stdio_dispatches_all_domains_cache_and_cancel() -> EarResult<()> {
    let sr = 48_000_u32;
    let mono = sine_wave(440.0, sr, 24_000);
    let requests = [
        (
            JobId::new(1),
            EngineRequest::ComputeStft {
                cache_key: "track-a".to_string(),
                path: None,
                pcm: Some(mono.clone()),
                sample_rate: sr,
                window_size: 1024,
                hop_size: 256,
                min_freq_hz: 20.0,
                max_freq_hz: 20_000.0,
                mel_bins: 0,
            },
        ),
        (
            JobId::new(2),
            EngineRequest::ComputeStft {
                cache_key: "track-a".to_string(),
                path: None,
                pcm: Some(mono.clone()),
                sample_rate: sr,
                window_size: 1024,
                hop_size: 256,
                min_freq_hz: 20.0,
                max_freq_hz: 20_000.0,
                mel_bins: 0,
            },
        ),
        (
            JobId::new(3),
            EngineRequest::ComputeSequence {
                pcm: mono.clone(),
                sample_rate: sr,
                hop_sec: 0.05,
            },
        ),
        (
            JobId::new(4),
            EngineRequest::ComputeHarmonic {
                pcm: mono.clone(),
                sample_rate: sr,
            },
        ),
        (
            JobId::new(5),
            EngineRequest::ComputeLoudness {
                channels: vec![mono.clone(), mono.clone()],
                sample_rate: sr,
                hop_sec: 0.1,
            },
        ),
        (
            JobId::new(6),
            EngineRequest::ComputeAlignment {
                a_channels: vec![mono.clone()],
                b_channels: vec![mono.clone()],
                sample_rate: sr,
                max_lag_sec: 0.5,
                gain_match: true,
            },
        ),
        (
            JobId::new(7),
            EngineRequest::RenderFoaStereo {
                channels: vec![mono.clone(), mono.clone(), mono.clone(), mono.clone()],
                yaw_deg: 30.0,
                pitch_deg: 0.0,
                roll_deg: 0.0,
            },
        ),
        (
            JobId::new(8),
            EngineRequest::ExportWav {
                channels: vec![mono.clone()],
                sample_rate: sr,
                bit_depth: 16,
                attenuate_overload: true,
            },
        ),
        (
            JobId::new(9),
            EngineRequest::CancelJob {
                target_job_id: JobId::new(99),
            },
        ),
        (
            JobId::new(99),
            EngineRequest::ComputeStft {
                cache_key: "cancelled".to_string(),
                path: None,
                pcm: Some(mono),
                sample_rate: sr,
                window_size: 1024,
                hop_size: 256,
                min_freq_hz: 20.0,
                max_freq_hz: 20_000.0,
                mel_bins: 0,
            },
        ),
        (JobId::new(10), EngineRequest::Shutdown),
    ];

    let mut input_wire = Vec::new();
    for (job_id, req) in &requests {
        let frame = pack_json_frame(FrameKind::Command, FrameFlags::FINAL_CHUNK, *job_id, req)?;
        write_earb_frame(&mut input_wire, &frame)?;
    }

    let mut reader = Cursor::new(input_wire);
    let mut output_wire = Vec::new();
    let mut session = EngineSession::default();
    let count = session.serve_stdio(&mut reader, &mut output_wire)?;
    assert_eq!(count, requests.len());
    assert_eq!(session.cache_misses(), 1);
    assert_eq!(session.cache_hits(), 1);

    let mut resp_reader = Cursor::new(output_wire);
    let mut responses = Vec::new();
    while let Some(frame) = read_earb_frame(&mut resp_reader)? {
        let parsed: EngineResponse = unpack_json_frame(&frame)?;
        responses.push(parsed);
    }
    assert_eq!(responses.len(), requests.len());
    assert!(matches!(
        responses[0],
        EngineResponse::StftReady(ref tile) if !tile.cache_hit && tile.frame_count > 0
    ));
    assert!(matches!(
        responses[1],
        EngineResponse::StftReady(ref tile) if tile.cache_hit && tile.frame_count > 0
    ));
    assert!(matches!(responses[2], EngineResponse::SequenceReady { .. }));
    assert!(matches!(responses[3], EngineResponse::HarmonicReady { .. }));
    assert!(matches!(responses[4], EngineResponse::LoudnessReady(_)));
    assert!(matches!(responses[5], EngineResponse::AlignmentReady(_)));
    assert!(matches!(
        responses[6],
        EngineResponse::FoaStereoReady { .. }
    ));
    assert!(matches!(
        responses[7],
        EngineResponse::ExportWavReady { ref wav_bytes, .. } if &wav_bytes[0..4] == b"RIFF"
    ));
    assert!(matches!(responses[8], EngineResponse::Cancelled { .. }));
    assert!(matches!(
        responses[9],
        EngineResponse::Error { ref message } if message.contains("cancelled")
    ));
    assert!(matches!(responses[10], EngineResponse::ShutdownAck));
    Ok(())
}

#[test]
fn sidecar_binary_round_trips_earb_frames_over_real_stdio() -> Result<(), Box<dyn std::error::Error>>
{
    let bin_path = env!("CARGO_BIN_EXE_ear-engine");
    let mut child = Command::new(bin_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;

    let sr = 48_000_u32;
    let mono = sine_wave(440.0, sr, 4_096);
    let req1 = pack_json_frame(
        FrameKind::Command,
        FrameFlags::FINAL_CHUNK,
        JobId::new(101),
        &EngineRequest::ExportWav {
            channels: vec![mono],
            sample_rate: sr,
            bit_depth: 16,
            attenuate_overload: true,
        },
    )?;
    let req2 = pack_json_frame(
        FrameKind::Command,
        FrameFlags::FINAL_CHUNK,
        JobId::new(102),
        &EngineRequest::Shutdown,
    )?;

    if let Some(mut stdin) = child.stdin.take() {
        write_earb_frame(&mut stdin, &req1)?;
        write_earb_frame(&mut stdin, &req2)?;
        stdin.flush()?;
    }

    let output = child.wait_with_output()?;
    assert!(output.status.success());

    let mut cursor = Cursor::new(output.stdout);
    let frame1 = read_earb_frame(&mut cursor)?.ok_or("missing response frame 1")?;
    let resp1: EngineResponse = unpack_json_frame(&frame1)?;
    assert!(matches!(
        resp1,
        EngineResponse::ExportWavReady { byte_len, .. } if byte_len > 44
    ));

    let frame2 = read_earb_frame(&mut cursor)?.ok_or("missing response frame 2")?;
    let resp2: EngineResponse = unpack_json_frame(&frame2)?;
    assert!(matches!(resp2, EngineResponse::ShutdownAck));
    assert!(read_earb_frame(&mut cursor)?.is_none());
    Ok(())
}
