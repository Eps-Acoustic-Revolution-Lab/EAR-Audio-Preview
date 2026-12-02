import { Disposable } from "../../../dispose";
import { EventType } from "../../events";
import AnalyzeSettingsService, {
  FrequencyScale,
  WindowType,
} from "../../services/analyzeSettingsService";
import {
  fillDotMatrixClipped,
  getOscilloscopeTheme,
} from "../../utils/dotMatrixCanvas";
import { UI_THEME_CHANGE_EVENT } from "../../utils/uiTheme";

function syncCanvasSize(
  canvas: HTMLCanvasElement,
  fallbackW: number,
  fallbackH: number,
): { w: number; h: number; dpr: number } {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(canvas.clientWidth || fallbackW));
  const h = Math.max(1, Math.round(canvas.clientHeight || fallbackH));
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  return { w, h, dpr };
}

function isHiddenInBrowser(canvas: HTMLCanvasElement): boolean {
  if (canvas.closest("[hidden]") !== null) {
    return true;
  }
  return (
    typeof ResizeObserver !== "undefined" &&
    (canvas.clientWidth === 0 || canvas.clientHeight === 0)
  );
}

function registerResizeRedraw(
  target: Element,
  onResize: () => void,
): { dispose(): void } {
  if (typeof ResizeObserver === "undefined") {
    return { dispose: () => undefined };
  }
  const ro = new ResizeObserver((entries) => {
    for (const entry of entries) {
      if (entry.contentRect.width > 0 && entry.contentRect.height > 0) {
        onResize();
        return;
      }
    }
  });
  ro.observe(target);
  return { dispose: () => ro.disconnect() };
}

function evalWindowKernel(type: WindowType, u: number): number {
  const t = Math.max(0, Math.min(1, u));
  switch (type) {
    case WindowType.Hamming:
      return 0.54 - 0.46 * Math.cos(2 * Math.PI * t);
    case WindowType.BlackmanHarris:
      return (
        0.35875 -
        0.48829 * Math.cos(2 * Math.PI * t) +
        0.14128 * Math.cos(4 * Math.PI * t) -
        0.01168 * Math.cos(6 * Math.PI * t)
      );
    case WindowType.Triangular:
      return 1 - Math.abs(2 * t - 1);
    case WindowType.Hann:
    default:
      return 0.5 * (1 - Math.cos(2 * Math.PI * t));
  }
}

export interface StftEnginePreviewSource {
  readonly spectrogramVisible: boolean;
  readonly highResolutionSpectrogram: boolean;
  readonly windowType: WindowType;
  readonly windowSize: number;
  readonly fftWindowAuto: boolean;
  readonly inferredAutoWindowSamples: number;
  readonly windowBadgeText?: string;
  readonly frequencyScale: FrequencyScale;
  readonly frequencyScaleHybridRatio: number;
  readonly melFilterNum: number;
  readonly melAxisOnly?: boolean;
  readonly sampleRate: number;
  readonly minFrequency: number;
  readonly maxFrequency: number;
  readonly spectrogramAmplitudeLow: number;
  readonly spectrogramAmplitudeHigh: number;
  subscribe?(redraw: () => void): () => void;
}

/**
 * Unified STFT Engine Visual Preview Canvas:
 *   [Left]   FFT Window Kernel curve + active window size
 *   [Middle] Time–Frequency Heisenberg tiling grid (windowSize + highResolution)
 *   [Right]  Frequency Scale mapping & Mel Triangular Filterbank (density tracks melFilterNum!)
 */
export class StftEngineVisual extends Disposable {
  private _canvas: HTMLCanvasElement;
  private _settings: StftEnginePreviewSource;

