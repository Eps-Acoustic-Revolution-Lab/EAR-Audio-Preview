import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkBinaryIpc } from "./check-binary-ipc.mjs";
import { checkFileLines } from "./check-file-lines.mjs";
import { checkLayerBoundaries } from "./check-layer-boundaries.mjs";
import { checkLoopDepth } from "./check-loop-depth.mjs";
import { checkPerfAntipatterns } from "./check-perf-antipatterns.mjs";
import { checkZeroComments } from "./check-zero-comments.mjs";
import { runAllGuards } from "./run-all.mjs";
import { loadTsParser, resolveRepoRoot } from "./shared.mjs";

const repoRoot = resolveRepoRoot(import.meta.url);
const tsParser = loadTsParser(repoRoot);

function withTempWorkspace(files, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ear-guards-"));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const full = path.join(tmpDir, relPath);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, "utf8");
    }
    return fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test("check-file-lines rejects >1000 lines, accepts <=1000 lines, and enforces ratchet-down only", () => {
  const bigFile = Array.from({ length: 1005 }, (_, i) => `export const v${i} = ${i};`).join("\n");
  const okFile = "export const ok = 1;\n";
  withTempWorkspace(
    {
      "src/big.ts": bigFile,
      "src/ok.ts": okFile,
    },
    (tmpDir) => {
      const failRes = checkFileLines({ repoRoot: tmpDir, ratchet: {} });
      assert.equal(failRes.ok, false);
      assert.equal(failRes.violations.length, 1);
      assert.equal(failRes.violations[0].file, "src/big.ts");

      const passRes = checkFileLines({
        repoRoot: tmpDir,
        files: ["src/ok.ts"],
        ratchet: {},
      });
      assert.equal(passRes.ok, true);

      const ratchetedPass = checkFileLines({
        repoRoot: tmpDir,
        ratchet: { "src/big.ts": 1005 },
      });
      assert.equal(ratchetedPass.ok, true);

      const ratchetedShrunk = checkFileLines({
        repoRoot: tmpDir,
        ratchet: { "src/big.ts": 1020 },
      });
      assert.equal(ratchetedShrunk.ok, true);
      assert.equal(ratchetedShrunk.shrunk.length, 1);

      const ratchetedGrew = checkFileLines({
        repoRoot: tmpDir,
        ratchet: { "src/big.ts": 1004 },
      });
      assert.equal(ratchetedGrew.ok, false);
    },
  );
});

test("check-loop-depth rejects depth 4 and accepts depth <= 3", () => {
  const badLoop = [
    "export function bad(n: number): number {",
    "  let s = 0;",
    "  for (let a = 0; a < n; a++) {",
    "    for (let b = 0; b < n; b++) {",
    "      for (let c = 0; c < n; c++) {",
    "        for (let d = 0; d < n; d++) {",
    "          s += a + b + c + d;",
    "        }",
    "      }",
    "    }",
    "  }",
    "  return s;",
    "}",
  ].join("\n");
  const goodLoop = [
    "export function good(n: number): number {",
    "  let s = 0;",
    "  for (let a = 0; a < n; a++) {",
    "    for (let b = 0; b < n; b++) {",
    "      for (let c = 0; c < n; c++) {",
    "        s += a + b + c;",
    "      }",
    "    }",
    "  }",
    "  return s;",
    "}",
  ].join("\n");

  withTempWorkspace(
    {
      "src/bad.ts": badLoop,
      "src/good.ts": goodLoop,
    },
    (tmpDir) => {
      const badRes = checkLoopDepth({
        repoRoot: tmpDir,
        tsParser,
        files: ["src/bad.ts"],
        ratchet: {},
      });
      assert.equal(badRes.ok, false);
      assert.equal(badRes.violations[0].rule, "max-loop-depth");

      const goodRes = checkLoopDepth({
        repoRoot: tmpDir,
        tsParser,
        files: ["src/good.ts"],
        ratchet: {},
      });
      assert.equal(goodRes.ok, true);
    },
  );
});

