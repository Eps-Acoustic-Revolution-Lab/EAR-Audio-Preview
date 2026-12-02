/**
 * Lightweight, allocation-free playback volume envelope + log-spectrum reader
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

function rmsToNormalized(buf: Float32Array, len: number): number {
  if (len <= 0) {
    return 0;
  }
  let sumSq = 0;
  for (let i = 0; i < len; i++) {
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

export function createAnalyserEnvelopeSource(
  getAnalysers: () => AnalyserPair | null | undefined,
  isPlaying: () => boolean,
  subscribePlaying?: (cb: () => void) => () => void,
): LiveMonitoringEnvelopeSource {
  let scratch = new Float32Array(TAIL_WINDOW);
  let freqL = new Float32Array(0);
  let freqR = new Float32Array(0);
  const spectrumOut = new Float32Array(LIVE_SPECTRUM_COLUMNS);

  return {
    getEnvelope(): LiveMonitoringEnvelope | null {
      const playing = isPlaying();
      if (!playing) {
        return { left: 0, right: 0, playing: false };
      }
      const pair = getAnalysers();
      if (!pair || !pair.left || !pair.right) {
        // No live analyser graph active (e.g. meters & hearing protection off):
        // return null so the polar/bandpass visuals preserve their resting state without spinning rAF.
        return null;
      }
      const readRms = (node: EnvelopeAnalyserLike): number => {
        if (typeof node.getFloatTimeDomainData !== "function") {
          return 0;
        }
        const size = Math.max(1, node.fftSize || TAIL_WINDOW);
        if (scratch.length !== size) {
          scratch = new Float32Array(size);
        }
        node.getFloatTimeDomainData(scratch);
        const start = Math.max(0, size - TAIL_WINDOW);
        const tail = start > 0 ? scratch.subarray(start, size) : scratch;
        return rmsToNormalized(tail, tail.length);
      };

      let spectrum: Float32Array | undefined;
      let spectrumMaxHz: number | undefined;
      const binCount =
        pair.left.frequencyBinCount ?? Math.floor((pair.left.fftSize || 0) / 2);
      if (
        binCount > 1 &&
        typeof pair.left.getFloatFrequencyData === "function" &&
        typeof pair.right.getFloatFrequencyData === "function"
      ) {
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
        spectrum = spectrumOut;
        spectrumMaxHz = axisNyq;
      }

      return {
        left: readRms(pair.left),
        right: readRms(pair.right),
        playing: true,
        spectrum,
        spectrumMaxHz,
      };
    },
    subscribePlaying,
  };
}
