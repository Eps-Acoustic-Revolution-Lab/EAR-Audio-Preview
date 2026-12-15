#![forbid(unsafe_code)]

use std::error::Error;
use std::io::Cursor;
use std::path::{Path, PathBuf};

use ear_codecs::{
    m4a_presentation, probe_bytes, probe_file, scan_ogg_opus_single_pass, single_ogg_opus_length,
    AudioFormat, SphereStreamDecoder, StreamingOpusTrimmer, SymphoniaStreamDecoder,
};

fn fixture_path(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../src/__fixtures__/codec-compatibility")
        .join(name)
}

fn read_fixture(name: &str) -> Result<Vec<u8>, Box<dyn Error>> {
    Ok(std::fs::read(fixture_path(name))?)
}

fn build_synthetic_sphere(bytes_per_sample: usize, big_endian: bool) -> Vec<u8> {
    let order: String = (0..bytes_per_sample)
        .map(|i| {
            let d = if big_endian {
                bytes_per_sample - 1 - i
            } else {
                i
            };
            char::from(b'0' + d as u8)
        })
        .collect();
    let header_text = format!(
        "NIST_1A\n   1024\nchannel_count -i 2\nsample_count -i 2\nsample_rate -i 16000\nsample_n_bytes -i {bytes_per_sample}\nsample_sig_bits -i {}\nsample_byte_format -s{bytes_per_sample} {order}\nsample_coding -s3 pcm\nend_head\n",
        bytes_per_sample * 8
    );
    let mut data = vec![b' '; 1024 + bytes_per_sample * 4];
    data[..header_text.len()].copy_from_slice(header_text.as_bytes());
    let shift = bytes_per_sample * 8 - 1;
    let max_pos = (1i64 << shift) - 1;
    let min_neg = -(1i64 << shift);
    let half_pos = 1i64 << (shift - 1);
    let values = [min_neg, 0, half_pos, max_pos];
    let modulus = 1i64 << (bytes_per_sample * 8);
    for (idx, &val) in values.iter().enumerate() {
        let unsigned = if val < 0 { val + modulus } else { val } as u64;
        for b in 0..bytes_per_sample {
            let byte_pos = if big_endian {
                bytes_per_sample - 1 - b
            } else {
                b
            };
            data[1024 + idx * bytes_per_sample + b] = ((unsigned >> (byte_pos * 8)) & 0xff) as u8;
        }
    }
    data
}

fn build_wav_16bit_stereo(sample_rate: u32, frames: usize) -> Vec<u8> {
    let data_bytes = (frames * 4) as u32;
    let mut out = Vec::with_capacity(44 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * 4).to_le_bytes());
    out.extend_from_slice(&4u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for i in 0..frames {
        let phase = 2.0 * std::f64::consts::PI * 440.0 * (i as f64) / f64::from(sample_rate);
        let l = (phase.sin() * 16_000.0) as i16;
        let r = ((2.0 * phase).sin() * 16_000.0) as i16;
        out.extend_from_slice(&l.to_le_bytes());
        out.extend_from_slice(&r.to_le_bytes());
    }
    out
}

#[test]
fn sphere_real_fixture_and_synthetic_bit_depths() -> Result<(), Box<dyn Error>> {
    let path = fixture_path("pcm16-mono.sph");
    let meta = probe_file(&path)?;
    assert_eq!(meta.format, AudioFormat::Sphere);
    assert_eq!(meta.sample_rate, 16_000);
    assert_eq!(meta.channels, 1);
    assert_eq!(meta.bit_depth, Some(16));
    assert_eq!(meta.total_frames, Some(1600));

    let bytes = read_fixture("pcm16-mono.sph")?;
    let mut decoder = SphereStreamDecoder::new(Cursor::new(bytes.as_slice()))?;
    let mut collected = Vec::new();
    while let Some(chunk) = decoder.next_chunk(256)? {
        collected.extend_from_slice(&chunk.channels[0]);
    }
    assert_eq!(collected.len(), 1600);
    let expected_last =
        ((12_000.0 * (1599.0 * std::f64::consts::PI / 16.0).sin()).trunc() / 32_768.0) as f32;
    assert!((collected[1599] - expected_last).abs() <= 1e-6);

    decoder.seek_frame(1500)?;
    let tail = decoder
        .next_chunk(200)?
        .ok_or("expected tail chunk after seek")?;
    assert_eq!(tail.frames, 100);
    assert!((tail.channels[0][99] - expected_last).abs() <= 1e-6);

    for bytes_per_sample in 1..=4 {
        for big_endian in [false, true] {
            let synth = build_synthetic_sphere(bytes_per_sample, big_endian);
            let mut dec = SphereStreamDecoder::new(Cursor::new(synth))?;
            let all = dec.decode_all()?;
            assert_eq!(all.frames, 2);
            assert_eq!(all.channels.len(), 2);
            assert!((all.channels[0][0] - (-1.0)).abs() <= 1e-6);
            assert!((all.channels[0][1] - 0.5).abs() <= 1e-6);
            assert!((all.channels[1][0] - 0.0).abs() <= 1e-6);
            let expected_pos = (1.0 - 1.0 / (1u64 << (bytes_per_sample * 8 - 1)) as f64) as f32;
            assert!((all.channels[1][1] - expected_pos).abs() <= 1e-6);
        }
    }
    Ok(())
}

