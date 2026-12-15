import type { BenchCase } from "../types";
import { seededNoiseF32 } from "../generators";
import {
  sliceStftFrequencyBand,
  stftWireToSpectrogram,
  type StftSpectrogramWire,
} from "../../../src/shared/stftEssentiaCompute";
import {
  profileFromWire,
  profileToWire,
  type SequenceFeatureProfile,
} from "../../../src/shared/sequenceFeatureCompute";
import { flattenSpectrogramForUpload } from "../../../src/webview/components/spectrogram/spectrogramRenderer";

export function buildIpcChunkingSuite(): BenchCase[] {
  const cases: BenchCase[] = [];

  {
    const size = 50 * 1024 * 1024;
    const chunkSize = 3_000_000;
    const raw = new Uint8Array(size);
    for (let i = 0; i < size; i += 4096) {
      raw[i] = i & 255;
    }
    cases.push({
      id: "ipc.chunkDoubleCopy.50mb",
      suite: "ipc",
      warmup: 1,
      samples: 5,
      quickSamples: 2,
      fn: () => {
        let totalBytes = 0;
        let chunks = 0;
        for (let start = 0; start < raw.length; start += chunkSize) {
          const end = Math.min(raw.length, start + chunkSize);
          const buf = new Uint8Array(raw.slice(start, end)).buffer;
          totalBytes += buf.byteLength;
          chunks++;
        }
        return { totalBytes, chunks, copyFactor: 2 };
      },
    });
    cases.push({
      id: "ipc.chunkSingleCopy.50mb",
      suite: "ipc",
      warmup: 1,
      samples: 5,
      quickSamples: 2,
      fn: () => {
        let totalBytes = 0;
        let chunks = 0;
        for (let start = 0; start < raw.length; start += chunkSize) {
          const end = Math.min(raw.length, start + chunkSize);
          const buf = raw.slice(start, end).buffer;
          totalBytes += buf.byteLength;
          chunks++;
        }
        return { totalBytes, chunks, copyFactor: 1 };
      },
    });
  }

  {
    const size = 150 * 1024 * 1024;
    const chunkSize = 3_000_000;
    const raw = new Uint8Array(size);
    cases.push({
      id: "ipc.chunkDoubleCopy.150mb",
      suite: "ipc",
      warmup: 1,
      samples: 3,
      quickSamples: 1,
      fn: () => {
        let totalBytes = 0;
        for (let start = 0; start < raw.length; start += chunkSize) {
          const end = Math.min(raw.length, start + chunkSize);
          const buf = new Uint8Array(raw.slice(start, end)).buffer;
          totalBytes += buf.byteLength;
        }
        return { totalBytes };
      },
    });
  }

  {
    const ch0 = seededNoiseF32(48000 * 300, 101);
    const ch1 = seededNoiseF32(48000 * 300, 102);
    cases.push({
      id: "ipc.webviewFloat32From.300sStereo",
      suite: "ipc",
      warmup: 1,
      samples: 4,
      quickSamples: 2,
      fn: () => {
        const a = Float32Array.from(ch0);
        const b = Float32Array.from(ch1);
        return { samples: a.length + b.length };
      },
    });
    cases.push({
      id: "ipc.webviewTypedSlice.300sStereo",
      suite: "ipc",
      warmup: 1,
      samples: 4,
      quickSamples: 2,
      fn: () => {
        const a = ch0.slice();
        const b = ch1.slice();
        return { samples: a.length + b.length };
      },
    });
  }

  {
    const fullCh = seededNoiseF32(48000 * 300, 103);
    cases.push({
      id: "ipc.stftFullChannelSlice.300s",
      suite: "ipc",
      warmup: 2,
      samples: 8,
      quickSamples: 3,
      fn: () => {
        const fullCopy = fullCh.buffer.slice(
          fullCh.byteOffset,
          fullCh.byteOffset + fullCh.byteLength,
        );
        return { bytesCopied: fullCopy.byteLength };
      },
    });
  }

  {
    const frameCount = 1800;
    const binCount = 2048;
    const db = seededNoiseF32(frameCount * binCount, 104, 45);
    const wire: StftSpectrogramWire = {
      frameCount,
      binCount,
      dbValues: db.buffer.slice(0) as ArrayBuffer,
    };
    cases.push({
      id: "ipc.stftWireRoundTrip.1800x2048",
      suite: "ipc",
      warmup: 1,
      samples: 5,
      quickSamples: 2,
      fn: () => {
        const grid = stftWireToSpectrogram(wire);
        const sliced = sliceStftFrequencyBand(grid, 48000, 4096, 20, 20000);
        const flat = flattenSpectrogramForUpload(
          sliced,
          sliced.length,
          sliced[0].length,
        );
        return { frames: sliced.length, bins: sliced[0].length, flatFloats: flat.length };
      },
    });
  }

  {
    const n = 7200;
    const chromaN = 6000;
    const melodyN = 112500;
    const profile: SequenceFeatureProfile = {
      timeSec: seededNoiseF32(n, 105, 100),
      f0Hz: seededNoiseF32(n, 106, 400),
      f0Confidence: seededNoiseF32(n, 107, 1),
      onsetFlux: seededNoiseF32(n, 108, 1),
      sampleRate: 48000,
      hopSec: 0.0416,
      harmonic: {
        chroma: seededNoiseF32(chromaN * 12, 109, 1),
        chromaTimeSec: seededNoiseF32(chromaN, 110, 300),
        melodyHz: seededNoiseF32(melodyN, 111, 500),
        melodyConfidence: seededNoiseF32(melodyN, 112, 1),
        melodyHopSec: 128 / 48000,
      },
    };
    cases.push({
      id: "ipc.sequenceProfileToWire.7200",
      suite: "ipc",
      warmup: 2,
      samples: 10,
      quickSamples: 3,
      fn: () => {
        const wire = profileToWire(profile);
        const back = profileFromWire(wire);
        return { frames: back.timeSec.length, melody: back.harmonic?.melodyHz.length ?? 0 };
      },
    });
  }

  {
    const channels = Array.from({ length: 8 }, (_, idx) =>
      seededNoiseF32(48000 * 60, 120 + idx),
    );
    cases.push({
      id: "ipc.bufferMinMaxScan.60s8ch",
      suite: "ipc",
      warmup: 2,
      samples: 8,
      quickSamples: 3,
      fn: () => {
        let min = Number.POSITIVE_INFINITY;
        let max = Number.NEGATIVE_INFINITY;
        for (let ch = 0; ch < channels.length; ch++) {
          const chData = channels[ch];
          for (let i = 0; i < chData.length; i++) {
            const v = chData[i];
            if (v < min) {
              min = v;
            }
            if (max < v) {
              max = v;
            }
          }
        }
        return { min: Number(min.toFixed(4)), max: Number(max.toFixed(4)) };
      },
    });
  }

  return cases;
}
