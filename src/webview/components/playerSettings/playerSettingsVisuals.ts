import { Disposable } from "../../../dispose";
import { EventType } from "../../events";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import PlayerSettingsService from "../../services/playerSettingsService";
import {
  fillDotMatrixClipped,
  OSCILLOSCOPE_THEME,
} from "../../utils/dotMatrixCanvas";
import { sanitizeMonitorBandEdges } from "../../utils/liveMonitoring";

const MIN_FREQ_HZ = 10;

function freqToNorm(freq: number, maxFreq: number): number {
  const f = Math.max(MIN_FREQ_HZ, Math.min(maxFreq, freq));
  const lo = Math.log10(MIN_FREQ_HZ);
  const hi = Math.log10(Math.max(MIN_FREQ_HZ * 2, maxFreq));
  return (Math.log10(f) - lo) / Math.max(1e-6, hi - lo);
}

function normToFreq(u: number, maxFreq: number): number {
  const clamped = Math.max(0, Math.min(1, u));
  const lo = Math.log10(MIN_FREQ_HZ);
  const hi = Math.log10(Math.max(MIN_FREQ_HZ * 2, maxFreq));
  return Math.pow(10, lo + clamped * (hi - lo));
}

function formatHzCompact(hz: number): string {
  if (hz >= 1000) {
    const k = hz / 1000;
    return k >= 10 ? `${Math.round(k)}k` : `${k.toFixed(1)}k`;
  }
  return `${Math.round(hz)}`;
}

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

/**
 * Interactive log-frequency HPF / LPF transfer curve canvas.
 * Dragging handles updates playerSettingsService cutoff frequencies; clicking
 * the HPF/LPF status chips toggles each filter directly.
 */
export class FilterResponseVisual extends Disposable {
  private _canvas: HTMLCanvasElement;
  private _settings: PlayerSettingsService;
  private _analyzeSettings: AnalyzeSettingsService;
  private _dragging: "hpf" | "lpf" | null = null;
  private _padL = 28;
  private _padR = 14;
  private _padT = 18;
  private _padB = 20;

  constructor(
    canvas: HTMLCanvasElement,
    settings: PlayerSettingsService,
    analyzeSettings: AnalyzeSettingsService,
  ) {
    super();
    this._canvas = canvas;
    this._settings = settings;
    this._analyzeSettings = analyzeSettings;

    this._register(registerResizeRedraw(canvas, () => this.draw()));

    const onDown = (e: PointerEvent) => this._onPointerDown(e);
    const onMove = (e: PointerEvent) => this._onPointerMove(e);
    const onUp = (e: PointerEvent) => this._onPointerUp(e);
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    this._register({
      dispose: () => {
        canvas.removeEventListener("pointerdown", onDown);
        canvas.removeEventListener("pointermove", onMove);
        canvas.removeEventListener("pointerup", onUp);
        canvas.removeEventListener("pointercancel", onUp);
      },
    });

    const redraw = () => this.draw();
    for (const evt of [
      EventType.PS_UPDATE_ENABLE_HPF,
      EventType.PS_UPDATE_HPF_FREQUENCY,
      EventType.PS_UPDATE_ENABLE_LPF,
      EventType.PS_UPDATE_LPF_FREQUENCY,
      EventType.PS_UPDATE_MATCH_FILTER_FREQUENCY_TO_SPECTROGRAM,
    ]) {
      settings.addEventListener(evt, redraw);
      this._register({
        dispose: () => settings.removeEventListener(evt, redraw),
      });
    }

    this.draw();
  }

  private _maxFreq(): number {
    return Math.max(1000, Math.floor(this._analyzeSettings.sampleRate / 2));
  }

  private _freqToX(freq: number, w: number): number {
    const plotW = Math.max(1, w - this._padL - this._padR);
    return this._padL + freqToNorm(freq, this._maxFreq()) * plotW;
  }

  private _xToFreq(x: number, w: number): number {
    const plotW = Math.max(1, w - this._padL - this._padR);
    const u = (x - this._padL) / plotW;
    return Math.round(normToFreq(u, this._maxFreq()));
  }

