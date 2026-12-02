import { Disposable } from "../../../dispose";
import {
  cancelPixelMatrixRipple,
  triggerPixelMatrixRipple,
} from "../../utils/pixelMatrixRipple";
import { getActiveUiTheme, UI_THEME_CHANGE_EVENT } from "../../utils/uiTheme";

/**
 * Delay before surfacing the full-viewport water-rise percentage overlay.
 * Fast local loads that complete below this threshold skip the water loader
 * entirely (preventing flash/flicker) and transition directly with a pixel
 * ripple.
 */
export const LOADER_SHOW_DELAY_MS = 280;
const EXIT_FADE_MS = 180;
const LATTICE_PITCH = 10;
const CELL_SIZE = 7;

function parseRgbTriple(rgb: string): [number, number, number] {
  const parts = rgb.split(",").map((s) => Number(s.trim()));
  if (
    parts.length === 3 &&
    parts.every((n) => Number.isFinite(n) && n >= 0 && n <= 255)
  ) {
    return [parts[0], parts[1], parts[2]];
  }
  return [207, 214, 211];
}

function mixRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

/**
 * Full-viewport pixel-wave water-level loader for slow/large audio loads.
 *
 * - Fast loads (< LOADER_SHOW_DELAY_MS) never show the water overlay and go
 *   straight into a smooth full-viewport pixel-matrix ripple.
 * - Slow loads smoothly fade in a 1x-CSS-pixel lattice water wave (zero
 *   destination-in pattern overhead, zero per-frame allocations) and exit
 *   via an opacity fade + full-viewport pixel-matrix ripple instead of an
 *   orb collapse mask.
 */
