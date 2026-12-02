import Component from "../../component";
import { EventType } from "../../events";
import type { EqFilterBand } from "../../../shared/headphoneEq";
import {
  fillDotMatrixBackdrop,
  fillDotMatrixClipped,
  getOscilloscopeTheme,
} from "../../utils/dotMatrixCanvas";
import { UI_THEME_CHANGE_EVENT } from "../../utils/uiTheme";
import {
  bandColorAlpha,
  bandColorForIndex,
  dbGridLines,
  dbGridStep,
  DEFAULT_DISPLAY_RANGE,
  FREQ_TICKS,
  formatFreqAxisLabel,
  freqToPlotX,
  gainToPlotY,
  getBandFrequencyResponseDb,
  plotXToFreq,
  plotYToGain,
} from "../../utils/eqCanvasMath";

const FULL_PAD_L = 18;
const FULL_PAD_R = 40;
const FULL_PAD_T = 56;
const FULL_PAD_B = 54;
const MORPH_DURATION_MS = 230;
const MIN_Q = 0.1;
const MAX_Q = 18;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function formatTooltipFreq(hz: number): string {
  if (hz >= 1000) {
    return `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)} kHz`;
  }
  return `${Math.round(hz)} Hz`;
}

function formatTooltipGain(db: number): string {
  const sign = db > 0.05 ? "+" : "";
  return `${sign}${db.toFixed(1)} dB`;
}

export default class ParametricEqEditorComponent extends Component {
  private _canvas: HTMLCanvasElement;
  private _ctx: CanvasRenderingContext2D;
  private _filters: EqFilterBand[] = [];
  private _previewFilters: EqFilterBand[] | null = null;
  private _morphFromFilters: EqFilterBand[] | null = null;
  private _morphStartMs = 0;
  private _morphT = 1;
  private _morphRaf = 0;
  private _sampleRate = 48000;
  private _plotTop = FULL_PAD_T;
  private _plotBottom = FULL_PAD_B;
  private _dragIndex = -1;
  private _hoverIndex = -1;
  private _onChange: (filters: EqFilterBand[]) => void;

  constructor(
    canvasSelector: string,
    sampleRate: number,
    onChange: (filters: EqFilterBand[]) => void,
  ) {
    super();
    this._sampleRate =
      Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
    this._onChange = onChange;
    const canvas = document.querySelector(canvasSelector) as HTMLCanvasElement;
    if (!canvas) {
      throw new Error(`Canvas not found: ${canvasSelector}`);
    }
    this._canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("2d context unavailable");
    }
    this._ctx = ctx;

