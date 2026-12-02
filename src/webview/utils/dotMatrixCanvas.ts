import { getActiveUiTheme } from "./uiTheme";

export const OSCILLOSCOPE_THEME = {
  canvasBg: "#070808",
  canvasBgTop: "#090a0a",
  canvasBgBottom: "#060707",
  dotGrid: "rgba(215, 232, 222, 0.085)",
  gridLine: "rgba(210, 226, 217, 0.095)",
  gridMajor: "rgba(210, 226, 217, 0.18)",
  zeroLine: "rgba(180, 216, 196, 0.30)",
  axisText: "#8a948e",
  axisTextBright: "#e4ebe7",
  traceGreen: "#3ca86e",
  traceGreenBright: "#7cd4a4",
  traceTeal: "#4ab0a8",
  traceAmber: "#c9a24b",
  traceCoral: "#cf5c5c",
  hatchGreen: "rgba(60, 168, 110, 0.28)",
  hatchCoral: "rgba(207, 92, 92, 0.24)",
} as const;

export function getOscilloscopeTheme() {
  const t = getActiveUiTheme();
  return {
    canvasBg: t.canvas.bg,
    canvasBgTop: t.canvas.bgTop,
    canvasBgBottom: t.canvas.bgBottom,
    dotGrid: t.canvas.dotGrid,
    gridLine: t.canvas.gridLine,
    gridMajor: t.canvas.gridMajor,
    zeroLine: t.canvas.zeroLine,
    axisText: t.canvas.textMuted,
    axisTextBright: t.canvas.textBright,
    traceGreen: t.accent,
    traceGreenBright: t.accentBright,
    traceTeal: t.secondary,
    traceAmber: "#c9a24b",
    traceCoral: "#cf5c5c",
    hatchGreen: t.canvas.hatch,
    hatchCoral: "rgba(207, 92, 92, 0.24)",
    accentRgb: t.accentRgb,
    accentGlowRgb: t.accentGlowRgb,
    dotTintRgb: t.dotTintRgb,
    labelPlateBg: t.canvas.labelPlateBg,
    labelPlateBorder: t.canvas.labelPlateBorder,
    labelPlateActiveBorder: t.canvas.labelPlateActiveBorder,
  };
}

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
