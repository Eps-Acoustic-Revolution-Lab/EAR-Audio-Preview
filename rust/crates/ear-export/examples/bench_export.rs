#![forbid(unsafe_code)]

use std::error::Error;
use std::io::{self, Cursor, Seek, SeekFrom, Write};
use std::time::Instant;

use ear_export::{
    encode_mid_side_chunk, export_planar_wav_streaming, OverloadPolicy, StreamingWavWriter,
    WavBitDepth, WavSpec,
};

struct CountingSink {
    pos: u64,
    len: u64,
    checksum: u64,
}

impl CountingSink {
    fn new() -> Self {
        Self {
            pos: 0,
            len: 0,
            checksum: 0,
        }
    }
}

impl Write for CountingSink {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let end = self.pos + buf.len() as u64;
        if end > self.len {
            self.len = end;
        }
        self.pos = end;
        if let Some(&first) = buf.first() {
            self.checksum = self.checksum.wrapping_add(u64::from(first));
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Seek for CountingSink {
    fn seek(&mut self, style: SeekFrom) -> io::Result<u64> {
        let next = match style {
            SeekFrom::Start(p) => p,
            SeekFrom::End(d) => (self.len as i64 + d).max(0) as u64,
            SeekFrom::Current(d) => (self.pos as i64 + d).max(0) as u64,
        };
        self.pos = next;
        Ok(next)
    }
}

fn synth_channels(channels: usize, frames: usize, amp: f32) -> Vec<Vec<f32>> {
    let mut out = Vec::with_capacity(channels);
    for ch in 0..channels {
        let mut buf = vec![0.0f32; frames];
        let freq = 220.0 + (ch as f32) * 110.0;
        let step = 2.0 * std::f32::consts::PI * freq / 48_000.0;
        for (i, sample) in buf.iter_mut().enumerate() {
            *sample = amp * ((i as f32) * step).sin();
        }
        out.push(buf);
    }
    out
}

fn bench_streaming_wav(
    label: &str,
    channels: &[Vec<f32>],
    bit_depth: WavBitDepth,
    overload: OverloadPolicy,
    baseline_ms: f64,
) -> Result<(), Box<dyn Error>> {
    let refs: Vec<&[f32]> = channels.iter().map(Vec::as_slice).collect();
    let runs = 5usize;
    let mut sum_ms = 0.0f64;
    let mut min_ms = f64::MAX;
    let mut total_bytes = 0u64;
    let mut scratch_bytes = 0usize;
    for _ in 0..runs {
        let start = Instant::now();
        let res = export_planar_wav_streaming(
            CountingSink::new(),
            &refs,
            48_000,
            bit_depth,
            overload,
            8_192,
        )?
        .ok_or("unexpected cancel")?;
        let ms = start.elapsed().as_secs_f64() * 1000.0;
        sum_ms += ms;
        min_ms = min_ms.min(ms);
        total_bytes = res.0.len;
        scratch_bytes = res.1;
    }
    let mean_ms = sum_ms / runs as f64;
    println!(
        "{label}: mean={mean_ms:.2}ms min={min_ms:.2}ms speedup={:.1}x vs {baseline_ms:.1}ms out_mb={:.2} scratch_kb={:.1}",
        baseline_ms / mean_ms,
        total_bytes as f64 / (1024.0 * 1024.0),
        scratch_bytes as f64 / 1024.0
    );
    Ok(())
}

fn bench_in_memory_vs_streaming_300s(channels: &[Vec<f32>]) -> Result<(), Box<dyn Error>> {
    let refs: Vec<&[f32]> = channels.iter().map(Vec::as_slice).collect();
    let expected_cap = 44 + channels[0].len() * channels.len() * 3;
    let start_mem = Instant::now();
    let mut w_mem = StreamingWavWriter::with_chunk_frames(
        Cursor::new(Vec::with_capacity(expected_cap)),
        WavSpec {
            sample_rate: 48_000,
            channels: channels.len() as u16,
            bit_depth: WavBitDepth::Pcm24,
        },
        8_192,
    )?;
    w_mem.write_planar_chunk(&refs)?;
    let vec_out = w_mem.finalize()?.into_inner();
    let mem_ms = start_mem.elapsed().as_secs_f64() * 1000.0;
    println!(
        "export.wav24.300sStereo.inMemoryVec: wall={mem_ms:.2}ms alloc_mb={:.2}",
        vec_out.capacity() as f64 / (1024.0 * 1024.0)
    );
    Ok(())
}

fn bench_mid_side_300s(stereo_300s: &[Vec<f32>]) -> Result<(), Box<dyn Error>> {
    let total = stereo_300s[0].len();
    let chunk = 16_384usize;
    let mut mid = vec![0.0f32; chunk];
    let mut side = vec![0.0f32; chunk];
    let runs = 5usize;
    let mut sum_ms = 0.0f64;
    let mut acc = 0.0f64;
    for _ in 0..runs {
        let start = Instant::now();
        let mut off = 0usize;
        while off < total {
            let end = (off + chunk).min(total);
            let len = end - off;
            encode_mid_side_chunk(
                &stereo_300s[0][off..end],
                &stereo_300s[1][off..end],
                &mut mid[..len],
                &mut side[..len],
            )?;
            acc += f64::from(mid[0]) + f64::from(side[0]);
            off = end;
        }
        sum_ms += start.elapsed().as_secs_f64() * 1000.0;
    }
    let mean_ms = sum_ms / runs as f64;
    println!(
        "export.midSideEncode.300sStereo.chunked16k: mean={mean_ms:.2}ms speedup={:.1}x vs 13.2ms scratch_kb={:.1} acc={acc:.3}",
        13.1856 / mean_ms,
        (chunk * 2 * 4) as f64 / 1024.0
    );
    Ok(())
}

fn main() -> Result<(), Box<dyn Error>> {
    let stereo_60s_hot = synth_channels(2, 48_000 * 60, 1.8);
    let stereo_300s = synth_channels(2, 48_000 * 300, 0.8);
    let ch8_60s = synth_channels(8, 48_000 * 60, 0.8);

    bench_streaming_wav(
        "export.overloadAttenuate.60sStereo",
        &stereo_60s_hot,
        WavBitDepth::Pcm16,
        OverloadPolicy::AttenuateToUnity,
        403.2611,
    )?;
    bench_streaming_wav(
        "export.wav24.300sStereo",
        &stereo_300s,
        WavBitDepth::Pcm24,
        OverloadPolicy::HardClip,
        143.1877,
    )?;
    bench_in_memory_vs_streaming_300s(&stereo_300s)?;
    bench_streaming_wav(
        "export.wav24.60s8ch",
        &ch8_60s,
        WavBitDepth::Pcm24,
        OverloadPolicy::HardClip,
        114.4799,
    )?;
    bench_streaming_wav(
        "export.wav16.60sStereo",
        &stereo_60s_hot,
        WavBitDepth::Pcm16,
        OverloadPolicy::HardClip,
        34.5471,
    )?;
    bench_streaming_wav(
        "export.wav32f.60sStereo",
        &stereo_60s_hot,
        WavBitDepth::Float32,
        OverloadPolicy::HardClip,
        14.7553,
    )?;
    bench_mid_side_300s(&stereo_300s)?;
    Ok(())
}
