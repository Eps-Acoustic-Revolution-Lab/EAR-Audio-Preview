---
name: ear-offline-perf-triage
description: Reproduce, profile, fix, and permanently guard against offline audio performance regressions in EAR-Audio-Preview. Use when investigating slow decode, STFT, loudness, alignment, or export paths, running Node --expose-gc latency/RSS/allocKb benchmarks, or converting newly discovered performance traps into mechanical checks under scripts/guards/.
---

# EAR Offline Performance Triage

Repeatable loop for turning any offline audio bottleneck into a verified speedup AND a permanent guardrail (following the Lauren Poteto Trust Pyramid: prefer Layer-2 static checks under `scripts/guards/` over prose rules).

## Step-by-Step Procedure

### 1. Reproduce Deterministically
- Build a minimal standalone or `bench/` harness on fixed synthetic signals (`5s`, `60s`, `300s` @ 48 kHz) or fixtures under `src/__fixtures__/codec-compatibility/`.
- Never rely on wall-clock estimates from memory or a single cold run.

### 2. Profile Latency, RSS, and Allocations (`--expose-gc`)
Run with `node --expose-gc` (same harness methodology as `npm run bench` and `perf-audit/run.mjs`):
1. Warm up JIT (2-3 iterations).
2. Before each measured iteration, run `global.gc()` and snapshot `process.memoryUsage().rss` and `heapUsed`.
3. Measure `performance.now()` duration, peak `rssDeltaMb`, and `allocKb` across at least 5 runs; report median and p95.
4. Save exact before/after numbers under identical inputs and chunk sizes.

### 3. Diagnose Against Known EAR Perf Failure Modes
Check these recurring root causes first:
- **Double-copy IPC slices (`PERF-001`)**: `new Uint8Array(buf.slice(s, e)).buffer` copies twice.
  - **CRITICAL Node Extension Host footgun**: Never replace with naive `buf.slice(s, e).buffer` in Node Extension Host code (`src/audioPreviewEditor.ts`, `src/comparison/comparisonHost.ts`, `src/extensionHost/**`)! `vscode.workspace.fs.readFile` may return a Node `Buffer` whose deprecated `.slice()` returns a zero-copy view into an 8 KiB slab pool with non-zero `byteOffset`, corrupting the transferred chunk!
  - **Approved single-copy fix**: `new Uint8Array(buf.subarray(s, e)).buffer` (1x memcpy, exact-length owned `ArrayBuffer`, safe on both `Uint8Array` and Node `Buffer`).
- **TypedArray callback allocation (`PERF-006`, `PERF-077`)**: `Float32Array.from(ch, (v) => v * gain)` or loop-body `Float32Array.from(ch)` allocates closures/iterators. Fix: preallocate `new Float32Array(n)` with an indexed `for` loop, or `ch.slice()` for raw copy.
- **Inner-loop exponentiation (`PERF-013`)**: `2 ** (i * 8)` inside PCM decode loops. Fix: integer bit shifts or `DataView`.
- **Unbudgeted event-loop yielding (`PERF-082`)**: unconditional `setTimeout(0)` per chunk/block burns timer latency (29.9x slower). Fix: yield only when `performance.now() - lastYieldMs >= 12`.
- **Per-frame WASM embind crossings (`PERF-025`, `PERF-041`)**: `essentia.arrayToVector` / `essentia.Windowing` inside frame loops. Fix: migrate to pure Rust chunked DSP (`ear-stft` / `ear-analysis`) or precomputed typed-array FFT.
- **Redundant full-file passes (`PERF-014`, `PERF-016`, `PERF-053`, `PERF-054`)**: decoding SPHERE twice, running Ogg CRC-32 three times, or scanning `ebur128` three times. Fix: fuse into a single streaming pass.

### 4. Fix & Verify Parity + Speedup
- Keep edits compliant with hard constraints: 0 new comments, file `<= 1000` lines, loop depth `<= 3`.
- Run repo gates and confirm before/after speedup on the exact same benchmark:
  ```bash
  npm run typecheck
  npm run lint-check
  npm run format-check
  npm test
  ```

### 5. Precipitate Into a Permanent Guardrail
Whenever a newly discovered performance trap or footgun is **mechanically detectable** via AST or static analysis:
1. Add a focused rule with an actionable fix message to `scripts/guards/check-perf-antipatterns.mjs` (or `check-layer-boundaries.mjs` for architectural leaks).
2. Add BOTH a **negative test** (proving bad code is rejected) AND a **positive test** (proving the approved fix passes) in `scripts/guards/guards.test.mjs`.
3. If pre-existing legacy violations exist in `src/`, baseline them in `scripts/guards/baseline-ratchet.json` so zero new instances can enter and debt can only ratchet down.
4. Run both guard verification commands:
   ```bash
   node --test scripts/guards/guards.test.mjs
   node scripts/guards/run-all.mjs
   ```
5. Only if the lesson requires judgment/workflow (not static AST detection), append a crisp rule to the matching `.agents/skills/*/SKILL.md`.