  constructor(
    canvas: HTMLCanvasElement,
    settings: AnalyzeSettingsService | StftEnginePreviewSource,
  ) {
    super();
    this._canvas = canvas;
    this._settings = settings;
    this._register(registerResizeRedraw(canvas, () => this.draw()));

    const redraw = () => this.draw();
    if ("subscribe" in settings && typeof settings.subscribe === "function") {
      const unsub = settings.subscribe(redraw);
      this._register({ dispose: unsub });
    } else if (
      "addEventListener" in settings &&
      typeof settings.addEventListener === "function"
    ) {
      const svc = settings as AnalyzeSettingsService;
      for (const evt of [
        EventType.AS_UPDATE_SPECTROGRAM_VISIBLE,
        EventType.AS_UPDATE_HIGH_RESOLUTION_SPECTROGRAM,
        EventType.AS_UPDATE_WINDOW_SIZE_INDEX,
        EventType.AS_UPDATE_FFT_WINDOW_AUTO,
        EventType.AS_UPDATE_WINDOW_TYPE,
        EventType.AS_UPDATE_FFT_BACKEND,
        EventType.AS_UPDATE_FREQUENCY_SCALE,
        EventType.AS_UPDATE_FREQUENCY_SCALE_HYBRID_RATIO,
        EventType.AS_UPDATE_MEL_FILTER_NUM,
        EventType.AS_UPDATE_MIN_FREQUENCY,
        EventType.AS_UPDATE_MAX_FREQUENCY,
        EventType.AS_UPDATE_SPECTROGRAM_AMPLITUDE_LOW,
        EventType.AS_UPDATE_SPECTROGRAM_AMPLITUDE_HIGH,
      ]) {
        svc.addEventListener(evt, redraw);
        this._register({
          dispose: () => svc.removeEventListener(evt, redraw),
        });
      }
    }
    window.addEventListener(UI_THEME_CHANGE_EVENT, redraw);
    this._register({
      dispose: () => window.removeEventListener(UI_THEME_CHANGE_EVENT, redraw),
    });

    this.draw();
  }

  public draw(): void {
    if (isHiddenInBrowser(this._canvas)) {
      return;
    }
    const ctx = this._canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    const { w, h, dpr } = syncCanvasSize(this._canvas, 560, 120);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const theme = getOscilloscopeTheme();
    const s = this._settings;
    const dimmed = !s.spectrogramVisible;
    ctx.globalAlpha = dimmed ? 0.35 : 1;

    const pad = 10;
    const gap = 10;
    const innerW = Math.max(60, w - pad * 2 - gap * 2);
    const col1W = Math.round(innerW * 0.28);
    const col2W = Math.round(innerW * 0.28);
    const col3W = Math.max(60, innerW - col1W - col2W);
    const boxY = 20;
    const boxH = Math.max(40, h - boxY - 18);

    const drawSubFrame = (
      x: number,
      bw: number,
      title: string,
      badge: string,
    ) => {
      // Solid matte obsidian header strip behind text so copy never sits over dot-grid
      ctx.fillStyle = theme.canvasBg;
      ctx.fillRect(x, 0, bw, boxY - 1);
      ctx.strokeStyle = `rgba(${theme.dotTintRgb}, 0.16)`;
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, boxY + 0.5, bw - 1, boxH - 1);

      ctx.font = '600 10px "JetBrains Mono", ui-monospace, monospace';
      ctx.textBaseline = "bottom";
      ctx.fillStyle = theme.axisText;
      ctx.textAlign = "left";
      ctx.fillText(title, x + 2, boxY - 4);
      ctx.fillStyle = theme.traceGreenBright;
      ctx.textAlign = "right";
      ctx.fillText(badge, x + bw - 2, boxY - 4);
    };

    // ── Zone 1: Window Kernel ──────────────────────────────────────────────
    const x1 = pad;
    const winNames = ["HANN", "HAMMING", "B-HARRIS", "TRI"];
    drawSubFrame(x1, col1W, "WINDOW", winNames[s.windowType] ?? "HANN");
    const kL = x1 + 8;
    const kR = x1 + col1W - 8;
    const kT = boxY + 10;
    const kB = boxY + boxH - 8;
    const kW = Math.max(1, kR - kL);
    const kH = Math.max(1, kB - kT);

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(kL, kB);
    const kSteps = 48;
    for (let i = 0; i <= kSteps; i++) {
      const u = i / kSteps;
      const val = evalWindowKernel(s.windowType, u);
      ctx.lineTo(kL + u * kW, kB - val * kH);
    }
    ctx.lineTo(kR, kB);
    ctx.closePath();
    fillDotMatrixClipped(ctx, kL, kT, kW, kH, 1, theme.hatchGreen, 4, 1.5);
    ctx.restore();

