import type { BenchCase } from "../types";
import { makeFakeAudioBuffer, syntheticMusicF32 } from "../generators";
import { getRealEssentia } from "../loaders";
import { computeEssentiaStftSpectrogram } from "../../../src/shared/stftEssentiaCompute";
import { essentiaSpectrum } from "../../../src/shared/essentiaSpectrum";
import AnalyzeService from "../../../src/webview/services/analyzeService";
import { flattenSpectrogramForUpload } from "../../../src/webview/components/spectrogram/spectrogramRenderer";
import type { EssentiaInstance } from "../../../src/shared/essentiaTypes";

function makeAnalyzeSettings(
  sr: number,
  durationSec: number,
  windowSize: number,
  hopSize: number,
) {
  return {
    waveformVerticalScale: 1,
    spectrogramVerticalScale: 1,
    windowSize,
    hopSize,
    minFrequency: 0,
    maxFrequency: sr / 2,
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

export function buildStftSuite(): BenchCase[] {
  const cases: BenchCase[] = [];
  const sr = 48000;
  let essentia: EssentiaInstance | null = null;

  const ensureEssentia = async () => {
    if (!essentia) {
      essentia = await getRealEssentia();
    }
    return essentia;
  };

  {
    const audio5 = syntheticMusicF32(sr * 5, sr, 301);
    const audio30 = syntheticMusicF32(sr * 30, sr, 302);
    const audio60 = syntheticMusicF32(sr * 60, sr, 303);
    const audio10 = syntheticMusicF32(sr * 10, sr, 304);

    cases.push({
      id: "stft.essentia.real.5s.w2048h512",
      suite: "stft",
      warmup: 1,
      samples: 4,
      quickSamples: 2,
      setup: async () => {
        await ensureEssentia();
      },
      fn: async () => {
        const inst = await ensureEssentia();
        const wire = await computeEssentiaStftSpectrogram(inst, audio5, sr, {
          windowSize: 2048,
          windowType: "hann",
          hopSize: 512,
          minTime: 0,
          maxTime: 5,
          minFrequency: 0,
          maxFrequency: sr / 2,
        });
        return { frames: wire.frameCount, bins: wire.binCount };
      },
    });

    cases.push({
      id: "stft.essentia.real.30s.w4096h1024",
      suite: "stft",
      warmup: 1,
      samples: 3,
      quickSamples: 1,
      setup: async () => {
        await ensureEssentia();
      },
      fn: async () => {
        const inst = await ensureEssentia();
        const wire = await computeEssentiaStftSpectrogram(inst, audio30, sr, {
          windowSize: 4096,
          windowType: "hann",
          hopSize: 1024,
          minTime: 0,
          maxTime: 30,
          minFrequency: 0,
          maxFrequency: sr / 2,
        });
        return { frames: wire.frameCount, bins: wire.binCount };
      },
    });

    cases.push({
      id: "stft.essentia.real.60s.w4096h1024",
      suite: "stft",
      warmup: 0,
      samples: 2,
      quickSamples: 1,
      setup: async () => {
        await ensureEssentia();
      },
      fn: async () => {
        const inst = await ensureEssentia();
        const wire = await computeEssentiaStftSpectrogram(inst, audio60, sr, {
          windowSize: 4096,
          windowType: "hann",
          hopSize: 1024,
          minTime: 0,
          maxTime: 60,
          minFrequency: 0,
          maxFrequency: sr / 2,
        });
        return { frames: wire.frameCount, bins: wire.binCount };
      },
    });

    cases.push({
      id: "stft.essentia.real.10s.w8192h1024",
      suite: "stft",
      warmup: 1,
      samples: 3,
      quickSamples: 1,
      setup: async () => {
        await ensureEssentia();
      },
      fn: async () => {
        const inst = await ensureEssentia();
        const wire = await computeEssentiaStftSpectrogram(inst, audio10, sr, {
          windowSize: 8192,
          windowType: "hann",
          hopSize: 1024,
          minTime: 0,
          maxTime: 10,
          minFrequency: 0,
          maxFrequency: sr / 2,
        });
        return { frames: wire.frameCount, bins: wire.binCount };
      },
    });

    const svc5 = new AnalyzeService(makeFakeAudioBuffer([audio5], sr));
    const svc30 = new AnalyzeService(makeFakeAudioBuffer([audio30], sr));
    const svc60 = new AnalyzeService(makeFakeAudioBuffer([audio60], sr));

    cases.push({
      id: "stft.ooura.5s.w2048h512",
      suite: "stft",
      warmup: 1,
      samples: 5,
      quickSamples: 2,
      fn: () => {
        const grid = svc5.getSpectrogram(0, makeAnalyzeSettings(sr, 5, 2048, 512));
        return { frames: grid.length, bins: grid[0]?.length ?? 0 };
      },
    });

    cases.push({
      id: "stft.ooura.30s.w4096h1024",
      suite: "stft",
      warmup: 1,
      samples: 4,
      quickSamples: 2,
      fn: () => {
        const grid = svc30.getSpectrogram(0, makeAnalyzeSettings(sr, 30, 4096, 1024));
        return { frames: grid.length, bins: grid[0]?.length ?? 0 };
      },
    });

    cases.push({
      id: "stft.ooura.60s.w4096h1024",
      suite: "stft",
      warmup: 1,
      samples: 3,
      quickSamples: 1,
      fn: () => {
        const grid = svc60.getSpectrogram(0, makeAnalyzeSettings(sr, 60, 4096, 1024));
        return { frames: grid.length, bins: grid[0]?.length ?? 0 };
      },
    });

    const audio15 = syntheticMusicF32(sr * 15, sr, 305);
    const svc15 = new AnalyzeService(makeFakeAudioBuffer([audio15], sr));

    cases.push({
      id: "stft.ooura.mel.15s.w2048h512",
      suite: "stft",
      warmup: 1,
      samples: 4,
      quickSamples: 2,
      fn: () => {
        const grid = svc15.getMelSpectrogram(0, makeAnalyzeSettings(sr, 15, 2048, 512));
        return { frames: grid.length, mels: grid[0]?.length ?? 0 };
      },
    });

    cases.push({
      id: "stft.ooura.mel.30s.w4096h1024",
      suite: "stft",
      warmup: 1,
      samples: 3,
      quickSamples: 1,
      fn: () => {
        const grid = svc30.getMelSpectrogram(0, makeAnalyzeSettings(sr, 30, 4096, 1024));
        return { frames: grid.length, mels: grid[0]?.length ?? 0 };
      },
    });
  }

  {
    const frame = new Float64Array(2048);
    for (let i = 0; i < frame.length; i++) {
      frame[i] = Math.sin((2 * Math.PI * 440 * i) / sr);
    }
    cases.push({
      id: "stft.essentiaSpectrumWrapper.1000frames",
      suite: "stft",
      warmup: 1,
      samples: 4,
      quickSamples: 2,
      setup: async () => {
        await ensureEssentia();
      },
      fn: async () => {
        const inst = await ensureEssentia();
        const specFn = essentiaSpectrum(inst);
        let acc = 0;
        for (let i = 0; i < 1000; i++) {
          const out = specFn(frame);
          acc += out[10];
        }
        return { checksum: Number(acc.toFixed(3)) };
      },
    });
  }

  {
    const frameCount = 3600;
    const binCount = 2048;
    const grid: number[][] = new Array(frameCount);
    for (let f = 0; f < frameCount; f++) {
      const row = new Array<number>(binCount);
      for (let b = 0; b < binCount; b++) {
        row[b] = -60 + ((f + b) & 31);
      }
      grid[f] = row;
    }
    cases.push({
      id: "stft.spectrogramFlatten.3600x2048",
      suite: "stft",
      warmup: 1,
      samples: 5,
      quickSamples: 2,
      fn: () => {
        const flat = flattenSpectrogramForUpload(grid, frameCount, binCount);
        return { floats: flat.length, bytes: flat.byteLength };
      },
    });
  }

  {
    const svc = new AnalyzeService(makeFakeAudioBuffer([new Float32Array(1024)], sr));
    cases.push({
      id: "stft.canvas2dColorStrings.600x1024",
      suite: "stft",
      warmup: 1,
      samples: 4,
      quickSamples: 2,
      fn: () => {
        let len = 0;
        for (let i = 0; i < 600; i++) {
          for (let j = 0; j < 1024; j++) {
            const db = -90 + ((i + j) % 90);
            len += svc.getSpectrogramColor(db, -90, 0).length;
          }
        }
        return { totalChars: len };
      },
    });
  }

  return cases;
}
