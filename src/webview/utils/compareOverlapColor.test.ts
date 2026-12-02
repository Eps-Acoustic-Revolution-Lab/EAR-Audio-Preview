import {
  computeOverlapHex,
  computePairOverlapHex,
  parseHexRgb,
  rgbToHsl,
} from "./compareOverlapColor";

function circularHueDelta(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

describe("compareOverlapColor", () => {
  test("produces a distinct color-wheel complement for analogous green + cyan tracks", () => {
    const green = "#5cc248";
    const cyan = "#00b4d8";
    const overlap = computePairOverlapHex(green, cyan);
    expect(overlap).toMatch(/^#[0-9a-f]{6}$/);
    // Order-independent
    expect(computePairOverlapHex(cyan, green)).toBe(overlap);

    const [hG] = rgbToHsl(...parseHexRgb(green));
    const [hC] = rgbToHsl(...parseHexRgb(cyan));
    const [hO, sO, lO] = rgbToHsl(...parseHexRgb(overlap));
    // Must be well separated from both source hues (> 100° away)
    expect(circularHueDelta(hO, hG)).toBeGreaterThan(100);
    expect(circularHueDelta(hO, hC)).toBeGreaterThan(100);
    // Low-fatigue studio saturation & clear readability luminance
    expect(sO).toBeGreaterThan(0.3);
    expect(sO).toBeLessThan(0.55);
    expect(lO).toBeGreaterThan(0.55);
    expect(lO).toBeLessThan(0.75);
  });

  test("uses a perpendicular harmonic bisector when two tracks are already near-complementary", () => {
    const green = "#5cc248"; // ~110°
    const rose = "#ff6685"; // ~348° (ΔH ≈ 122°..140°)
    const cyan = "#00b4d8"; // ~190°
    const orange = "#ff9800"; // ~36° (ΔH ≈ 154°)
    const overlap = computePairOverlapHex(cyan, orange);
    const [hC] = rgbToHsl(...parseHexRgb(cyan));
    const [hOr] = rgbToHsl(...parseHexRgb(orange));
    const [hO] = rgbToHsl(...parseHexRgb(overlap));
    expect(circularHueDelta(hO, hC)).toBeGreaterThan(60);
    expect(circularHueDelta(hO, hOr)).toBeGreaterThan(60);

    // Order-independent even for near-complementary / antipodal pairs
    expect(computePairOverlapHex(orange, cyan)).toBe(overlap);
    expect(computePairOverlapHex("#ff0000", "#00ffff")).toBe(
      computePairOverlapHex("#00ffff", "#ff0000"),
    );

    // Three-track overlap returns a valid studio hex
    const triple = computeOverlapHex([green, cyan, rose]);
    expect(triple).toMatch(/^#[0-9a-f]{6}$/);
  });
});
