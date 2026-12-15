use std::f64::consts::TAU;
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use ear_macos_monitor::signal_source::{
    build_test_sphere_bytes, build_test_wav_bytes, resample_stereo_linear, LocalAudioFileSource,
    StreamingResampler,
};

use super::{extract_fn_body, read_app_file_or_empty, ProbeResult};

fn temp_test_file(tag: &str, ext: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let path = std::env::temp_dir().join(format!(
        "ear_repro_{tag}_{}_{nanos}.{ext}",
        std::process::id()
    ));
    fs::write(&path, bytes).map_err(|e| format!("write temp failed: {e}"))?;
    Ok(path)
}

fn build_pcm16_wav_multi(sample_rate: u32, channels: u16, frames: usize) -> Vec<u8> {
    let bits_per_sample: u16 = 16;
    let byte_rate = sample_rate * u32::from(channels) * 2;
    let block_align = channels * 2;
    let data_bytes = (frames * usize::from(block_align)) as u32;
    let riff_size = 36 + data_bytes;
    let mut buf = Vec::with_capacity((44 + data_bytes) as usize);
    buf.extend_from_slice(b"RIFF");
    buf.extend_from_slice(&riff_size.to_le_bytes());
    buf.extend_from_slice(b"WAVE");
    buf.extend_from_slice(b"fmt ");
    buf.extend_from_slice(&16_u32.to_le_bytes());
    buf.extend_from_slice(&1_u16.to_le_bytes());
    buf.extend_from_slice(&channels.to_le_bytes());
    buf.extend_from_slice(&sample_rate.to_le_bytes());
    buf.extend_from_slice(&byte_rate.to_le_bytes());
    buf.extend_from_slice(&block_align.to_le_bytes());
    buf.extend_from_slice(&bits_per_sample.to_le_bytes());
    buf.extend_from_slice(b"data");
    buf.extend_from_slice(&data_bytes.to_le_bytes());
    for i in 0..frames {
        let s_ch2 = ((TAU * 500.0 * (i as f64) / f64::from(sample_rate)).sin() * 0.8 * 32_767.0)
            .round() as i16;
        for ch in 0..channels {
            let v = if ch == 2 { s_ch2 } else { 0_i16 };
            buf.extend_from_slice(&v.to_le_bytes());
        }
    }
    buf
}

pub fn mac_069() -> ProbeResult {
    let mut full_in = Vec::with_capacity(2048 * 2);
    for i in 0..2048 {
        let s = (TAU * 1000.0 * (i as f64) / 44_100.0).sin() as f32;
        full_in.push(s);
        full_in.push(s);
    }
    let mut streamed = StreamingResampler::new(44_100, 48_000);
    let mut chunk_a = Vec::new();
    let mut chunk_b = Vec::new();
    streamed.process_interleaved(&full_in[..1024 * 2], &mut chunk_a);
    streamed.process_interleaved(&full_in[1024 * 2..], &mut chunk_b);
    streamed.flush(&mut chunk_b);
    let mut combined = Vec::with_capacity(chunk_a.len() + chunk_b.len());
    combined.extend_from_slice(&chunk_a);
    combined.extend_from_slice(&chunk_b);

    let mut oneshot = StreamingResampler::new(44_100, 48_000);
    let mut ref_all = Vec::new();
    oneshot.process_interleaved(&full_in, &mut ref_all);
    oneshot.flush(&mut ref_all);

    let chunked_frames = combined.len() / 2;
    let ref_frames = ref_all.len() / 2;
    let max_diff = combined
        .iter()
        .zip(ref_all.iter())
        .map(|(a, b)| (a - b).abs())
        .fold(0.0_f32, f32::max);
    let boundary_idx = chunk_a.len().saturating_sub(2);
    let boundary_l0 = combined.get(boundary_idx).copied().unwrap_or(0.0);
    let boundary_l1 = combined.get(boundary_idx + 2).copied().unwrap_or(0.0);
    let ref_l0 = ref_all.get(boundary_idx).copied().unwrap_or(0.0);
    let ref_l1 = ref_all.get(boundary_idx + 2).copied().unwrap_or(0.0);
    let boundary_step_err = ((boundary_l1 - boundary_l0) - (ref_l1 - ref_l0)).abs();
    let src = read_app_file_or_empty("src/signal_source.rs");
    let has_stateful = src.contains("StreamingResampler") || src.contains("StereoResampler");
    let fixed =
        has_stateful && chunked_frames == ref_frames && max_diff < 1e-5 && boundary_step_err < 1e-5;
    ProbeResult::from_check(
        "MAC-069",
        fixed,
        "chunked_resampler_phase_continuity",
        format!(
            "chunked_frames={chunked_frames} vs ref={ref_frames}, max_diff={max_diff:.2e}, boundary_step_err={boundary_step_err:.2e}, stateful={has_stateful}"
        ),
        "stateful streaming resampler preserves fractional phase across chunks without drift",
    )
}

