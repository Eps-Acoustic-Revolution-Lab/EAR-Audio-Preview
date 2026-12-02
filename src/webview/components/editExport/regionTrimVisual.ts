import { Disposable } from "../../../dispose";
import {
  fillDotMatrixClipped,
  getOscilloscopeTheme,
} from "../../utils/dotMatrixCanvas";
import { UI_THEME_CHANGE_EVENT } from "../../utils/uiTheme";

export interface RegionTrimState {
  startSec: number;
  endSec: number;
  durationSec: number;
  playheadSec?: number | null;
}

export interface RegionTrimController {
  getState(): RegionTrimState;
  setRegion(startSec: number, endSec: number): void;
  selectAll?(): void;
}

type DragMode = "start" | "end" | "move" | "sweep";
type HoverMode = "start" | "end" | "move" | null;

function formatCompactSec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) {
    return "0.00s";
  }
  if (sec >= 60) {
    const mins = Math.floor(sec / 60);
    const rem = sec - mins * 60;
    return `${mins}:${rem < 10 ? "0" : ""}${rem.toFixed(1)}`;
  }
  return `${sec.toFixed(2)}s`;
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

/**
 * Interactive dot-matrix region trim bar shared by Single-File and Compare
 * Edit & Export panels. Drag left/right handles to trim, drag the illuminated
 * window to slip-slide, drag outside to sweep a new range, double-click for all.
 */
export class RegionTrimVisual extends Disposable {
  private readonly _canvas: HTMLCanvasElement;
  private readonly _controller: RegionTrimController;
  private _drag: {
    mode: DragMode;
    anchorSec: number;
    initStart: number;
    initEnd: number;
  } | null = null;
  private _hover: HoverMode = null;
  private readonly _padX = 8;
  private readonly _topGutter = 16;