  private _onPointerDown(e: PointerEvent): void {
    const rect = this._canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const w = rect.width || 480;

    // Top-left HPF chip & top-right LPF chip allow direct click-to-toggle
    if (y <= 22 && x <= this._padL + 68) {
      this._settings.enableHpf = !this._settings.enableHpf;
      return;
    }
    if (y <= 22 && x >= w - this._padR - 68) {
      this._settings.enableLpf = !this._settings.enableLpf;
      return;
    }

    if (this._settings.matchFilterFrequencyToSpectrogram) {
      return;
    }

    const hpfX = this._freqToX(this._settings.hpfFrequency, w);
    const lpfX = this._freqToX(this._settings.lpfFrequency, w);
    const distH = Math.abs(x - hpfX);
    const distL = Math.abs(x - lpfX);
    if (distH <= distL && distH <= 26) {
      this._dragging = "hpf";
      if (!this._settings.enableHpf) {
        this._settings.enableHpf = true;
      }
    } else if (distL <= 26) {
      this._dragging = "lpf";
      if (!this._settings.enableLpf) {
        this._settings.enableLpf = true;
      }
    } else {
      return;
    }

    if (typeof this._canvas.setPointerCapture === "function") {
      try {
        this._canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore in synthetic pointer environments
      }
    }
    this._applyDragX(x, w);
  }

  private _onPointerMove(e: PointerEvent): void {
    if (!this._dragging) {
      return;
    }
    const rect = this._canvas.getBoundingClientRect();
    this._applyDragX(e.clientX - rect.left, rect.width || 480);
  }

  private _onPointerUp(e: PointerEvent): void {
    if (!this._dragging) {
      return;
    }
    this._dragging = null;
    if (typeof this._canvas.releasePointerCapture === "function") {
      try {
        this._canvas.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
    }
    this.draw();
  }

  private _applyDragX(x: number, w: number): void {
    const hz = this._xToFreq(x, w);
    if (this._dragging === "hpf") {
      this._settings.hpfFrequency = hz;
    } else if (this._dragging === "lpf") {
      this._settings.lpfFrequency = hz;
    }
  }

  public draw(): void {
    if (isHiddenInBrowser(this._canvas)) {
      return;
    }
    const ctx = this._canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    const { w, h, dpr } = syncCanvasSize(this._canvas, 520, 114);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const maxFreq = this._maxFreq();
    const plotL = this._padL;
    const plotR = w - this._padR;
    const plotT = this._padT;
    const plotB = h - this._padB;
    const plotW = Math.max(1, plotR - plotL);
    const plotH = Math.max(1, plotB - plotT);
    const dbToY = (db: number) =>
      plotT + ((3 - Math.max(-24, Math.min(3, db))) / 27) * plotH;
    const zeroY = dbToY(0);

    // Subtle log frequency grid lines & ticks
    ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
    ctx.textBaseline = "top";
    for (const f of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
      if (f > maxFreq) {
        continue;
      }
      const x = Math.round(this._freqToX(f, w)) + 0.5;
      ctx.strokeStyle = OSCILLOSCOPE_THEME.gridLine;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, plotT);
      ctx.lineTo(x, plotB);
      ctx.stroke();

      ctx.fillStyle = OSCILLOSCOPE_THEME.axisText;
      ctx.textAlign = "center";
      ctx.fillText(formatHzCompact(f), x, plotB + 4);
    }

    // 0 dB & -12 dB reference lines
    for (const db of [0, -12, -24]) {
      const y = Math.round(dbToY(db)) + 0.5;
      ctx.strokeStyle =
        db === 0 ? OSCILLOSCOPE_THEME.zeroLine : OSCILLOSCOPE_THEME.gridLine;
      ctx.beginPath();
      ctx.moveTo(plotL, y);
      ctx.lineTo(plotR, y);
      ctx.stroke();
      ctx.fillStyle = OSCILLOSCOPE_THEME.axisText;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(`${db}`, plotL - 5, y);
    }

    const hpfOn = this._settings.enableHpf;
    const lpfOn = this._settings.enableLpf;
    const fH = Math.max(MIN_FREQ_HZ, this._settings.hpfFrequency);
    const fL = Math.max(MIN_FREQ_HZ, this._settings.lpfFrequency);

    // Combined 2nd-order Butterworth magnitude response (used for both curve & handles)
    const evalResponseDb = (f: number): number => {
      let mag2 = 1;
      if (hpfOn) {
        const r = fH / Math.max(MIN_FREQ_HZ, f);
        mag2 *= 1 / (1 + Math.pow(r, 4));
      }
      if (lpfOn) {
        const r = f / fL;
        mag2 *= 1 / (1 + Math.pow(r, 4));
      }
      return 10 * Math.log10(Math.max(1e-6, mag2));
    };

    const samples = 96;
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i <= samples; i++) {
      const u = i / samples;
      const f = normToFreq(u, maxFreq);
      pts.push({ x: plotL + u * plotW, y: dbToY(evalResponseDb(f)) });
    }

