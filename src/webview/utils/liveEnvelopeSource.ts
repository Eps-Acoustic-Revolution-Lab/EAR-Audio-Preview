/**
 * Buffer-reusing playback volume envelope + log-spectrum reader
 * for indicative visual meters (the Transport polar dot-matrix fan & bandpass
 * live spectrum matrix).
 */

export const LIVE_SPECTRUM_COLUMNS = 48;

export interface LiveMonitoringEnvelope {
  /** Perceptual normalized amplitude [0..1] for left & right channels. */
  left: number;
  right: number;
  playing: boolean;
  /**
   * Optional normalized [0..1] real-time log-frequency spectrum columns
   * spanning 10 Hz .. spectrumMaxHz, sourced directly from the live analysers.
   */
  spectrum?: Float32Array;
  /** Upper frequency bound (Hz) of `spectrum` for exact crossover axis alignment. */
  spectrumMaxHz?: number;
}

export interface LiveMonitoringEnvelopeSource {
  getEnvelope(): LiveMonitoringEnvelope | null;
  /** Discard cached readings when the monitor stops polling. */
  reset?(): void;
  /** Subscribe to play/pause state transitions so listeners sleep when paused. */
  subscribePlaying?(cb: () => void): () => void;
}

export interface EnvelopeAnalyserLike {
  readonly fftSize: number;
  readonly frequencyBinCount?: number;
  readonly context?: { readonly sampleRate: number };
  getFloatTimeDomainData(array: Float32Array): void;
  getFloatFrequencyData?(array: Float32Array): void;
}

export interface AnalyserPair {
  left: EnvelopeAnalyserLike;
  right: EnvelopeAnalyserLike;
}

const DB_FLOOR = -54;
const DB_RANGE = 48; // maps -54 dBFS .. -6 dBFS cleanly into [0..1]
const SPEC_DB_FLOOR = -82;
const SPEC_DB_RANGE = 74; // maps -82 dB .. -8 dB cleanly into [0..1]
const SPEC_MIN_HZ = 10;

function rmsToNormalized(buf: Float32Array, start: number): number {
  const len = buf.length - start;
  if (len <= 0) {
    return 0;
  }
  let sumSq = 0;
  for (let i = start; i < buf.length; i++) {
    const s = buf[i];
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / len);
  if (rms <= 1e-6) {
    return 0;
  }
  const db = 20 * Math.log10(rms);
  return Math.max(0, Math.min(1, (db - DB_FLOOR) / DB_RANGE));
}

function dbToSpectrumNorm(db: number): number {
  if (!Number.isFinite(db)) {
    return 0;
  }
  return Math.max(0, Math.min(1, (db - SPEC_DB_FLOOR) / SPEC_DB_RANGE));
}

const TAIL_WINDOW = 256;
// Canvas smoothing runs at display rate, independently of the analyser reads.
const ENVELOPE_INTERVAL_MS = 1000 / 30;
const SPECTRUM_INTERVAL_MS = 1000 / 20;

