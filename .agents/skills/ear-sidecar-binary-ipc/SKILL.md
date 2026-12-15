---
name: ear-sidecar-binary-ipc
description: Design, implement, and debug the EARB binary stdio IPC protocol and persistent Rust `ear-engine` sidecar lifecycle between the VS Code Extension Host (Node/Web) and Rust backend in EAR-Audio-Preview. Use when modifying `rustEngineClient.ts`, `rustEngineProtocol.ts`, `rustEngineRuntime.ts`, `ear-protocol`, or `ear-engine`, debugging webworker bundle builds, fixing sidecar hangs/crashes, or adding binary IPC operations.
---

# EAR Sidecar Binary IPC

Standard architecture, wire contract, and battle-tested footgun rules for the persistent Rust `ear-engine` stdio sidecar in EAR-Audio-Preview.

## Wire Protocol: EARB v1 Binary Envelope

Every frame on stdin/stdout uses a **24-byte LE header** followed by a binary-payload envelope:

```
[24B EARB Header][4B meta_len: u32 LE][meta_json: UTF-8][binary_payload: raw LE f32/u8]
```

- **Header (`24B`, LE)**: `magic="EARB"` (`0..4`), `version=1` (`4..6`), `kind: u16` (`6..8`), `flags: u32` (`8..12`), `job_id: u64` (`12..20`), `payload_len: u32` (`20..24`, equals `4 + meta_len + binary_payload.len()`).
- **Zero JSON float arrays**: Heavy PCM inputs (`pcm`, `left`, `right`, `channels`) and outputs (`db_values`, `f0_hz`, `f0_confidence`, `onset_strength`, `chroma`, `melody_hz`, `melody_confidence`, `wav_bytes`, comparison `db`/`rho`/`values`) MUST travel in `binary_payload`, referenced from `meta_json` via `BinarySlice { byte_offset, byte_len }`.
- **256 MiB frame cap & direct streaming write**: A 180s @ 48 kHz STFT (`W=4096, H=1024`) produces `69.1 MB`, which exceeds a 64 MiB cap. Keep `MAX_FRAME_PAYLOAD_BYTES = 256 MiB` and stream `[24B header][4B meta_len][meta_json][binary]` directly to stdout without cloning `binary_payload` into a second `Vec`.

## Non-Negotiable Implementation Rules

### 1. VS Code Web Extension (`target: "webworker"`) Compatibility
- `webpack.config.js`'s `webExtensionConfig` stubs `fs`/`https` to `false` but does **not** stub `child_process`. Any static `import "child_process"` or `require("child_process")` inside `src/extensionHost/**` breaks `dist/web/extension.js`!
- Avoid `declare const __non_webpack_require__` (trips `@typescript-eslint/naming-convention`, which cannot be suppressed under `check-zero-comments`).
- **Approved pattern**: use `import type * as ChildProcessModule from "child_process"`, gate on `process.versions?.node`, and load Node builtins via `process.getBuiltinModule` / `module["require"]` (`src/extensionHost/rustEngineRuntime.ts`). Always verify `npm run webpack` builds both `dist/extension.js` and `dist/web/extension.js`.

### 2. Sidecar Handle Lifecycle (Zero Hanging OR Prematurely Exiting Processes)
- **TS side**: Keep a single lazy-spawned persistent child per Extension Host. Call `.ref()` on `child`, `stdin`, `stdout`, `stderr` while `pending.size > 0 || disposing` and `.unref()` when idle, paired with a `process.once("exit", ...)` hook and `deactivate()` disposal. Otherwise Jest workers and CLI benchmarks hang on exit!
- **CRITICAL `dispose()` premature-exit trap**: Never leave BOTH `child` AND the `waitForExitOrKill` timeout `.unref()`'d during `await dispose()`. Once `pending.size` drops to `0`, Node sees zero ref'd handles and silently terminates with exit code `0` **mid-`await`**, skipping cleanup and all caller code after `await disposeRustEngineClient()`! Keep `child` (or the shutdown timer) `.ref()`'d while `disposing === true` until shutdown completes, and cover it with a subprocess regression test printing a sentinel after `await disposeRustEngineClient()`.
- **Never** spawn with `shell: true` (killing `/bin/sh` orphans `ear-engine`) and **never** use `spawnSync`/`execSync`/`execFileSync` in Extension Host code.
- **Crash recovery**: On unexpected child exit (e.g., `SIGKILL`), reject only in-flight requests cleanly, clear the process handle, and auto-respawn on the next request behind a bounded crash-loop circuit breaker.
- **Clean fallback**: Only fall back to legacy Essentia on `RustEngineUnavailableError` (missing binary, `vscode.dev` webworker, or `EAR_ENGINE_DISABLE=1`). Never silently swallow malformed-input or computation errors when Rust is active.

### 3. Non-Blocking Cancellation & Error Hardening in Rust
- **Never** read stdin synchronously after compute dispatch: long jobs block `CancelJob` and leave `CancellationToken` maps growing unbounded.
- Use a dedicated `thread::scope` stdin reader thread that intercepts `CancelJob` inline, flips the target `CancellationToken`, and prunes completed job tokens.
- Harden every handler against empty, 1-sample, all-zero, `NaN`/`Inf`, or `sample_rate == 0` inputs: always return a typed `Error` response and keep the sidecar alive for subsequent requests.

### 4. Node `Buffer` View & Alignment Safety
- Never write `Buffer.from(pcm.buffer)` or `new Float32Array(buf.buffer)`: Node `Buffer` slab pools and `subarray()` views have non-zero `byteOffset`, and `4 + meta_len` is frequently not 4-byte aligned.
- **Outbound write**: `Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)` (zero-copy).
- **Inbound decode**: `new Uint8Array(payload.subarray(start, end)).buffer` (single-copy, guaranteed 0-offset & 4-byte aligned for `new Float32Array(...)`).

### 5. IPC Payload Sizing & Sidecar RSS High-Water-Mark
- **Slice bounded windows BEFORE stdio transfer**: Never ship a multi-second `NativeAudioWindow` (`3.8–11.5 MB`) over EARB stdio for a single 50 ms live FFT frame (benchmarked `0.21x` vs in-process JS on 30s stereo even while `cmp_stft_30s` is `113.39x` faster). Slice `[first, first + count]` on the Node side (`subarray`) and adjust `origin` before writing to the pipe.
- **Sidecar RSS high-water-mark on long tracks**: Steady-state `ear-engine` RSS is `~8.4–8.8 MB`, but a single 180s full-matrix STFT (`69 MB` output + `34.6 MB` input) causes the OS allocator (notably macOS) to retain `~290 MB` high-water-mark RSS for the rest of the sidecar lifetime. Prefer tiled/chunked streaming responses or an idle sidecar recycle threshold after very large whole-matrix jobs.

## Mechanical Verification Checklist

All TypeScript rules above are enforced mechanically by `scripts/guards/check-binary-ipc.mjs` and `scripts/guards/check-layer-boundaries.mjs`:

```bash
node scripts/guards/check-binary-ipc.mjs
node --test scripts/guards/guards.test.mjs
node scripts/guards/run-all.mjs
npm run webpack
```