    // Dot-matrix hatched fill under passband response
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(plotL, plotB);
    for (const p of pts) {
      ctx.lineTo(p.x, p.y);
    }
    ctx.lineTo(plotR, plotB);
    ctx.closePath();
    fillDotMatrixClipped(
      ctx,
      plotL,
      plotT,
      plotW,
      plotH,
      1,
      hpfOn || lpfOn
        ? OSCILLOSCOPE_THEME.hatchGreen
        : "rgba(180, 196, 188, 0.14)",
      4,
      1.5,
    );
    ctx.restore();

    // Response curve stroke
    ctx.strokeStyle =
      hpfOn || lpfOn
        ? OSCILLOSCOPE_THEME.traceGreenBright
        : "rgba(164, 175, 169, 0.55)";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      if (idx === 0) {
        ctx.moveTo(p.x, p.y);
      } else {
        ctx.lineTo(p.x, p.y);
      }
    });
    ctx.stroke();

    // Draw HPF & LPF cutoff handles seated directly on the combined Butterworth curve
    const drawHandle = (
      kind: "hpf" | "lpf",
      freq: number,
      enabled: boolean,
    ) => {
      const x = this._freqToX(freq, w);
      const y = dbToY(evalResponseDb(freq));
      ctx.save();
      ctx.strokeStyle = enabled
        ? OSCILLOSCOPE_THEME.traceGreen
        : "rgba(124, 134, 128, 0.45)";
      ctx.lineWidth = this._dragging === kind ? 1.8 : 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(x, plotT);
      ctx.lineTo(x, plotB);
      ctx.stroke();
      ctx.setLineDash([]);

      // Square pixel node
      const r = this._dragging === kind ? 5 : 4;
      ctx.fillStyle = "#090b0a";
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
      ctx.strokeStyle = enabled
        ? OSCILLOSCOPE_THEME.traceGreenBright
        : "#68726c";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x - r, y - r, r * 2, r * 2);
      ctx.restore();
    };

    drawHandle("hpf", fH, hpfOn);
    drawHandle("lpf", fL, lpfOn);

    // Top clickable HPF / LPF toggle tags
    const drawTag = (
      label: string,
      x: number,
      alignRight: boolean,
      active: boolean,
    ) => {
      const tw = 64;
      const bx = alignRight ? x - tw : x;
      ctx.fillStyle = active ? "#090b0a" : "rgba(12, 14, 13, 0.85)";
      ctx.fillRect(bx, 2, tw, 14);
      ctx.strokeStyle = active ? OSCILLOSCOPE_THEME.traceGreen : "#2a2f2d";
      ctx.lineWidth = 1;
      ctx.strokeRect(bx + 0.5, 2.5, tw - 1, 13);
      ctx.fillStyle = active ? "#edf5f0" : OSCILLOSCOPE_THEME.axisText;
      ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, bx + tw / 2, 9.5);
    };

    drawTag(`HPF ${formatHzCompact(fH)}`, plotL, false, hpfOn);
    drawTag(`LPF ${formatHzCompact(fL)}`, plotR, true, lpfOn);

    if (this._settings.matchFilterFrequencyToSpectrogram) {
      ctx.fillStyle = "rgba(164, 175, 169, 0.72)";
      ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("LOCKED TO SPECTROGRAM", (plotL + plotR) / 2, zeroY - 12);
    }
  }
}

/**
 * Visual dBFS ceiling meter bar for Hearing Protection (-12 to +12 dBFS).
 */
export class PeakCeilingVisual extends Disposable {
  private _canvas: HTMLCanvasElement;
  private _analyzeSettings: AnalyzeSettingsService;
  private _dragging = false;
  private _padL = 12;
  private _padR = 12;

