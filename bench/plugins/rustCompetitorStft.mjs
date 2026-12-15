import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const nodeRequire = createRequire(path.join(ROOT, "package.json"));
const UPSTREAM_COMMIT = "3edd1bc0761d026a2f24d96055ee7430365ba2aa";
const UPSTREAM_HASH =
  "b1fbe49de3892488a888c6b8803fb4640082aaa5491e238f0b89053aa2771009";
const SAMPLE_RATE = 48000;
const WINDOW_SIZE = 1024;
const HOP_SIZE = 80;
const SEED = 19;
const SIGNAL_SCALE = 0.8;
const WARMUP_RUNS = 2;
const SAMPLE_RUNS = 10;
const DURATIONS_SEC = [3, 30, 60];

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateSeededSignal(sampleCount, seed, scale) {
  const rng = mulberry32(seed);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = (rng() * 2 - 1) * scale;
  }
  return out;
}

function createTsLoader() {
  const cache = new Map();
  function loadModule(filename, overrideCode) {
    const cacheKey = overrideCode ? `${filename}::override` : filename;
    if (cache.has(cacheKey)) {
      return cache.get(cacheKey).exports;
    }
    const code = overrideCode ?? fs.readFileSync(filename, "utf8");
    const mod = { exports: {}, require: null };
    cache.set(cacheKey, mod);
    const localRequire = (specifier) => {
      if (specifier.startsWith(".")) {
        const tsCandidate = path.resolve(path.dirname(filename), `${specifier}.ts`);
        if (fs.existsSync(tsCandidate)) {
          return loadModule(tsCandidate);
        }
        const indexCandidate = path.resolve(
          path.dirname(filename),
          specifier,
          "index.ts",
        );
        if (fs.existsSync(indexCandidate)) {
          return loadModule(indexCandidate);
        }
      }
      return nodeRequire(specifier);
    };
    mod.require = localRequire;
    const transpiled = ts.transpileModule(code, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        esModuleInterop: true,
      },
    }).outputText;
    const runner = new Function(
      "require",
      "module",
      "exports",
      "__filename",
      "__dirname",
      transpiled,
    );
    runner(
      localRequire,
      mod,
      mod.exports,
      filename,
      path.dirname(filename),
    );
    return mod.exports;
  }
  return loadModule;
}

function makeFakeAudioBuffer(audio, durationSec) {
  return {
    sampleRate: SAMPLE_RATE,
    numberOfChannels: 1,
    duration: durationSec,
    length: audio.length,
    getChannelData: () => audio,
  };
}

function makeOouraSettings(durationSec) {
  return {
    waveformVerticalScale: 1,
    spectrogramVerticalScale: 1,
    windowSize: WINDOW_SIZE,
    hopSize: HOP_SIZE,
    minFrequency: 0,
    maxFrequency: SAMPLE_RATE / 2,
    minTime: 0,
    maxTime: durationSec,
    minAmplitude: -1,
    maxAmplitude: 1,
    spectrogramAmplitudeRange: -90,
    spectrogramAmplitudeLow: -90,
    spectrogramAmplitudeHigh: 0,
    frequencyScale: 0,
    frequencyScaleHybridRatio: 0.5,
    melFilterNum: 40,
    windowType: 0,
    fftBackend: 0,
  };
}

function summarizeTimes(times, durationSec, heapDeltaBytes, canGc) {
  const sorted = [...times].sort((a, b) => a - b);
  const meanMs = sorted.reduce((acc, v) => acc + v, 0) / sorted.length;
  const medianMs = sorted[Math.floor(sorted.length / 2)];
  const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  const minMs = sorted[0];
  const maxMs = sorted[sorted.length - 1];
  return {
    samples: sorted.length,
    meanMs: Number(meanMs.toFixed(4)),
    medianMs: Number(medianMs.toFixed(4)),
    p95Ms: Number(p95Ms.toFixed(4)),
    minMs: Number(minMs.toFixed(4)),
    maxMs: Number(maxMs.toFixed(4)),
    opsPerSec: Number((1000 / meanMs).toFixed(2)),
    realtimeFactor: Number(((durationSec * 1000) / medianMs).toFixed(2)),
    allocKbPerOp: canGc
      ? Number(Math.max(0, heapDeltaBytes / 1024 / sorted.length).toFixed(1))
      : -1,
    trialsMs: times.map((v) => Number(v.toFixed(4))),
  };
}

