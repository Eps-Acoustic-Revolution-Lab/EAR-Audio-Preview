
<div align="center">
  <img src="ear_audio.png" alt="EAR Audio Preview" width="110" />
  <h1>EAR Audio Preview</h1>
  <p>
    <strong>A professional-grade audio analysis tool in your IDE.</strong><br>
    <em>The studio-grade audio analysis, comparison, and monitoring suite—built right into VS Code & Cursor.</em>
  </p>

  <p>
    <a href="https://marketplace.visualstudio.com/items?itemName=Eps-Acoustic-Revolution-Lab.ear-audio-preview">
      <img src="https://img.shields.io/visual-studio-marketplace/v/Eps-Acoustic-Revolution-Lab.ear-audio-preview?style=for-the-badge&label=VS%20Marketplace&color=007ACC&logo=visual-studio-code" alt="Marketplace" />
    </a>
    <a href="https://open-vsx.org/extension/Eps-Acoustic-Revolution-Lab/ear-audio-preview">
      <img src="https://img.shields.io/open-vsx/v/Eps-Acoustic-Revolution-Lab/ear-audio-preview?style=for-the-badge&label=Open%20VSX&color=C160EF&logo=eclipseide" alt="Open VSX" />
    </a>
    <a href="https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/actions/workflows/ci.yml">
      <img src="https://img.shields.io/github/actions/workflow/status/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/ci.yml?style=for-the-badge&label=CI%20Build&logo=github" alt="CI" />
    </a>
    <a href="https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/LICENSE">
      <img src="https://img.shields.io/badge/License-MIT-F59E0B.svg?style=for-the-badge" alt="License: MIT" />
    </a>
  </p>

  <p>
    <strong>English</strong> · <a href="https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/README.zh-CN.md">简体中文</a>
  </p>

  <p>
    <a href="#-quick-start">Quick Start</a> ·
    <a href="#-see-it-in-action">Workflows</a> ·
    <a href="#whats-new">What's New (v0.8.1)</a> ·
    <a href="#-macos-standalone-app">macOS App</a> ·
    <a href="#-why-ear">Why EAR?</a> ·
    <a href="#-under-the-hood">Architecture</a> ·
    <a href="#-development">Development</a>
  </p>
</div>

<!-- github-showcase:start -->
<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="assets/demos/ear-showcase.svg#still">
  <img src="assets/demos/ear-showcase.svg" alt="EAR Audio Preview: GPU WebGL2 spectrogram, 8-track comparison with AutoEq, and live CQT spectrum with 180-degree polar stereo metering." width="960">
</picture>
<!-- github-showcase:end -->

> [!TIP]
> **Engineering Deep Dives:** Curious about how we achieve real-time DSP inside an editor? Explore our [Technical Blog](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/blog/README.md), covering everything from PAZ-inspired CQT spectrum design to anisotropic WebGL2 spectrogram rendering.

---

## ⚡ Overview

**Stop switching between your code editor and heavy external DAWs.**

**EAR Audio Preview** transforms VS Code and Cursor into a high-precision acoustic workstation. Whether you are evaluating generative AI audio models, curating speech datasets, debugging DSP pipelines, or reviewing mix revisions, EAR delivers real-time waveforms, GPU-accelerated spectrograms, live stereo imaging, and EBU R128 loudness metering directly where you build.

<div align="center">

`🎛️ 8-Track Parallel Comparison` · `🌈 WebGL2 STFT + CQT` · `📊 LUFS / LRA / True Peak` · `🎧 AutoEq Headphone Calibration` · `🔒 Local Audio Processing`

</div>

---

## 🚀 Quick Start

### 1. Installation

Search for **`EAR Audio Preview`** in your editor's Extensions panel (available on both [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=Eps-Acoustic-Revolution-Lab.ear-audio-preview) and [Open VSX Registry](https://open-vsx.org/extension/Eps-Acoustic-Revolution-Lab/ear-audio-preview)), or install instantly via CLI:

