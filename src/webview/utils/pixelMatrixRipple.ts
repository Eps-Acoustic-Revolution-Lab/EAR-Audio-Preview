/**
 * Smooth, high-performance analytical pixel-matrix ripple overlay.
 *
 * Uses a continuous Gaussian-cosine wave packet evaluated across a fixed
 * 1x-CSS-pixel lattice grid, rAF-anchored start time (so synchronous caller
 * work never drops opening frames), bounding-box ring culling, and pre-built
 * RGBA bucket batching (zero per-frame heap allocations, zero destination-in
 * pattern overdraw).
 */

import { getActiveUiTheme } from "./uiTheme";

export interface PixelMatrixRippleOptions {
  /** Ripple travel direction: outward expands from origin, inward converges. */
  direction?: "outward" | "inward";
  /** Duration in ms (default 550ms — calibrated 80% glide speed). */
  durationMs?: number;
  /** Optional normalized origin [0..1] in container space (default center). */
  originX?: number;
  originY?: number;
  /** Accent RGB triple string, e.g. "124, 212, 164". */
  rgb?: string;
  /** Optional crest highlight RGB triple string. */
  crestRgb?: string;
}

interface ActiveRipple {
  raf: number;
  canvas: HTMLCanvasElement;
}

const activeRipples = new WeakMap<HTMLElement, ActiveRipple>();
const BUCKET_COUNT = 10;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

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
 * Continuous monotonic progress easing for the wavefront radius.
 * Outward blends a gentle ease-out with smoothstep so launch is responsive
 * without teleporting and the tail settles smoothly without stalling.
 * Inward uses Ken Perlin's C2 smootherstep.
 */
export function evaluateRippleProgress(
  t: number,
  direction: "outward" | "inward",
): number {
  const u = Math.max(0, Math.min(1, t));
  if (direction === "inward") {
    const smoother = u * u * u * (u * (u * 6 - 15) + 10);
    return 1 - smoother;
  }
  const smooth = u * u * (3 - 2 * u);
  const easeOut = 1 - Math.pow(1 - u, 2.5);
  return 0.62 * easeOut + 0.38 * smooth;
}

/**
 * Smooth temporal amplitude envelope that vanishes cleanly at t = 0 and t = 1.
 */
export function evaluateRippleEnvelope(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  if (u <= 0 || u >= 1) {
    return 0;
  }
  return Math.pow(Math.sin(Math.PI * u), 0.72) * (1 - 0.16 * u);
}

/**
 * Continuous spatial Gaussian-cosine wave packet with a subtle trailing echo.
 * Returns normalized intensity in [0, 1] at radial distance `dist` from origin.
 */
export function evaluateRippleWave(
  dist: number,
  radius: number,
  sigma: number,
  direction: "outward" | "inward" = "outward",
): number {
  if (sigma <= 0) {
    return 0;
  }
  const signedDelta = dist - radius;
  const z = signedDelta / sigma;
  const absZ = Math.abs(z);
  if (absZ > 3.2) {
    return 0;
  }
  const primary =
    Math.exp(-0.5 * z * z) *
    (0.8 + 0.2 * Math.cos(Math.min(Math.PI, absZ * 1.15)));
  // Subtle trailing harmonic ripple behind the primary wavefront
  const trailSign = direction === "outward" ? -1 : 1;
  const z2 = (dist - (radius + trailSign * 1.55 * sigma)) / (sigma * 0.72);
  const echo = Math.abs(z2) <= 2.8 ? 0.28 * Math.exp(-0.5 * z2 * z2) : 0;
  return Math.min(1, primary + echo);
}

