/**
 * Deterministic physics-driven SVG showcase generator for EAR Audio Preview.
 *
 * Imports and executes EAR's real TypeScript visual/DSP engines in-memory:
 *  - src/webview/utils/pixelMatrixRipple.ts (Gaussian-cosine + harmonic echo wavefront)
 *  - src/webview/utils/liveBallistics.ts    (IEC 60268-18 attack/release & PPM peak-hold)
 *  - src/webview/utils/stereoPolarField.ts  (180-deg stereo azimuth & polar bin RMS)
 *  - src/webview/utils/uiTheme.ts           (Mineral Emerald studio palette tokens)
 *  - src/webview/utils/pixelIcons.ts        (24x24 pixelart icons)
 *  - ooura                                  (real radix-2 FFT for spectrogram & live spectrum)
 *
 * Every animated curve in assets/demos/ear-showcase.svg is computed from a single
 * 12.0s seamless looping stereo audio program passed through these engines, then
 * baked into GPU-composited pure CSS @keyframes (zero runtime JS, GitHub-safe).
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import Ooura from "ooura";
import ts from "typescript";

const require = createRequire(import.meta.url);
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const OUTPUT_PATH = path.join(ROOT, "assets/demos/ear-showcase.svg");
const { version: VERSION } = JSON.parse(
  readFileSync(path.join(ROOT, "package.json"), "utf8"),
);

// ── 1. In-memory TypeScript engine loader (works on Node 18/20/22/24) ────────
const tsModuleCache = new Map();

function loadTsModule(relPath) {
  const absPath = path.resolve(ROOT, relPath);
  if (tsModuleCache.has(absPath)) {
    return tsModuleCache.get(absPath).exports;
  }
  const source = readFileSync(absPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: absPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  tsModuleCache.set(absPath, mod);

  const localRequire = (specifier) => {
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      const base = path.resolve(path.dirname(absPath), specifier);
      const tsFile = base.endsWith(".ts") ? base : `${base}.ts`;
      if (existsSync(tsFile)) {
        return loadTsModule(path.relative(ROOT, tsFile));
      }
    }
    return require(specifier);
  };

  const fn = vm.runInThisContext(
    `(function(exports, require, module, __filename, __dirname) {\n${outputText}\n})`,
    { filename: absPath },
  );
  fn(mod.exports, localRequire, mod, absPath, path.dirname(absPath));
  return mod.exports;
}

const uiThemeMod = loadTsModule("src/webview/utils/uiTheme.ts");
const rippleMod = loadTsModule("src/webview/utils/pixelMatrixRipple.ts");
const ballisticsMod = loadTsModule("src/webview/utils/liveBallistics.ts");
const polarMod = loadTsModule("src/webview/utils/stereoPolarField.ts");
const iconsMod = loadTsModule("src/webview/utils/pixelIcons.ts");

const THEME = uiThemeMod.getUiThemeSpec("emerald");
const {
  evaluateRippleProgress,
  evaluateRippleEnvelope,
  evaluateRippleWave,
} = rippleMod;
const { emaDecayFromTimeConstant, releaseTimeConstantSec } = ballisticsMod;
const { computeInstantPolarBins, interpolatePolarRmsAtAngle } = polarMod;
const { PIXEL_ICON_HEADPHONE } = iconsMod;

// ── 2. Constants & formatting helpers ────────────────────────────────────────
const W = 960;
const H = 440;
const LOOP_SEC = 12.0;
const SAMPLE_RATE = 48000;
const SIM_FPS = 30;
const SIM_FRAMES = Math.round(LOOP_SEC * SIM_FPS); // 360 frames
const FFT_SIZE = 1024;

const n1 = (v) => Number(v.toFixed(1));
const n2 = (v) => Number(v.toFixed(2));
const n3 = (v) => Number(v.toFixed(3));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function smootherstep(u) {
  const x = clamp(u, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

function cubicEaseOut(u) {
  const x = clamp(u, 0, 1);
  return 1 - (1 - x) ** 3;
}

function rrectPath(x, y, w, h, r = 1.4) {
  const rr = Math.min(r, w / 2, h / 2);
  const x0 = n1(x);
  const y0 = n1(y);
  const iw = n1(w - 2 * rr);
  const ih = n1(h - 2 * rr);
  const rk = n1(rr);
  if (rk <= 0.1) {
    return `M${x0} ${y0}h${n1(w)}v${n1(h)}h-${n1(w)}z`;
  }
  return `M${n1(x + rr)} ${y0}h${iw}q${rk} 0 ${rk} ${rk}v${ih}q0 ${rk}-${rk} ${rk}h-${iw}q-${rk} 0-${rk}-${rk}v-${ih}q0-${rk} ${rk}-${rk}z`;
}

function sqPath(x, y, w, h = w) {
  return `M${n1(x)} ${n1(y)}h${n1(w)}v${n1(h)}h-${n1(w)}z`;
}

// Keyframe deduplication & emission helper (keeps CSS compact without losing physics)
function emitKeyframes(name, samples, formatter, eps = 0.01) {
  const kept = [0];
  for (let i = 1; i < samples.length - 1; i++) {
    const prev = samples[kept[kept.length - 1]];
    const curr = samples[i];
    const next = samples[i + 1];
    const span = next.t - prev.t;
    const frac = span > 1e-9 ? (curr.t - prev.t) / span : 0;
    const interp = prev.v + (next.v - prev.v) * frac;
    const isExtremum =
      (curr.v >= prev.v && curr.v >= next.v && curr.v - Math.min(prev.v, next.v) > eps) ||
      (curr.v <= prev.v && curr.v <= next.v && Math.max(prev.v, next.v) - curr.v > eps);
    const isEdge =
      (prev.v <= eps && curr.v > eps) ||
      (curr.v > eps && next.v <= eps) ||
      (curr.v <= eps && prev.v > eps);
    if (isExtremum || isEdge || Math.abs(curr.v - interp) > eps) {
      kept.push(i);
    }
  }
  kept.push(samples.length - 1);

  const stops = kept.map((idx) => {
    const s = samples[idx];
    const p = idx === 0 ? "0%" : idx === samples.length - 1 ? "100%" : `${n1(s.t * 100)}%`;
    return `${p}{${formatter(s.v)}}`;
  });
  return `@keyframes ${name}{${stops.join("")}}`;
}

// ── 3. Seamless 12.0s Periodic Stereo Audio Synthesis (48 kHz) ───────────────
// Sculpted to match the velocity envelope:
//  - 0.0..1.4s : calm low-level ambient breath (slow start)
//  - 1.4..4.8s : Act I  (STFT): punchy kicks + harmonic synth arpeggios + crisp hi-hats
//  - 4.8..8.0s : Act II (Compare): 4 stems (Ref / Bright / Warm Sub / Wide) in sync
//  - 8.0..10.6s: Act III(Live Spec): wide stereo panning + side shimmer + mid punch
//  - 10.6..12.0s: smooth C2 decay tail returning to exact t = 0.0s floor
function synthesizeProgramAudio() {
  const totalSamples = Math.round(LOOP_SEC * SAMPLE_RATE);
  const masterL = new Float32Array(totalSamples);
  const masterR = new Float32Array(totalSamples);
  const stems = [
    { name: "REF", sub: "Master", bass: 1.0, tone: 1.0, width: 1.0, air: 0.9, L: new Float32Array(totalSamples), R: new Float32Array(totalSamples) },
    { name: "MIX A", sub: "Bright", bass: 0.72, tone: 1.95, width: 1.2, air: 1.75, L: new Float32Array(totalSamples), R: new Float32Array(totalSamples) },
    { name: "MIX B", sub: "Warm Sub", bass: 1.38, tone: 0.42, width: 0.68, air: 0.3, L: new Float32Array(totalSamples), R: new Float32Array(totalSamples) },
    { name: "MIX C", sub: "Wide", bass: 0.86, tone: 1.3, width: 2.4, air: 1.4, L: new Float32Array(totalSamples), R: new Float32Array(totalSamples) },
  ];

  // Musical modal sequence across 16th/8th notes (produces clear STFT harmonic ridges!)
  const midiNotes = [
    45, 52, 57, 60, 64, 67, 64, 60,
    41, 48, 53, 57, 60, 65, 60, 57,
    43, 50, 55, 59, 62, 67, 71, 67,
    45, 52, 57, 64, 69, 64, 60, 55,
  ];
  const stepSec = 0.25; // 120 BPM 8th notes (exact integer 48 steps in 12.0s)
  let rng = 0x51a7c3d1;

  for (let i = 0; i < totalSamples; i++) {
    const t = i / SAMPLE_RATE;

    // Smooth global macro energy envelope: calm at 0s & 12s, full energy in the middle
    const introRise = smootherstep((t - 0.65) / 1.05);
    const outroFall = 1 - smootherstep((t - 10.1) / 1.05);
    const activeEnv = introRise * outroFall;

    // Gentle low-level breathing floor (-38 dBFS) at t=0 and t=12s (exact integer cycles)
    const breathAmp = 0.014 + 0.006 * Math.cos((2 * Math.PI * t) / LOOP_SEC);
    const padL = breathAmp * Math.sin(2 * Math.PI * 55 * t) + breathAmp * 0.4 * Math.sin(2 * Math.PI * 110 * t);
    const padR = breathAmp * Math.sin(2 * Math.PI * 55 * t + 0.14) + breathAmp * 0.4 * Math.sin(2 * Math.PI * 110 * t - 0.2);

    const beat = t % 0.5;
    const barBeat = Math.floor((t % 2.0) / 0.5);
    const stepIdx = Math.floor(t / stepSec);
    const stepAge = t - stepIdx * stepSec;

    // Studio kick with realistic pitch sweep (175 Hz -> 46 Hz)
    const kickAccent = barBeat === 0 ? 1.0 : barBeat === 2 ? 0.9 : 0.62;
    const kickPhase = 2 * Math.PI * (46 * beat + (130 / 32) * (1 - Math.exp(-32 * beat)));
    const kick =
      kickAccent *
      0.38 *
      Math.sin(kickPhase) *
      Math.min(1, beat / 0.0025) *
      Math.exp(-13.0 * beat);

    // Crisp snare/clap transient on backbeats 1 and 3
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    const white = (rng / 0xffffffff) * 2 - 1;
    const snareHit = barBeat === 1 || barBeat === 3 ? 1 : 0;
    const snare =
      snareHit *
      Math.min(1, beat / 0.002) *
      (0.20 * Math.sin(2 * Math.PI * 210 * beat) * Math.exp(-24 * beat) +
        0.19 * white * Math.exp(-18 * beat));

    // Metallic 16th-note hi-hat air energy (4 kHz - 14 kHz)
    const hatAge = t % 0.125;
    const hatAccent = Math.floor(t / 0.125) % 2 === 0 ? 0.14 : 0.08;
    const hat =
      hatAccent *
      white *
      Math.exp(-46 * hatAge) *
      (0.55 + 0.45 * Math.sin(2 * Math.PI * 7200 * hatAge));

    // Rich harmonic synthesizer arpeggio (clear overtones in STFT & CQT spectrum)
    const midi = midiNotes[stepIdx % midiNotes.length];
    const f0 = 440 * 2 ** ((midi - 69) / 12);
    const nEnv =
      Math.min(1, stepAge / 0.01) *
      Math.min(1, (stepSec - stepAge) / 0.022) *
      Math.exp(-3.1 * stepAge);
    const ph = 2 * Math.PI * f0 * stepAge;
    const body =
      nEnv *
      (0.25 * Math.sin(ph) + 0.16 * Math.sin(2 * ph) + 0.11 * Math.sin(3 * ph));
    const upper =
      nEnv *
      (0.11 * Math.sin(4 * ph + 0.4) +
        0.085 * Math.sin(6 * ph) +
        0.065 * Math.sin(9 * ph + 1.1) +
        0.048 * Math.sin(13 * ph));

    // Stereo field choreography — dramatic in Act III (7.8..10.7s)
    let pan = 0.28 * Math.sin((2 * Math.PI * t) / 3.0);
    let sideBoost = 1.05;
    if (t >= 7.8 && t <= 10.75) {
      const u3 = (t - 7.8) / 2.95;
      if (u3 < 0.30) {
        pan = -0.82 * Math.sin((u3 / 0.30) * Math.PI);
        sideBoost = 1.75;
      } else if (u3 < 0.60) {
        pan = 0.35 * Math.sin(u3 * 18);
        sideBoost = 2.75;
      } else if (u3 < 0.82) {
        pan = 0.05 * Math.sin(u3 * 12);
        sideBoost = 0.38;
      } else {
        pan = 0.72 * Math.sin(((u3 - 0.82) / 0.18) * Math.PI);
        sideBoost = 2.0;
      }
    }

    const sideSignal =
      sideBoost *
      (nEnv * 0.13 * Math.sin(2 * Math.PI * (f0 * 2.012) * stepAge + 0.9) +
        hat * 0.82 +
        snare * 0.36);

    const gL = Math.cos(((pan + 1) * Math.PI) / 4);
    const gR = Math.sin(((pan + 1) * Math.PI) / 4);

    // Master L/R calibrated so normal RMS sits at -16..-10 dBFS and transients kiss -5..-2 dBFS!
    const midCore = kick + body + snare * 0.62;
    const rawL = padL + activeEnv * (midCore * gL * 1.15 + upper * gL + sideSignal);
    const rawR = padR + activeEnv * (midCore * gR * 1.15 + upper * gR - sideSignal * 0.84);

    masterL[i] = clamp(rawL, -0.92, 0.92);
    masterR[i] = clamp(rawR, -0.92, 0.92);

    // 4 synchronized stems for Act II comparison
    for (let s = 0; s < stems.length; s++) {
      const st = stems[s];
      const sMid = st.bass * (kick + body) + st.tone * upper + snare * 0.55;
      const sSide = st.width * sideSignal * 0.68 + st.air * hat;
      st.L[i] = clamp(padL + activeEnv * (sMid + sSide), -0.92, 0.92);
      st.R[i] = clamp(padR + activeEnv * (sMid - sSide * 0.8), -0.92, 0.92);
    }
  }

  return { masterL, masterR, stems, totalSamples };
}

// ── 4. Run Real EAR Physics & DSP Engines Across All Frames ──────────────────
function simulateAllInstruments(audio) {
  const { masterL, masterR, stems, totalSamples } = audio;
  const ooura = new Ooura(FFT_SIZE, { type: "real", radix: 4 });
  const hann = new Float64Array(FFT_SIZE);
  let hannSum = 0;
  for (let i = 0; i < FFT_SIZE; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
    hannSum += hann[i];
  }
  const fftNorm = 2 / hannSum;
  const fftInL = ooura.scalarArrayFactory();
  const fftInR = ooura.scalarArrayFactory();
  const reL = ooura.vectorArrayFactory();
  const imL = ooura.vectorArrayFactory();
  const reR = ooura.vectorArrayFactory();
  const imR = ooura.vectorArrayFactory();
  const magDb = new Float32Array(FFT_SIZE / 2 + 1);

  const dtSec = 1 / SIM_FPS;
  const meterAttackDecay = emaDecayFromTimeConstant(0.05, dtSec);
  const meterReleaseDecay = emaDecayFromTimeConstant(releaseTimeConstantSec(16), dtSec);
  const specAttackDecay = emaDecayFromTimeConstant(0.032, dtSec);
  const specReleaseDecay = emaDecayFromTimeConstant(releaseTimeConstantSec(17), dtSec);
  const polarAttackDecay = emaDecayFromTimeConstant(0.045, dtSec);
  const polarReleaseDecay = emaDecayFromTimeConstant(releaseTimeConstantSec(14), dtSec);

  const DB_MIN = -60;
  const DB_MAX = 6;
  const PEAK_HOLD_MS = 680;
  const SPEC_COLS = 30;
  const SPEC_MIN_HZ = 28;
  const SPEC_MAX_HZ = 18000;
  const POLAR_BINS = 60;

  const makeMeterState = () => ({
    smoothedRms: DB_MIN,
    smoothedPeak: DB_MIN,
    peakHold: DB_MIN,
    peakHoldUntilMs: 0,
  });

  const meterL = makeMeterState();
  const meterR = makeMeterState();
  const stemMeters = stems.map(() => ({ rms: DB_MIN, peak: DB_MIN }));
  const specEma = new Float32Array(SPEC_COLS).fill(-84);
  const specPeakHold = new Float32Array(SPEC_COLS).fill(-84);
  const specHoldUntil = new Float64Array(SPEC_COLS).fill(0);
  const polarInst = new Float32Array(POLAR_BINS);
  const polarSmooth = new Float32Array(POLAR_BINS);
  let corrSmooth = 0.72;
  let envL = 0;
  let envR = 0;

  const frames = [];
  const winL = new Float32Array(FFT_SIZE);
  const winR = new Float32Array(FFT_SIZE);

  // Warm-up pass (last 2.5s of loop) so t=0 and t=12s match in exact steady-state!
  const warmupFrames = Math.round(2.5 * SIM_FPS);
  const totalSteps = warmupFrames + SIM_FRAMES;

  for (let step = 0; step < totalSteps; step++) {
    const f = (step - warmupFrames + SIM_FRAMES * 4) % SIM_FRAMES;
    const t = f / SIM_FPS;
    const nowMs = step * dtSec * 1000;
    const centerSample = Math.floor(t * SAMPLE_RATE);

    for (let k = 0; k < FFT_SIZE; k++) {
      const idx = (centerSample - FFT_SIZE + k + totalSamples) % totalSamples;
      const l = masterL[idx];
      const r = masterR[idx];
      winL[k] = l;
      winR[k] = r;
      fftInL[k] = l * hann[k];
      fftInR[k] = r * hann[k];
    }

    // 1) Real IEC 60268-18 / PPM Level Meter Ballistics
    const stepChannel = (buf, st) => {
      let sumSq = 0;
      let peak = 0;
      for (let k = 0; k < buf.length; k++) {
        const s = buf[k];
        sumSq += s * s;
        const a = Math.abs(s);
        if (a > peak) peak = a;
      }
      const rmsDb = 20 * Math.log10(Math.max(Math.sqrt(sumSq / buf.length), 1e-6));
      const peakDb = 20 * Math.log10(Math.max(peak, 1e-6));

      st.smoothedRms =
        rmsDb >= st.smoothedRms
          ? st.smoothedRms * meterAttackDecay + rmsDb * (1 - meterAttackDecay)
          : st.smoothedRms * meterReleaseDecay + rmsDb * (1 - meterReleaseDecay);
      st.smoothedPeak =
        peakDb >= st.smoothedPeak
          ? peakDb
          : st.smoothedPeak * meterReleaseDecay + peakDb * (1 - meterReleaseDecay);
      if (peakDb > st.peakHold) {
        st.peakHold = peakDb;
        st.peakHoldUntilMs = nowMs + PEAK_HOLD_MS;
      } else if (nowMs >= st.peakHoldUntilMs) {
        st.peakHold = st.peakHold * meterReleaseDecay + DB_MIN * (1 - meterReleaseDecay);
      }
    };
    stepChannel(winL, meterL);
    stepChannel(winR, meterR);

    // Stem mini-meters
    for (let s = 0; s < stems.length; s++) {
      let peak = 0;
      for (let k = 0; k < 512; k++) {
        const idx = (centerSample - 512 + k + totalSamples) % totalSamples;
        const a = Math.abs(0.5 * (stems[s].L[idx] + stems[s].R[idx]));
        if (a > peak) peak = a;
      }
      const peakDb = 20 * Math.log10(Math.max(peak, 1e-6));
      const sm = stemMeters[s];
      sm.peak =
        peakDb >= sm.peak
          ? peakDb
          : sm.peak * meterReleaseDecay + peakDb * (1 - meterReleaseDecay);
    }

    // 2) Real ooura FFT -> magnitude spectrum in dBFS
    ooura.fft(fftInL.buffer, reL.buffer, imL.buffer);
    ooura.fft(fftInR.buffer, reR.buffer, imR.buffer);
    const half = FFT_SIZE / 2;
    for (let b = 0; b <= half; b++) {
      const mL = Math.hypot(reL[b], imL[b]) * fftNorm;
      const mR = Math.hypot(reR[b], imR[b]) * fftNorm;
      magDb[b] = 20 * Math.log10(Math.max(Math.max(mL, mR), 1e-6));
    }

    // 30-column log-frequency spectrum with perceptual studio tilt + real ballistics
    const df = SAMPLE_RATE / FFT_SIZE;
    const logMin = Math.log10(SPEC_MIN_HZ);
    const logMax = Math.log10(SPEC_MAX_HZ);
    const specColsNorm = new Float32Array(SPEC_COLS);
    const specHoldNorm = new Float32Array(SPEC_COLS);
    for (let c = 0; c < SPEC_COLS; c++) {
      const fLo = 10 ** (logMin + (c / SPEC_COLS) * (logMax - logMin));
      const fHi = 10 ** (logMin + ((c + 1) / SPEC_COLS) * (logMax - logMin));
      const i0 = Math.max(1, Math.floor(fLo / df));
      const i1 = Math.min(half, Math.max(i0, Math.ceil(fHi / df)));
      let peakDb = -90;
      for (let b = i0; b <= i1; b++) {
        if (magDb[b] > peakDb) peakDb = magDb[b];
      }
      const fMid = Math.sqrt(fLo * fHi);
      const tiltDb = 2.8 * Math.log2(fMid / 320);
      const tilted = clamp(peakDb + tiltDb, -84, 0);

      specEma[c] =
        tilted >= specEma[c]
          ? specEma[c] * specAttackDecay + tilted * (1 - specAttackDecay)
          : specEma[c] * specReleaseDecay + tilted * (1 - specReleaseDecay);
      if (tilted > specPeakHold[c]) {
        specPeakHold[c] = tilted;
        specHoldUntil[c] = nowMs + 540;
      } else if (nowMs >= specHoldUntil[c]) {
        specPeakHold[c] = specPeakHold[c] * specReleaseDecay + -84 * (1 - specReleaseDecay);
      }
      specColsNorm[c] = clamp((specEma[c] + 68) / 58, 0, 1);
      specHoldNorm[c] = clamp((specPeakHold[c] + 68) / 58, 0, 1);
    }

    // 3) Real Stereo Polar Field + Phase Correlation
    computeInstantPolarBins(winL, winR, polarInst, 4, 0.22);
    for (let b = 0; b < POLAR_BINS; b++) {
      const v = Math.min(1, polarInst[b] * 2.25);
      polarSmooth[b] =
        v >= polarSmooth[b]
          ? polarSmooth[b] * polarAttackDecay + v * (1 - polarAttackDecay)
          : polarSmooth[b] * polarReleaseDecay + v * (1 - polarReleaseDecay);
    }

    const nL = clamp((meterL.smoothedRms + 50) / 40, 0, 1);
    const nR = clamp((meterR.smoothedRms + 50) / 40, 0, 1);
    envL = envL * 0.55 + nL * 0.45;
    envR = envR * 0.55 + nR * 0.45;

    let sumLR = 0;
    let sumL2 = 0;
    let sumR2 = 0;
    for (let k = 0; k < FFT_SIZE; k++) {
      sumLR += winL[k] * winR[k];
      sumL2 += winL[k] * winL[k];
      sumR2 += winR[k] * winR[k];
    }
    const instCorr = sumL2 > 1e-12 && sumR2 > 1e-12 ? sumLR / Math.sqrt(sumL2 * sumR2) : 1;
    corrSmooth = corrSmooth * 0.72 + instCorr * 0.28;

    if (step >= warmupFrames) {
      frames.push({
        t,
        u: t / LOOP_SEC,
        meterL: {
          rmsNorm: clamp((meterL.smoothedRms - DB_MIN) / (DB_MAX - DB_MIN), 0, 1),
          peakNorm: clamp((meterL.smoothedPeak - DB_MIN) / (DB_MAX - DB_MIN), 0, 1),
          holdNorm: clamp((meterL.peakHold - DB_MIN) / (DB_MAX - DB_MIN), 0, 1),
        },
        meterR: {
          rmsNorm: clamp((meterR.smoothedRms - DB_MIN) / (DB_MAX - DB_MIN), 0, 1),
          peakNorm: clamp((meterR.smoothedPeak - DB_MIN) / (DB_MAX - DB_MIN), 0, 1),
          holdNorm: clamp((meterR.peakHold - DB_MIN) / (DB_MAX - DB_MIN), 0, 1),
        },
        stemPeaks: stemMeters.map((sm) => clamp((sm.peak - DB_MIN) / (DB_MAX - DB_MIN), 0, 1)),
        specCols: specColsNorm,
        specHold: specHoldNorm,
        polarBins: new Float32Array(polarSmooth),
        envL,
        envR,
        corr: clamp(corrSmooth, -1, 1),
        magDb: new Float32Array(magDb),
      });
    }
  }

  return frames;
}

// ── 5. Build Real Spectrogram, F0 Trace & Multi-Track Waveforms ──────────────
function buildAct1SpectrogramAndWave(audio, frames) {
  const { masterL, masterR, totalSamples } = audio;
  const startSec = 1.45;
  const endSec = 4.75;
  const plotX = 32;
  const plotW = 816;

  // Dual waveform (102 crisp pixel bars) + Momentary LUFS trace
  const waveCols = 102;
  const waveMidY = 108;
  const waveMaxH = 33;
  const waveDim = [];
  const waveLit = [];
  const lufsPts = [];
  for (let c = 0; c < waveCols; c++) {
    const u = c / (waveCols - 1);
    const t0 = startSec + u * (endSec - startSec);
    const t1 = startSec + Math.min(1, (c + 1) / waveCols) * (endSec - startSec);
    const s0 = Math.floor(t0 * SAMPLE_RATE);
    const s1 = Math.max(s0 + 1, Math.floor(t1 * SAMPLE_RATE));
    let pk = 0;
    let sumSq = 0;
    for (let s = s0; s < s1; s++) {
      const idx = s % totalSamples;
      const m = 0.5 * (masterL[idx] + masterR[idx]);
      const a = Math.abs(m);
      if (a > pk) pk = a;
      sumSq += m * m;
    }
    const rms = Math.sqrt(sumSq / (s1 - s0));
    const x = plotX + c * 8;
    const hPk = Math.max(2, Math.round(clamp(pk * 1.28, 0, 1) * waveMaxH));
    const hRms = Math.max(1, Math.round(clamp(rms * 1.65, 0, 1) * waveMaxH));
    waveDim.push(sqPath(x, waveMidY - hPk, 5, hPk * 2));
    waveLit.push(sqPath(x + 1, waveMidY - hRms, 3, hRms * 2));

    const lufsNorm = clamp((20 * Math.log10(Math.max(rms, 1e-4)) + 34) / 26, 0.08, 0.94);
    lufsPts.push(`${n1(x + 2.5)},${n1(waveMidY + 29 - lufsNorm * 54)}`);
  }

  // Real FFT Hybrid Spectrogram (82 cols x 20 rows, crisp integer square pixel cells!)
  const specCols = 82;
  const specRows = 20;
  const specTop = 166;
  const specColPitch = plotW / specCols;
  const specRowPitch = 7.6;
  const df = SAMPLE_RATE / FFT_SIZE;
  const buckets = [[], [], [], []];
  const f0Pts = [];

  for (let c = 0; c < specCols; c++) {
    const u = c / (specCols - 1);
    const t = startSec + u * (endSec - startSec);
    const frameIdx = clamp(Math.round(t * SIM_FPS), 0, frames.length - 1);
    const mag = frames[frameIdx].magDb;
    const x = plotX + c * specColPitch;
    let f0Row = 14;
    let f0Energy = -999;

    for (let r = 0; r < specRows; r++) {
      // Hybrid frequency scale (linear-ish below 600 Hz, log above 600 Hz)
      const rowU = 1 - r / (specRows - 1);
      const hz =
        rowU < 0.36
          ? 40 + (rowU / 0.36) * 560
          : 600 * (14000 / 600) ** ((rowU - 0.36) / 0.64);
      const bin = clamp(Math.round(hz / df), 1, mag.length - 1);
      const bLo = Math.max(1, bin - 1);
      const bHi = Math.min(mag.length - 1, bin + 1);
      let peakDb = -96;
      for (let b = bLo; b <= bHi; b++) {
        if (mag[b] > peakDb) peakDb = mag[b];
      }
      // Track dominant mid/low harmonic for F0 ridge overlay (120..1800 Hz)
      if (hz >= 110 && hz <= 1600 && peakDb > f0Energy) {
        f0Energy = peakDb;
        f0Row = r;
      }
      const energy = clamp((peakDb + 56 + rowU * 17) / 44, 0, 1);
      const bucket = Math.min(3, Math.floor((energy - 0.16) * 4.5));
      if (bucket >= 0) {
        buckets[bucket].push(sqPath(x + 1, specTop + r * specRowPitch + 1, specColPitch - 2.4, 5.4));
      }
    }
    f0Pts.push(`${n1(x + specColPitch * 0.5)},${n1(specTop + f0Row * specRowPitch + 3.6)}`);
  }

  return { waveDim, waveLit, lufsPts, buckets, f0Pts };
}

function buildAct2ComparisonWaveforms(audio) {
  const { stems, totalSamples } = audio;
  const startSec = 4.75;
  const endSec = 7.95;
  const cols = 64;
  const trackX = 98;
  const trackW = 470;
  const colStep = trackW / cols;

  return stems.map((st, idx) => {
    const cy = 98 + idx * 64;
    const bars = [];
    const cores = [];
    for (let c = 0; c < cols; c++) {
      const t0 = startSec + (c / cols) * (endSec - startSec);
      const t1 = startSec + ((c + 1) / cols) * (endSec - startSec);
      const s0 = Math.floor(t0 * SAMPLE_RATE);
      const s1 = Math.max(s0 + 1, Math.floor(t1 * SAMPLE_RATE));
      let pk = 0;
      let rmsSq = 0;
      for (let s = s0; s < s1; s++) {
        const i = s % totalSamples;
        const v = 0.5 * (st.L[i] + st.R[i]);
        const a = Math.abs(v);
        if (a > pk) pk = a;
        rmsSq += v * v;
      }
      const hPk = Math.max(2, Math.round(clamp(pk * 1.28, 0, 1) * 20));
      const hRms = Math.max(1, Math.round(clamp(Math.sqrt(rmsSq / (s1 - s0)) * 1.85, 0, 1) * 18));
      const x = trackX + c * colStep;
      bars.push(sqPath(x, cy - hPk, 4.4, hPk * 2));
      cores.push(sqPath(x + 1, cy - hRms, 2.4, hRms * 2));
    }
    return { name: st.name, sub: st.sub, cy, bars, cores };
  });
}

// ── 6. Build Real PixelMatrixRipple Wavefront Shells ─────────────────────────
// Crisp integer square pixel lattice matching pixelMatrixRipple.ts (fillRect)
function buildPixelMatrixRippleLayer() {
  const ox = 444;
  const oy = 218;
  const pitch = 14;
  const cellSz = 8;
  const shellCount = 24;
  const maxR = Math.hypot(Math.max(ox, W - ox), Math.max(oy, H - oy));
  const shellStep = maxR / shellCount;

  const shells = Array.from({ length: shellCount }, (_, i) => ({
    rMid: (i + 0.5) * shellStep,
    cells: [],
  }));

  for (let y = 54; y <= 380; y += pitch) {
    for (let x = 22; x <= 866; x += pitch) {
      const dist = Math.hypot(x + cellSz * 0.5 - ox, y + cellSz * 0.5 - oy);
      const s = Math.min(shellCount - 1, Math.floor(dist / shellStep));
      shells[s].cells.push(sqPath(x, y, cellSz, cellSz));
    }
  }

  // 4 physically simulated Gaussian-cosine + harmonic echo ripples
  const rippleEvents = [
    { start: 0.70, dur: 1.38, dir: "outward", amp: 0.88, sigma: 54 }, // Ignition swell
    { start: 4.48, dur: 0.88, dir: "outward", amp: 0.74, sigma: 48 }, // Act I -> II
    { start: 7.72, dur: 0.88, dir: "outward", amp: 0.76, sigma: 48 }, // Act II -> III
    { start: 10.52, dur: 1.32, dir: "inward", amp: 0.86, sigma: 54 }, // Convergence return
  ];

  const cssRules = [];
  const pathEls = [];

  for (let s = 0; s < shellCount; s++) {
    const sh = shells[s];
    if (sh.cells.length === 0) continue;

    const sampleTimes = new Set([0, LOOP_SEC]);
    for (const ev of rippleEvents) {
      sampleTimes.add(Math.max(0, ev.start - 0.04));
      const steps = 22;
      for (let k = 0; k <= steps; k++) {
        sampleTimes.add(clamp(ev.start + (k / steps) * ev.dur, 0, LOOP_SEC));
      }
      sampleTimes.add(Math.min(LOOP_SEC, ev.start + ev.dur + 0.04));
    }
    const sorted = Array.from(sampleTimes).sort((a, b) => a - b);

    const samples = sorted.map((sec) => {
      let intensity = 0;
      for (const ev of rippleEvents) {
        if (sec >= ev.start && sec <= ev.start + ev.dur) {
          const lt = (sec - ev.start) / ev.dur;
          const env = evaluateRippleEnvelope(lt);
          const prog = evaluateRippleProgress(lt, ev.dir);
          const minR = -ev.sigma * 0.6;
          const endR = maxR + ev.sigma * 1.4;
          const radius = minR + (endR - minR) * prog;
          const wave = evaluateRippleWave(sh.rMid, radius, ev.sigma, ev.dir);
          intensity = Math.max(intensity, wave * env * ev.amp);
        }
      }
      return { t: sec / LOOP_SEC, v: clamp(intensity, 0, 1) };
    });

    const kfName = `rip${s}`;
    cssRules.push(emitKeyframes(kfName, samples, (v) => `opacity:${n2(v)}`, 0.018));
    const fill = s % 3 === 0 ? THEME.accentBright : THEME.accent;
    pathEls.push(
      `<path class="m rip-sh" style="animation-name:${kfName}" fill="${fill}" d="${sh.cells.join("")}"/>`,
    );
  }

  return { css: cssRules.join("\n"), markup: pathEls.join("\n") };
}

// ── 7. Build Real 180-Deg Polar Dot-Matrix Stereo Stage (Act III) ────────────
function buildPolarStereoStage(frames) {
  const cx = 186;
  const cy = 282;
  const maxR = 132;
  const minR = 26;
  const pitch = 10;
  const cellSz = 6.6;
  const cornerR = 1.6;

  const sectorRanges = [
    { id: "sl", minDeg: -90, maxDeg: -56, midDeg: -73 },
    { id: "l", minDeg: -56, maxDeg: -18, midDeg: -37 },
    { id: "m", minDeg: -18, maxDeg: 18, midDeg: 0 },
    { id: "r", minDeg: 18, maxDeg: 56, midDeg: 37 },
    { id: "sr", minDeg: 56, maxDeg: 90, midDeg: 73 },
  ];
  const rings = 7;

  const buckets = Array.from({ length: sectorRanges.length }, () =>
    Array.from({ length: rings }, () => []),
  );
  const dimAll = [];

  const halfCols = Math.floor(maxR / pitch);
  const maxRows = Math.floor(maxR / pitch);
  for (let r = 1; r <= maxRows; r++) {
    const dy = r * pitch - 3;
    const py = cy - dy;
    for (let c = -halfCols; c <= halfCols; c++) {
      const dx = c * pitch;
      const px = cx + dx;
      const dist = Math.hypot(dx, dy);
      if (dist < minR || dist > maxR - 2) continue;
      const deg = (Math.atan2(dx, Math.max(0.001, dy)) * 180) / Math.PI;
      const rNorm = (dist - minR) / Math.max(1, maxR - minR);
      const ringIdx = Math.min(rings - 1, Math.floor(rNorm * rings));
      let secIdx = 2;
      for (let si = 0; si < sectorRanges.length; si++) {
        if (deg >= sectorRanges[si].minDeg && deg <= sectorRanges[si].maxDeg) {
          secIdx = si;
          break;
        }
      }
      const rx = px - cellSz / 2;
      const ry = py - cellSz / 2;
      buckets[secIdx][ringIdx].push(rrectPath(rx, ry, cellSz, cellSz, cornerR));
      dimAll.push(sqPath(rx + 0.8, ry + 0.8, cellSz - 1.6, cellSz - 1.6));
    }
  }

  const cellAct = (deg, mode) => {
    const absDeg = Math.abs(deg);
    if (mode === "m") return absDeg <= 18 ? 1 : 0;
    if (mode === "s") return absDeg >= 56 ? 1 : 0;
    return 1;
  };

  const modeAt = (t) => {
    const trans = 0.18;
    if (t < 8.95) return { from: "lr", to: "lr", k: 1 };
    if (t < 8.95 + trans) return { from: "lr", to: "s", k: cubicEaseOut((t - 8.95) / trans) };
    if (t < 9.68) return { from: "s", to: "s", k: 1 };
    if (t < 9.68 + trans) return { from: "s", to: "m", k: cubicEaseOut((t - 9.68) / trans) };
    if (t < 10.30) return { from: "m", to: "m", k: 1 };
    if (t < 10.30 + trans) return { from: "m", to: "lr", k: cubicEaseOut((t - 10.30) / trans) };
    return { from: "lr", to: "lr", k: 1 };
  };

  const cssRules = [];
  const pathEls = [];
  const stillPolRules = [];

  const actTimes = [0, 7.75];
  for (let sec = 7.82; sec <= 10.92; sec += 0.085) {
    actTimes.push(sec);
  }
  actTimes.push(11.0, LOOP_SEC);

  // Representative vibrant frame for #still (t = 8.65s STEREO peak)
  const stillFrame = frames[Math.round(8.65 * SIM_FPS)];

  for (let si = 0; si < sectorRanges.length; si++) {
    const deg = sectorRanges[si].midDeg;
    const theta = ((90 - deg) * Math.PI) / 180;
    for (let ri = 0; ri < rings; ri++) {
      const cells = buckets[si][ri];
      if (cells.length === 0) continue;
      const rNorm = (ri + 0.5) / rings;

      const evalFrameOpacity = (fr, act) => {
        const binEnergy = interpolatePolarRmsAtAngle(fr.polarBins, theta);
        const uLr = clamp((deg + 90) / 180, 0, 1);
        const dirEnv = fr.envL * (1 - uLr) + fr.envR * uLr;
        const reach = clamp(0.22 + 0.52 * dirEnv + 0.44 * binEnergy, 0.16, 1.0);
        if (act <= 0.15) return 0;
        if (rNorm <= reach) {
          const nearCrest = rNorm >= reach - 0.19 || rNorm < 0.18;
          return act * (nearCrest ? 0.98 : 0.68);
        }
        return act * 0.2;
      };

      const samples = actTimes.map((sec) => {
        if (sec < 7.8 || sec > 10.95) return { t: sec / LOOP_SEC, v: 0 };
        const fi = clamp(Math.round(sec * SIM_FPS), 0, frames.length - 1);
        const m = modeAt(sec);
        const act = cellAct(deg, m.from) * (1 - m.k) + cellAct(deg, m.to) * m.k;
        return { t: sec / LOOP_SEC, v: clamp(evalFrameOpacity(frames[fi], act), 0, 1) };
      });

      const kfName = `pol_${si}_${ri}`;
      cssRules.push(emitKeyframes(kfName, samples, (v) => `opacity:${n2(v)}`, 0.04));
      const fill = ri >= rings - 2 || ri === 0 ? THEME.accentBright : THEME.accent;
      const stillOp = n2(clamp(evalFrameOpacity(stillFrame, 1), 0, 1));
      stillPolRules.push(`.${kfName}{opacity:${stillOp}!important}`);
      pathEls.push(
        `<path class="m pol-c ${kfName}" style="animation-name:${kfName}" fill="${fill}" d="${cells.join("")}"/>`,
      );
    }
  }

  const guideArcs = [0.54, 1.0]
    .map((frac) => {
      const rr = n1(maxR * frac);
      return `<path d="M${n1(cx - rr)} ${cy}A${rr} ${rr} 0 0 1 ${n1(cx + rr)} ${cy}" fill="none" stroke="rgba(${THEME.dotTintRgb},0.14)" stroke-width="1"/>`;
    })
    .join("");
  const guideRays = [-56, -18, 18, 56]
    .map((deg) => {
      const rad = ((deg - 90) * Math.PI) / 180;
      const x1 = n1(cx + Math.cos(rad) * (minR + 2));
      const y1 = n1(cy + Math.sin(rad) * (minR + 2));
      const x2 = n1(cx + Math.cos(rad) * maxR);
      const y2 = n1(cy + Math.sin(rad) * maxR);
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="rgba(${THEME.dotTintRgb},0.15)" stroke-width="1" stroke-dasharray="2 4"/>`;
    })
    .join("");

  const modeCss = `
    @keyframes pmStereo{0%,66%{opacity:1}74.6%{opacity:1}75.8%{opacity:0}85.4%{opacity:0}86.8%{opacity:1}100%{opacity:1}}
    @keyframes pmSide{0%,74.5%{opacity:0}75.8%,80.5%{opacity:1}81.7%,100%{opacity:0}}
    @keyframes pmMid{0%,80.6%{opacity:0}81.8%,85.6%{opacity:1}86.8%,100%{opacity:0}}
  `;

  const markup = `
    <g class="polar-stage">
      <rect x="26" y="64" width="320" height="252" rx="4" fill="#090b0a" stroke="#232726"/>
      <text x="38" y="84" class="panel-title">CHANNEL STAGE &#xB7; 180&#xB0; POLAR</text>
      <g class="mono-readout" text-anchor="end">
        <text x="334" y="84" class="m pm-stereo" style="animation:pmStereo ${LOOP_SEC}s linear infinite" fill="${THEME.accentBright}">STEREO</text>
        <text x="334" y="84" class="m pm-side" style="animation:pmSide ${LOOP_SEC}s linear infinite" fill="${THEME.secondary}">SIDE (L&#x2212;R)</text>
        <text x="334" y="84" class="m pm-mid" style="animation:pmMid ${LOOP_SEC}s linear infinite" fill="${THEME.accentBright}">MID (L+R)</text>
      </g>
      ${guideArcs}
      ${guideRays}
      <line x1="${cx - maxR - 6}" y1="${cy + 0.5}" x2="${cx + maxR + 6}" y2="${cy + 0.5}" stroke="rgba(${THEME.dotTintRgb},0.22)" stroke-width="1"/>
      <path fill="rgba(${THEME.dotTintRgb},0.11)" d="${dimAll.join("")}"/>
      ${pathEls.join("\n")}
      <path d="M${cx - 12} ${cy}A12 12 0 0 1 ${cx + 12} ${cy}Z" fill="#070808" stroke="${THEME.accentBright}" stroke-width="1.4"/>
      <rect x="${cx - 2.5}" y="${cy - 7}" width="5" height="5" rx="1" fill="${THEME.accentBright}"/>
      <g class="axis-micro" text-anchor="middle">
        <text x="${cx - maxR + 4}" y="${cy + 14}">&#x2212;S</text>
        <text x="${cx - 64}" y="${cy + 14}">L</text>
        <text x="${cx}" y="${cy + 14}" fill="${THEME.accentBright}">M</text>
        <text x="${cx + 64}" y="${cy + 14}">R</text>
        <text x="${cx + maxR - 4}" y="${cy + 14}">+S</text>
      </g>
    </g>
  `;

  return { css: cssRules.join("\n") + modeCss, stillCss: stillPolRules.join(""), markup };
}

// ── 8. Build Real 5-Band Bandpass + Live CQT Spectrum Matrix (Act III) ───────
function buildBandpassSpectrumMatrix(frames) {
  const bx = 358;
  const by = 64;
  const bw = 504;
  const bh = 186;
  const plotX = bx + 16;
  const plotW = bw - 32;
  const plotTop = by + 40;
  const plotBot = by + 160;
  const plotH = plotBot - plotTop; // 120px

  const cols = 30;
  const rows = 15;
  const colPitch = plotW / cols;
  const rowPitch = plotH / rows;
  const cellW = 11.4;
  const cellH = 5.4;

  const edges = [0, 0.16, 0.36, 0.58, 0.80, 1.0];
  const bandLabels = ["SUB", "LOW", "L-MID", "H-MID", "HIGH"];
  const freqLabels = ["28", "80", "250", "1.2k", "4.8k", "18k"];
  const traps = bandLabels
    .map((lbl, i) => {
      const x0 = plotX + edges[i] * plotW;
      const x1 = plotX + edges[i + 1] * plotW;
      const sk = 7;
      const midX = (x0 + x1) * 0.5;
      return `
        <path d="M${n1(x0 + 1)} ${plotBot}L${n1(x0 + sk)} ${plotTop + 2}H${n1(x1 - sk)}L${n1(x1 - 1)} ${plotBot}Z"
          fill="rgba(${THEME.accentRgb},0.045)" stroke="rgba(${THEME.accentGlowRgb},0.36)" stroke-width="1.1"/>
        <text x="${n1(midX)}" y="${plotTop - 10}" class="axis-micro" text-anchor="middle">${lbl}</text>
      `;
    })
    .join("");

  const dividers = edges
    .map((eu, i) => {
      const x = plotX + eu * plotW;
      const isAnimatedEdge = i === 3;
      const cls = isAnimatedEdge ? ' class="m xover-glide"' : "";
      return `
        <g${cls}>
          <line x1="${n1(x)}" y1="${plotTop - 4}" x2="${n1(x)}" y2="${plotBot + 2}" stroke="rgba(${THEME.dotTintRgb},0.28)" stroke-width="1" stroke-dasharray="2 3"/>
          <rect x="${n1(x - 3.5)}" y="${plotTop - 7}" width="7" height="7" rx="1.6" fill="${isAnimatedEdge ? THEME.accentBright : "#0b0c0c"}" stroke="${isAnimatedEdge ? "#f1f4f3" : THEME.accent}" stroke-width="1.1"/>
        </g>
        <text x="${n1(x)}" y="${plotBot + 14}" class="axis-micro" text-anchor="${i === 0 ? "start" : i === edges.length - 1 ? "end" : "middle"}">${freqLabels[i]}</text>
      `;
    })
    .join("");

  const actTimes = [0, 7.75];
  for (let sec = 7.82; sec <= 10.92; sec += 0.085) {
    actTimes.push(sec);
  }
  actTimes.push(11.0, LOOP_SEC);

  const stillFrame = frames[Math.round(8.65 * SIM_FPS)];
  const cssRules = [];
  const stillRules = [];
  const barEls = [];
  const holdEls = [];

  for (let c = 0; c < cols; c++) {
    const x = plotX + c * colPitch;
    const barSamples = actTimes.map((sec) => {
      if (sec < 7.8 || sec > 10.95) return { t: sec / LOOP_SEC, v: 0.06 };
      const fi = clamp(Math.round(sec * SIM_FPS), 0, frames.length - 1);
      return { t: sec / LOOP_SEC, v: Math.max(0.06, frames[fi].specCols[c]) };
    });
    const holdSamples = actTimes.map((sec) => {
      if (sec < 7.8 || sec > 10.95) return { t: sec / LOOP_SEC, v: 0.06 };
      const fi = clamp(Math.round(sec * SIM_FPS), 0, frames.length - 1);
      return { t: sec / LOOP_SEC, v: Math.max(0.06, frames[fi].specHold[c]) };
    });

    const kfBar = `spb${c}`;
    const kfHold = `sph${c}`;
    cssRules.push(emitKeyframes(kfBar, barSamples, (v) => `transform:scaleY(${n2(v)})`, 0.032));
    cssRules.push(
      emitKeyframes(
        kfHold,
        holdSamples,
        (v) => `transform:translateY(${n1(-v * (plotH - rowPitch))}px)`,
        0.032,
      ),
    );

    const stillBar = n3(Math.max(0.08, stillFrame.specCols[c]));
    const stillHold = n1(-Math.max(0.08, stillFrame.specHold[c]) * (plotH - rowPitch));
    stillRules.push(`.${kfBar}{transform:scaleY(${stillBar})!important}.${kfHold}{transform:translateY(${stillHold}px)!important}`);

    barEls.push(
      `<g transform="translate(${n1(x)},${plotBot})"><rect class="m sp-bar ${kfBar}" style="animation-name:${kfBar}" x="1" y="${-plotH}" width="${n1(colPitch - 2)}" height="${plotH}" fill="url(#specGrad)"/></g>`,
    );
    holdEls.push(
      `<g transform="translate(${n1(x + (colPitch - cellW) * 0.5)},${n1(plotBot - cellH - 1)})"><rect class="m sp-hold ${kfHold}" style="animation-name:${kfHold}" width="${n1(cellW)}" height="${n1(cellH)}" rx="1.2" fill="${THEME.accentBright}"/></g>`,
    );
  }

  // Real Phase Correlation Strip (-1 .. 0 .. +1)
  const corrY = 262;
  const corrH = 54;
  const corrTrackX = bx + 16;
  const corrTrackW = bw - 32;
  const corrMidX = corrTrackX + corrTrackW * 0.5;

  const corrSamples = actTimes.map((sec) => {
    if (sec < 7.8 || sec > 10.95) return { t: sec / LOOP_SEC, v: 0.72 };
    const fi = clamp(Math.round(sec * SIM_FPS), 0, frames.length - 1);
    return { t: sec / LOOP_SEC, v: frames[fi].corr };
  });
  cssRules.push(
    emitKeyframes(
      "corrNeedle",
      corrSamples,
      (v) => `transform:translateX(${n1(v * (corrTrackW * 0.46))}px)`,
      0.025,
    ),
  );
  cssRules.push(
    emitKeyframes(
      "corrFill",
      corrSamples,
      (v) => `transform:scaleX(${n3(v)})`,
      0.025,
    ),
  );
  const stillCorr = n3(stillFrame.corr);
  stillRules.push(
    `.corr-needle{transform:translateX(${n1(stillFrame.corr * corrTrackW * 0.46)}px)!important}.corr-fill{transform:scaleX(${stillCorr})!important}`,
  );

  cssRules.push(`
    @keyframes xoverGlide{
      0%,68%{transform:translateX(0)}
      76%{transform:translateX(-22px)}
      84%{transform:translateX(18px)}
      91%,100%{transform:translateX(0)}
    }
    .xover-glide{animation:xoverGlide ${LOOP_SEC}s cubic-bezier(0.22,1,0.36,1) infinite}
  `);

  const maskDef = `
    <pattern id="specCellPat" x="${plotX}" y="${plotTop}" width="${n3(colPitch)}" height="${n3(rowPitch)}" patternUnits="userSpaceOnUse">
      <rect x="${n2((colPitch - cellW) * 0.5)}" y="${n2((rowPitch - cellH) * 0.5)}" width="${cellW}" height="${cellH}" rx="1.2" fill="#fff"/>
    </pattern>
    <pattern id="specBgPat" x="${plotX}" y="${plotTop}" width="${n3(colPitch)}" height="${n3(rowPitch)}" patternUnits="userSpaceOnUse">
      <rect x="${n2((colPitch - cellW) * 0.5)}" y="${n2((rowPitch - cellH) * 0.5)}" width="${cellW}" height="${cellH}" rx="1.2" fill="rgba(${THEME.dotTintRgb},0.085)"/>
    </pattern>
    <mask id="specPxMask"><rect x="${plotX}" y="${plotTop}" width="${plotW}" height="${plotH}" fill="url(#specCellPat)"/></mask>
    <linearGradient id="specGrad" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${-plotH}">
      <stop offset="0%" stop-color="${THEME.accentDeep}"/>
      <stop offset="48%" stop-color="${THEME.accent}"/>
      <stop offset="82%" stop-color="${THEME.accentBright}"/>
      <stop offset="100%" stop-color="#dcf7e8"/>
    </linearGradient>
  `;

  const markup = `
    <g class="bandpass-stage">
      <rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="4" fill="#090b0a" stroke="#232726"/>
      <text x="${bx + 14}" y="${by + 20}" class="panel-title">5-BAND BANDPASS &amp; LIVE CQT SPECTRUM</text>
      <text x="${bx + bw - 14}" y="${by + 20}" class="mono-readout" text-anchor="end" fill="${THEME.accentBright}">IEC BALLISTICS &#xB7; 17 dB/s</text>
      <rect x="${plotX}" y="${plotTop}" width="${plotW}" height="${plotH}" fill="url(#specBgPat)"/>
      ${traps}
      <g mask="url(#specPxMask)">
        ${barEls.join("\n")}
      </g>
      ${holdEls.join("\n")}
      ${dividers}

      <!-- Live Phase Correlation Telemetry -->
      <rect x="${bx}" y="${corrY}" width="${bw}" height="${corrH}" rx="4" fill="#090b0a" stroke="#232726"/>
      <text x="${bx + 14}" y="${corrY + 19}" class="panel-title">PHASE CORRELATION</text>
      <text x="${bx + bw - 14}" y="${corrY + 19}" class="mono-readout" text-anchor="end" fill="${THEME.accent}">STEREO COHERENCE</text>
      <rect x="${corrTrackX}" y="${corrY + 29}" width="${corrTrackW}" height="10" rx="2" fill="#0e1110" stroke="#222725"/>
      <line x1="${n1(corrMidX)}" y1="${corrY + 26}" x2="${n1(corrMidX)}" y2="${corrY + 42}" stroke="rgba(${THEME.dotTintRgb},0.45)" stroke-width="1"/>
      <g transform="translate(${n1(corrMidX)},${corrY + 31})">
        <rect class="m corr-fill" style="animation:corrFill ${LOOP_SEC}s linear infinite" x="0" y="0" width="${n1(corrTrackW * 0.46)}" height="6" rx="1" fill="${THEME.accent}" opacity="0.65"/>
        <rect class="m corr-needle" style="animation:corrNeedle ${LOOP_SEC}s linear infinite" x="-3" y="-2" width="6" height="10" rx="1.4" fill="${THEME.accentBright}"/>
      </g>
      <text x="${corrTrackX}" y="${corrY + 49}" class="axis-micro">&#x2212;1.0</text>
      <text x="${n1(corrMidX)}" y="${corrY + 49}" class="axis-micro" text-anchor="middle">0</text>
      <text x="${corrTrackX + corrTrackW}" y="${corrY + 49}" class="axis-micro" text-anchor="end">+1.0</text>
    </g>
  `;

  return { maskDef, css: cssRules.join("\n"), stillCss: stillRules.join(""), markup };
}

// ── 9. Build Always-On Right Stereo IEC-60268-18 Pixel Level Meters ──────────
function buildStereoLevelMeters(frames) {
  const rx = 884;
  const ry = 54;
  const rw = 62;
  const rh = 330;
  const meterTop = ry + 32;
  const meterH = 258;
  const meterBot = meterTop + meterH;
  const barW = 16;
  const barLX = rx + 8;
  const barRX = rx + 30;
  const stepY = 5.5;

  const sampleChan = (pick) => {
    const s = [];
    for (let i = 0; i < frames.length; i += 2) {
      s.push({ t: frames[i].u, v: pick(frames[i]) });
    }
    s.push({ t: 1, v: pick(frames[0]) });
    return s;
  };

  const stillFrame = frames[Math.round(8.65 * SIM_FPS)];
  const cssRules = [
    emitKeyframes("mlPeak", sampleChan((f) => Math.max(0.02, f.meterL.peakNorm)), (v) => `transform:scaleY(${n3(v)})`, 0.015),
    emitKeyframes("mrPeak", sampleChan((f) => Math.max(0.02, f.meterR.peakNorm)), (v) => `transform:scaleY(${n3(v)})`, 0.015),
    emitKeyframes("mlRms", sampleChan((f) => Math.max(0.015, f.meterL.rmsNorm)), (v) => `transform:scaleY(${n3(v)})`, 0.016),
    emitKeyframes("mrRms", sampleChan((f) => Math.max(0.015, f.meterR.rmsNorm)), (v) => `transform:scaleY(${n3(v)})`, 0.016),
    emitKeyframes(
      "mlHold",
      sampleChan((f) => f.meterL.holdNorm),
      (v) => `transform:translateY(${n1(-v * (meterH - 4))}px)`,
      0.014,
    ),
    emitKeyframes(
      "mrHold",
      sampleChan((f) => f.meterR.holdNorm),
      (v) => `transform:translateY(${n1(-v * (meterH - 4))}px)`,
      0.014,
    ),
  ];

  const stillCss =
    `.ml-peak{transform:scaleY(${n3(stillFrame.meterL.peakNorm)})!important}` +
    `.mr-peak{transform:scaleY(${n3(stillFrame.meterR.peakNorm)})!important}` +
    `.ml-rms{transform:scaleY(${n3(stillFrame.meterL.rmsNorm)})!important}` +
    `.mr-rms{transform:scaleY(${n3(stillFrame.meterR.rmsNorm)})!important}` +
    `.ml-hold{transform:translateY(${n1(-stillFrame.meterL.holdNorm * (meterH - 4))}px)!important}` +
    `.mr-hold{transform:translateY(${n1(-stillFrame.meterR.holdNorm * (meterH - 4))}px)!important}`;

  // dB ticks (0, -6, -12, -24, -48) mapped on [-60..+6]
  const dbToY = (db) => meterBot - ((db + 60) / 66) * meterH;
  const ticksMarkup = [0, -6, -12, -24, -48]
    .map(
      (db) =>
        `<text x="${rx + rw - 3}" y="${n1(dbToY(db) + 3)}" class="axis-micro" text-anchor="end">${db === 0 ? "0" : db}</text>`,
    )
    .join("");

  // CRITICAL: meterGrad is applied to UN-TRANSFORMED full-height rects masked by
  // animated level masks, so -6 dB amber and -3 dB coral stay 100% locked to scale ticks!
  const maskDef = `
    <pattern id="meterCellL" x="${barLX}" y="${meterTop}" width="5.33" height="${stepY}" patternUnits="userSpaceOnUse">
      <rect x="0.6" y="0.8" width="3.8" height="3.8" fill="#fff"/>
    </pattern>
    <pattern id="meterCellR" x="${barRX}" y="${meterTop}" width="5.33" height="${stepY}" patternUnits="userSpaceOnUse">
      <rect x="0.6" y="0.8" width="3.8" height="3.8" fill="#fff"/>
    </pattern>
    <pattern id="meterBgL" x="${barLX}" y="${meterTop}" width="5.33" height="${stepY}" patternUnits="userSpaceOnUse">
      <rect x="0.6" y="0.8" width="3.8" height="3.8" fill="rgba(${THEME.dotTintRgb},0.085)"/>
    </pattern>
    <pattern id="meterBgR" x="${barRX}" y="${meterTop}" width="5.33" height="${stepY}" patternUnits="userSpaceOnUse">
      <rect x="0.6" y="0.8" width="3.8" height="3.8" fill="rgba(${THEME.dotTintRgb},0.085)"/>
    </pattern>
    <mask id="meterPxMask">
      <rect x="${barLX}" y="${meterTop}" width="${barW}" height="${meterH}" fill="url(#meterCellL)"/>
      <rect x="${barRX}" y="${meterTop}" width="${barW}" height="${meterH}" fill="url(#meterCellR)"/>
    </mask>
    <mask id="mlPeakMask"><g transform="translate(${barLX},${meterBot})"><rect class="m ml-peak" style="animation:mlPeak ${LOOP_SEC}s linear infinite" x="0" y="${-meterH}" width="${barW}" height="${meterH}" fill="#fff"/></g></mask>
    <mask id="mlRmsMask"><g transform="translate(${barLX},${meterBot})"><rect class="m ml-rms" style="animation:mlRms ${LOOP_SEC}s linear infinite" x="0" y="${-meterH}" width="${barW}" height="${meterH}" fill="#fff"/></g></mask>
    <mask id="mrPeakMask"><g transform="translate(${barRX},${meterBot})"><rect class="m mr-peak" style="animation:mrPeak ${LOOP_SEC}s linear infinite" x="0" y="${-meterH}" width="${barW}" height="${meterH}" fill="#fff"/></g></mask>
    <mask id="mrRmsMask"><g transform="translate(${barRX},${meterBot})"><rect class="m mr-rms" style="animation:mrRms ${LOOP_SEC}s linear infinite" x="0" y="${-meterH}" width="${barW}" height="${meterH}" fill="#fff"/></g></mask>
    <linearGradient id="meterGrad" gradientUnits="userSpaceOnUse" x1="0" y1="${meterBot}" x2="0" y2="${meterTop}">
      <stop offset="0%" stop-color="${THEME.accentDeep}"/>
      <stop offset="56%" stop-color="${THEME.accent}"/>
      <stop offset="81.7%" stop-color="${THEME.accentBright}"/>
      <stop offset="81.8%" stop-color="#c9a24b"/>
      <stop offset="86.3%" stop-color="#c9a24b"/>
      <stop offset="86.4%" stop-color="#cf5c5c"/>
      <stop offset="100%" stop-color="#cf5c5c"/>
    </linearGradient>
  `;

  const markup = `
    <g class="meter-rail">
      <rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" rx="5" fill="#090b0a" stroke="#232726"/>
      <text x="${rx + rw * 0.5}" y="${ry + 14}" class="panel-title" text-anchor="middle">dBFS</text>
      <circle cx="${barLX + 8}" cy="${ry + 23}" r="2.2" fill="#1e2421" stroke="#2d3431" stroke-width="0.7"/>
      <circle cx="${barRX + 8}" cy="${ry + 23}" r="2.2" fill="#1e2421" stroke="#2d3431" stroke-width="0.7"/>
      <rect x="${barLX}" y="${meterTop}" width="${barW}" height="${meterH}" fill="url(#meterBgL)"/>
      <rect x="${barRX}" y="${meterTop}" width="${barW}" height="${meterH}" fill="url(#meterBgR)"/>

      <g mask="url(#meterPxMask)">
        <rect x="${barLX}" y="${meterTop}" width="${barW}" height="${meterH}" fill="url(#meterGrad)" opacity="0.45" mask="url(#mlPeakMask)"/>
        <rect x="${barLX}" y="${meterTop}" width="${barW}" height="${meterH}" fill="url(#meterGrad)" opacity="0.96" mask="url(#mlRmsMask)"/>
        <rect x="${barRX}" y="${meterTop}" width="${barW}" height="${meterH}" fill="url(#meterGrad)" opacity="0.45" mask="url(#mrPeakMask)"/>
        <rect x="${barRX}" y="${meterTop}" width="${barW}" height="${meterH}" fill="url(#meterGrad)" opacity="0.96" mask="url(#mrRmsMask)"/>
      </g>

      <!-- Floating PPM Peak-Hold Caps -->
      <g transform="translate(${barLX},${meterBot - 3})">
        <rect class="m ml-hold" style="animation:mlHold ${LOOP_SEC}s linear infinite" x="0" y="0" width="${barW}" height="3" rx="0.8" fill="#eef4f0"/>
      </g>
      <g transform="translate(${barRX},${meterBot - 3})">
        <rect class="m mr-hold" style="animation:mrHold ${LOOP_SEC}s linear infinite" x="0" y="0" width="${barW}" height="3" rx="0.8" fill="#eef4f0"/>
      </g>

      ${ticksMarkup}
      <text x="${barLX + 8}" y="${meterBot + 15}" class="axis-micro" text-anchor="middle" fill="${THEME.accentBright}">L</text>
      <text x="${barRX + 8}" y="${meterBot + 15}" class="axis-micro" text-anchor="middle" fill="${THEME.accentBright}">R</text>
      <text x="${rx + rw * 0.5}" y="${ry + rh - 10}" class="axis-micro" text-anchor="middle">IEC</text>
    </g>
  `;

  return { maskDef, css: cssRules.join("\n"), stillCss, markup };
}

// ── 10. Build Signature EAR 9x9 Pixel Emblem & 3-Harmonic Water Wave ─────────
function buildEmblemAndFluidWave() {
  const grid = [
    [0, 0, 0, 1, 1, 1, 0, 0, 0],
    [0, 1, 1, 1, 1, 1, 1, 1, 0],
    [0, 1, 2, 1, 3, 1, 2, 1, 0],
    [1, 2, 2, 2, 3, 2, 2, 2, 1],
    [2, 2, 2, 3, 3, 3, 2, 2, 2],
    [1, 2, 2, 2, 3, 2, 2, 2, 1],
    [0, 1, 2, 1, 3, 1, 2, 1, 0],
    [0, 1, 1, 1, 1, 1, 1, 1, 0],
    [0, 0, 0, 1, 1, 1, 0, 0, 0],
  ];

  const buildEmblemPaths = (cx, cy, pitch, scale = 1) => {
    const layers = { 1: [], 2: [], 3: [] };
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        const v = grid[r][c];
        if (!v) continue;
        const w = v === 1 ? 4.4 * scale : 9.4 * scale;
        const h = 10.8 * scale;
        const x = cx + (c - 4) * pitch - w * 0.5;
        const y = cy + (r - 4) * pitch - h * 0.5;
        layers[v].push(rrectPath(x, y, w, h, 2.2 * scale));
      }
    }
    return layers;
  };

  const heroEmblem = buildEmblemPaths(0, 0, 15.5, 1.0);
  const miniEmblem = buildEmblemPaths(0, 0, 2.2, 0.16);

  // 3-harmonic fluid pixel wave (exact viewportWaterLoader.ts formula)
  const waveCols = 36;
  const waveX0 = 64;
  const wavePitch = 21;
  const waveBaseY = 342;
  const waveCss = [];
  const waveEls = [];

  for (let c = 0; c < waveCols; c++) {
    const x = waveX0 + c * wavePitch;
    const samples = [];
    for (let k = 0; k <= 20; k++) {
      const u = k / 20;
      const ph = u * Math.PI * 6;
      const amp = 11 * Math.sin(Math.PI * (0.15 + 0.7 * (c / (waveCols - 1))));
      const dy =
        Math.sin(x * 0.011 + ph) * amp * 0.56 +
        Math.sin(x * 0.024 - ph * 2 + 1.2) * amp * 0.28 +
        Math.cos(x * 0.006 + ph) * amp * 0.16;
      samples.push({ t: u, v: dy });
    }
    const kf = `fw${c}`;
    waveCss.push(emitKeyframes(kf, samples, (v) => `transform:translateY(${n1(v)}px)`, 0.72));
    waveEls.push(
      `<g transform="translate(${x},${waveBaseY})"><g class="m" style="animation:${kf} ${LOOP_SEC}s linear infinite">` +
        `<rect x="0" y="0" width="12" height="6" rx="1.5" fill="${THEME.accentBright}" opacity="0.76"/>` +
        `<rect x="0" y="10" width="12" height="6" rx="1.5" fill="${THEME.accent}" opacity="0.40"/>` +
        `<rect x="0" y="20" width="12" height="6" rx="1.5" fill="${THEME.accentDeep}" opacity="0.24"/>` +
      `</g></g>`,
    );
  }

  return {
    miniEmblemMarkup: `
      <g transform="translate(26,21)">
        <path fill="#2d4237" d="${miniEmblem[1].join("")}"/>
        <path fill="#dce6e0" d="${miniEmblem[2].join("")}"/>
        <path fill="${THEME.accentBright}" d="${miniEmblem[3].join("")}"/>
      </g>
    `,
    heroMarkup: `
      <g class="m hero-layer">
        <g opacity="0.78">${waveEls.join("")}</g>
        <g transform="translate(444,166)">
          <g class="m hero-emblem">
            <path fill="#23372c" d="${heroEmblem[1].join("")}"/>
            <path fill="#d8e3dd" d="${heroEmblem[2].join("")}"/>
            <path fill="${THEME.accentBright}" d="${heroEmblem[3].join("")}"/>
          </g>
        </g>
        <rect x="206" y="246" width="476" height="62" rx="4" fill="#070808" stroke="rgba(${THEME.accentRgb},0.28)"/>
        <text x="444" y="272" class="hero-title" text-anchor="middle">EAR AUDIO PREVIEW</text>
        <text x="444" y="294" class="hero-sub" text-anchor="middle">Studio Acoustic Workstation &#xB7; Inside VS Code &amp; Cursor</text>
      </g>
    `,
    waveCss: waveCss.join("\n"),
  };
}

// ── 11. Build Act I (STFT + Waveform + Loudness) & Act II (8-Track + AutoEq) ─
function buildAct1Markup(act1) {
  const { waveDim, waveLit, lufsPts, buckets, f0Pts } = act1;
  const specPaths = buckets
    .map((cells, i) => {
      const fills = [THEME.accentDeep, THEME.accent, THEME.accentMid, THEME.accentBright];
      const ops = [0.76, 0.52, 0.84, 0.96];
      return `<path fill="${fills[i]}" opacity="${ops[i]}" d="${cells.join("")}"/>`;
    })
    .join("\n");

  return `
    <g class="m act1-layer">
      <!-- Upper Waveform + Momentary EBU R128 Loudness Panel -->
      <rect x="26" y="62" width="836" height="90" rx="4" fill="#090b0a" stroke="#232726"/>
      <text x="38" y="79" class="panel-title">WAVEFORM &#xB7; EBU R128 LOUDNESS</text>
      <text x="850" y="79" class="mono-readout" text-anchor="end" fill="${THEME.accentBright}">LUFS-I &#x2212;14.2 &#xB7; LRA 6.4 &#xB7; TP &#x2212;0.8 dBTP</text>
      <line x1="32" y1="108" x2="848" y2="108" stroke="rgba(${THEME.dotTintRgb},0.16)" stroke-width="1"/>
      <path fill="${THEME.accent}" opacity="0.42" d="${waveDim.join("")}"/>
      <path fill="${THEME.accentBright}" opacity="0.92" d="${waveLit.join("")}"/>
      <polyline fill="none" stroke="${THEME.secondary}" stroke-width="1.5" stroke-linejoin="round" opacity="0.88" points="${lufsPts.join(" ")}"/>

      <!-- Lower GPU WebGL2 Hybrid Spectrogram Panel -->
      <rect x="26" y="160" width="836" height="178" rx="4" fill="#090b0a" stroke="#232726"/>
      ${specPaths}
      <!-- Real F0 Pitch Contour Trace drawn in sync with playhead -->
      <polyline class="m act1-f0" fill="none" stroke="#e9faf0" stroke-width="1.4" stroke-linejoin="round" stroke-dasharray="1050" opacity="0.86" points="${f0Pts.join(" ")}"/>
      <!-- Frequency guide labels on crisp solid plates -->
      <g class="axis-micro">
        <rect x="30" y="168" width="32" height="13" rx="2" fill="rgba(7,8,8,0.92)"/>
        <text x="34" y="178">12k</text>
        <rect x="30" y="214" width="32" height="13" rx="2" fill="rgba(7,8,8,0.92)"/>
        <text x="34" y="224">2k</text>
        <rect x="30" y="260" width="32" height="13" rx="2" fill="rgba(7,8,8,0.92)"/>
        <text x="34" y="270">500</text>
        <rect x="30" y="298" width="32" height="13" rx="2" fill="rgba(7,8,8,0.92)"/>
        <text x="34" y="308">60</text>
      </g>
      <rect x="32" y="320" width="236" height="14" rx="2" fill="rgba(7,8,8,0.92)"/>
      <text x="38" y="330" class="axis-micro">HYBRID SCALE &#xB7; 48 kHz &#xB7; HANN 1024 &#xB7; F0</text>
      <rect x="768" y="320" width="86" height="14" rx="2" fill="rgba(7,8,8,0.92)"/>
      <text x="850" y="330" class="mono-readout" text-anchor="end" fill="${THEME.accentBright}">WEBGL2 STFT</text>

      <!-- Live Playhead + Luminous Harmonic Shimmer Trail -->
      <g class="m act1-playhead">
        <rect x="0" y="64" width="56" height="272" fill="url(#sweepGlow)" opacity="0.72"/>
        <line x1="56" y1="64" x2="56" y2="336" stroke="${THEME.accentBright}" stroke-width="1.6"/>
        <polygon points="51,62 61,62 56,69" fill="${THEME.accentBright}"/>
        <circle class="m act1-crosshair" cx="56" cy="240" r="4.5" fill="none" stroke="#eef8f2" stroke-width="1.5"/>
      </g>

      <!-- Selling-Point HUD Plate -->
      <rect x="26" y="346" width="836" height="36" rx="4" fill="#080a09" stroke="rgba(${THEME.accentRgb},0.36)"/>
      <rect x="26" y="346" width="4" height="36" rx="1" fill="${THEME.accentBright}"/>
      <text x="42" y="368" class="badge-kicker">01 &#xB7; GPU STFT &amp; LOUDNESS</text>
      <text x="234" y="368" class="badge-copy">WebGL2 hybrid spectrogram, F0 contour &amp; offline EBU R128 telemetry</text>
    </g>
  `;
}

function buildAct2Markup(tracks, frames) {
  const trackColors = [THEME.accentBright, THEME.secondary, "#6ca88a", "#78c8b8"];
  const actTimes = [0, 4.55];
  for (let sec = 4.65; sec <= 8.05; sec += 0.1) {
    actTimes.push(sec);
  }
  actTimes.push(8.15, LOOP_SEC);

  const cssRules = [];
  const laneMarkup = tracks
    .map((tr, i) => {
      const yTop = tr.cy - 26;
      const samples = actTimes.map((sec) => {
        if (sec < 4.6 || sec > 8.1) return { t: sec / LOOP_SEC, v: 0.06 };
        const fi = clamp(Math.round(sec * SIM_FPS), 0, frames.length - 1);
        return { t: sec / LOOP_SEC, v: Math.max(0.06, frames[fi].stemPeaks[i]) };
      });
      const kf = `stM${i}`;
      cssRules.push(emitKeyframes(kf, samples, (v) => `transform:scaleX(${n3(v)})`, 0.025));

      return `
        <rect x="34" y="${yTop}" width="542" height="54" rx="3" fill="#0b0d0c" stroke="${i === 0 ? `rgba(${THEME.accentRgb},0.48)` : "#1e2321"}"/>
        <text x="42" y="${yTop + 16}" class="axis-micro" fill="${i === 0 ? THEME.accentBright : "#a4afa9"}">0${i + 1} ${tr.name}</text>
        <text x="42" y="${yTop + 29}" class="axis-micro" fill="#6f7a74">${tr.sub}</text>
        <rect x="42" y="${yTop + 37}" width="44" height="5" rx="1" fill="#141816"/>
        <g transform="translate(42,${yTop + 37})">
          <rect class="m" style="animation:${kf} ${LOOP_SEC}s linear infinite" width="44" height="5" rx="1" fill="${trackColors[i]}"/>
        </g>
        <line x1="98" y1="${tr.cy}" x2="568" y2="${tr.cy}" stroke="rgba(${THEME.dotTintRgb},0.12)" stroke-width="1"/>
        <path fill="${trackColors[i]}" opacity="0.34" d="${tr.bars.join("")}"/>
        <path fill="${trackColors[i]}" opacity="0.88" d="${tr.cores.join("")}"/>
      `;
    })
    .join("\n");

  const eqX = 594;
  const eqY = 62;
  const eqW = 268;
  const eqH = 276;
  const eqZeroY = eqY + 148;

  const eqPts = [];
  for (let k = 0; k <= 36; k++) {
    const u = k / 36;
    const x = eqX + 16 + u * (eqW - 32);
    const lowShelf = -18 * (1 / (1 + Math.exp((u - 0.16) * 14)));
    const midDip = 14 * Math.exp(-(((u - 0.42) / 0.11) ** 2));
    const harmanPk = -26 * Math.exp(-(((u - 0.68) / 0.12) ** 2));
    const airCut = 12 * Math.exp(-(((u - 0.90) / 0.08) ** 2));
    const y = eqZeroY + lowShelf + midDip + harmanPk + airCut;
    eqPts.push(`${n1(x)},${n1(y)}`);
  }

  const eqFillD = `M${eqX + 16} ${eqZeroY} L${eqPts.join(" L")} L${eqX + eqW - 16} ${eqZeroY} Z`;
  const headphoneIcon = `<g transform="translate(${eqX + 14},${eqY + 11}) scale(0.62)" fill="${THEME.accentBright}">${PIXEL_ICON_HEADPHONE}</g>`;

  const markup = `
    <g class="m act2-layer">
      <rect x="26" y="62" width="558" height="276" rx="4" fill="#090b0a" stroke="#232726"/>
      <text x="38" y="329" class="axis-micro">LINKED ZOOM &#xB7; TIME ALIGNMENT &#xB7; UP TO 8 TRACKS</text>
      <text x="572" y="329" class="mono-readout" text-anchor="end" fill="${THEME.accentBright}">4 / 8 ACTIVE</text>
      ${laneMarkup}

      <!-- Animated Dot-Matrix Loop/Trim Window (regionTrimVisual.ts) -->
      <g class="m act2-trim">
        <rect x="218" y="70" width="176" height="248" fill="rgba(${THEME.accentRgb},0.10)" stroke="${THEME.accentBright}" stroke-width="1.2" stroke-dasharray="3 3"/>
        <rect x="215" y="70" width="6" height="16" rx="1.4" fill="${THEME.accentBright}"/>
        <rect x="391" y="70" width="6" height="16" rx="1.4" fill="${THEME.accentBright}"/>
      </g>
      <g class="m act2-playhead">
        <line x1="98" y1="68" x2="98" y2="318" stroke="${THEME.accentBright}" stroke-width="1.6"/>
        <polygon points="93,66 103,66 98,73" fill="${THEME.accentBright}"/>
      </g>

      <!-- Right: AutoEq Parametric Headphone Calibration -->
      <rect x="${eqX}" y="${eqY}" width="${eqW}" height="${eqH}" rx="4" fill="#090b0a" stroke="#232726"/>
      ${headphoneIcon}
      <text x="${eqX + 34}" y="${eqY + 23}" class="panel-title">AUTOEQ CALIBRATION</text>
      <text x="${eqX + eqW - 12}" y="${eqY + 23}" class="mono-readout" text-anchor="end" fill="${THEME.accentBright}">PEQ ON</text>
      <rect x="${eqX + 14}" y="${eqY + 44}" width="${eqW - 28}" height="194" fill="url(#eqDotPat)"/>
      <line x1="${eqX + 14}" y1="${eqZeroY}" x2="${eqX + eqW - 14}" y2="${eqZeroY}" stroke="rgba(${THEME.dotTintRgb},0.28)" stroke-width="1"/>
      <text x="${eqX + 16}" y="${eqY + 50}" class="axis-micro">+6 dB</text>
      <text x="${eqX + 16}" y="${eqZeroY - 4}" class="axis-micro">0 dB</text>
      <text x="${eqX + 16}" y="${eqY + 236}" class="axis-micro">&#x2212;6 dB</text>
      <text x="${eqX + eqW - 14}" y="${eqY + 258}" class="axis-micro" text-anchor="end">HARMAN OE 2018 &#xB7; LIVE BIQUADS</text>

      <g transform="translate(0,${eqZeroY})">
        <g class="m act2-eqcurve">
          <g transform="translate(0,${-eqZeroY})">
            <path d="${eqFillD}" fill="rgba(${THEME.accentRgb},0.20)"/>
            <polyline fill="none" stroke="${THEME.accentBright}" stroke-width="2" stroke-linejoin="round" points="${eqPts.join(" ")}"/>
            <circle cx="${n1(eqX + 16 + 0.14 * (eqW - 32))}" cy="${n1(eqZeroY - 12)}" r="4.2" fill="#070808" stroke="${THEME.accentBright}" stroke-width="1.6"/>
            <circle cx="${n1(eqX + 16 + 0.42 * (eqW - 32))}" cy="${n1(eqZeroY + 14)}" r="4.2" fill="#070808" stroke="${THEME.secondary}" stroke-width="1.6"/>
            <circle cx="${n1(eqX + 16 + 0.68 * (eqW - 32))}" cy="${n1(eqZeroY - 26)}" r="5" fill="${THEME.accentBright}" stroke="#f1f4f3" stroke-width="1.4"/>
          </g>
        </g>
      </g>

      <rect x="26" y="346" width="836" height="36" rx="4" fill="#080a09" stroke="rgba(${THEME.accentRgb},0.36)"/>
      <rect x="26" y="346" width="4" height="36" rx="1" fill="${THEME.accentBright}"/>
      <text x="42" y="368" class="badge-kicker">02 &#xB7; 8-TRACK COMPARE &amp; AUTOEQ</text>
      <text x="278" y="368" class="badge-copy">Phase-aligned multi-track switching, loop trim &amp; live parametric headphone EQ</text>
    </g>
  `;

  return { css: cssRules.join("\n"), markup };
}

// ── 12. Compose Master Showcase SVG ──────────────────────────────────────────
function buildShowcaseSvg() {
  const audio = synthesizeProgramAudio();
  const frames = simulateAllInstruments(audio);
  const act1 = buildAct1SpectrogramAndWave(audio, frames);
  const act2Tracks = buildAct2ComparisonWaveforms(audio);

  const rippleLayer = buildPixelMatrixRippleLayer();
  const polarStage = buildPolarStereoStage(frames);
  const bandpassStage = buildBandpassSpectrumMatrix(frames);
  const meterRail = buildStereoLevelMeters(frames);
  const hero = buildEmblemAndFluidWave();
  const act1Markup = buildAct1Markup(act1);
  const act2 = buildAct2Markup(act2Tracks, frames);

  const prefixStillTarget = (css) =>
    css.replace(/\.(?=[a-zA-Z_-])/g, "#still:target .");

  // Non-uniform velocity progress bar: slow at 0% and 100%, agile in middle
  const progressSamples = [];
  for (let k = 0; k <= 48; k++) {
    const u = k / 48;
    const warped = 0.32 * u + 0.68 * smootherstep(u);
    progressSamples.push({ t: u, v: warped });
  }
  const progressCss = emitKeyframes(
    "masterProg",
    progressSamples,
    (v) => `transform:scaleX(${n3(Math.max(0.004, v))})`,
    0.008,
  );

  const stillRules = `
    .m,.rip-sh,.pol-c,.sp-bar,.sp-hold,.xover-glide{animation:none!important}
    .hero-layer,.act1-layer,.act2-layer,.rip-sh,.pm-side,.pm-mid{opacity:0!important}
    .act3-layer,.pm-stereo{opacity:1!important;transform:none!important}
    .tab-focus{opacity:1!important;transform:translateX(188px)!important}
    .master-prog{transform:scaleX(0.84)!important}
    ${polarStage.stillCss}
    ${bandpassStage.stillCss}
    ${meterRail.stillCss}
  `;

  const choreographyCss = `
    .m{animation-duration:${LOOP_SEC}s;animation-iteration-count:infinite;animation-timing-function:linear;will-change:transform,opacity}
    .rip-sh,.pol-c,.sp-bar,.sp-hold{animation-duration:${LOOP_SEC}s;animation-iteration-count:infinite;animation-timing-function:linear}

    @keyframes heroVis{
      0%{opacity:1;transform:scale(1)}
      6%{opacity:1;transform:scale(1.018)}
      10.5%{opacity:1;transform:scale(1.03)}
      14.5%{opacity:0;transform:scale(0.94)}
      88.5%{opacity:0;transform:scale(0.94)}
      93.5%{opacity:1;transform:scale(1.022)}
      100%{opacity:1;transform:scale(1)}
    }
    @keyframes heroPulse{
      0%{transform:scale(1)}
      5%{transform:scale(1.045)}
      11%{transform:scale(1.09)}
      89%{transform:scale(0.92)}
      95%{transform:scale(1.03)}
      100%{transform:scale(1)}
    }
    .hero-layer{animation-name:heroVis;transform-origin:444px 190px;animation-timing-function:cubic-bezier(0.22,1,0.36,1)}
    .hero-emblem{animation-name:heroPulse;animation-timing-function:cubic-bezier(0.22,1,0.36,1)}

    @keyframes act1Vis{
      0%,10.5%{opacity:0;transform:translateY(8px)}
      14.5%,37.8%{opacity:1;transform:translateY(0)}
      41.2%,100%{opacity:0;transform:translateY(-6px)}
    }
    @keyframes act1Head{
      0%,11%{transform:translateX(0)}
      15%{transform:translateX(34px)}
      24%{transform:translateX(305px)}
      31%{transform:translateX(555px)}
      39.5%{transform:translateX(758px)}
      42%,100%{transform:translateX(758px)}
    }
    @keyframes act1F0{
      0%,12%{stroke-dashoffset:1050}
      39.5%,100%{stroke-dashoffset:0}
    }
    @keyframes act1Cross{
      0%,14%{transform:translateY(0)}
      21%{transform:translateY(-36px)}
      28%{transform:translateY(14px)}
      35%{transform:translateY(-48px)}
      42%,100%{transform:translateY(-10px)}
    }
    .act1-layer{animation-name:act1Vis;animation-timing-function:cubic-bezier(0.22,1,0.36,1)}
    .act1-playhead{animation-name:act1Head;animation-timing-function:cubic-bezier(0.32,0.02,0.28,0.98)}
    .act1-f0{animation-name:act1F0;animation-timing-function:cubic-bezier(0.32,0.02,0.28,0.98)}
    .act1-crosshair{animation-name:act1Cross;animation-timing-function:cubic-bezier(0.22,1,0.36,1)}

    @keyframes act2Vis{
      0%,38%{opacity:0;transform:translateY(8px)}
      41.8%,64.5%{opacity:1;transform:translateY(0)}
      68%,100%{opacity:0;transform:translateY(-6px)}
    }
    @keyframes act2Head{
      0%,39%{transform:translateX(0)}
      44%{transform:translateX(62px)}
      54%{transform:translateX(264px)}
      66.5%{transform:translateX(464px)}
      69%,100%{transform:translateX(464px)}
    }
    @keyframes act2Trim{
      0%,40%{transform:translateX(-28px)}
      48%{transform:translateX(12px)}
      58%{transform:translateX(54px)}
      66%,100%{transform:translateX(42px)}
    }
    @keyframes act2Eq{
      0%,40%{transform:scaleY(0.06)}
      47%{transform:scaleY(1.06)}
      53%{transform:scaleY(0.96)}
      60%{transform:scaleY(1.04)}
      66%{transform:scaleY(1)}
      70%,100%{transform:scaleY(0.06)}
    }
    .act2-layer{animation-name:act2Vis;animation-timing-function:cubic-bezier(0.22,1,0.36,1)}
    .act2-playhead{animation-name:act2Head;animation-timing-function:cubic-bezier(0.32,0.02,0.28,0.98)}
    .act2-trim{animation-name:act2Trim;animation-timing-function:cubic-bezier(0.16,1,0.3,1)}
    .act2-eqcurve{animation-name:act2Eq;animation-timing-function:cubic-bezier(0.16,1,0.3,1)}

    @keyframes act3Vis{
      0%,64.8%{opacity:0;transform:translateY(8px)}
      68.4%,88.4%{opacity:1;transform:translateY(0)}
      92.4%,100%{opacity:0;transform:scale(0.97)}
    }
    .act3-layer{animation-name:act3Vis;transform-origin:444px 218px;animation-timing-function:cubic-bezier(0.22,1,0.36,1)}

    @keyframes tabFocus{
      0%,10.5%{opacity:0;transform:translateX(0)}
      13.5%,38.2%{opacity:1;transform:translateX(0)}
      41.2%,65%{opacity:1;transform:translateX(94px)}
      68%,89%{opacity:1;transform:translateX(188px)}
      92.5%,100%{opacity:0;transform:translateX(188px)}
    }
    .tab-focus{animation-name:tabFocus;animation-timing-function:cubic-bezier(0.22,1,0.36,1)}

    @keyframes ledPulse{
      0%,100%{opacity:0.45}
      14%,88%{opacity:1}
      50%{opacity:0.65}
    }
    .status-led{animation-name:ledPulse}

    .brand-title{font:600 13px/1 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;fill:#eef4f0;letter-spacing:.01em}
    .tab-label{font:600 10px/1 "JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;fill:#96a39c;letter-spacing:.08em}
    .panel-title{font:600 10px/1 "JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;fill:#a4afa9;letter-spacing:.09em}
    .mono-readout{font:600 10px/1 "JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.04em}
    .axis-micro{font:500 9.5px/1 "JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;fill:#7d8983}
    .hero-title{font:700 22px/1 "JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;fill:#eef4f0;letter-spacing:.18em}
    .hero-sub{font:500 12px/1 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;fill:#99a8a0;letter-spacing:.02em}
    .badge-kicker{font:700 10.5px/1 "JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;fill:${THEME.accentBright};letter-spacing:.09em}
    .badge-copy{font:500 11.5px/1 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;fill:#cfd8d3}

    @media (prefers-reduced-motion:reduce){${stillRules}}
    #still:target .m,#still:target .rip-sh,#still:target .pol-c,#still:target .sp-bar,#still:target .sp-hold,#still:target .xover-glide{animation:none!important}
    #still:target .hero-layer,#still:target .act1-layer,#still:target .act2-layer,#still:target .rip-sh,#still:target .pm-side,#still:target .pm-mid{opacity:0!important}
    #still:target .act3-layer,#still:target .pm-stereo{opacity:1!important;transform:none!important}
    #still:target .tab-focus{opacity:1!important;transform:translateX(188px)!important}
    #still:target .master-prog{transform:scaleX(0.84)!important}
    ${prefixStillTarget(polarStage.stillCss)}
    ${prefixStillTarget(bandpassStage.stillCss)}
    ${prefixStillTarget(meterRail.stillCss)}
  `;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg id="still" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="EAR Audio Preview v${VERSION}: physics-driven pixel-matrix showcase of GPU WebGL2 spectrogram, 8-track comparison with AutoEq, and live CQT spectrum with 180-degree polar stereo metering">
  <title>EAR Audio Preview v${VERSION} — Physics-Driven Pixel-Matrix Showcase</title>
  <defs>
    <linearGradient id="bgGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#090b0a"/>
      <stop offset="100%" stop-color="#060707"/>
    </linearGradient>
    <linearGradient id="sweepGlow" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${THEME.accent}" stop-opacity="0"/>
      <stop offset="76%" stop-color="${THEME.accent}" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="${THEME.accentBright}" stop-opacity="0.46"/>
    </linearGradient>
    <pattern id="bayDotPat" width="16" height="16" patternUnits="userSpaceOnUse">
      <rect x="7" y="7" width="2" height="2" fill="rgba(${THEME.dotTintRgb},0.065)"/>
    </pattern>
    <pattern id="eqDotPat" width="12" height="12" patternUnits="userSpaceOnUse">
      <rect x="5" y="5" width="2.2" height="2.2" fill="rgba(${THEME.dotTintRgb},0.10)"/>
    </pattern>
    <clipPath id="stageClip">
      <rect x="16" y="52" width="858" height="336" rx="5"/>
    </clipPath>
    ${bandpassStage.maskDef}
    ${meterRail.maskDef}
  </defs>
  <style>
${choreographyCss}
${progressCss}
${hero.waveCss}
${rippleLayer.css}
${meterRail.css}
${act2.css}
${polarStage.css}
${bandpassStage.css}
  </style>

  <!-- Outer Studio Hardware Chassis -->
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="10" fill="url(#bgGrad)" stroke="#242927"/>

  <!-- Top Chrome Telemetry Bar -->
  <path d="M10.5 0.5H${W - 10.5}Q${W - 0.5} 0.5 ${W - 0.5} 10.5V42H0.5V10.5Q0.5 0.5 10.5 0.5Z" fill="#0b0d0c"/>
  <line x1="1" y1="42.5" x2="${W - 1}" y2="42.5" stroke="#222725"/>
  ${hero.miniEmblemMarkup}
  <text x="45" y="25" class="brand-title">EAR Audio Preview</text>
  <rect x="176" y="13" width="44" height="17" rx="2.5" fill="#0d1210" stroke="rgba(${THEME.accentRgb},0.42)"/>
  <text x="198" y="25" class="axis-micro" text-anchor="middle" fill="${THEME.accentBright}">v${VERSION}</text>

  <!-- Sliding Active Mode Rail -->
  <g transform="translate(338,10)">
    <rect x="0" y="0" width="282" height="22" rx="3" fill="#070808" stroke="#202523"/>
    <rect class="m tab-focus" x="2" y="2" width="90" height="18" rx="2" fill="rgba(${THEME.accentRgb},0.16)" stroke="${THEME.accent}"/>
    <text x="47" y="14.5" class="tab-label" text-anchor="middle">01 STFT</text>
    <text x="141" y="14.5" class="tab-label" text-anchor="middle">02 COMPARE</text>
    <text x="235" y="14.5" class="tab-label" text-anchor="middle">03 LIVE SPEC</text>
  </g>

  <!-- Right Top Telemetry Badge -->
  <circle class="m status-led" cx="723" cy="21" r="3" fill="${THEME.accentBright}"/>
  <text x="944" y="24.5" class="axis-micro" text-anchor="end" fill="#a8b5ae">48 kHz &#xB7; LOCAL DSP &#xB7; MINERAL EMERALD</text>

  <!-- Main Kinetic Instrument Stage -->
  <g clip-path="url(#stageClip)">
    <rect x="16" y="52" width="858" height="336" rx="5" fill="#070808" stroke="#1c201e"/>
    <rect x="20" y="56" width="850" height="328" fill="url(#bayDotPat)"/>

    ${hero.heroMarkup}
    ${act1Markup}
    ${act2.markup}

    <g class="m act3-layer">
      ${polarStage.markup}
      ${bandpassStage.markup}
      <rect x="26" y="346" width="836" height="36" rx="4" fill="#080a09" stroke="rgba(${THEME.accentRgb},0.36)"/>
      <rect x="26" y="346" width="4" height="36" rx="1" fill="${THEME.accentBright}"/>
      <text x="42" y="368" class="badge-kicker">03 &#xB7; LIVE CQT &amp; POLAR</text>
      <text x="234" y="368" class="badge-copy">IEC ballistics metering, 5-band crossover solo &amp; real-time stereo azimuth</text>
    </g>

    <!-- Full-Stage PixelMatrixRipple Gaussian-Cosine Wavefront Overlay -->
    <g opacity="0.92">
      ${rippleLayer.markup}
    </g>
  </g>

  <!-- Always-On Stereo IEC 60268-18 Pixel Level Meter Rail -->
  ${meterRail.markup}

  <!-- Bottom Kinetic Timeline & Velocity Bar -->
  <rect x="16" y="398" width="930" height="28" rx="4" fill="#0a0c0b" stroke="#202523"/>
  <rect x="26" y="409" width="560" height="6" rx="2" fill="#131715"/>
  <g transform="translate(26,409)">
    <rect class="m master-prog" style="animation-name:masterProg" width="560" height="6" rx="2" fill="${THEME.accent}"/>
  </g>
  <line x1="94" y1="406" x2="94" y2="418" stroke="#2d3431" stroke-width="1"/>
  <line x1="248" y1="406" x2="248" y2="418" stroke="#2d3431" stroke-width="1"/>
  <line x1="399" y1="406" x2="399" y2="418" stroke="#2d3431" stroke-width="1"/>
  <line x1="532" y1="406" x2="532" y2="418" stroke="#2d3431" stroke-width="1"/>
  <text x="936" y="415" class="axis-micro" text-anchor="end" fill="#a4afa9">VS CODE &amp; CURSOR &#xB7; ZERO-LATENCY LOCAL AUDIO &#xB7; MIT</text>
</svg>
`;
}

// ── CLI entry point (--check or generate) ────────────────────────────────────
const svg = buildShowcaseSvg();

assert.doesNotMatch(svg, /<(?:script|image|foreignObject)\b/i);
assert.doesNotMatch(svg, /\b(?:href|src)=|@import|url\((?!#)/i);

if (process.argv.includes("--check")) {
  const existing = readFileSync(OUTPUT_PATH, "utf8");
  assert.equal(
    existing,
    svg,
    "assets/demos/ear-showcase.svg is out of date; run: node bench/demos/showcase.mjs",
  );
  console.log(
    `ear-showcase.svg matches deterministic generator (${(Buffer.byteLength(svg) / 1024).toFixed(1)} KB)`,
  );
} else {
  writeFileSync(OUTPUT_PATH, svg, "utf8");
  console.log(
    `Wrote ${path.relative(ROOT, OUTPUT_PATH)} (${(Buffer.byteLength(svg) / 1024).toFixed(1)} KB)`,
  );
}
