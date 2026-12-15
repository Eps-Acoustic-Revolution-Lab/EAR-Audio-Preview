#![forbid(unsafe_code)]

use std::error::Error;
use std::time::Instant;

use ear_spatial::{FoaChannelOrder, FoaNormalization, FoaStereoProcessor};

fn main() -> Result<(), Box<dyn Error>> {
    let frames = 48_000 * 60;
    let mut ch = vec![vec![0.0f32; frames]; 4];
    for (c, buf) in ch.iter_mut().enumerate() {
        let freq = 200.0 + (c as f32) * 150.0;
        let step = 2.0 * std::f32::consts::PI * freq / 48_000.0;
        for (i, sample) in buf.iter_mut().enumerate() {
            *sample = 0.5 * ((i as f32) * step).sin();
        }
    }
    let refs = [
        ch[0].as_slice(),
        ch[1].as_slice(),
        ch[2].as_slice(),
        ch[3].as_slice(),
    ];
    let proc = FoaStereoProcessor::with_rotation(
        FoaChannelOrder::Wxyz,
        FoaNormalization::N3d,
        35.0,
        -15.0,
        5.0,
    );
    let runs = 6usize;
    let mut sum_ms = 0.0f64;
    let mut min_ms = f64::MAX;
    let mut acc = 0.0f64;
    for _ in 0..runs {
        let start = Instant::now();
        proc.process_streaming(&refs, 8_192, |l, r| {
            acc += f64::from(l[0]) + f64::from(r[0]);
            Ok(())
        })?;
        let ms = start.elapsed().as_secs_f64() * 1000.0;
        sum_ms += ms;
        min_ms = min_ms.min(ms);
    }
    let mean_ms = sum_ms / runs as f64;
    println!(
        "spatial.foaStereoMatrix.60s4ch.chunked8k: mean={mean_ms:.2}ms min={min_ms:.2}ms speedup={:.1}x vs 3.92ms scratch_kb={:.1} acc={acc:.3}",
        3.9204 / mean_ms,
        (8_192 * 2 * 4) as f64 / 1024.0
    );
    Ok(())
}