async function measureAsyncCase(warmup, samples, durationSec, fn) {
  for (let i = 0; i < warmup; i++) {
    await fn();
  }
  const canGc = typeof global.gc === "function";
  if (canGc) {
    global.gc();
  }
  const heap0 = process.memoryUsage().heapUsed;
  const times = [];
  for (let i = 0; i < samples; i++) {
    const t0 = performance.now();
    await fn();
    times.push(performance.now() - t0);
  }
  const heap1 = process.memoryUsage().heapUsed;
  return summarizeTimes(times, durationSec, heap1 - heap0, canGc);
}

function compareSpectrograms(upstreamGrid, earJsGrid, rustWire) {
  const frameCount = earJsGrid.length;
  const binCount = earJsGrid[0].length;
  assert.equal(upstreamGrid.length, frameCount);
  assert.equal(rustWire.frameCount, frameCount);
  assert.equal(rustWire.binCount, binCount);
  const rustDb = new Float32Array(rustWire.dbValues);
  assert.equal(rustDb.length, frameCount * binCount);

  let upstreamNonfinite = 0;
  let earJsNonfinite = 0;
  let earRustNonfinite = 0;
  let upstreamVsEarJsFinitePairs = 0;
  let upstreamVsEarJsIdentical = 0;
  const upstreamBadFrames = [];
  const absDiffs = [];
  let maxAbsDbDiff = 0;
  let clippedFloorPairs = 0;

  for (let f = 0; f < frameCount; f++) {
    const uRow = upstreamGrid[f];
    const eRow = earJsGrid[f];
    const rowOffset = f * binCount;
    let frameHasBadUpstream = false;
    for (let b = 0; b < binCount; b++) {
      const uVal = uRow[b];
      const eVal = eRow[b];
      const rVal = rustDb[rowOffset + b];
      if (!Number.isFinite(uVal)) {
        upstreamNonfinite++;
        frameHasBadUpstream = true;
      }
      if (!Number.isFinite(eVal)) {
        earJsNonfinite++;
      }
      if (!Number.isFinite(rVal)) {
        earRustNonfinite++;
      }
      if (Number.isFinite(uVal) && Number.isFinite(eVal)) {
        upstreamVsEarJsFinitePairs++;
        if (Object.is(uVal, eVal)) {
          upstreamVsEarJsIdentical++;
        }
      }
      if (Number.isFinite(eVal) && Number.isFinite(rVal)) {
        if (eVal <= -160) {
          clippedFloorPairs++;
        } else {
          const diff = Math.abs(eVal - rVal);
          absDiffs.push(diff);
          if (diff > maxAbsDbDiff) {
            maxAbsDbDiff = diff;
          }
        }
      }
    }
    if (frameHasBadUpstream) {
      upstreamBadFrames.push(f);
    }
  }

  absDiffs.sort((a, b) => a - b);
  const medianAbsDbDiff =
    absDiffs.length > 0 ? absDiffs[Math.floor(absDiffs.length / 2)] : 0;
  const p95AbsDbDiff =
    absDiffs.length > 0
      ? absDiffs[Math.min(absDiffs.length - 1, Math.floor(absDiffs.length * 0.95))]
      : 0;

  return {
    frameCount,
    binCount,
    totalCells: frameCount * binCount,
    upstreamNonfinite,
    upstreamBadFrameCount: upstreamBadFrames.length,
    upstreamBadFramesSample: upstreamBadFrames.slice(0, 12),
    earJsNonfinite,
    earRustNonfinite,
    upstreamVsEarJsFinitePairs,
    upstreamVsEarJsIdentical,
    earRustVsEarJsComparedAboveFloor: absDiffs.length,
    earRustVsEarJsBelowFloorCount: clippedFloorPairs,
    earRustVsEarJsMaxAbsDbDiff: Number(maxAbsDbDiff.toFixed(6)),
    earRustVsEarJsMedianAbsDbDiff: Number(medianAbsDbDiff.toFixed(6)),
    earRustVsEarJsP95AbsDbDiff: Number(p95AbsDbDiff.toFixed(6)),
    parityNote:
      "ear-engine computes symmetric Hann in f32 with -160 dB floor (matching Essentia), while Ooura AnalyzeService computes periodic Hann in f64.",
  };
}

