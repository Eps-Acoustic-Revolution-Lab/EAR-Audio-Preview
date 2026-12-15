import type { EssentiaInstance } from "./essentiaTypes";
import { freeEssentiaVector } from "./essentiaTypes";

export interface StftSettingsWire {
  windowSize: number;
  windowType: string;
  hopSize: number;
  minTime: number;
  maxTime: number;
  minFrequency: number;
  maxFrequency: number;
}

export interface StftSpectrogramWire {
  frameCount: number;
  binCount: number;
  /** Row-major dB values (normalized to max frame power). */
  dbValues: ArrayBuffer;
}

export interface FlatSpectrogram {
  readonly frameCount: number;
  readonly binCount: number;
  readonly data: Float32Array;
  readonly fullBinCount?: number;
  readonly minBin?: number;
  readonly maxBin?: number;
}

export type StftAnalysisProgress = (percent: number) => void;

/** Yield to the event loop only after this much continuous compute time.
    Time-based (not frame-count) so light loads skip timer latency entirely
    while heavy loads stay responsive. */
const yieldIntervalMs = 12;

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export async function computeEssentiaStftSpectrogram(
  essentia: EssentiaInstance,
  channelData: Float32Array,
  sampleRate: number,
  settings: StftSettingsWire,
  onProgress?: StftAnalysisProgress,
  shouldCancel?: () => boolean,
): Promise<StftSpectrogramWire> {
  const { windowSize, windowType, hopSize } = settings;
  const minFreqIndex = 0;
  const maxFreqIndex = Math.floor(windowSize / 2);
  const binCount = maxFreqIndex - minFreqIndex;

  const startIndex = Math.floor(settings.minTime * sampleRate);
  const endIndex = Math.floor(settings.maxTime * sampleRate);

  const frameCenters: number[] = [];
  for (let i = startIndex; i < endIndex; i += hopSize) {
    frameCenters.push(i);
  }
  const frameCount = frameCenters.length;

  const powerFlat = new Float32Array(frameCount * binCount);
  let maxValue = Number.EPSILON;
  let frameIdx = 0;
  let lastYieldMs = Date.now();

  // Reused per-frame window buffer — essentia copies it into a WASM vector,
  // so hoisting the allocation out of the frame loop is safe and avoids
  // frameCount × windowSize float churn on long files.
  const frame = new Float32Array(windowSize);

  for (const center of frameCenters) {
    if (frameIdx > 0 && Date.now() - lastYieldMs >= yieldIntervalMs) {
      onProgress?.(Math.min(99, (frameIdx / Math.max(1, frameCount)) * 100));
      await yieldToMain();
      lastYieldMs = Date.now();
    }

    if (shouldCancel?.()) {
      throw new Error("STFT cancelled");
    }
    const s = center - windowSize / 2;
    for (let j = 0; j < windowSize; j++) {
      const idx = s + j;
      frame[j] = idx >= 0 && idx < channelData.length ? channelData[idx] : 0;
    }

    const frameVec = essentia.arrayToVector(frame);
    const windowed = essentia.Windowing(
      frameVec,
      false,
      windowSize,
      windowType,
      0,
      false,
    );
    const specOut = essentia.Spectrum(windowed.frame, windowSize);
    const specArr = essentia.vectorToArray(specOut.spectrum);
    // Release per-frame WASM vectors — embind heap is not GC-managed.
    freeEssentiaVector(frameVec);
    freeEssentiaVector(windowed.frame);
    freeEssentiaVector(specOut.spectrum);

    const rowOff = frameIdx * binCount;
    for (let j = minFreqIndex; j < maxFreqIndex; j++) {
      const v = specArr[j] * specArr[j];
      powerFlat[rowOff + (j - minFreqIndex)] = v;
      if (maxValue < v) {
        maxValue = v;
      }
    }
    frameIdx++;
  }

  // This buffer is locally owned and power values are no longer needed.
  const dbFlat = powerFlat;
  for (let i = 0; i < powerFlat.length; i++) {
    dbFlat[i] = 10 * Math.log10(powerFlat[i] / maxValue);
  }

  onProgress?.(100);

  return {
    frameCount,
    binCount,
    dbValues: dbFlat.buffer,
  };
}

export function stftWireToFlatSpectrogram(
  wire: StftSpectrogramWire,
): FlatSpectrogram {
  return {
    frameCount: wire.frameCount,
    binCount: wire.binCount,
    data: new Float32Array(wire.dbValues),
    fullBinCount: wire.binCount,
    minBin: 0,
    maxBin: wire.binCount,
  };
}

export function flatSpectrogramToRows(flat: FlatSpectrogram): number[][] {
  const stride = flat.fullBinCount ?? flat.binCount;
  const minBin = flat.minBin ?? 0;
  const binCount = flat.binCount;
  const out: number[][] = new Array(flat.frameCount);
  for (let f = 0; f < flat.frameCount; f++) {
    const row = new Array<number>(binCount);
    const off = f * stride + minBin;
    for (let b = 0; b < binCount; b++) {
      row[b] = flat.data[off + b];
    }
    out[f] = row;
  }
  return out;
}

export function sliceFlatStftFrequencyBand(
  full: FlatSpectrogram,
  sampleRate: number,
  windowSize: number,
  minFrequency: number,
  maxFrequency: number,
): FlatSpectrogram {
  const df = sampleRate / windowSize;
  const minIdx = Math.max(0, Math.floor(minFrequency / df));
  const maxIdx = Math.min(
    Math.floor(maxFrequency / df),
    Math.floor(windowSize / 2),
    full.binCount,
  );
  const clampedMin = Math.min(minIdx, full.binCount);
  const clampedMax = Math.max(clampedMin, maxIdx);
  if (clampedMin === 0 && clampedMax === full.binCount) {
    return full;
  }
  const baseStride = full.fullBinCount ?? full.binCount;
  const baseMin = full.minBin ?? 0;
  return {
    frameCount: full.frameCount,
    binCount: clampedMax - clampedMin,
    data: full.data,
    fullBinCount: baseStride,
    minBin: baseMin + clampedMin,
    maxBin: baseMin + clampedMax,
  };
}

export function stftWireToSpectrogram(wire: StftSpectrogramWire): number[][] {
  return flatSpectrogramToRows(stftWireToFlatSpectrogram(wire));
}

/** Slice full-spectrum STFT rows to the configured frequency band (dB). */
export function sliceStftFrequencyBand(
  fullSpectrogram: number[][],
  sampleRate: number,
  windowSize: number,
  minFrequency: number,
  maxFrequency: number,
): number[][] {
  const df = sampleRate / windowSize;
  const minIdx = Math.floor(minFrequency / df);
  const maxIdx = Math.min(
    Math.floor(maxFrequency / df),
    Math.floor(windowSize / 2),
  );
  return fullSpectrogram.map((row) => row.slice(minIdx, maxIdx));
}

/** Map WindowType enum index to essentia window name. */
export const essentiaWindowNames = [
  "hann",
  "hamming",
  "blackmanharris62",
  "triangular",
] as const;
