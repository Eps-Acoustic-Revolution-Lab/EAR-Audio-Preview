import { Disposable } from "../../../dispose";
import { getActiveUiTheme, UI_THEME_CHANGE_EVENT } from "../../utils/uiTheme";

const MORPH_DURATION_MS = 210;
const CELL = 6;
const SPARK_COUNT = 24;

/**
 * Full-viewport pixel-wave water-level loader that rises with audio load
 * progress (0 → 100%) and converges into the bottom-left floating orb
 * (#settingsFab) via a quantized pixel-matrix collapse on completion.
 *
 * Uses batched polygons + a cached 6×6 destination-in pixel-cell mask
 * (zero per-frame heap allocations) and ResizeObserver-cached geometry.
 */
export class ViewportWaterLoader extends Disposable {
  private _overlay: HTMLElement;
  private _canvas: HTMLCanvasElement;
  private _pctEl: HTMLElement | null;
  private _stageEl: HTMLElement | null;
  private _reduceMotion: boolean;
  private _raf = 0;
  private _morphRaf = 0;
  private _visible = false;
  private _targetProgress = 0;
  private _displayProgress = 0;
  private _wavePhase = 0;
  private _lastFrameMs = 0;
  private _lastPctText = "0%";
  private _lastStageText = "LOADING STREAM";
  private _cachedW = 0;
  private _cachedH = 0;
  private _colYs = new Int32Array(0);
  private _maskPattern: CanvasPattern | null | undefined = undefined;
  private _bodyGradient: CanvasGradient | null = null;
  private _gradientH = 0;
  private _gradientThemeId = "";
  private _arrivedTimer = 0;
  private _arrivedFab: HTMLElement | null = null;

