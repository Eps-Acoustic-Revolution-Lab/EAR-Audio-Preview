import type { BenchCase } from "../types";
import { syntheticMusicF32 } from "../generators";
import { getRealEssentia } from "../loaders";
import { computeSequenceFeatures } from "../../../src/shared/sequenceFeatureCompute";
import { computeAdaptiveSequenceHopSec } from "../../../src/shared/sequenceHop";
import { computeHarmonicFeatures } from "../../../src/shared/harmonicFeatureCompute";
import { SpectralDescriptorAnalyzer } from "../../../src/webview/utils/spectralDescriptors";
import { FrequencyWeightedRms } from "../../../src/webview/utils/frequencyWeightedRms";
import type { EssentiaInstance } from "../../../src/shared/essentiaTypes";

export function buildSequenceHarmonicSuite(): BenchCase[] {
  const cases: BenchCase[] = [];
  const sr = 48000;
  let essentia: EssentiaInstance | null = null;

  const ensureEssentia = async () => {
    if (!essentia) {
      essentia = await getRealEssentia();
    }
    return essentia;
  };

  const audio5 = syntheticMusicF32(sr * 5, sr, 401);
  const audio30 = syntheticMusicF32(sr * 30, sr, 402);
  const audio60 = syntheticMusicF32(sr * 60, sr, 403);

  cases.push({
    id: "sequence.essentia.real.5s.hop20ms",
    suite: "sequence",
    warmup: 1,
    samples: 4,
    quickSamples: 2,
    setup: async () => {
      await ensureEssentia();
    },
    fn: async () => {
      const inst = await ensureEssentia();
      const profile = await computeSequenceFeatures(inst, audio5, sr, 0.02);
      return { frames: profile.timeSec.length };
    },
  });

  cases.push({
    id: "sequence.essentia.real.30s.hop20ms",
    suite: "sequence",
    warmup: 1,
    samples: 3,
    quickSamples: 1,
    setup: async () => {
      await ensureEssentia();
    },
    fn: async () => {
      const inst = await ensureEssentia();
      const profile = await computeSequenceFeatures(inst, audio30, sr, 0.02);
      return { frames: profile.timeSec.length };
    },
  });

  cases.push({
    id: "sequence.essentia.real.60s.adaptive",
    suite: "sequence",
    warmup: 0,
    samples: 2,
    quickSamples: 1,
    setup: async () => {
      await ensureEssentia();
    },
    fn: async () => {
      const inst = await ensureEssentia();
      const hop = computeAdaptiveSequenceHopSec(60, sr);
      const profile = await computeSequenceFeatures(inst, audio60, sr, hop);
      return { frames: profile.timeSec.length, hopSec: Number(hop.toFixed(5)) };
    },
  });

  cases.push({
    id: "harmonic.essentia.real.5s",
    suite: "sequence",
    warmup: 1,
    samples: 3,
    quickSamples: 1,
    setup: async () => {
      await ensureEssentia();
    },
    fn: async () => {
      const inst = await ensureEssentia();
      const profile = await computeHarmonicFeatures(inst, audio5, sr);
      return {
        chromaFrames: profile.chromaTimeSec.length,
        melodyFrames: profile.melodyHz.length,
      };
    },
  });

  cases.push({
    id: "harmonic.essentia.real.30s",
    suite: "sequence",
    warmup: 0,
    samples: 2,
    quickSamples: 1,
    setup: async () => {
      await ensureEssentia();
    },
    fn: async () => {
      const inst = await ensureEssentia();
      const profile = await computeHarmonicFeatures(inst, audio30, sr);
      return {
        chromaFrames: profile.chromaTimeSec.length,
        melodyFrames: profile.melodyHz.length,
      };
    },
  });

  cases.push({
    id: "harmonic.essentia.real.60s",
    suite: "sequence",
    warmup: 0,
    samples: 1,
    quickSamples: 1,
    setup: async () => {
      await ensureEssentia();
    },
    fn: async () => {
      const inst = await ensureEssentia();
      const profile = await computeHarmonicFeatures(inst, audio60, sr);
      return {
        chromaFrames: profile.chromaTimeSec.length,
        melodyFrames: profile.melodyHz.length,
      };
    },
  });

  {
    const analyzer = new SpectralDescriptorAnalyzer();
    const l = syntheticMusicF32(2048, sr, 410);
    const r = syntheticMusicF32(2048, sr, 411);
    cases.push({
      id: "descriptors.spectralAnalyzer.500frames",
      suite: "sequence",
      warmup: 3,
      samples: 15,
      quickSamples: 4,
      fn: () => {
        let sum = 0;
        for (let i = 0; i < 500; i++) {
          const d = analyzer.compute(l, r, sr);
          if (d) {
            sum += d.centroidHz;
          }
        }
        return { centroidSum: Number(sum.toFixed(1)) };
      },
    });
  }

  {
    const rms = new FrequencyWeightedRms();
    const buf = syntheticMusicF32(2048, sr, 412);
    cases.push({
      id: "descriptors.weightedRms.A.500frames",
      suite: "sequence",
      warmup: 3,
      samples: 15,
      quickSamples: 4,
      fn: () => {
        let sum = 0;
        for (let i = 0; i < 500; i++) {
          sum += rms.compute(buf, sr, "A");
        }
        return { rmsSum: Number(sum.toFixed(4)) };
      },
    });
    cases.push({
      id: "descriptors.weightedRms.Z.500frames",
      suite: "sequence",
      warmup: 3,
      samples: 15,
      quickSamples: 4,
      fn: () => {
        let sum = 0;
        for (let i = 0; i < 500; i++) {
          sum += rms.compute(buf, sr, "Z");
        }
        return { rmsSum: Number(sum.toFixed(4)) };
      },
    });
  }

  return cases;
}
