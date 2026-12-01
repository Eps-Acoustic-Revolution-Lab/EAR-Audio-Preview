import {
  cancelPixelMatrixRipple,
  triggerPixelMatrixRipple,
} from "./pixelMatrixRipple";

describe("pixelMatrixRipple", () => {
  test("mounts and cleans up a non-interactive ripple canvas without stacking", () => {
    const host = document.createElement("div");
    Object.defineProperty(host, "clientWidth", { value: 400 });
    Object.defineProperty(host, "clientHeight", { value: 240 });
    document.body.appendChild(host);

    triggerPixelMatrixRipple(host, { direction: "outward", durationMs: 180 });
    expect(host.querySelectorAll("canvas.earPixelRipple").length).toBe(1);
    const first = host.querySelector("canvas.earPixelRipple") as HTMLElement;
    expect(first.style.pointerEvents).toBe("none");

    // Re-triggering replaces rather than stacking canvases
    triggerPixelMatrixRipple(host, { direction: "inward", durationMs: 180 });
    expect(host.querySelectorAll("canvas.earPixelRipple").length).toBe(1);

    cancelPixelMatrixRipple(host);
    expect(host.querySelectorAll("canvas.earPixelRipple").length).toBe(0);
    host.remove();
  });

  test("no-ops safely on zero-sized containers", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    triggerPixelMatrixRipple(host);
    expect(host.querySelectorAll("canvas.earPixelRipple").length).toBe(0);
    host.remove();
  });
});
