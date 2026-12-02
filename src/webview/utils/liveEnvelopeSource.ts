/**
 * Lightweight, allocation-free playback volume envelope reader for
 * indicative visual meters (such as the Transport polar dot-matrix fan).
 */

export interface LiveMonitoringEnvelope {
  /** Perceptual normalized amplitude [0..1] for left & right channels. */
  left: number;
  right: number;
  playing: boolean;
}

export interface LiveMonitoringEnvelopeSource {
  getEnvelope(): LiveMonitoringEnvelope | null;
  /** Subscribe to play/pause state transitions so listeners sleep when paused. */
  subscribePlaying?(cb: () => void): () => void;
}

export interface EnvelopeAnalyserLike {
  readonly fftSize: number;
  getFloatTimeDomainData(array: Float32Array): void;
}

export interface AnalyserPair {
  left: EnvelopeAnalyserLike;
  right: EnvelopeAnalyserLike;
}

const DB_FLOOR = -54;
const DB_RANGE = 48; // maps -54 dBFS .. -6 dBFS cleanly into [0..1]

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

const TAIL_WINDOW = 256;

export function createAnalyserEnvelopeSource(
  getAnalysers: () => AnalyserPair | null | undefined,
  isPlaying: () => boolean,
  subscribePlaying?: (cb: () => void) => () => void,
): LiveMonitoringEnvelopeSource {
  let scratch = new Float32Array(TAIL_WINDOW);

  return {
    getEnvelope(): LiveMonitoringEnvelope | null {
      const playing = isPlaying();
      if (!playing) {
        return { left: 0, right: 0, playing: false };
      }
      const pair = getAnalysers();
      if (!pair || !pair.left || !pair.right) {
        // No live analyser graph active (e.g. meters & hearing protection off):
        // return null so the polar fan preserves its resting silhouette without spinning rAF.
        return null;
      }
      const read = (node: EnvelopeAnalyserLike): number => {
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
      return {
        left: read(pair.left),
        right: read(pair.right),
        playing: true,
      };
    },
    subscribePlaying,
  };
}