function compareRustToEssentia(essentiaWire, rustWire) {
  assert.equal(essentiaWire.frameCount, rustWire.frameCount);
  assert.equal(essentiaWire.binCount, rustWire.binCount);
  const eDb = new Float32Array(essentiaWire.dbValues);
  const rDb = new Float32Array(rustWire.dbValues);
  const diffs = [];
  let maxAbsDbDiff = 0;
  let essentiaNonfinite = 0;
  for (let i = 0; i < eDb.length; i++) {
    if (!Number.isFinite(eDb[i])) {
      essentiaNonfinite++;
      continue;
    }
    if (eDb[i] <= -160) {
      continue;
    }
    const diff = Math.abs(eDb[i] - rDb[i]);
    diffs.push(diff);
    if (diff > maxAbsDbDiff) {
      maxAbsDbDiff = diff;
    }
  }
  diffs.sort((a, b) => a - b);
  return {
    essentiaNonfinite,
    comparedAboveFloor: diffs.length,
    maxAbsDbDiff: Number(maxAbsDbDiff.toFixed(6)),
    medianAbsDbDiff: Number(
      (diffs.length > 0 ? diffs[Math.floor(diffs.length / 2)] : 0).toFixed(6),
    ),
    p95AbsDbDiff: Number(
      (diffs.length > 0
        ? diffs[Math.min(diffs.length - 1, Math.floor(diffs.length * 0.95))]
        : 0
      ).toFixed(6),
    ),
  };
}

async function runRustStftWithClient(client, protocol, pcm, durationSec) {
  const pcmBytes = protocol.float32ToLeBytes(pcm);
  const meta = protocol.buildWireRecord([
    ["op", "compute_stft"],
    ["pcm", protocol.makeBinarySliceWire(0, pcmBytes.byteLength)],
    ["sample_rate", SAMPLE_RATE],
    ["window_size", WINDOW_SIZE],
    ["window_type", "hann"],
    ["hop_size", HOP_SIZE],
    ["min_time", 0],
    ["max_time", durationSec],
  ]);
  const frame = await client.request(meta, [pcmBytes]);
  assert.equal(frame.meta.status, "stft_ready");
  const dbSlice = protocol.parseBinarySlice(frame.meta.db_values, "db_values");
  return {
    frameCount: Number(frame.meta.frame_count),
    binCount: Number(frame.meta.bin_count),
    dbValues: protocol.extractSliceArrayBuffer(frame.binaryPayload, dbSlice),
  };
}