pub fn mac_070() -> ProbeResult {
    let n = 4096_usize;
    let mut input = Vec::with_capacity(n * 2);
    for i in 0..n {
        let s = (TAU * 30_000.0 * (i as f64) / 96_000.0).sin() as f32;
        input.push(s);
        input.push(s);
    }
    let mut out = Vec::new();
    resample_stereo_linear(&input, 96_000, 48_000, &mut out);
    let mut alias_energy = 0.0_f64;
    let out_frames = out.len() / 2;
    for i in 0..out_frames {
        let l = f64::from(out[i * 2]);
        alias_energy += l * l;
    }
    let alias_rms_db = 20.0
        * (alias_energy / (out_frames.max(1) as f64))
            .sqrt()
            .max(1e-12)
            .log10();
    ProbeResult::from_check(
        "MAC-070",
        alias_rms_db < -24.0,
        "downsample_antialiasing_db",
        format!("30kHz_at_96k_aliased_to_48k_rms={alias_rms_db:.2} dBFS"),
        "downsampling attenuates ultrasonic content above dst Nyquist by >= 24 dB",
    )
}

pub fn mac_071() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn pump_file_ring");
    let unsafe_check = body.contains("available_frames() >= 2048")
        && body.contains("let _ = self.file_prod.push_interleaved");
    let mut out = Vec::new();
    let in_1024 = vec![0.1_f32; 1024 * 2];
    resample_stereo_linear(&in_1024, 44_100, 192_000, &mut out);
    let expanded_frames = out.len() / 2;
    ProbeResult::from_check(
        "MAC-071",
        !unsafe_check,
        "upsample_ring_overflow_truncation",
        format!("fixed_2048_check_drops_excess={unsafe_check}, 1024f_44k_to_192k_expands_to={expanded_frames}f"),
        "file pump sizes decode chunks or retains overflow remainder so upsampled frames are never dropped",
    )
}

pub fn mac_072() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn seek_file_seconds");
    let flushes_ring = body.contains("FlushFileRing")
        || body.contains("ResetDsp")
        || body.contains("reset_loudness")
        || body.contains("seek_generation");
    ProbeResult::from_check(
        "MAC-072",
        flushes_ring,
        "seek_flushes_ring_and_resets_state",
        format!("seek_flushes_stale_ring_and_dsp={flushes_ring}"),
        "seek_file_seconds flushes buffered file frames and resets DSP/loudness states",
    )
}

pub fn mac_073() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn open_audio_file");
    let resets_on_open = body.contains("ResetDsp")
        || body.contains("FlushFileRing")
        || body.contains("reset_loudness");
    ProbeResult::from_check(
        "MAC-073",
        resets_on_open,
        "open_file_flushes_prev_track",
        format!("open_audio_file_resets_ring_and_r128={resets_on_open}"),
        "open_audio_file flushes old file ring and resets DSP/EBU R128 states",
    )
}

pub fn mac_074() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn pump_file_ring");
    let abrupt_eof_stop =
        body.contains("if frames == 0 {") && body.contains("RtCommand::SetFilePlaying(false)");
    let has_drain_eof =
        src.contains("file_eof") || src.contains("FileEof") || src.contains("draining");
    ProbeResult::from_check(
        "MAC-074",
        !abrupt_eof_stop || has_drain_eof,
        "non_looping_eof_drain_tail",
        format!("stops_immediately_at_decoder_eof={abrupt_eof_stop}, drains_buffered_tail={has_drain_eof}"),
        "non-looping playback lets RT consumer drain remaining file_ring frames before stopping",
    )
}

pub fn mac_075() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn pump_file_ring");
    let swallows_decode_err = body.contains("let Ok(frames) = src.read_stereo_interleaved")
        && body.contains("else {\n                break;\n            };");
    ProbeResult::from_check(
        "MAC-075",
        !swallows_decode_err && !src.is_empty(),
        "midstream_decode_error_reporting",
        format!("silently_breaks_on_decode_err={swallows_decode_err}"),
        "mid-stream decode error halts playback and reports error to last_status",
    )
}

