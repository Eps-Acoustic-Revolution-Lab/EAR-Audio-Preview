# EAR Audio Preview — Offline Performance Audit (100 Verified Issues)

## Executive Summary

This audit catalogs **100 distinct, code-verified offline performance issues** (`PERF-001` through `PERF-100`) across the TypeScript/Webview/WASM architecture of EAR Audio Preview at commit `6330a9a`, paired with **78 real measured Node.js benchmark cases** and **18 comparative scaling ratios** in `perf-audit/results.json`.

| Metric | Value |
| --- | --- |
| Base Git Commit | `6330a9a` |
| Runtime & Platform | Node `v24.9.0`, `darwin/arm64`, 18 CPUs, `--expose-gc=true` |
| Benchmark Mode & Date | `full` (`2026-12-15T08:13:51.134Z`) |
| Total Issues | **100** (`PERF-001`–`PERF-100`) |
| Evidence Split | **71 `MEASURED`** / **29 `CODE_VERIFIED`** |
| Severity Split | **44 P0** / **49 P1** / **7 P2** |
| Measured Cases / Ratios | **78 cases** across 8 suites / **18 ratios** |

## Quick-Start Reproduction

```bash
bash perf-audit/reproduce.sh
bash perf-audit/reproduce.sh --quick
node perf-audit/run.mjs --suite stft
node perf-audit/run.mjs --case loudness.ebur128.real.redundantTriplePass.300s
node perf-audit/verify-guardrails.mjs
node perf-audit/verify-issues.mjs
```

## Category & Evidence Breakdown

| Category | Total | P0 | P1 | P2 | MEASURED | CODE_VERIFIED |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| IPC & Memory | 12 | 8 | 4 | 0 | 7 | 5 |
| Decoders | 12 | 3 | 7 | 2 | 9 | 3 |
| STFT & Spectrogram | 16 | 9 | 7 | 0 | 12 | 4 |
| Sequence & Harmonic | 12 | 4 | 7 | 1 | 8 | 4 |
| Loudness & True Peak | 11 | 4 | 7 | 0 | 8 | 3 |
| Comparison & Alignment | 13 | 5 | 8 | 0 | 11 | 2 |
| FOA & Export | 10 | 7 | 3 | 0 | 8 | 2 |
| Offline DSP Math | 8 | 0 | 4 | 4 | 8 | 0 |
| Worker & Lifecycle | 6 | 4 | 2 | 0 | 0 | 6 |
| **Total** | **100** | **44** | **49** | **7** | **71** | **29** |

## Top 15 Measured P0 Bottlenecks

| Rank | ID | Issue | Location | Case ID | Mean | p95 | Alloc/Op | RSS Delta |
| ---: | --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| 1 | `PERF-041` | computeHarmonicFeatures blocks 4.78s on 60s audio with unchunked full-signal Melodia WASM | `src/shared/harmonicFeatureCompute.ts:214-260` | `harmonic.essentia.real.60s` | 4779.43 ms | 4779.43 ms | 9276.9 KiB | +22.06 MB |
| 2 | `PERF-042` | Harmonic chroma loop performs 6 WASM embind crossings per 50ms frame | `src/shared/harmonicFeatureCompute.ts:142-210` | `harmonic.essentia.real.30s` | 2295.85 ms | 2297.82 ms | 24191.1 KiB | +18.88 MB |
| 3 | `PERF-053` | LoudnessService.truePeakWindow executes redundant triple ebur128 WASM pass (2.04s on 300s) | `src/webview/services/loudnessService.ts:290-310` | `loudness.ebur128.real.redundantTriplePass.300s` | 2038.94 ms | 2068.31 ms | 1.8 KiB | +175.78 MB |
| 4 | `PERF-045` | computeSequenceFeatures takes 1.00s on 60s audio due to 4x per-frame WASM embind churn | `src/shared/sequenceFeatureCompute.ts:126-193` | `sequence.essentia.real.60s.adaptive` | 1000.81 ms | 1004.86 ms | 15935.0 KiB | +0.09 MB |
| 5 | `PERF-025` | Essentia STFT incurs 3x per-frame WASM embind crossings, running 6.05x slower than JS Ooura | `src/shared/stftEssentiaCompute.ts:80-95` | `stft.essentia.real.60s.w4096h1024` | 880.29 ms | 884.51 ms | 15848.4 KiB | +43.81 MB |
| 6 | `PERF-026` | Essentia STFT recomputes the window function inside WASM on every single frame | `src/shared/stftEssentiaCompute.ts:81-88` | `stft.essentia.real.30s.w4096h1024` | 440.07 ms | 441.28 ms | 6055.2 KiB | +0.66 MB |
| 7 | `PERF-054` | _runSourceAnalysis runs full-file truePeakFile() on UI thread after worklet already measured it | `src/webview/services/loudnessService.ts:407-414` | `loudness.ebur128.real.redundantTriplePass.60s` | 413.56 ms | 416.91 ms | 1.6 KiB | 0.00 MB |
| 8 | `PERF-077` | encodeRenderedWav attenuates via Float32Array.from(channel, fn) burning 403ms & 78 MiB alloc | `src/webview/services/wavExportFormat.ts:148-154` | `export.overloadAttenuate.60sStereo` | 403.26 ms | 426.21 ms | 78365.3 KiB | +157.72 MB |
| 9 | `PERF-027` | Essentia STFT computes and allocates all windowSize/2 bins even when frequency-zoomed | `src/shared/stftEssentiaCompute.ts:41-55` | `stft.essentia.real.10s.w8192h1024` | 274.35 ms | 275.66 ms | 15511.3 KiB | -2.50 MB |
| 10 | `PERF-078` | floatTo16BitPCM blocks UI thread encoding monolithic 300s WAV buffer (176ms) | `src/webview/encoder.ts:95-115` | `export.wav16.300sStereo` | 176.32 ms | 180.72 ms | 1188.1 KiB | 0.00 MB |
| 11 | `PERF-057` | Waveform/spectrogram hover runs triple-pass ebur128 WASM on 16,384 samples every frame | `src/webview/components/figureInteraction/figureInteractionComponent.ts:331-363` | `loudness.ebur128.real.hoverWindow16k.60frames` | 162.45 ms | 163.85 ms | 35.5 KiB | 0.00 MB |
| 12 | `PERF-014` | SPHERE files are decoded twice synchronously on the webview UI thread | `src/webview/decoders/decoderFactory.ts:22-26` | `decoders.sphere.32bit.30s4ch` | 157.82 ms | 159.00 ms | 316.4 KiB | +51.66 MB |
| 13 | `PERF-029` | Ooura STFT runs synchronously on webview UI thread allocating boxed number[][] grids | `src/webview/services/analyzeService.ts:255-316` | `stft.ooura.60s.w4096h1024` | 145.40 ms | 147.59 ms | 25664.5 KiB | +22.08 MB |
| 14 | `PERF-079` | 24-bit WAV encoder writes 3 DataView.setUint8 calls per sample with inner depth branching | `src/webview/encoder.ts:58-81` | `export.wav24.300sStereo` | 143.19 ms | 144.19 ms | 11.4 KiB | +164.81 MB |
| 15 | `PERF-069` | Comparison Essentia STFT runs dual-channel essentiaSpectrum per hop across Node host | `src/shared/comparisonDsp.ts:125-145` | `comparison.nativeSpectrum.essentiaTile.10s` | 133.37 ms | 136.00 ms | 2520.6 KiB | +0.53 MB |

## Key Measured Scaling & Comparison Ratios

| Ratio Key | Measured Factor |
| --- | ---: |
| `ipcDoubleCopyVsSingleCopy50mb` | **2.716x** |
| `webviewFloat32FromVsSlice300s` | **1.781x** |
| `oggOpusTripleCrcVsSingle10mb` | **3.018x** |
| `essentiaVsOouraStft5s` | **6.705x** |
| `essentiaVsOouraStft30s` | **5.596x** |
| `essentiaVsOouraStft60s` | **6.054x** |
| `essentiaStft60sVs30sScaling` | **2.000x** |
| `oouraMelVsLinearStft30s` | **1.619x** |
| `harmonic60sVs5sScaling` | **11.850x** |
| `ebur128TriplePassVsStereo60s` | **2.161x** |
| `ebur128Triple300sVs60sScaling` | **4.930x** |
| `wav24VsWav16_60sStereo` | **0.811x** |
| `wav32fVsWav16_60sStereo` | **0.427x** |
| `wav24VsWav16_300sStereo` | **0.812x** |
| `alignedForcedYieldVsDirect60s` | **29.916x** |
| `alignmentComplexVsOouraRealFft64k` | **1.708x** |
| `alignmentMaxLag10sVs2s60s` | **2.387x** |
| `weightedRmsAVsZ` | **3.257x** |

## Complete 100-Issue Catalog

### IPC & Memory (12 Issues)

#### PERF-001 — Extension host double-copies every 3 MB IPC file chunk

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/audioPreviewEditor.ts:409-421` (`AudioPreviewEditorProvider.onReceiveMessage`)
- **Measured Metrics (`ipc.chunkDoubleCopy.150mb`)**: 150 MB double-copy: mean=14.4166ms, p95=18.7674ms, rssDelta=+34.69MB; 50 MB double-copy (5.2549ms, +78.06MB RSS) vs single-copy (1.9348ms, +21.63MB RSS) = 2.716x slower
- **Repro**: `node perf-audit/run.mjs --case ipc.chunkDoubleCopy.150mb`
- **Root Cause**: dd.slice(msg.data.start, msg.data.end) already allocates a standalone Uint8Array/ArrayBuffer, and wrapping it in new Uint8Array(...).buffer allocates and memcpys a second full 3 MB buffer per chunk before postMessage structured cloning.
- **Impact**: 2.716x CPU overhead and 2x transient memory bandwidth on every file open (up to 300+ MB copied for a 150 MB WAV), causing RSS spikes in the shared VS Code Extension Host.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Stream file ranges directly from Rust ear-core via memory-mapped or chunked file-descriptor reads (pread/mmap) without duplicating buffers across IPC.

#### PERF-002 — Comparison host loads full file to RAM before slicing 3 MB IPC chunks

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/comparison/comparisonHost.ts:362-403` (`ComparisonHost.open`)
- **Measured Metrics (`ipc.chunkSingleCopy.50mb`)**: 50 MB single-copy chunking: mean=1.9348ms, p95=3.6959ms, alloc=0.70KiB, rssDelta=+21.63MB per track (scales linearly up to 8 comparison tracks)
- **Repro**: `node perf-audit/run.mjs --case ipc.chunkSingleCopy.50mb`
- **Root Cause**: On the first compare.read, vscode.workspace.fs.readFile loads the entire encoded audio file into file.bytes in Node RAM, then slices 3 MB copies sequentially until EOF before clearing file.bytes.
- **Impact**: Loading 8 large uncompressed files in comparison mode spikes Extension Host RSS by hundreds of megabytes while serializing full-file buffers through postMessage.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Open comparison tracks by native path inside ear-engine/ear-core with zero-copy mmap or streaming demuxers, sending only lightweight metadata and rendered overview tiles to the UI.

#### PERF-003 — AudioPreviewDocument pins full raw file bytes indefinitely in Node RAM

