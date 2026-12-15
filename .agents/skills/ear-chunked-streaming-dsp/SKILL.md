---
name: ear-chunked-streaming-dsp
description: Design, implement, and benchmark chunked streaming FFT, STFT, feature, loudness, and export DSP pipelines in Rust and TypeScript for EAR-Audio-Preview. Use when building or refactoring offline audio processing over long recordings (60s-300s @ 48kHz), eliminating whole-buffer RAM spikes, implementing overlap-hop framing with reusable scratch arenas, or comparing whole-buffer vs chunked-streaming performance.
---

# EAR Chunked Streaming DSP

Design every long-audio DSP pipeline in EAR-Audio-Preview as a fixed-chunk streaming processor so working memory stays `O(window_size + chunk_size)` instead of `O(total_samples)` and hot loops stay L1/L2 cache-resident.

## When Chunked Streaming Is Required

- **Always chunk** any offline processor operating on full recordings (`>= 10s` at 48 kHz): STFT spectrograms, Mel spectrograms, F0/onset sequence features, HPCP chroma, predominant pitch salience, EBU R128 loudness + 4x True Peak, waveform LOD pyramids, FOA-to-stereo offline renders, and WAV export.
- **Whole-buffer baseline** is kept only as an A/B reference (`ear-stft/src/whole.rs`) or for inherently tiny buffers (`< 1s` / single FFT frame).

## Core Architecture Pattern

### 1. Overlap-Hop Ring Buffer (`ChunkRingBuffer` / `ChunkFramer`)
- Ingest fixed-size PCM chunks (default `16,384` to `65,536` samples per channel).
- Retain only `window_size` overlap history between chunks (for STFT / YIN-FFT / HPCP / Flux).
- For centered framing (`center = frame_idx * hop`), pad `window_size / 2` zeros at stream start and flush `window_size / 2` trailing zeros on `finish()` so frame count and timestamps match whole-buffer framing exactly.

### 2. Zero Per-Frame Heap Allocation (`ScratchArena`)
- Preallocate all frame work buffers once per processor or per Rayon worker thread:
  - windowed time-domain buffer (`window_size`)
  - real-to-complex FFT scratch + complex spectrum buffer (`window_size / 2 + 1`)
  - magnitude / power scratch and sparse Mel accumulator
- Never allocate `Vec`, `Float32Array`, or WASM vectors inside a frame loop (mechanically checked by `scripts/guards/check-perf-antipatterns.mjs`).

### 3. Frequency-Band Bin Pruning & Sparse Projections
- Compute only bins `[min_bin, max_bin)` needed for the target frequency range instead of full `[0, window_size / 2)` when frequency-zoomed (eliminates `PERF-027`).
- Store triangular Mel / filterbank weights as sparse `(start_bin, weights)` intervals rather than dense `[n_mels x n_bins]` matrices (eliminates >95% zero multiplications, `PERF-033`).

### 4. Single-Pass Fused Pipelines & Cooperative Cancellation
- Fuse analyzers that share identical FFT frames (e.g., F0 YIN-FFT + spectral flux in `ear-analysis/src/sequence.rs`; Integrated/Momentary/Short-Term LUFS + True Peak in one `ebur128` pass).
- Check `CancellationToken` (`Arc<AtomicBool>`) at chunk boundaries in Rust.
- In browser/JS fallback paths, yield cooperatively only by wall-clock time budget (`performance.now() - lastYieldMs >= 12`), never unconditionally per chunk (`PERF-082`).

### 5. Parallelism, Output Pre-Sizing & Inner-Loop Hotspots
- Parallelize across independent **chunk batches** or frame slices inside a bounded chunk (via `rayon::par_iter` with thread-local scratch and `with_min_len(4)`), never by cloning the full recording per thread.
- **Avoid the collect Amdahl + Vec-growth trap**: pre-reserve collected spectrogram output (`reserve_samples`), default to `65,536`-sample chunks, and parallelize post-pass `log10` dB conversion (`par_chunks_mut(16384)`). Prefer streaming sink callbacks (`push_chunk_with_sink`) whenever callers do not need a full materialized matrix (constant O(1) ~5.2 MiB peak RSS from 60s to 300s).
- **Eliminate inner-loop transcendentals**: in harmonic/salience scatter loops (e.g. Melodia), factor `log2(f / h)` into `log2(f) - HARMONIC_BIN_OFFSETS[h]`, replace per-bin `cos(0.5 * pi * d)` with a small L1-resident `cos^2` LUT (129 entries), and prune peaks below `-40 dB` (`0.01 * max_mag`).
- **Numerical stability pitfalls**:
  - **YIN-FFT Hann autocorrelation decay**: `IRFFT(|FFT(x * w)|^2)` multiplies autocorrelation by Hann window autocorrelation `r_w(tau) / r_w(0)`. Zero DC and normalize `r(tau)` by precomputed linear Hann `r_w(tau) / r_w(0)` to preserve low-F0 (80 Hz) confidence and parabolic accuracy.
  - **Fused residual null cancellation**: single-pass algebraic residual (`aa - gain * ab`) suffers IEEE-754 `f64` catastrophic cancellation on near-identical scaled pairs (`+inf dB` null). Keep single-pass stats for normal audio and trigger exact `sum((a - gain * b)^2)` refinement only when `algebraic <= aa * 1e-9`.

## Mandatory Proof Before Merging

1. **Numerical Parity (Chunked vs Whole-Buffer)**:
   - Chunked STFT vs whole-buffer STFT: max error `<= 1e-6 dB` (bit-for-bit or FP rounding only).
   - Analytical sine / impulse spectra: `<= 1e-4 dB`.
   - Streaming IIR equal-loudness filter: verify state continuity across chunk boundaries (`<= 1e-6` vs continuous whole-signal filter).
2. **Whole-vs-Chunk Benchmark Matrix**:
   - Measure `5s`, `60s`, and `300s` @ 48 kHz (mono and stereo where applicable).
   - Report wall time (ms), throughput (x realtime or MSamples/s), and peak RSS / heap allocation bytes for BOTH whole-buffer and chunked-streaming paths.
   - Reference Node baseline in `perf-audit/results.json`: 60s Essentia STFT `880.29ms / +43.8MB RSS`; 60s JS Ooura `145.40ms / 25.6MB alloc`; 60s Harmonic `4,779.43ms`; 300s Loudness `2,038.94ms / +175.8MB RSS`.
3. **Verification Commands**:
   ```bash
   cargo test --release
   node scripts/guards/run-all.mjs
   ```
