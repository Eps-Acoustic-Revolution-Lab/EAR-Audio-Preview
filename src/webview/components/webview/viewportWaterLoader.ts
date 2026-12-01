import { Disposable } from "../../../dispose";

/**
 * Full-viewport pixel-wave water-level loader that rises with audio load
 * progress (0 → 100%) and morphs into the bottom-left floating orb
 * (#settingsFab) on completion.
 *
 * Uses a 4-fill batched polygon + cached 6x6 destination-in pixel-cell mask
 * (zero per-frame heap allocations) and ResizeObserver-cached geometry.
 */
export class ViewportWaterLoader extends Disposable {
  private _overlay: HTMLElement;
  private _canvas: HTMLCanvasElement;
  private _pctEl: HTMLElement | null;
  private _stageEl: HTMLElement | null;
  private _reduceMotion: boolean;
  private _raf = 0;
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
      });
      ro.observe(overlay);
      this._register({ dispose: () => ro.disconnect() });
    }
  }

  public show(): void {
    const wasMorphing = this._overlay.classList.contains(
      "viewportLoader--morphing",
    );
    if (this._visible && !wasMorphing) {
      return;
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
        if (!this._visible) {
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
   * Begins the morph transition into #settingsFab. Pointer events are disabled
   * immediately so onboarding tours or user clicks are never blocked.
   */
  public beginMorphToFab(fabEl: HTMLElement | null): void {
    this._stopRaf();
    this._targetProgress = 1;
    this._displayProgress = 1;
    this.setProgress(1);
    this._drawFrame();

    const overlayRect = this._overlay.getBoundingClientRect();
    const fabRect = fabEl?.getBoundingClientRect();
    let cx = 38;
    let cy = Math.max(38, (this._cachedH || 480) - 38);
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
  }

  public hideAndReset(): void {
    this._stopRaf();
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

    const cell = 6;
    const cols = Math.ceil(w / cell);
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
        Math.min(h, Math.round((baseWaterY + wave * amp) / cell) * cell),
      );
    }

    // Fill 1: Stepped water body below colY + 2 * cell with a single vertical gradient
    if (!this._bodyGradient || this._gradientH !== h) {
      this._gradientH = h;
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, "rgba(60, 168, 110, 0.28)");
      g.addColorStop(1, "rgba(60, 168, 110, 0.10)");
      this._bodyGradient = g;
    }
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let c = 0; c < cols; c++) {
      const x = c * cell;
      const by = Math.min(h, this._colYs[c] + cell * 2);
      ctx.lineTo(x, by);
      ctx.lineTo(x + cell, by);
    }
    ctx.lineTo(cols * cell, h);
    ctx.closePath();
    ctx.fillStyle = this._bodyGradient;
    ctx.fill();

    // Fill 2: Batched sub-crest row (colY + cell)
    ctx.beginPath();
    for (let c = 0; c < cols; c++) {
      const sy = this._colYs[c] + cell;
      if (sy < h) {
        ctx.rect(c * cell, sy, cell, cell);
      }
    }
    ctx.fillStyle = "rgba(60, 168, 110, 0.42)";
    ctx.fill();

    // Fill 3: Batched luminous wave crest row (colY)
    ctx.beginPath();
    for (let c = 0; c < cols; c++) {
      const cy = this._colYs[c];
      if (cy < h) {
        ctx.rect(c * cell, cy, cell, cell);
      }
    }
    ctx.fillStyle = "rgba(130, 216, 170, 0.78)";
    ctx.fill();

    // Fill 4: Mask into crisp 6px pixel-matrix cells (4x4 lit pixel, 2px dark seam)
    const pattern = this._getCellMaskPattern(ctx, cell);
    if (pattern) {
      ctx.save();
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }
  }
}