test("check-zero-comments rejects line/block comments, accepts URLs in strings, and enforces ratchet", () => {
  const withComment = `export const x = 1;\n${String.fromCharCode(47, 47)} forbidden comment\n`;
  const withBlockComment = `export const y = ${String.fromCharCode(47, 42)} block ${String.fromCharCode(42, 47)} 2;\n`;
  const cleanWithUrl = 'export const url = "https://example.com/a//b/*c*/";\n';

  withTempWorkspace(
    {
      "src/line.ts": withComment,
      "src/block.ts": withBlockComment,
      "src/clean.ts": cleanWithUrl,
    },
    (tmpDir) => {
      const failLine = checkZeroComments({
        repoRoot: tmpDir,
        tsParser,
        files: ["src/line.ts"],
        ratchet: {},
      });
      assert.equal(failLine.ok, false);
      assert.equal(failLine.violations[0].rule, "zero-comments");

      const failBlock = checkZeroComments({
        repoRoot: tmpDir,
        tsParser,
        files: ["src/block.ts"],
        ratchet: {},
      });
      assert.equal(failBlock.ok, false);

      const passClean = checkZeroComments({
        repoRoot: tmpDir,
        tsParser,
        files: ["src/clean.ts"],
        ratchet: {},
      });
      assert.equal(passClean.ok, true);

      const passRatchet = checkZeroComments({
        repoRoot: tmpDir,
        tsParser,
        files: ["src/line.ts"],
        ratchet: { "src/line.ts": 1 },
      });
      assert.equal(passRatchet.ok, true);
    },
  );
});

