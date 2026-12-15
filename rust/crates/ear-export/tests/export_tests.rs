#![forbid(unsafe_code)]

use std::error::Error;
use std::io::Cursor;

use ear_export::{
    apply_channel_mode_chunk, apply_gain_chunked_in_place, decode_mid_side_chunk,
    encode_mid_side_chunk, export_planar_wav_streaming, resolve_overload, scan_peak_chunked,
    slice_region, trim_region_bounds, ExportChannelMode, ExportError, OverloadPolicy,
    StreamingWavWriter, WavBitDepth, WavSpec,
};

fn read_u16_le(bytes: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([bytes[off], bytes[off + 1]])
}

fn read_u32_le(bytes: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
}

#[test]
fn wav_16_24_32f_and_8_bit_exact_headers_and_samples() -> Result<(), Box<dyn Error>> {
    let left = [-1.0f32, -0.5, 0.0, 0.5, 1.0];
    let right = [1.0f32, 0.25, -0.25, -0.75, 0.0];
    let channels: [&[f32]; 2] = [&left, &right];

    let mut w16 = StreamingWavWriter::with_chunk_frames(
        Cursor::new(Vec::new()),
        WavSpec {
            sample_rate: 48_000,
            channels: 2,
            bit_depth: WavBitDepth::Pcm16,
        },
        2,
    )?;
    w16.write_planar_chunk(&[&left[..3], &right[..3]])?;
    w16.write_planar_chunk(&[&left[3..], &right[3..]])?;
    let bytes16 = w16.finalize()?.into_inner();
    assert_eq!(&bytes16[0..4], b"RIFF");
    assert_eq!(&bytes16[8..12], b"WAVE");
    assert_eq!(bytes16.len(), 44 + 5 * 2 * 2);
    assert_eq!(read_u32_le(&bytes16, 4), (bytes16.len() - 8) as u32);
    assert_eq!(read_u16_le(&bytes16, 20), 1);
    assert_eq!(read_u16_le(&bytes16, 34), 16);
    assert_eq!(read_u32_le(&bytes16, 40), 20);
    assert_eq!(i16::from_le_bytes([bytes16[44], bytes16[45]]), -32_768);
    assert_eq!(i16::from_le_bytes([bytes16[46], bytes16[47]]), 32_767);

    let mut w24 = StreamingWavWriter::with_chunk_frames(
        Cursor::new(Vec::new()),
        WavSpec {
            sample_rate: 48_000,
            channels: 2,
            bit_depth: WavBitDepth::Pcm24,
        },
        2,
    )?;
    w24.write_planar_chunk(&channels)?;
    let bytes24 = w24.finalize()?.into_inner();
    assert_eq!(bytes24.len(), 44 + 5 * 2 * 3);
    let s0 =
        (i32::from(bytes24[44]) | (i32::from(bytes24[45]) << 8) | (i32::from(bytes24[46]) << 16))
            << 8
            >> 8;
    let s1 =
        (i32::from(bytes24[47]) | (i32::from(bytes24[48]) << 8) | (i32::from(bytes24[49]) << 16))
            << 8
            >> 8;
    assert_eq!(s0, -8_388_608);
    assert_eq!(s1, 8_388_607);

    let mut w32 = StreamingWavWriter::with_chunk_frames(
        Cursor::new(Vec::new()),
        WavSpec {
            sample_rate: 48_000,
            channels: 2,
            bit_depth: WavBitDepth::Float32,
        },
        3,
    )?;
    w32.write_planar_chunk(&channels)?;
    let bytes32 = w32.finalize()?.into_inner();
    assert_eq!(bytes32.len(), 58 + 5 * 2 * 4);
    assert_eq!(read_u32_le(&bytes32, 16), 18);
    assert_eq!(read_u16_le(&bytes32, 20), 3);
    assert_eq!(&bytes32[38..42], b"fact");
    assert_eq!(read_u32_le(&bytes32, 46), 5);
    assert_eq!(&bytes32[50..54], b"data");
    assert_eq!(read_u32_le(&bytes32, 54), 40);
    let f0 = f32::from_le_bytes([bytes32[58], bytes32[59], bytes32[60], bytes32[61]]);
    assert_eq!(f0, -1.0f32);

    let mut w8 = StreamingWavWriter::new(
        Cursor::new(Vec::new()),
        WavSpec {
            sample_rate: 16_000,
            channels: 1,
            bit_depth: WavBitDepth::Pcm8,
        },
    )?;
    w8.write_planar_chunk(&[&[-1.0f32, 0.0, 1.0]])?;
    let bytes8 = w8.finalize()?.into_inner();
    assert_eq!(bytes8.len(), 44 + 3 + 1);
    assert_eq!(read_u32_le(&bytes8, 40), 3);
    assert_eq!(bytes8[44], 0);
    assert_eq!(bytes8[45], 128);
    assert_eq!(bytes8[46], 255);
    assert_eq!(bytes8[47], 0);
    Ok(())
}