async function main() {
  const rustBin =
    process.env.EAR_ENGINE_BIN ||
    path.join(ROOT, "rust/target/release/ear-engine");
  assert.ok(fs.existsSync(rustBin), `Missing Rust binary at ${rustBin}`);
  const rustBinStat = fs.statSync(rustBin);
  const rustBinHash = sha256(fs.readFileSync(rustBin));

  const upstreamPath = path.join(ROOT, "bench/.competitor-cache/analyzeService.ts");
  const upstreamSource = fs.readFileSync(upstreamPath, "utf8");
  assert.equal(sha256(upstreamSource), UPSTREAM_HASH);

  const earAnalyzePath = path.join(ROOT, "src/webview/services/analyzeService.ts");
  const earAnalyzeSource = fs.readFileSync(earAnalyzePath, "utf8");

  const loadTs = createTsLoader();
  const UpstreamAnalyzeService = loadTs(earAnalyzePath, upstreamSource).default;
  const EarAnalyzeService = loadTs(earAnalyzePath).default;
  const rustClientMod = loadTs(
    path.join(ROOT, "src/extensionHost/rustEngineClient.ts"),
  );
  const essentiaHostMod = loadTs(
    path.join(ROOT, "src/extensionHost/essentiaHost.ts"),
  );
  const stftEssentiaMod = loadTs(
    path.join(ROOT, "src/shared/stftEssentiaCompute.ts"),
  );

  const warmClient = new rustClientMod.RustEngineClient({ binaryPath: rustBin });
  const essentia = await essentiaHostMod.loadEssentiaInNode();
  assert.ok(essentia, "Expected Essentia.js to load in Node");

  const durations = [];

  try {
    for (const durationSec of DURATIONS_SEC) {
      const sampleCount = SAMPLE_RATE * durationSec;
      const audio = generateSeededSignal(sampleCount, SEED, SIGNAL_SCALE);
      const fakeBuffer = makeFakeAudioBuffer(audio, durationSec);
      const oouraSettings = makeOouraSettings(durationSec);
      const upstreamSvc = new UpstreamAnalyzeService(fakeBuffer);
      const earJsSvc = new EarAnalyzeService(fakeBuffer);

      const upstreamOut = upstreamSvc.getSpectrogram(0, oouraSettings);
      const earJsOut = earJsSvc.getSpectrogram(0, oouraSettings);
      const rustOut = await runRustStftWithClient(
        warmClient,
        rustClientMod,
        audio,
        durationSec,
      );
      const warmPid = warmClient.getPid();
      assert.ok(warmPid !== null, "Expected persistent ear-engine PID");

      const parity = compareSpectrograms(upstreamOut, earJsOut, rustOut);
      assert.equal(parity.earRustNonfinite, 0);
      assert.equal(parity.earJsNonfinite, 0);

      let essentiaParity = null;
      let essentiaLegacy = null;
      if (durationSec === 3) {
        const essentiaSettings = {
          windowSize: WINDOW_SIZE,
          windowType: "hann",
          hopSize: HOP_SIZE,
          minTime: 0,
          maxTime: durationSec,
          minFrequency: 0,
          maxFrequency: SAMPLE_RATE / 2,
        };
        const essentiaOut = await stftEssentiaMod.computeEssentiaStftSpectrogram(
          essentia,
          audio,
          SAMPLE_RATE,
          essentiaSettings,
        );
        essentiaParity = compareRustToEssentia(essentiaOut, rustOut);
        essentiaLegacy = await measureAsyncCase(
          WARMUP_RUNS,
          SAMPLE_RUNS,
          durationSec,
          async () => {
            await stftEssentiaMod.computeEssentiaStftSpectrogram(
              essentia,
              audio,
              SAMPLE_RATE,
              essentiaSettings,
            );
          },
        );
      }

      const upstreamMetrics = await measureAsyncCase(
        WARMUP_RUNS,
        SAMPLE_RUNS,
        durationSec,
        async () => {
          upstreamSvc.getSpectrogram(0, oouraSettings);
        },
      );

      const earJsMetrics = await measureAsyncCase(
        WARMUP_RUNS,
        SAMPLE_RUNS,
        durationSec,
        async () => {
          earJsSvc.getSpectrogram(0, oouraSettings);
        },
      );

      const earRustWarmMetrics = await measureAsyncCase(
        WARMUP_RUNS,
        SAMPLE_RUNS,
        durationSec,
        async () => {
          await runRustStftWithClient(
            warmClient,
            rustClientMod,
            audio,
            durationSec,
          );
        },
      );

      const earRustColdMetrics = await measureAsyncCase(
        0,
        SAMPLE_RUNS,
        durationSec,
        async () => {
          const coldClient = new rustClientMod.RustEngineClient({
            binaryPath: rustBin,
          });
          try {
            await runRustStftWithClient(
              coldClient,
              rustClientMod,
              audio,
              durationSec,
            );
          } finally {
            await coldClient.dispose();
          }
        },
      );

      const speedups = {
        earRustWarmVsUpstreamMean: Number(
          (upstreamMetrics.meanMs / earRustWarmMetrics.meanMs).toFixed(2),
        ),
        earRustWarmVsUpstreamMedian: Number(
          (upstreamMetrics.medianMs / earRustWarmMetrics.medianMs).toFixed(2),
        ),
        earRustWarmVsEarJsMean: Number(
          (earJsMetrics.meanMs / earRustWarmMetrics.meanMs).toFixed(2),
        ),
        earRustWarmVsEarJsMedian: Number(
          (earJsMetrics.medianMs / earRustWarmMetrics.medianMs).toFixed(2),
        ),
        earRustColdVsUpstreamMean: Number(
          (upstreamMetrics.meanMs / earRustColdMetrics.meanMs).toFixed(2),
        ),
        earJsVsUpstreamMean: Number(
          (upstreamMetrics.meanMs / earJsMetrics.meanMs).toFixed(2),
        ),
        earRustWarmVsLegacyEssentiaMean: essentiaLegacy
          ? Number((essentiaLegacy.meanMs / earRustWarmMetrics.meanMs).toFixed(2))
          : null,
      };

      durations.push({
        durationSec,
        sampleCount,
        frameCount: parity.frameCount,
        binCount: parity.binCount,
        rustWarmPid: warmPid,
        parity,
        essentiaParity,
        results: {
          upstreamAudioPreview260: upstreamMetrics,
          earJsOoura: earJsMetrics,
          earRustWarm: earRustWarmMetrics,
          earRustCold: earRustColdMetrics,
          earLegacyEssentia: essentiaLegacy,
        },
        speedups,
      });

      console.log(
        `${durationSec}s (${parity.frameCount}x${parity.binCount}): ` +
          `upstream=${upstreamMetrics.meanMs.toFixed(2)}ms, ` +
          `earJs=${earJsMetrics.meanMs.toFixed(2)}ms, ` +
          `earRustWarm=${earRustWarmMetrics.meanMs.toFixed(2)}ms (${speedups.earRustWarmVsUpstreamMean}x vs upstream, ${speedups.earRustWarmVsEarJsMean}x vs earJs), ` +
          `earRustCold=${earRustColdMetrics.meanMs.toFixed(2)}ms` +
          (essentiaLegacy
            ? `, earEssentia=${essentiaLegacy.meanMs.toFixed(2)}ms (${speedups.earRustWarmVsLegacyEssentiaMean}x)`
            : "") +
          ` | maxAbsDbDiff(vsJS)=${parity.earRustVsEarJsMaxAbsDbDiff}, median=${parity.earRustVsEarJsMedianAbsDbDiff}, rustNonfinite=${parity.earRustNonfinite}`,
      );

      upstreamSvc.dispose();
      earJsSvc.dispose();
    }
  } finally {
    await warmClient.dispose();
  }

  const headCommit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: ROOT,
    encoding: "utf8",
  }).trim();

  const report = {
    date: new Date().toISOString(),
    workload: {
      seed: SEED,
      signalScale: SIGNAL_SCALE,
      sampleRate: SAMPLE_RATE,
      channels: 1,
      windowType: "hann",
      windowSize: WINDOW_SIZE,
      hopSize: HOP_SIZE,
      warmupRuns: WARMUP_RUNS,
      sampleRuns: SAMPLE_RUNS,
      durationsSec: DURATIONS_SEC,
      historicalCaseMatch: "render.oouraSpectrogram.3s.w1024h80",
    },
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpu: os.cpus()[0].model,
      cpuCores: os.cpus().length,
      gcExposed: typeof global.gc === "function",
      oouraVersion: nodeRequire("ooura/package.json").version,
      essentiaVersion: nodeRequire("essentia.js/package.json").version,
    },
    provenance: {
      upstream: {
        repository: "https://github.com/sukumo28/vscode-audio-preview",
        version: "2.6.0",
        commit: UPSTREAM_COMMIT,
        sourceSha256: UPSTREAM_HASH,
      },
      ear: {
        version: nodeRequire("./package.json").version,
        head: headCommit,
        analyzeServiceSha256: sha256(earAnalyzeSource),
        rustBinaryPath: path.relative(ROOT, rustBin),
        rustBinaryBytes: rustBinStat.size,
        rustBinarySha256: rustBinHash,
      },
    },
    durations,
  };

  const saveIdx = process.argv.indexOf("--save");
  if (saveIdx >= 0 && process.argv[saveIdx + 1]) {
    const targetPath = path.resolve(ROOT, process.argv[saveIdx + 1]);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Saved ${path.relative(ROOT, targetPath)}`);
  }
}

await main();