```sh
code --install-extension Eps-Acoustic-Revolution-Lab.ear-audio-preview
# or for Open VSX-based editors (e.g. VSCodium / Cursor)
codium --install-extension Eps-Acoustic-Revolution-Lab.ear-audio-preview
```

### 2. Master EAR in 60 Seconds

1. **Open & Audition:** Click any audio file and press Space to play. *(If another extension takes over, right-click the tab and select **Reopen Editor With… → Audio Preview**).*
2. **Inspect the Details:** Drag across the **STFT** plot to zoom into micro-transients. Switch to **Live Spec** for real-time frequency & stereo-field telemetry, or open **Loudness** to compute LUFS, pitch ($F_0$), and onset timelines.
3. **Multi-Track Comparison:** Select **2 to 8 mono/stereo files** in the Explorer, right-click, and choose **EAR Audio: Compare Files**. Play them in lockstep and toggle per-track mute/focus to compare what you hear.

> [!NOTE]
> **Pro Controls & Formats:** An interactive onboarding guide greets you on first launch (replay anytime via ? in the toolbar). In comparison view, use Ctrl/Cmd+Drag to zoom time, Shift+Drag to zoom frequency, and **Double-Click** to reset. Right-click any plot for layout and fullscreen toggles.
> **Supported Formats:** `WAV` · `MP3` · `AAC` · `OGG` · `FLAC` · `OPUS` · `M4A` · `SPH`
> 📖 [Full User Guide](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/usage.md) · ⚙️ [Settings Reference](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/configuration.md)

---

## 🎬 See It in Action

Inspect waveforms and anisotropic WebGL2 spectrograms, compare up to **eight tracks** on a synchronized timeline with AutoEq headphone calibration, and monitor CQT spectrum, stereo azimuth, and phase correlation in real time. See the [user guide](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/usage.md) for complete controls and workflows.

### A Complete Acoustic Inspection Suite

| Workspace Module | Core Capabilities |
| --- | --- |
| **🌊 STFT** | High-contrast waveforms & WebGL2 spectrograms; switch dynamically between `Linear`, `Log`, `Mel`, or `Hybrid` axes; synchronized multi-track zoom & fullscreen inspection. |
| **📈 Live Spec** | Real-time FFT & PAZ-inspired CQT analyzers, customizable peak-hold, 3-mode stereo goniometer, and frequency-dependent phase correlation during playback. |
| **🔊 Loudness** | Broadcast-standard `LUFS`, `LRA`, `PLR`, and `True Peak` metering; interactive loudness, pitch ($F_0$), and onset envelopes mapped to a shared timeline. |
| **✂️ Edit & Export** | Precision region selection; bounce individual clips or multi-track comparison mixes to WAV with custom sample rates, channel routing, and `PCM 8/16/24-bit` or `Float32` depth. |
| **🎧 Transport / Monitor** | Dedicated `L / R / M / S` channel matrix, 5-band crossover soloing, and built-in search/import for **AutoEq** headphone calibration profiles. |

---

<a id="whats-new"></a>

<!-- release:en:start -->
## What's new in v0.8.1