export function cancelPixelMatrixRipple(container: HTMLElement | null): void {
  if (!container) {
    return;
  }
  const prev = activeRipples.get(container);
  if (prev) {
    cancelAnimationFrame(prev.raf);
    prev.canvas.width = 0;
    prev.canvas.height = 0;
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
  canvas.style.willChange = "opacity";
  canvas.style.contain = "strict";

  const ctx =
    canvas.getContext("2d", { alpha: true, desynchronized: true }) ??
    canvas.getContext("2d");
  if (!ctx) {
    return;
  }

  // 1x CSS pixel backing store: crisp integer-aligned pixel lattice with 4x less
  // GPU fill cost than 2x DPR (eliminates stutter over large/blurred panels).
  canvas.width = Math.max(1, w);
  canvas.height = Math.max(1, h);
  container.appendChild(canvas);

  const direction = options.direction ?? "outward";
  const rawDuration = options.durationMs;
  const durationMs =
    typeof rawDuration === "number" && Number.isFinite(rawDuration)
      ? Math.max(200, Math.min(4800, rawDuration))
      : 550;
  const rawOx =
    typeof options.originX === "number" && Number.isFinite(options.originX)
      ? options.originX
      : 0.5;
  const rawOy =
    typeof options.originY === "number" && Number.isFinite(options.originY)
      ? options.originY
      : 0.5;
  const ox = Math.max(0, Math.min(1, rawOx)) * w;
  const oy = Math.max(0, Math.min(1, rawOy)) * h;
  const activeTheme = getActiveUiTheme();
  const baseRgb = parseRgbTriple(options.rgb ?? activeTheme.accentGlowRgb);
  const crestRgb = options.crestRgb
    ? parseRgbTriple(options.crestRgb)
    : mixRgb(baseRgb, [246, 250, 248], 0.52);

  // Adaptive lattice pitch keeps active cell count fast at any viewport size
  const area = w * h;
  const pitch = area > 650_000 ? 12 : area > 220_000 ? 9 : 7;
  const maxCell = Math.max(3, pitch - 2);
  const cols = Math.ceil(w / pitch);
  const rows = Math.ceil(h / pitch);

  // Precompute 1D squared offsets once (cols + rows floats, zero per-frame alloc)
  const dxSq = new Float32Array(cols);
  for (let c = 0; c < cols; c++) {
    const cx = c * pitch + pitch * 0.5 - ox;
    dxSq[c] = cx * cx;
  }
  const dySq = new Float32Array(rows);
  for (let r = 0; r < rows; r++) {
    const cy = r * pitch + pitch * 0.5 - oy;
    dySq[r] = cy * cy;
  }

  // Pre-build 10 fillStyle strings once (smooth transition from base accent to luminous crest)
  const bucketStyles: string[] = [];
  const bucketSizes = new Int16Array(BUCKET_COUNT);
  for (let b = 0; b < BUCKET_COUNT; b++) {
    const level = (b + 1) / BUCKET_COUNT;
    const mixed =
      b >= BUCKET_COUNT - 3
        ? mixRgb(baseRgb, crestRgb, (b - (BUCKET_COUNT - 4)) / 3)
        : baseRgb;
    const alpha = 0.07 + 0.56 * Math.pow(level, 1.15);
    bucketStyles.push(
      `rgba(${mixed[0]}, ${mixed[1]}, ${mixed[2]}, ${alpha.toFixed(3)})`,
    );
    bucketSizes[b] = Math.max(
      2,
      Math.round(maxCell * (0.46 + 0.54 * Math.pow(level, 0.85))),
    );
  }

  // Reusable bucket coordinate queues (x, y pairs per bucket)
  const maxCells = cols * rows;
  const bucketX: Int16Array[] = [];
  const bucketY: Int16Array[] = [];
  const bucketLen = new Int32Array(BUCKET_COUNT);
  // Full cell budget on small containers prevents any bucket truncation;
  // large containers only activate the narrow ring (~<=50% of cells).
  const perBucketCap =
    maxCells <= 2048 ? maxCells : Math.max(64, Math.ceil(maxCells * 0.55));
  for (let b = 0; b < BUCKET_COUNT; b++) {
    bucketX.push(new Int16Array(perBucketCap));
    bucketY.push(new Int16Array(perBucketCap));
  }

  const maxR = Math.hypot(Math.max(ox, w - ox), Math.max(oy, h - oy));
  const sigma = Math.max(24, Math.min(68, maxR * 0.11));
  const minR = -sigma * 0.6;
  const endR = maxR + sigma * 1.4;
  const bandMargin = sigma * 3.1;

  // Anchor start time on the FIRST rAF frame so synchronous work at the call
  // site never eats the opening frames of the animation.
  let startMs: number | null = null;

  const entry: ActiveRipple = { raf: 0, canvas };
  activeRipples.set(container, entry);

  const cleanup = () => {
    canvas.width = 0;
    canvas.height = 0;
    canvas.remove();
    if (activeRipples.get(container) === entry) {
      activeRipples.delete(container);
    }
  };

  const drawFrame = (nowMs: number) => {
    if (!canvas.isConnected) {
      cleanup();
      return;
    }
    if (startMs === null) {
      // Seed slightly past 0 so frame 1 is immediately visible (no blank frame)
      startMs = nowMs - 14;
    }
    const elapsed = Math.max(0, nowMs - startMs);
    const t = Math.min(1, elapsed / durationMs);

    ctx.clearRect(0, 0, w, h);

    const envelope = evaluateRippleEnvelope(t);
    if (envelope > 0.008) {
      const progress = evaluateRippleProgress(t, direction);
      const radius = minR + (endR - minR) * progress;
      const outerBound = Math.max(0, radius + bandMargin);
      const innerBound = Math.max(0, radius - bandMargin);
      const outerBoundSq = outerBound * outerBound;
      const innerBoundSq = innerBound * innerBound;

      // Bounding box cull: skip all rows/cols outside outerBound
      const minCol = Math.max(0, Math.floor((ox - outerBound) / pitch));
      const maxCol = Math.min(cols - 1, Math.ceil((ox + outerBound) / pitch));
      const minRow = Math.max(0, Math.floor((oy - outerBound) / pitch));
      const maxRow = Math.min(rows - 1, Math.ceil((oy + outerBound) / pitch));

      bucketLen.fill(0);

      for (let r = minRow; r <= maxRow; r++) {
        const dY2 = dySq[r];
        if (dY2 > outerBoundSq) {
          continue;
        }
        const cellTop = r * pitch;
        for (let c = minCol; c <= maxCol; c++) {
          const distSq = dxSq[c] + dY2;
          if (distSq > outerBoundSq || distSq < innerBoundSq) {
            continue;
          }
          const dist = Math.sqrt(distSq);
          const wave = evaluateRippleWave(dist, radius, sigma, direction);
          const intensity = wave * envelope;
          if (intensity < 0.045) {
            continue;
          }
          const b = Math.min(
            BUCKET_COUNT - 1,
            Math.floor(intensity * BUCKET_COUNT),
          );
          const idx = bucketLen[b];
          if (idx < perBucketCap) {
            bucketX[b][idx] = c * pitch;
            bucketY[b][idx] = cellTop;
            bucketLen[b] = idx + 1;
          }
        }
      }

      // Batched fillRect draw per intensity bucket (<= 10 fillStyle switches/frame)
      for (let b = 0; b < BUCKET_COUNT; b++) {
        const count = bucketLen[b];
        if (count === 0) {
          continue;
        }
        const sz = bucketSizes[b];
        const inset = Math.floor((pitch - sz) * 0.5);
        const xs = bucketX[b];
        const ys = bucketY[b];
        ctx.fillStyle = bucketStyles[b];
        for (let i = 0; i < count; i++) {
          ctx.fillRect(xs[i] + inset, ys[i] + inset, sz, sz);
        }
      }
    }

    if (t < 1) {
      entry.raf = requestAnimationFrame(drawFrame);
    } else {
      cleanup();
    }
  };

  entry.raf = requestAnimationFrame(drawFrame);
}