  constructor(
    canvas: HTMLCanvasElement,
    analyzeSettings: AnalyzeSettingsService,
  ) {
    super();
    this._canvas = canvas;
    this._analyzeSettings = analyzeSettings;

    this._register(registerResizeRedraw(canvas, () => this.draw()));

    const onDown = (e: PointerEvent) => {
      if (!this._analyzeSettings.hearingProtectionEnabled) {
        return;
      }
      this._dragging = true;
      if (typeof canvas.setPointerCapture === "function") {
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          // Ignore
        }
      }
      this._applyPointer(e);
    };
    const onMove = (e: PointerEvent) => {
      if (this._dragging) {
        this._applyPointer(e);
      }
    };
    const onUp = (e: PointerEvent) => {
      if (!this._dragging) {
        return;
      }
      this._dragging = false;
      if (typeof canvas.releasePointerCapture === "function") {
        try {
          canvas.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore
        }
      }
      this.draw();
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    this._register({
      dispose: () => {
        canvas.removeEventListener("pointerdown", onDown);
        canvas.removeEventListener("pointermove", onMove);
        canvas.removeEventListener("pointerup", onUp);
        canvas.removeEventListener("pointercancel", onUp);
      },
    });

    const redraw = () => this.draw();
    analyzeSettings.addEventListener(
      EventType.AS_UPDATE_HEARING_PROTECTION_ENABLED,
      redraw,
    );
    analyzeSettings.addEventListener(
      EventType.AS_UPDATE_HEARING_PROTECTION_PEAK_DBFS,
      redraw,
    );
    this._register({
      dispose: () => {
        analyzeSettings.removeEventListener(
          EventType.AS_UPDATE_HEARING_PROTECTION_ENABLED,
          redraw,
        );
        analyzeSettings.removeEventListener(
          EventType.AS_UPDATE_HEARING_PROTECTION_PEAK_DBFS,
          redraw,
        );
      },
    });

    this.draw();
  }

  private _applyPointer(e: PointerEvent): void {
    const rect = this._canvas.getBoundingClientRect();
    const w = rect.width || 480;
    const plotW = Math.max(1, w - this._padL - this._padR);
    const u = Math.max(
      0,
      Math.min(1, (e.clientX - rect.left - this._padL) / plotW),
    );
    const min = AnalyzeSettingsService.HEARING_PROTECTION_PEAK_DBFS_MIN;
    const max = AnalyzeSettingsService.HEARING_PROTECTION_PEAK_DBFS_MAX;
    const snapped = Math.round((min + u * (max - min)) * 2) / 2;
    this._analyzeSettings.hearingProtectionPeakDbFs = snapped;
  }

  public draw(): void {
    if (isHiddenInBrowser(this._canvas)) {
      return;
    }
    const ctx = this._canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    const { w, h, dpr } = syncCanvasSize(this._canvas, 520, 62);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const min = AnalyzeSettingsService.HEARING_PROTECTION_PEAK_DBFS_MIN;
    const max = AnalyzeSettingsService.HEARING_PROTECTION_PEAK_DBFS_MAX;
    const enabled = this._analyzeSettings.hearingProtectionEnabled;
    const limitDb = this._analyzeSettings.hearingProtectionPeakDbFs;
    const plotL = this._padL;
    const plotR = w - this._padR;
    const plotW = Math.max(1, plotR - plotL);
    const barY = 16;
    const barH = 18;
    const dbToX = (db: number) => plotL + ((db - min) / (max - min)) * plotW;

    const threshX = dbToX(limitDb);
    const zeroX = dbToX(0);

    // Segmented LED track: green safe zone < threshold, muted coral mute zone > threshold
    const step = 6;
    for (let x = plotL; x < plotR - 2; x += step) {
      const segMidDb = min + ((x + 2 - plotL) / plotW) * (max - min);
      const isMuteZone = x + 2 >= threshX;
      if (!enabled) {
        ctx.fillStyle = "rgba(124, 134, 128, 0.16)";
      } else if (isMuteZone) {
        ctx.fillStyle = "rgba(207, 92, 92, 0.34)";
      } else if (segMidDb > 0) {
        ctx.fillStyle = "rgba(201, 162, 75, 0.45)";
      } else {
        ctx.fillStyle = "rgba(60, 168, 110, 0.46)";
      }
      ctx.fillRect(x, barY, step - 2, barH);
    }

    // 0 dBFS calibration mark
    ctx.strokeStyle = "rgba(232, 240, 235, 0.48)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(zeroX) + 0.5, barY - 3);
    ctx.lineTo(Math.round(zeroX) + 0.5, barY + barH + 3);
    ctx.stroke();

    // Threshold marker bar
    ctx.strokeStyle = enabled ? OSCILLOSCOPE_THEME.traceCoral : "#5e6762";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(threshX, barY - 5);
    ctx.lineTo(threshX, barY + barH + 5);
    ctx.stroke();

    // Handle cap
    ctx.fillStyle = "#090b0a";
    ctx.fillRect(threshX - 4, barY - 7, 8, 6);
    ctx.strokeStyle = enabled ? OSCILLOSCOPE_THEME.traceCoral : "#5e6762";
    ctx.lineWidth = 1.2;
    ctx.strokeRect(threshX - 4, barY - 7, 8, 6);

    // Zone caption & ticks
    ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
    ctx.textBaseline = "top";
    for (const db of [-12, -6, 0, 6, 12]) {
      const tx = dbToX(db);
      ctx.fillStyle =
        db === 0
          ? OSCILLOSCOPE_THEME.axisTextBright
          : OSCILLOSCOPE_THEME.axisText;
      ctx.textAlign = db === -12 ? "left" : db === 12 ? "right" : "center";
      ctx.fillText(db > 0 ? `+${db}` : `${db}`, tx, barY + barH + 7);
    }

    ctx.textBaseline = "bottom";
    ctx.fillStyle = enabled
      ? OSCILLOSCOPE_THEME.traceGreenBright
      : OSCILLOSCOPE_THEME.axisText;
    ctx.textAlign = "left";
    ctx.fillText("PASS", plotL, barY - 4);
    ctx.fillStyle = enabled
      ? OSCILLOSCOPE_THEME.traceCoral
      : OSCILLOSCOPE_THEME.axisText;
    ctx.textAlign = "right";
    ctx.fillText(
      `MUTE > ${limitDb > 0 ? `+${limitDb.toFixed(1)}` : limitDb.toFixed(1)} dBFS`,
      plotR,
      barY - 4,
    );
  }
}