    ctx.strokeStyle = theme.traceGreenBright;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i <= kSteps; i++) {
      const u = i / kSteps;
      const val = evalWindowKernel(s.windowType, u);
      const px = kL + u * kW;
      const py = kB - val * kH;
      if (i === 0) {
        ctx.moveTo(px, py);
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();

    // ── Zone 2: Time-Frequency Resolution Tiling Grid ──────────────────────
    const x2 = x1 + col1W + gap;
    const rawWin = s.fftWindowAuto ? s.inferredAutoWindowSamples : s.windowSize;
    const winSize = Number.isFinite(rawWin) && rawWin > 0 ? rawWin : 1024;
    const hiRes = s.highResolutionSpectrogram;
    drawSubFrame(
      x2,
      col2W,
      "T×F GRID",
      s.windowBadgeText ??
        `${s.fftWindowAuto ? "AUTO " : ""}${winSize}${hiRes ? " · HI" : ""}`,
    );

    const sizeLog = Math.max(
      0,
      Math.min(7, Math.log2(Math.max(256, winSize) / 256)),
    );
    const baseCols = Math.max(3, Math.round(11 - sizeLog * 1.05));
    const baseRows = Math.max(3, Math.round(3 + sizeLog * 1.15));
    const cols = hiRes ? Math.min(18, Math.round(baseCols * 1.6)) : baseCols;
    const rows = hiRes ? Math.min(16, Math.round(baseRows * 1.45)) : baseRows;

    const gL = x2 + 6;
    const gT = boxY + 6;
    const gW = Math.max(1, col2W - 12);
    const gH = Math.max(1, boxH - 12);
    const cellW = gW / cols;
    const cellH = gH / rows;

    // Highlight one Heisenberg resolution tile + render grid
    ctx.fillStyle = `rgba(${theme.accentRgb}, 0.24)`;
    ctx.fillRect(gL + cellW, gT + cellH, cellW, cellH);

    ctx.strokeStyle = hiRes
      ? `rgba(${theme.accentGlowRgb}, 0.40)`
      : "rgba(164, 175, 169, 0.26)";
    ctx.lineWidth = 1;
    for (let c = 0; c <= cols; c++) {
      const lx = Math.round(gL + c * cellW) + 0.5;
      ctx.beginPath();
      ctx.moveTo(lx, gT);
      ctx.lineTo(lx, gT + gH);
      ctx.stroke();
    }
    for (let r = 0; r <= rows; r++) {
      const ly = Math.round(gT + r * cellH) + 0.5;
      ctx.beginPath();
      ctx.moveTo(gL, ly);
      ctx.lineTo(gL + gW, ly);
      ctx.stroke();
    }

    // ── Zone 3: Frequency Scale / Mel Triangular Filterbank ────────────────
    const x3 = x2 + col2W + gap;
    const melNum =
      Number.isFinite(s.melFilterNum) && s.melFilterNum > 0
        ? Math.round(s.melFilterNum)
        : 40;
    const hybridRatio = Number.isFinite(s.frequencyScaleHybridRatio)
      ? Math.max(0, Math.min(1, s.frequencyScaleHybridRatio))
      : 0.5;
    const scaleNames = [
      "LINEAR",
      "LOG",
      s.melAxisOnly ? "MEL AXIS" : `MEL ×${melNum}`,
      `HYBRID ${(hybridRatio * 100).toFixed(0)}%`,
    ];
    drawSubFrame(
      x3,
      col3W,
      "FREQ SCALE",
      scaleNames[s.frequencyScale] ?? "LINEAR",
    );

    const fL = x3 + 8;
    const fR = x3 + col3W - 8;
    const fT = boxY + 8;
    const fB = boxY + boxH - 8;
    const fW = Math.max(1, fR - fL);
    const fH = Math.max(1, fB - fT);

    if (s.frequencyScale === FrequencyScale.Mel && !s.melAxisOnly) {
      // Draw actual Mel triangular filterbank whose triangle density reflects melFilterNum
      const count = Math.max(6, Math.min(36, Math.round(melNum / 3)));
      const hzToMel = (hz: number) => 2595 * Math.log10(1 + hz / 700);
      const melToHz = (m: number) => 700 * (Math.pow(10, m / 2595) - 1);
      const sr =
        Number.isFinite(s.sampleRate) && s.sampleRate > 0
          ? s.sampleRate
          : 48000;
      const fMax = Math.max(
        1000,
        Number.isFinite(s.maxFrequency) && s.maxFrequency > 0
          ? s.maxFrequency
          : sr / 2,
      );
      const fMin = Math.max(
        0,
        Math.min(
          fMax - 100,
          Number.isFinite(s.minFrequency) ? s.minFrequency : 0,
        ),
      );
      const mMin = hzToMel(fMin);
      const mMax = hzToMel(fMax);

      for (let i = 0; i < count; i++) {
        const m0 = mMin + (i / (count + 1)) * (mMax - mMin);
        const mc = mMin + ((i + 1) / (count + 1)) * (mMax - mMin);
        const m1 = mMin + ((i + 2) / (count + 1)) * (mMax - mMin);
        const px0 = fL + ((melToHz(m0) - fMin) / Math.max(1, fMax - fMin)) * fW;
        const pxc = fL + ((melToHz(mc) - fMin) / Math.max(1, fMax - fMin)) * fW;
        const px1 = fL + ((melToHz(m1) - fMin) / Math.max(1, fMax - fMin)) * fW;

        ctx.beginPath();
        ctx.moveTo(px0, fB);
        ctx.lineTo(pxc, fT + 4);
        ctx.lineTo(px1, fB);
        ctx.closePath();
        ctx.fillStyle = `rgba(${theme.accentRgb}, 0.12)`;
        ctx.fill();
        ctx.strokeStyle = `rgba(${theme.accentGlowRgb}, 0.65)`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    } else {
      // Linear, Log, or Hybrid blend mapping curve + vertical bin ticks
      const steps = 44;
      const ratio = s.frequencyScaleHybridRatio;
      const evalScale = (u: number) => {
        if (s.frequencyScale === FrequencyScale.Linear) {
          return u;
        }
        if (s.frequencyScale === FrequencyScale.Mel) {
          const melMax = Math.log10(1 + 24000 / 700);
          return Math.log10(1 + (u * 24000) / 700) / melMax;
        }
        const logU = Math.log10(1 + u * 99) / 2;
        if (s.frequencyScale === FrequencyScale.Log) {
          return logU;
        }
        return (1 - ratio) * u + ratio * logU;
      };

      // Subtle reference diagonal
      ctx.strokeStyle = "rgba(164, 175, 169, 0.2)";
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(fL, fB);
      ctx.lineTo(fR, fT);
      ctx.stroke();
      ctx.setLineDash([]);

      // Curve + hatched fill
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(fL, fB);
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        ctx.lineTo(fL + u * fW, fB - evalScale(u) * fH);
      }
      ctx.lineTo(fR, fB);
      ctx.closePath();
      fillDotMatrixClipped(ctx, fL, fT, fW, fH, 1, theme.hatchGreen, 4, 1.5);
      ctx.restore();

      ctx.strokeStyle = theme.traceGreenBright;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const px = fL + u * fW;
        const py = fB - evalScale(u) * fH;
        if (i === 0) {
          ctx.moveTo(px, py);
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
    }

    // Solid bottom footer strip so status text never collides with dot grid
    ctx.globalAlpha = 1;
    ctx.fillStyle = theme.canvasBg;
    ctx.fillRect(0, boxY + boxH + 1, w, h - (boxY + boxH + 1));
    ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
    ctx.textBaseline = "bottom";
    ctx.fillStyle = theme.axisText;
    ctx.textAlign = "left";
    ctx.fillText(
      `${Math.round(s.minFrequency)}–${Math.round(s.maxFrequency)} Hz`,
      pad,
      h - 3,
    );
    ctx.textAlign = "right";
    ctx.fillText(
      `${Math.round(s.spectrogramAmplitudeLow)}..${Math.round(s.spectrogramAmplitudeHigh)} dB`,
      w - pad,
      h - 3,
    );
  }
}

/**
 * Live Spec Spectral Analysis visual preview: FFT vs CQT log bin density + Tilt slope.
 */
export class LiveSpectralVisual extends Disposable {
  private _canvas: HTMLCanvasElement;
  private _settings: AnalyzeSettingsService;

  constructor(canvas: HTMLCanvasElement, settings: AnalyzeSettingsService) {
    super();
    this._canvas = canvas;
    this._settings = settings;
    this._register(registerResizeRedraw(canvas, () => this.draw()));

    const redraw = () => this.draw();
    for (const evt of [
      EventType.AS_UPDATE_LIVE_ANALYSIS_FFT_SIZE,
      EventType.AS_UPDATE_LIVE_SPECTRUM_MODE,
      EventType.AS_UPDATE_LIVE_CQT_LF_RES,
      EventType.AS_UPDATE_LIVE_SPECTRUM_TILT,
    ]) {
      settings.addEventListener(evt, redraw);
      this._register({
        dispose: () => settings.removeEventListener(evt, redraw),
      });
    }
    window.addEventListener(UI_THEME_CHANGE_EVENT, redraw);
    this._register({
      dispose: () => window.removeEventListener(UI_THEME_CHANGE_EVENT, redraw),
    });
    this.draw();
  }

  public draw(): void {
    if (isHiddenInBrowser(this._canvas)) {
      return;
    }
    const ctx = this._canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    const { w, h, dpr } = syncCanvasSize(this._canvas, 520, 76);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const theme = getOscilloscopeTheme();
    const s = this._settings;
    const padL = 12;
    const padR = 12;
    const padT = 18;
    const padB = 18;
    const plotW = Math.max(1, w - padL - padR);
    const plotH = Math.max(1, h - padT - padB);
    const midY = padT + plotH * 0.52;

    // Solid top & bottom strips behind text labels
    ctx.fillStyle = theme.canvasBg;
    ctx.fillRect(0, 0, w, padT - 1);
    ctx.fillRect(0, padT + plotH + 1, w, padB);

    // Bin-density stem markers (FFT sparse low-freq vs CQT uniform log density)
    if (s.liveSpectrumMode === "cqt") {
      const bins = s.liveCqtLfRes === 10 ? 44 : s.liveCqtLfRes === 20 ? 32 : 22;
      ctx.strokeStyle = `rgba(${theme.accentRgb}, 0.42)`;
      ctx.lineWidth = 1;
      for (let i = 0; i <= bins; i++) {
        const x = padL + (i / bins) * plotW;
        ctx.beginPath();
        ctx.moveTo(x, padT + plotH);
        ctx.lineTo(x, padT + plotH - 12);
        ctx.stroke();
      }
    } else {
      const sr =
        Number.isFinite(s.sampleRate) && s.sampleRate > 0
          ? s.sampleRate
          : 48000;
      const fftSize = Math.max(
        512,
        Number.isFinite(s.liveAnalysisFftSize) ? s.liveAnalysisFftSize : 2048,
      );
      const df = sr / fftSize;
      const lo = Math.log10(20);
      const hi = Math.log10(20000);
      ctx.strokeStyle = `rgba(${theme.accentRgb}, 0.36)`;
      ctx.lineWidth = 1;
      let lastX = -10;
      if (df > 0) {
        for (let k = 1; k * df <= 20000; k++) {
          const f = k * df;
          if (f < 20) {
            continue;
          }
          const x = padL + ((Math.log10(f) - lo) / (hi - lo)) * plotW;
          if (x - lastX < 2.2) {
            continue;
          }
          lastX = x;
          ctx.beginPath();
          ctx.moveTo(x, padT + plotH);
          ctx.lineTo(x, padT + plotH - 12);
          ctx.stroke();
        }
      }
    }

    // Tilt reference slope pivoted at 1 kHz
    const tilt = s.liveSpectrumTiltDbPerOct;
    const lo = Math.log10(20);
    const hi = Math.log10(20000);
    const evalTiltY = (f: number) => {
      const oct = Math.log2(f / 1000);
      const db = oct * tilt;
      return Math.max(padT + 2, Math.min(padT + plotH - 2, midY - db * 0.65));
    };

    ctx.strokeStyle = theme.traceGreenBright;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(padL, evalTiltY(20));
    ctx.lineTo(padL + plotW, evalTiltY(20000));
    ctx.stroke();

    // Top summary badges
    ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
    ctx.textBaseline = "top";
    ctx.fillStyle = theme.axisTextBright;
    ctx.textAlign = "left";
    ctx.fillText(
      s.liveSpectrumMode === "cqt"
        ? `CQT · LF ${s.liveCqtLfRes} Hz`
        : `FFT ${s.liveAnalysisFftSize} · ${(s.sampleRate / s.liveAnalysisFftSize).toFixed(1)} Hz/bin`,
      padL,
      3,
    );
    ctx.fillStyle = theme.traceGreenBright;
    ctx.textAlign = "right";
    ctx.fillText(
      tilt === 0 ? "TILT FLAT" : `TILT +${tilt} dB/OCT`,
      w - padR,
      3,
    );

    ctx.fillStyle = theme.axisText;
    ctx.textBaseline = "bottom";
    for (const f of [20, 100, 1000, 10000, 20000]) {
      const x = padL + ((Math.log10(f) - lo) / (hi - lo)) * plotW;
      ctx.textAlign = f === 20 ? "left" : f === 20000 ? "right" : "center";
      ctx.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, x, h - 2);
    }
  }
}