test("check-perf-antipatterns rejects all 5 offline perf traps and accepts clean optimized equivalents", () => {
  const badTypedArrayFrom =
    "export function scale(ch: Float32Array, g: number) { return Float32Array.from(ch, (v) => v * g); }\n";
  const goodTypedArrayLoop = [
    "export function scale(ch: Float32Array, g: number) {",
    "  const out = new Float32Array(ch.length);",
    "  for (let i = 0; i < ch.length; i++) { out[i] = ch[i] * g; }",
    "  return out;",
    "}",
  ].join("\n");

  const badDoubleCopy =
    "export function sliceChunk(buf: Uint8Array, s: number, e: number) { return new Uint8Array(buf.slice(s, e)).buffer; }\n";
  const badNodeBufferSlice =
    "export function sliceChunk(buf: Uint8Array, s: number, e: number) { return buf.slice(s, e).buffer; }\n";
  const goodSingleCopy =
    "export function sliceChunk(buf: Uint8Array, s: number, e: number) { return new Uint8Array(buf.subarray(s, e)).buffer; }\n";

  const badPowLoop =
    "export function decode(b: Uint8Array) { let v = 0; for (let i = 0; i < 4; i++) { v += b[i] * 2 ** (i * 8); } return v; }\n";
  const goodShiftLoop =
    "export function decode(b: Uint8Array) { let v = 0; for (let i = 0; i < 4; i++) { v |= b[i] << (i * 8); } return v; }\n";

  const badYieldLoop = [
    "export async function run(n: number) {",
    "  for (let i = 0; i < n; i++) {",
    "    await new Promise<void>((r) => setTimeout(r, 0));",
    "  }",
    "}",
  ].join("\n");
  const goodBudgetedYield = [
    "export async function run(n: number) {",
    "  let last = performance.now();",
    "  for (let i = 0; i < n; i++) {",
    "    if (performance.now() - last >= 12) {",
    "      await new Promise<void>((r) => setTimeout(r, 0));",
    "      last = performance.now();",
    "    }",
    "  }",
    "}",
  ].join("\n");

  const badEssentiaLoop = [
    "export function stft(essentia: any, frames: Float32Array[]) {",
    "  for (const frame of frames) {",
    "    const v = essentia.arrayToVector(frame);",
    "    essentia.Windowing(v, false, frame.length, 'hann');",
    "  }",
    "}",
  ].join("\n");
  const goodWindowMul = [
    "export function stft(win: Float32Array, frame: Float32Array, out: Float32Array) {",
    "  for (let i = 0; i < frame.length; i++) { out[i] = frame[i] * win[i]; }",
    "}",
  ].join("\n");

  withTempWorkspace(
    {
      "src/bad-from.ts": badTypedArrayFrom,
      "src/good-from.ts": goodTypedArrayLoop,
      "src/bad-copy.ts": badDoubleCopy,
      "src/extensionHost/bad-node-slice.ts": badNodeBufferSlice,
      "src/extensionHost/good-copy.ts": goodSingleCopy,
      "src/good-copy.ts": goodSingleCopy,
      "src/bad-pow.ts": badPowLoop,
      "src/good-pow.ts": goodShiftLoop,
      "src/bad-yield.ts": badYieldLoop,
      "src/good-yield.ts": goodBudgetedYield,
      "src/bad-essentia.ts": badEssentiaLoop,
      "src/good-essentia.ts": goodWindowMul,
    },
    (tmpDir) => {
      const pairs = [
        ["src/bad-from.ts", "src/good-from.ts", "typed-array-from"],
        ["src/bad-copy.ts", "src/good-copy.ts", "uint8-double-copy"],
        [
          "src/extensionHost/bad-node-slice.ts",
          "src/extensionHost/good-copy.ts",
          "node-buffer-slice-buffer",
        ],
        ["src/bad-pow.ts", "src/good-pow.ts", "pow2-in-loop"],
        ["src/bad-yield.ts", "src/good-yield.ts", "unbudgeted-settimeout-zero"],
        ["src/bad-essentia.ts", "src/good-essentia.ts", "essentia-per-frame"],
      ];
      for (const [badFile, goodFile, expectedRule] of pairs) {
        const badRes = checkPerfAntipatterns({
          repoRoot: tmpDir,
          tsParser,
          files: [badFile],
          ratchet: {},
        });
        assert.equal(badRes.ok, false, `expected ${badFile} to fail ${expectedRule}`);
        assert.equal(badRes.violations[0].rule, expectedRule);

        const goodRes = checkPerfAntipatterns({
          repoRoot: tmpDir,
          tsParser,
          files: [goodFile],
          ratchet: {},
        });
        assert.equal(goodRes.ok, true, `expected ${goodFile} to pass`);
      }
    },
  );
});

