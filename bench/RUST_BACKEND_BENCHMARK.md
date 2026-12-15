# Rust Backend Switch — End-to-End Benchmark Report

- Generated: `2026-12-15T10:15:23.771Z` | Node: `v24.9.0` | Platform: `darwin/arm64`
- Commits: Host TS `a2064d5` | Rust `ear-engine` `89fc5e1`
- Entrypoints: `analyzeStftInHost`, `analyzeSequenceFeaturesInHost`, `ComparisonAnalysisHost.analyze`
- Modes: Legacy Essentia/TS (`EAR_ENGINE_DISABLE=1`) vs Switched Rust `ear-engine` over OS stdio binary `EARB` pipes.

## 1. Speed & Memory (`node --expose-gc`)

- **Cold-start (first 5s STFT, fresh process)**: Legacy Essentia `133.05 ms` (Node RSS `226.48 MB`) vs Rust sidecar `6.16 ms` (Node RSS `206.34 MB` + child RSS `9.48 MB`), warm steady-state `stft_5s`: Rust `2.64 ms` vs Legacy `79.84 ms`.

| Case | Legacy Mean (ms) | Legacy p95 (ms) | Legacy Alloc (KB) | Rust Mean (ms) | Rust p95 (ms) | Rust Alloc (KB) | Speedup | Legacy RSS (MB) | Rust Node+Child RSS (MB) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `stft_5s` | 79.84 | 85.29 | 13618.5 | 2.64 | 2.99 | 102 | **30.24x** | 231.55 | 217.52 + 13.34 |
| `stft_30s` | 444.69 | 455.63 | 14714.3 | 11.52 | 13.72 | 280.9 | **38.60x** | 288.88 | 255.33 + 48.34 |
| `stft_60s` | 844.62 | 855.09 | 6542.8 | 24.7 | 26.74 | 531.2 | **34.20x** | 375.63 | 332.48 + 92.42 |
| `stft_180s` | 2581.33 | 2600.86 | 14394.5 | 63.67 | 67.31 | 1153.3 | **40.54x** | 524.66 | 574.58 + 290.36 |
| `seq_5s` | 84.37 | 87.78 | 23763.9 | 3.85 | 4.6 | 33.1 | **21.91x** | 526.28 | 574.58 + 292.7 |
| `seq_30s` | 490.2 | 496.88 | 11275.4 | 16.88 | 17.63 | 38 | **29.04x** | 529.33 | 574.66 + 292.77 |
| `seq_60s` | 995.7 | 1002.34 | 44775.1 | 31.26 | 31.52 | 42 | **31.85x** | 529.69 | 574.77 + 292.86 |
| `seq_harm_5s` | 470.24 | 472.28 | 3148.4 | 10.73 | 10.87 | 38.1 | **43.82x** | 533.67 | 574.83 + 293.3 |
| `seq_harm_30s` | 2695.13 | 2706.73 | 46460.4 | 59.03 | 59.07 | 46.4 | **45.66x** | 485.5 | 574.84 + 293.34 |
| `seq_harm_60s` | 5341.15 | 5352.83 | 6722.1 | 117.08 | 117.8 | 52.5 | **45.62x** | 375.86 | 574.84 + 293.41 |
| `cmp_live_10s` | 0.97 | 1.2 | 1430.9 | 0.42 | 0.48 | 50.1 | **2.31x** | 376.05 | 574.91 + 293.64 |
| `cmp_stft_10s` | 252.83 | 255.41 | 29223.7 | 3.09 | 3.24 | 47.9 | **81.82x** | 384.08 | 574.91 + 294.58 |
| `cmp_live_30s` | 0.83 | 1.14 | 1536.7 | 0.37 | 0.47 | 42.8 | **2.24x** | 384.08 | 574.91 + 294.59 |
| `cmp_stft_30s` | 740.62 | 743.43 | 30632.3 | 6.53 | 6.58 | 55.8 | **113.42x** | 386.41 | 574.91 + 294.63 |

## 2. Numerical Precision & Parity (Rust vs Legacy Essentia)

| Domain | Signal | Measured Parity |
|---|---|---|
| STFT | Multi-sine 220/440/880 Hz | shape exact=`true` (`188x1024`), med `0 dB`, max `0.0022 dB` (10499 active bins > -80 dB) |
| STFT | `reference-stereo-48000-12s.ogg` | shape exact=`true` (`188x2048`), med `0.00001 dB`, max `0.00169 dB` (13323 active bins) |
| Sequence F0 | Multi-sine 220 Hz | voiced agree `100%`, med diff vs Essentia `0.1136%`, err vs truth Rust `0.0015%` vs Essentia `0.1152%` |
| Sequence F0 | `reference-stereo-48000-12s.ogg` (440 Hz) | voiced agree `100%`, med diff vs Essentia `0.1012%`, err vs truth Rust `0.0127%` vs Essentia `0.1052%` |
| Onset Flux | Impulse train (0.5s) | med peak err Rust `2.67 ms` vs Legacy `2.67 ms`, Pearson r=`1` |
| Harmonic HPCP | A-major chord / Fixture | chord top-bin `98.33%` (cos `1`), fixture top-bin `100%` (cos `1`) |
| Harmonic Melody | 220->440 Hz step | Rust acc(<=3%) `100%` (med `0.1887%`) vs Legacy `50%` (med `0.0012%`) |
| Comparison | Stereo live & STFT tile | live med/max `0.00002`/`0.0064 dB`, STFT tile med/max `0.00006`/`0.02408 dB` |

## 3. Stability & Resilience Stress Tests

- **100-Request Endurance**: `0`/100 errors, same PID=`true`, Node RSS req #10->#100 `160.8 -> 179.72 MB` (`18.92 MB`), Child RSS `6.95 -> 7.67 MB` (`0.72 MB`).
- **Cancellation Storm**: fired `20`, cancelled `15/15`, final request accurate=`true`, sidecar alive=`true`.
- **Malformed / Edge Fuzzing**: same PID=`true`, subsequent valid STFT OK=`true`, outcomes=`{"empty":"ok_94x1024","one_sample":"ok_94x1024","all_zeros":"ok_94x1024","nan_inf":"handled_null","invalid_sr_0":"handled_null"}`.
- **Crash Recovery (SIGKILL)**: PID `96583` -> `96616`, respawned=`true`, post-recovery accurate=`true` (max diff `0 dB`).

## 4. Objective Notes, Trade-offs & Bottlenecks

- **Cold-start overhead**: spawning `ear-engine` adds ~`3.52 ms` over warm `stft_5s` (`6.16 ms` vs `2.64 ms`), still faster than Legacy Essentia cold init (`133.05 ms`).
- **Sidecar RSS high-water-mark**: after `stft_180s` (69.1 MB STFT output + 34.6 MB PCM input), child RSS peaks at `290.36 MB` and stays retained by the OS allocator across subsequent cases in the same process; in the isolated 100-request endurance test (2s mixed requests), child RSS remains `6.95 -> 7.67 MB` (`0.72 MB` growth).
- **Precision notes**: STFT and Comparison agree to sub-0.03 dB max (median <= 0.00006 dB); F0 differs ~0.10% vs Essentia because Rust YIN-FFT parabolic interpolation lands closer to analytical ground truth (0.0015%-0.013% vs 0.11%); on the abrupt 220->440 Hz step tone, Rust tracks both halves (100% within 3%) while Essentia Melodia drops one half (50%).
