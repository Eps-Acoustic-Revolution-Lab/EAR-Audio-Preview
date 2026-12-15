# EAR Monitor — Native Rust macOS Standalone Audio Monitoring App

An isolated exploration of a native macOS pro-audio monitoring cockpit built in pure Rust (`#![forbid(unsafe_code)]`) on top of EAR Audio Preview's shared Rust DSP crates (`ear-core`, `ear-dsp`, `ear-codecs`, `ear-analysis`, `ear-spatial`), with **zero** GUI or CoreAudio dependencies added to `rust/Cargo.toml` or `rust/crates/*` (preserving the Remote SSH headless invariant on the core engine workspace).

## Architecture

```
┌──────────────────────────────┐     rtrb (lock-free SPSC)     ┌───────────────────────────────┐
│  CoreAudio Input (cpal)      │ ────────────────────────────► │                               │
│  (Mic / Interface / BlackHole│                               │  Real-Time Audio Callback     │
└──────────────────────────────┘                               │  (ZERO allocs / ZERO locks)   │
                                                               │                               │
┌──────────────────────────────┐     rtrb (file PCM ring)      │  • Source selector            │
│  Local File Stream Decoder   │ ────────────────────────────► │  • HPF / LPF (Butterworth)    │
│  ear-codecs (Symphonia / SPH)│                               │  • Master Gain (5 ms smooth)  │
│  + ear-spatial FOA 4ch->L/R  │                               │  • Headphone PEQ (ear-dsp)    │
└──────────────────────────────┘                               │  • 5-Band Crossover Solo/Mute │
                                                               │  • 6-Mode Monitoring Matrix   │
┌──────────────────────────────┐     rtrb (Copy RtCommand)     │  • Brickwall Safety Limiter   │
│  Native macOS Cockpit UI     │ ────────────────────────────► │                               │
│  eframe / egui (60 fps GPU)  │                               └───────┬───────────────┬───────┘
│  • Level Meters (L/R & M/S)  │ ◄─────────────────────────────        │               │
│  • Log Spectrum (RealFft)    │     rtrb (telemetry ring)             │               ▼
│  • Goniometer + Phase Corr   │                                       │      CoreAudio Output
│  • Live EBU R128 (ebur128)   │                                       │      (Muted by default
└──────────────────────────────┘                                       │       on Live Input!)
```

### Module Layout (`apps/ear-macos-monitor/src/`)

| Module | Role |
|---|---|
| `audio_devices.rs` | Real macOS CoreAudio device discovery via `cpal`, virtual loopback detection (`BlackHole`, `Loopback`, `Aggregate`), sample-rate/channel capability inspection |
| `signal_source.rs` | Live CoreAudio input `rtrb` bridge, streaming `ear-codecs` (`SymphoniaStreamDecoder` + `SphereStreamDecoder`) with 4-ch FOA downmix (`ear-spatial`), calibrated signal generator (`1 kHz`, `440 Hz`, `Phase-Inverted`, `Pink Noise`) |
| `monitor_dsp.rs` | Zero-allocation RT DSP chain: 6-mode matrix (`L/R`, `Swap`, `L`, `R`, `Mid`, `Side`), 5-band 4th-order Butterworth crossover solo/mute (`20/60/240/900/5000/24000 Hz`), HPF/LPF, AutoEq/EqualizerAPO PEQ (`ear-dsp`), smoothed gain, brickwall safety limiter |
| `metering.rs` | Lock-free 60 Hz telemetry consumer: live `ebur128` (`LUFS-M/S/I`, `LRA`, `True Peak`, `PLR` + 18 s trace), Peak/RMS/2s Peak-Hold/Clip LED (L/R & M/S), 2048-pt log spectrum (`ear-dsp::RealFftEngine`, tilt, A/Z weighting), goniometer (`Polar Sample` & `Lissajous`), broadband + 32-band phase correlation |
| `audio_engine.rs` | Coordinates `cpal` CoreAudio streams, `rtrb` command/file/input/telemetry rings, and feedback-safety output muting |
| `ui/*` | Atomic `<= 300 L` native `egui` modules: `app.rs`, `top_bar.rs`, `matrix_bar.rs`, `level_meter.rs`, `spectrum_view.rs`, `goniometer_view.rs`, `loudness_view.rs`, `theme.rs` |
| `cli.rs` / `main.rs` | Native GUI launcher plus `--list-devices`, `--self-test`, and `--bench-rt` headless verification commands |

