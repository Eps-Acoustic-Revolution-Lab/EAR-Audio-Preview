import Ooura from "ooura";
import type { BenchCase } from "../types";
import { seededNoiseF32 } from "../generators";
import {
  buildCqtCacheFromLayout,
  buildPazBandLayout,
  goertzelCqt,
} from "../../../src/webview/utils/goertzelCqt";
import { akimaResampleInto } from "../../../src/webview/utils/modifiedAkima";
import {
  computeListenMatchDb,
  getTotalEqResponseDb,
} from "../../../src/webview/utils/eqCanvasMath";
import { FrequencyPhaseCorrelationEngine } from "../../../src/webview/utils/frequencyPhaseCorrelation";
import {
  collectPolarSamplePoints,
  computeInstantPolarBins,
  shapePolarInstantForBallistics,
} from "../../../src/webview/utils/stereoPolarField";
import { logFreqs } from "../../../src/webview/utils/liveLogSpectrumAxis";
import { parseEqPresetFile } from "../../../src/shared/parseEqPreset";
import { fft as alignmentFft } from "../../../src/shared/alignmentFft";
import type { EqFilterBand } from "../../../src/shared/headphoneEq";

export function buildDspMathRenderSuite(): BenchCase[] {
  const cases: BenchCase[] = [];
  const sr = 48000;

  {
    const layout10 = buildPazBandLayout(10, 20000);
    const cache10 = buildCqtCacheFromLayout(layout10, sr, 4096);
    const buf = seededNoiseF32(4096, 801);
    const outDb = new Float32Array(layout10.numBins);
    cases.push({
      id: "math.goertzelCqt.lf10Hz.4096",
      suite: "dspMath",
      warmup: 10,
      samples: 60,
      quickSamples: 10,
      fn: () => {
        goertzelCqt(buf, cache10, outDb);
        return { bins: layout10.numBins, hannFloats: cache10.hannWindows.length };
      },
    });
  }

  {
    const n = 1024;
    const srcXs = new Float64Array(n);
    const srcYs = seededNoiseF32(n, 802, 45);
    for (let i = 0; i < n; i++) {
      srcXs[i] = (i + 0.5) * (sr / 2048);
    }
    const out = new Float32Array(logFreqs.length);
    cases.push({
      id: "math.akimaResampleInto.1024to300",
      suite: "dspMath",
      warmup: 20,
      samples: 150,
      quickSamples: 25,
      fn: () => {
        akimaResampleInto(srcXs, srcYs, logFreqs, out);
      },
    });
  }

  {
    const bands: EqFilterBand[] = [];
    for (let i = 0; i < 10; i++) {
      bands.push({
        enabled: true,
        type: i === 0 ? "lowshelf" : i === 9 ? "highshelf" : "peaking",
        frequency: 25 * Math.pow(800, i / 9),
        gainDb: (i % 2 === 0 ? 1 : -1) * (2.5 + i * 0.4),
        q: 0.7 + i * 0.35,
      });
    }
    const curve = new Float32Array(logFreqs.length);
    cases.push({
      id: "math.eqResponseCurve.300x10bands",
      suite: "dspMath",
      warmup: 20,
      samples: 150,
      quickSamples: 25,
      fn: () => {
        for (let i = 0; i < logFreqs.length; i++) {
          curve[i] = getTotalEqResponseDb(logFreqs[i], -3.5, bands);
        }
        const match = computeListenMatchDb(-3.5, bands);
        return { matchDb: Number(match.toFixed(3)) };
      },
    });
  }

  {
    const engine = new FrequencyPhaseCorrelationEngine();
    const l = seededNoiseF32(4096, 803);
    const r = seededNoiseF32(4096, 804);
    cases.push({
      id: "math.phaseCorrelation.fft4096",
      suite: "dspMath",
      warmup: 20,
      samples: 120,
      quickSamples: 20,
      fn: () => {
        const res = engine.computeRhoPerBin(l, r, sr);
        return { bins: res.binCount };
      },
    });
  }

  {
    const l = seededNoiseF32(4096, 805);
    const r = seededNoiseF32(4096, 806);
    const bins = new Float32Array(64);
    const scratch = new Float32Array(64);
    cases.push({
      id: "math.stereoPolarShape.64bins",
      suite: "dspMath",
      warmup: 20,
      samples: 150,
      quickSamples: 25,
      fn: () => {
        computeInstantPolarBins(l, r, bins, 4, 0.18);
        shapePolarInstantForBallistics(bins, scratch, 0.28);
        const thetas: number[] = [];
        const radii: number[] = [];
        collectPolarSamplePoints(l, r, thetas, radii, 6, 0.5);
        return { dots: thetas.length };
      },
    });
  }

  {
    const ch = seededNoiseF32(sr * 300, 807);
    const plotW = 1000;
    const maxSamplesPerColumn = 16384;
    cases.push({
      id: "math.waveformDecimate.300sFull",
      suite: "dspMath",
      warmup: 1,
      samples: 5,
      quickSamples: 2,
      fn: () => {
        const ymin = new Float32Array(plotW).fill(Number.POSITIVE_INFINITY);
        const ymax = new Float32Array(plotW).fill(Number.NEGATIVE_INFINITY);
        const n = ch.length;
        for (let col = 0; col < plotW; col++) {
          const t0i = Math.floor((col / plotW) * n);
          const t1i = Math.min(n, Math.ceil(((col + 1) / plotW) * n));
          const span = Math.max(1, t1i - t0i);
          const step = Math.max(1, Math.ceil(span / maxSamplesPerColumn));
          for (let k = t0i; k < t1i; k += step) {
            const v = ch[k];
            if (v < ymin[col]) {
              ymin[col] = v;
            }
            if (v > ymax[col]) {
              ymax[col] = v;
            }
          }
        }
        return { plotW, totalScanned: n };
      },
    });
  }

  {
    const apoLines = ["Preamp: -4.2 dB"];
    for (let i = 1; i <= 10; i++) {
      apoLines.push(`Filter ${i}: ON PK Fc ${30 * i * i} Hz Gain ${(i % 2 ? 1 : -1) * 2.1} dB Q 1.41`);
    }
    const apoText = apoLines.join("\n");
    const jsonPreset = JSON.stringify(parseEqPresetFile(apoText, "demo.txt"));
    cases.push({
      id: "math.parseEqPreset.1000x",
      suite: "dspMath",
      warmup: 2,
      samples: 15,
      quickSamples: 4,
      fn: () => {
        let count = 0;
        for (let i = 0; i < 500; i++) {
          count += parseEqPresetFile(apoText, "demo.txt").filters.length;
          count += parseEqPresetFile(jsonPreset, "demo.json").filters.length;
        }
        return { parsedFilters: count };
      },
    });
  }

  {
    const n = 65536;
    const base = seededNoiseF32(n, 808);
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    const ooura = new Ooura(n, { type: "real", radix: 4 });
    const d = ooura.scalarArrayFactory();
    const oRe = ooura.vectorArrayFactory();
    const oIm = ooura.vectorArrayFactory();

    cases.push({
      id: "math.alignmentComplexFft.65536",
      suite: "dspMath",
      warmup: 3,
      samples: 20,
      quickSamples: 5,
      fn: () => {
        re.set(base);
        im.fill(0);
        alignmentFft(re, im, false);
        return { n };
      },
    });

    cases.push({
      id: "math.oouraRealFft.65536",
      suite: "dspMath",
      warmup: 3,
      samples: 20,
      quickSamples: 5,
      fn: () => {
        d.set(base);
        ooura.fft(d.buffer, oRe.buffer, oIm.buffer);
        return { n };
      },
    });
  }

  return cases;
}