- **Native Rust Engine Built Right Into Marketplace & Open VSX Installs.** EAR Audio Preview now ships platform-specific packages (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`, plus a `web` fallback) with the prebuilt native Rust engine bundled inside — install once and enjoy native-speed analysis immediately, with zero local compilation or setup.
- **Full Rust-First Analysis Pipeline Across Single-File & Comparison Views.** STFT spectrograms (with parallel background precompute when opening files), offline EBU R128 loudness & True Peak, pitch ($F_0$), onset flux, and chroma/melody harmonic timelines now all run natively on the Rust engine by default across both single-file and multi-track comparison workflows.
- **Streamlined Settings with Automatic Engine Selection.** Replaced the legacy `Ooura / Essentia` FFT backend toggle with automatic DSP engine selection and a clear read-only status indicator (`Rust Native` / `WASM / JS Fallback`), so you always get the fastest engine available on your platform without manual tuning.
- **Loudness Analysis & Timeline Zoom Fixes.** Resolved an issue where single-file Loudness analysis could fail with `Could not analyze loudness.`, and restored the hover cursor guideline, live readout, and drag-to-zoom selection highlight on the Loudness & Feature timeline.
<!-- release:en:end -->

📜 [Explore Full Release History (CHANGELOG)](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/CHANGELOG.md)

---

## 🏆 Why EAR?

Most editor plugins stop at basic waveform playback. **EAR Audio Preview** is built for engineers and researchers who need to **hear and see** every artifact across multiple renders simultaneously.

| Core Capability | **EAR Audio Preview** | [audio-preview](https://marketplace.visualstudio.com/items?itemName=sukumo28.wav-preview) | [Audio Player](https://marketplace.visualstudio.com/items?itemName=huachao.audio-player) | [audioscope](https://marketplace.visualstudio.com/items?itemName=YongsooIm.audioscope) |
| :--- | :---: | :---: | :---: | :---: |
| **Multi-Track Parallel Comparison** | **✅ 8 Tracks · Linked Zoom** | Single file | Sequential only | 2-file A/B · Linked |
| **Time-Frequency Spectrogram (STFT)** | **✅ WebGL2 · Anisotropic** | ✅ Basic | Waveform only | ✅ Basic |
| **Real-Time Spectrum Analyzer** | **✅ FFT + CQT · Multi-Overlay** | — | — | — |
| **Stereo Imaging & Phase Diagnostics**<br><sub>3-mode Goniometer, Freq Correlation & M/S Meters</sub> | **✅ Full Suite** | — | — | — |
| **Loudness & Acoustic Feature Timelines**<br><sub>EBU R128 (LUFS / LRA / True Peak), Pitch ($F_0$) & Onsets</sub> | **✅ Full Suite** | — | — | LUFS / Peak only |
| **Sample-Accurate Alignment & Level Match**<br><sub>Auto delay/polarity compensation, RMS match & residual diff</sub> | **✅ Full Suite** | — | — | ✅ |
| **Studio Monitoring Matrix**<br><sub>`L/R/M/S` channel routing & 5-band crossover solo</sub> | **✅ Full Matrix** | — | — | — |
| **Reference Headphone Calibration**<br><sub>Built-in AutoEq profile search, import & instant bypass</sub> | **✅ Built-in AutoEq** | — | — | — |
| **Precision Region Bounce & Mix Export**<br><sub>Custom sample rate, bit depth, mix bounce & optional EQ bake</sub> | **✅ Stem / Mix / EQ Bake** | Single clip | — | Single clip |
| **Decoupled Analysis & Listening Buses**<br><sub>Solo bands or apply EQ without corrupting objective meters</sub> | **✅ Isolated Buses** | — | — | — |
| **FOA Monitoring & Raw Multichannel Lanes**<br><sub>Manual Stereo/Binaural decode for 4-ch files, WYZX/WXYZ + SN3D/N3D, original-channel views and as-is export</sub> | **✅ FOA + As-is** | — | — | — |
✅ Supported · — Not available in compared version. See detailed version & feature notes.

> **Decoupled Analysis & Monitoring:** Keep a reference track muted in your headphones while still watching its live spectrum on screen. Channel routing, band soloing, and headphone EQ adjust what you *hear* without corrupting your underlying *measurements*. When **Align** is applied, all pipelines seamlessly lock onto the time-aligned session copy.

### ⚡ Rust Offline Engine Performance Multipliers

Starting in v0.8.0, desktop offline analysis runs on a native Rust DSP engine (with automatic fallback on VS Code for Web). Measured end-to-end on Apple Silicon (`macOS / arm64`) against the previous JavaScript/WASM engine:

| Workload | Previous Engine (mean) | Rust Engine (mean) | Speedup |
| :--- | ---: | ---: | ---: |
| **Multi-Track Comparison STFT (30s)** | `740.62 ms` | `6.53 ms` | **113.4× faster** |
| **Multi-Track Comparison STFT (10s)** | `252.83 ms` | `3.09 ms` | **81.8× faster** |
| **Harmonic Chroma & Melody + Sequence (30s / 60s)** | `2,695.13 / 5,341.15 ms` | `59.03 / 117.08 ms` | **45.6–45.7× faster** |
| **Single-File STFT Spectrogram (3 min)** | `2,581.33 ms` | `63.67 ms` | **40.5× faster** |
| **Single-File STFT Spectrogram (5s / 30s / 60s)** | `79.84 / 444.69 / 844.62 ms` | `2.64 / 11.52 / 24.70 ms` | **30.2–38.6× faster** |
| **Pitch ($F_0$) & Onset Analysis (5s / 30s / 60s)** | `84.37 / 490.20 / 995.70 ms` | `3.85 / 16.88 / 31.26 ms` | **21.9–31.9× faster** |
| **First-Open 5s STFT Cold Start** | `133.05 ms` | `6.16 ms` | **21.6× faster** |
| **Multi-Track Comparison Live Spectrum (10s / 30s)** | `0.97 / 0.83 ms` | `0.42 / 0.37 ms` | **2.2–2.3× faster** |
| **Long-Audio Streaming STFT Peak Memory (5 min @ 48 kHz)** | `277.0 MB` (whole-buffer) | `~5.2–5.7 MB` (streaming) | **~49× lower peak RSS** |

> *Notes: Measured on Apple Silicon (`macOS / arm64`); exact speedups vary by hardware and audio length. Output stays within `< 0.03 dB` of the previous engine, with automatic recovery if the background analyzer restarts. See the benchmark report below for full methodology and raw data.*
>
> **Cross-Extension Benchmarks (v0.8.0):** On matched 3 s–60 s STFT spectrogram workloads (48 kHz, FFT 1024, hop 80), EAR v0.8.0's Rust engine runs **8.07×–13.80× faster** than upstream `audio-preview 2.6.0` (`4.38×–9.77×` including cold start) with zero invalid tail frames. In real VS Code workflow tests across six audio extensions, EAR v0.8.0 (Rust) reaches ready in **222.6 ms** on first open (**3.08× faster** than `audio-preview 2.6.0`) and opens 60 s stereo spectrograms in **153.6 ms** — **8.92× faster** than `audio-preview 2.6.0` (**1,369.7 ms**) and **2.69× faster** than EAR's previous WASM engine (**412.9 ms**) — while keeping playback smooth (**9.3 ms** frame p95) and editor heap lightweight (**2.30 MiB**). See the [full six-extension comparison](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/comparison.md) for all extensions, package sizes, and workflow notes.

📊 [Full Rust Backend Benchmark Report](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/bench/RUST_BACKEND_BENCHMARK.md) · 🔬 [Comparison against 6 Audio Extensions](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/comparison.md)

---

<a id="-macos-standalone-app"></a>

## 🍎 macOS Standalone Native App (`EAR Monitor.app`)

Want studio-grade audio metering anywhere on macOS without opening VS Code? **EAR Monitor** is a standalone native macOS app that brings EAR's real-time DSP and dark dot-matrix instruments to your desktop:

- **Monitor Anything on macOS:** Capture live system, DAW, or browser audio via CoreAudio & **BlackHole**, listen to microphones and USB/Thunderbolt audio interfaces, audition local audio files (`WAV / FLAC / MP3 / OGG / Opus / AAC / M4A / AIFF / SPH`), or run a built-in calibrated signal generator.
- **Ultra-Low Real-Time Overhead:** Smooth 60 Hz metering with `< 0.5%` real-time audio CPU budget (`10.8 µs` mean at 48 kHz / 128 frames), even with full HPF/LPF, 5-band parametric EQ, phase-coherent 5-band crossover, channel matrix, and True-Peak limiting active.
- **Complete EAR Instrument Suite:** Live Spectrum, high-resolution Sound Field, continuous Phase Correlation, EBU R128 Loudness (LUFS / LRA / True Peak), `L / R / M / S` Channel Stage, built-in live **AutoEq** headphone calibration (`Cmd+Shift+E`), and native macOS Settings (`Cmd+,`).

### Download or Build Locally

- **GitHub Releases:** Download `EAR-Monitor-v<version>-macos-arm64.zip` from the [Releases page](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/releases), unzip, and move `EAR Monitor.app` to `/Applications`. *(Ad-hoc signed; on first launch, right-click → Open or allow in Privacy & Security, and grant Microphone permission for live CoreAudio / BlackHole input).*
- **Build from source** (macOS 12+, Rust 1.88+):

```sh
./apps/ear-macos-monitor/scripts/bundle-macos-app.sh
open "apps/ear-macos-monitor/dist/EAR Monitor.app"
```

---

## 🔧 Under the Hood

### 🎨 Anisotropic Spectrograms that Keep Transients Sharp

Standard bilinear filtering blurs sharp percussive attacks. EAR's custom **WebGL2 renderer** decouples the axes: preserving crisp, unblurred temporal transients along the X-axis while applying smooth interpolation along the frequency Y-axis to keep harmonic contours clean. Combined with adaptive FFT sizing and multiple window functions, you get uncompromising clarity for both micro-events and sustained tones.

👉 [Read: How the Anisotropic Renderer Works](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/blog/anisotropic-spectrogram-rendering.en.md)

### 🎹 A Spectrum Analyzer Tuned for Human Hearing

Switch effortlessly between standard linear/log FFT and a **PAZ-inspired Constant-Q Transform (CQT)** analyzer featuring variable-Q filter banks, deep low-frequency resolution, adjustable spectral tilt, and configurable ballistic release—ensuring the visual display stays musical and readable in real time.

👉 [Read: CQT Spectrum Analyzer Design Notes](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/blog/cqt-spectrum-analyzer.en.md)

### ⏱️ Reversible Audio Alignment

Click **Align** to automatically estimate integer-sample delay and polarity flips between two same-rate recordings (searching a `±2s` window across the first `60s`). Once applied, playback, visual plots, and exports all reference the shifted session buffer—while a single click on **Reset** restores the bit-exact original. *(Note: Fractional subsample delays and clock drift are intentionally out of scope).*

👉 [Read: Alignment DSP, Edge Cases & Ablation](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/blog/audio-alignment-dsp.en.md) · [Usage Guide](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/audio-alignment.md)

### 🧭 Shared Timeline, Source-Aware DSP Architecture

In multi-file comparison, each track is analyzed natively at its decoded sample rate and projected onto unified time and frequency coordinates with a shared absolute `dBFS` color scale. Because **Source Analysis**, **Live Monitoring**, and **Export** run on isolated DSP buses, tweaking your monitoring EQ or soloing a frequency band never alters your objective meters.

📚 [Documentation Index](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/README.md) · 🏗️ [System Architecture](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/knowledge-base/architecture.md) · 🎛️ [Audio DSP Chain](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/knowledge-base/audio-dsp-chain.md) · 🔊 [Live Monitoring Internals](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/live-monitoring.md)

---

## 🗺️ Roadmap

### ✅ Shipped

* [x] **Foundation:** Multi-format WASM decoding, WebGL2 spectrograms, stereo metering, and phase correlation.
* [x] **v0.2:** 4-pane modular workspace, loudness / $F_0$ / onset timelines, and region WAV export.
* [x] **v0.3:** Built-in AutoEq headphone correction with global and workspace-scoped profiles.
* [x] **v0.4:** PAZ-inspired CQT spectrum analyzer and customizable peak hold.
* [x] **v0.5:** Anisotropic WebGL2 spectrogram rendering and interactive user onboarding.
* [x] **v0.6:** 8-file parallel playback, linked STFT zoom, and real-time multi-track spectrum overlays.
* [x] **v0.6:** Per-file loudness/feature extraction, shared Monitor deck, and selection mix bounce.
* [x] **v0.6:** Shared-region RMS level matching, same-rate residual diffing, and optional EQ baking in WAV exports.
* [x] **v0.6:** Reversible same-rate integer-delay alignment with optional polarity compensation.
* [x] **v0.6.1:** Optional Chroma and predominant melody timelines ([limits](doc/harmonic-analysis.md)).
* [x] **v0.6.1:** Optional live spectral centroid, spread and 85% rolloff ([details](doc/live-monitoring.md)).
* [x] **v0.6.1:** A/B/C weighted RMS estimates in dBFS ([limits](doc/frequency-weighted-rms.md)).
* [x] **v0.6.1:** Background analysis for F0, onset and harmonic timelines ([details](doc/background-analysis.md)).
* [x] **v0.7.0:** Manual first-order Ambisonics monitoring for four-channel files, with Stereo/Binaural decode, order and normalization controls ([details](doc/foa-monitor.md)).
* [x] **v0.7.0:** Raw multichannel Waveform/STFT/Edit views and as-is multichannel WAV export ([details](doc/raw-source-views.md)).
* [x] **v0.7.0:** Offline analysis of the selected decode, plus reliable reloads, comparison loading and host-acknowledged WAV export.
* [x] **v0.7.1:** Five curated dark studio themes, direct-manipulation polar stereo & 5-band bandpass monitor, full-canvas Curve Correction, unified dot-matrix comparison & export cockpits, adaptive ripple loading, and Hybrid frequency scale default.
* [x] **v0.8.0:** Native Rust offline analysis engine (up to **113×** faster STFT & constant-memory streaming) and standalone native macOS real-time monitoring app (`EAR Monitor.app`).
* [x] **v0.8.1:** Platform-specific Marketplace & Open VSX packages with prebuilt Rust engine out-of-the-box, full Rust-first STFT/loudness/F0/harmonic pipeline, streamlined automatic DSP engine indicator, and loudness/zoom fixes.

📋 [Release History](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/CHANGELOG.md) · 💡 [Request a Feature](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/issues)

---

<a id="-development"></a>

## 💻 Development & Contributing

Get a local development build running in seconds:

```sh
git clone https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview.git
cd EAR-Audio-Preview
npm ci
npm run webpack-dev

```

1. Press F5 in VS Code to launch the **Extension Development Host** and open any audio file.
2. Run `npm run ci` to execute linting, tests, and bundle verification.
3. Run `npm run vsix` to package a standalone `.vsix` installer.

We warmly welcome bug reports, DSP discussions, and Pull Requests!

🐛 [Open an Issue](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/issues) · 🛠️ [Development & Release Guide](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/development.md) · 🧪 [Test Architecture & Guide](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/testing.md)

---

## 📜 Credits & License

Crafted with passion by **[Eps Acoustic Revolution Lab](https://github.com/Eps-Acoustic-Revolution-Lab)**, originally inspired by and building upon the Custom Editor foundation of [sukumo28/vscode-audio-preview](https://github.com/sukumo28/vscode-audio-preview).

**Related project:** FOA binaural monitoring uses an Omnitone 1.3.0 script vendored from [jinnsjj/pano-player](https://github.com/jinnsjj/pano-player) — a panoramic video and spatial audio player for VS Code with live FOA PowerMap overlays (MIT). Thanks to its maintainers for the CSP-compatible build; see [third-party/omnitone/NOTICE.md](third-party/omnitone/NOTICE.md).

**Core DSP & Rendering Technologies:**

Powered by `Rust (realfft / rustfft / symphonia / rayon / cpal / egui)` · `Ooura` · `Essentia.js` · `twgl.js` · `wasm-audio-decoders` · `loudness-worklet` · `ebur128-wasm`.

Released under the **[MIT License](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/LICENSE)**. All third-party libraries retain their respective licenses.

## Standalone visualization SDK

Embed EAR's live spectrum, stereo field, phase correlation, level meter and descriptors in your own application. The SDK shares those renderers with the extension and does not include its player, theme picker or export UI. The experimental packages are independently versioned at **0.1.0** and are not yet publicly available on npm. See the [SDK integration guide (中文)](packages/README.md) for local tarballs and an example.
