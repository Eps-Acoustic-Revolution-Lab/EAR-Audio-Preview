# VS Code audio extension comparison

[简体中文](comparison.zh-CN.md) · [English README](../README.md) · [中文 README](../README.zh-CN.md)

Checked **2026-12-15**. Only VS Code audio extensions are compared in the tables below. These are relevant to Cursor users, but this pass did not install and certify every extension in Cursor. EAR measurements below use the **EAR 0.8.0 (Rust `ear-engine`)** release build recorded on **2026-12-15**; competitors are the pinned published versions listed below. Historical **v0.6.0** evidence links remain preserved for traceability. *(EAR 0.8.0 also ships a separate standalone macOS desktop monitor app, `EAR Monitor.app`, which is excluded from the extension-to-extension tables.)*

EAR alignment is an opt-in same-rate integer-delay estimate with explicit apply/reset, not drift correction. Applying it changes the session buffers used by analysis and export; monitoring controls remain independent. [Scope and validation](audio-alignment.md).

## Workflow comparison

| Extension / version | Comparison workflow | Analysis / monitoring | Primary fit |
| --- | --- | --- | --- |
| **EAR 0.8.0 (Rust `ear-engine`)** | Up to eight files; parallel playback; linked time/frequency STFT zoom; reversible alignment & RMS match | Native Rust offline engine (STFT, F0/onset, chroma/melody, streaming); live FFT/CQT overlays, stereo field & phase correlation; LUFS/LRA/TP, FOA Stereo/Binaural & raw multichannel views; AutoEq monitoring | Compare renders, inspect stereo / frequency / loudness / FOA differences, and analyze long recordings quickly |
| [audio-preview 2.6.0](https://marketplace.visualstudio.com/items?itemName=sukumo28.wav-preview) | Single-file waveform / spectrogram; drag zoom | In-editor playback and file information | Basic audio preview |
| [Audio Player 0.1.4](https://marketplace.visualstudio.com/items?itemName=huachao.audio-player) | Multiple waveforms with synchronized playback | Raw PCM settings; Chinese/English UI | Lightweight listening and waveform comparison |
| [WaveExplorer 0.1.4](https://marketplace.visualstudio.com/items?itemName=jojonki.wave-explorer) | Linked waveform / spectrogram within a file | Linear / mel STFT in a Worker; region looping | Waveform and mel inspection |
| [SpecView 0.2.2](https://marketplace.visualstudio.com/items?itemName=sunxingwei.specview) | Automatic file grouping; A/B lane switching; linked group zoom | Tar archives; JSON metadata; optional 527-class audio model | Batch review of model outputs |
| [audioscope 1.1.7](https://marketplace.visualstudio.com/items?itemName=YongsooIm.audioscope) | Two-file A/B alignment, gain matching, residual and spectral difference | LUFS/LRA/true peak; MFCC/scalogram/chroma; four export formats | Detailed pairwise difference analysis |
| [AudioLens 1.10.0](https://marketplace.visualstudio.com/items?itemName=simzhou.audiolens) | Per-file multi-channel tracks with mute / solo and gain / pan | Raw PCM, Kaldi Ark, headers, selection metrics and Remote SSH | Speech datasets and raw-signal debugging |

Cells summarize the versioned publisher READMEs, not every possible capability. A feature omitted from a description is **unverified**, rather than proven absent. Marketplace identifiers, immutable versioned README URLs and their SHA-256 hashes are saved in [catalog evidence](metrics/plugin-catalog.json). [Structured comparison data](metrics/plugin-comparison.json) keeps the wording and package snapshot together.

## Capabilities

The README highlights this subset of the six-extension survey: the original audio-preview, waveform-focused Audio Player and A/B-focused audioscope. The matrix compares exposed features of the pinned production packages. ✓ means available; — means the compared build has no exposed implementation of that feature.

| Capability | **EAR 0.8.0** | audio-preview 2.6.0 | Audio Player 0.1.4 | audioscope 1.1.7 |
| --- | :---: | :---: | :---: | :---: |
| Waveform + STFT spectrogram | ✓ | ✓ | Waveform only | ✓ |
| Files in one comparison | **8 · parallel** | Single file | Multiple | 2-file A/B |
| Linked STFT zoom across files | ✓ | — | — | ✓ |
| Multi-source live spectrum overlays | ✓ | — | — | — |
| Live FFT / CQT + peak hold | ✓ | — | — | — |
| Stereo goniometer | ✓ · 3 modes | — | — | — |
| Stereo correlation by frequency | ✓ | — | — | — |
| LUFS / LRA / true peak | ✓ | — | — | ✓ |
| F0 + onset timelines | ✓ | — | — | — |
| Chroma & predominant melody timelines | ✓ | — | — | Chroma only |
| Live L/R & M/S RMS / peak meters | ✓ | — | — | — |
| L/R/M/S monitoring | ✓ | — | — | — |
| Five-band monitoring solo | ✓ | — | — | — |
| AutoEq headphone correction | ✓ | — | — | — |
| Selection → WAV export | ✓ | ✓ | — | ✓ |
| Shared-region RMS level matching | ✓ | — | — | ✓ |
| Same-rate residual RMS / peak | ✓ | — | — | ✓ |
| Headphone EQ in WAV exports | ✓ | — | — | — |
| Automatic time alignment | ✓ | — | — | ✓ |
| FOA monitoring & raw multichannel views/export | ✓ · FOA + as-is | — | — | — |
| Native offline DSP engine (desktop) | ✓ · Rust `ear-engine` | — (JS) | — (JS) | WASM (FFmpeg/SIMD) |

Stereo frequency correlation is between a file's L/R channels; audioscope's A/B alignment correlation is a different measurement. Its selection-spectrum view is not marked as a live FFT/CQT analyzer. Audio Player's multi-file waveform view is retained; its publisher describes synced playback, while this table makes no shared-clock assertion. audioscope's shared A/B/difference analysis session and common spectrogram settings count as linked STFT navigation, and its published README documents chroma analysis (without predominant melody tracking). The original audio-preview also exports selections to WAV. In the broader six-extension workflow table above, AudioLens also handles multi-channel tracks.

Unsupported cells were checked against the shipped UI/analysis modes, package contents and playback routing, rather than inferred from README keyword absence. The evidence file retains package hashes, entry-point hashes, source locations and per-row rationale. EAR 0.8.0's monitoring, FOA, harmonic, and Rust sidecar capabilities were verified against current source and package audits. [Matrix and audit evidence](metrics/capability-matrix.json) · [v0.8.0 package audit](metrics/v080-downloaded-packages.json).

## Where EAR has a defensible advantage

- **Eight files with one diagnostic layout.** Parallel playback and a linked STFT grid share time/frequency zoom; Live Spec overlays each source's spectrum, stereo field and frequency correlation. Against audioscope's documented two-file workflow this adds an eight-source view; EAR also supports RMS matching, same-rate residual measurements, and reversible same-rate integer-delay alignment; audioscope additionally provides residual audition/export.
- **Keep listening separate from original-signal analysis.** Active muted files still contribute analysis, using the aligned copy after applying Align. L/R/M/S, five-band solo, FOA Stereo/Binaural decode, and imported/AutoEq headphone correction act on monitoring; master volume is excluded from export, and headphone correction is opt-in. This gives render comparison a consistent listening path without changing measurements through listening controls.
- **Native Rust offline analysis with transparent web fallback.** On desktop, EAR 0.8.0 offloads STFT, F0/onset, and harmonic analysis to its persistent Rust `ear-engine` sidecar — delivering 7.38×–14.25× faster matched STFT compute than upstream `audio-preview 2.6.0` across 3 s–60 s audio (see below) and flat streaming memory on long files — while falling back transparently to bundled JS/WASM engines on VS Code for Web.
- **Inspect frequency, stereo and dynamics together.** Live FFT/CQT, stereo correlation, offline LUFS/LRA/true peak, F0/onset, and chroma/melody timelines are available in one extension. audioscope also documents loudness and chroma; SpecView and Audio Player already document file comparison. Those individual capabilities are not claimed as EAR-exclusive.

EAR is capped at eight mono/stereo comparison sources and holds decoded PCM in memory. SpecView's batch/archive workflow, AudioLens's raw/Kaldi/multi-channel support and audioscope's residual/export options are meaningful alternatives, not missing checkmarks to hide. No "only", "fastest", "smallest" or audio-quality ranking is inferred from this survey.

## Matched STFT Compute Comparison (`EAR v0.8.0 Rust` vs `EAR JS` vs `audio-preview 2.6.0`)

This benchmark directly extends the existing **render.oouraSpectrogram.3s.w1024h80** workload (**seed 19, signal scale 0.8, 48 kHz mono, Hann window, FFT 1024, hop 80, 2 warmups, 10 samples**) across **3 s (1,800 × 512 = 921,600 cells)**, **30 s (18,000 × 512 = 9,216,000 cells)**, and **60 s (36,000 × 512 = 18,432,000 cells)**. Measured on **2026-12-15** on **Apple M5 Pro (18-core, macOS arm64) / Node v24.9.0 (`--expose-gc`)**, comparing EAR 0.8.0 (`a5d0e05`, persistent `rust/target/release/ear-engine` sidecar PID `77379` over binary EARB stdio, plus EAR's bundled Ooura JS and Legacy Essentia WASM engines) against pinned upstream **audio-preview 2.6.0** ([3edd1bc](https://github.com/sukumo28/vscode-audio-preview/blob/3edd1bc0761d026a2f24d96055ee7430365ba2aa/src/webview/services/analyzeService.ts)).

| Duration / cells | Engine | mean (ms) | median (ms) | p95 (ms) | Realtime factor | Speedup vs upstream (mean) | Non-finite tail cells |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **3 s** (`921,600`) | `audio-preview 2.6.0` (upstream JS) | 28.62 | 27.37 | 34.58 | 109.6× | 1.00× | 3,072 (6 frames) |
| **3 s** (`921,600`) | EAR 0.8.0 (Legacy Essentia WASM) | 167.50 | 167.80 | 169.60 | 17.9× | 0.17× | 0 |
| **3 s** (`921,600`) | EAR 0.8.0 (Webview Ooura JS) | 23.40 | 23.03 | 26.39 | 130.3× | 1.22× | 0 |
| **3 s** (`921,600`) | **EAR 0.8.0 Rust `ear-engine` (cold start)** | 6.36 | 6.49 | 8.47 | 462.2× | **4.50×** | 0 |
| **3 s** (`921,600`) | **EAR 0.8.0 Rust `ear-engine` (warm sidecar)** | **3.88** | **3.86** | **5.77** | **776.6×** | **7.38×** | **0** |
| **30 s** (`9,216,000`) | `audio-preview 2.6.0` (upstream JS) | 288.89 | 276.76 | 345.31 | 108.4× | 1.00× | 3,072 (6 frames) |
| **30 s** (`9,216,000`) | EAR 0.8.0 (Webview Ooura JS) | 231.47 | 229.84 | 245.31 | 130.5× | 1.25× | 0 |
| **30 s** (`9,216,000`) | **EAR 0.8.0 Rust `ear-engine` (cold start)** | 29.32 | 29.22 | 31.23 | 1,026.5× | **9.85×** | 0 |
| **30 s** (`9,216,000`) | **EAR 0.8.0 Rust `ear-engine` (warm sidecar)** | **20.28** | **20.40** | **20.93** | **1,470.6×** | **14.25×** | **0** |
| **60 s** (`18,432,000`) | `audio-preview 2.6.0` (upstream JS) | 579.18 | 554.92 | 692.54 | 108.1× | 1.00× | 3,072 (6 frames) |
| **60 s** (`18,432,000`) | EAR 0.8.0 (Webview Ooura JS) | 463.94 | 463.08 | 488.00 | 129.6× | 1.25× | 0 |
| **60 s** (`18,432,000`) | **EAR 0.8.0 Rust `ear-engine` (cold start)** | 57.25 | 56.44 | 60.60 | 1,063.1× | **10.12×** | 0 |
| **60 s** (`18,432,000`) | **EAR 0.8.0 Rust `ear-engine` (warm sidecar)** | **41.27** | **41.98** | **44.39** | **1,429.3×** | **14.03×** | **0** |

Additional pairwise ratios (warm Rust sidecar, mean): **6.04×** vs EAR JS Ooura and **43.21×** vs Legacy Essentia WASM at 3 s; **11.41×** vs EAR JS at 30 s; **11.24×** vs EAR JS at 60 s. Cold-start measurements include spawning a fresh `ear-engine` process on every sample.

**Numerical parity and boundary behavior:** Full endpoints are included. Upstream `audio-preview 2.6.0` produces **3,072 non-finite cells in the final 6 frames** at all three durations because its tail bound reads past the sample buffer; EAR JS, Legacy Essentia, and Rust `ear-engine` all produce **0 non-finite cells**. All finite pairs between upstream 2.6.0 and EAR JS Ooura match byte-for-byte (**918,528 / 9,212,928 / 18,428,928** pairs at 3 s / 30 s / 60 s). Because `ear-engine` uses symmetric Hann in `f32` with a `-160 dB` floor (matching Essentia), its parity against Legacy Essentia on 3 s (`921,600` cells) is **`maxAbsDbDiff = 0.00042 dB`**, **`median = 0.000001 dB`**, **`p95 = 0.000004 dB`**. Against EAR JS Ooura (which uses periodic Hann in `f64`), across 3 s / 30 s / 60 s, `medianAbsDbDiff = 0.00986–0.00989 dB`, `p95 = 0.05156–0.05163 dB`, and `maxAbsDbDiff = 15.59 / 26.35 / 31.72 dB` at deep spectral nulls. Inspection of all six unpacked competitor VSIXs confirmed that the other five extensions ship DOM/Worker-coupled bundles without a standalone pure-JS/WASM offline STFT entry point, so matched-STFT compute comparison remains strictly with pinned upstream `audio-preview 2.6.0`.

[v0.8.0 matched STFT raw results](metrics/v080-rust-vs-upstream-stft.json) · [v0.8.0 benchmark script](../bench/plugins/rustCompetitorStft.mjs) · [historical v0.6.0 upstream results](metrics/repository-upstream-stft.json) · [historical adapter](../bench/plugins/repositoryUpstream.mjs) · [historical interior experiment](metrics/upstream-stft.json).

## Actual installed-plugin workflows (VS Code)

All **six competing pinned VSIX packages were downloaded, CRC-checked, installed and run** alongside **EAR 0.8.0** in **VS Code 1.143.1** on the same machine (**Apple M5 Pro / macOS arm64 / Node v24.9.0**, **2026-12-15**). Each extension (and each EAR backend configuration) gets its own fresh user profile with other competing plugins disabled. Original custom editors, file IPC, decoders, Workers, audio graphs and rendering run unchanged; no user VS Code/Cursor profile is altered.

EAR 0.8.0 was measured in three isolated profiles on the same VS Code build: (1) **Rust `ear-engine` Host STFT** (`fftBackend: 1` with live descendant process PID `78961` verified via `rustVerification.rustRunMatchedProcesses`), (2) **Legacy Essentia WASM Host STFT** (`fftBackend: 1` with `EAR_ENGINE_DISABLE=1`, 0 `ear-engine` processes verified), and (3) **Default Webview Ooura JS** (`fftBackend: 0`, 0 `ear-engine` processes verified).

The real PCM16 WAVs reuse the repository's seeded 3 s mono / 5 s stereo fixtures and add 60 s stereo scaling (all 48 kHz). The webview viewport is **1382 × 877 CSS pixels, DPR 2** across all nine runs. First open is recorded separately; the table uses **three close/reopen trials' median**, ending at native chart-ready state plus two RAFs. Playback uses the repository integration harness's **15-second** window with a progressing clock and foreground visibility required. All nine runs finished cleanly (`status: completed`, `validVisible: true`, `clockEvidenceChanged: true`, `longTasks: 0`).

| Extension / configuration | 3 s mono ready | 5 s stereo ready | 60 s stereo ready | Playback RAF p95 |
| --- | ---: | ---: | ---: | ---: |
| **EAR 0.8.0 (Rust `ear-engine`, Host STFT)** | **141.9 ms** | **145.0 ms** | **209.8 ms** | **10.0 ms** |
| EAR 0.8.0 (Legacy Essentia WASM, Host STFT) | 300.1 ms | 459.4 ms | 476.3 ms | 10.2 ms |
| EAR 0.8.0 (Default Webview Ooura JS) | 118.5 ms | 143.2 ms | 191.9 ms | 9.9 ms |
| audio-preview 2.6.0 | 501.8 ms | 919.9 ms | 1,369.7 ms | 10.0 ms |
| Audio Player 0.1.4 | 76.3 ms | 78.7 ms | 102.7 ms | 9.9 ms |
| WaveExplorer 0.1.4 | 133.2 ms | 134.7 ms | 828.3 ms | 10.1 ms |
| SpecView 0.2.2 | 103.3 ms | 142.9 ms | 186.9 ms | 9.9 ms |
| audioscope 1.1.7 | 136.3 ms | 137.3 ms | 188.6 ms | 10.0 ms |
| AudioLens 1.10.0 | 76.0 ms | 85.9 ms | 248.2 ms | 10.3 ms |

On the Host STFT path, **EAR 0.8.0 (Rust `ear-engine`)** cuts end-to-end ready latency by **2.12× (3 s)**, **3.17× (5 s)**, and **2.27× (60 s)** versus **EAR 0.8.0 (Legacy Essentia WASM)** (`141.9 / 145.0 / 209.8 ms` vs `300.1 / 459.4 / 476.3 ms`). Against upstream **audio-preview 2.6.0** (`501.8 / 919.9 / 1,369.7 ms`), **EAR 0.8.0 (Rust)** is **3.54× / 6.34× / 6.53× faster** end-to-end.

**This is a native preview workflow comparison, not matched-FFT speed.** Default windows, hops, downmixing, lazy computation and canvas dimensions differ across extensions. Audio Player displays only waveforms (`76.3 / 78.7 / 102.7 ms`); WaveExplorer defaults to mel (`828.3 ms` on 60 s, renderer TaskDuration `11,399.4 ms`); SpecView (`103.3 / 142.9 / 186.9 ms`) and audioscope (`136.3 / 137.3 / 188.6 ms`) are faster on specific default preview opens and are retained honestly in this table. EAR and upstream audio-preview explicitly enter STFT/analyze through their native UI controls. The stronger matched-compute evidence is the STFT table above.

RAF p95 (`9.9–10.3 ms` across all nine runs on the 120 Hz display) measures presentation cadence, not audio glitch freedom, audio-engine accuracy or meter freshness. The raw JSON also records first-open latency, long tasks, renderer TaskDuration and post-GC V8 heap/backing storage; these exclude Worker/host CPU and are not whole-editor peak RAM. [v0.8.0 full trials, process verification, states and first opens](metrics/v080-editor-plugins.json) · [historical v0.6.0 VS Code 1.111.0 trials](metrics/editor-plugins.json) · [historical rapid-reopen lifecycle fix](metrics/editor-lifecycle-fix.json).

## Downloaded package sizes

| Extension | Actual VSIX | Uncompressed archive entries | Files |
| --- | ---: | ---: | ---: |
| **EAR 0.8.0 (universal VSIX)** | **2.73 MiB** | **8.42 MiB** | **37** |
| audio-preview 2.6.0 | 0.75 MiB | 1.78 MiB | 15 |
| Audio Player 0.1.4 | 0.81 MiB | 3.17 MiB | 24 |
| WaveExplorer 0.1.4 | 3.21 MiB | 3.41 MiB | 15 |
| SpecView 0.2.2 | 0.11 MiB | 0.25 MiB | 10 |
| audioscope 1.1.7 | 4.56 MiB | 10.74 MiB | 65 |
| AudioLens 1.10.0 | 0.24 MiB | 0.71 MiB | 28 |

All archive bytes are measured from complete downloaded files on **2026-12-15**, with **every ZIP entry CRC checked and SHA-256 retained**, rather than HEAD-only estimates. 1 MiB = 1,048,576 bytes. **EAR 0.8.0's universal VSIX** is **2,863,056 B (2.73 MiB)** compressed and **8,828,636 B (8.42 MiB)** unpacked (`8.03 MiB` shipped code+WASM, `2.42 MiB` gzip) — smaller than the historical v0.6.0 test build (`3.44 MiB` / `9.86 MiB`). **Native sidecar disclosure:** the optional platform-native Rust sidecar binary (`rust/target/release/ear-engine`, macOS arm64) is **5,264,368 B (5.02 MiB)** and is **not bundled inside the universal VSIX archive**; when absent (such as on VS Code for Web), EAR falls back cleanly to its bundled JS/WASM engines. Uncompressed entry size includes everything in the archive, not editor RSS or optional downloads (SpecView's optional first-use model is separate). Several plugins are smaller than EAR; no "smallest" claim is made. [v0.8.0 archive hashes and code/WASM gzip measurements](metrics/v080-downloaded-packages.json) · [historical v0.6.0 package audit](metrics/downloaded-packages-postfix.json) · [publisher/version snapshots](metrics/plugin-catalog.json).

## Repository 15-case benchmark suite

This suite runs the unchanged **15 original repository cases**, seeded inputs, warmups, sample counts and gate thresholds from [bench/benchmark.ts](../bench/benchmark.ts) against the locked [bench/baseline.json](../bench/baseline.json). Fresh **EAR 0.8.0** run on **2026-12-15** (**Apple M5 Pro / macOS arm64 / Node v24.9.0**, `--expose-gc`): **all 15 speed gates and all bundle size gates PASS** (`dist` raw **8,168.2 KiB**, `dist` gzip **2,456.4 KiB**, VSIX **2,796.0 KiB**). [v0.8.0 raw run](metrics/v080-repository-bench.json) · [protocol and reproduction](../bench/plugins/README.md).

| Existing case | mean (ms) | p95 (ms) | ops/s | Share of 16.67 ms | Net heap KiB/op |
| --- | ---: | ---: | ---: | ---: | ---: |
| goertzelCqt.pazFrame4096 | 0.0894 | 0.0972 | 11,192 | 0.54% | 0.6 |
| quinticBSplineSmooth.300 | 0.0012 | 0.0024 | 812,209 | 0.01% | 0.8 |
| akimaResample.128to300 | 0.0060 | 0.0091 | 167,568 | 0.04% | 10.3 |
| liveBallistics.emaFrame300 | 0.0005 | 0.0005 | 1,901,647 | 0% | 0.7 |
| spectralPeakDisplay.frame300 | 0.0026 | 0.0032 | 381,741 | 0.02% | 10 |
| stereoPolarField.instant4096x64 | 0.0182 | 0.0282 | 54,969 | 0.11% | 26 |
| eqCanvasMath.curve300plus10band | 0.0724 | 0.0776 | 13,806 | 0.43% | 69.9 |
| phaseCorrelation.fft2048 | 0.0514 | 0.0608 | 19,474 | 0.31% | 69.2 |
| anim.fftFramePrep.1024to300 | 0.0478 | 0.0533 | 20,907 | 0.29% | 1.3 |
| pipeline.stftFrames.3s.w4096h1024 | 3.1302 | 6.4309 | 319 | 18.78% | 204.2 |
| pipeline.sequenceFeatures.3s.hop20ms | 0.7883 | 1.6206 | 1,269 | 4.73% | 91.5 |
| io.wavEncode.stereo5s48k | 2.6481 | 2.8232 | 378 | 15.89% | 92.2 |
| io.stftWireToSpectrogram.500x1024 | 0.5383 | 1.2862 | 1,858 | 3.23% | 846.8 |
| render.oouraSpectrogram.3s.w1024h80 | 23.4012 | 24.3208 | 43 | 140.41% | 4,799 |
| render.spectrogramTexFlatten.1755x2048 | 2.3005 | 3.0778 | 435 | 13.8% | 17.9 |

Microsecond cases include harness overhead. The 16.67 ms ratio is a numerical reference; an offline whole-file operation is not required to finish every animation frame. Net heap deltas are approximate and GC-sensitive, not exact allocations or peak RAM. The two pipeline cases deliberately use **stub Essentia** to isolate framing/control overhead; texture flattening is CPU upload-buffer preparation, not a GPU draw. Those values must not be called full FFT/F0/rendering performance or cross-plugin comparisons.

**Historical v0.6.0 regression & numerical validation archive:** Earlier v0.6.0 runs, B-spline / polar-field kernel optimizations, polar-geometry correctness validation (**373 geometry cases**, **132 byte-identical spline cases**, **4,096 energy cases**), and native-rate comparison DSP checks remain preserved unchanged: [v0.6.0 final pre-release benchmark](metrics/prerelease-benchmark.json) · [kernel optimization logs](metrics/benchmark-fixes.json) · [polar geometry validation](metrics/polar-geometry-validation.json) · [comparison DSP check](metrics/comparison-dsp-current.json) · [eight-file capacity & tools record](metrics/v060-capacity-and-tools.json).

## Reproduce

```sh
# 1. Repository 15-case regression suite & bundle gates
npm run bench -- --save /tmp/v080-repository-bench.json
npm run bench:size -- --save /tmp/v080-repository-bench.json
node bench/compare.mjs bench/baseline.json /tmp/v080-repository-bench.json

# 2. Matched STFT compute: EAR v0.8.0 (Rust ear-engine, Ooura JS, Legacy Essentia) vs audio-preview 2.6.0
node --expose-gc bench/plugins/rustCompetitorStft.mjs --save /tmp/v080-rust-vs-upstream-stft.json

# 3. Actual installed-VSIX VS Code workflows & package size audit (disposable isolated profiles)
node bench/plugins/prepare.mjs /tmp/ear-plugin-benchmark
node bench/plugins/editorBenchmark.mjs /tmp/ear-plugin-benchmark
node bench/plugins/packageAudit.mjs /tmp/ear-plugin-benchmark --save /tmp/v080-downloaded-packages.json
```

[Full setup, pinned-source preparation and metric boundaries](../bench/plugins/README.md) · [Rust backend full benchmark report](../bench/RUST_BACKEND_BENCHMARK.md). Raw screenshots/logs stay in the external benchmark directory; their hashes and all numeric trials are saved under `doc/metrics/`. The original benchmark and locked baseline remain unchanged. Cursor was not independently benchmarked; these measurements are from the named VS Code host (`1.143.1`).