  constructor(canvas: HTMLCanvasElement, controller: RegionTrimController) {
    super();
    this._canvas = canvas;
    this._controller = controller;

    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          if (entry.contentRect.width > 0 && entry.contentRect.height > 0) {
            this.draw();
            return;
          }
        }
      });
      ro.observe(canvas);
      this._register({ dispose: () => ro.disconnect() });
    }

    const onDown = (e: PointerEvent) => this._onPointerDown(e);
    const onMove = (e: PointerEvent) => this._onPointerMove(e);
    const onUp = (e: PointerEvent) => this._onPointerUp(e);
    const onLeave = () => this._onPointerLeave();
    const onDblClick = () => {
      if (this._controller.selectAll) {
        this._controller.selectAll();
      } else {
        const dur = Math.max(0, this._controller.getState().durationSec);
        this._controller.setRegion(0, dur);
      }
      this.draw();
    };

    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    canvas.addEventListener("pointerleave", onLeave);
    canvas.addEventListener("dblclick", onDblClick);
    this._register({
      dispose: () => {
        canvas.removeEventListener("pointerdown", onDown);
        canvas.removeEventListener("pointermove", onMove);
        canvas.removeEventListener("pointerup", onUp);
        canvas.removeEventListener("pointercancel", onUp);
        canvas.removeEventListener("pointerleave", onLeave);
        canvas.removeEventListener("dblclick", onDblClick);
      },
    });

    const redraw = () => this.draw();
    window.addEventListener(UI_THEME_CHANGE_EVENT, redraw);
    this._register({
      dispose: () => window.removeEventListener(UI_THEME_CHANGE_EVENT, redraw),
    });

    this.draw();
  }

  private _secToX(sec: number, dur: number, w: number): number {
    const plotW = Math.max(1, w - this._padX * 2);
    const u = dur > 0 ? Math.max(0, Math.min(1, sec / dur)) : 0;
    return this._padX + u * plotW;
  }

  private _xToSec(x: number, dur: number, w: number): number {
    const plotW = Math.max(1, w - this._padX * 2);
    const u = Math.max(0, Math.min(1, (x - this._padX) / plotW));
    return u * Math.max(0, dur);
  }

  private _hitTest(x: number, w: number): HoverMode {
    const st = this._controller.getState();
    const dur = Math.max(1e-6, st.durationSec);
    const x0 = this._secToX(st.startSec, dur, w);
    const x1 = this._secToX(st.endSec, dur, w);
    const d0 = Math.abs(x - x0);
    const d1 = Math.abs(x - x1);
    const tol = 12;
    if (d0 <= tol && d0 <= d1) {
      return "start";
    }
    if (d1 <= tol) {
      return "end";
    }
    if (x > x0 && x < x1) {
      return "move";
    }
    return null;
  }

  private _onPointerDown(e: PointerEvent): void {
    if (e.button !== 0) {
      return;
    }
    const rect = this._canvas.getBoundingClientRect();
    const w = rect.width || 360;
    const x = e.clientX - rect.left;
    const st = this._controller.getState();
    const dur = Math.max(0, st.durationSec);
    if (dur <= 0) {
      return;
    }
    const hit = this._hitTest(x, w);
    const anchorSec = this._xToSec(x, dur, w);
    const mode: DragMode =
      hit === "start" || hit === "end"
        ? hit
        : hit === "move"
          ? "move"
          : "sweep";
    this._drag = {
      mode,
      anchorSec,
      initStart: st.startSec,
      initEnd: st.endSec,
    };
    if (typeof this._canvas.setPointerCapture === "function") {
      try {
        this._canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore in synthetic pointer environments
      }
    }
    this._canvas.style.cursor = mode === "move" ? "grabbing" : "ew-resize";
    this._applyDrag(x, w);
  }

  private _onPointerMove(e: PointerEvent): void {
    const rect = this._canvas.getBoundingClientRect();
    const w = rect.width || 360;
    const x = e.clientX - rect.left;
    if (this._drag) {
      this._applyDrag(x, w);
      return;
    }
    const nextHover = this._hitTest(x, w);
    this._canvas.style.cursor =
      nextHover === "start" || nextHover === "end"
        ? "ew-resize"
        : nextHover === "move"
          ? "grab"
          : "crosshair";
    if (nextHover !== this._hover) {
      this._hover = nextHover;
      this.draw();
    }
  }

  private _onPointerLeave(): void {
    if (!this._drag && this._hover !== null) {
      this._hover = null;
      this._canvas.style.cursor = "default";
      this.draw();
    }
  }

  private _onPointerUp(e: PointerEvent): void {
    if (!this._drag) {
      return;
    }
    this._drag = null;
    this._canvas.style.cursor = "default";
    if (typeof this._canvas.releasePointerCapture === "function") {
      try {
        this._canvas.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
    }
    this.draw();
  }

  private _applyDrag(x: number, w: number): void {
    if (!this._drag) {
      return;
    }
    const st = this._controller.getState();
    const dur = Math.max(0, st.durationSec);
    if (dur <= 0) {
      return;
    }
    const sec = this._xToSec(x, dur, w);
    const minSpan = Math.min(dur, Math.max(0.01, dur * 0.002));
    if (this._drag.mode === "start") {
      const s = Math.max(0, Math.min(this._drag.initEnd - minSpan, sec));
      this._controller.setRegion(s, this._drag.initEnd);
    } else if (this._drag.mode === "end") {
      const e = Math.min(dur, Math.max(this._drag.initStart + minSpan, sec));
      this._controller.setRegion(this._drag.initStart, e);
    } else if (this._drag.mode === "move") {
      const span = this._drag.initEnd - this._drag.initStart;
      const delta = sec - this._drag.anchorSec;
      const s = Math.max(0, Math.min(dur - span, this._drag.initStart + delta));
      this._controller.setRegion(s, s + span);
    } else {
      const s = Math.min(this._drag.anchorSec, sec);
      const e = Math.max(this._drag.anchorSec, sec);
      this._controller.setRegion(s, Math.max(s + minSpan, e));
    }
    this.draw();
  }

  public draw(): void {
    if (this._canvas.closest("[hidden]") !== null) {
      return;
    }
    const ctx = this._canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    const { w, h, dpr } = syncCanvasSize(this._canvas, 380, 46);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const theme = getOscilloscopeTheme();
    const st = this._controller.getState();
    const dur = Math.max(0, st.durationSec);
    const startSec = Math.max(0, Math.min(dur, st.startSec));
    const endSec = Math.max(startSec, Math.min(dur, st.endSec));
    const spanSec = Math.max(0, endSec - startSec);
    const isFull = dur > 0 && startSec <= 0.002 && dur - endSec <= 0.002;

    const plotL = this._padX;
    const plotR = w - this._padX;
    const plotT = this._topGutter;
    const plotB = h - 4;
    const plotW = Math.max(1, plotR - plotL);
    const plotH = Math.max(8, plotB - plotT);

    // Solid dark canvas & top telemetry gutter (text never overlaps dot-matrix)
    ctx.fillStyle = theme.canvasBg;
    ctx.fillRect(0, 0, w, h);

    // Subtle recessed full-clip dot-matrix track
    ctx.save();
    ctx.beginPath();
    ctx.rect(plotL, plotT, plotW, plotH);
    ctx.clip();
    fillDotMatrixClipped(
      ctx,
      plotL,
      plotT,
      plotW,
      plotH,
      1,
      "rgba(180, 196, 188, 0.13)",
      4,
      1.3,
    );
    ctx.restore();

    // Subtle track frame
    ctx.strokeStyle = theme.gridLine;
    ctx.lineWidth = 1;
    ctx.strokeRect(plotL + 0.5, plotT + 0.5, plotW - 1, plotH - 1);

    const x0 = this._secToX(startSec, dur || 1, w);
    const x1 = this._secToX(endSec, dur || 1, w);
    const selW = Math.max(2, x1 - x0);

    // Illuminated active region dot-matrix fill
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, plotT, selW, plotH);
    ctx.clip();
    fillDotMatrixClipped(
      ctx,
      x0,
      plotT,
      selW,
      plotH,
      1,
      theme.hatchGreen,
      4,
      1.6,
    );
    ctx.restore();

    // Active top & bottom border rails
    ctx.strokeStyle = theme.traceGreen;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x0, plotT + 0.75);
    ctx.lineTo(x1, plotT + 0.75);
    ctx.moveTo(x0, plotB - 0.75);
    ctx.lineTo(x1, plotB - 0.75);
    ctx.stroke();

    // Optional playhead hairline
    if (
      st.playheadSec !== null &&
      st.playheadSec !== undefined &&
      Number.isFinite(st.playheadSec) &&
      dur > 0
    ) {
      const px = this._secToX(st.playheadSec, dur, w);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.58)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(px) + 0.5, plotT);
      ctx.lineTo(Math.round(px) + 0.5, plotB);
      ctx.stroke();
    }

    // Left (IN) and Right (OUT) draggable pixel handles
    const drawHandle = (x: number, kind: "start" | "end") => {
      const hot = this._drag?.mode === kind || this._hover === kind;
      const hx = Math.round(x) + 0.5;
      ctx.strokeStyle = hot ? theme.axisTextBright : theme.traceGreenBright;
      ctx.lineWidth = hot ? 2 : 1.5;
      ctx.beginPath();
      ctx.moveTo(hx, plotT);
      ctx.lineTo(hx, plotB);
      ctx.stroke();

      const midY = (plotT + plotB) * 0.5;
      const r = hot ? 4.5 : 3.5;
      ctx.fillStyle = hot ? theme.traceGreenBright : "#090b0a";
      ctx.fillRect(x - r, midY - r, r * 2, r * 2);
      ctx.strokeStyle = theme.traceGreenBright;
      ctx.lineWidth = 1.4;
      ctx.strokeRect(x - r, midY - r, r * 2, r * 2);
    };

    drawHandle(x0, "start");
    drawHandle(x1, "end");

    // Clean top gutter readouts (IN · Δ/FULL · OUT)
    ctx.font = '600 9.5px "JetBrains Mono", ui-monospace, monospace';
    ctx.textBaseline = "middle";
    const textY = Math.round(this._topGutter * 0.5);

    ctx.fillStyle = theme.axisText;
    ctx.textAlign = "left";
    ctx.fillText(`IN ${formatCompactSec(startSec)}`, plotL, textY);

    ctx.fillStyle = isFull ? theme.axisText : theme.traceGreenBright;
    ctx.textAlign = "center";
    ctx.fillText(
      isFull
        ? `FULL · ${formatCompactSec(dur)}`
        : `Δ ${formatCompactSec(spanSec)}`,
      w * 0.5,
      textY,
    );

    ctx.fillStyle = theme.axisText;
    ctx.textAlign = "right";
    ctx.fillText(`OUT ${formatCompactSec(endSec)}`, plotR, textY);
  }
}
