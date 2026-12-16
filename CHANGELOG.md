# Changelog

## [0.8.1] - 2026-12-16

### Added

- **Platform-specific Marketplace & Open VSX packages with bundled Rust engine:** Desktop installs now ship prebuilt native Rust `ear-engine` binaries directly inside target-platform VSIXs (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`), alongside a dedicated `web` fallback package — delivering native-speed offline DSP out of the box with zero local build steps.
- **Rust-first offline EBU R128 loudness & True Peak analysis:** Offline loudness profiling (integrated/short-term/momentary LUFS, LRA, PLR, and True Peak) now runs natively on the Rust engine by default, seamlessly falling back to the browser WASM/JS path when running on VS Code for Web.
- **Read-only DSP engine status indicator:** Settings in both single-file and multi-track comparison views now display the active offline analysis engine (`Rust Native` or `WASM / JS Fallback`) clearly at a glance.

### Changed

- **Full Rust-first offline analysis pipeline:** STFT spectrograms (including parallel background file precompute on open), offline loudness, pitch ($F_0$), onset flux, and chroma/melody harmonic analysis now default to the native Rust backend across both single-file and multi-track comparison workflows.
- **Streamlined Settings:** Removed the legacy `Ooura / Essentia` FFT backend toggle in favor of automatic DSP engine selection.
- **Marketplace discoverability:** Expanded extension keywords (`ear`, `spectrogram`, `waveform`, `lufs`, `ogg`, `opus`, `autoeq`, `eq`) for improved search visibility on VS Code Marketplace and Open VSX.

### Fixed

- **Single-file Loudness analysis reliability:** Fixed an issue where offline loudness computation on single-file views could fail with `Could not analyze loudness.` when reading decoded audio buffers.
- **Loudness & Feature timeline cursor and zoom interaction:** Fixed missing hover cursor guideline, live cursor readout, and drag-to-zoom selection shading on the Loudness/Feature timeline canvas.

### Engineering & Internal

- **Platform VSIX packaging, audit, and multi-OS release pipeline:** Extended `scripts/extension-release.mjs` and `scripts/package-audit.mjs` to build, stage (with POSIX `0755` executable verification), and audit platform-specific VSIXs plus `web` and universal packages; added `scripts/publish-platforms.mjs` and updated `.github/workflows/release.yml` with a multi-OS build/package/publish matrix. Bumped `engines.vscode` to `^1.61.0` to meet VS Code's platform-specific extension requirement.
- **Rust binary `LoudnessReady` wire protocol & host bridge:** Extended `ear-engine` `LoudnessReady` responses with binary momentary/short-term loudness curve payloads, wired through `src/shared/loudnessWire.ts`, `src/extensionHost/loudnessHost.ts`, and `src/webview/bridge/hostLoudnessClient.ts` with `stdio_roundtrip.rs` and Jest unit coverage.
- **Safe `AudioBuffer` materialization:** Routed Web Audio fallback loudness analysis through `materializeAudioBuffer` so fast-decoded PCM buffers work cleanly with `OfflineAudioContext`.
- **Isolated installed-VSIX Rust smoke test:** Added `bench/plugins/rustInstalledSmoke.mjs` to install a freshly built platform VSIX into an isolated VS Code profile and verify live native `ear-engine` execution end-to-end.

## [0.8.0] - 2026-12-15

### Added

- **Rust-powered offline analysis engine:** Replaced desktop offline STFT, pitch ($F_0$), onset, harmonic (Chroma & melody), and comparison analysis with a native Rust backend — delivering up to **113.4×** faster multi-track comparison STFT, **45.6–45.7×** faster harmonic analysis, **40.5×** faster 3-minute spectrograms, **21.9–31.9×** faster F0/onset analysis, and **~49×** lower peak working memory on 5-minute streaming STFT (`~5.2–5.7 MB` vs `277.0 MB`), with transparent fallback on VS Code for Web.
- **Standalone native macOS app (`EAR Monitor.app`):** Monitor live system, DAW, or browser audio via CoreAudio & BlackHole, audition microphones/interfaces or local audio files (`WAV/FLAC/MP3/OGG/Opus/AAC/M4A/AIFF/SPH`), or run a calibrated signal generator outside VS Code. Includes a 60 Hz dot-matrix metering suite (Spectrum, high-resolution Sound Field, continuous Phase Correlation, EBU R128 Loudness, independent `L/R/M/S` Channel Stage, 5-band crossover), live AutoEq headphone calibration (`Cmd+Shift+E`), and native Settings (`Cmd+,`) with `< 0.5%` real-time audio CPU overhead.

### Changed

- **Unified single-file & multi-track comparison experience:** Brought multi-track comparison onto the same matte studio surface hierarchy and dot-matrix instrument language as single-file view, with a higher-resolution Sound Field goniometer and smoother idle playback behavior.
- **Faster file opening, lower editor memory, and leaner export:** Significantly cut single-file open-to-ready latency (**222.6 ms** cold first open, **86.7–87.4 ms** for 3–5 s files, **153.6 ms** for 60 s stereo spectrograms) and reduced webview V8 heap to **~2.3 MiB** (~8× lower), alongside memory and throughput improvements in SPHERE/Ogg Opus decoding, EBU R128 loudness profiling, and WAV export.

### Fixed

- **Comparison UI layout & interaction:** Constrained the comparison Settings scroll container, synchronized seek percentage on duration changes, fixed WAV overload selector behavior, and added bottom-left FAB safe-area clearance on the single-file Loudness harmonic timeline.
- **Clean background engine shutdown:** Kept the Node.js event loop referenced during `RustEngineClient.dispose()` so background analysis processes exit cleanly without leaving orphaned handles.

### Engineering & Internal

- **11-crate Rust workspace (`rust/crates/*`), `ear-wasm`, and binary `EARB` stdio sidecar:** Pure-Rust (`#![forbid(unsafe_code)]`) chunked streaming DSP covering STFT/Mel (`ear-stft`), F0/onset/harmonic/loudness/alignment (`ear-analysis`), multi-format decoding (`ear-codecs`), WAV export (`ear-export`), FOA spatial (`ear-spatial`), and binary `EARB` IPC (`ear-protocol`, `ear-engine`). Switched `stftHost.ts`, `sequenceFeatureHost.ts`, and `comparisonAnalysisHost.ts` onto binary `EARB` stdio pipes with bounded live-window slicing and automatic Essentia fallback on `vscode.dev` (webworker) or when `EAR_ENGINE_DISABLE=1`.
- **Open-to-ready loading pipeline optimization (`perf/load-ready-optimization`):** Added parallel Rust file-path STFT (`stft_file` overlapping with webview mount), a fused `PcmWavFastDecoder` combining PCM WAV decode with waveform overview extraction, direct binary `asWebviewUri` audio fetching bypassing base64 `postMessage` serialization, webpack lazy chunk splitting for non-initial panes/overlays (shrinking `audioPreview.js` from `1.50 MB` → `430 KiB` and universal VSIX from `2.73 MiB` → `2.42 MiB`), flat `Float32Array` STFT wire/texture transfer (cutting post-GC webview V8 heap from `18.87 MiB` → `2.30 MiB`), and a direct native WebGL2 spectrogram renderer replacing `twgl.js`.
- **End-to-end Rust backend benchmark & stability verification ([`bench/rustBackendReport.json`](bench/rustBackendReport.json), [`bench/RUST_BACKEND_BENCHMARK.md`](bench/RUST_BACKEND_BENCHMARK.md)):** Measured on `darwin/arm64` (Node `v24.9.0`) against legacy Essentia/TS (`EAR_ENGINE_DISABLE=1`):
  - Comparison STFT tile: **81.82×** (`10s`: `252.83 → 3.09 ms`) and **113.42×** (`30s`: `740.62 → 6.53 ms`)
  - Sequence + Harmonic (Chroma & Melody): **43.82–45.66×** (`60s`: `5,341.15 → 117.08 ms`)
  - Single-file STFT spectrogram: **30.24–40.54×** (`180s`: `2,581.33 → 63.67 ms`)
  - Sequence F0 + Onset: **21.91–31.85×** (`60s`: `995.70 → 31.26 ms`)
  - Cold-start 5s STFT (incl. sidecar spawn): **21.60×** (`133.05 → 6.16 ms`)
  - Comparison Live spectrum (bounded FFT window slice): **2.24–2.31×** (`30s`: `0.83 → 0.37 ms`)
  - Chunked streaming STFT 300s @ 48 kHz (`ear-stft` sink): `O(1)` working memory at `~5.2–5.7 MB` peak RSS vs `277.0 MB` whole-buffer (`~49×` lower)
  - Verified sub-`0.03 dB` STFT/comparison parity, `0/100` endurance errors (`+0.72 MB` child RSS over 100 requests), `15/15` cancellation-storm recovery, malformed-input fuzzing resilience, and `SIGKILL` auto-respawn (`0 dB` max diff).
- **macOS app architecture & 100-issue stress audit (`apps/ear-macos-monitor/`, [`MACOS_100_FIX_REPORT.md`](apps/ear-macos-monitor/audit/MACOS_100_FIX_REPORT.md)):** Built with pure Rust (`#![forbid(unsafe_code)]`), lock-free `rtrb` audio rings, `eframe`/`egui` 60 Hz dot-matrix cockpit (`116×58` / `84×84` micro-cells), and Apple HIG `824/1024` squircle icon (`bundle-macos-app.sh` with `plutil -lint` and strict `codesign`). Fixed `100/100` verified stress-audit issues (`MAC-001`..`MAC-100`: `P0=43`, `P1=53`, `P2=4`); `--bench-rt` measured at **`10.81 µs`** mean / `14.54 µs` p99 (`0.41%` / `0.55%` of `2,666.7 µs` budget at 48 kHz / 128 frames), `>300×` faster metering `snapshot()` (zero per-frame `Vec` allocations), `~24×` faster bulk stereo ring push, `0.00 dB` phase-coherent LR4+AP2 crossover ripple, and True-Peak limiter within `0.01 dB` of ceiling.
- **TypeScript P0 offline performance audit (`perf-audit/`):** Completed a 100-issue audit with 78 measured Node.js benchmark cases and an ELI5 visual HTML report; resolved verified P0 bottlenecks by eliminating double-copy IPC file chunking, SPHERE double-decoding, Ogg Opus triple-CRC passes, redundant EBU R128 true-peak sweeps, `Float32Array.from` WAV overload attenuation allocation spikes, and flattening the depth-4 loop in `comparisonApp.ts`.
- **UI/CSS architecture & bundle cleanup ([`doc/frontend-master-audit.md`](doc/frontend-master-audit.md)):** Standardized onto a calibrated 5-level matte studio surface ladder, 3-step hardware radius scale (`6px / 10px / 14px`), sentence-case typography, and upgraded Sound Field matrices (`100×50` semicircle / `96×96` Lissajous); split oversized CSS files (`-48.2%` max CSS lines: `1,539 → 797`), enforced zero `transition: all`, cut total `dist` gzip size by **`-17.3 KiB`** (`audioPreview.js` `-8.8 KiB`, `comparison.js` `-8.5 KiB`), and added `ComparisonTransportHud` zero-DOM-mutation idle frames with GPU `scaleX` meters, theme-cached `getComputedStyle`, and CSS containment.
- **Mechanical CI guardrails (`scripts/guards/run-all.mjs` + `rust/crates/ear-xtask`):** Automated checks enforcing zero comments, file line limits, loop nesting depth, performance anti-patterns, layer boundaries, binary IPC hygiene, crate DAG layering, Remote SSH playback invariants, and ratcheted baseline tracking.
- **Release workflow & packaging hygiene:** Added the macOS build, test, and bundle job to `.github/workflows/release.yml` (attaching `EAR-Monitor-v<version>-macos-<arch>.zip` alongside the `.vsix`), excluded `rust/`, `apps/`, `perf-audit/`, and `.agents/` from the packaged VSIX in `.vscodeignore` and `scripts/package-audit.mjs`, and improved SDK CSS inlining in `scripts/sdk-build.mjs`.

## [0.7.1] - 2026-12-03

### Added

- Five curated low-saturation dark studio color themes (`Obsidian Mono` default, `Mineral Emerald`, `Warm Phosphor`, `Glacial Slate`, `Warm Clay`) selectable via a visual picker in Settings and synchronized across single-file and comparison CSS, Canvas, and WebGL views.
- Live playback radial volume-envelope pulse in the Transport 180° polar dot-matrix stage and live log-frequency spectrum mapping inside the 5-band bandpass crossover pixel matrix.
- Interactive visual controls across Settings and Export: draggable HPF/LPF Butterworth transfer curve, clickable/draggable Hearing Protection ceiling bar, unified STFT/Live Spec engine previews, and a shared dot-matrix `RegionTrimVisual` trim bar.
- Adaptive audio loading transitions: smooth quantized `PixelMatrixRipple` entry for fast local loads, and a rising pixel-wave viewport loader with ripple handoff for longer loads.

### Changed

- Redesigned the Transport monitoring popover around direct-manipulation text-free polar stereo and bandpass filter instruments with hover-preview status readouts, a dedicated `⇄` channel reverse button, and inline draggable crossover dividers (removing duplicate Monitor Bands from Settings and numeric crossover walls).
- Rebuilt Headphone EQ Curve Correction into a full-canvas workspace with a collapsible preset drawer, live dashed ghost curve preview, and scroll-wheel Q adjustment.
- Unified the Multi-File Comparison view, sidebar Settings, onboarding tour, overlap-shaded live spectra/phase correlation, and all Polar/Goniometer modes onto the dot-matrix studio aesthetic and unified state-change motion system (`prefers-reduced-motion` aware).
- Redesigned Single-File and Comparison `Edit & Export` panes into a compact, fixed-proportion left–right visual cockpit (`Filters & Routing` + `Region & Export`) with streamlined two-row WAV format controls.
- Set default `Frequency Scale` to `Hybrid` across all single-file and comparison views.
- Upgraded the Level Meter to a 4×4 px fluid pixel-wave display and refreshed the extension emblem (`ear_audio.png`).

### Fixed

- Kept the SDK live panel’s RMS and peak readouts visible beside the dB scale. Disposing the native SDK example’s views now leaves audio playing and allows the views to be mounted again.
- Kept local test fixtures (`local-tests/`) out of the packaged VSIX and git working tree.

## [0.7.0] - 2026-11-30

### Added

- Optional first-order Ambisonics monitoring for four-channel files with fixed stereo and Omnitone binaural decoding, channel-order and normalization controls, and binaural head pose.
- Live monitoring badges identify the audible source or decoded FOA program. Offline LUFS and true peak use the selected decode before playback processing, and F0, onset and harmonic analysis use its mono fold-down.
- Document the FOA signal path, validation steps and raw multichannel view contracts; add an installed-VSIX WAV export smoke check for four-channel files.

### Changed

- Waveform, STFT/Mel and Edit & Export show every original channel in order. FOA axis tags follow the declared layout without changing the source samples.
- Multichannel WAV export keeps all channels in their original order and does not bake in FOA decoding. Stereo channel controls are disabled for sources with more than two channels.
- Move runtime-neutral comparison, FFT and EQ modules into `src/shared/`, enforce host/webview import boundaries in ESLint, and use one `npm run check` path locally and in CI with SDK subpath typechecking and benchmark typechecks.

### Fixed

- Retry comparison worker startup after transient failures and skip duplicate queued file snapshots, so unchanged tracks are not re-read, decoded or replaced.
- Keep newly added comparison files muted even after every track has been removed.
- Restart realtime loudness metering on FOA program handoffs and peak resets so stale true-peak values are not carried into the new program.
- Report single-file WAV export success only after the host confirms the write, surface host failures in the pane, and keep the final frame of full-file exports.
- Keep late audio decoders from replacing a reloaded page, release webview resources even when a disposer throws, and skip closing an already-closed audio context.
- Keep local release tooling out of the published VSIX.

## [0.6.1] - 2026-10-26

### Added

- Optional single-file Chroma and predominant melody timelines, with fullscreen and explicit duration/sample-rate limits.
- Optional live spectral centroid, spread and 85% rolloff in single-file and comparison views.
- Z/A/B/C RMS weighting; A/B/C values are dBFS estimates, not calibrated SPL.
- Cancellable browser workers for F0, onset and harmonic analysis. F0/onset can fall back to the host if the worker fails; harmonic analysis requires the worker.
- Experimental standalone visualization SDK: six views, PCM/Web Audio adapters, shared DSP, scoped theme, ESM/type declarations, local tarball packaging and an [integration guide](packages/README.md). SDK packages remain independently versioned at 0.1.0 and unpublished to npm.

### Fixed

- Handle empty native harmonic peak vectors and remove DC offset before spectral descriptor windowing.
- Load and transfer analysis WASM through the webview to respect worker CSP/resource constraints.
- Refresh comparison descriptors when track visibility changes.
- Remove active row/column drag listeners when a live panel is suspended, reset or disposed.

### Changed

- Cache size-specific PCM FFT window and stage coefficients while preserving byte-identical output in the regression corpus.
- Add isolated SDK consumer builds, lifecycle regressions and browser/native acceptance evidence.

## [0.6.0] - 2026-10-17

- Decode AAC locally in a dedicated worker, preserve the final FLAC frame, and validate Ogg Opus and SPHERE playback. Include AAC library notices and corresponding sources in the VSIX.
- Run comparison Essentia analysis in the extension host, settle failed reloads, and pin and validate loudness worklet extraction.
- Separate playback transport interfaces, restore native service event dispatch, and isolate export transforms from playback state.
- Add reversible same-rate integer-delay alignment through Compare Files → Align, with explicit estimate/apply/reset, optional polarity compensation, and a shared session copy for playback, analysis and export. Search uses at most the first 60 seconds within ±2 seconds; source files remain unchanged.
- Publish bilingual [alignment design and ablation notes](doc/blog/audio-alignment-dsp.en.md), linked from the blog index and READMEs.

- Fix the first audio render block in channel monitoring by setting each split-channel analyser to an explicit mono layout before connecting it.
- Prevent stale single-file reloads from replacing newer data, and preserve the source URI scheme/authority when exporting beside remote or virtual files.
- Preserve the playback cursor when opening Live Spec or meters, apply channel/band monitoring with those panels hidden, and replace full-file playback with the selected loop when entering Edit & Export.
- Include exact endpoint samples in RMS/residual measurements despite floating-point time conversion; cancel measurements only when their captured inputs change and always clear cancelled progress.

- Correct polar-field direction, fold negative mono half-cycles to the center, and clamp endpoint interpolation. Validate saved/imported headphone profiles and snapshot chains before UI/audio use; recover safely from malformed persisted EQ.

- Add attenuation-only shared-region RMS matching and same-rate residual RMS/peak measurements via the existing comparison context menu. Matching gains affect playback and mix export, not source analysis.
- Add opt-in headphone EQ rendering to single-file and comparison WAV exports using the monitoring correction chain.
- Compare up to eight native-rate mono/stereo files with one transport, independent active/mute/focus states and stable track colors.
- Share waveform/STFT/Loudness time ranges; choose STFT layouts and fullscreen through a themed visualization context menu.
- Overlay native-buffer Live spectrum, stereo phase, correlation and Loudness/F0/onset/true-peak profiles, including muted active sources.
- Export a selected stem mix with output-rate/channel/bit-depth controls and explicit integer-overload choices.
- Add versioned file reload, cancellable bounded worker analysis, and regression coverage for asynchronous state changes and WAV metadata.
- Unify single-file and comparison styling, track state controls and loudness summaries.
- Reuse Monitor and headphone correction controls; add precise playback entry and double-click volume reset.
- Add an interactive comparison onboarding guide and scrollable pane settings.
- Fix removal during file reload blocking the next load; clean up comparison panels closed during initialization and failed initial opens.
- Settle analysis requests after Worker failure/disposal, and keep cancellation cleanup reliable when Worker messaging fails.
- Render special characters in Loudness hover filenames as text instead of HTML.
- Cache comparison spectrum frequency-bin mapping, tilt and A-weight terms with complete invalidation and unchanged floating-point evaluation order. Add a Git-anchored 4,096-frame byte-equivalence check and alternating before/after DSP benchmark; measured gains apply to stable Ooura analysis settings.
- Keep CQT display smoothing continuous when native audio slices differ by one sample; add a regression test discovered while capturing real playback.
- Remove per-bin interior boundary clamps in B-spline smoothing and the redundant hypot round-trip in polar RMS; pass the unchanged historical benchmark gates in three serial runs with numerical regression checks.
- Drop late single-file host replies after editor disposal/cancellation, handle rejected webview sends, and release document file watchers; cover rapid reopen and delayed CONFIG/AutoEq/STFT/feature/preset replies.
- Compare six downloaded VS Code audio extensions using the unchanged repository benchmark, actual installed-editor preview/playback runs and CRC-verified package measurements; retain historical gate failures, invalid attempts and upstream STFT endpoint differences.
- Add concise, linked English and Chinese READMEs with one current-version highlights block, two reproducible real-audio production-UI GIFs and source-grounded tool comparisons.
- Share CI/release validation, cache npm dependencies, bound test-worker memory and avoid duplicate development/production builds. Release bodies now include the tagged version's bilingual highlights before generated commit notes.
- Exclude unused Opus enhancement model code and Essentia add-on entry imports, recompress the icon without changing pixels, and audit actual VSIX contents to keep demo/build resources out of the package.

All notable changes to **EAR Audio Preview** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.5.0] - 2026-07-20

### Added

- **Getting-started tour** — 24-step interactive spotlight onboarding on first open (persisted via `globalState`), replayable anytime from the `?` button top-right. Try-it steps free the pointer and auto-advance on the real action: switching workspace tabs, expanding the Transport monitor panel, toggling the level meter, right-clicking it into M/S, and opening/closing Settings, Curve Correction, the shortcut list and Audio info.
- **Benchmark suite** — `npm run bench` / `bench:size` / `bench:compare`: five-dimension micro-benchmarks (dsp / anim / pipeline / io / render) with per-case ops/s, p95, frame-budget share and alloc-per-op, plus locked speed (+10%) and bundle-size (+1%) regression gates against `bench/baseline.json`.
- **Behavior anchors** — 450+ tests now lock DSP numerics (frame timing, STFT dB layout, log-frequency axis, monitoring matrix, WAV encoding) and cross-process contracts (message types, viewType, persisted keys).
- **Deep-dive blog** — anisotropic spectrogram rendering (time-sharp / frequency-smooth, RX/Audition-style): [English](doc/blog/anisotropic-spectrogram-rendering.en.md) · [中文](doc/blog/anisotropic-spectrogram-rendering.md), linked from the README.

### Changed

- **Measured speedups** (micro-benchmarks vs the locked v0.4.0 baseline): F0/onset sequence analysis **6.4×** (2.97 → 0.46 ms / 3 s clip), offline STFT framing **2.3×** (8.47 → 3.72 ms), spectrogram wire deserialization **3.0×** (1.68 → 0.56 ms), WAV export encoding **1.9×** (5.40 → 2.85 ms / 5 s stereo), one-shot spectrogram analysis **−23%** (34.1 → 26.3 ms); RAF frame-prep paths now allocate zero arrays per frame (was ~6).
- **Sharper zoomed STFT** — FFT window boosted by time-zoom level (capped at W8192; manual larger windows are no longer downgraded) and canvas supersampling raised to dpr×2 (cap 3.5); spectrogram canvas is 10% shorter with top time ticks kept inside the canvas.
- **60 Hz pipeline** — loudness worklet reports at display rate (was 50 ms — 3× the update frequency), F0/onset strips analyze at ~60 frames/s (was ~45), and meter/spectrum ballistics stay frame-rate independent.
- **Leaner runtime & package** — per-frame Essentia WASM vectors are freed (`freeEssentiaVector`), analysis loops yield on a 12 ms time budget, RAF hot paths reuse scratch buffers; dead essentia-wasm fallback chain and stale chunks removed: `.vsix` **15.6 → 5.6 MB (−64%)**, dist gzip −9%.
- **Curve Correction shortcut** — now opens with the bare `E` key; the former `Cmd/Ctrl+Shift+E` chord is intercepted by the IDE workbench and never reached the webview.
- **Keyboard shortcut panel** — masonry two-column layout (staggered group headers, no row-height holes) and entries for wheel-volume, fullscreen and monitoring shortcuts.
- **Settings panel** — removed the dead Waveform-visible toggle (the waveform always renders).

### Fixed

- **Playhead reprojection** — leaving Edit & Export no longer drags the white cue line to the far left; overlays reproject against the restored time window immediately.
- **Level meter** — right-clicking between L/R and M/S now updates labels instantly while paused (was only during playback).
- **Protocol hygiene** — `WebviewMessageType.ERROR` no longer shares the `"RELOAD"` literal; webview error messages are safely stringified; `pause()` is idempotent and the `AudioContext` is closed on dispose.
- **Packaging** — `vscode:prepublish` cleans `dist/` so stale chunks can never ship again.

## [0.4.0] - 2026-06-28

### Added

- **CQT spectrum analyzer (PAZ-style)** — Constant-Q live spectrum in the Live Spec pane, reverse-engineered from Waves PAZ Analyzer. Per-bin Goertzel DFT with a variable-Q psychoacoustic model (Q ≈ 3.85–6.97 below 250 Hz, ≈ 10 above) so low bands stay readable and high bands stay smooth.
- **Left-edge rendering** — each band is drawn at its geometric-mean left edge `sqrt(center[k-1] × center[k])` with straight-line connections; the axis is pinned to 6 Hz and the last band extends to Nyquist. This reproduces PAZ's flat-top-at-low / smooth-at-high curve shape and puts peaks where PAZ puts them.
- **Peak Hold** — max-hold envelope over the live curve with a configurable hold time; double-click the spectrum to reset.
- **Deep-dive blog** — bilingual write-up of the reverse-engineering work: [English](doc/blog/cqt-spectrum-analyzer.en.md) · [中文](doc/blog/cqt-spectrum-analyzer.md), linked from the README.
- **Knowledge base** — `doc/knowledge-base/paz-spectrum-rendering.md` documenting the CQT model, left-edge math, and axis conventions.

### Changed

- **Setting `liveCqtBins` → `liveCqtLfRes`** — the CQT control now picks low-frequency resolution (40 / 20 / 10 Hz, default 40) instead of a fixed bin count. Lower values add more low-end detail at higher CPU cost.
- **Live spectrum release default** 8 → 15 dB/s — faster decay reads better on music; the old 35% fallback path was dropped.
- **Hearing protection now defaults on** — playback starts with the peak-dBFS mute guard active.
- **Sound field defaults** — default mode is now `polarSample`; polar sample radius gamma default 1 → 0.5 (range tightened to 0.1–1.0).

### Notes

- The CQT analyzer runs live only; STFT/offline spectrogram is unchanged.

## [0.3.0] - 2026-06-18

### Added

- **Headphone curve correction (Monitor)** — real-time parametric EQ compensation via Web Audio `BiquadFilterNode`, integrated into the Transport FAB Monitor popover
- **AutoEq integration** — search [autoeq.app](https://autoeq.app) for headphone models; extension host proxies API calls (entries, targets, PEQ presets) so the webview stays CSP-safe
- **Curve Correction overlay** — full-screen panel for model search, frequency-response visualization, parametric band editing, and BYPASS toggle (`Cmd+Shift+E` / `Ctrl+Shift+E`)
- **EQ preset persistence** — save profiles to workspace (`.vscode/ear-headphone-eq.json`) or extension `globalState`; load on open with per-workspace override
- **EQ monitor strip** — compact profile summary row in the Monitor section (model, target, bypass state)
- **Setting** `EarAudioPreview.headphoneEq.bypassByDefault` — safe default: bypass correction when no saved profile exists

### Changed

- **README** — headphone EQ usage, network/privacy notes for AutoEq; roadmap item marked done
- Removed obsolete `audio-preview-perf-upgrade-plan.md` and unused `images/how-to-use.gif`

### Notes

- v0.3.0 applies headphone EQ to **live playback only**; Edit & Export processed output is not yet baked with the correction curve.

## [0.2.0] - 2026-06-08

First public release on the [Visual Studio Marketplace](https://marketplace.visualstudio.com/) under publisher **Eps-Acoustic-Revolution-Lab**.

### Added

- **Edit & Export pane** — region selection, preview listen, and WAV export (`audioExportService`, `editListenService`, `editExportSettingsService`)
- **Settings overlay** — gear-triggered popover (`metaFab` + `settingsOverlay`) replacing the bottom-sheet FAB sheet
- **Keyboard shortcuts overlay** — in-editor shortcut reference panel
- **Transport FAB** — compact bottom-left play/volume/monitor popover; seek bar lives in the STFT waveform area
- **ear-eq UI kit** — design tokens, rotary knob, segmented controls, and sliding-focus tab chrome
- **Loudness multi-strip timeline** — stacked LUFS, F0 (PitchYinFFT), and onset-flux strips on a shared time axis with drag-to-select
- **Extension-host Essentia analysis** — STFT and sequence features (F0, spectral flux) offloaded to the Node.js host for CSP-safe Essentia.js (`essentiaHost`, `stftHost`, `sequenceFeatureHost`, `essentiaHostClient`)
- **Timeline strip chart utilities** — reusable strip rendering and `timelinePlotLayout` for waveform/LUFS alignment
- **Hearing protection** — optional peak-dBFS mute threshold in Player settings

### Changed

- **Extension identity** — package name `wav-preview` → `ear-audio-preview`; marketplace ID `Eps-Acoustic-Revolution-Lab.ear-audio-preview`
- **Runtime identifiers** renamed from upstream legacy names to EAR branding:
  - Custom editor `viewType`: `wavPreview.audioPreview` → `earAudioPreview.audioPreview`
  - Settings namespace: `WavPreview.*` → `EarAudioPreview.*`
  - Analyze UI cache key: `wavPreview.analyzeUiCache.v1` → `earAudioPreview.analyzeUiCache.v1`
  - Webview cursor readout event: `wav-preview-cursor-readout` → `ear-audio-preview-cursor-readout`
- **Workspace chrome** — minimal top tab bar; transport and settings moved to bottom-left FABs
- **Loudness pane** — fixed chart height on tab re-entry; LUFS curve aligned with waveform timeline
- **Player bar** — playback controls consolidated into Transport FAB; global header transport removed
- **Edit pane** — `easyCut` module replaced by full `editExport` workflow with ear-eq panel surfaces

### Migration

Users with manual `settings.json` entries must update `workbench.editorAssociations` and rename `WavPreview.*` keys to `EarAudioPreview.*`. See README → *Migrating from upstream or older builds*.

Analyze UI cache stored under the old `wavPreview.analyzeUiCache.v1` key is not migrated; panel settings reset once after upgrade.

## [0.1.0] - 2026-05-24

Initial release of **EAR Audio Preview** by [Eps-Acoustic-Revolution-Lab](https://github.com/Eps-Acoustic-Revolution-Lab) — a professional-grade audio analysis Custom Editor for VS Code. Rebuilt from the upstream [vscode-audio-preview](https://github.com/sukumo28/vscode-audio-preview) foundation with an entirely new decode, DSP, rendering, and metering stack.

### Added

#### Core editor

- VS Code **Custom Editor** for in-workspace audio preview and analysis
- Chunked file streaming from the extension host (3 MB chunks) with decode progress on the FAB ring
- Settings persistence via extension `globalState` (debounced analyze UI cache)
- Workspace trust support with limited capability in untrusted workspaces

#### Supported formats

| Extension | Decoder |
|-----------|---------|
| `.wav` `.aac` `.m4a` `.sph` | Browser `decodeAudioData` |
| `.mp3` | `mpg123-decoder` (WASM worker) |
| `.flac` | `@wasm-audio-decoders/flac` |
| `.ogg` | Ogg Vorbis WASM |
| `.opus` | `ogg-opus-decoder` |

#### Workspace panes

- **STFT** — multi-channel waveform + GPU spectrogram with drag-to-zoom on time, frequency, and amplitude axes
- **Live Spec** — real-time goniometer, phase-correlation spectrum, and log-spaced spectral analyzer with peak hold and HF tilt; expandable fullscreen
- **Loudness** — offline EBU R128 profile (integrated / short-term / momentary LUFS, LRA, PLR, true-peak markers) with time-region selection
- **Edit & Export** — WAV export of selected time regions (EasyCut)

#### Decode & playback

- Per-format WASM decoders — no Docker or FFmpeg build step required
- Full Web Audio playback graph: source → HPF/LPF biquad → gain → destination
- Optional auto-play on seek, spacebar toggle, dB or linear volume scale
- Playback filters with optional spectrogram frequency-range sync

#### Analysis & visualization

- **WebGL2 GPU spectrogram** via `twgl.js` (~7× faster than Canvas2D on Apple Silicon benchmarks)
- Dual FFT backends: **Ooura** (default, pure JS) and **Essentia.js** (multi-window, offline LUFS)
- Frequency scales: linear, log piecewise, and mel
- Auto-FFT mode adapting window size to visible time range
- High-resolution spectrogram canvas option for high-DPI displays
- Hover readouts: RMS, peak, true-peak on waveform; frequency and dB on spectrogram
- Consistent graph interaction: click to cue, drag to zoom/select, right-click to reset (Ctrl/Shift for axis constraints)

#### Live monitoring

- Analyser tap on the playback graph (no impact on main output)
- Stereo level meter — L/R or M/S RMS + peak bars with peak-hold and clip LEDs
- Goniometer — Polar Sample, Polar Level, and Lissajous modes (WebGL2 or Canvas2D)
- Per-bin phase correlation spectrum (ρ ∈ [−1, 1])
- Live log spectrum analyzer with configurable release rate, peak hold, and HF tilt (0–6 dB/oct)
- Monitoring matrix — solo L, R, M (mid), S (side); 5-band parametric monitor with configurable crossover edges

#### Loudness & dynamics

- Offline EBU R128 loudness profile over the full file (`loudness-worklet` + `OfflineAudioContext`)
- Live EBU R128 metering during playback with session max true-peak tracking
- True peak at file, window, and buffer levels via `ebur128-wasm`
- BSpline-smoothed LUFS curves for display

#### Developer experience

- Webpack build: `dist/extension.js` (Node), `dist/audioPreview.js` (webview), `dist/web/extension.js` (VS Code for Web)
- Jest unit tests with jsdom and jest-canvas-mock
- ESLint + Prettier tooling
- VSIX packaging via `@vscode/vsce` (`npm run vsix`)
- GitHub Actions CI (lint, test, webpack, VSIX package)
- GitHub Actions release workflow (tag-triggered + manual dispatch)

### Changed

- Rebrand from upstream **Wav Preview** to **EAR Audio Preview**
- Publisher, repository, icon, and metadata updated to **Eps-Acoustic-Revolution-Lab** identity
- Node.js CI runtime upgraded to 20