#[test]
fn ogg_opus_fixtures_single_pass_and_chained() -> Result<(), Box<dyn Error>> {
    let mono = read_fixture("reference-mono-48000.opus")?;
    assert_eq!(single_ogg_opus_length(&mono, 48_000, 1), Some(10_000));
    assert_eq!(single_ogg_opus_length(&mono, 24_000, 1), Some(5_000));
    assert_eq!(single_ogg_opus_length(&mono, 48_000, 2), None);

    let meta_mono = probe_bytes(&mono, Some("opus"))?;
    assert_eq!(meta_mono.format, AudioFormat::OggOpus);
    assert_eq!(meta_mono.sample_rate, 48_000);
    assert_eq!(meta_mono.channels, 1);
    assert_eq!(meta_mono.total_frames, Some(10_000));

    let ogg_opus = read_fixture("reference-stereo-48000-opus-container.ogg")?;
    let meta_ogg_opus = probe_bytes(&ogg_opus, Some("ogg"))?;
    assert_eq!(meta_ogg_opus.format, AudioFormat::OggOpus);
    assert_eq!(meta_ogg_opus.channels, 2);
    assert_eq!(meta_ogg_opus.total_frames, Some(10_000));

    let long_opus = read_fixture("reference-stereo-48000-12s.opus")?;
    let long_scan = scan_ogg_opus_single_pass(&long_opus)?;
    assert_eq!(long_scan.streams.len(), 1);
    assert_eq!(long_scan.total_samples_48k, 576_000);
    assert_eq!(long_scan.channels, 2);

    let chained = read_fixture("reference-chained-mono-48000.opus")?;
    let chain_scan = scan_ogg_opus_single_pass(&chained)?;
    assert_eq!(chain_scan.streams.len(), 2);
    assert_eq!(chain_scan.total_samples_48k, 20_000);
    assert_eq!(chain_scan.streams[0].expected_samples_48k, 10_000);
    assert_eq!(chain_scan.streams[1].expected_samples_48k, 10_000);

    let format_change = read_fixture("reference-chained-format-change.opus")?;
    assert!(scan_ogg_opus_single_pass(&format_change).is_err());

    let mut corrupt = mono.clone();
    let last_idx = corrupt.len() - 1;
    corrupt[last_idx] ^= 1;
    assert!(scan_ogg_opus_single_pass(&corrupt).is_err());

    let mut trimmer = StreamingOpusTrimmer::new(312, Some(10_000));
    let mut chunk1 = vec![vec![1.0f32; 500]];
    let kept1 = trimmer.trim_chunk_in_place(&mut chunk1);
    assert_eq!(kept1, 188);
    assert_eq!(chunk1[0].len(), 188);
    let mut chunk2 = vec![vec![2.0f32; 10_500]];
    let kept2 = trimmer.trim_chunk_in_place(&mut chunk2);
    assert_eq!(kept2, 9_812);
    assert_eq!(trimmer.remaining_output(), Some(0));
    Ok(())
}

