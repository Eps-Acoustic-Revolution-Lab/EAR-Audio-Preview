/**
 * Reusable quantized pixel-matrix wave transition overlay.
 * Renders a brief inward or outward pixel-cell ripple across a positioned
 * container when DSP state refreshes (EQ preset apply/reset, STFT redraw,
 * monitoring stage refresh). Uses a cached 6×6 destination-in pixel pattern
 * so each frame performs only 3 batched canvas draws (zero per-cell loops).
 */

import { getActiveUiTheme } from "./uiTheme";

export interface PixelMatrixRippleOptions {
  /** Ripple travel direction: outward expands from center/origin, inward converges. */
  direction?: "outward" | "inward";
  /** Duration in ms (default 300ms). */
  durationMs?: number;
  /** Optional normalized origin [0..1] in container space (default center). */
  originX?: number;
  originY?: number;
  /** Accent RGB triple string, e.g. "124, 212, 164". */
  rgb?: string;
}

interface ActiveRipple {
  raf: number;
  canvas: HTMLCanvasElement;
}

const activeRipples = new WeakMap<HTMLElement, ActiveRipple>();
let sharedPixelTile: HTMLCanvasElement | null | undefined;

function getPixelMaskTile(): HTMLCanvasElement | null {
  if (sharedPixelTile !== undefined) {
    return sharedPixelTile;
  }
  const tile = document.createElement("canvas");
  tile.width = 6;
  tile.height = 6;
  const tctx = tile.getContext("2d");
  if (!tctx) {
    sharedPixelTile = null;
    return null;
  }
  tctx.fillStyle = "#ffffff";
  tctx.fillRect(1, 1, 4, 4);
  sharedPixelTile = tile;
  return sharedPixelTile;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function cancelPixelMatrixRipple(container: HTMLElement | null): void {
  if (!container) {
    return;
  }
  const prev = activeRipples.get(container);
  if (prev) {
    cancelAnimationFrame(prev.raf);
    prev.canvas.remove();
    activeRipples.delete(container);
  }
}

export function triggerPixelMatrixRipple(
  container: HTMLElement | null,
  options: PixelMatrixRippleOptions = {},
): void {
  if (!container || !container.isConnected || prefersReducedMotion()) {
    return;
  }
  const w = Math.floor(container.clientWidth);
  const h = Math.floor(container.clientHeight);
  if (w <= 0 || h <= 0) {
    return;
  }

  cancelPixelMatrixRipple(container);

  const canvas = document.createElement("canvas");
  canvas.className = "earPixelRipple";
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.position = "absolute";
  canvas.style.inset = "0";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.pointerEvents = "none";
  canvas.style.zIndex = "40";

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return;
  }

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(1, Math.round(w * dpr));
  canvas.height = Math.max(1, Math.round(h * dpr));
  container.appendChild(canvas);

  const direction = options.direction ?? "outward";
  const durationMs = Math.max(120, options.durationMs ?? 300);
  const ox = Math.max(0, Math.min(1, options.originX ?? 0.5)) * w;
  const oy = Math.max(0, Math.min(1, options.originY ?? 0.5)) * h;
  const activeTheme = getActiveUiTheme();
  const rgb = options.rgb ?? activeTheme.accentGlowRgb;
  const crestRgb = options.rgb ?? activeTheme.accentGlowRgb;

  // Farthest corner distance from origin so the wavefront clears the whole viewport
  const maxR = Math.hypot(Math.max(ox, w - ox), Math.max(oy, h - oy)) + 24;
  const bandW = Math.max(36, Math.min(84, maxR * 0.2));
  const startMs = performance.now();

  const tile = getPixelMaskTile();
  let maskPattern: CanvasPattern | null = null;
  if (tile && typeof ctx.createPattern === "function") {
    try {
      maskPattern = ctx.createPattern(tile, "repeat");
    } catch {
      maskPattern = null;
    }
  }

  const entry: ActiveRipple = { raf: 0, canvas };
  activeRipples.set(container, entry);

  const drawFrame = (nowMs: number) => {
    if (!canvas.isConnected) {
      canvas.remove();
      activeRipples.delete(container);
      return;
    }
    const t = Math.min(1, Math.max(0, (nowMs - startMs) / durationMs));
    // Snappy cubic ease-out for outward, ease-in-out for inward
    const eased =
      direction === "outward"
        ? 1 - Math.pow(1 - t, 3)
        : 1 - (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

    const radius = eased * maxR;
    // Envelope fades cleanly to 0 at start and end
    const envelope = Math.sin(t * Math.PI);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // 1. Subtle quantized screen shimmer wash across the whole surface
    ctx.fillStyle = `rgba(${rgb}, ${(0.06 * envelope).toFixed(3)})`;
    ctx.fillRect(0, 0, w, h);

    // 2. Trailing pixel-wave band (quantized 6px stepped ring)
    const outerR = Math.max(6, Math.round(radius / 6) * 6);
    const innerR = Math.max(0, Math.round((radius - bandW) / 6) * 6);
    if (outerR > innerR) {
      ctx.beginPath();
      ctx.arc(ox, oy, outerR, 0, Math.PI * 2);
      if (innerR > 0) {
        ctx.arc(ox, oy, innerR, 0, Math.PI * 2, true);
      }
      ctx.fillStyle = `rgba(${rgb}, ${(0.22 * envelope).toFixed(3)})`;
      ctx.fill();
    }

    // 3. Crisp leading pixel crest (12px thick stepped wavefront)
    const crestInner = Math.max(0, outerR - 12);
    ctx.beginPath();
    ctx.arc(ox, oy, outerR, 0, Math.PI * 2);
    if (crestInner > 0) {
      ctx.arc(ox, oy, crestInner, 0, Math.PI * 2, true);
    }
    ctx.fillStyle = `rgba(${crestRgb}, ${(0.52 * envelope).toFixed(3)})`;
    ctx.fill();

    // 4. Punch into discrete 4×4px pixel-matrix cells on 6×6px pitch
    if (maskPattern) {
      ctx.save();
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillStyle = maskPattern;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }

    if (t < 1) {
      entry.raf = requestAnimationFrame(drawFrame);
    } else {
      canvas.remove();
      activeRipples.delete(container);
    }
  };

  entry.raf = requestAnimationFrame(drawFrame);
}