/**
 * Live Spec Ballistics step-impulse decay curve preview (peak hold + release slopes).
 */
export class LiveBallisticsVisual extends Disposable {
  private _canvas: HTMLCanvasElement;
  private _settings: AnalyzeSettingsService;

  constructor(canvas: HTMLCanvasElement, settings: AnalyzeSettingsService) {
    super();
    this._canvas = canvas;
    this._settings = settings;
    this._register(registerResizeRedraw(canvas, () => this.draw()));

    const redraw = () => this.draw();
    for (const evt of [
      EventType.AS_UPDATE_LIVE_POLAR_FIELD_SMOOTHING,
      EventType.AS_UPDATE_LIVE_SPECTRUM_SMOOTHING,
      EventType.AS_UPDATE_LIVE_SPECTRUM_PEAK_HOLD,
      EventType.AS_UPDATE_LIVE_LEVEL_METER_SMOOTHING,
    ]) {
      settings.addEventListener(evt, redraw);
      this._register({
        dispose: () => settings.removeEventListener(evt, redraw),
      });
    }
    window.addEventListener(UI_THEME_CHANGE_EVENT, redraw);
    this._register({
      dispose: () => window.removeEventListener(UI_THEME_CHANGE_EVENT, redraw),
    });
    this.draw();
  }

