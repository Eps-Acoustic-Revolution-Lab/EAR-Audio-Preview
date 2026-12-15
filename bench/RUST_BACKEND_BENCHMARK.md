# Rust Backend Switch — End-to-End Benchmark Report

- Generated: `2026-12-15T10:11:04.855Z` | Node: `v24.9.0` | Platform: `darwin/arm64`
- Commits: Host TS `167cf31` | Rust `ear-engine` `89fc5e1`
- Entrypoints: `analyzeStftInHost`, `analyzeSequenceFeaturesInHost`, `ComparisonAnalysisHost.analyze`
- Modes: Legacy Essentia/TS (`EAR_ENGINE_DISABLE=1`) vs Switched Rust `ear-engine` over OS stdio binary `EARB` pipes.

## 1. Speed & Memory (`node --expose-gc`)

- **Cold-start (first 5s STFT, fresh process)**: Legacy Essentia `128.86 ms` (Node RSS `226.11 MB`) vs Rust sidecar `6.46 ms` (Node RSS `204.61 MB` + child RSS `9.47 MB`), warm steady-state `stft_5s`: Rust `2.43 ms` vs Legacy `77.59 ms`.

| Case | Legacy Mean (ms) | Legacy p95 (ms) | Legacy Alloc (KB) | Rust Mean (ms) | Rust p95 (ms) | Rust Alloc (KB) | Speedup | Legacy RSS (MB) | Rust Node+Child RSS (MB) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `stft_5s` | 77.59 | 80.33 | 13453.5 | 2.43 | 2.89 | 104.2 | **31.93x** | 245 | 215.83 + 12.39 |
| `stft_30s` | 424.13 | 432.91 | 15846 | 11.26 | 13.55 | 280.6 | **37.67x** | 290.11 | 253.69 + 47.41 |
| `stft_60s` | 834.32 | 840.02 | 25840.2 | 21.93 | 22.84 | 523 | **38.04x** | 380.59 | 322.55 + 91.45 |
| `stft_180s` | 2563.79 | 2607.26 | 22882.7 | 64.23 | 66.55 | 1503.7 | **39.92x** | 529.05 | 564.64 + 289.41 |
| `seq_5s` | 83.4 | 86.55 | 23747.1 | 3.3 | 3.46 | 33.1 | **25.27x** | 529.55 | 564.64 + 289.84 |
| `seq_30s` | 496.68 | 500.38 | 23918.5 | 15.38 | 15.53 | 38 | **32.29x** | 532.78 | 564.64 + 289.89 |
| `seq_60s` | 954.62 | 957.4 | 4140.1 | 29.4 | 29.5 | 42 | **32.47x** | 425.78 | 564.84 + 289.97 |
| `seq_harm_5s` | 476.82 | 479.86 | 46881.9 | 9.91 | 9.94 | 36.9 | **48.12x** | 429.91 | 564.86 + 290.17 |
| `seq_harm_30s` | 2637.4 | 2640.97 | 46472.1 | 56.28 | 56.32 | 45.2 | **46.86x** | 364.16 | 564.86 + 290.23 |
| `seq_harm_60s` | 5352.58 | 5409.06 | 6724 | 115.37 | 115.93 | 52 | **46.39x** | 386.41 | 564.86 + 290.59 |
| `cmp_live_10s` | 0.93 | 1.18 | 1536.8 | 1.74 | 1.92 | 51.3 | **0.53x** | 386.59 | 564.98 + 290.88 |
| `cmp_stft_10s` | 247.04 | 247.34 | 47289 | 3.14 | 3.47 | 46.5 | **78.68x** | 394.83 | 565.06 + 292.47 |
| `cmp_live_30s` | 0.86 | 1.18 | 1536.1 | 3.77 | 4.03 | 50.9 | **0.23x** | 394.83 | 565.06 + 292.48 |
| `cmp_stft_30s` | 739.68 | 743.11 | 10101.9 | 6.61 | 6.75 | 55.7 | **111.90x** | 396.73 | 565.06 + 292.52 |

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

- **100-Request Endurance**: `0`/100 errors, same PID=`true`, Node RSS req #10->#100 `160.17 -> 175.22 MB` (`15.05 MB`), Child RSS `7.34 -> 8.42 MB` (`1.08 MB`).
- **Cancellation Storm**: fired `20`, cancelled `15/15`, final request accurate=`true`, sidecar alive=`true`.
- **Malformed / Edge Fuzzing**: same PID=`true`, subsequent valid STFT OK=`true`, outcomes=`{"empty":"ok_94x1024","one_sample":"ok_94x1024","all_zeros":"ok_94x1024","nan_inf":"handled_null","invalid_sr_0":"handled_null"}`.
- **Crash Recovery (SIGKILL)**: PID `89542` -> `89576`, respawned=`true`, post-recovery accurate=`true` (max diff `0 dB`).

## 4. Objective Notes, Trade-offs & Bottlenecks

- **Cold-start overhead**: spawning `ear-engine` adds ~`4.03 ms` over warm `stft_5s` (`6.46 ms` vs `2.43 ms`), still faster than Legacy Essentia cold init (`128.86 ms`).
- **IPC-bound regression on `cmp_live_10s`**: Rust `1.74 ms` vs Legacy `0.93 ms` (`0.53x`) because single-frame live comparison ships the full stereo window over stdio pipe while Essentia runs in-process on 50 ms.
- **IPC-bound regression on `cmp_live_30s`**: Rust `3.77 ms` vs Legacy `0.86 ms` (`0.23x`) because single-frame live comparison ships the full stereo window over stdio pipe while Essentia runs in-process on 50 ms.
- **Sidecar RSS high-water-mark**: after `stft_180s` (69.1 MB STFT output + 34.6 MB PCM input), child RSS peaks at `289.41 MB` and stays retained by the OS allocator across subsequent cases in the same process; in the isolated 100-request endurance test (2s mixed requests), child RSS remains `7.34 -> 8.42 MB` (`1.08 MB` growth).
- **Precision notes**: STFT and Comparison agree to sub-0.03 dB max (median <= 0.00006 dB); F0 differs ~0.10% vs Essentia because Rust YIN-FFT parabolic interpolation lands closer to analytical ground truth (0.0015%-0.013% vs 0.11%); on the abrupt 220->440 Hz step tone, Rust tracks both halves (100% within 3%) while Essentia Melodia drops one half (50%).
