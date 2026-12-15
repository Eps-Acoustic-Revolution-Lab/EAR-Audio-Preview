---
name: ear-rust-port-discipline
description: Port TypeScript, WebAssembly, or Essentia.js audio modules into pure Rust crates for EAR-Audio-Preview while upholding the Remote SSH playback invariant, crate DAG layering, golden numerical parity tolerances, and strict code guardrails. Use when creating or modifying any crate under rust/crates/, replacing Essentia.js DSP, or reviewing Rust audio engine changes.
---

# EAR Rust Port Discipline

Standard workflow for migrating EAR-Audio-Preview offline audio decoding, DSP, analysis, spatial rendering, and WAV export into pure Rust (`ear-core` + domain crates + `ear-engine`/`ear-wasm`).

## Non-Negotiable Architecture Invariants

### 1. Remote SSH Playback Invariant
- In VS Code Remote-SSH / WSL / Containers, the Extension Host and any native Rust sidecar run on the **remote headless server** with no local speakers.
- **Audio playback (`AudioContext`, Web Audio API, `AudioWorklet`) MUST stay strictly in the local VS Code webview (`src/webview/**`).**
- **NEVER** add OS audio output dependencies (`cpal`, `rodio`, `kira`, `portaudio`, `alsa`, `coreaudio-rs`, `wasapi`) to any Rust crate, and never reference `AudioContext` or native playback binaries from `src/extensionHost/**`. Mechanically enforced by `scripts/guards/check-layer-boundaries.mjs`.

### 2. Acyclic Crate Layering (DAG)
```
ear-core (units, EarError, ScratchArena, ChunkRingBuffer, CancellationToken, PlanarAudioChunk)
  ├── ear-protocol (EARB 24-byte binary framing + message schemas)
  ├── ear-dsp (RealFftEngine, window LUTs, sparse Mel, IEC weighting, biquad, waveform LOD, interpolation)
  │     ├── ear-stft (whole + chunked streaming STFT)
  │     └── ear-analysis (YIN-FFT, flux, equal-loudness, HPCP, Melodia salience, R128 loudness, GCC-PHAT alignment)
  ├── ear-codecs (header probe, symphonia streaming decoder, SPHERE, Ogg Opus)
  ├── ear-export (chunked gain/peak attenuation, streaming 16/24/32f WAV writer, mixdown/M-S/trim)
  └── ear-spatial (ACN/SN3D FOA rotation & stereo cardioid decode)
        └── Layer-3 adapters: ear-wasm (cdylib/wasm-bindgen) & ear-engine (EARB stdio sidecar + LRU tile cache)
```
- No upward or cyclic crate dependencies (checked by `cargo run -p ear-xtask -- check-crate-dag rust/crates`).

### 3. Toolchain & Code Constraints (Zero Exceptions)
- **Toolchain / MSRV Alignment**: Require `rustc >= 1.88` (current default `1.100.1` via `PATH="$HOME/.cargo/bin:$PATH"`) and keep `[workspace.package] rust-version = "1.88"` aligned across all standalone and workspace manifests (`edition = "2021"`, targets `aarch64-apple-darwin` + `wasm32-unknown-unknown`). A stale lower `rust-version` triggers `clippy::incompatible_msrv` on `is_multiple_of` (1.87) / `slice::as_chunks_mut` (1.88), while raising to `1.88` enables `clippy::manual_is_multiple_of` and `clippy::chunks_exact_to_as_chunks`; prune unused workspace/crate dependencies cleanly under Cargo 1.100.
- **Rustup Rollback Recovery**: If an in-place `rustup update stable` rolls back on missing `share/doc/...` files, never wipe active toolchains mid-build — install side-by-side instead:
  ```bash
  rustup toolchain install <ver> --target wasm32-unknown-unknown --component clippy --component rustfmt
  rustup default <ver>
  ```
- **Zero code comments**: 0 `//`, `/* */`, `///`, or `//!` tokens in every `.rs` file. Use descriptive newtypes (`SampleRateHz`, `DbFs`, `FrameIndex`), enums, and small pure functions.
- **File size**: `<= 1000` raw lines per file (target `<= 350` lines).
- **Loop nesting**: `<= 3` levels per function (target `<= 2`).
- **Safety**: `#![forbid(unsafe_code)]`; no `unwrap()`, `expect()`, or `panic!()` in library code; propagate typed `EarError`.

