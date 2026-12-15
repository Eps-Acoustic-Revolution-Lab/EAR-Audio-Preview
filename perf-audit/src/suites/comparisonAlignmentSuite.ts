import type { BenchCase } from "../types";
import {
  makeFakeAudioBuffer,
  shiftedCopyF32,
  syntheticMusicF32,
} from "../generators";
import { getRealEssentia } from "../loaders";
import {
  compareResidual,
  estimateAlignment,
} from "../../../src/shared/audioAlignment";
import { NativeSpectrum } from "../../../src/shared/comparisonDsp";
import { essentiaSpectrum } from "../../../src/shared/essentiaSpectrum";
import { computeAnalysisJob } from "../../../src/shared/computeAnalysisJob";
import {
  measureResidual,
  measureRms,
} from "../../../src/webview/comparison/comparisonMeasurements";
import { colorStftColumns } from "../../../src/webview/comparison/stftColor";
import type { EssentiaInstance } from "../../../src/shared/essentiaTypes";

export function buildComparisonAlignmentSuite(): BenchCase[] {
  const cases: BenchCase[] = [];
  const sr = 48000;
  let essentia: EssentiaInstance | null = null;

  const ensureEssentia = async () => {
    if (!essentia) {
      essentia = await getRealEssentia();
    }
    return essentia;
  };

  const a10L = syntheticMusicF32(sr * 10, sr, 601);
  const a10R = syntheticMusicF32(sr * 10, sr, 602);
  const b10L = shiftedCopyF32(a10L, 1373, 1);
  const b10R = shiftedCopyF32(a10R, 1373, 1);

  const a60L = syntheticMusicF32(sr * 60, sr, 603);
  const a60R = syntheticMusicF32(sr * 60, sr, 604);
  const b60L = shiftedCopyF32(a60L, 2417, 1);
  const b60R = shiftedCopyF32(a60R, 2417, 1);

  const a300L = syntheticMusicF32(sr * 300, sr, 605);
  const a300R = syntheticMusicF32(sr * 300, sr, 606);
  const b300L = shiftedCopyF32(a300L, 1024, 1);
  const b300R = shiftedCopyF32(a300R, 1024, 1);

  cases.push({
    id: "comparison.alignment.estimate.10sStereo",
    suite: "comparison",
    warmup: 1,
    samples: 5,
    quickSamples: 2,
    fn: () => {
      const est = estimateAlignment([a10L, a10R], [b10L, b10R], sr);
      return { accepted: est.accepted ? 1 : 0, offset: est.offsetSamples };
    },
  });

  cases.push({
    id: "comparison.alignment.estimate.60sStereo",
    suite: "comparison",
    warmup: 1,
    samples: 4,
    quickSamples: 2,
    fn: () => {
      const est = estimateAlignment([a60L, a60R], [b60L, b60R], sr);
      return { accepted: est.accepted ? 1 : 0, offset: est.offsetSamples };
    },
  });

  cases.push({
    id: "comparison.alignment.estimate.60sMaxLag10s",
    suite: "comparison",
    warmup: 1,
    samples: 3,
    quickSamples: 1,
    fn: () => {
      const est = estimateAlignment([a60L, a60R], [b60L, b60R], sr, {
        maxLagSeconds: 10,
      });
      return { accepted: est.accepted ? 1 : 0, offset: est.offsetSamples };
    },
  });

  cases.push({
    id: "comparison.alignment.residual.60sStereo",
    suite: "comparison",
    warmup: 1,
    samples: 5,
    quickSamples: 2,
    fn: () => {
      const res = compareResidual([a60L, a60R], [b60L, b60R], sr, 2417);
      return { valid: res.valid ? 1 : 0, overlap: res.overlapSamples ?? 0 };
    },
  });

  cases.push({
    id: "comparison.alignment.residual.300sStereo",
    suite: "comparison",
    warmup: 1,
    samples: 3,
    quickSamples: 1,
    fn: () => {
      const res = compareResidual([a300L, a300R], [b300L, b300R], sr, 1024);
      return { valid: res.valid ? 1 : 0, overlap: res.overlapSamples ?? 0 };
    },
  });

  {
    const a30L = a60L.subarray(0, sr * 30);
    const a30R = a60R.subarray(0, sr * 30);
    const engine = new NativeSpectrum();
    cases.push({
      id: "comparison.nativeSpectrum.oouraTile.30s",
      suite: "comparison",
      warmup: 1,
      samples: 4,
      quickSamples: 2,
      fn: async () => {
        const reply = await computeAnalysisJob(
          {
            id: 1,
            kind: "stft",
            trackId: "track-1",
            audioRevision: 1,
            settingsRevision: 1,
            time: 0,
            end: 30,
            columns: 600,
            hopMs: 20,
            audio: {
              left: a30L,
              right: a30R,
              sampleRate: sr,
              origin: 0,
              duration: 30,
            },
            options: {
              windowMs: 40,
              fftBackend: "ooura",
              windowType: "hann",
              frequencyScale: "hybrid",
              hybridRatio: 0.5,
              minHz: 20,
              maxHz: 20000,
              bins: 256,
              tiltDbPerOct: 0,
              weighting: "none",
            },
          },
          engine,
          () => false,
        );
        return { floats: reply?.tile?.values.length ?? 0 };
      },
    });
  }

  {
    cases.push({
      id: "comparison.nativeSpectrum.essentiaTile.10s",
      suite: "comparison",
      warmup: 0,
      samples: 2,
      quickSamples: 1,
      setup: async () => {
        await ensureEssentia();
      },
      fn: async () => {
        const inst = await ensureEssentia();
        const engine = new NativeSpectrum(essentiaSpectrum(inst));
        const reply = await computeAnalysisJob(
          {
            id: 2,
            kind: "stft",
            trackId: "track-1",
            audioRevision: 1,
            settingsRevision: 1,
            time: 0,
            end: 10,
            columns: 400,
            hopMs: 20,
            audio: {
              left: a10L,
              right: a10R,
              sampleRate: sr,
              origin: 0,
              duration: 10,
            },
            options: {
              windowMs: 40,
              fftBackend: "essentia",
              windowType: "hann",
              frequencyScale: "hybrid",
              hybridRatio: 0.5,
              minHz: 20,
              maxHz: 20000,
              bins: 256,
              tiltDbPerOct: 0,
              weighting: "none",
            },
          },
          engine,
          () => false,
        );
        return { floats: reply?.tile?.values.length ?? 0 };
      },
    });
  }

  {
    const winL = a10L.subarray(0, 4096);
    const winR = a10R.subarray(0, 4096);
    cases.push({
      id: "comparison.nativeSpectrum.logScalePlan50x",
      suite: "comparison",
      warmup: 2,
      samples: 15,
      quickSamples: 4,
      fn: () => {
        const engine = new NativeSpectrum();
        let acc = 0;
        for (let i = 0; i < 50; i++) {
          const frame = engine.compute(
            { left: winL, right: winR, sampleRate: sr, origin: 0, duration: 1 },
            0.05,
            {
              windowMs: 40,
              fftBackend: "ooura",
              windowType: "hann",
              frequencyScale: "log",
              minHz: 20 + i,
              maxHz: 20000,
              bins: 512,
              tiltDbPerOct: 0,
              weighting: "a",
            },
            true,
          );
          acc += frame.db[10];
        }
        return { checksum: Number(acc.toFixed(2)) };
      },
    });
  }

  {
    const bufA = makeFakeAudioBuffer([a60L, a60R], sr);
    const bufB = makeFakeAudioBuffer([b60L, b60R], sr);
    cases.push({
      id: "comparison.measureRmsAndResidual.60sStereo",
      suite: "comparison",
      warmup: 1,
      samples: 4,
      quickSamples: 2,
      fn: async () => {
        const rmsA = await measureRms(bufA, { start: 0, end: 60 });
        const res = await measureResidual(bufA, bufB, { start: 0, end: 60 });
        return { rmsA: Number(rmsA.toFixed(4)), frames: res.frames };
      },
    });
  }

  {
    const cols = 1200;
    const bins = 512;
    const values = new Float32Array(cols * bins);
    for (let i = 0; i < values.length; i++) {
      values[i] = -95 + (i % 95);
    }
    const pixels = new Uint8ClampedArray(cols * bins * 4);
    cases.push({
      id: "comparison.stftColor.1200x512",
      suite: "comparison",
      warmup: 2,
      samples: 10,
      quickSamples: 3,
      fn: () => {
        colorStftColumns(values, cols, bins, 0, cols, pixels, -100, 0);
        return { pixels: cols * bins };
      },
    });
  }

  {
    const dataL = a300L;
    const dataR = a300R;
    cases.push({
      id: "comparison.waveformEnvelope.300sStereo",
      suite: "comparison",
      warmup: 1,
      samples: 5,
      quickSamples: 2,
      fn: () => {
        const blocks = Math.ceil(dataL.length / 512);
        const envL = new Float32Array(blocks * 2);
        const envR = new Float32Array(blocks * 2);
        for (let b = 0; b < blocks; b++) {
          const end = Math.min(dataL.length, (b + 1) * 512);
          let loL = 0;
          let hiL = 0;
          let loR = 0;
          let hiR = 0;
          for (let i = b * 512; i < end; i++) {
            const vl = dataL[i];
            const vr = dataR[i];
            if (vl < loL) {
              loL = vl;
            }
            if (vl > hiL) {
              hiL = vl;
            }
            if (vr < loR) {
              loR = vr;
            }
            if (vr > hiR) {
              hiR = vr;
            }
          }
          envL[b * 2] = loL;
          envL[b * 2 + 1] = hiL;
          envR[b * 2] = loR;
          envR[b * 2 + 1] = hiR;
        }
        return { blocks };
      },
    });
  }

  return cases;
}
