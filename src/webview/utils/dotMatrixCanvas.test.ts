import {
  createDotMatrixPattern,
  fillDotMatrixBackdrop,
  fillDotMatrixClipped,
  OSCILLOSCOPE_THEME,
} from "./dotMatrixCanvas";

describe("dotMatrixCanvas", () => {
  test("exposes calibrated obsidian-pine oscilloscope palette tokens", () => {
    expect(OSCILLOSCOPE_THEME.canvasBg).toBe("#090e0b");
    expect(OSCILLOSCOPE_THEME.traceGreen).toBe("#42cf84");
    expect(OSCILLOSCOPE_THEME.axisTextBright).toBe("#e4f3ea");
  });

  test("fillDotMatrixBackdrop draws cached pattern when createPattern is supported", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    const mockPattern = {} as CanvasPattern;
    const createPattern = jest.fn(() => mockPattern);
    ctx.createPattern = createPattern;

    fillDotMatrixBackdrop(ctx, 0, 0, 64, 64, 1);

    expect(createPattern).toHaveBeenCalledTimes(1);
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 64, 64);
  });

  test("fillDotMatrixClipped safely clips and fills without throwing", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    const mockPattern = {} as CanvasPattern;
    ctx.createPattern = jest.fn(() => mockPattern);

    ctx.beginPath();
    ctx.rect(0, 0, 32, 32);
    fillDotMatrixClipped(ctx, 0, 0, 64, 64, 1);

    expect(ctx.clip).toHaveBeenCalled();
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 64, 64);
  });

  test("gracefully handles missing createPattern or zero dimensions", () => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    ctx.createPattern = undefined as unknown as typeof ctx.createPattern;

    expect(createDotMatrixPattern(ctx, 8, 2, "#1f3629")).toBeNull();
    expect(() => fillDotMatrixBackdrop(ctx, 0, 0, 0, 0, 1)).not.toThrow();
    expect(() => fillDotMatrixClipped(ctx, 0, 0, 0, 0, 1)).not.toThrow();
  });
});
