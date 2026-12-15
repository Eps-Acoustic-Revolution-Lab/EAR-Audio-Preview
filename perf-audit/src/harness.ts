import { performance } from "perf_hooks";
import type { BenchCase, BenchMetrics } from "./types";

declare const global: { gc?: () => void };

function runGc(): boolean {
  if (typeof global.gc === "function") {
    global.gc();
    return true;
  }
  return false;
}

export async function executeBenchCase(
  bench: BenchCase,
  quick: boolean,
): Promise<BenchMetrics> {
  if (bench.setup) {
    await bench.setup();
  }
  const warmup = quick ? Math.min(bench.warmup, 2) : bench.warmup;
  const samples = quick ? (bench.quickSamples ?? Math.min(bench.samples, 3)) : bench.samples;

  for (let i = 0; i < warmup; i++) {
    await bench.fn();
  }

  const gcAvailable = runGc();
  const memBefore = process.memoryUsage();
  const times = new Float64Array(samples);
  let heapPeak = memBefore.heapUsed;
  let lastExtra: Record<string, number | string> | undefined;

  for (let i = 0; i < samples; i++) {
    const t0 = performance.now();
    const res = await bench.fn();
    times[i] = performance.now() - t0;
    const h = process.memoryUsage().heapUsed;
    if (h > heapPeak) {
      heapPeak = h;
    }
    if (res && typeof res === "object") {
      lastExtra = res;
    }
  }

  const memAfter = process.memoryUsage();
  if (bench.teardown) {
    await bench.teardown();
  }

  const sorted = Array.from(times).sort((a, b) => a - b);
  let sum = 0;
  for (let i = 0; i < sorted.length; i++) {
    sum += sorted[i];
  }
  const mean = sum / sorted.length;
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  const minMs = sorted[0];
  const maxMs = sorted[sorted.length - 1];
  const allocKbPerOp = gcAvailable
    ? Number((Math.max(0, memAfter.heapUsed - memBefore.heapUsed) / 1024 / samples).toFixed(2))
    : -1;

  return {
    id: bench.id,
    suite: bench.suite,
    samples,
    warmup,
    meanMs: Number(mean.toFixed(4)),
    p95Ms: Number(p95.toFixed(4)),
    minMs: Number(minMs.toFixed(4)),
    maxMs: Number(maxMs.toFixed(4)),
    opsPerSec: mean > 0 ? Number((1000 / mean).toFixed(2)) : 0,
    allocKbPerOp,
    heapPeakMb: Number((heapPeak / (1024 * 1024)).toFixed(2)),
    rssBeforeMb: Number((memBefore.rss / (1024 * 1024)).toFixed(2)),
    rssAfterMb: Number((memAfter.rss / (1024 * 1024)).toFixed(2)),
    rssDeltaMb: Number(((memAfter.rss - memBefore.rss) / (1024 * 1024)).toFixed(2)),
    ...(lastExtra ? { extra: lastExtra } : {}),
  };
}