  constructor(overlay: HTMLElement, reduceMotion: boolean) {
    super();
    this._overlay = overlay;
    this._canvas = overlay.querySelector(
      ".viewportLoader__canvas",
    ) as HTMLCanvasElement;
    this._pctEl = overlay.querySelector(".js-viewportLoaderPct");
    this._stageEl = overlay.querySelector(".js-viewportLoaderStage");
    this._reduceMotion = reduceMotion;

    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const cr = entry.contentRect;
          if (cr.width > 0 && cr.height > 0) {
            this._cachedW = Math.floor(cr.width);
            this._cachedH = Math.floor(cr.height);
          }
        }
        if (this._visible && this._reduceMotion && this._morphRaf === 0) {
          this._drawFrame();
        }
      });
      ro.observe(overlay);
      this._register({ dispose: () => ro.disconnect() });
    }
    if (typeof window !== "undefined") {
      const onThemeChange = () => {
        this._bodyGradient = null;
        this._gradientThemeId = "";
        if (this._visible && this._reduceMotion && this._morphRaf === 0) {
          this._drawFrame();
        }
      };
      window.addEventListener(UI_THEME_CHANGE_EVENT, onThemeChange);
      this._register({
        dispose: () =>
          window.removeEventListener(UI_THEME_CHANGE_EVENT, onThemeChange),
      });
    }
  }

  public show(): void {
    if (this._isDisposed) {
      return;
    }
    const wasMorphing = this._overlay.classList.contains(
      "viewportLoader--morphing",
    );
    if (this._visible && !wasMorphing) {
      return;
    }
    this._stopMorphRaf();
    this._clearFabArrival();
    if (wasMorphing) {
      this._targetProgress = 0;
      this._displayProgress = 0;
    }
    this._overlay.classList.remove("viewportLoader--morphing");
    this._overlay.removeAttribute("hidden");
    this._visible = true;
    const cw = Math.floor(this._overlay.clientWidth);
    const ch = Math.floor(this._overlay.clientHeight);
    if (cw > 0 && ch > 0) {
      this._cachedW = cw;
      this._cachedH = ch;
    }
    this._drawFrame();
    if (!this._reduceMotion && this._raf === 0) {
      this._lastFrameMs = 0;
      const loop = (nowMs: number) => {
        if (!this._visible || !this._overlay.isConnected) {
          this._raf = 0;
          return;
        }
        const dt =
          this._lastFrameMs > 0
            ? Math.min(0.06, Math.max(0, (nowMs - this._lastFrameMs) / 1000))
            : 0.016;
        this._lastFrameMs = nowMs;
        this._wavePhase = (this._wavePhase + dt * 3.2) % (Math.PI * 200);
        this._displayProgress +=
          (this._targetProgress - this._displayProgress) * Math.min(1, dt * 10);
        this._drawFrame();
        this._raf = requestAnimationFrame(loop);
      };
      this._raf = requestAnimationFrame(loop);
    }
  }

  public setProgress(unit: number): void {
    if (!Number.isFinite(unit)) {
      return;
    }
    const u = Math.max(0, Math.min(1, unit));
    this._targetProgress = u;
    if (this._reduceMotion) {
      this._displayProgress = u;
    }
    const pctText = `${Math.min(100, Math.max(0, Math.round(u * 100)))}%`;
    if (this._pctEl && pctText !== this._lastPctText) {
      this._lastPctText = pctText;
      this._pctEl.textContent = pctText;
    }
    const stageText =
      u >= 1 ? "READY" : u >= 0.38 ? "DECODING AUDIO" : "LOADING STREAM";
    if (this._stageEl && stageText !== this._lastStageText) {
      this._lastStageText = stageText;
      this._stageEl.textContent = stageText;
    }
    if (this._visible && this._reduceMotion) {
      this._drawFrame();
    }
  }

  /**
   * Begins the quantized pixel-matrix convergence into #settingsFab.
   * Pointer events are disabled immediately so onboarding tours or user clicks
   * are never blocked.
   */
  public beginMorphToFab(fabEl: HTMLElement | null): void {
    if (this._isDisposed) {
      return;
    }
    this._stopRaf();
    this._stopMorphRaf();
    this._targetProgress = 1;
    this._displayProgress = 1;
    this.setProgress(1);

    const overlayRect = this._overlay.getBoundingClientRect();
    const fabRect = fabEl?.getBoundingClientRect();
    const w = Math.max(1, this._cachedW || overlayRect.width || 640);
    const h = Math.max(1, this._cachedH || overlayRect.height || 400);
    let cx = 38;
    let cy = Math.max(38, h - 38);
    if (
      fabRect &&
      overlayRect &&
      fabRect.width > 0 &&
      fabRect.height > 0 &&
      overlayRect.width > 0 &&
      overlayRect.height > 0
    ) {
      cx = fabRect.left - overlayRect.left + fabRect.width / 2;
      cy = fabRect.top - overlayRect.top + fabRect.height / 2;
    }
    this._overlay.style.setProperty("--fab-cx", `${Math.round(cx)}px`);
    this._overlay.style.setProperty("--fab-cy", `${Math.round(cy)}px`);
    this._overlay.classList.add("viewportLoader--morphing");

    if (this._reduceMotion) {
      this._drawFrame();
      return;
    }

    if (fabEl) {
      this._pulseFabArrival(fabEl);
    }

    const startMs = performance.now();
    this._drawConvergenceFrame(0, cx, cy, w, h);
    const step = (nowMs: number) => {
      if (!this._visible || !this._overlay.isConnected) {
        this._morphRaf = 0;
        return;
      }
      const p = Math.min(1, Math.max(0, (nowMs - startMs) / MORPH_DURATION_MS));
      this._drawConvergenceFrame(p, cx, cy, w, h);
      if (p < 1) {
        this._morphRaf = requestAnimationFrame(step);
      } else {
        this._morphRaf = 0;
      }
    };
    this._morphRaf = requestAnimationFrame(step);
  }

  private _clearFabArrival(): void {
    if (this._arrivedTimer !== 0) {
      window.clearTimeout(this._arrivedTimer);
      this._arrivedTimer = 0;
    }
    this._arrivedFab?.classList.remove("settingsDock__fab--arrived");
    this._arrivedFab = null;
  }

  private _pulseFabArrival(fabEl: HTMLElement): void {
    this._clearFabArrival();
    this._arrivedFab = fabEl;
    fabEl.classList.add("settingsDock__fab--arrived");
    this._arrivedTimer = window.setTimeout(() => {
      this._arrivedTimer = 0;
      fabEl.classList.remove("settingsDock__fab--arrived");
      if (this._arrivedFab === fabEl) {
        this._arrivedFab = null;
      }
    }, 340);
  }

  public hideAndReset(): void {
    this._stopRaf();
    this._stopMorphRaf();
    this._clearFabArrival();
    this._visible = false;
    this._targetProgress = 0;
    this._displayProgress = 0;
    this._overlay.classList.remove("viewportLoader--morphing");
    this._overlay.setAttribute("hidden", "");
    this._lastPctText = "0%";
    this._lastStageText = "LOADING STREAM";
    if (this._pctEl) {
      this._pctEl.textContent = "0%";
    }
    if (this._stageEl) {
      this._stageEl.textContent = "LOADING STREAM";
    }
  }

  public override dispose(): void {
    this.hideAndReset();
    super.dispose();
  }

  private _stopRaf(): void {
    if (this._raf !== 0) {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
    }
  }

  private _stopMorphRaf(): void {
    if (this._morphRaf !== 0) {
      cancelAnimationFrame(this._morphRaf);
      this._morphRaf = 0;
    }
  }

  private _getCellMaskPattern(
    ctx: CanvasRenderingContext2D,
    cell: number,
  ): CanvasPattern | null {
    if (this._maskPattern !== undefined) {
      return this._maskPattern;
    }
    if (typeof ctx.createPattern !== "function") {
      this._maskPattern = null;
      return null;
    }
    const tile = document.createElement("canvas");
    tile.width = cell;
    tile.height = cell;
    const tctx = tile.getContext("2d");
    if (!tctx) {
      this._maskPattern = null;
      return null;
    }
    tctx.fillStyle = "#ffffff";
    tctx.fillRect(0, 0, cell - 2, cell - 2);
    try {
      this._maskPattern = ctx.createPattern(tile, "repeat");
    } catch {
      this._maskPattern = null;
    }
    return this._maskPattern;
  }

  /**
   * Builds a staircase-quantized pixel diamond/octagon path snapped to CELL
   * coordinates so the converging silhouette has crisp pixel steps rather than
   * a smooth geometric circle.
   */
  private _traceQuantizedPixelRing(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    counterClockwise = false,
  ): void {
    const steps = 32;
    const snap = (v: number) => Math.round(v / CELL) * CELL;
    const dir = counterClockwise ? -1 : 1;
    let started = false;
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2 * dir;
      // Subtle 4-way diamond quantization for crisp pixel-step corners
      const px = snap(cx + Math.cos(a) * radius);
      const py = snap(cy + Math.sin(a) * radius);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.closePath();
  }

  /**
   * Renders a quantized pixel-matrix collapse converging into the #settingsFab
   * floating orb in 5 batched draw calls + 1 destination-in pixel mask.
   */
  private _drawConvergenceFrame(
    p: number,
    cx: number,
    cy: number,
    w: number,
    h: number,
  ): void {
    if (!this._canvas) {
      return;
    }
    const ctx = this._canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));
    if (this._canvas.width !== pw || this._canvas.height !== ph) {
      this._canvas.width = pw;
      this._canvas.height = ph;
      this._maskPattern = undefined;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Cubic ease-in-out collapse toward the bottom-left orb
    const eased = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
    const maxR =
      Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy)) + CELL * 2;
    const minR = 24;
    const curR = Math.max(minR, maxR * (1 - eased) + minR * eased);
    const fadeOut = p > 0.8 ? Math.max(0, 1 - (p - 0.8) / 0.2) : 1;

    const theme = getActiveUiTheme();
    // 1. Shrinking dark pixel-matrix field interior (reveals audio canvas behind)
    ctx.beginPath();
    this._traceQuantizedPixelRing(ctx, cx, cy, curR, false);
    ctx.fillStyle = `rgba(12, 14, 13, ${(0.86 * fadeOut).toFixed(3)})`;
    ctx.fill();

    // 2. Trailing themed pixel ring band
    const bandInner = Math.max(0, curR - CELL * 5);
    ctx.beginPath();
    this._traceQuantizedPixelRing(ctx, cx, cy, curR, false);
    if (bandInner > 0) {
      this._traceQuantizedPixelRing(ctx, cx, cy, bandInner, true);
    }
    ctx.fillStyle = `rgba(${theme.accentRgb}, ${(0.56 * fadeOut).toFixed(3)})`;
    ctx.fill();

    // 3. Bright leading pixel-step convergence crest
    const crestInner = Math.max(0, curR - CELL * 2);
    ctx.beginPath();
    this._traceQuantizedPixelRing(ctx, cx, cy, curR, false);
    if (crestInner > 0) {
      this._traceQuantizedPixelRing(ctx, cx, cy, crestInner, true);
    }
    ctx.fillStyle = `rgba(${theme.accentGlowRgb}, ${(0.88 * fadeOut).toFixed(3)})`;
    ctx.fill();

    // 4. Discrete pixel sparks snapping onto the 6px grid as they pull into the orb
    ctx.beginPath();
    for (let i = 0; i < SPARK_COUNT; i++) {
      const angle = (i / SPARK_COUNT) * Math.PI * 2 + eased * 0.45;
      const jitter = ((i * 7) % 5) * CELL;
      const sparkR = Math.max(12, curR + CELL * 2 + jitter * (1 - eased * 0.7));
      const sx = Math.round((cx + Math.cos(angle) * sparkR) / CELL) * CELL;
      const sy = Math.round((cy + Math.sin(angle) * sparkR) / CELL) * CELL;
      ctx.rect(sx, sy, CELL, CELL);
    }
    ctx.fillStyle = `rgba(${theme.accentGlowRgb}, ${(0.68 * fadeOut).toFixed(3)})`;
    ctx.fill();

    // 5. Mask the entire collapse into crisp 4×4px pixel-matrix cells on 6px pitch
    const pattern = this._getCellMaskPattern(ctx, CELL);
    if (pattern) {
      ctx.save();
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }
  }

  private _drawFrame(): void {
    if (!this._canvas) {
      return;
    }
    const ctx = this._canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, this._cachedW || 640);
    const h = Math.max(1, this._cachedH || 400);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (this._canvas.width !== pw || this._canvas.height !== ph) {
      this._canvas.width = pw;
      this._canvas.height = ph;
      this._maskPattern = undefined;
      this._bodyGradient = null;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const cols = Math.ceil(w / CELL);
    if (this._colYs.length < cols) {
      this._colYs = new Int32Array(cols);
    }

    const progress = Math.max(0.02, Math.min(1, this._displayProgress));
    const baseWaterY = h * (1 - progress);
    const amp =
      this._reduceMotion || progress >= 0.995 ? 0 : 7 + (1 - progress) * 5;
    const phase = this._wavePhase;

    for (let c = 0; c < cols; c++) {
      const u = (c + 0.5) / Math.max(1, cols);
      const wave =
        0.58 * Math.sin(u * Math.PI * 3.2 + phase) +
        0.28 * Math.sin(u * Math.PI * 6.5 - phase * 1.45) +
        0.14 * Math.cos(u * Math.PI * 10.0 + phase * 0.9);
      this._colYs[c] = Math.max(
        0,
        Math.min(h, Math.round((baseWaterY + wave * amp) / CELL) * CELL),
      );
    }

    const theme = getActiveUiTheme();
    // Fill 1: Stepped water body below colY + 2 * CELL with a single vertical gradient
    if (
      !this._bodyGradient ||
      this._gradientH !== h ||
      this._gradientThemeId !== theme.id
    ) {
      this._gradientH = h;
      this._gradientThemeId = theme.id;
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, `rgba(${theme.accentRgb}, 0.28)`);
      g.addColorStop(1, `rgba(${theme.accentRgb}, 0.10)`);
      this._bodyGradient = g;
    }
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let c = 0; c < cols; c++) {
      const x = c * CELL;
      const by = Math.min(h, this._colYs[c] + CELL * 2);
      ctx.lineTo(x, by);
      ctx.lineTo(x + CELL, by);
    }
    ctx.lineTo(cols * CELL, h);
    ctx.closePath();
    ctx.fillStyle = this._bodyGradient;
    ctx.fill();

    // Fill 2: Batched sub-crest row (colY + CELL)
    ctx.beginPath();
    for (let c = 0; c < cols; c++) {
      const sy = this._colYs[c] + CELL;
      if (sy < h) {
        ctx.rect(c * CELL, sy, CELL, CELL);
      }
    }
    ctx.fillStyle = `rgba(${theme.accentRgb}, 0.42)`;
    ctx.fill();

    // Fill 3: Batched luminous wave crest row (colY)
    ctx.beginPath();
    for (let c = 0; c < cols; c++) {
      const cy = this._colYs[c];
      if (cy < h) {
        ctx.rect(c * CELL, cy, CELL, CELL);
      }
    }
    ctx.fillStyle = `rgba(${theme.accentGlowRgb}, 0.78)`;
    ctx.fill();

    // Fill 4: Mask into crisp 6px pixel-matrix cells (4×4 lit pixel, 2px dark seam)
    const pattern = this._getCellMaskPattern(ctx, CELL);
    if (pattern) {
      ctx.save();
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }
  }
}