## Golden Numerical Parity Tolerances

Every ported module MUST ship automated tests against analytical reference signals or real codec fixtures (`src/__fixtures__/codec-compatibility/`) before parity sign-off:

| Domain | Reference | Max Allowed Error |
|---|---|---|
| STFT magnitude spectrum (Hann / Blackman-Harris) | Analytical sine & impulse | `<= 1e-4 dB` (`<= 1e-6 dB` chunk vs whole) |
| IEC 61672 A-weighting & K-weighting | Analytical transfer function | `<= 1e-6 dB` |
| Pitch F0 (YIN-FFT / Melodia salience) | Pure sine & harmonic complex | `<= 0.5%` relative Hz error |
| EBU R128 Integrated / Momentary / Short-Term LUFS | ITU-R BS.1770 `-23 LUFS` reference | `<= 0.05 LU` |
| Pairwise Audio Alignment (GCC-PHAT + Polarity) | Integer-shifted & inverted pairs | `0` samples lag error, exact polarity |
| WAV 16/24/32f Export | Reference RIFF header + PCM bytes | Bit-exact |
| FOA Rotation & Cardioid Matrix | `src/webview/utils/foaMath.ts` | `<= 1e-6` |

### Known Legacy TS & Codec Parity Nuances
- **IEC 61672 A-weighting pole precision**: `src/shared/aWeighting.ts` uses rounded poles (`20.6/107.7/737.9/12194` + `+2.0 dB`), whereas `src/webview/utils/frequencyWeightedRms.ts` uses exact IEC 61672-1 poles (`20.598997/107.65265/737.86223/12194.217` normalized at 1 kHz, differing by `0.0023 dB` at 100 Hz). Rust exposes both exact (`a_weighting_db`) and approximate (`a_weighting_approx_db`); parity tests targeting `<= 1e-6 dB` must explicitly declare which formula they compare against.
- **Modified Akima tiny knot sets (`n == 2` / `n == 3`)**: `src/webview/utils/modifiedAkima.ts` reads `mExt[3]`/`mExt[4]` before `mExt[n+1]` is populated; handle `n == 2` linearly and compute `m_ext[1]` before `m_ext[0]` in Rust to avoid distorted boundary slopes.
- **JS `Math.round` vs Rust `f64::round` WAV quantization**: JS `Math.round(x)` rounds half toward `+Infinity` (`(x + 0.5).floor()`), whereas Rust `f64::round()` rounds half away from zero; use `(scaled + 0.5).floor()` for bit-exact parity with `src/webview/encoder.ts` on 8-bit/24-bit WAV output.
- **Symphonia M4A/AAC metadata priming**: `CodecParameters.channels` / `sample_rate` can be `None` on real FFmpeg M4A/ADTS AAC streams (`src/__fixtures__/codec-compatibility/reference-stereo-48000.m4a`) until packet 0 is decoded. Check `channel_layout` and decode at most one priming packet (buffering its PCM frames for subsequent reads) instead of failing or decoding the whole file.
- **Symphonia packet-boundary accurate seek**: `FormatReader::seek(SeekMode::Accurate, ...)` lands on the preceding packet (`SeekedTo { actual_ts <= required_ts }`). After `decoder.reset()`, discard `required_ts.saturating_sub(actual_ts)` decoded frames for sample-accurate streaming seek.
- **Essentia vs Ooura window coefficients & symmetry (`44.6 dB` trap)**: `src/shared/stftEssentiaCompute.ts` uses Essentia's symmetric `"blackmanharris62"` (3-term `0.44959 - 0.49364 cos + 0.05677 cos(2p)`) and symmetric `"hamming"` (`0.53836 - 0.46164 cos`), whereas `src/shared/comparisonDsp.ts` uses symmetric 4-term Blackman-Harris-92 (`0.35875 - 0.48829 cos + 0.14128 cos(2p) - 0.01168 cos(3p)`) and `0.54 - 0.46 cos`. Both pipelines use `WindowSymmetry::Symmetric` (not `Periodic`). Always match each target pipeline's exact window coefficients and symmetry in `ear-engine`.

## Verification Gate Checklist

Run every gate before requesting `@verifier-rust`:

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --release
cargo clippy --all-targets -- -D warnings
cargo run -p ear-xtask -- check-all rust/crates
node scripts/guards/run-all.mjs
```