const BAND_NAMES = ["SUB", "LOW", "L-MID", "H-MID", "HIGH"] as const;

/**
 * Interactive 5-band crossover visual frequency strip (6 draggable handles).
 */
export class BandCrossoverVisual extends Disposable {
  private _canvas: HTMLCanvasElement;
  private _analyzeSettings: AnalyzeSettingsService;
  private _draggingIdx: number | null = null;
  private _padL = 14;
  private _padR = 14;
  private _padT = 18;
  private _padB = 20;

  constructor(
    canvas: HTMLCanvasElement,
    analyzeSettings: AnalyzeSettingsService,
  ) {
    super();
    this._canvas = canvas;
    this._analyzeSettings = analyzeSettings;

    this._register(registerResizeRedraw(canvas, () => this.draw()));

    const onDown = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const w = rect.width || 520;
      const edges = this._analyzeSettings.monitorBandEdgesHz;
      let bestIdx = -1;
      let bestDist = 20;
      for (let i = 0; i < edges.length; i++) {
        const d = Math.abs(x - this._freqToX(edges[i], w));
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      if (bestIdx < 0) {
        return;
      }
      this._draggingIdx = bestIdx;
      if (typeof canvas.setPointerCapture === "function") {
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          // Ignore
        }
      }
      this._applyDrag(x, w);
    };
    const onMove = (e: PointerEvent) => {
      if (this._draggingIdx === null) {
        return;
      }
      const rect = canvas.getBoundingClientRect();
      this._applyDrag(e.clientX - rect.left, rect.width || 520);
    };
    const onUp = (e: PointerEvent) => {
      if (this._draggingIdx === null) {
        return;
      }
      this._draggingIdx = null;
      if (typeof canvas.releasePointerCapture === "function") {
        try {
          canvas.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore
        }
      }
      this.draw();
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    this._register({
      dispose: () => {
        canvas.removeEventListener("pointerdown", onDown);
        canvas.removeEventListener("pointermove", onMove);
        canvas.removeEventListener("pointerup", onUp);
        canvas.removeEventListener("pointercancel", onUp);
      },
    });

    const redraw = () => this.draw();
    analyzeSettings.addEventListener(
      EventType.AS_UPDATE_MONITOR_BAND_EDGES,
      redraw,
    );
    this._register({
      dispose: () =>
        analyzeSettings.removeEventListener(
          EventType.AS_UPDATE_MONITOR_BAND_EDGES,
          redraw,
        ),
    });

    this.draw();
  }

  private _maxFreq(): number {
    const sr = this._analyzeSettings.sampleRate;
    return Math.max(22050, Math.min(sr / 2, sr * 0.496));
  }

  private _freqToX(freq: number, w: number): number {
    const plotW = Math.max(1, w - this._padL - this._padR);
    return this._padL + freqToNorm(freq, this._maxFreq()) * plotW;
  }