## Capturing macOS System Audio with BlackHole

`ear-macos-monitor` automatically detects virtual loopback devices (verified live on this host with **`BlackHole 2ch`** at 44.1–192 kHz and **`Pro Tools Aggregate I/O`**).

1. Install BlackHole 2ch (`brew install blackhole-2ch`).
2. Open **Audio MIDI Setup** on macOS and create a **Multi-Output Device** combining your primary speakers/headphones and **BlackHole 2ch** (enable drift correction on BlackHole).
3. Select that Multi-Output Device as macOS System Output.
4. Launch `EAR Monitor` (or `./apps/ear-macos-monitor/dist/EAR Monitor.app`), choose **`LIVE INPUT`**, and pick **`[LOOP] BlackHole 2ch`** in the **IN** dropdown.
5. Leave **`PASSTHROUGH: MUTED (SAFE)`** enabled (default) so you hear audio via macOS Multi-Output without double-monitoring or feedback while meters, spectrum, goniometer, and EBU R128 track system audio at 60 fps.
6. If monitoring a hardware DAC/interface directly through EAR Monitor's Headphone EQ / 5-band solo / M-S matrix, select the interface input/output and explicitly arm **PASSTHROUGH** (protected by the default `-0.3 dBFS` brickwall limiter).

## Measured Real-Time Performance (`--bench-rt`)

Measured on Apple Silicon macOS with the **entire RT chain active** (`HPF + LPF + 5-band AutoEq PEQ + 5-band crossover + Matrix + Brickwall Limiter + rtrb telemetry push`, 4,000 iterations @ 48 kHz):

| Block Size @ 48 kHz | RT Callback Budget | Min (µs) | Mean (µs) | p95 (µs) | p99 (µs) | Mean % Budget | p99 % Budget |
|---|---:|---:|---:|---:|---:|---:|---:|
| **128 frames** (2.67 ms) | 2,666.7 µs | 4.21 | **4.67** | 5.08 | **5.67** | **0.18%** | **0.21%** |
| **256 frames** (5.33 ms) | 5,333.3 µs | 8.92 | **9.36** | 10.08 | **13.58** | **0.18%** | **0.25%** |

At **< 0.26% p99 CPU budget**, the real-time DSP callback has > 380x headroom at 128-frame ultra-low-latency CoreAudio buffer sizes.

## Verification & Packaging

```sh
# Build & test
cargo build --release --manifest-path apps/ear-macos-monitor/Cargo.toml
cargo test --release --manifest-path apps/ear-macos-monitor/Cargo.toml
cargo clippy --manifest-path apps/ear-macos-monitor/Cargo.toml --all-targets -- -D warnings
cargo fmt --manifest-path apps/ear-macos-monitor/Cargo.toml --check

# Headless CLI checks
./apps/ear-macos-monitor/target/release/ear-macos-monitor --list-devices
./apps/ear-macos-monitor/target/release/ear-macos-monitor --self-test
./apps/ear-macos-monitor/target/release/ear-macos-monitor --bench-rt

# Build runnable macOS .app bundle
./apps/ear-macos-monitor/scripts/bundle-macos-app.sh
open "apps/ear-macos-monitor/dist/EAR Monitor.app"
```

## Next Steps

- **CoreAudio Process Tap (macOS 14.2+)**: Add native `AudioHardwareCreateProcessTap` capture via an optional isolated macOS FFI crate so system/app audio can be monitored without installing BlackHole.
- **Native File Open Dialog & Recent Sessions**: Add native `NSOpenPanel` / `rfd` menu actions alongside drag-and-drop for audio files and AutoEq `.txt`/`.json` presets.
- **Offline Loudness & Spectrogram Drawer**: Reuse `ear-analysis::StreamingLoudnessAnalyzer` and `ear-stft` to inspect loaded files alongside the live cockpit.
- **Persistent Preferences**: Save last-used CoreAudio devices, Headphone EQ profile, spectrum tilt, and window layout under `~/Library/Application Support/EAR Monitor/`.
