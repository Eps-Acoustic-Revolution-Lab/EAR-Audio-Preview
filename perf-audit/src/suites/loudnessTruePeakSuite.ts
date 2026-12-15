import type { BenchCase } from "../types";
import { syntheticMusicF32 } from "../generators";
import { getRealEbur128, type RealEbur128 } from "../loaders";
import { mergeSnapshots } from "../../../src/webview/services/loudnessService";
import AnalyzeService from "../../../src/webview/services/analyzeService";
import {
  dynamicLinearRange,
  dynamicLogHzRange,
} from "../../../src/webview/utils/timelineStripChart";
import type { LoudnessSnapshot } from "loudness-worklet";

export function buildLoudnessTruePeakSuite(): BenchCase[] {
  const cases: BenchCase[] = [];
  const sr = 48000;
  let ebu: RealEbur128 | null = null;

  const ensureEbu = async () => {
    if (!ebu) {
      ebu = await getRealEbur128();
    }
    return ebu;
  };

  const left60 = syntheticMusicF32(sr * 60, sr, 501);
  const right60 = syntheticMusicF32(sr * 60, sr, 502);
  const left300 = syntheticMusicF32(sr * 300, sr, 503);
  const right300 = syntheticMusicF32(sr * 300, sr, 504);

  cases.push({
    id: "loudness.ebur128.real.truePeakMono.60s",
    suite: "loudness",
    warmup: 1,
    samples: 5,
    quickSamples: 2,
    setup: async () => {
      await ensureEbu();
    },
    fn: async () => {
      const api = await ensureEbu();
      const db = api.truePeakMono(sr, left60);
      return { dbTp: Number(db.toFixed(3)) };
    },
  });

  cases.push({
    id: "loudness.ebur128.real.truePeakStereo.60s",
    suite: "loudness",
    warmup: 1,
    samples: 5,
    quickSamples: 2,
    setup: async () => {
      await ensureEbu();
    },
    fn: async () => {
      const api = await ensureEbu();
      const db = api.truePeakStereo(sr, left60, right60);
      return { dbTp: Number(db.toFixed(3)) };
    },
  });

  cases.push({
    id: "loudness.ebur128.real.redundantTriplePass.60s",
    suite: "loudness",
    warmup: 1,
    samples: 4,
    quickSamples: 2,
    setup: async () => {
      await ensureEbu();
    },
    fn: async () => {
      const api = await ensureEbu();
      const l = api.truePeakMono(sr, left60);
      const r = api.truePeakMono(sr, right60);
      const linked = api.truePeakStereo(sr, left60, right60);
      return { maxDbTp: Number(Math.max(l, r, linked).toFixed(3)) };
    },
  });

  cases.push({
    id: "loudness.ebur128.real.redundantTriplePass.300s",
    suite: "loudness",
    warmup: 0,
    samples: 2,
    quickSamples: 1,
    setup: async () => {
      await ensureEbu();
    },
    fn: async () => {
      const api = await ensureEbu();
      const l = api.truePeakMono(sr, left300);
      const r = api.truePeakMono(sr, right300);
      const linked = api.truePeakStereo(sr, left300, right300);
      return { maxDbTp: Number(Math.max(l, r, linked).toFixed(3)) };
    },
  });

  cases.push({
    id: "loudness.ebur128.real.hoverWindow16k.60frames",
    suite: "loudness",
    warmup: 1,
    samples: 5,
    quickSamples: 2,
    setup: async () => {
      await ensureEbu();
    },
    fn: async () => {
      const api = await ensureEbu();
      let acc = 0;
      const win = 16384;
      for (let f = 0; f < 60; f++) {
        const center = 20000 + f * 40000;
        const { rms, peak } = AnalyzeService.windowRmsPeak(left60, center, win);
        const { start, end } = AnalyzeService.windowBounds(left60.length, center, win);
        const lSlice = left60.subarray(start, end);
        const rSlice = right60.subarray(start, end);
        const l = api.truePeakMono(sr, lSlice);
        const r = api.truePeakMono(sr, rSlice);
        const linked = api.truePeakStereo(sr, lSlice, rSlice);
        acc += rms + peak + Math.max(l, r, linked);
      }
      return { frames: 60, checksum: Number(acc.toFixed(2)) };
    },
  });

  {
    const snapshots: LoudnessSnapshot[] = [];
    for (let i = 0; i < 3000; i++) {
      snapshots.push({
        currentTime: i * 0.1,
        currentMeasurements: [
          {
            momentaryLoudness: -24 + (i % 12),
            shortTermLoudness: -22 + (i % 8),
            integratedLoudness: -18.5,
            loudnessRange: 6.4,
            maximumTruePeakLevel: -1.5 + (i > 1500 ? 0.4 : 0),
          },
        ],
      } as unknown as LoudnessSnapshot);
    }
    cases.push({
      id: "loudness.mergeSnapshots.3000",
      suite: "loudness",
      warmup: 3,
      samples: 25,
      quickSamples: 6,
      fn: () => {
        const prof = mergeSnapshots(snapshots);
        return { points: prof.timeSec.length };
      },
    });
  }

  {
    const n = 7200;
    const times = new Float32Array(n);
    const f0 = new Float32Array(n);
    const flux = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      times[i] = i * 0.04;
      f0[i] = 120 + ((i * 73) % 1800);
      flux[i] = ((i * 37) % 1000) / 1000;
    }
    cases.push({
      id: "loudness.dynamicRangeSort.7200",
      suite: "loudness",
      warmup: 3,
      samples: 20,
      quickSamples: 5,
      fn: () => {
        const logR = dynamicLogHzRange(times, f0, 0, 288);
        const linR = dynamicLinearRange(times, flux, 0, 288);
        return { minHz: Number(logR.minHz.toFixed(1)), maxFlux: Number(linR.max.toFixed(3)) };
      },
    });

    cases.push({
      id: "loudness.nearestValueLinear.1000hovers",
      suite: "loudness",
      warmup: 3,
      samples: 15,
      quickSamples: 4,
      fn: () => {
        let sum = 0;
        for (let q = 0; q < 1000; q++) {
          const target = (q / 1000) * 288;
          let best = 0;
          let bestDist = Number.POSITIVE_INFINITY;
          for (let i = 0; i < n; i++) {
            const d = Math.abs(times[i] - target);
            if (d < bestDist) {
              bestDist = d;
              best = i;
            }
          }
          sum += f0[best] + flux[best];
        }
        return { queries: 1000, checksum: Number(sum.toFixed(1)) };
      },
    });
  }

  return cases;
}