#[test]
fn symphonia_streaming_vorbis_m4a_aac_and_wav() -> Result<(), Box<dyn Error>> {
    for (name, exp_channels, min_frames) in [
        ("reference-mono-48000.ogg", 1u16, 9_500usize),
        ("reference-stereo-48000.ogg", 2u16, 9_500usize),
        ("reference-stereo-48000-12s.ogg", 2u16, 570_000usize),
        ("reference-stereo-48000.m4a", 2u16, 9_500usize),
        ("reference-mono-48000.aac", 1u16, 9_500usize),
    ] {
        let path = fixture_path(name);
        let meta = probe_file(&path)?;
        assert_eq!(meta.sample_rate, 48_000);
        assert_eq!(meta.channels, exp_channels);

        let mut dec = SymphoniaStreamDecoder::from_path(&path)?;
        let mut total_frames = 0usize;
        let mut energy = 0.0f64;
        while let Some(chunk) = dec.next_chunk(4096)? {
            assert_eq!(chunk.channels.len(), usize::from(exp_channels));
            assert!(chunk.frames <= 4096);
            total_frames += chunk.frames;
            for &s in &chunk.channels[0] {
                energy += f64::from(s) * f64::from(s);
            }
        }
        assert!(total_frames >= min_frames, "{name}: {total_frames}");
        assert!(energy > 1.0, "{name}: energy={energy}");
    }

    let m4a_bytes = read_fixture("reference-stereo-48000.m4a")?;
    let pres = m4a_presentation(&m4a_bytes, 48_000, None)?;
    assert!(pres.length >= 9_900 && pres.length <= 10_100);

    let wav_bytes = build_wav_16bit_stereo(48_000, 12_000);
    let wav_meta = probe_bytes(&wav_bytes, Some("wav"))?;
    assert_eq!(wav_meta.format, AudioFormat::Wav);
    assert_eq!(wav_meta.sample_rate, 48_000);
    assert_eq!(wav_meta.channels, 2);
    assert_eq!(wav_meta.bit_depth, Some(16));
    assert_eq!(wav_meta.total_frames, Some(12_000));

    let mut wav_dec = SymphoniaStreamDecoder::from_bytes(wav_bytes, Some("wav"))?;
    let all = wav_dec.decode_all(2048)?;
    assert_eq!(all.frames, 12_000);
    wav_dec.seek_frame(6_000)?;
    let after_seek = wav_dec.decode_all(2048)?;
    assert_eq!(after_seek.frames, 6_000);
    assert!((after_seek.channels[0][0] - all.channels[0][6_000]).abs() <= 1e-6);
    Ok(())
}

#[test]
fn flac_header_fast_probe() -> Result<(), Box<dyn Error>> {
    let mut flac = vec![0u8; 42];
    flac[..4].copy_from_slice(b"fLaC");
    flac[4] = 0x80;
    flac[5] = 0;
    flac[6] = 0;
    flac[7] = 34;
    let sr: u64 = 48_000;
    let ch_m1: u64 = 1;
    let bps_m1: u64 = 23;
    let total: u64 = 480_000;
    let packed = (sr << 44) | (ch_m1 << 41) | (bps_m1 << 36) | total;
    flac[18..26].copy_from_slice(&packed.to_be_bytes());

    let meta = probe_bytes(&flac, Some("flac"))?;
    assert_eq!(meta.format, AudioFormat::Flac);
    assert_eq!(meta.sample_rate, 48_000);
    assert_eq!(meta.channels, 2);
    assert_eq!(meta.bit_depth, Some(24));
    assert_eq!(meta.total_frames, Some(480_000));
    Ok(())
}

#[test]
fn sphere_and_ogg_opus_reject_invalid_inputs() -> Result<(), Box<dyn Error>> {
    let valid = build_synthetic_sphere(2, false);
    assert!(SphereStreamDecoder::new(Cursor::new(&valid[..800])).is_err());

    let ulaw_hdr = "NIST_1A\n   1024\nchannel_count -i 2\nsample_count -i 2\nsample_rate -i 16000\nsample_n_bytes -i 2\nsample_byte_format -s2 01\nsample_coding -s4 ulaw\nend_head\n";
    let mut ulaw = vec![b' '; 1024 + 8];
    ulaw[..ulaw_hdr.len()].copy_from_slice(ulaw_hdr.as_bytes());
    assert!(SphereStreamDecoder::new(Cursor::new(ulaw)).is_err());

    let chained = read_fixture("reference-chained-mono-48000.opus")?;
    let scan = scan_ogg_opus_single_pass(&chained)?;
    let s0 = &chained[scan.streams[0].byte_start..scan.streams[0].byte_end];
    let s1 = &chained[scan.streams[1].byte_start..scan.streams[1].byte_end];
    let page_end = |bytes: &[u8]| -> usize {
        let lace_end = 27 + usize::from(bytes[26]);
        let payload: usize = bytes[27..lace_end].iter().map(|&b| usize::from(b)).sum();
        lace_end + payload
    };
    let h0 = page_end(s0);
    let h1 = page_end(s1);
    let mut multiplexed = Vec::with_capacity(s0.len() + s1.len());
    multiplexed.extend_from_slice(&s0[..h0]);
    multiplexed.extend_from_slice(&s1[..h1]);
    multiplexed.extend_from_slice(&s0[h0..]);
    multiplexed.extend_from_slice(&s1[h1..]);
    assert!(scan_ogg_opus_single_pass(&multiplexed).is_err());
    Ok(())
}