export class ViewportWaterLoader extends Disposable {
  private _overlay: HTMLElement;
  private _canvas: HTMLCanvasElement;
  private _pctEl: HTMLElement | null;
  private _stageEl: HTMLElement | null;
  private _reduceMotion: boolean;
  private _raf = 0;
  private _showDelayTimer = 0;
  private _exitTimer = 0;
  private _visible = false;
  private _exiting = false;
  private _targetProgress = 0;
  private _displayProgress = 0;
  private _wavePhase = 0;
  private _lastFrameMs = 0;
  private _lastPctText = "0%";
  private _lastStageText = "LOADING STREAM";
  private _cachedW = 0;
  private _cachedH = 0;
  private _crestRows = new Int32Array(0);
  private _paletteThemeId = "";
  private _depthStyles: string[] = [];
  private _crestStyle = "";
  private _foamStyle = "";
  private _rippleHost: HTMLElement | null = null;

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
        if (this._visible && this._reduceMotion) {
          this._drawFrame();
        }
      });
      ro.observe(overlay);
      this._register({ dispose: () => ro.disconnect() });
    }
    if (typeof window !== "undefined") {
      const onThemeChange = () => {
        this._paletteThemeId = "";
        if (this._visible && this._reduceMotion) {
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

  /**
   * Schedules the water-rise overlay to appear only if loading lasts longer
   * than `delayMs`. Calling `finishWithRipple()` or `hideAndReset()` before
   * the timer fires cancels it so fast local loads never flicker.
   */
  public scheduleShow(delayMs: number = LOADER_SHOW_DELAY_MS): void {
    if (
      this._isDisposed ||
      (this._visible && !this._exiting) ||
      this._showDelayTimer !== 0
    ) {
      return;
    }
    if (this._exiting) {
      this.hideAndReset(false);
    }
    if (delayMs <= 0) {
      this.show();
      return;
    }
    this._showDelayTimer = window.setTimeout(() => {
      this._showDelayTimer = 0;
      if (!this._isDisposed) {
        this.show();
      }
    }, delayMs);
  }

  public get isVisible(): boolean {
    return this._visible;
  }

  public show(): void {
    if (this._isDisposed) {
      return;
    }
    this._clearShowDelay();
    this._clearExitTimer();
    const wasExiting = this._exiting;
    if (this._visible && !wasExiting) {
      return;
    }
    this._exiting = false;
    if (wasExiting) {
      this._targetProgress = 0;
      this._displayProgress = 0;
    }
    this._overlay.classList.remove("viewportLoader--exiting");
    this._overlay.removeAttribute("hidden");
    this._visible = true;
    // Start display progress near current target so delayed reveal doesn't
    // jump from 0% when a slow load already reached 38%.
    if (this._displayProgress === 0 && this._targetProgress > 0) {
      this._displayProgress = this._targetProgress;
    }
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
            ? Math.min(
                0.05,
                Math.max(0.001, (nowMs - this._lastFrameMs) / 1000),
              )
            : 0.016;
        this._lastFrameMs = nowMs;
        this._wavePhase = (this._wavePhase + dt * 2.8) % (Math.PI * 200);
        // Frame-rate-independent exponential smoothing for glitch-free rise
        const alpha = 1 - Math.exp(-dt * 11);
        this._displayProgress +=
          (this._targetProgress - this._displayProgress) * alpha;
        this._updateDisplayedPct(this._displayProgress);
        this._drawFrame();
        this._raf = requestAnimationFrame(loop);
      };
      this._raf = requestAnimationFrame(loop);
    }
  }

  public setProgress(unit: number): void {
    if (this._isDisposed || this._exiting || !Number.isFinite(unit)) {
      return;
    }
    const u = Math.max(0, Math.min(1, unit));
    this._targetProgress = u;
    if (this._reduceMotion || !this._visible) {
      this._displayProgress = u;
      this._updateDisplayedPct(u);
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
   * Completes the load and transitions smoothly into the main workspace via
   * a full-viewport pixel-matrix ripple (both on fast-path loads where the
   * water overlay never appeared and slow-path loads where it fades out).
   */
  public finishWithRipple(rippleHost: HTMLElement | null): void {
    if (this._isDisposed) {
      return;
    }
    this._clearShowDelay();
    this._clearExitTimer();
    this._stopRaf();

    const wasVisible = this._visible;
    this._targetProgress = 1;
    this._displayProgress = 1;
    this._updateDisplayedPct(1);
    if (this._stageEl) {
      this._lastStageText = "READY";
      this._stageEl.textContent = "READY";
    }

    this._rippleHost = rippleHost;
    if (rippleHost && !this._reduceMotion) {
      triggerPixelMatrixRipple(rippleHost, {
        originX: 0.5,
        originY: 0.5,
        direction: "outward",
        durationMs: 520,
      });
    }

    if (!wasVisible) {
      this.hideAndReset(false);
      return;
    }

    this._exiting = true;
    this._overlay.classList.add("viewportLoader--exiting");
    if (this._reduceMotion) {
      this.hideAndReset(false);
      return;
    }
    this._exitTimer = window.setTimeout(() => {
      this._exitTimer = 0;
      this.hideAndReset(false);
    }, EXIT_FADE_MS);
  }

  public hideAndReset(cancelRipple = true): void {
    this._clearShowDelay();
    this._clearExitTimer();
    this._stopRaf();
    if (cancelRipple && this._rippleHost) {
      cancelPixelMatrixRipple(this._rippleHost);
      this._rippleHost = null;
    }
    this._visible = false;
    this._exiting = false;
    this._targetProgress = 0;
    this._displayProgress = 0;
    this._overlay.classList.remove("viewportLoader--exiting");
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
    this.hideAndReset(true);
    super.dispose();
  }

  private _updateDisplayedPct(u: number): void {
    const pctText = `${Math.min(100, Math.max(0, Math.round(u * 100)))}%`;
    if (this._pctEl && pctText !== this._lastPctText) {
      this._lastPctText = pctText;
      this._pctEl.textContent = pctText;
    }
  }

  private _clearShowDelay(): void {
    if (this._showDelayTimer !== 0) {
      window.clearTimeout(this._showDelayTimer);
      this._showDelayTimer = 0;
    }
  }

  private _clearExitTimer(): void {
    if (this._exitTimer !== 0) {
      window.clearTimeout(this._exitTimer);
      this._exitTimer = 0;
    }
  }

  private _stopRaf(): void {
    if (this._raf !== 0) {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
    }
  }

  private _ensurePalette(): void {
    const theme = getActiveUiTheme();
    if (this._paletteThemeId === theme.id && this._depthStyles.length > 0) {
      return;
    }
    this._paletteThemeId = theme.id;
    const base = parseRgbTriple(theme.accentGlowRgb);
    const crest = mixRgb(base, [246, 250, 248], 0.52);
    this._crestStyle = `rgba(${crest[0]}, ${crest[1]}, ${crest[2]}, 0.78)`;
    this._foamStyle = `rgba(${base[0]}, ${base[1]}, ${base[2]}, 0.48)`;
    // 5 smooth depth bands from sub-crest to deep floor (pre-allocated strings)
    const alphas = [0.34, 0.26, 0.2, 0.14, 0.09];
    this._depthStyles = alphas.map(
      (a) => `rgba(${base[0]}, ${base[1]}, ${base[2]}, ${a})`,
    );
  }

  private _drawFrame(): void {
    const canvas = this._canvas;
    if (!canvas) {
      return;
    }
    const w = this._cachedW || Math.floor(this._overlay.clientWidth);
    const h = this._cachedH || Math.floor(this._overlay.clientHeight);
    if (w <= 0 || h <= 0) {
      return;
    }
    // 1x CSS pixels: crisp integer lattice with zero destination-in overdraw
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx =
      canvas.getContext("2d", { alpha: true, desynchronized: true }) ??
      canvas.getContext("2d");
    if (!ctx) {
      return;
    }

    this._ensurePalette();
    ctx.clearRect(0, 0, w, h);

    const cols = Math.ceil(w / LATTICE_PITCH);
    const rows = Math.ceil(h / LATTICE_PITCH);
    if (cols <= 0 || rows <= 0) {
      return;
    }
    if (this._crestRows.length < cols) {
      this._crestRows = new Int32Array(cols);
    }

    const p = Math.max(0, Math.min(1, this._displayProgress));
    const baseY = h * (1 - p);
    // Gentle 3-harmonic wave amplitude that calms smoothly near 0% and 100%
    const damp = Math.sin(Math.PI * Math.max(0.02, Math.min(0.98, p)));
    const amp = Math.max(4, Math.min(20, h * 0.024)) * damp;
    const phase = this._wavePhase;
    const inset = Math.floor((LATTICE_PITCH - CELL_SIZE) * 0.5);

    for (let c = 0; c < cols; c++) {
      const x = c * LATTICE_PITCH;
      const wave =
        Math.sin(x * 0.011 + phase) * amp * 0.56 +
        Math.sin(x * 0.024 - phase * 1.37 + 1.2) * amp * 0.28 +
        Math.cos(x * 0.006 + phase * 0.65) * amp * 0.16;
      const y = Math.max(0, Math.min(h, baseY + wave));
      this._crestRows[c] = Math.min(
        rows,
        Math.max(0, Math.floor(y / LATTICE_PITCH)),
      );
    }

    // 1. Body cells batched by depth tier (only 5 fillStyle switches total)
    const tiers = this._depthStyles.length;
    for (let tier = 0; tier < tiers; tier++) {
      ctx.fillStyle = this._depthStyles[tier];
      const depthStart = 2 + tier * 4;
      const depthEnd = tier === tiers - 1 ? rows : depthStart + 4;
      for (let c = 0; c < cols; c++) {
        const startR = this._crestRows[c] + depthStart;
        if (startR >= rows) {
          continue;
        }
        const endR = Math.min(rows, this._crestRows[c] + depthEnd);
        const x = c * LATTICE_PITCH + inset;
        for (let r = startR; r < endR; r++) {
          ctx.fillRect(x, r * LATTICE_PITCH + inset, CELL_SIZE, CELL_SIZE);
        }
      }
    }

    // 2. Sub-crest shimmer row (1 row below crest)
    ctx.fillStyle = this._foamStyle;
    for (let c = 0; c < cols; c++) {
      const r = this._crestRows[c] + 1;
      if (r >= 0 && r < rows) {
        ctx.fillRect(
          c * LATTICE_PITCH + inset,
          r * LATTICE_PITCH + inset,
          CELL_SIZE,
          CELL_SIZE,
        );
      }
    }

    // 3. Luminous leading wave crest pixel row
    ctx.fillStyle = this._crestStyle;
    for (let c = 0; c < cols; c++) {
      const r = this._crestRows[c];
      if (r >= 0 && r < rows) {
        ctx.fillRect(
          c * LATTICE_PITCH + inset,
          r * LATTICE_PITCH + inset,
          CELL_SIZE,
          CELL_SIZE,
        );
      }
    }
  }
}
