import { Disposable } from "../../../dispose";
import { EventType } from "../../events";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import PlayerSettingsService from "../../services/playerSettingsService";
import {
  fillDotMatrixClipped,
  getOscilloscopeTheme,
} from "../../utils/dotMatrixCanvas";
import { UI_THEME_CHANGE_EVENT } from "../../utils/uiTheme";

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
    window.addEventListener(UI_THEME_CHANGE_EVENT, redraw);
    this._register({
      dispose: () => window.removeEventListener(UI_THEME_CHANGE_EVENT, redraw),
    });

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

    const theme = getOscilloscopeTheme();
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

    // Solid dark axis gutters so text labels never sit over dot-matrix texture
    ctx.fillStyle = theme.canvasBg;
    ctx.fillRect(0, 0, w, plotT);
    ctx.fillRect(0, plotB, w, h - plotB);
    ctx.fillRect(0, 0, plotL, h);

    // Subtle log frequency grid lines & ticks
    ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
    ctx.textBaseline = "top";
    for (const f of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
      if (f > maxFreq) {
        continue;
      }
      const x = Math.round(this._freqToX(f, w)) + 0.5;
      ctx.strokeStyle = theme.gridLine;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, plotT);
      ctx.lineTo(x, plotB);
      ctx.stroke();

      ctx.fillStyle = theme.axisText;
      ctx.textAlign = "center";
      ctx.fillText(formatHzCompact(f), x, plotB + 4);
    }

    // 0 dB & -12 dB reference lines
    for (const db of [0, -12, -24]) {
      const y = Math.round(dbToY(db)) + 0.5;
      ctx.strokeStyle = db === 0 ? theme.zeroLine : theme.gridLine;
      ctx.beginPath();
      ctx.moveTo(plotL, y);
      ctx.lineTo(plotR, y);
      ctx.stroke();
      ctx.fillStyle = theme.axisText;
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
      hpfOn || lpfOn ? theme.hatchGreen : "rgba(180, 196, 188, 0.14)",
      4,
      1.5,
    );
    ctx.restore();

    // Response curve stroke
    ctx.strokeStyle =
      hpfOn || lpfOn ? theme.traceGreenBright : "rgba(164, 175, 169, 0.55)";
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
        ? theme.traceGreen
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
      ctx.strokeStyle = enabled ? theme.traceGreenBright : "#68726c";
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
      const tw = 68;
      const bx = alignRight ? x - tw : x;
      ctx.fillStyle = active ? "#090b0a" : "rgba(12, 14, 13, 0.94)";
      ctx.fillRect(bx, 2, tw, 15);
      ctx.strokeStyle = active ? theme.traceGreen : "#2a2f2d";
      ctx.lineWidth = 1;
      ctx.strokeRect(bx + 0.5, 2.5, tw - 1, 14);
      ctx.fillStyle = active ? theme.axisTextBright : theme.axisText;
      ctx.font = '600 10px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, bx + tw / 2, 9.5);
    };

    drawTag(`HPF ${formatHzCompact(fH)}`, plotL, false, hpfOn);
    drawTag(`LPF ${formatHzCompact(fL)}`, plotR, true, lpfOn);

    if (this._settings.matchFilterFrequencyToSpectrogram) {
      const lockText = "LOCKED TO SPECTROGRAM";
      const lw = 148;
      const lx = Math.round((plotL + plotR - lw) / 2);
      const ly = Math.round(zeroY - 21);
      ctx.fillStyle = theme.labelPlateBg;
      ctx.fillRect(lx, ly, lw, 16);
      ctx.strokeStyle = theme.labelPlateBorder;
      ctx.lineWidth = 1;
      ctx.strokeRect(lx + 0.5, ly + 0.5, lw - 1, 15);
      ctx.fillStyle = theme.axisTextBright;
      ctx.font = '600 9.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(lockText, lx + lw / 2, ly + 8.5);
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
    window.addEventListener(UI_THEME_CHANGE_EVENT, redraw);
    this._register({
      dispose: () => window.removeEventListener(UI_THEME_CHANGE_EVENT, redraw),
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

    const theme = getOscilloscopeTheme();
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

    // Solid dark header & footer strips behind caption/tick text
    ctx.fillStyle = theme.canvasBg;
    ctx.fillRect(0, 0, w, barY - 2);
    ctx.fillRect(0, barY + barH + 3, w, h - (barY + barH + 3));

    const threshX = dbToX(limitDb);
    const zeroX = dbToX(0);

    // Segmented LED track: themed safe zone < threshold, muted coral mute zone > threshold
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
        ctx.fillStyle = `rgba(${theme.accentRgb}, 0.46)`;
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
    ctx.strokeStyle = enabled ? theme.traceCoral : "#5e6762";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(threshX, barY - 5);
    ctx.lineTo(threshX, barY + barH + 5);
    ctx.stroke();

    // Handle cap
    ctx.fillStyle = "#090b0a";
    ctx.fillRect(threshX - 4, barY - 7, 8, 6);
    ctx.strokeStyle = enabled ? theme.traceCoral : "#5e6762";
    ctx.lineWidth = 1.2;
    ctx.strokeRect(threshX - 4, barY - 7, 8, 6);

    // Zone caption & ticks
    ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
    ctx.textBaseline = "top";
    for (const db of [-12, -6, 0, 6, 12]) {
      const tx = dbToX(db);
      ctx.fillStyle = db === 0 ? theme.axisTextBright : theme.axisText;
      ctx.textAlign = db === -12 ? "left" : db === 12 ? "right" : "center";
      ctx.fillText(db > 0 ? `+${db}` : `${db}`, tx, barY + barH + 7);
    }

    ctx.textBaseline = "bottom";
    ctx.fillStyle = enabled ? theme.traceGreenBright : theme.axisText;
    ctx.textAlign = "left";
    ctx.fillText("PASS", plotL, barY - 4);
    ctx.fillStyle = enabled ? theme.traceCoral : theme.axisText;
    ctx.textAlign = "right";
    ctx.fillText(
      `MUTE > ${limitDb > 0 ? `+${limitDb.toFixed(1)}` : limitDb.toFixed(1)} dBFS`,
      plotR,
      barY - 4,
    );
  }
}