#[test]
fn overload_detection_attenuation_and_non_finite_rejection() -> Result<(), Box<dyn Error>> {
    let mut left = vec![0.5f32, 2.0, -1.5, 0.25];
    let mut right = vec![-0.5f32, 1.0, 0.0, -2.0];
    let scan = scan_peak_chunked(&[&left, &right], 2)?;
    assert!((scan.peak - 2.0).abs() <= 1e-6);
    assert!(scan.has_overload);

    let res = resolve_overload(scan.peak, false, OverloadPolicy::AttenuateToUnity)?;
    assert!((res.gain - 0.5).abs() <= 1e-6);
    assert!(!res.promote_float32);

    let exported = export_planar_wav_streaming(
        Cursor::new(Vec::new()),
        &[&left, &right],
        48_000,
        WavBitDepth::Pcm16,
        OverloadPolicy::AttenuateToUnity,
        2,
    )?
    .ok_or("expected exported WAV")?;
    let wav = exported.0.into_inner();
    assert_eq!(i16::from_le_bytes([wav[48], wav[49]]), 32_767);
    assert_eq!(i16::from_le_bytes([wav[58], wav[59]]), -32_768);

    let mut owned = vec![left.clone(), right.clone()];
    apply_gain_chunked_in_place(&mut owned, 0.5, 2)?;
    assert!((owned[0][1] - 1.0).abs() <= 1e-6);
    assert!((owned[1][3] - (-1.0)).abs() <= 1e-6);

    left[2] = f32::NAN;
    let err = scan_peak_chunked(&[&left, &right], 2);
    assert!(matches!(err, Err(ExportError::NonFiniteSample)));

    right[0] = f32::INFINITY;
    let err2 = scan_peak_chunked(&[&[0.0, 0.0, 0.0, 0.0], &right], 2);
    assert!(matches!(err2, Err(ExportError::NonFiniteSample)));
    Ok(())
}

#[test]
fn transforms_channel_mixdown_mid_side_and_region_trim() -> Result<(), Box<dyn Error>> {
    let left = [0.8f32, 0.4, -0.2, 0.0];
    let right = [0.2f32, -0.4, 0.6, 1.0];
    let mut scratch = Vec::new();
    apply_channel_mode_chunk(&[&left, &right], ExportChannelMode::MonoMix, &mut scratch)?;
    assert_eq!(scratch.len(), 1);
    assert!((scratch[0][0] - 0.5).abs() <= 1e-6);
    assert!((scratch[0][1] - 0.0).abs() <= 1e-6);

    apply_channel_mode_chunk(
        &[&left, &right],
        ExportChannelMode::FakeStereo,
        &mut scratch,
    )?;
    assert_eq!(scratch.len(), 2);
    assert_eq!(scratch[0], scratch[1]);

    let mut mid = [0.0f32; 4];
    let mut side = [0.0f32; 4];
    encode_mid_side_chunk(&left, &right, &mut mid, &mut side)?;
    assert!((mid[0] - 0.5).abs() <= 1e-6);
    assert!((side[0] - 0.3).abs() <= 1e-6);

    let mut rec_l = [0.0f32; 4];
    let mut rec_r = [0.0f32; 4];
    decode_mid_side_chunk(&mid, &side, &mut rec_l, &mut rec_r)?;
    for i in 0..4 {
        assert!((rec_l[i] - left[i]).abs() <= 1e-6);
        assert!((rec_r[i] - right[i]).abs() <= 1e-6);
    }

    let (s, e) = trim_region_bounds(48_000, 48_000, 0.25, 0.75)?;
    assert_eq!((s, e), (12_000, 36_000));
    let sub = slice_region(&[&left, &right], 1, 3)?;
    assert_eq!(sub[0], &[0.4, -0.2]);
    assert_eq!(sub[1], &[-0.4, 0.6]);
    Ok(())
}