pub fn mac_076() -> ProbeResult {
    let src = read_app_file_or_empty("src/audio_engine.rs");
    let body = extract_fn_body(&src, "fn file_position_secs");
    let subtracts_buffered = body.contains("played")
        || body.contains("buffered")
        || body.contains("saturating_sub")
        || body.contains("audible_frames");
    ProbeResult::from_check(
        "MAC-076",
        subtracts_buffered,
        "audible_playhead_cursor_accuracy",
        format!("accounts_for_buffered_ring_latency={subtracts_buffered}"),
        "file_position_secs tracks audible played frames instead of read-ahead decoder cursor",
    )
}

pub fn mac_077() -> ProbeResult {
    let src = read_app_file_or_empty("src/signal_source.rs");
    let body = extract_fn_body(&src, "fn mix_planar_to_stereo");
    let per_chunk_alloc = body.contains("let mut l_buf = vec![0.0_f32; frames];")
        && body.contains("let mut r_buf = vec![0.0_f32; frames];");
    ProbeResult::from_check(
        "MAC-077",
        !per_chunk_alloc && !body.is_empty(),
        "foa_chunk_scratch_reuse",
        format!("allocates_two_vecs_per_foa_chunk={per_chunk_alloc}"),
        "4ch FOA fold-down reuses pre-allocated scratch buffers on LocalAudioFileSource",
    )
}

pub fn mac_078() -> ProbeResult {
    let wav_6ch = build_pcm16_wav_multi(48_000, 6, 1024);
    let mut center_energy = 0.0_f64;
    if let Ok(path) = temp_test_file("6ch", "wav", &wav_6ch) {
        if let Ok(mut src) = LocalAudioFileSource::open(&path) {
            let mut out = Vec::new();
            if src.read_stereo_interleaved(1024, &mut out).is_ok() {
                for &s in &out {
                    center_energy += f64::from(s) * f64::from(s);
                }
            }
        }
        let _ = fs::remove_file(&path);
    }
    let src_code = read_app_file_or_empty("src/signal_source.rs");
    let foa_opt_in = src_code.contains("set_foa_enabled") || src_code.contains("foa_enabled");
    ProbeResult::from_check(
        "MAC-078",
        center_energy > 1.0 && foa_opt_in,
        "multichannel_downmix_and_foa_opt_in",
        format!(
            "6ch_center_channel_energy_in_stereo={center_energy:.4}, foa_configurable={foa_opt_in}"
        ),
        "5.1/6ch downmix preserves Center/LFE/Surrounds and 4ch FOA decoding is configurable",
    )
}

pub fn mac_079() -> ProbeResult {
    let sph = build_test_sphere_bytes(48_000, 440.0, 2048);
    let mut pos_after_oob = 0_u64;
    if let Ok(path) = temp_test_file("oob", "sph", &sph) {
        if let Ok(mut src) = LocalAudioFileSource::open(&path) {
            let _ = src.seek_frame(999_999);
            pos_after_oob = src.position_frames();
        }
        let _ = fs::remove_file(&path);
    }
    ProbeResult::from_check(
        "MAC-079",
        pos_after_oob <= 2048,
        "seek_frame_oob_position_clamp",
        format!("position_frames_after_seek_999999={pos_after_oob} (total=2048)"),
        "seek_frame clamps position_frames to actual total_frames instead of storing OOB value",
    )
}

pub fn mac_080() -> ProbeResult {
    let wav_zero_sr = build_test_wav_bytes(0, 1000.0, 64);
    let sph_zero_sr = build_test_sphere_bytes(0, 440.0, 64);
    let wav_sr_field = if wav_zero_sr.len() >= 28 {
        u32::from_le_bytes([
            wav_zero_sr[24],
            wav_zero_sr[25],
            wav_zero_sr[26],
            wav_zero_sr[27],
        ])
    } else {
        0
    };
    let sph_has_zero = String::from_utf8_lossy(&sph_zero_sr[..256.min(sph_zero_sr.len())])
        .contains("sample_rate -i 0");
    let src_code = read_app_file_or_empty("src/signal_source.rs");
    let guarded = wav_sr_field > 0
        && !sph_has_zero
        && !src_code.contains("(frames * usize::from(block_align)) as u32");
    ProbeResult::from_check(
        "MAC-080",
        guarded,
        "test_stream_builders_zero_sr_and_overflow",
        format!("wav_sr_for_0={wav_sr_field}, sph_wrote_sr_0={sph_has_zero}"),
        "WAV/SPHERE builders clamp sample_rate >= 1 and use checked u32 byte-size arithmetic",
    )
}

pub fn run_all() -> Vec<ProbeResult> {
    vec![
        mac_069(),
        mac_070(),
        mac_071(),
        mac_072(),
        mac_073(),
        mac_074(),
        mac_075(),
        mac_076(),
        mac_077(),
        mac_078(),
        mac_079(),
        mac_080(),
    ]
}