- **Severity / Evidence**: `P0` · `CODE_VERIFIED`
- **Location**: `src/audioPreviewEditor.ts:49-72` (`AudioPreviewDocument.readFile`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: AudioPreviewDocument.create calls vscode.workspace.fs.readFile(uri) and stores the complete Uint8Array in this._documentData for the entire lifetime of the custom document; neither chunk completion nor dispose() releases _documentData.
- **Impact**: Every open audio editor permanently pins 1x full raw file size in the Node Extension Host in addition to the webview copy and decoded PCM AudioBuffer.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Never hold raw file bytes in Extension Host RAM; keep only file path and stat fingerprint, delegating random-access reads and decoding to ear-core.

#### PERF-004 — Single-file custom editor sets retainContextWhenHidden: true

- **Severity / Evidence**: `P0` · `CODE_VERIFIED`
- **Location**: `src/audioPreviewEditor.ts:124-135` (`AudioPreviewEditorProvider.register`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: registerCustomEditorProvider enables webviewOptions.retainContextWhenHidden: true, preventing VS Code from suspending or reclaiming hidden audio editor webviews.
- **Impact**: Opening 5-10 long audio files keeps every tab's decoded AudioBuffer, raw _fileData, STFT caches, WebGL textures, and WASM heaps resident simultaneously (multi-GB RSS).
- **Rust Remediation (`ear-core` / `ear-engine`)**: Persist lightweight view state in ear-engine and allow hidden tabs to evict decoded PCM/textures, rehydrating instantly from ear-core's shared cache on focus.

#### PERF-005 — Comparison panel sets retainContextWhenHidden: true across up to 8 tracks

- **Severity / Evidence**: `P0` · `CODE_VERIFIED`
- **Location**: `src/comparison/comparisonHost.ts:67-76` (`ComparisonHost.open`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: createWebviewPanel configures retainContextWhenHidden: true for the multi-track comparison panel, retaining all 8 decoded AudioBuffers, aligned duplicates, 32 MB StftCache, waveform envelopes, and background workers while hidden.
- **Impact**: A single backgrounded 8-track comparison session permanently retains 1-2+ GB of Chromium renderer and worker memory.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Store track audio and tile caches in a bounded LRU inside ear-core/ear-engine so hidden comparison views hold zero duplicate PCM in the webview.

#### PERF-006 — Webview copies decoded PCM via JS-iterated Float32Array.from per channel

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/components/webview/webview.ts:734-742` (`WebView.activateUI`)
- **Measured Metrics (`ipc.webviewFloat32From.300sStereo`)**: 300s stereo Float32Array.from: mean=7.6383ms, p95=10.3757ms, rssDelta=+214.00MB vs typed slice (4.2896ms, 0MB RSS) = 1.781x slower
- **Repro**: `node perf-audit/run.mjs --case ipc.webviewFloat32From.300sStereo`
- **Root Cause**: WebView.activateUI allocates an extra Float32Array via Float32Array.from(decoder.samples[ch]) (which runs JS iteration protocol) before calling audioBuffer.copyToChannel(d, ch), even though decoder.samples[ch] is already a Float32Array.
- **Impact**: Adds an unnecessary 115.2 MB full-file allocation and 214 MB RSS spike on 300s stereo files, taking 1.781x longer than memcpy-backed typed slice and blocking UI activation.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Decode directly into planar f32 buffers inside ear-core and stream playback/visualization windows without duplicating whole-file AudioBuffers in the webview.

#### PERF-007 — WebView._fileData retains full raw encoded bytes after decode completes

- **Severity / Evidence**: `P1` · `CODE_VERIFIED`
- **Location**: `src/webview/components/webview/webview.ts:589-599` (`WebView.onReceiveMessage`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: WebView allocates this._fileData = new Uint8Array(msg.data.wholeLength) on the first DATA chunk and passes it to _createDecoder, but never sets this._fileData = undefined after activateUI finishes decoding.
- **Impact**: Permanently doubles webview memory footprint alongside the decoded AudioBuffer (e.g., an extra 150 MB retained per open WAV tab until reload or tab close).
- **Rust Remediation (`ear-core` / `ear-engine`)**: Eliminate raw-byte buffering in the webview altogether by decoding inside ear-core directly from disk.

#### PERF-008 — Serial stop-and-wait IPC chunk protocol stalls large file transfers

- **Severity / Evidence**: `P1` · `CODE_VERIFIED`
- **Location**: `src/webview/components/webview/webview.ts:579-609` (`WebView.onReceiveMessage`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: After CONFIG, the webview requests 500 KB, waits for the host reply, then requests sequential 3 MB chunks one at a time (if end < wholeLength -> postMessage next DATA), incurring 50+ serial IPC round-trips for a 150 MB file.
- **Impact**: IPC round-trip latency and main-thread scheduling jitter accumulate linearly with file size, delaying time-to-first-waveform on remote/SSH and large local workspaces.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Bypass VS Code webview postMessage file transfer completely by having ear-core read the file natively or stream over a pipelined local binary channel.

#### PERF-009 — EssentiaHostClient copies and transfers entire channel PCM regardless of time zoom

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/services/essentiaHostClient.ts:189-219` (`EssentiaHostClient.requestStft`)
- **Measured Metrics (`ipc.stftFullChannelSlice.300s`)**: 300s mono channel slice copy: mean=1.6801ms, p95=1.8676ms, bytesCopied=57,600,000 (57.6 MB per channel before Electron IPC structured clone)
- **Repro**: `node perf-audit/run.mjs --case ipc.stftFullChannelSlice.300s`
- **Root Cause**: requestStft slices channelData.buffer.slice(byteOffset, byteOffset + byteLength) over the entire channel instead of slicing only [minTime - windowSize/2, maxTime + windowSize/2], sending the whole track over IPC on every Essentia STFT cache miss.
- **Impact**: Zooming into a 1-second region of a 5-minute stereo file copies and IPC-serializes 115.2 MB of PCM across Electron processes on every zoom/window/hop change.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Keep decoded PCM resident in ear-core and send only lightweight STFT parameter structs (channel, start_sample, end_sample, n_fft, hop) over IPC.

#### PERF-010 — STFT wire unpacks compact Float32Array into boxed number[][] then re-flattens

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/services/essentiaHostClient.ts:92-102` (`EssentiaHostClient._cacheSpectrogram`)
- **Measured Metrics (`ipc.stftWireRoundTrip.1800x2048`)**: 1800x2048 wire->number[][]->slice->flatten: mean=8.1480ms, p95=12.1670ms, alloc=11,006.97KiB, heapPeak=120.75MB, rssDelta=+47.89MB
- **Repro**: `node perf-audit/run.mjs --case ipc.stftWireRoundTrip.1800x2048`
- **Root Cause**: _cacheSpectrogram calls stftWireToSpectrogram to expand compact row-major Float32Array (4 B/val) into JS number[][] (8+ B/val + array headers), caches up to 4 grids, slices each row with row.slice(), and finally flattens right back to Float32Array for WebGL upload.
- **Impact**: Burns 11+ MiB JS heap allocations and +47.89 MB RSS per STFT round-trip while doubling memory for cached spectrograms (up to 4 cached grids x ~30 MB+ each).
- **Rust Remediation (`ear-core` / `ear-engine`)**: Keep spectrograms strictly as contiguous row-major Float32Array (or R16F/R32F packed buffers) end-to-end from ear-core through cache directly into WebGL texImage2D.

#### PERF-011 — profileToWire duplicates all 8 sequence and harmonic typed arrays via buffer.slice

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/shared/sequenceFeatureCompute.ts:57-81` (`profileToWire`)
- **Measured Metrics (`ipc.sequenceProfileToWire.7200`)**: 7200 sequence + 6000 chroma + 112500 melody wire round-trip: mean=0.1118ms, p95=0.1606ms, alloc=4.52KiB, rssDelta=+8.86MB
- **Repro**: `node perf-audit/run.mjs --case ipc.sequenceProfileToWire.7200`
- **Root Cause**: profileToWire and harmonicToWire copy every freshly allocated Float32Array (timeSec, f0Hz, f0Confidence, onsetFlux, chroma, chromaTimeSec, melodyHz, melodyConfidence) via .buffer.slice()/.slice().buffer even when the producer owns those buffers exclusively.
- **Impact**: Doubles transient typed-array allocation (+8.86 MB RSS delta for 5-min clip with 112.5k melody frames) before postMessage structured cloning.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Pack sequence and harmonic curves into a single flat binary buffer in ear-core and transfer ownership zero-copy to the frontend.

#### PERF-012 — Startup synchronously scans every sample of every channel for min/max amplitude

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/services/analyzeSettingsService.ts:1158-1172` (`AnalyzeSettingsService.fromDefaultSetting`)
- **Measured Metrics (`ipc.bufferMinMaxScan.60s8ch`)**: 60s 8-channel synchronous min/max scan: mean=26.8499ms, p95=27.6654ms, alloc=48.46KiB (blocks main UI thread during activateUI)
- **Repro**: `node perf-audit/run.mjs --case ipc.bufferMinMaxScan.60s8ch`
- **Root Cause**: AnalyzeSettingsService.fromDefaultSetting iterates sample-by-sample across every channel of the decoded AudioBuffer on the main UI thread solely to find global min/max amplitude bounds.
- **Impact**: Adds 26.85 ms of synchronous main-thread jank on a 60s 8ch clip (over 130 ms on 5-min 8ch), duplicating work that decoding and waveform envelope generation already touch.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Compute exact per-channel min/max/peak/RMS and waveform mipmaps in a single fused SIMD pass during ear-core decode.

### Decoders (12 Issues)

#### PERF-013 — SphereDecoder uses per-byte 2**(index*8) exponentiation in inner PCM decode loop

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/decoders/sphereDecoder.ts:176-187` (`SphereDecoder.decode`)
- **Measured Metrics (`decoders.sphere.24bit.60sStereo`)**: 60s stereo 24-bit SPHERE decode: mean=129.3974ms, p95=130.1600ms, alloc=303.32KiB, rssDelta=+60.30MB (17.28 MB payload)
- **Repro**: `node perf-audit/run.mjs --case decoders.sphere.24bit.60sStereo`
- **Root Cause**: Inside the triple-nested frame x channel x byte loop, SphereDecoder computes value += this._data[offset + byte] * 2 ** (index * 8) and divides by sign on every sample instead of specialized 16/24/32-bit bit-shift + reciprocal-multiply loops.
- **Impact**: Blocks the main webview thread for 129.4 ms on a 60s stereo 24-bit SPHERE file (over 640 ms for 5 minutes) with 60.3 MB RSS growth.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Implement specialized little/big-endian 8/16/24/32-bit PCM unpackers in Rust ear-core using SIMD and reciprocal float scaling off the UI thread.

#### PERF-014 — SPHERE files are decoded twice synchronously on the webview UI thread

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/decoders/decoderFactory.ts:22-26` (`createDecoder`)
- **Measured Metrics (`decoders.sphere.32bit.30s4ch`)**: Single 30s 4ch 32-bit SPHERE decode: mean=157.8185ms, p95=158.9981ms, alloc=316.38KiB, rssDelta=+51.66MB (executed 2x = ~315.6ms UI freeze per open)
- **Repro**: `node perf-audit/run.mjs --case decoders.sphere.32bit.30s4ch`
- **Root Cause**: createDecoder calls decoder.decode() at line 24 for .sph files, and then WebView.activateUI (src/webview/components/webview/webview.ts:728) unconditionally calls decoder.decode() a second time; unlike WasmDecoder/WebAudioDecoder where decode() is a no-op, SphereDecoder.decode() calls this.dispose() and re-decodes the entire file from scratch.
- **Impact**: Exactly doubles SPHERE decode latency and memory churn synchronously on the UI thread (~316 ms freeze on a 30s 4ch 32-bit file).
- **Rust Remediation (`ear-core` / `ear-engine`)**: Move SPHERE demuxing and PCM decoding into ear-core's unified async decode pipeline with idempotent decoded-buffer handles.

#### PERF-015 — SphereDecoder parses ASCII headers via byte-by-byte string concatenation

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/decoders/sphereDecoder.ts:50-60` (`SphereDecoder.decode`)
- **Measured Metrics (`decoders.sphere.16bit.10sStereo`)**: 10s stereo 16-bit SPHERE decode: mean=16.9930ms, p95=17.5255ms, alloc=194.46KiB, rssDelta=+11.08MB
- **Repro**: `node perf-audit/run.mjs --case decoders.sphere.16bit.10sStereo`
- **Root Cause**: The local ascii() helper iterates byte-by-byte over up to 1 MiB headers appending text += String.fromCharCode(byte), creating O(N) intermediate strings instead of validating bytes and decoding with TextDecoder.
- **Impact**: Adds GC pressure and quadratic rope-flattening cost on large NIST SPHERE headers alongside synchronous 16-bit PCM unpacking.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Parse SPHERE ASCII headers directly over &[u8] slices in ear-core without allocating per-byte strings.

#### PERF-016 — decodeOggOpus runs full-file Ogg CRC-32 validation three separate times

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/decoders/wasmDecoder.ts:39-56` (`decodeOggOpus`)
- **Measured Metrics (`decoders.oggOpusTripleCrc.10mb`)**: 10 MB Ogg Opus triple-CRC: mean=64.5518ms, p95=66.7109ms, alloc=67.53KiB vs single-CRC (21.3886ms) = 3.018x slower
- **Repro**: `node perf-audit/run.mjs --case decoders.oggOpusTripleCrc.10mb`
- **Root Cause**: sequentialOggOpusStreams calls singleOggOpusLength (pass 1), then trimSingleOggOpus calls singleOggOpusLength again (pass 2), then decodeOggOpus calls singleOggOpusLength a third time (pass 3), hashing every byte of the file three times on the UI thread.
- **Impact**: Wastes 43+ ms of synchronous main-thread CPU per 10 MB Opus file (3.018x overhead) before and after WASM decoding.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Perform single-pass Ogg page framing, CRC validation, and granule-position trimming inside ear-core using Symphonia/libopus in Rust.

#### PERF-017 — singleOggOpusLength runs scalar byte-by-byte JS CRC-32 with inner branch

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/decoders/oggOpusLength.ts:56-64` (`singleOggOpusLength`)
- **Measured Metrics (`decoders.oggOpusSingleCrc.10mb`)**: 10 MB single Ogg CRC pass: mean=21.3886ms, p95=23.2661ms, alloc=64.79KiB (~467 MB/s scalar JS throughput on UI thread)
- **Repro**: `node perf-audit/run.mjs --case decoders.oggOpusSingleCrc.10mb`
- **Root Cause**: CRC-32 executes a single-byte lookup loop across every page byte with an inner ternary (index >= offset + 22 && index < offset + 26 ? 0 : bytes[index]) instead of splitting the 4 checksum bytes out and using slicing-by-8 or hardware CRC.
- **Impact**: Blocks the UI thread for 21.4 ms per 10 MB even for a single validation pass (100+ ms on long Opus recordings).
- **Rust Remediation (`ear-core` / `ear-engine`)**: Use slicing-by-8 or SIMD CRC-32 in Rust ear-core on a background worker thread.

#### PERF-018 — .ogg loader blindly spawns Vorbis WASM worker and fails before trying Opus

- **Severity / Evidence**: `P1` · `CODE_VERIFIED`
- **Location**: `src/webview/decoders/wasmDecoder.ts:111-124` (`decodeWithWasm`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: For any .ogg extension, decodeWithWasm dynamically imports @wasm-audio-decoders/ogg-vorbis, spawns a worker, transfers the full file, waits for decodeFile() to throw, terminates the worker, and only then invokes decodeOggOpus instead of inspecting the 8-byte page-0 codec magic ('OpusHead' vs '\x01vorbis').
- **Impact**: Every Ogg Opus file with a .ogg extension pays full Vorbis WASM chunk fetch, worker startup, full-file transfer, and error teardown before Opus decoding even begins.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Probe container and codec magic bytes in O(1) inside ear-core's Symphonia probe before instantiating the exact codec decoder.

#### PERF-019 — Chained Ogg Opus spawns a fresh worker per stream and double-allocates PCM

- **Severity / Evidence**: `P1` · `CODE_VERIFIED`
- **Location**: `src/webview/decoders/wasmDecoder.ts:44-89` (`decodeOggOpus`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: Inside the chained-stream loop, decodeOggOpus instantiates and frees a brand-new OggOpusDecoderWebWorker per logical stream, retains every decoded stream's Float32Array[], and then allocates a second full-length Float32Array[] to copy-concatenate them.
- **Impact**: Multi-segment chained Opus streams suffer N worker spawns/WASM initializations and 2x peak decoded PCM memory.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Reuse a single Symphonia/Opus decoder state across chained logical streams in ear-core, appending into a pre-sized or chunked PCM store.

#### PERF-020 — Local AAC decoder materializes full interleaved PCM before planar deinterleave

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/decoders/aacDecodeCore.ts:50-85` (`decodeAacLocally`)
- **Measured Metrics (`decoders.aacDeinterleave.60sStereo`)**: 60s stereo AAC deinterleave + finite check: mean=7.0596ms, p95=8.0251ms, alloc=443.88KiB (2x peak PCM RAM during copy)
- **Repro**: `node perf-audit/run.mjs --case decoders.aacDeinterleave.60sStereo`
- **Root Cause**: Aurora's asset.decodeToBuffer() accumulates the entire decoded file into one monolithic interleaved Float32Array, after which decodeAacLocally allocates planar Float32Array[] and deinterleaves sample-by-sample with per-sample Number.isFinite() checks.
- **Impact**: Doubles peak PCM RAM during AAC/M4A decode (46+ MB peak for 60s stereo; 230+ MB for 5 min) plus extra deinterleave latency.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Decode AAC packets frame-by-frame in ear-core directly into planar f32 buffers using Symphonia AAC without holding an interleaved whole-file buffer.

#### PERF-021 — m4aPresentation re-parses all sibling MP4 boxes and strings on every child() lookup

- **Severity / Evidence**: `P2` · `MEASURED`
- **Location**: `src/webview/decoders/m4aPresentation.ts:6-34` (`children`)
- **Measured Metrics (`decoders.m4aPresentation.4000stts`)**: 4000-entry stts M4A presentation parse: mean=0.0339ms, p95=0.0431ms, alloc=17.70KiB
- **Repro**: `node perf-audit/run.mjs --case decoders.m4aPresentation.4000stts`
- **Root Cause**: child() invokes children() to allocate a full Box[] array, create a new Uint8Array(4) view, and spread into String.fromCharCode(...) for every sibling atom on every lookup (invoked 10+ times across moov/trak/mdia/minf/stbl/udta).
- **Impact**: Allocates unnecessary temporary objects and strings when inspecting M4A/MP4 containers with many metadata or edit atoms.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Match MP4 FourCC box headers as u32 integers in a single streaming pass in ear-core's ISO-BMFF demuxer.

#### PERF-022 — AacDecoder fetches worker uncached, copies raw bytes, and runs JS AAC before native Web Audio

- **Severity / Evidence**: `P1` · `CODE_VERIFIED`
- **Location**: `src/webview/decoders/aacDecoder.ts:69-119` (`AacDecoder.decodeAsync`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: AacDecoder.decodeAsync fetches aacDecoderWorker.js with no cache, creates a new Blob Worker, copies the full encoded file via this._data.slice() before transfer, and decoderFactory.ts tries this pure-JS Aurora decoder ahead of Chromium's native C++ FFmpeg AAC decoder.
- **Impact**: Pure-JS AAC decoding is an order of magnitude slower than native decoding and wastes worker startup + raw buffer copy memory on every .aac/.m4a file.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Decode AAC/M4A natively in ear-core (Symphonia or platform MediaFoundation/CoreAudio/FFmpeg) without JS Aurora or throwaway Blob Workers.

#### PERF-023 — WebAudioDecoder double-scans WAV chunks, copies raw file, and opens a throwaway AudioContext

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/decoders/webAudioDecoder.ts:62-88` (`WebAudioDecoder.decodeAsync`)
- **Measured Metrics (`decoders.wavHeaders.doubleScan.20mb`)**: 20 MB WAV double header scan: mean=0.0014ms, p95=0.0026ms, alloc=0.94KiB (followed by full raw buffer slice copy + throwaway OS AudioContext open/close)
- **Repro**: `node perf-audit/run.mjs --case decoders.wavHeaders.doubleScan.20mb`
- **Root Cause**: decodeAsync parses RIFF chunks twice (parseWavBitsPerSample + parseWavSampleRate), creates and closes a dedicated OS-backed AudioContext solely to call decodeAudioData, and slices a full copy of this._data.buffer (100+ MB for large WAVs) before WebView creates a second AudioContext.
- **Impact**: Causes a full extra raw-file allocation (100-500 MB for large WAVs) plus OS audio-device initialization latency just to decode uncompressed PCM that requires no codec.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Decode WAV/RIFF directly in ear-core in a single header + streaming PCM pass without ever touching Web Audio decodeAudioData.

#### PERF-024 — parseFlacBitsPerSample runs a 108-iteration bit-by-bit closure loop for a fixed 5-bit field

- **Severity / Evidence**: `P2` · `MEASURED`
- **Location**: `src/webview/utils/audioFileBitDepth.ts:91-111` (`parseFlacBitsPerSample`)
- **Measured Metrics (`decoders.flacHeader.bitLoop10k`)**: 10k FLAC header parses: mean=1.4046ms, p95=1.5408ms, alloc=2,032.70KiB, heapPeak=102.26MB
- **Repro**: `node perf-audit/run.mjs --case decoders.flacHeader.bitLoop10k`
- **Root Cause**: Allocates a subarray and a closure readBits() that loops 108 times with floating-point division and modulo to skip fixed-offset fields instead of reading (((data[20] & 0x01) << 4) | (data[21] >>> 4)) + 1 in O(1).
- **Impact**: Unnecessary closure/subarray heap churn (~200 B/call) when scanning FLAC metadata headers.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Read FLAC STREAMINFO bit depth with two indexed byte operations in ear-core's zero-allocation metadata prober.

### STFT & Spectrogram (16 Issues)

#### PERF-025 — Essentia STFT incurs 3x per-frame WASM embind crossings, running 6.05x slower than JS Ooura

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/shared/stftEssentiaCompute.ts:80-95` (`computeEssentiaStftSpectrogram`)
- **Measured Metrics (`stft.essentia.real.60s.w4096h1024`)**: 60s W=4096 H=1024 Essentia STFT: mean=880.2861ms, p95=884.5069ms, alloc=15,848.37KiB, rssDelta=+43.81MB vs Ooura (145.4002ms) = 6.054x slower
- **Repro**: `node perf-audit/run.mjs --case stft.essentia.real.60s.w4096h1024`
- **Root Cause**: For every single STFT frame (2,813 frames at 60s), the JS loop allocates/frees 3 C++ embind vectors (arrayToVector, Windowing, Spectrum, vectorToArray, 3x freeEssentiaVector), spending most wall time in JS<->WASM marshaling and Emscripten heap churn.
- **Impact**: A 60s stereo file takes ~1.76 seconds of blocked Extension Host compute (880 ms/ch, scaling 2.000x from 30s to 60s), starving all other VS Code audio tabs.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Run the entire STFT frame loop inside Rust ear-core using realfft/rustfft with Rayon multi-core parallelism and zero per-frame FFI crossings.

#### PERF-026 — Essentia STFT recomputes the window function inside WASM on every single frame

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/shared/stftEssentiaCompute.ts:81-88` (`computeEssentiaStftSpectrogram`)
- **Measured Metrics (`stft.essentia.real.30s.w4096h1024`)**: 30s W=4096 H=1024 Essentia STFT: mean=440.0705ms, p95=441.2827ms, alloc=6,055.22KiB vs Ooura (78.6335ms) = 5.596x slower
- **Repro**: `node perf-audit/run.mjs --case stft.essentia.real.30s.w4096h1024`
- **Root Cause**: essentia.Windowing(frameVec, false, windowSize, windowType, 0, false) instantiates a fresh Essentia Windowing algorithm and regenerates all windowSize trigonometric weights on every frame instead of multiplying by a precomputed window once.
- **Impact**: Adds an entire extra WASM algorithm creation, allocation, and cosine generation per frame (1,407x for 30s; 2,813x for 60s).
- **Rust Remediation (`ear-core` / `ear-engine`)**: Precompute the window vector once per (windowSize, windowType) in ear-core and fuse window multiplication with frame extraction via SIMD.

#### PERF-027 — Essentia STFT computes and allocates all windowSize/2 bins even when frequency-zoomed

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/shared/stftEssentiaCompute.ts:41-55` (`computeEssentiaStftSpectrogram`)
- **Measured Metrics (`stft.essentia.real.10s.w8192h1024`)**: 10s W=8192 H=1024 Essentia STFT (4096 bins): mean=274.3485ms, p95=275.6615ms, alloc=15,511.32KiB, heapPeak=122.06MB
- **Repro**: `node perf-audit/run.mjs --case stft.essentia.real.10s.w8192h1024`
- **Root Cause**: computeEssentiaStftSpectrogram ignores settings.minFrequency/maxFrequency, hardcoding minFreqIndex = 0 and maxFreqIndex = windowSize / 2, allocating, computing dB, and IPC-transferring all 4,096 bins per frame even if the user views 20-500 Hz.
- **Impact**: Inflates powerFlat/dbFlat memory, log10 conversion time, and IPC payload by up to 10-50x on frequency-zoomed W=8192..32768 views.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Slice to [min_bin, max_bin] immediately after FFT inside ear-core before magnitude/dB conversion and IPC transfer, or tile spectrograms on demand.

#### PERF-028 — Essentia STFT allocates frameCenters array, polls Date.now() per frame, and yields every 12ms

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/shared/stftEssentiaCompute.ts:48-70` (`computeEssentiaStftSpectrogram`)
- **Measured Metrics (`stft.essentia.real.5s.w2048h512`)**: 5s W=2048 H=512 Essentia STFT: mean=80.6104ms, p95=84.2687ms, alloc=2,188.18KiB vs Ooura (12.0222ms) = 6.705x slower
- **Repro**: `node perf-audit/run.mjs --case stft.essentia.real.5s.w2048h512`
- **Root Cause**: Pre-builds a JS number[] array of every frame center instead of direct arithmetic (startIndex + frameIdx * hopSize), queries Date.now() every frame, and forces setTimeout(resolve, 0) macrotask yields every 12 ms even inside a dedicated worker.
- **Impact**: Adds timer jitter (1-4 ms per clamped macrotask yield in Chromium/Node) and unnecessary array allocations on every STFT pass.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Run STFT on dedicated OS threads in ear-core with lock-free atomic cancellation checks and no event-loop timer yields.

#### PERF-029 — Ooura STFT runs synchronously on webview UI thread allocating boxed number[][] grids

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/services/analyzeService.ts:255-316` (`AnalyzeService._getSpectrogramOoura`)
- **Measured Metrics (`stft.ooura.60s.w4096h1024`)**: 60s W=4096 H=1024 Ooura STFT: mean=145.4002ms, p95=147.5941ms, alloc=25,664.47KiB, heapPeak=168.58MB, rssDelta=+22.08MB (per channel on UI thread)
- **Repro**: `node perf-audit/run.mjs --case stft.ooura.60s.w4096h1024`
- **Root Cause**: _getSpectrogramOoura executes synchronously inside the render path on the main browser thread and allocates a boxed JS Array<number>(binCount) for every frame (2,813 x 2,048 = 5.76M boxed doubles).
- **Impact**: Freezes the UI for ~290 ms on 60s stereo (~1.16 s on 8-channel audio) and triggers 25.7 MiB/channel of V8 heap allocations per zoom/window change.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Compute STFT asynchronously in ear-core into a single contiguous Float32Array and return it for direct GPU upload.

#### PERF-030 — AnalyzeService rebuilds window table and Ooura FFT plan from scratch on every STFT call

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/services/analyzeService.ts:189-218` (`AnalyzeService.buildWindow`)
- **Measured Metrics (`stft.ooura.30s.w4096h1024`)**: 30s W=4096 H=1024 Ooura STFT: mean=78.6335ms, p95=81.9843ms, alloc=8,620.31KiB, rssDelta=+75.67MB
- **Repro**: `node perf-audit/run.mjs --case stft.ooura.30s.w4096h1024`
- **Root Cause**: Every call to _getSpectrogramOoura and _getMelSpectrogramOoura calls this.buildWindow(windowSize, windowType) (re-evaluating Math.cos up to 32,768 times) and new Ooura(windowSize) (rebuilding twiddle/bit-reversal tables) per channel per redraw.
- **Impact**: Duplicates FFT plan and trigonometric window initialization on every channel and every zoom/contrast/scale repaint.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Cache rustfft RealFftPlanner plans and window LUTs globally by (window_size, window_type) inside ear-core.

#### PERF-031 — Ooura STFT runs a second full-grid pass dividing each bin by maxValue inside log10

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/services/analyzeService.ts:318-324` (`AnalyzeService._getSpectrogramOoura`)
- **Measured Metrics (`stft.ooura.5s.w2048h512`)**: 5s W=2048 H=512 Ooura STFT: mean=12.0222ms, p95=12.9742ms, alloc=7,588.98KiB, heapPeak=132.69MB
- **Repro**: `node perf-audit/run.mjs --case stft.ooura.5s.w2048h512`
- **Root Cause**: After accumulating all frames into boxed number[][], lines 318-322 walk the entire 2D array a second time doing floating-point division spectrogram[i][j] / maxValue before 10 * Math.log10(...) instead of precomputing invMax or subtracting maxDb in a flat Float32Array pass.
- **Impact**: Doubles memory traversal over non-contiguous JS arrays and performs millions of divisions on high-resolution spectrograms.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Normalize dB values in-place on a flat contiguous f32 slice using fast vectorized log2/SIMD multiplication or normalize directly in the WebGL fragment shader.

#### PERF-032 — _getMelSpectrogramOoura allocates 3 FFT work buffers and spectrum[] on every frame

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/services/analyzeService.ts:407-444` (`AnalyzeService._getMelSpectrogramOoura`)
- **Measured Metrics (`stft.ooura.mel.30s.w4096h1024`)**: 30s W=4096 H=1024 Ooura Mel STFT: mean=127.2930ms, p95=129.1202ms, alloc=19,276.46KiB vs linear STFT (78.6335ms) = 1.619x slower
- **Repro**: `node perf-audit/run.mjs --case stft.ooura.mel.30s.w4096h1024`
- **Root Cause**: Unlike _getSpectrogramOoura, _getMelSpectrogramOoura constructs scalarArrayFactory(), two vectorArrayFactory() Float64Arrays, and a dynamic spectrum: number[] with .push() inside the per-frame loop (1,407 allocations x 4 buffers for 30s).
- **Impact**: Makes Mel spectrogram 1.619x slower than linear STFT with 19.3 MiB of per-channel GC churn on a 30s clip, stalling the UI thread.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Hoist reusable thread-local FFT scratch buffers and compute sparse Mel projection in-place inside ear-core.

#### PERF-033 — applyMelFilterBank executes dense matrix multiply over >95% zero triangular weights

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/services/analyzeService.ts:464-530` (`AnalyzeService.applyMelFilterBank`)
- **Measured Metrics (`stft.ooura.mel.15s.w2048h512`)**: 15s W=2048 H=512 Ooura Mel STFT (40 mels): mean=63.3901ms, p95=64.9434ms, alloc=5,282.35KiB
- **Repro**: `node perf-audit/run.mjs --case stft.ooura.mel.15s.w2048h512`
- **Root Cause**: applyMelFilterBank builds a full numFilters x spectrum.length dense number[][] table filled mostly with 0s, multiplies every zero bin on every frame (40 x 2,048 = 81,920 MACs/frame instead of ~4,096), and joins a 5-element string cache key every frame.
- **Impact**: Performs ~20x more multiply-adds than needed per frame (115M MACs vs 5.7M MACs on 30s W=4096) and allocates a cache key string on every frame.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Represent Mel filterbanks as sparse CSR (start_bin, weights_slice) entries in ear-core so each FFT bin contributes only to its 1-2 overlapping triangular bands.

#### PERF-034 — _getMelSpectrogramFromHost inverts dB via Math.pow(10, db/10) per bin before Mel projection

- **Severity / Evidence**: `P1` · `CODE_VERIFIED`
- **Location**: `src/webview/services/analyzeService.ts:334-381` (`AnalyzeService._getMelSpectrogramFromHost`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: Because host STFT returns dB values, _getMelSpectrogramFromHost runs row.map(db => Math.pow(10, db / 10)) allocating a new JS array per frame, applies dense applyMelFilterBank, and then runs 10 * Math.log10(...) a second time.
- **Impact**: Executes millions of Math.pow calls and allocates a full temporary number[][] copy on the UI thread whenever viewing Mel scale with Essentia backend.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Project linear power spectra onto sparse Mel bands directly inside ear-core before a single final dB conversion.

#### PERF-035 — essentiaSpectrum wrapper copies via Float32Array.from and slices output every frame

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/shared/essentiaSpectrum.ts:4-18` (`essentiaSpectrum`)
- **Measured Metrics (`stft.essentiaSpectrumWrapper.1000frames`)**: 1000 frames of 2048-pt essentiaSpectrum: mean=115.6263ms, p95=116.2420ms, alloc=1,608.02KiB, heapPeak=109.40MB (0.116ms/frame)
- **Repro**: `node perf-audit/run.mjs --case stft.essentiaSpectrumWrapper.1000frames`
- **Root Cause**: Every invocation runs Float32Array.from(frame) (JS iterator over Float64Array), converts to WASM std::vector via arrayToVector, calls Spectrum, converts back via vectorToArray, and calls .slice() to copy a third time before manually freeing both vectors.
- **Impact**: Single-frame comparison live/STFT spectrum calls pay 3 full array copies + 2 WASM heap malloc/frees per frame (~116 ms per 1000 frames).
- **Rust Remediation (`ear-core` / `ear-engine`)**: Replace essentiaSpectrum with a persistent Rust realfft engine in ear-core accepting f32 slices directly.

#### PERF-036 — flattenSpectrogramForUpload retains grow-only 29.5 MB module scratch buffer forever

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/components/spectrogram/spectrogramRenderer.ts:129-150` (`flattenSpectrogramForUpload`)
- **Measured Metrics (`stft.spectrogramFlatten.3600x2048`)**: 3600x2048 spectrogram flatten: mean=5.4880ms, p95=7.2309ms, alloc=125.04KiB, retainedScratch=29.49MB (7,372,800 floats)
- **Repro**: `node perf-audit/run.mjs --case stft.spectrogramFlatten.3600x2048`
- **Root Cause**: Module-level _texUploadScratch only grows when needed and is never shrunk or released in SpectrogramRenderer.dispose(), while every render still performs a full nested O(frames * bins) copy from number[][] into _texUploadScratch.
- **Impact**: Permanently leaks up to ~30-60 MB per webview after viewing a single high-resolution spectrogram, plus 5.5 ms wasted re-flattening per channel.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Deliver already-flat Float32Array buffers from ear-core so WebGL texImage2D uploads directly with zero flatten loop or persistent scratch buffer.

#### PERF-037 — SpectrogramRenderer deletes and re-uploads full R32F WebGL2 texture on uniform-only changes

- **Severity / Evidence**: `P0` · `CODE_VERIFIED`
- **Location**: `src/webview/components/spectrogram/spectrogramRenderer.ts:196-243` (`SpectrogramRenderer.render`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: SpectrogramRenderer.render unconditionally calls flattenSpectrogramForUpload, gl.deleteTexture, gl.createTexture, and gl.texImage2D(R32F, ...) on every call, even when only shader uniforms (u_low, u_high, u_freqMode, u_hybridRatio) changed.
- **Impact**: Dragging contrast sliders or toggling Linear/Log/Hybrid scale re-uploads 20-30 MB per channel over the GPU bus on every frame instead of a <0.1 ms uniform draw.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Separate immutable STFT texture upload from uniform redraw in the spectrogram view, updating only shader uniforms when the underlying ear-core STFT revision is unchanged.

#### PERF-038 — SpectrogramComponent creates a new WebGL2 context and compiles shaders on every redraw

- **Severity / Evidence**: `P0` · `CODE_VERIFIED`
- **Location**: `src/webview/components/spectrogram/spectrogramComponent.ts:229-246` (`WaveFormComponent.drawSpectrogramWebGL`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: Every STFT redraw tears down the DOM canvas, creates a brand-new HTMLCanvasElement, calls new SpectrogramRenderer(canvas) (creating a fresh WebGL2RenderingContext and compiling GLSL shaders via twgl.createProgramInfo), renders 1 frame, and calls dispose() without releasing the GL context or program.
- **Impact**: Causes severe GPU driver stalls on every zoom/setting change and quickly exhausts Chromium's 16-WebGL-context limit on multichannel (4-8ch) files, forcing silent fallback to slow Canvas2D.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Maintain a single persistent WebGL2 context/program (or offscreen compositor) across channel redraws and never recompile shaders per render.

#### PERF-039 — SpectrogramComponent supersamples dual canvases up to 8192x4096 (256 MB VRAM/channel)

- **Severity / Evidence**: `P1` · `CODE_VERIFIED`
- **Location**: `src/webview/components/spectrogram/spectrogramComponent.ts:113-133` (`WaveFormComponent.constructor`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: Both mainCanvas and axisCanvas are allocated at backingScale = Math.min(dpr * 2, 3.5) up to 8192 x 4096 pixels (128 MB RGBA per canvas = 256 MB per channel) regardless of actual CSS display viewport dimensions.
- **Impact**: A 4-8 channel file on a HiDPI display with High-Res mode can exceed 1 GB of GPU compositor backing store, causing OOM or compositor frame drops.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Size canvas backing stores strictly to visible CSS viewport x devicePixelRatio (capped at 2x) and let the GPU shader / ear-core tile pyramid handle zoom sharpness.

#### PERF-040 — Canvas2D spectrogram fallback allocates CSS rgb() string per bin cell

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/services/analyzeService.ts:38-50` (`spectrogramDataColorCss`)
- **Measured Metrics (`stft.canvas2dColorStrings.600x1024`)**: 600x1024 Canvas2D color strings: mean=56.9658ms, p95=65.7335ms, alloc=5,086.79KiB, totalChars=8,649,900 (614,400 string allocations)
- **Repro**: `node perf-audit/run.mjs --case stft.canvas2dColorStrings.600x1024`
- **Root Cause**: When WebGL2 is unavailable or evicted, drawLinear/Log/Mel/HybridSpectrogram calls getSpectrogramColor() -> spectrogramDataColorCss() to format a new 'rgb(r,g,b)' template string and issue a separate context.fillRect() for every single bin of every frame.
- **Impact**: Allocates 614k+ strings (5.1 MiB) and issues 614k+ Canvas2D fillRect commands per channel (~57 ms string formatting alone, seconds including browser rasterization).
- **Rust Remediation (`ear-core` / `ear-engine`)**: Write quantized 8-bit colormap pixels directly into a Uint32Array ImageData buffer via a 256-entry RGBA LUT (or return pre-colored tiles from ear-core) and blit once with putImageData.

### Sequence & Harmonic (12 Issues)

#### PERF-041 — computeHarmonicFeatures blocks 4.78s on 60s audio with unchunked full-signal Melodia WASM

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/shared/harmonicFeatureCompute.ts:214-260` (`computeHarmonicFeatures`)
- **Measured Metrics (`harmonic.essentia.real.60s`)**: 60s harmonic analysis: mean=4,779.4319ms, p95=4,779.4319ms, alloc=9,276.90KiB, rssDelta=+22.06MB (11.85x slower than 5s clip at 403.32ms)
- **Repro**: `node perf-audit/run.mjs --case harmonic.essentia.real.60s`
- **Root Cause**: Passes the entire mono signal (up to 5 min = 14.4M floats) in one shot into arrayToVector -> EqualLoudness -> PredominantPitchMelodia (single-threaded uninterruptible WASM) and then .slice()-copies both 22.5k-112.5k output arrays.
- **Impact**: Takes ~4.78 seconds for 60s (~24 seconds for a 5-minute song), cannot be cancelled mid-Melodia without killing the worker, and spikes WASM linear memory by 100+ MB on 5-min tracks.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Implement chunked, multi-threaded chroma + predominant pitch contour tracking in native Rust ear-core with SIMD FFT and cooperative cancellation.

#### PERF-042 — Harmonic chroma loop performs 6 WASM embind crossings per 50ms frame

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/shared/harmonicFeatureCompute.ts:142-210` (`computeHarmonicFeatures`)
- **Measured Metrics (`harmonic.essentia.real.30s`)**: 30s harmonic analysis (600 chroma + 11,251 melody frames): mean=2,295.8475ms, p95=2,297.8195ms, alloc=24,191.07KiB, rssDelta=+18.88MB
- **Repro**: `node perf-audit/run.mjs --case harmonic.essentia.real.30s`
- **Root Cause**: Every 50ms chroma frame creates a fresh vectors: unknown[] array and crosses JS<->WASM 6 times (arrayToVector, Windowing, Spectrum, SpectralPeaks, HPCP, vectorToArray) plus 6 manual freeEssentiaVector calls.
- **Impact**: Generates 24.2 MiB of JS heap churn and 2.30 seconds of latency on a 30s track just for single-channel harmonic analysis.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Compute windowed FFT, spectral peaks, and 12-bin HPCP/chroma inside a single Rayon-parallel Rust pass in ear-core sharing spectra with STFT/F0.

#### PERF-043 — Harmonic chroma redundantly calls vectorToArray(peaks.frequencies) solely to re-check emptiness

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/shared/harmonicFeatureCompute.ts:178-185` (`computeHarmonicFeatures`)
- **Measured Metrics (`harmonic.essentia.real.5s`)**: 5s harmonic analysis (100 chroma + 1,876 melody frames): mean=403.3222ms, p95=405.0178ms, alloc=8,619.41KiB
- **Repro**: `node perf-audit/run.mjs --case harmonic.essentia.real.5s`
- **Root Cause**: Line 180 checks peaks.frequencies.size?.() === 0, and immediately on line 183 unconditionally converts the entire C++ peak frequency vector into a JS Float32Array via essentia.vectorToArray(peaks.frequencies) solely to check .length === 0, discarding the copied array.
- **Impact**: Performs a completely wasted WASM-to-JS array copy on every non-empty chroma frame (up to 6,000 wasted allocations on a 5-min clip).
- **Rust Remediation (`ear-core` / `ear-engine`)**: Keep peak vectors strictly inside Rust ear-core without marshaling intermediate peak arrays across JS.

#### PERF-044 — computeHarmonicFeatures forces setTimeout(0) every 16 frames and full-file finite pre-scan

- **Severity / Evidence**: `P1` · `CODE_VERIFIED`
- **Location**: `src/shared/harmonicFeatureCompute.ts:121-146` (`computeHarmonicFeatures`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: Runs a full-file for..of pre-scan checking Number.isFinite and peak before starting, then awaits setTimeout(resolve, 0) every 16 frames (375 forced macrotask yields on a 5-min clip) even when executing inside a dedicated Web Worker.
- **Impact**: Adds 75-375 timer stalls (often 4 ms clamped in browsers = 0.3-1.5 seconds of pure idle wait) and an unnecessary full-PCM memory sweep.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Validate finiteness during decode in ear-core and eliminate timer-based yielding by running analysis on native worker threads.

#### PERF-045 — computeSequenceFeatures takes 1.00s on 60s audio due to 4x per-frame WASM embind churn

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/shared/sequenceFeatureCompute.ts:126-193` (`computeSequenceFeatures`)
- **Measured Metrics (`sequence.essentia.real.60s.adaptive`)**: 60s adaptive hop (3,598 frames, hop=16.67ms): mean=1,000.8061ms, p95=1,004.8570ms, alloc=15,934.98KiB, heapPeak=103.95MB
- **Repro**: `node perf-audit/run.mjs --case sequence.essentia.real.60s.adaptive`
- **Root Cause**: For every adaptive hop frame (up to 7,200 frames for >=2 min clips), executes arrayToVector, Windowing (recomputing Hann weights), Spectrum, PitchYinFFT, vectorToArray, and 3x freeEssentiaVector across WASM embind.
- **Impact**: Takes 1.00s for 60s and ~2.0s for 120s+ clips, burning 15.9 MiB of heap allocations per run and serializing behind the host mutex on fallback.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Compute YIN-FFT pitch and spectral-flux onset curves natively in parallel inside ear-core using cached realfft plans and precomputed Hann windows.

#### PERF-046 — Sequence analysis recomputes Hann window in WASM and copies spectrum to JS every frame

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/shared/sequenceFeatureCompute.ts:138-192` (`computeSequenceFeatures`)
- **Measured Metrics (`sequence.essentia.real.30s.hop20ms`)**: 30s 20ms hop (1,498 frames): mean=415.2671ms, p95=417.2183ms, alloc=1,178.79KiB, heapPeak=109.70MB
- **Repro**: `node perf-audit/run.mjs --case sequence.essentia.real.30s.hop20ms`
- **Root Cause**: Calls essentia.Windowing(..., 'hann') every frame and marshals the full 1025-bin magnitude spectrum back to JS via vectorToArray + previousSpectrum.set(spectrum) just to compute scalar spectral flux.
- **Impact**: Costs ~0.28 ms per 2048-sample frame (over 10x slower than native SIMD YIN-FFT + flux) and prevents reusing the spectrum from STFT.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Compute half-wave rectified spectral flux directly on the contiguous Rust FFT magnitude slice immediately after realfft with zero copying.

#### PERF-047 — extractFrame uses per-sample bounds-checked JS loop instead of subarray copy

- **Severity / Evidence**: `P2` · `MEASURED`
- **Location**: `src/shared/sequenceFeatureCompute.ts:39-51` (`extractFrame`)
- **Measured Metrics (`sequence.essentia.real.5s.hop20ms`)**: 5s 20ms hop (248 frames): mean=69.9190ms, p95=70.8938ms, alloc=2,682.20KiB, heapPeak=120.07MB
- **Repro**: `node perf-audit/run.mjs --case sequence.essentia.real.5s.hop20ms`
- **Root Cause**: extractFrame loops 2,048 times per frame checking idx >= 0 && idx < data.length on every sample even though 99.9% of frames are completely interior and could use out.set(data.subarray(...)) or direct slice windowing.
- **Impact**: Adds 7.4M+ unnecessary branch evaluations on a 3,600-frame 60s track.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Slice interior frames directly as &[f32] in ear-core and only zero-pad boundary frames.

#### PERF-048 — analyzeHarmonics re-computes and discards entire F0/onset sequence pass before starting harmonics

- **Severity / Evidence**: `P0` · `CODE_VERIFIED`
- **Location**: `src/webview/services/sequenceFeatureService.ts:165-193` (`SequenceFeatureService.analyzeHarmonics`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: Clicking 'Analyze chroma & melody' invokes _runAnalysis(0.05, true), which in sequenceWorker.ts (lines 25-38) unconditionally re-runs computeSequenceFeatures (F0 + onset across the whole clip at 50ms hop) before running computeHarmonicFeatures, even though F0/onset was already computed and cached.
- **Impact**: Adds an extra ~400-1,500 ms of completely wasted WASM F0/onset computation every time a user triggers harmonic analysis.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Expose independent chroma/melody and F0/onset jobs in ear-core that share cached STFT frames rather than re-running F0/onset.

#### PERF-049 — SequenceFeatureService slices monoDownmix a second time before worker/host transfer

- **Severity / Evidence**: `P1` · `CODE_VERIFIED`
- **Location**: `src/webview/services/sequenceFeatureService.ts:372-389` (`SequenceFeatureService._runOnSamples`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: monoDownmix() and monitorMono() already allocate a fresh standalone Float32Array, yet _runOnSamples calls samples.slice() again at line 378 (and again at line 425 on host fallback) before transferring ownership.
- **Impact**: Doubles peak mono PCM allocation (~57.6 MB extra for 5-min 48 kHz audio) on every sequence and harmonic analysis run.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Perform mono downmix lazily on-the-fly per frame inside ear-core without ever allocating a full-file mono PCM copy.

#### PERF-050 — sequenceWorker posts wire result without Transferable list, cloning all 8 ArrayBuffers

- **Severity / Evidence**: `P1` · `CODE_VERIFIED`
- **Location**: `src/webview/services/sequenceWorker.ts:39-40` (`scope.onmessage`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: scope.postMessage({ kind: 'result', profile: profileToWire(profile) }) omits the second Transferable[] argument, forcing structured clone to copy all 4 sequence + 4 harmonic ArrayBuffers across the worker boundary right after profileToWire already copied them.
- **Impact**: Triples transient memory for sequence/harmonic wire buffers on worker completion before the worker is immediately terminated.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Return compact packed feature curves from ear-core via zero-copy binary transfer.

#### PERF-051 — SpectralDescriptorAnalyzer recomputes Hann Math.cos window on every single compute() call

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/utils/spectralDescriptors.ts:71-99` (`SpectralDescriptorAnalyzer.compute`)
- **Measured Metrics (`descriptors.spectralAnalyzer.500frames`)**: 500 frames (2048-pt stereo): mean=22.3985ms, p95=22.9259ms, alloc=3,616.49KiB, heapPeak=125.91MB
- **Repro**: `node perf-audit/run.mjs --case descriptors.spectralAnalyzer.500frames`
- **Root Cause**: Although _window is allocated once per FFT size, lines 72-74 sit outside the size-change guard and recompute 2,048 Math.cos() values on every frame (1.024M cos calls per 500 frames), while also allocating [left, right] and scanning power twice in describeSpectrum.
- **Impact**: Burns 22.4 ms and 3.62 MiB heap allocations per 500 frames (44.8 us/frame) on spectral centroid/spread/rolloff updates.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Cache the Hann window by (size, length) and compute spectral descriptors in a single pass inside ear-core using cached FFT power.

#### PERF-052 — FrequencyWeightedRms runs a full FFT per snapshot for A/B/C weighting (3.26x slower than Z)

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/utils/frequencyWeightedRms.ts:51-112` (`FrequencyWeightedRms.compute`)
- **Measured Metrics (`descriptors.weightedRms.A.500frames`)**: 500 frames A-weighted RMS: mean=9.7260ms, p95=11.8821ms, alloc=2,496.67KiB vs Z-weighted (2.9866ms, 2,903.04KiB) = 3.257x slower
- **Repro**: `node perf-audit/run.mjs --case descriptors.weightedRms.A.500frames`
- **Root Cause**: Applies A/B/C weighting via DC-removal + Hann window + full 2048-pt Ooura FFT + frequency-bin power sum on every snapshot instead of a lightweight 3-biquad time-domain IIR filter, and uses for..of iteration over Float32Array.
- **Impact**: Costs 3.257x more CPU for A-weighted RMS than Z-weighted RMS and generates ~2.5-2.9 MiB of heap allocations per 500 frames.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Use an IEC 61672 time-domain biquad cascade in ear-core (or share the live spectrum FFT magnitude buffer) with zero per-frame allocations.

### Loudness & True Peak (11 Issues)

#### PERF-053 — LoudnessService.truePeakWindow executes redundant triple ebur128 WASM pass (2.04s on 300s)

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/services/loudnessService.ts:290-310` (`LoudnessService.truePeakWindow`)
- **Measured Metrics (`loudness.ebur128.real.redundantTriplePass.300s`)**: 300s stereo triple-pass ebur128: mean=2,038.9384ms, p95=2,068.3059ms, rssDelta=+175.78MB (4.930x scaling from 60s; 2.161x slower than stereo-only pass)
- **Repro**: `node perf-audit/run.mjs --case loudness.ebur128.real.redundantTriplePass.300s`
- **Root Cause**: For stereo buffers, truePeakWindow calls ebur128TruePeakMono(sr, left), then ebur128TruePeakMono(sr, right), AND then ebur128TruePeakStereo(sr, left, right), running 4x FIR oversampling over both channels twice (4 channel-passes instead of 2) synchronously on the UI thread.
- **Impact**: Freezes the webview UI thread for 2.04 full seconds and spikes RSS by +175.78 MB on a 5-minute stereo file solely because linked stereo true peak is Math.max(L, R) already.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Compute per-channel and linked true peak in a single fused Rayon-parallel 4x polyphase FIR pass inside ear-core, eliminating the redundant stereo re-scan.

#### PERF-054 — _runSourceAnalysis runs full-file truePeakFile() on UI thread after worklet already measured it

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/services/loudnessService.ts:407-414` (`LoudnessService._runSourceAnalysis`)
- **Measured Metrics (`loudness.ebur128.real.redundantTriplePass.60s`)**: 60s stereo triple-pass truePeakFile: mean=413.5641ms, p95=416.9098ms vs stereo-only (191.4002ms) = 2.161x overhead on top of full OfflineAudioContext worklet pass
- **Repro**: `node perf-audit/run.mjs --case loudness.ebur128.real.redundantTriplePass.60s`
- **Root Cause**: After _workletProfile renders the entire file through LoudnessWorkletNode (which already tracks true peak), _runSourceAnalysis synchronously invokes this.truePeakFile() on the main UI thread (running triple-pass ebur128 WASM over the whole file).
- **Impact**: Stalls the UI for 413.6 ms on 60s stereo (2.04s on 300s) immediately after the OfflineAudioContext loudness pass finishes.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Run integrated/momentary/short-term LUFS, LRA, and exact ITU-R BS.1770 4x true peak together in one single-pass Rust ebur128 engine inside ear-core.

#### PERF-055 — ebur128TruePeakStereo runs synchronous single-threaded WASM oversampling on the UI thread

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/utils/ebur128Loader.ts:109-119` (`ebur128TruePeakStereo`)
- **Measured Metrics (`loudness.ebur128.real.truePeakStereo.60s`)**: 60s stereo ebur128 truePeakStereo: mean=191.4002ms, p95=192.1893ms, alloc=1.54KiB (synchronous UI-thread block)
- **Repro**: `node perf-audit/run.mjs --case loudness.ebur128.real.truePeakStereo.60s`
- **Root Cause**: Invokes ebur128-wasm synchronously on the main webview thread, copying both full Float32Array channels into WASM linear memory via wasm-bindgen and running unchunked single-threaded 4x oversampling.
- **Impact**: Even without the triple-pass bug, a single stereo true-peak call blocks the UI thread for 191.4 ms on 60s (~957 ms on 300s) and duplicates PCM into WASM memory.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Run SIMD-accelerated 4x polyphase FIR true peak off-thread in ear-core directly over native planar buffers without wasm-bindgen copies.

#### PERF-056 — ebur128TruePeakMono copies full channel into WASM synchronously per channel

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/utils/ebur128Loader.ts:98-107` (`ebur128TruePeakMono`)
- **Measured Metrics (`loudness.ebur128.real.truePeakMono.60s`)**: 60s mono ebur128 truePeakMono: mean=110.9125ms, p95=111.6937ms, alloc=1.45KiB (synchronous UI-thread block)
- **Repro**: `node perf-audit/run.mjs --case loudness.ebur128.real.truePeakMono.60s`
- **Root Cause**: Calls WASM ebur128_true_peak_mono synchronously on the main thread, copying the entire channel into WASM heap and processing sequentially without SIMD or streaming chunks.
- **Impact**: Blocks UI interaction for 110.9 ms per 60s channel (~555 ms per 300s channel).
- **Rust Remediation (`ear-core` / `ear-engine`)**: Process true peak in streaming cache-resident chunks (e.g., 4096 samples) with SIMD FIR filters inside ear-core.

#### PERF-057 — Waveform/spectrogram hover runs triple-pass ebur128 WASM on 16,384 samples every frame

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/components/figureInteraction/figureInteractionComponent.ts:331-363` (`FigureInteractionComponent.publishCursorReadout`)
- **Measured Metrics (`loudness.ebur128.real.hoverWindow16k.60frames`)**: 60 hover frames at 16,384-sample window: mean=162.4523ms, p95=163.8499ms, alloc=35.45KiB (2.71ms synchronous WASM per mousemove rAF)
- **Repro**: `node perf-audit/run.mjs --case loudness.ebur128.real.hoverWindow16k.60frames`
- **Root Cause**: On every mousemove rAF frame across waveform or spectrogram, publishCursorReadout slices up to 16,384 samples and calls loudnessService.truePeakWindow (3 WASM passes: L, R, and L+R) synchronously on the UI thread, alongside DOM node replacement and getBoundingClientRect() reflows.
- **Impact**: Consumes ~16% of the entire 16.6 ms 60fps frame budget in synchronous WASM true-peak filtering on cursor hover alone, dropping hover frame rate on HiDPI/multichannel views.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Precompute block-level true-peak mipmaps (e.g., 256-sample blocks) once during ear-core loudness pass so cursor hover readouts are O(1) lookups.

#### PERF-058 — LoudnessService._workletProfile renders full OfflineAudioContext buffer solely to discard it

- **Severity / Evidence**: `P0` · `CODE_VERIFIED`
- **Location**: `src/webview/services/loudnessService.ts:467-493` (`LoudnessService._workletProfile`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: Creates new OfflineAudioContext(numberOfChannels, length, sampleRate) and awaits startRendering() just to drive LoudnessWorkletNode; Web Audio allocates and writes a full-length rendered output AudioBuffer that is immediately discarded, streams thousands of MessagePort snapshots, and cannot be aborted mid-render.
- **Impact**: Allocates an extra full-file AudioBuffer (115 MB for 300s stereo, 460 MB for 300s 8ch), causes heavy MessagePort GC churn, and burns CPU to completion even if the user closes the tab or changes FOA settings.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Replace OfflineAudioContext + AudioWorklet with a direct cancellable Rust EBU R128 streaming pass in ear-core that allocates O(1) working memory.

#### PERF-059 — mergeSnapshots accumulates 4 dynamic JS arrays then copies via Float32Array.from

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/services/loudnessService.ts:119-169` (`mergeSnapshots`)
- **Measured Metrics (`loudness.mergeSnapshots.3000`)**: 3000 loudness snapshots merge: mean=0.1920ms, p95=0.3203ms, alloc=65.84KiB, rssDelta=+0.28MB
- **Repro**: `node perf-audit/run.mjs --case loudness.mergeSnapshots.3000`
- **Root Cause**: Pushes snapshot fields into 4 growable JS number[] arrays (times, momentary, shortTerm, truePeak) and then converts all 4 via Float32Array.from(...) instead of pre-allocating Float32Array(snapshots.length) once.
- **Impact**: Doubles allocation and triggers dynamic array growth + iterator conversion for every loudness profile build.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Emit pre-sized contiguous f32 arrays directly from ear-core's EBU R128 analyzer without snapshot object intermediaries.

#### PERF-060 — Timeline dynamic range calculation runs O(N log N) filter().sort() twice per redraw

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/utils/timelineStripChart.ts:32-44` (`percentile`)
- **Measured Metrics (`loudness.dynamicRangeSort.7200`)**: 7200-point dynamicLogHzRange + dynamicLinearRange: mean=1.9014ms, p95=2.4261ms, alloc=142.25KiB per paint
- **Repro**: `node perf-audit/run.mjs --case loudness.dynamicRangeSort.7200`
- **Root Cause**: dynamicLogHzRange (lines 259-260) and LoudnessPane._dynamicLufsRange (lines 539-540) call percentile(inRange, 0.02) and percentile(inRange, 0.98) separately; each call allocates a filtered copy and runs V8 TimSort O(N log N) from scratch on every zoom/resize repaint.
- **Impact**: Burns ~2 ms and 142+ KiB heap allocations per strip redraw (4-6 ms across LUFS + F0 + Onset strips on both inline and fullscreen panes).
- **Rust Remediation (`ear-core` / `ear-engine`)**: Use O(N) quickselect (select_nth_unstable_by) or precomputed range histograms cached per visible time window.

#### PERF-061 — LoudnessPane mousemove runs 5 O(N) linear scans and 3 forced layout reads unthrottled

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/components/loudness/loudnessPane.ts:62-80` (`nearestValue`)
- **Measured Metrics (`loudness.nearestValueLinear.1000hovers`)**: 1000 linear nearestValue hover lookups (7200 pts): mean=3.5988ms, p95=5.1663ms, alloc=140.65KiB
- **Repro**: `node perf-audit/run.mjs --case loudness.nearestValueLinear.1000hovers`
- **Root Cause**: LoudnessPane's unthrottled mousemove handler (lines 633-686) runs nearestValue() 4 times plus _nearestPositiveTp() (5 full O(N) scans over monotonic Float32Array timestamps instead of O(1) index or binary search) and calls getBoundingClientRect() 3 times plus offsetWidth/offsetHeight.
- **Impact**: Causes layout thrashing and redundant linear scans on high-polling-rate mice (120-1000 Hz) across long audio timelines.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Coalesce hover updates to rAF, cache plot rect via ResizeObserver, and index uniformly spaced time series in O(1) (or binary search in O(log N)).

#### PERF-062 — LoudnessComponent eagerly mounts hidden fullscreen LoudnessPane duplicating all canvases

- **Severity / Evidence**: `P1` · `CODE_VERIFIED`
- **Location**: `src/webview/components/loudness/loudnessComponent.ts:78-105` (`LoudnessComponent.constructor`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: Constructs both _inlinePane and overlayPane immediately on tab mount even while the fullscreen overlay is hidden, duplicating 3 timeline canvases, HarmonicTimeline, quinticBSplineSmooth copies, ResizeObservers, and playhead listeners.
- **Impact**: Doubles Loudness tab memory, B-spline smoothing work, and redraw CPU on every zoom/playhead/profile update even when fullscreen is never opened.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Lazily instantiate overlayPane only on first fullscreen expand and tear it down or detach listeners on close.

#### PERF-063 — HarmonicTimeline.redraw allocates up to 72k rgba() strings and 112.5k melody vertices

- **Severity / Evidence**: `P1` · `CODE_VERIFIED`
- **Location**: `src/webview/components/loudness/harmonicTimeline.ts:186-229` (`HarmonicTimeline.redraw`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: Draws chroma by looping over every frame x 12 bins allocating `rgba(90, 205, 145, ${value})` strings and calling fillRect up to 72,000 times (5-min clip), then appends up to 112,500 individual lineTo vertices for melody without pixel-column decimation.
- **Impact**: Stalls the UI thread for hundreds of milliseconds on every zoom/resize of a 3-5 minute harmonic timeline.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Rasterize chroma directly into an offscreen ImageData bitmap (12px tall) and decimate melody curves to at most 2 min/max points per display pixel.

### Comparison & Alignment (13 Issues)

#### PERF-064 — compareResidual performs 3 full-file memory passes with ** 2 instead of a single fused pass

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/shared/audioAlignment.ts:360-415` (`compareResidual`)
- **Measured Metrics (`comparison.alignment.residual.300sStereo`)**: 300s stereo residual: mean=65.6430ms, p95=69.3478ms, alloc=1,629.10KiB (28.8M samples scanned 3x = 86.4M reads)
- **Repro**: `node perf-audit/run.mjs --case comparison.alignment.residual.300sStereo`
- **Root Cause**: compareResidual invokes validate() over both full tracks (pass 1), then iterates all overlap samples computing aa, bb (using b[i] ** 2), and ab (pass 2), then iterates all overlap samples again to compute residual and peak (pass 3).
- **Impact**: 65.64 ms and 3x DRAM traffic on 300s stereo (note residual energy equals aa - 2*gain*ab + gain*gain*bb when peak is fused or computed in one fewer pass).
- **Rust Remediation (`ear-core` / `ear-engine`)**: Fuse finite validation and energy accumulation in Rust ear-core SIMD (and compute RMS residual algebraically from aa/ab/bb in 1 pass when peak isn't needed).

#### PERF-065 — audioAlignment validate() scans entire multi-minute tracks despite 60s estimation cap

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/shared/audioAlignment.ts:20-60` (`validate`)
- **Measured Metrics (`comparison.alignment.residual.60sStereo`)**: 60s stereo validate+residual: mean=13.9393ms, p95=17.4994ms, alloc=733.25KiB
- **Repro**: `node perf-audit/run.mjs --case comparison.alignment.residual.60sStereo`
- **Root Cause**: estimateAlignment caps analysis to available = Math.min(len, rate * 60), yet calls validate(aChannels) and validate(bChannels) over the complete channel lengths first, and compareResidual repeats the full validate() pass again right after estimateAlignment.
- **Impact**: Redundantly sweeps tens of millions of samples that estimateAlignment never reads and re-validates already-validated PCM inside compareResidual.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Validate finiteness once at decode time inside ear-core and slice alignment inputs to the analysis window before any scan.

#### PERF-066 — Alignment decimate() recomputes 193-tap Blackman-sinc kernel twice and convolves in scalar JS

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/shared/audioAlignment.ts:106-144` (`decimate`)
- **Measured Metrics (`comparison.alignment.estimate.60sMaxLag10s`)**: 60s stereo alignment (maxLag=10s): mean=31.4000ms, p95=32.9437ms, alloc=866.69KiB vs maxLag=2s (13.1542ms) = 2.387x slower
- **Repro**: `node perf-audit/run.mjs --case comparison.alignment.estimate.60sMaxLag10s`
- **Root Cause**: estimateAlignment calls decimate(a, ...) and decimate(b, ...) separately, each rebuilding the exact same 193-tap Blackman-sinc kernel (factor=24 at 48 kHz) via Math.sin/Math.cos and running a nested scalar O(count * 193) FIR convolution (~8M MACs per channel at 10s max lag).
- **Impact**: Dominates alignment time at larger lag ranges (31.4 ms for 10s lag, 2.387x slower than 2s lag) and wastes 867 KiB of heap allocations.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Cache polyphase decimation FIR coefficients and run SIMD-vectorized decimation for both channels simultaneously in ear-core.

#### PERF-067 — coarseCandidates allocates 4 Float64Arrays and calls Math.hypot 3x per bin for GCC-PHAT

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/shared/audioAlignment.ts:145-189` (`coarseCandidates`)
- **Measured Metrics (`comparison.alignment.estimate.60sStereo`)**: 60s stereo alignment (maxLag=2s): mean=13.1542ms, p95=15.6823ms, alloc=875.16KiB
- **Repro**: `node perf-audit/run.mjs --case comparison.alignment.estimate.60sStereo`
- **Root Cause**: Allocates 4 Float64Array(n) buffers for complex FFT on real decimated signals, scans all n bins calling Math.hypot(ar,ai)*Math.hypot(br,bi) (ignoring conjugate symmetry), and calls Math.hypot(r,v) again in a second loop.
- **Impact**: Doubles FFT work and memory footprint and pays 3 slow overflow-guarded Math.hypot calls per frequency bin.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Use a real-to-complex FFT (n/2 + 1 bins) in ear-core with sqrt(r*r + i*i) SIMD weighting and zero complex imaginary input buffers.

#### PERF-068 — Alignment fine refinement runs brute-force time-domain correlation across up to 291 lags

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/shared/audioAlignment.ts:315-343` (`estimateAlignment`)
- **Measured Metrics (`comparison.alignment.estimate.10sStereo`)**: 10s stereo alignment: mean=9.5663ms, p95=19.5630ms, alloc=681.31KiB
- **Repro**: `node perf-audit/run.mjs --case comparison.alignment.estimate.10sStereo`
- **Root Cause**: For up to 3 coarse peaks, fine refinement loops lag = peak ± 2*factor (97 lags at 48 kHz) calling correlate() over 16,384 full-rate samples each (up to 4.77M scalar MACs) instead of FFT cross-correlation or hierarchical refinement.
- **Impact**: Accounts for a large fraction of the 9.6-13.2 ms alignment latency, especially on ambiguous signals where all 3 peaks are evaluated.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Compute fine lag refinement via a single 32,768-point real FFT cross-correlation (or SIMD dot products) inside ear-core.

#### PERF-069 — Comparison Essentia STFT runs dual-channel essentiaSpectrum per hop across Node host

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/shared/comparisonDsp.ts:125-145` (`NativeSpectrum.compute`)
- **Measured Metrics (`comparison.nativeSpectrum.essentiaTile.10s`)**: 10s stereo Essentia STFT tile (400 cols): mean=133.3748ms, p95=135.9970ms, alloc=2,520.59KiB (>7x slower per audio-second than Ooura tile)
- **Repro**: `node perf-audit/run.mjs --case comparison.nativeSpectrum.essentiaTile.10s`
- **Root Cause**: When fftBackend === 'essentia', NativeSpectrum.compute calls essentiaSpectrum() on BOTH left and right channels for every single pooled hop frame inside the Extension Host (1,000+ WASM crossings per 10s tile, plus re.fill/im.fill/re.set copies).
- **Impact**: A 60s comparison across 4 stereo tracks with Essentia backend takes ~3.2+ seconds serialized on the Node Extension Host mutex.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Execute comparison STFT tiles natively in parallel inside ear-core with a single Rust realfft backend.

#### PERF-070 — computeAnalysisJob allocates per-column Float32Array and clones options object every hop

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/shared/computeAnalysisJob.ts:25-68` (`computeAnalysisJob`)
- **Measured Metrics (`comparison.nativeSpectrum.oouraTile.30s`)**: 30s stereo Ooura STFT tile (600 cols, 1500 hops): mean=56.7466ms, p95=58.2405ms, alloc=1,525.42KiB
- **Repro**: `node perf-audit/run.mjs --case comparison.nativeSpectrum.oouraTile.30s`
- **Root Cause**: Allocates a new Float32Array(bins) per column (600+ allocations), spreads { ...job.options, bins } on every hop frame (1,500+ object clones), and computes stereo FFTs for every hop frame sequentially with performance.now() + setTimeout(0) yields.
- **Impact**: Generates 1.53 MiB heap churn and ~57 ms per 30s track (~454 ms across 8 tracks) on every zoom or frequency-scale change.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Fuse STFT hop computation and column max-pooling directly into the output tile buffer in parallel Rust inside ear-core.

#### PERF-071 — NativeSpectrum.compute runs JSON.stringify and allocates 4 Float32Arrays on every frame

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/shared/comparisonDsp.ts:146-203` (`NativeSpectrum.compute`)
- **Measured Metrics (`comparison.nativeSpectrum.logScalePlan50x`)**: 50 frames with varying minHz (log scale, A-weighted): mean=16.4242ms, p95=23.5553ms, alloc=481.59KiB
- **Repro**: `node perf-audit/run.mjs --case comparison.nativeSpectrum.logScalePlan50x`
- **Root Cause**: Constructs JSON.stringify([low, high, bins, frequencyScale, hybridRatio]) on every frame solely to check cache equality, allocates db, rho, polarL, and polarR Float32Arrays even when phase === false (STFT tiles), and recomputes Float64Array frequency/tilt/A-weight plans on any minHz/maxHz change.
- **Impact**: Wastes 1,500+ JSON serializations and 6,000+ typed array allocations per 30s STFT tile, plus 16.4 ms per 50 zoom/pan updates.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Compare numeric plan fields directly without JSON.stringify, reuse caller-owned output slices, and skip phase/polar allocations when phase=false.

#### PERF-072 — Comparison measureRms/measureResidual run on UI thread with inner array iteration and finite checks

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/comparison/comparisonMeasurements.ts:96-160` (`measureResidual`)
- **Measured Metrics (`comparison.measureRmsAndResidual.60sStereo`)**: 60s stereo measureRms + measureResidual: mean=50.9430ms, p95=58.9588ms, alloc=656.80KiB (on webview UI thread)
- **Repro**: `node perf-audit/run.mjs --case comparison.measureRmsAndResidual.60sStereo`
- **Root Cause**: Runs sample-by-sample on the main UI thread (yielding every 8ms via setTimeout(0)), executing an inner for (const pair of pairs) iterator loop and two Number.isFinite() checks per sample inside measureResidual, plus recomputing Math.min(end, offset + 65536) every iteration.
- **Impact**: Takes 50.9 ms per 60s stereo pair (~255 ms on 5-min files, ~400+ ms when RMS-matching 8 tracks) directly on the UI thread.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Compute RMS matching gains and sample-exact residuals via SIMD loops on background threads inside ear-core.

#### PERF-073 — colorStftColumns evaluates 3 transcendentals (pow/pow/sqrt) per pixel instead of a 256-entry LUT

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/comparison/stftColor.ts:2-28` (`colorStftColumns`)
- **Measured Metrics (`comparison.stftColor.1200x512`)**: 1200x512 STFT RGBA coloring (614,400 pixels): mean=8.9155ms, p95=11.3929ms, alloc=564.24KiB (1.84M transcendentals/tile)
- **Repro**: `node perf-audit/run.mjs --case comparison.stftColor.1200x512`
- **Root Cause**: For every pixel of every comparison spectrogram tile, colorStftColumns evaluates level ** 0.65, level ** 2.4, and Math.sqrt(level) plus 3 Number.isFinite checks and 3 Math.round calls, instead of indexing a precomputed 256- or 1024-entry Uint32Array RGBA table.
- **Impact**: Burns ~8.9 ms per track (~71 ms across 8 tracks) on every contrast slider drag or STFT tile update on the main UI thread.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Use a precomputed 1024-entry RGBA LUT (or WebGL2 shader colormap) writing 32-bit packed pixels in a single pass.

#### PERF-074 — ComparisonApp.drawTile allocates a 2.46 MB NaN buffer and colors it just to clear an offscreen canvas

- **Severity / Evidence**: `P1` · `CODE_VERIFIED`
- **Location**: `src/webview/comparison/comparisonApp.ts:1161-1193` (`ComparisonApp.drawTile`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: When creating or resizing an offscreen STFT surface (1200x512), drawTile allocates new Float32Array(columns * bins).fill(NaN) (2.46 MB), invokes colorStftColumns across all 614,400 NaN cells just to fill constant RGBA (18,18,20,255), calls putImageData, and immediately invokes colorStftColumns + putImageData a second time.
- **Impact**: Doubles initial tile coloring latency and allocates 2.46 MB of throwaway typed-array garbage per track on every resize or resolution toggle.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Fill the Uint32Array pixel buffer directly with a single packed background constant (`0xff141212`) via .fill() instead of allocating NaNs and running colorStftColumns.

#### PERF-075 — ComparisonStftController.loadStft colors every chunk incrementally then re-colors the whole tile

- **Severity / Evidence**: `P1` · `CODE_VERIFIED`
- **Location**: `src/webview/comparison/comparisonStftController.ts:144-194` (`ComparisonStftController.loadStft`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: Inside the 10-second chunk loop, line 182 calls draw(tile, first, count) to color and blit each chunk, and once the loop finishes, line 192 unconditionally calls draw(resultTile) over all columns (0..columns), coloring and blitting the entire spectrogram a second time.
- **Impact**: Exactly doubles colorStftColumns + putImageData + drawImage CPU cost on every uncached comparison STFT load across up to 8 tracks.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Skip the final full-tile draw when all chunks were already incrementally drawn onto the same connected canvas.

#### PERF-076 — ComparisonWaveforms.prepare builds waveform min/max envelopes sequentially on the UI thread

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/comparison/waveformStrip.ts:31-72` (`ComparisonWaveforms.prepare`)
- **Measured Metrics (`comparison.waveformEnvelope.300sStereo`)**: 300s stereo 512-sample block envelope: mean=18.0321ms, p95=19.4895ms, alloc=180.59KiB (28,125 blocks/ch, executed sequentially per track)
- **Repro**: `node perf-audit/run.mjs --case comparison.waveformEnvelope.300sStereo`
- **Root Cause**: Iterates every decoded sample of every track on the main browser thread using Math.min/Math.max per sample, called sequentially inside ComparisonFileLoader.loadFiles (lines 165-288) which also fetches and decodes all 8 tracks one by one.
- **Impact**: Adds ~144 ms of main-thread envelope scanning across eight 5-minute stereo tracks on top of serial file loading and decoding.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Build hierarchical multi-level waveform min/max/RMS mipmaps in parallel during ear-core decode so waveform rendering is instant at any zoom.

### FOA & Export (10 Issues)

#### PERF-077 — encodeRenderedWav attenuates via Float32Array.from(channel, fn) burning 403ms & 78 MiB alloc

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/services/wavExportFormat.ts:148-154` (`encodeRenderedWav`)
- **Measured Metrics (`export.overloadAttenuate.60sStereo`)**: 60s stereo overload-attenuate WAV16 export: mean=403.2611ms, p95=426.2125ms, alloc=78,365.34KiB, heapPeak=379.63MB, rssDelta=+157.72MB
- **Repro**: `node perf-audit/run.mjs --case export.overloadAttenuate.60sStereo`
- **Root Cause**: When attenuating overloaded mixes (peak > 1), encodeRenderedWav calls Float32Array.from(channel, value => value * gain), invoking a JS callback via the iterator protocol 5.76 million times (60s stereo) after already running a full-file peak+isFinite scan (lines 121-129).
- **Impact**: Catastrophic 403 ms freeze, 78.4 MiB heap allocation, 379.6 MB heap peak, and +157.7 MB RSS delta on a 60s stereo export (>2 seconds and ~1.9 GB peak on a 5-min export!).
- **Rust Remediation (`ear-core` / `ear-engine`)**: Fuse gain scaling directly into the SIMD PCM quantizer loop inside ear-core's streaming WAV writer with zero intermediate float buffer allocation.

#### PERF-078 — floatTo16BitPCM blocks UI thread encoding monolithic 300s WAV buffer (176ms)

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/encoder.ts:95-115` (`floatTo16BitPCM`)
- **Measured Metrics (`export.wav16.300sStereo`)**: 300s stereo WAV16: mean=176.3233ms, p95=180.7175ms, alloc=1,188.12KiB (60s stereo: 34.5471ms, +55.00MB RSS — slower than 24-bit at 28.03ms!)
- **Repro**: `node perf-audit/run.mjs --case export.wav16.300sStereo`
- **Root Cause**: Allocates the entire output WAV file in one contiguous ArrayBuffer (57.6 MB for 300s 16-bit stereo) and runs nested channel-interleave with Math.max(-1, Math.min(1, ...)) + ternary scale synchronously on the webview main thread.
- **Impact**: Blocks UI for 176.3 ms on 300s stereo (and 16-bit is paradoxically slower than 24-bit: 0.811x ratio) before copying the entire WAV blob again across postMessage.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Stream-encode PCM directly to the target file descriptor in 64 KB chunks using SIMD f32-to-i16 conversion inside ear-core.

#### PERF-079 — 24-bit WAV encoder writes 3 DataView.setUint8 calls per sample with inner depth branching

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/encoder.ts:58-81` (`encodeToWav`)
- **Measured Metrics (`export.wav24.300sStereo`)**: 300s stereo WAV24 (86.4 MB): mean=143.1877ms, p95=144.1864ms, alloc=11.40KiB, rssDelta=+164.81MB
- **Repro**: `node perf-audit/run.mjs --case export.wav24.300sStereo`
- **Root Cause**: Non-16-bit encoding dispatches if (isFloat) ... else if (bitDepth === 8) ... else ... inside the innermost per-sample loop and issues 3 separate DataView.setUint8 calls per 24-bit sample into an 86.4 MB ArrayBuffer.
- **Impact**: Blocks UI for 143.2 ms and spikes RSS by +164.81 MB for a 5-minute 24-bit stereo export.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Specialize per-bit-depth Rust encoding loops writing directly into a reusable 64 KB BufWriter stream in ear-core.

#### PERF-080 — Multichannel 8ch 24-bit WAV export allocates 69+ MB contiguous buffer on UI thread

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/encoder.ts:20-83` (`encodeToWav`)
- **Measured Metrics (`export.wav24.60s8ch`)**: 60s 8ch WAV24 (69.1 MB): mean=114.4799ms, p95=114.7085ms, alloc=6.28KiB, rssDelta=+131.88MB
- **Repro**: `node perf-audit/run.mjs --case export.wav24.60s8ch`
- **Root Cause**: Interleaves 8 planar Float32Arrays sample-by-sample via unvectorized DataView writes into a monolithic ArrayBuffer (69.1 MB for 60s; 345.6 MB for 5 min) that is then transferred via monolithic WRITE_WAV IPC.
- **Impact**: Freezes UI for 114.5 ms/min (570+ ms for 5-min 8ch) and risks Electron renderer OOM from 345+ MB contiguous ArrayBuffer + IPC clone (~700 MB transient RAM).
- **Rust Remediation (`ear-core` / `ear-engine`)**: Write WAV files directly from ear-core to disk in bounded 64 KB interleaved blocks without ever allocating a whole-file WAV buffer or crossing Electron IPC.

#### PERF-081 — 32-bit float WAV export uses per-sample DataView.setFloat32 instead of Float32Array interleave

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/encoder.ts:60-65` (`encodeToWav`)
- **Measured Metrics (`export.wav32f.60sStereo`)**: 60s stereo WAV32f (23.0 MB): mean=14.7553ms, p95=16.1801ms, alloc=507.51KiB, rssDelta=+87.94MB
- **Repro**: `node perf-audit/run.mjs --case export.wav32f.60sStereo`
- **Root Cause**: Uses view.setFloat32(offset, sample, true) inside the generic branchy loop instead of specialized typed Float32Array interleaving (or direct memcpy for mono on little-endian hosts), while allocating a 23 MB+ contiguous buffer (+87.94 MB RSS).
- **Impact**: Unnecessary per-sample DataView overhead and high RSS amplification on default 32-bit float exports.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Use direct SIMD channel interleaving and streaming BufWriter I/O in ear-core (zero-copy write_all for mono f32).

#### PERF-082 — alignedBuffer forces setTimeout(0) every 262k samples, running 29.9x slower than direct copy

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/comparison/alignmentClient.ts:146-163` (`alignedBuffer`)
- **Measured Metrics (`export.alignedBufferForcedYields.60sStereo`)**: 60s stereo alignedBuffer forced yields: mean=26.7266ms, p95=27.1490ms (22 yields) vs direct copy (0.8934ms) = 29.916x slower
- **Repro**: `node perf-audit/run.mjs --case export.alignedBufferForcedYields.60sStereo`
- **Root Cause**: Unconditionally executes await new Promise(resolve => setTimeout(resolve, 0)) after every 262,144-sample subarray copy even though a 262k typed-array memcpy completes in ~40 microseconds; in addition, ComparisonAlignment.apply retains both the original and full shifted AudioBuffers in memory.
- **Impact**: Turns a 0.89 ms copy into 26.73 ms (29.916x slower; >130 ms on 5-min stereo, and 4x worse under Chromium 4 ms nested timer clamping) while doubling track PCM RAM.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Apply alignment offsets as zero-copy virtual sample-offset views in ear-core (0 ms apply time, 0 extra PCM RAM) rather than duplicating AudioBuffers.

#### PERF-083 — M/S spectrogram & waveform modes allocate both Mid+Side full buffers and bust STFT cache

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/components/analyzer/analyzerComponent.ts:238-257` (`AnalyzerComponent._displayChannels`)
- **Measured Metrics (`export.midSideEncode.300sStereo`)**: 300s stereo encodeMidSideTimeDomain: mean=13.1856ms, p95=14.9812ms, alloc=312.15KiB (plus 115.2 MB redundant mid+side allocation + AudioBuffer copy on every redraw)
- **Repro**: `node perf-audit/run.mjs --case export.midSideEncode.300sStereo`
- **Root Cause**: Both AnalyzerComponent._displayChannels (lines 238-257) and WaveBandComponent._displayChannels (lines 225-240) allocate BOTH full-length mid and side Float32Arrays (discarding one), copy into a fresh AudioBuffer, and construct a new AnalyzeService with a fresh _sourceId that busts EssentiaHostClient's cache on every redraw.
- **Impact**: Allocates ~173 MB of transient buffers (mid + side + mono AudioBuffer) and invalidates all cached STFT results on every zoom/contrast/scale redraw in M or S monitoring mode.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Compute Mid/Side on-the-fly per analysis frame inside ear-core using a deterministic source/mode cache key without materializing duplicate whole-file buffers.

#### PERF-084 — Offline FOA stereo render spawns full 15-node OfflineAudioContext instead of 3.9ms matrix math

- **Severity / Evidence**: `P0` · `MEASURED`
- **Location**: `src/webview/services/offlineMonitorProgramService.ts:575-644` (`OfflineMonitorProgramService._render`)
- **Measured Metrics (`export.foaStereoMatrix.60s4ch`)**: Direct 60s 4ch FOA stereo matrix decode: mean=3.9204ms, p95=5.3738ms, alloc=0.86KiB vs full non-abortable 15-node OfflineAudioContext + .slice() double-copy
- **Repro**: `node perf-audit/run.mjs --case export.foaStereoMatrix.60s4ch`
- **Root Cause**: For fixed FOA stereo decode (L/R = 0.5W + 0.25X +/- 0.25Y), _render spins up a full-length 2ch OfflineAudioContext with a 15-node FoaMonitorGraph, cannot abort mid-render, and then .slice()-copies both rendered channels; for binaural pose changes, it also re-initializes Omnitone HRIRs from scratch every time.
- **Impact**: Turns a 3.92 ms linear combination into a heavy non-abortable Web Audio graph render with 2x stereo buffer allocation (plus repeated HRIR re-decoding on binaural pose drags).
- **Rust Remediation (`ear-core` / `ear-engine`)**: Compute FOA stereo matrix decode in 1 SIMD pass (and cache partitioned-FFT HRIR convolver state across pose changes) inside ear-core.

#### PERF-085 — renderExportWav chains up to 5 full AudioBuffers and 3 separate OfflineAudioContext passes

- **Severity / Evidence**: `P0` · `CODE_VERIFIED`
- **Location**: `src/webview/services/audioExportService.ts:111-160` (`renderExportWav`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: Exporting with filters + headphone EQ + sample-rate conversion executes extractRegion -> applyChannelMode -> applyOfflineFilters (OfflineAudioContext #1) -> applyExportEq (OfflineAudioContext #2) -> renderMix resample (OfflineAudioContext #3) -> encodeRenderedWav -> encodeToWav, allocating a fresh full-region AudioBuffer at every stage.
- **Impact**: Peaks at 4-6x region PCM memory and 3x OfflineAudioContext scheduling/rendering overhead; comparison export (comparisonHost.ts:538-568) also completes all rendering and IPC transfer before even opening the Save dialog.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Run a single streaming pull-based DSP graph (trim -> channel mix -> HPF/LPF -> PEQ biquads -> rubato resampler -> WAV writer) in ear-core using fixed 4096-frame blocks.

#### PERF-086 — createEmptyBuffer allocates full-length OfflineAudioContext as factory and leaks fallback AudioContext

- **Severity / Evidence**: `P1` · `CODE_VERIFIED`
- **Location**: `src/webview/services/audioBufferTransforms.ts:3-18` (`createEmptyBuffer`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: createEmptyBuffer constructs new OfflineAudioContext(numberOfChannels, length, sampleRate) (reserving full-length render output memory instead of length=1 or new AudioBuffer) solely to call ctx.createBuffer(...), and the AudioContext fallback never calls ctx.close().
- **Impact**: Doubles memory allocation during extractRegion and applyChannelMode (e.g., 230 MB allocated just to extract a 115 MB region) and leaks OS audio contexts on fallback.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Eliminate Web Audio buffer factories by performing region extraction and channel downmix natively on Rust Vec<f32> slices in ear-core.

### Offline DSP Math (8 Issues)

#### PERF-087 — Custom radix-2 complex alignmentFft runs 1.71x slower than Ooura real radix-4 FFT

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/shared/alignmentFft.ts:2-48` (`fft`)
- **Measured Metrics (`math.alignmentComplexFft.65536`)**: N=65536 complex alignmentFft: mean=1.1462ms, p95=1.2366ms vs Ooura real FFT (0.6710ms) = 1.708x slower
- **Repro**: `node perf-audit/run.mjs --case math.alignmentComplexFft.65536`
- **Root Cause**: Implements an uncached radix-2 complex-input FFT with iterative twiddle recurrence (prone to numerical drift and lacking radix-4/split-radix or real-input symmetry) even though Ooura real radix-4 FFT is already a project dependency.
- **Impact**: Costs 1.708x extra CPU per 65,536-point FFT across all 3 FFTs in coarse alignment (2 forward + 1 inverse).
- **Rust Remediation (`ear-core` / `ear-engine`)**: Replace all JS FFT implementations (alignmentFft, Ooura, Essentia FFT) with a single SIMD-accelerated realfft/rustfft engine in ear-core.

#### PERF-088 — Single-file WaveFormComponent scans up to 16.38M raw samples synchronously per channel on redraw

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/components/waveform/waveFormComponent.ts:192-240` (`WaveFormComponent.constructor`)
- **Measured Metrics (`math.waveformDecimate.300sFull`)**: 300s mono full-file decimation (1000 cols, 14.4M samples): mean=10.3841ms, p95=11.3975ms, alloc=308.00KiB (21ms stereo, 83ms 8ch on every zoom/resize)
- **Repro**: `node perf-audit/run.mjs --case math.waveformDecimate.300sFull`
- **Root Cause**: WaveBandComponent passes no precomputed envelope to WaveFormComponent, so every zoom, amplitude, vertical-resize drag tick, or theme change scans up to plotW * 16,384 raw samples synchronously on the UI thread, writing ymin[col]/ymax[col] inside the inner loop and issuing 1000+ fillRect calls plus thousands of dotted-grid fillRects.
- **Impact**: Causes 20-83+ ms UI frame drops during waveform zoom and vertical resize drags on long or multichannel audio files.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Serve precomputed multi-resolution waveform min/max mipmaps from ear-core so every waveform redraw touches O(plotW) values (<0.2 ms) regardless of file duration.

#### PERF-089 — goertzelCqt runs O(numBins * N_k) scalar recurrence across 106k Hann samples per frame

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/utils/goertzelCqt.ts:105-133` (`goertzelCqt`)
- **Measured Metrics (`math.goertzelCqt.lf10Hz.4096`)**: 70-bin LF=10Hz 4096-sample Goertzel CQT: mean=0.3027ms, p95=0.3293ms, hannFloats=106,504 (18.2ms/s per channel at 60fps)
- **Repro**: `node perf-audit/run.mjs --case math.goertzelCqt.lf10Hz.4096`
- **Root Cause**: Evaluates each CQT bin independently with a scalar 2nd-order Goertzel loop over up to 4,096 samples (106,504 multiply-adds per channel per frame) instead of sparse frequency-domain CQT kernel projection from a single FFT.
- **Impact**: Consumes significant UI-thread budget at 10 Hz low-frequency resolution on stereo/comparison CQT analyzers and retains 426 KB of Hann LUTs.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Compute CQT via a single SIMD FFT + sparse spectral kernel matrix multiply inside ear-core (O(N log N) instead of O(K * N)).

#### PERF-090 — FrequencyPhaseCorrelationEngine calls Math.hypot twice per bin and allocates 453 KiB/call

- **Severity / Evidence**: `P1` · `MEASURED`
- **Location**: `src/webview/utils/frequencyPhaseCorrelation.ts:81-136` (`FrequencyPhaseCorrelationEngine.computeRhoPerBin`)
- **Measured Metrics (`math.phaseCorrelation.fft4096`)**: 4096-pt stereo phase correlation (1,705 bins): mean=0.0960ms, p95=0.1040ms, alloc=453.43KiB, heapPeak=126.80MB
- **Repro**: `node perf-audit/run.mjs --case math.phaseCorrelation.fft4096`
- **Root Cause**: Inside the bin loop, normalizedCrossSpectrumReal computes Math.hypot(lRe,lIm)*Math.hypot(rRe,rIm) (line 38) and line 118 immediately recomputes the exact same two Math.hypot calls for weight w, while Ooura's internal fft() creates fresh buffer views causing 453.4 KiB heap churn per call.
- **Impact**: Duplicates 3,410 slow Math.hypot calls per frame and drives ~27 MB/s of GC allocation at 60 fps.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Compute cross-spectrum real part and magnitude product once via sqrt((lRe^2+lIm^2)*(rRe^2+rIm^2)) in ear-core sharing the stereo FFT buffers with zero per-frame allocations.

#### PERF-091 — EQ response curve & listen-match recompute Math.pow(10, gainDb/40) at every frequency point

- **Severity / Evidence**: `P2` · `MEASURED`
- **Location**: `src/webview/utils/eqCanvasMath.ts:104-184` (`getBandFrequencyResponseDb`)
- **Measured Metrics (`math.eqResponseCurve.300x10bands`)**: 300-pt x 10-band EQ curve + 96-pt listen-match: mean=0.0782ms, p95=0.0903ms, alloc=72.52KiB
- **Repro**: `node perf-audit/run.mjs --case math.eqResponseCurve.300x10bands`
- **Root Cause**: getBandFrequencyResponseDb recomputes A = Math.pow(10, band.gainDb / 40), Q/sqrt(2), and Math.pow(x, 2) inside the inner frequency loop (3,960 redundant Math.pow calls across 300 curve points + 96 listen-match points) whenever a band is dragged.
- **Impact**: Causes unnecessary transcendental math and 72.5 KiB allocation overhead during interactive 60fps parametric EQ curve drags.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Precompute per-band biquad transfer coefficients once per band edit in ear-core and evaluate the entire 300-point curve in one vectorized pass.

#### PERF-092 — shapePolarInstantForBallistics allocates 2 Float32Arrays/frame ignoring quinticBSplineSmoothInto

- **Severity / Evidence**: `P2` · `MEASURED`
- **Location**: `src/webview/utils/stereoPolarField.ts:264-272` (`shapePolarInstantForBallistics`)
- **Measured Metrics (`math.stereoPolarShape.64bins`)**: 64-bin polar instant + shape + 683 scatter dots: mean=0.0424ms, p95=0.0649ms, alloc=126.49KiB
- **Repro**: `node perf-audit/run.mjs --case math.stereoPolarShape.64bins`
- **Root Cause**: Even though quinticBSplineSmoothInto() already exists for allocation-free smoothing, shapePolarInstantForBallistics calls the allocating quinticBSplineSmooth() twice per frame and copies via .set(), while collectPolarSamplePoints pushes dots into dynamic JS arrays computing hypot + atan2 + pow per dot.
- **Impact**: Generates 126.5 KiB/frame (~7.6 MB/s at 60 fps) of minor GC churn during stereo sound-field rendering.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Use in-place/ping-pong scratch slices with quinticBSplineSmoothInto and pre-allocated Float32Array polar dot buffers (or compute polar bins in ear-core).

#### PERF-093 — akimaResampleInto allocates 3 Float64Arrays + closure per call and binary-searches sorted knots

- **Severity / Evidence**: `P2` · `MEASURED`
- **Location**: `src/webview/utils/modifiedAkima.ts:30-154` (`buildModifiedAkima`)
- **Measured Metrics (`math.akimaResampleInto.1024to300`)**: 1024->300 Modified Akima resample: mean=0.0133ms, p95=0.0167ms, alloc=9.39KiB per call
- **Repro**: `node perf-audit/run.mjs --case math.akimaResampleInto.1024to300`
- **Root Cause**: Despite claiming allocation-reduced per-frame usage, akimaResampleInto calls buildModifiedAkima which allocates 3 fresh Float64Arrays (m, mExt, slopes) plus a closure object on every call, and runs O(log N) binary search for each of the 300 already-sorted logFreqs target points.
- **Impact**: Allocates ~9.4 KiB per curve per frame (~1.1-2.2 MB/s across live spectrum + phase correlation at 60 fps) and repeats unnecessary binary searches.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Reuse scratch buffers and use a single O(N + M) two-pointer merge scan over monotonic target frequencies inside ear-core.

#### PERF-094 — parseEqPresetFile double-structuredClones JSON presets and host lists presets sequentially

- **Severity / Evidence**: `P2` · `MEASURED`
- **Location**: `src/shared/parseEqPreset.ts:80-98` (`parseJsonPreset`)
- **Measured Metrics (`math.parseEqPreset.1000x`)**: 1000 EQ preset parses (500 APO + 500 JSON): mean=9.6419ms, p95=10.1222ms, alloc=1,623.57KiB, heapPeak=134.87MB
- **Repro**: `node perf-audit/run.mjs --case math.parseEqPreset.1000x`
- **Root Cause**: parseJsonPreset calls structuredClone(p) to create baseSnapshot and then calls structuredClone(p) a second time on the already-nested object graph (lines 83-85); meanwhile listWorkspaceEqPresetsInHost (src/extensionHost/eqPresetHost.ts:43-62) reads and JSON.parses every preset file sequentially.
- **Impact**: Generates 1.62 MiB heap churn per 1k preset parses and adds serial disk I/O latency when opening the EQ preset library.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Construct immutable EQ preset structs directly in ear-core without double cloning, and read workspace preset headers concurrently.

### Worker & Lifecycle (6 Issues)

#### PERF-095 — Global AnalysisTaskQueue mutex serializes all Essentia host work across all tabs on Node main thread

- **Severity / Evidence**: `P0` · `CODE_VERIFIED`
- **Location**: `src/extensionHost/analysisTaskQueue.ts:11-77` (`AnalysisTaskQueue`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: A single process-wide hostAnalysisTasks FIFO queue serializes every Essentia STFT, sequence feature, and comparison analysis job across every open editor panel onto Node's single Extension Host event loop thread.
- **Impact**: One 60s Essentia STFT (880 ms) or harmonic fallback (4.78s) blocks every other audio tab and degrades VS Code Extension Host responsiveness (LSP, git, commands).
- **Rust Remediation (`ear-core` / `ear-engine`)**: Offload all offline analysis jobs to a multi-threaded Rayon work-stealing pool inside native ear-core/ear-engine with per-tab cancellation tokens.

#### PERF-096 — StftWorkerClient spawns, copies multi-MB WASM, recompiles Essentia, and terminates worker per request

- **Severity / Evidence**: `P0` · `CODE_VERIFIED`
- **Location**: `src/webview/services/stftWorkerClient.ts:189-274` (`StftWorkerClient.analyze`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: On every STFT worker fallback request (and in VS Code Web/standalone), StftWorkerClient creates a new Blob URL and Worker, copies full channelData.slice() AND multi-MB wasmBinary.slice(0), runs createWasm()+new Essentia() from scratch inside stftWorker.ts (lines 32-33), and terminates the worker on completion.
- **Impact**: Adds hundreds of milliseconds of WASM compilation, worker startup latency, and multi-MB buffer copy overhead to every single STFT zoom/setting change.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Maintain a persistent native ear-core engine / pooled worker with a single initialized runtime instead of spawning and recompiling per job.

#### PERF-097 — SequenceWorkerClient fetches worker JS and WASM sequentially uncached and spawns new worker per run

- **Severity / Evidence**: `P0` · `CODE_VERIFIED`
- **Location**: `src/webview/services/sequenceWorkerClient.ts:30-116` (`SequenceWorkerClient.analyze`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: Unlike StftWorkerClient, SequenceWorkerClient caches neither sequenceWorker.js nor essentia-wasm.web.wasm, fetching them sequentially (await fetch worker -> await fetch wasm) on every single F0/onset or harmonic run, then creating and terminating a fresh Blob Worker that recompiles Essentia WASM.
- **Impact**: Every loudness-tab open, FOA mode toggle, harmonic run, or comparison track pays two serial network/webview fetches + full WASM compilation + worker teardown.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Eliminate per-job WASM worker fetching and instantiation by executing all sequence and harmonic pipelines in persistent native ear-core.

#### PERF-098 — AnalyzerComponent leaks FigureInteractionComponent and live UPDATE_SEEKBAR listeners on every redraw

- **Severity / Evidence**: `P0` · `CODE_VERIFIED`
- **Location**: `src/webview/components/analyzer/analyzerComponent.ts:290-358` (`AnalyzerComponent.renderAnalyzeResult`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: renderAnalyzeResult constructs new FigureInteractionComponent(...) per channel (line 341) without storing or disposing them on clearAnalyzeResult() or dispose(); each instance registers permanent UPDATE_SEEKBAR and UPDATE_PLAYBACK_POSITION listeners on the tab-lifetime playerService, capturing detached DOM trees and audioBuffer.
- **Impact**: After N spectrogram zooms/mode switches on an 8-channel file, 8*N leaked listeners fire on every 60fps playback tick calling getBoundingClientRect() on detached DOM and pinning old M/S AudioBuffers.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Track and dispose child interaction controllers on every teardown, or decouple interaction overlays from spectrogram redraws so they mount once per channel.

#### PERF-099 — ComparisonLoudnessController runs up to 8 tracks sequentially across 16 workers with serial chunk IPC

- **Severity / Evidence**: `P1` · `CODE_VERIFIED`
- **Location**: `src/webview/comparison/comparisonLoudnessController.ts:58-127` (`ComparisonLoudnessController.loadProfiles`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: Iterates activeTracks strictly sequentially and awaits analyzeNativeLoudness() before starting sequence.analyzeProfile() per track; analyzeNativeLoudness (loudnessAnalysis.ts:51-62) spawns a fresh worker per track and awaits 262,144-sample chunks one by one via serial request/reply IPC.
- **Impact**: Zero parallelism across CPU cores or across loudness/sequence stages; analyzing 8 comparison tracks spawns/terminates 16 workers serially with hundreds of stop-and-wait chunk round-trips.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Schedule all comparison tracks concurrently onto ear-core's Rayon thread pool computing EBU R128 and sequence features in parallel.

#### PERF-100 — EditListenService leaks 13 event listeners and runs undebounced OfflineAudioContext renders on region drag

- **Severity / Evidence**: `P1` · `CODE_VERIFIED`
- **Location**: `src/webview/services/editListenService.ts:59-128` (`EditListenService.constructor`)
- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)
- **Root Cause**: Registers 13 raw addEventListener callbacks on _editExportSettings and _playerSettings without using _register (never removed in dispose()), and on EE_UPDATE_REGION_START/END immediately triggers undebounced renderExportBuffer() (non-abortable OfflineAudioContext + full buffer copies) while in processed listen mode.
- **Impact**: Dragging trim handles in processed listen mode queues overlapping non-abortable OfflineAudioContext renders, spiking CPU and memory, while listener leaks keep EditListenService alive after disposal.
- **Rust Remediation (`ear-core` / `ear-engine`)**: Use real-time non-destructive region playback with live DSP filters in ear-engine instead of offline pre-rendering on region changes, and register all listeners for automatic disposal.