test("check-layer-boundaries rejects all 4 cross-layer leaks and Remote SSH playback violations", () => {
  withTempWorkspace(
    {
      "src/webview/utils/badUtil.ts":
        'import { Foo } from "../components/player/player";\nexport const x = Foo;\n',
      "src/webview/components/badComp.ts":
        'import { createPcmSource } from "../../sdk/core";\nexport const x = createPcmSource;\n',
      "src/webview/comparison/badCmp.ts":
        'import { limit } from "../../comparison/limits";\nexport const x = limit;\n',
      "src/webview/services/badSvc.ts":
        'import { cfg } from "../../config";\nexport const x = cfg;\n',
      "src/extensionHost/badHostAudio.ts":
        "export function play() { return new AudioContext(); }\n",
      "src/webview/services/badNodeImport.ts":
        'import fs from "node:fs";\nexport const f = fs;\n',
      "rust/crates/ear-bad/Cargo.toml":
        '[package]\nname = "ear-bad"\n[dependencies]\ncpal = "0.15"\n',
      "src/webview/utils/goodUtil.ts":
        'import { clamp } from "../../shared/math";\nexport const x = clamp;\n',
      "src/extensionHost/goodHost.ts":
        'import * as vscode from "vscode";\nexport const v = vscode;\n',
      "rust/crates/ear-good/Cargo.toml":
        '[package]\nname = "ear-good"\n[dependencies]\nrealfft = "3.4"\n',
    },
    (tmpDir) => {
      const badCases = [
        ["src/webview/utils/badUtil.ts", "layer-webview-utils-to-components"],
        ["src/webview/components/badComp.ts", "layer-sdk-components-cycle"],
        ["src/webview/comparison/badCmp.ts", "layer-webview-comparison-to-host"],
        ["src/webview/services/badSvc.ts", "layer-webview-services-to-root"],
        ["src/extensionHost/badHostAudio.ts", "remote-ssh-host-no-audio-playback"],
        ["src/webview/services/badNodeImport.ts", "remote-ssh-webview-no-host-runtime"],
      ];
      for (const [file, rule] of badCases) {
        const res = checkLayerBoundaries({
          repoRoot: tmpDir,
          tsParser,
          files: [file],
          ratchet: {},
          skipRust: true,
        });
        assert.equal(res.ok, false, `expected ${file} to fail ${rule}`);
        assert.equal(res.violations[0].rule, rule);
      }

      const rustFail = checkLayerBoundaries({
        repoRoot: tmpDir,
        tsParser,
        files: [],
        ratchet: {},
      });
      assert.equal(rustFail.ok, false);
      assert.equal(rustFail.violations[0].rule, "remote-ssh-rust-no-audio-device");

      const cleanRes = checkLayerBoundaries({
        repoRoot: tmpDir,
        tsParser,
        files: ["src/webview/utils/goodUtil.ts", "src/extensionHost/goodHost.ts"],
        ratchet: {},
        skipRust: true,
      });
      assert.equal(cleanRes.ok, true);
    },
  );
});

