import type { BenchCase } from "../types";
import { makeFakeAudioBuffer, seededNoiseF32 } from "../generators";
import { encodeToWav } from "../../../src/webview/encoder";
import { encodeRenderedWav } from "../../../src/webview/services/wavExportFormat";
import { encodeMidSideTimeDomain } from "../../../src/webview/utils/liveMonitoring";
import {
  foaCanonicalTaps,
  foaOrientationElements,
  foaStereoMatrix,
} from "../../../src/webview/utils/foaMath";

export function buildFoaExportSuite(): BenchCase[] {
  const cases: BenchCase[] = [];
  const sr = 48000;

  const ch60L = seededNoiseF32(sr * 60, 701, 0.9);
  const ch60R = seededNoiseF32(sr * 60, 702, 0.9);
  const ch60_8 = Array.from({ length: 8 }, (_, idx) =>
    seededNoiseF32(sr * 60, 710 + idx, 0.8),
  );
  const ch300L = seededNoiseF32(sr * 300, 720, 0.9);
  const ch300R = seededNoiseF32(sr * 300, 721, 0.9);

  cases.push({
    id: "export.wav16.60sStereo",
    suite: "foaExport",
    warmup: 1,
    samples: 6,
    quickSamples: 2,
    fn: () => {
      const wav = encodeToWav([ch60L, ch60R], sr, 2, 16);
      return { bytes: wav.byteLength };
    },
  });

  cases.push({
    id: "export.wav24.60sStereo",
    suite: "foaExport",
    warmup: 1,
    samples: 5,
    quickSamples: 2,
    fn: () => {
      const wav = encodeToWav([ch60L, ch60R], sr, 2, 24);
      return { bytes: wav.byteLength };
    },
  });

  cases.push({
    id: "export.wav32f.60sStereo",
    suite: "foaExport",
    warmup: 1,
    samples: 5,
    quickSamples: 2,
    fn: () => {
      const wav = encodeToWav([ch60L, ch60R], sr, 2, 32);
      return { bytes: wav.byteLength };
    },
  });

  cases.push({
    id: "export.wav24.60s8ch",
    suite: "foaExport",
    warmup: 1,
    samples: 3,
    quickSamples: 1,
    fn: () => {
      const wav = encodeToWav(ch60_8, sr, 8, 24);
      return { bytes: wav.byteLength };
    },
  });

  cases.push({
    id: "export.wav16.300sStereo",
    suite: "foaExport",
    warmup: 1,
    samples: 3,
    quickSamples: 1,
    fn: () => {
      const wav = encodeToWav([ch300L, ch300R], sr, 2, 16);
      return { bytes: wav.byteLength };
    },
  });

  cases.push({
    id: "export.wav24.300sStereo",
    suite: "foaExport",
    warmup: 0,
    samples: 2,
    quickSamples: 1,
    fn: () => {
      const wav = encodeToWav([ch300L, ch300R], sr, 2, 24);
      return { bytes: wav.byteLength };
    },
  });

  {
    const hotL = seededNoiseF32(sr * 60, 730, 1.4);
    const hotR = seededNoiseF32(sr * 60, 731, 1.4);
    const hotBuf = makeFakeAudioBuffer([hotL, hotR], sr);
    cases.push({
      id: "export.overloadAttenuate.60sStereo",
      suite: "foaExport",
      warmup: 1,
      samples: 4,
      quickSamples: 2,
      fn: async () => {
        const wav = await encodeRenderedWav(
          hotBuf,
          { sampleRate: sr, bitDepth: 16, channelMode: "as_is" },
          16,
          async () => "attenuate",
        );
        return { bytes: wav?.byteLength ?? 0 };
      },
    });
  }

  cases.push({
    id: "export.midSideEncode.300sStereo",
    suite: "foaExport",
    warmup: 1,
    samples: 4,
    quickSamples: 2,
    fn: () => {
      const mid = new Float32Array(ch300L.length);
      const side = new Float32Array(ch300L.length);
      encodeMidSideTimeDomain(ch300L, ch300R, mid, side);
      return { samples: mid.length };
    },
  });

  {
    const foa = ch60_8.slice(0, 4);
    cases.push({
      id: "export.foaStereoMatrix.60s4ch",
      suite: "foaExport",
      warmup: 2,
      samples: 6,
      quickSamples: 2,
      fn: () => {
        const taps = foaCanonicalTaps("WXYZ", "N3D");
        const mat = foaStereoMatrix();
        const w = foa[taps[0].inputIndex];
        const y = foa[taps[1].inputIndex];
        const x = foa[taps[3].inputIndex];
        const gw = taps[0].gain;
        const gy = taps[1].gain;
        const gx = taps[3].gain;
        const outL = new Float32Array(w.length);
        const outR = new Float32Array(w.length);
        for (let i = 0; i < w.length; i++) {
          const base = mat[0][0] * gw * w[i] + mat[0][3] * gx * x[i];
          const side = mat[0][1] * gy * y[i];
          outL[i] = base + side;
          outR[i] = base - side;
        }
        let mSum = 0;
        for (let deg = -180; deg < 180; deg += 1) {
          const el = foaOrientationElements(deg, 15);
          mSum += el[0];
        }
        return { samples: outL.length, poseChecksum: Number(mSum.toFixed(2)) };
      },
    });
  }

  {
    cases.push({
      id: "export.alignedBufferForcedYields.60sStereo",
      suite: "foaExport",
      warmup: 1,
      samples: 4,
      quickSamples: 2,
      fn: async () => {
        const outL = new Float32Array(ch60L.length);
        const outR = new Float32Array(ch60R.length);
        let yields = 0;
        const pairs: Array<[Float32Array, Float32Array]> = [
          [ch60L, outL],
          [ch60R, outR],
        ];
        for (const [src, dst] of pairs) {
          for (let from = 0; from < src.length; from += 262144) {
            const end = Math.min(src.length, from + 262144);
            dst.set(src.subarray(from, end), from);
            yields++;
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
          }
        }
        return { yields };
      },
    });

    cases.push({
      id: "export.alignedBufferDirectCopy.60sStereo",
      suite: "foaExport",
      warmup: 1,
      samples: 6,
      quickSamples: 2,
      fn: () => {
        const outL = new Float32Array(ch60L.length);
        const outR = new Float32Array(ch60R.length);
        outL.set(ch60L);
        outR.set(ch60R);
        return { samples: outL.length + outR.length };
      },
    });
  }

  return cases;
}