export function createAnalyserEnvelopeSource(
  getAnalysers: () => AnalyserPair | null | undefined,
  isPlaying: () => boolean,
  subscribePlaying?: (cb: () => void) => () => void,
): LiveMonitoringEnvelopeSource {
  let scratch = new Float32Array(TAIL_WINDOW);
  let freqL = new Float32Array(0);
  let freqR = new Float32Array(0);
  const spectrumOut = new Float32Array(LIVE_SPECTRUM_COLUMNS);

  let lastLeft: EnvelopeAnalyserLike | null = null;
  let lastRight: EnvelopeAnalyserLike | null = null;
  let lastSizeL = 0;
  let lastSizeR = 0;
  let lastRmsMs = -Infinity;
  let lastSpectrumMs = -Infinity;
  let left = 0;
  let right = 0;
  let spectrumMaxHz: number | undefined;

  const reset = () => {
    lastLeft = null;
    lastRight = null;
    lastRmsMs = lastSpectrumMs = -Infinity;
  };

  const readRms = (node: EnvelopeAnalyserLike): number => {
    if (typeof node.getFloatTimeDomainData !== "function") {
      return 0;
    }
    const size = Math.max(1, node.fftSize || TAIL_WINDOW);
    if (scratch.length !== size) {
      scratch = new Float32Array(size);
    }
    // A short destination would read the oldest samples in the FFT window.
    node.getFloatTimeDomainData(scratch);
    return rmsToNormalized(scratch, Math.max(0, size - TAIL_WINDOW));
  };

  return {
    getEnvelope(): LiveMonitoringEnvelope | null {
      if (!isPlaying()) {
        reset();
        return { left: 0, right: 0, playing: false };
      }
      const pair = getAnalysers();
      if (!pair?.left || !pair.right) {
        reset();
        return null;
      }
      const now = performance.now();
      if (
        pair.left !== lastLeft ||
        pair.right !== lastRight ||
        pair.left.fftSize !== lastSizeL ||
        pair.right.fftSize !== lastSizeR
      ) {
        lastLeft = pair.left;
        lastRight = pair.right;
        lastSizeL = pair.left.fftSize;
        lastSizeR = pair.right.fftSize;
        lastRmsMs = lastSpectrumMs = -Infinity;
      }
      if (now - lastRmsMs >= ENVELOPE_INTERVAL_MS) {
        left = readRms(pair.left);
        right = readRms(pair.right);
        lastRmsMs = now;
      }

      const binCount =
        pair.left.frequencyBinCount ?? Math.floor((pair.left.fftSize || 0) / 2);
      const supportsSpectrum =
        binCount > 1 &&
        typeof pair.left.getFloatFrequencyData === "function" &&
        typeof pair.right.getFloatFrequencyData === "function";
      if (supportsSpectrum && now - lastSpectrumMs >= SPECTRUM_INTERVAL_MS) {
        lastSpectrumMs = now;
        if (freqL.length !== binCount) {
          freqL = new Float32Array(binCount);
          freqR = new Float32Array(binCount);
        }
        pair.left.getFloatFrequencyData(freqL);
        pair.right.getFloatFrequencyData(freqR);

        const rawSr = pair.left.context?.sampleRate;
        const sr = Number.isFinite(rawSr) && rawSr > 0 ? rawSr : 48000;
        const trueNyq = sr / 2;
        const axisNyq = Math.max(22050, Math.min(trueNyq, sr * 0.496));
        const df = sr / (2 * binCount);
        const logMin = Math.log10(SPEC_MIN_HZ);
        const logMax = Math.log10(axisNyq);
        const logSpan = Math.max(1e-6, logMax - logMin);
        const clampDb = (v: number) =>
          Number.isFinite(v) ? Math.max(SPEC_DB_FLOOR, v) : SPEC_DB_FLOOR;

        for (let col = 0; col < LIVE_SPECTRUM_COLUMNS; col++) {
          const fLo = Math.pow(
            10,
            logMin + (col / LIVE_SPECTRUM_COLUMNS) * logSpan,
          );
          if (fLo >= trueNyq) {
            spectrumOut[col] = 0;
            continue;
          }
          const fHi = Math.min(
            trueNyq,
            Math.pow(
              10,
              logMin + ((col + 1) / LIVE_SPECTRUM_COLUMNS) * logSpan,
            ),
          );
          const bLo = fLo / df;
          const bHi = fHi / df;
          const iStart = Math.max(1, Math.ceil(bLo));
          const iEnd = Math.min(binCount - 1, Math.floor(bHi));

          let peakDb = -Infinity;
          if (iStart <= iEnd) {
            for (let k = iStart; k <= iEnd; k++) {
              const v = Math.max(clampDb(freqL[k]), clampDb(freqR[k]));
              if (v > peakDb) {
                peakDb = v;
              }
            }
          } else {
            const bMid = Math.sqrt(fLo * fHi) / df;
            if (bMid <= 1) {
              peakDb = Math.max(clampDb(freqL[1]), clampDb(freqR[1]));
            } else {
              const k0 = Math.min(binCount - 1, Math.floor(bMid));
              const kNext = Math.min(binCount - 1, k0 + 1);
              const frac = bMid - k0;
              const lDb =
                clampDb(freqL[k0]) * (1 - frac) + clampDb(freqL[kNext]) * frac;
              const rDb =
                clampDb(freqR[k0]) * (1 - frac) + clampDb(freqR[kNext]) * frac;
              peakDb = Math.max(lDb, rDb);
            }
          }
          spectrumOut[col] = dbToSpectrumNorm(peakDb);
        }
        spectrumMaxHz = axisNyq;
      }

      return {
        left,
        right,
        playing: true,
        spectrum: supportsSpectrum ? spectrumOut : undefined,
        spectrumMaxHz: supportsSpectrum ? spectrumMaxHz : undefined,
      };
    },
    reset,
    subscribePlaying,
  };
}
