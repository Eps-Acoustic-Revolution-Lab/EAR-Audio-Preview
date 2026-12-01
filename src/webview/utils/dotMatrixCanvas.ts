export const OSCILLOSCOPE_THEME = {
  canvasBg: "#090e0b",
  canvasBgTop: "#0b120e",
  canvasBgBottom: "#070b08",
  dotGrid: "rgba(38, 68, 52, 0.44)",
  gridLine: "rgba(66, 207, 132, 0.13)",
  gridMajor: "rgba(66, 207, 132, 0.24)",
  zeroLine: "rgba(138, 228, 178, 0.38)",
  axisText: "#8fb09e",
  axisTextBright: "#e4f3ea",
  traceGreen: "#42cf84",
  traceGreenBright: "#80f0b4",
  traceTeal: "#38d4c8",
  traceAmber: "#e8b84d",
  traceCoral: "#e86464",
  hatchGreen: "rgba(66, 207, 132, 0.30)",
  hatchCoral: "rgba(232, 100, 100, 0.26)",
} as const;

const tileCache = new Map<string, HTMLCanvasElement>();

function getDotTile(
  pitchPx: number,
  dotPx: number,
  color: string,
): HTMLCanvasElement | null {
  if (typeof document === "undefined") {
    return null;
  }
  const pitch = Math.max(2, Math.round(pitchPx));
  const dot = Math.max(1, Math.min(pitch - 1, Math.round(dotPx)));
  const key = `${pitch}:${dot}:${color}`;
  const cached = tileCache.get(key);
  if (cached) {
    return cached;
  }
  const tile = document.createElement("canvas");
  tile.width = pitch;
  tile.height = pitch;
  const tctx = tile.getContext("2d");
  if (!tctx) {
    return null;
  }
  const offset = Math.floor((pitch - dot) * 0.5);
  tctx.fillStyle = color;
  tctx.fillRect(offset, offset, dot, dot);
  if (tileCache.size > 48) {
    const oldest = tileCache.keys().next().value;
    if (oldest !== undefined) {
      tileCache.delete(oldest);
    }
  }
  tileCache.set(key, tile);
  return tile;
}

export function createDotMatrixPattern(
  ctx: CanvasRenderingContext2D,
  pitchPx: number,
  dotPx: number,
  color: string,
): CanvasPattern | null {
  if (typeof ctx.createPattern !== "function") {
    return null;
  }
  const tile = getDotTile(pitchPx, dotPx, color);
  if (!tile) {
    return null;
  }
  try {
    return ctx.createPattern(tile, "repeat");
  } catch {
    return null;
  }
}

export function fillDotMatrixBackdrop(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  dpr = 1,
  color: string = OSCILLOSCOPE_THEME.dotGrid,
  pitchCss = 8,
  dotCss = 2,
): void {
  if (width <= 0 || height <= 0) {
    return;
  }
  const pattern = createDotMatrixPattern(
    ctx,
    pitchCss * dpr,
    dotCss * dpr,
    color,
  );
  if (!pattern) {
    return;
  }
  ctx.save();
  ctx.fillStyle = pattern;
  ctx.fillRect(x, y, width, height);
  ctx.restore();
}

export function fillDotMatrixClipped(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  dpr = 1,
  color: string = OSCILLOSCOPE_THEME.hatchGreen,
  pitchCss = 4,
  dotCss = 1.5,
): void {
  if (width <= 0 || height <= 0) {
    return;
  }
  const pattern = createDotMatrixPattern(
    ctx,
    pitchCss * dpr,
    dotCss * dpr,
    color,
  );
  if (!pattern) {
    return;
  }
  ctx.save();
  ctx.clip();
  ctx.fillStyle = pattern;
  ctx.fillRect(x, y, width, height);
  ctx.restore();
}
