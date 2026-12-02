import {
  cancelPixelMatrixRipple,
  evaluateRippleEnvelope,
  evaluateRippleProgress,
  evaluateRippleWave,
  triggerPixelMatrixRipple,
} from "./pixelMatrixRipple";

describe("pixelMatrixRipple", () => {
  test("mounts an aria-hidden ripple canvas and replaces/cancels cleanly", () => {
    const host = document.createElement("div");
    Object.defineProperty(host, "clientWidth", { value: 320 });
    Object.defineProperty(host, "clientHeight", { value: 180 });
    document.body.appendChild(host);

    triggerPixelMatrixRipple(host, { direction: "outward", durationMs: 240 });
    const first = host.querySelector(".earPixelRipple");
    expect(first).not.toBeNull();
    expect(first?.getAttribute("aria-hidden")).toBe("true");

    // Re-triggering replaces the previous ripple canvas instead of stacking
    triggerPixelMatrixRipple(host, { direction: "inward", durationMs: 240 });
    expect(host.querySelectorAll(".earPixelRipple")).toHaveLength(1);

    cancelPixelMatrixRipple(host);
    expect(host.querySelector(".earPixelRipple")).toBeNull();
    host.remove();
  });

  test("no-ops cleanly on zero-sized or disconnected containers", () => {
    const disconnected = document.createElement("div");
    triggerPixelMatrixRipple(disconnected);
    expect(disconnected.querySelector(".earPixelRipple")).toBeNull();
  });

  test("analytical wave equations are continuous, monotonic, and vanish at boundaries", () => {
    expect(evaluateRippleProgress(0, "outward")).toBeCloseTo(0, 6);
    expect(evaluateRippleProgress(1, "outward")).toBeCloseTo(1, 6);
    expect(evaluateRippleProgress(0, "inward")).toBeCloseTo(1, 6);
    expect(evaluateRippleProgress(1, "inward")).toBeCloseTo(0, 6);

    let prevOut = -1;
    let prevIn = 2;
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      const outVal = evaluateRippleProgress(t, "outward");
      const inVal = evaluateRippleProgress(t, "inward");
      expect(outVal).toBeGreaterThanOrEqual(prevOut);
      expect(inVal).toBeLessThanOrEqual(prevIn);
      prevOut = outVal;
      prevIn = inVal;
    }

    expect(evaluateRippleEnvelope(0)).toBe(0);
    expect(evaluateRippleEnvelope(1)).toBe(0);
    expect(evaluateRippleEnvelope(0.45)).toBeGreaterThan(0.8);

    const crest = evaluateRippleWave(100, 100, 32, "outward");
    const flank = evaluateRippleWave(132, 100, 32, "outward");
    const far = evaluateRippleWave(300, 100, 32, "outward");
    expect(crest).toBeGreaterThan(0.95);
    expect(flank).toBeGreaterThan(0.3);
    expect(flank).toBeLessThan(crest);
    expect(far).toBe(0);
  });
});
