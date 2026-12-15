#![forbid(unsafe_code)]

use std::error::Error;
use std::io::Cursor;
use std::path::Path;
use std::time::Instant;

use ear_codecs::{scan_ogg_opus_single_pass, SphereStreamDecoder};

fn make_sphere_blob(channels: usize, frames: usize, bytes_per_sample: usize) -> Vec<u8> {
    let order = match bytes_per_sample {
        1 => "0",
        2 => "01",
        3 => "012",
        _ => "0123",
    };
    let hdr = format!(
        "NIST_1A\n   1024\nchannel_count -i {channels}\nsample_count -i {frames}\nsample_rate -i 48000\nsample_n_bytes -i {bytes_per_sample}\nsample_sig_bits -i {}\nsample_byte_format -s{bytes_per_sample} {order}\nsample_coding -s3 pcm\nend_head\n",
        bytes_per_sample * 8
    );
    let payload_len = channels * frames * bytes_per_sample;
    let mut data = vec![b' '; 1024 + payload_len];
    data[..hdr.len()].copy_from_slice(hdr.as_bytes());
    for (idx, byte) in data[1024..].iter_mut().enumerate() {
        *byte = (idx.wrapping_mul(31) & 0xff) as u8;
    }
    data
}

fn bench_sphere(
    label: &str,
    channels: usize,
    frames: usize,
    bytes_per_sample: usize,
) -> Result<(), Box<dyn Error>> {
    let blob = make_sphere_blob(channels, frames, bytes_per_sample);
    let mut scratch = Vec::new();
    let runs = 5usize;
    let mut best_ms = f64::MAX;
    let mut sum_ms = 0.0f64;
    let mut checksum = 0.0f64;
    for _ in 0..runs {
        let start = Instant::now();
        let mut dec = SphereStreamDecoder::new(Cursor::new(blob.as_slice()))?;
        let mut total = 0usize;
        while dec.next_chunk_into(16_384, &mut scratch)? > 0 {
            total += scratch[0].len();
            checksum += f64::from(scratch[0][0]);
        }
        let ms = start.elapsed().as_secs_f64() * 1000.0;
        best_ms = best_ms.min(ms);
        sum_ms += ms;
        assert_eq!(total, frames);
    }
    println!(
        "{label}: mean={:.2}ms min={:.2}ms scratch_kb={:.1} checksum={:.3}",
        sum_ms / runs as f64,
        best_ms,
        (16_384 * channels * 4) as f64 / 1024.0,
        checksum
    );
    Ok(())
}

fn bench_ogg_opus_crc() -> Result<(), Box<dyn Error>> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../src/__fixtures__/codec-compatibility/reference-stereo-48000-12s.opus");
    let single = std::fs::read(path)?;
    let target_bytes = 10 * 1024 * 1024;
    let repeats = (target_bytes / single.len()).max(1);
    let runs = 5usize;
    let mut sum_ms = 0.0f64;
    let mut best_ms = f64::MAX;
    let mut total_bytes = 0usize;
    let mut total_samples = 0u64;
    for _ in 0..runs {
        let start = Instant::now();
        total_bytes = 0;
        total_samples = 0;
        for _ in 0..repeats {
            let scan = scan_ogg_opus_single_pass(&single)?;
            total_bytes += single.len();
            total_samples += scan.total_samples_48k;
        }
        let ms = start.elapsed().as_secs_f64() * 1000.0;
        best_ms = best_ms.min(ms);
        sum_ms += ms;
    }
    println!(
        "ogg_opus.singlePassCrc.10mb: mean={:.2}ms min={:.2}ms bytes={total_bytes} samples={total_samples}",
        sum_ms / runs as f64,
        best_ms
    );
    Ok(())
}

fn main() -> Result<(), Box<dyn Error>> {
    bench_sphere("sphere.24bit.60sStereo.chunked16k", 2, 48_000 * 60, 3)?;
    bench_sphere("sphere.32bit.30s4ch.chunked16k", 4, 48_000 * 30, 4)?;
    bench_ogg_opus_crc()?;
    Ok(())
}