test("check-binary-ipc rejects JSON float arrays, unsafe buffer views, static child_process, shell/sync spawns, and missing unref while accepting clean EARB IPC", () => {
  const badJsonFloatArray = [
    "export function encodeReq(pcm: Float32Array) {",
    "  return JSON.stringify({ op: 'stft', pcm: Array.from(pcm) });",
    "}",
  ].join("\n");
  const badSpreadPcm = [
    "export function encodeReq(pcm: Float32Array) {",
    "  return { pcm: [...pcm] };",
    "}",
  ].join("\n");
  const badBufferFromView = [
    "export function toBytes(pcm: Float32Array) {",
    "  return Buffer.from(pcm.buffer);",
    "}",
  ].join("\n");
  const badFloatViewFromBuf = [
    "export function toFloats(buf: Buffer) {",
    "  return new Float32Array(buf.buffer);",
    "}",
  ].join("\n");
  const badStaticChildProcess = [
    "import { spawn } from 'child_process';",
    "export function start(bin: string) {",
    "  const child = spawn(bin, []);",
    "  child.unref();",
    "  return child;",
    "}",
  ].join("\n");
  const badShellSpawn = [
    "export function start(cp: any, bin: string) {",
    "  return cp.spawn(bin, [], { shell: true });",
    "}",
  ].join("\n");
  const badSyncSpawn = [
    "export function probe(cp: any, bin: string) {",
    "  return cp.spawnSync(bin, ['--version']);",
    "}",
  ].join("\n");
  const badMissingUnref = [
    "export function start(cp: any, bin: string) {",
    "  return cp.spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'] });",
    "}",
  ].join("\n");
  const goodBinaryIpc = [
    "import type * as ChildProcessModule from 'child_process';",
    "const IS_LE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;",
    "export function start(cp: typeof ChildProcessModule, bin: string) {",
    "  const child = cp.spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'] });",
    "  child.unref?.();",
    "  return child;",
    "}",
    "export function encodeEarb(pcm: Float32Array, pending: Map<number, string>) {",
    "  const active = Array.from(pending.values());",
    "  const header = new Uint8Array(24);",
    "  const view = new DataView(header.buffer);",
    "  view.setUint32(0, IS_LE ? 1 : 0, true);",
    "  const meta = JSON.stringify({ activeCount: active.length, byteLength: pcm.byteLength });",
    "  const payload = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);",
    "  return { header, meta, payload };",
    "}",
    "export function decodeFloats(buf: Buffer, byteOffset: number, count: number) {",
    "  return new Float32Array(new Uint8Array(buf.subarray(byteOffset, byteOffset + count * 4)).buffer);",
    "}",
  ].join("\n");

  withTempWorkspace(
    {
      "src/extensionHost/rustEngineClient.ts": badJsonFloatArray,
      "src/extensionHost/rustEngineSpread.ts": badSpreadPcm,
      "src/extensionHost/badBufferFrom.ts": badBufferFromView,
      "src/extensionHost/badFloatView.ts": badFloatViewFromBuf,
      "src/extensionHost/badStaticCp.ts": badStaticChildProcess,
      "src/extensionHost/badShell.ts": badShellSpawn,
      "src/extensionHost/badSync.ts": badSyncSpawn,
      "src/extensionHost/rustEngineNoUnref.ts": badMissingUnref,
      "src/extensionHost/goodRustEngineClient.ts": goodBinaryIpc,
    },
    (tmpDir) => {
      const badCases = [
        ["src/extensionHost/rustEngineClient.ts", "binary-ipc-no-json-float-array"],
        ["src/extensionHost/rustEngineSpread.ts", "binary-ipc-no-json-float-array"],
        ["src/extensionHost/badBufferFrom.ts", "binary-ipc-unsafe-buffer-view"],
        ["src/extensionHost/badFloatView.ts", "binary-ipc-unsafe-buffer-view"],
        ["src/extensionHost/badStaticCp.ts", "sidecar-no-static-child-process"],
        ["src/extensionHost/badShell.ts", "sidecar-no-shell-spawn"],
        ["src/extensionHost/badSync.ts", "sidecar-no-sync-process"],
        ["src/extensionHost/rustEngineNoUnref.ts", "sidecar-missing-unref-lifecycle"],
      ];
      for (const [file, expectedRule] of badCases) {
        const res = checkBinaryIpc({
          repoRoot: tmpDir,
          tsParser,
          files: [file],
        });
        assert.equal(res.ok, false, `expected ${file} to fail ${expectedRule}`);
        assert.equal(res.violations[0].rule, expectedRule);
      }

      const goodRes = checkBinaryIpc({
        repoRoot: tmpDir,
        tsParser,
        files: ["src/extensionHost/goodRustEngineClient.ts"],
      });
      assert.equal(goodRes.ok, true, JSON.stringify(goodRes.violations));
    },
  );
});

test("all scripts/guards files pass strict 0-comment, <=1000 lines, <=3 loop depth, 0 perf antipatterns", () => {
  const lineRes = checkFileLines({
    repoRoot,
    targets: ["scripts/guards"],
    ratchet: {},
  });
  assert.equal(lineRes.ok, true, JSON.stringify(lineRes.violations));

  const loopRes = checkLoopDepth({
    repoRoot,
    tsParser,
    targets: ["scripts/guards"],
    ratchet: {},
  });
  assert.equal(loopRes.ok, true, JSON.stringify(loopRes.violations));

  const commentRes = checkZeroComments({
    repoRoot,
    tsParser,
    targets: ["scripts/guards"],
    ratchet: {},
  });
  assert.equal(commentRes.ok, true, JSON.stringify(commentRes.violations));

  const perfRes = checkPerfAntipatterns({
    repoRoot,
    tsParser,
    targets: ["scripts/guards"],
    includeTests: true,
    ratchet: {},
  });
  assert.equal(perfRes.ok, true, JSON.stringify(perfRes.violations));
});

test("run-all passes cleanly against repository baseline", () => {
  const summary = runAllGuards({ repoRoot, tsParser });
  assert.equal(summary.ok, true, JSON.stringify(summary.results.filter((r) => !r.ok), null, 2));
  assert.equal(summary.totalViolations, 0);
});