    this._addEventlistener(canvas, EventType.MOUSE_DOWN, (e: MouseEvent) =>
      this._onPointerDown(e),
    );
    this._addEventlistener(window, EventType.MOUSE_MOVE, (e: MouseEvent) =>
      this._onPointerMove(e),
    );
    this._addEventlistener(window, EventType.MOUSE_UP, () =>
      this._onPointerUp(),
    );
    this._addEventlistener(canvas, EventType.MOUSE_LEAVE, () => {
      if (this._dragIndex < 0 && this._hoverIndex >= 0) {
        this._hoverIndex = -1;
        this._canvas.style.cursor = "default";
        this._draw();
      }
    });
    const onWheel = (e: WheelEvent) => this._onWheel(e);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    this._register({
      dispose: () => canvas.removeEventListener("wheel", onWheel),
    });

    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => this.resize());
      ro.observe(canvas);
      this._register({ dispose: () => ro.disconnect() });
    }
    this._addEventlistener(window, UI_THEME_CHANGE_EVENT, () => this._draw());
    this._register({ dispose: () => this._stopMorph() });
  }

  private _stopMorph(): void {
    if (this._morphRaf !== 0) {
      cancelAnimationFrame(this._morphRaf);
      this._morphRaf = 0;
    }
    this._morphFromFilters = null;
    this._morphT = 1;
  }

  public setFilters(filters: EqFilterBand[]): void {
    this._stopMorph();
    this._filters = structuredClone(filters);
    if (this._dragIndex >= this._filters.length) {
      this._dragIndex = -1;
    }
    if (this._hoverIndex >= this._filters.length) {
      this._hoverIndex = -1;
    }
    this._draw();
  }

  /**
   * Smoothly morphs the rendered EQ transfer curve from the current filters
   * to the next set of filters (respecting prefers-reduced-motion).
   */
  public transitionToFilters(filters: EqFilterBand[]): void {
    const next = structuredClone(filters);
    if (
      prefersReducedMotion() ||
      this._canvas.clientWidth <= 0 ||
      this._canvas.clientHeight <= 0
    ) {
      this.setFilters(next);
      return;
    }
    const prev = structuredClone(this._filters);
    this._stopMorph();
    this._dragIndex = -1;
    this._hoverIndex = -1;
    this._morphFromFilters = prev;
    this._filters = next;
    this._morphStartMs = performance.now();
    this._morphT = 0;

    const tick = (nowMs: number) => {
      const raw = Math.min(
        1,
        Math.max(0, (nowMs - this._morphStartMs) / MORPH_DURATION_MS),
      );
      // Cubic ease-out
      this._morphT = 1 - Math.pow(1 - raw, 3);
      this._draw();
      if (raw < 1) {
        this._morphRaf = requestAnimationFrame(tick);
      } else {
        this._morphRaf = 0;
        this._morphFromFilters = null;
        this._morphT = 1;
        this._draw();
      }
    };
    this._morphRaf = requestAnimationFrame(tick);
  }

  /**
   * Renders a dashed ghost preview curve over the live EQ canvas while the
   * user browses presets in the FabFilter-style library drawer.
   */
  public setPreviewFilters(filters: EqFilterBand[] | null): void {
    this._previewFilters = filters ? structuredClone(filters) : null;
    this._draw();
  }

  private _minHz(): number {
    return 20;
  }

  private _maxHz(): number {
    return Math.max(this._minHz() * 2, Math.min(this._sampleRate / 2, 20000));
  }

  private _plotMetrics(w: number, h: number) {
    const plotW = Math.max(1, w - FULL_PAD_L - FULL_PAD_R);
    const plotH = Math.max(1, h - this._plotTop - this._plotBottom);
    return { plotW, plotH };
  }

  private _clientToPlot(x: number, y: number) {
    const w = this._canvas.clientWidth;
    const h = this._canvas.clientHeight;
    const { plotW, plotH } = this._plotMetrics(w, h);
    return {
      px: x - FULL_PAD_L,
      py: y - this._plotTop,
      plotW,
      plotH,
      w,
      h,
    };
  }

  private _rect() {
    return this._canvas.getBoundingClientRect();
  }

  private _hitHandle(
    px: number,
    py: number,
    plotW: number,
    plotH: number,
  ): number {
    const minHz = this._minHz();
    const maxHz = this._maxHz();
    for (let i = 0; i < this._filters.length; i++) {
      const f = this._filters[i];
      if (!f.enabled) {
        continue;
      }
      const hx = freqToPlotX(f.frequency, plotW, minHz, maxHz);
      const hy = gainToPlotY(f.gainDb, plotH, DEFAULT_DISPLAY_RANGE);
      if (Math.hypot(px - hx, py - hy) < 12) {
        return i;
      }
    }
    return -1;
  }

  private _onPointerDown(e: MouseEvent): void {
    if (e.button !== 0) {
      return;
    }
    const r = this._rect();
    const { px, py, plotW, plotH } = this._clientToPlot(
      e.clientX - r.left,
      e.clientY - r.top,
    );
    this._dragIndex = this._hitHandle(px, py, plotW, plotH);
    if (this._dragIndex >= 0) {
      this._canvas.style.cursor = "grabbing";
      this._draw();
    }
  }

  private _onPointerMove(e: MouseEvent): void {
    if (this._dragIndex >= 0) {
      if (this._dragIndex >= this._filters.length) {
        this._dragIndex = -1;
        this._canvas.style.cursor = "default";
        return;
      }
      const r = this._rect();
      const { px, py, plotW, plotH } = this._clientToPlot(
        e.clientX - r.left,
        e.clientY - r.top,
      );
      const minHz = this._minHz();
      const maxHz = this._maxHz();
      const band = this._filters[this._dragIndex];
      band.frequency = plotXToFreq(
        Math.max(0, Math.min(plotW, px)),
        plotW,
        minHz,
        maxHz,
      );
      band.gainDb = plotYToGain(
        Math.max(0, Math.min(plotH, py)),
        plotH,
        DEFAULT_DISPLAY_RANGE,
      );
      this._onChange(structuredClone(this._filters));
      this._draw();
      return;
    }

    if (e.target !== this._canvas) {
      if (this._hoverIndex >= 0) {
        this._hoverIndex = -1;
        this._canvas.style.cursor = "default";
        this._draw();
      }
      return;
    }

    const r = this._rect();
    const { px, py, plotW, plotH } = this._clientToPlot(
      e.clientX - r.left,
      e.clientY - r.top,
    );
    const nextHover = this._hitHandle(px, py, plotW, plotH);
    if (nextHover !== this._hoverIndex) {
      this._hoverIndex = nextHover;
      this._canvas.style.cursor = nextHover >= 0 ? "grab" : "default";
      this._draw();
    }
  }

  private _onPointerUp(): void {
    if (this._dragIndex >= 0) {
      this._dragIndex = -1;
      this._canvas.style.cursor = this._hoverIndex >= 0 ? "grab" : "default";
      this._draw();
    }
  }

  private _onWheel(e: WheelEvent): void {
    if (e.deltaY === 0) {
      return;
    }
    const idx = this._dragIndex >= 0 ? this._dragIndex : this._hoverIndex;
    if (idx < 0 || idx >= this._filters.length) {
      return;
    }
    e.preventDefault();
    const band = this._filters[idx];
    const baseQ = Number.isFinite(band.q) && band.q > 0 ? band.q : 1;
    const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
    band.q = Math.max(
      MIN_Q,
      Math.min(MAX_Q, Number((baseQ * factor).toFixed(2))),
    );
    this._onChange(structuredClone(this._filters));
    this._draw();
  }

  private _drawGridAndAxes(
    ctx: CanvasRenderingContext2D,
    plotW: number,
    plotH: number,
  ): void {
    const minHz = this._minHz();
    const maxHz = this._maxHz();
    const ox = FULL_PAD_L;
    const oy = this._plotTop;

    const theme = getOscilloscopeTheme();
    ctx.save();
    ctx.translate(ox, oy);

    ctx.strokeStyle = theme.gridLine;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 4]);
    for (const hz of FREQ_TICKS) {
      if (hz < minHz || hz > maxHz) {
        continue;
      }
      const x = Math.floor(freqToPlotX(hz, plotW, minHz, maxHz)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, plotH);
      ctx.stroke();
    }

    const dbLines = dbGridLines(DEFAULT_DISPLAY_RANGE);
    for (const db of dbLines) {
      const y = Math.floor(gainToPlotY(db, plotH, DEFAULT_DISPLAY_RANGE)) + 0.5;
      ctx.setLineDash(db === 0 ? [] : [2, 4]);
      ctx.strokeStyle = db === 0 ? theme.zeroLine : theme.gridLine;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    ctx.restore();

    ctx.fillStyle = theme.axisText;
    ctx.font =
      '10px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (const hz of FREQ_TICKS) {
      if (hz < minHz || hz > maxHz) {
        continue;
      }
      const x = ox + freqToPlotX(hz, plotW, minHz, maxHz);
      if (x < ox + 8 || x > ox + plotW - 6) {
        continue;
      }
      ctx.fillText(formatFreqAxisLabel(hz), x, oy + plotH + 6);
    }

    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const dbStep = dbGridStep(DEFAULT_DISPLAY_RANGE);
    const pxPerStep = (plotH * dbStep) / (DEFAULT_DISPLAY_RANGE * 3);
    const labelStep = dbStep * Math.ceil(12 / pxPerStep);
    for (const db of dbLines) {
      if (db % labelStep !== 0) {
        continue;
      }
      const y = oy + gainToPlotY(db, plotH, DEFAULT_DISPLAY_RANGE);
      const label = db > 0 ? `+${db}` : `${db}`;
      ctx.fillStyle = db === 0 ? theme.axisTextBright : theme.axisText;
      ctx.fillText(label, ox + plotW + 6, y);
    }
  }

  private _sumDbAt(freq: number, filters: readonly EqFilterBand[]): number {
    let total = 0;
    for (let i = 0; i < filters.length; i++) {
      if (filters[i].enabled) {
        total += getBandFrequencyResponseDb(freq, filters[i]);
      }
    }
    return total;
  }

  private _drawPreviewCurve(
    ctx: CanvasRenderingContext2D,
    plotW: number,
    plotH: number,
  ): void {
    const preview = this._previewFilters;
    if (!preview || !preview.length) {
      return;
    }
    const minHz = this._minHz();
    const maxHz = this._maxHz();
    const y0 = gainToPlotY(0, plotH, DEFAULT_DISPLAY_RANGE);
    const hasPath2D = typeof Path2D !== "undefined";
    const strokePath = hasPath2D ? new Path2D() : null;

    ctx.save();
    ctx.beginPath();
    let started = false;
    for (let x = 0; x <= plotW; x += 2) {
      const freq = plotXToFreq(x, plotW, minHz, maxHz);
      const total = this._sumDbAt(freq, preview);
      const y = gainToPlotY(total, plotH, DEFAULT_DISPLAY_RANGE);
      if (!started) {
        strokePath?.moveTo(x, y);
        ctx.moveTo(x, y0);
        ctx.lineTo(x, y);
        started = true;
      } else {
        strokePath?.lineTo(x, y);
        ctx.lineTo(x, y);
      }
    }
    const theme = getOscilloscopeTheme();
    if (started) {
      ctx.lineTo(plotW, y0);
      ctx.closePath();
      ctx.fillStyle = `rgba(${theme.accentGlowRgb}, 0.08)`;
      ctx.fill();
    }

    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = `rgba(${theme.accentGlowRgb}, 0.85)`;
    ctx.lineWidth = 1.75;
    if (strokePath) {
      ctx.stroke(strokePath);
    } else {
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Subtle hollow square ghost handles for the candidate preset
    for (let i = 0; i < preview.length; i++) {
      const band = preview[i];
      if (!band.enabled) {
        continue;
      }
      const hx = Math.round(freqToPlotX(band.frequency, plotW, minHz, maxHz));
      const hy = Math.round(
        gainToPlotY(band.gainDb, plotH, DEFAULT_DISPLAY_RANGE),
      );
      ctx.strokeStyle = `rgba(${theme.accentGlowRgb}, 0.72)`;
      ctx.lineWidth = 1.25;
      ctx.strokeRect(hx - 3.5, hy - 3.5, 7, 7);
    }

    // Floating PREVIEW chip on top-right of plot area (solid plate — never raw over dots)
    const tagText = "CURVE PREVIEW";
    ctx.font = '600 9.5px "JetBrains Mono", ui-monospace, monospace';
    const tagW = 92;
    const tx = Math.max(8, plotW - tagW - 8);
    const ty = 6;
    ctx.fillStyle = theme.labelPlateBg;
    ctx.fillRect(tx, ty, tagW, 18);
    ctx.strokeStyle = `rgba(${theme.accentRgb}, 0.62)`;
    ctx.lineWidth = 1;
    ctx.strokeRect(tx + 0.5, ty + 0.5, tagW - 1, 17);
    ctx.fillStyle = theme.traceGreenBright;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tagText, tx + tagW / 2, ty + 9.5);
    ctx.restore();
  }

  private _drawBandCurves(
    ctx: CanvasRenderingContext2D,
    plotW: number,
    plotH: number,
  ): void {
    const minHz = this._minHz();
    const maxHz = this._maxHz();
    const y0 = gainToPlotY(0, plotH, DEFAULT_DISPLAY_RANGE);
    const hasPath2D = typeof Path2D !== "undefined";
    const activeIdx = this._dragIndex >= 0 ? this._dragIndex : this._hoverIndex;

    // Individual band contours (restrained low-saturation studio mineral colors)
    for (let i = 0; i < this._filters.length; i++) {
      const band = this._filters[i];
      if (!band.enabled) {
        continue;
      }
      const isFocus = i === activeIdx;
      const alpha = isFocus ? 0.82 : 0.24;
      const path = hasPath2D ? new Path2D() : null;
      ctx.beginPath();
      let started = false;
      for (let x = 0; x <= plotW; x += 2) {
        const freq = plotXToFreq(x, plotW, minHz, maxHz);
        const gainDb = getBandFrequencyResponseDb(freq, band);
        const y = gainToPlotY(gainDb, plotH, DEFAULT_DISPLAY_RANGE);
        if (!started) {
          path?.moveTo(x, y);
          ctx.moveTo(x, y0);
          ctx.lineTo(x, y);
          started = true;
        } else {
          path?.lineTo(x, y);
          ctx.lineTo(x, y);
        }
      }
      if (isFocus && started) {
        ctx.lineTo(plotW, y0);
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, 0, 0, plotH);
        grad.addColorStop(0, bandColorAlpha(i, 0.24));
        grad.addColorStop(
          Math.max(0, Math.min(1, y0 / plotH)),
          "rgba(0, 0, 0, 0)",
        );
        grad.addColorStop(1, bandColorAlpha(i, 0.24));
        ctx.fillStyle = grad;
        ctx.fill();
      }
      ctx.strokeStyle = bandColorAlpha(i, alpha);
      ctx.lineWidth = isFocus ? 1.8 : 1.1;
      if (path) {
        ctx.stroke(path);
      } else {
        ctx.stroke();
      }
    }

    // Combined EQ curve (theme-unified mineral-emerald trace + quantized pixel-dot fill)
    const fromFilters = this._morphFromFilters;
    const morphT = this._morphT;
    const sumPath = hasPath2D ? new Path2D() : null;
    ctx.beginPath();
    let started = false;
    for (let x = 0; x <= plotW; x += 1) {
      const freq = plotXToFreq(x, plotW, minHz, maxHz);
      const targetDb = this._sumDbAt(freq, this._filters);
      const total =
        fromFilters && morphT < 1
          ? this._sumDbAt(freq, fromFilters) * (1 - morphT) + targetDb * morphT
          : targetDb;
      const y = gainToPlotY(total, plotH, DEFAULT_DISPLAY_RANGE);
      if (!started) {
        sumPath?.moveTo(x, y);
        ctx.moveTo(x, y0);
        ctx.lineTo(x, y);
        started = true;
      } else {
        sumPath?.lineTo(x, y);
        ctx.lineTo(x, y);
      }
    }
    const theme = getOscilloscopeTheme();
    if (started) {
      ctx.lineTo(plotW, y0);
      ctx.closePath();
      ctx.fillStyle = `rgba(${theme.accentRgb}, 0.14)`;
      ctx.fill();
      fillDotMatrixClipped(
        ctx,
        0,
        0,
        plotW,
        plotH,
        1,
        theme.hatchGreen,
        4,
        1.5,
      );
    }

    // Subtle themed halo + crisp studio trace
    if (sumPath) {
      ctx.strokeStyle = `rgba(${theme.accentRgb}, 0.24)`;
      ctx.lineWidth = 5;
      ctx.stroke(sumPath);
      ctx.strokeStyle = theme.traceGreenBright;
      ctx.lineWidth = 2.1;
      ctx.stroke(sumPath);
    } else {
      ctx.strokeStyle = theme.traceGreenBright;
      ctx.lineWidth = 2.1;
      ctx.stroke();
    }
  }

  private _drawHandles(
    ctx: CanvasRenderingContext2D,
    plotW: number,
    plotH: number,
  ): void {
    const theme = getOscilloscopeTheme();
    const minHz = this._minHz();
    const maxHz = this._maxHz();
    const activeIdx = this._dragIndex >= 0 ? this._dragIndex : this._hoverIndex;

    for (let i = 0; i < this._filters.length; i++) {
      const band = this._filters[i];
      if (!band.enabled) {
        continue;
      }
      const x = freqToPlotX(band.frequency, plotW, minHz, maxHz);
      const y = gainToPlotY(band.gainDb, plotH, DEFAULT_DISPLAY_RANGE);
      const isFocus = i === activeIdx;
      const color = bandColorForIndex(i);
      const radius = isFocus ? 6.5 : 5;

      // Active outer themed focus ring
      if (isFocus) {
        ctx.beginPath();
        ctx.arc(x, y, radius + 4, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${theme.accentRgb}, 0.48)`;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      // Matte-black node core + themed ring (flat studio aesthetic)
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fillStyle = "#080909";
      ctx.fill();
      ctx.strokeStyle = isFocus ? theme.traceGreenBright : color;
      ctx.lineWidth = isFocus ? 2.2 : 1.8;
      ctx.stroke();

      // Tiny inner pixel dot
      ctx.fillStyle = isFocus ? theme.traceGreenBright : color;
      ctx.fillRect(Math.round(x) - 1, Math.round(y) - 1, 2, 2);
    }

    // Floating FabFilter-style handle readout badge on hover/drag
    if (activeIdx >= 0 && activeIdx < this._filters.length) {
      const band = this._filters[activeIdx];
      if (band.enabled) {
        const hx = freqToPlotX(band.frequency, plotW, minHz, maxHz);
        const hy = gainToPlotY(band.gainDb, plotH, DEFAULT_DISPLAY_RANGE);
        const label = `${formatTooltipFreq(band.frequency)} · ${formatTooltipGain(band.gainDb)} · Q ${band.q.toFixed(1)}`;
        ctx.font = '500 10px "JetBrains Mono", ui-monospace, monospace';
        const padX = 8;
        const boxW = Math.max(124, label.length * 6.1 + padX * 2);
        const boxH = 22;
        const bx = Math.max(6, Math.min(plotW - boxW - 6, hx - boxW / 2));
        const by = hy > 36 ? hy - boxH - 12 : hy + 14;
        ctx.fillStyle = theme.labelPlateBg;
        ctx.fillRect(bx, by, boxW, boxH);
        ctx.strokeStyle = theme.traceGreen;
        ctx.lineWidth = 1;
        ctx.strokeRect(bx + 0.5, by + 0.5, boxW - 1, boxH - 1);
        ctx.fillStyle = theme.axisTextBright;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, bx + boxW / 2, by + boxH / 2 + 0.5);
      }
    }
  }

  private _draw(): void {
    const w = this._canvas.clientWidth;
    const h = this._canvas.clientHeight;
    if (w <= 0 || h <= 0) {
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));
    if (this._canvas.width !== pw || this._canvas.height !== ph) {
      this._canvas.width = pw;
      this._canvas.height = ph;
    }
    const ctx = this._ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const theme = getOscilloscopeTheme();
    // Full-bleed matte obsidian instrument surface + quantized pixel-dot grid strictly inside plot area
    ctx.fillStyle = theme.canvasBg;
    ctx.fillRect(0, 0, w, h);

    const { plotW, plotH } = this._plotMetrics(w, h);
    fillDotMatrixBackdrop(
      ctx,
      FULL_PAD_L,
      this._plotTop,
      plotW,
      plotH,
      1,
      theme.dotGrid,
    );
    this._drawGridAndAxes(ctx, plotW, plotH);

    ctx.save();
    ctx.translate(FULL_PAD_L, this._plotTop);
    if (this._filters.length || this._morphFromFilters?.length) {
      this._drawBandCurves(ctx, plotW, plotH);
      this._drawHandles(ctx, plotW, plotH);
    }
    if (this._previewFilters?.length) {
      this._drawPreviewCurve(ctx, plotW, plotH);
    }
    ctx.restore();
  }

  public resize(): void {
    const style = window.getComputedStyle(this._canvas);
    this._plotTop =
      parseFloat(style.getPropertyValue("--cc-plot-top")) || FULL_PAD_T;
    this._plotBottom =
      parseFloat(style.getPropertyValue("--cc-plot-bottom")) || FULL_PAD_B;
    this._draw();
  }
}