  public draw(): void {
    if (isHiddenInBrowser(this._canvas)) {
      return;
    }
    const ctx = this._canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    const { w, h, dpr } = syncCanvasSize(this._canvas, 520, 74);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const theme = getOscilloscopeTheme();
    const s = this._settings;
    const padL = 12;
    const padR = 12;
    const padT = 16;
    const padB = 16;
    const plotW = Math.max(1, w - padL - padR);
    const plotH = Math.max(1, h - padT - padB);
    const spanSec = 4.0;
    const dbRange = 48;

    ctx.fillStyle = theme.canvasBg;
    ctx.fillRect(0, 0, w, padT - 1);

    const plotDecay = (
      holdSec: number,
      releaseDbps: number,
      color: string,
      dashed: boolean,
    ) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      if (dashed) {
        ctx.setLineDash([3, 3]);
      }
      ctx.beginPath();
      const t0 = 0.25;
      const xStart = padL + (t0 / spanSec) * plotW;
      const xHold = padL + (Math.min(spanSec, t0 + holdSec) / spanSec) * plotW;
      ctx.moveTo(padL, padT + plotH);
      ctx.lineTo(xStart, padT + 4);
      ctx.lineTo(xHold, padT + 4);
      const decaySec = dbRange / Math.max(0.5, releaseDbps);
      const tEnd = Math.min(spanSec, t0 + holdSec + decaySec);
      const dbAtEnd = Math.min(dbRange, (tEnd - t0 - holdSec) * releaseDbps);
      const xEnd = padL + (tEnd / spanSec) * plotW;
      const yEnd = padT + 4 + (dbAtEnd / dbRange) * (plotH - 4);
      ctx.lineTo(xEnd, yEnd);
      if (xEnd < padL + plotW) {
        ctx.lineTo(padL + plotW, padT + plotH);
      }
      ctx.stroke();
      ctx.restore();
    };

    plotDecay(
      0,
      s.livePolarFieldReleaseDbPerSec,
      "rgba(164, 175, 169, 0.55)",
      true,
    );
    plotDecay(0, s.liveLevelMeterReleaseDbPerSec, theme.traceAmber, false);
    plotDecay(
      s.liveSpectrumPeakHoldSec,
      s.liveSpectrumReleaseDbPerSec,
      theme.traceGreenBright,
      false,
    );

    ctx.font = '9.5px "JetBrains Mono", ui-monospace, monospace';
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    ctx.fillStyle = theme.traceGreenBright;
    ctx.fillText(
      `SPEC HOLD ${s.liveSpectrumPeakHoldSec.toFixed(2)}s · ${s.liveSpectrumReleaseDbPerSec.toFixed(0)} dB/s`,
      padL,
      3,
    );
    ctx.textAlign = "right";
    ctx.fillStyle = theme.traceAmber;
    ctx.fillText(
      `METER ${s.liveLevelMeterReleaseDbPerSec.toFixed(0)} dB/s`,
      w - padR,
      3,
    );
  }
}