  private _applyDrag(x: number, w: number): void {
    const idx = this._draggingIdx;
    if (idx === null) {
      return;
    }
    const maxFreq = this._maxFreq();
    const plotW = Math.max(1, w - this._padL - this._padR);
    const u = (x - this._padL) / plotW;
    const rawHz = Math.round(normToFreq(u, maxFreq));
    const next = [...this._analyzeSettings.monitorBandEdgesHz];
    if (idx < 0 || idx >= next.length) {
      return;
    }
    const prev = idx === 0 ? MIN_FREQ_HZ - 1 : next[idx - 1];
    const succ = idx === next.length - 1 ? maxFreq + 1 : next[idx + 1];
    let loBound = idx === 0 ? MIN_FREQ_HZ : prev + 10;
    let hiBound = idx === next.length - 1 ? maxFreq : succ - 10;
    if (loBound > hiBound) {
      loBound = idx === 0 ? MIN_FREQ_HZ : prev + 1;
      hiBound = idx === next.length - 1 ? maxFreq : succ - 1;
    }
    if (loBound > hiBound) {
      return;
    }
    next[idx] = Math.max(loBound, Math.min(hiBound, rawHz));
    const sanitized = sanitizeMonitorBandEdges(
      next,
      this._analyzeSettings.sampleRate,
    );
    this._analyzeSettings.monitorBandEdgesHz = [...sanitized];
  }

  public draw(): void {
    if (isHiddenInBrowser(this._canvas)) {
      return;
    }
    const ctx = this._canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    const edges = sanitizeMonitorBandEdges(
      this._analyzeSettings.monitorBandEdgesHz,
      this._analyzeSettings.sampleRate,
    );
    if (edges.length < 6) {
      return;
    }
    const { w, h, dpr } = syncCanvasSize(this._canvas, 520, 108);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const plotT = this._padT;
    const plotB = h - this._padB;
    const plotH = Math.max(1, plotB - plotT);
    const topY = plotT + 8;

    const bandShades = [
      "rgba(60, 168, 110, 0.16)",
      "rgba(60, 168, 110, 0.24)",
      "rgba(60, 168, 110, 0.16)",
      "rgba(60, 168, 110, 0.24)",
      "rgba(60, 168, 110, 0.16)",
    ];

    for (let i = 0; i < 5; i++) {
      const x0 = this._freqToX(edges[i], w);
      const x1 = this._freqToX(edges[i + 1], w);
      const rawBw = Math.max(0, x1 - x0);
      const skirt = Math.min(12, rawBw * 0.22);

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x0, plotB);
      ctx.lineTo(x0 + skirt, topY);
      ctx.lineTo(x1 - skirt, topY);
      ctx.lineTo(x1, plotB);
      ctx.closePath();
      ctx.fillStyle = bandShades[i];
      ctx.fill();
      ctx.strokeStyle = OSCILLOSCOPE_THEME.traceGreen;
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.restore();

      // Band label centered if room
      if (rawBw >= 34) {
        ctx.fillStyle = OSCILLOSCOPE_THEME.axisTextBright;
        ctx.font = '600 10px "JetBrains Mono", ui-monospace, monospace';
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(BAND_NAMES[i], (x0 + x1) / 2, topY + plotH * 0.42);
      }
    }

    // Draggable crossover handles + frequency ticks
    ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
    for (let i = 0; i < edges.length; i++) {
      const x = this._freqToX(edges[i], w);
      const active = this._draggingIdx === i;
      ctx.strokeStyle = active
        ? OSCILLOSCOPE_THEME.traceGreenBright
        : "rgba(215, 232, 222, 0.45)";
      ctx.lineWidth = active ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(x, plotT);
      ctx.lineTo(x, plotB);
      ctx.stroke();

      ctx.fillStyle = "#090b0a";
      ctx.fillRect(x - 3.5, plotT - 4, 7, 7);
      ctx.strokeStyle = active
        ? OSCILLOSCOPE_THEME.traceGreenBright
        : OSCILLOSCOPE_THEME.traceGreen;
      ctx.lineWidth = 1.2;
      ctx.strokeRect(x - 3.5, plotT - 4, 7, 7);

      ctx.fillStyle = OSCILLOSCOPE_THEME.axisText;
      ctx.textAlign =
        i === 0 ? "left" : i === edges.length - 1 ? "right" : "center";
      ctx.textBaseline = "top";
      ctx.fillText(formatHzCompact(edges[i]), x, plotB + 4);
    }
  }
}
