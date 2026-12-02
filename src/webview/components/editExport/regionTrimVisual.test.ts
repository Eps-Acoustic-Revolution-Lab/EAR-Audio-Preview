import { RegionTrimVisual } from "./regionTrimVisual";

function pointerEvent(type: string, clientX: number, clientY = 26): Event {
  const ev = new MouseEvent(type, {
    bubbles: true,
    clientX,
    clientY,
    button: 0,
  });
  Object.defineProperty(ev, "pointerId", { value: 1 });
  return ev;
}

describe("RegionTrimVisual", () => {
  test("drags left handle, slips active range, and double-clicks to reset", () => {
    const canvas = document.createElement("canvas");
    document.body.appendChild(canvas);
    Object.defineProperty(canvas, "getBoundingClientRect", {
      value: () => ({ left: 0, top: 0, width: 216, height: 46 }),
    });

    let startSec = 20;
    let endSec = 80;
    const selectAll = jest.fn(() => {
      startSec = 0;
      endSec = 100;
    });

    const visual = new RegionTrimVisual(canvas, {
      getState: () => ({ startSec, endSec, durationSec: 100 }),
      setRegion: (s, e) => {
        startSec = s;
        endSec = e;
      },
      selectAll,
    });

    // Left handle is at x = 8 + 0.2 * 200 = 48; drag to x = 68 (30s)
    canvas.dispatchEvent(pointerEvent("pointerdown", 48));
    canvas.dispatchEvent(pointerEvent("pointermove", 68));
    canvas.dispatchEvent(pointerEvent("pointerup", 68));
    expect(startSec).toBeCloseTo(30, 1);
    expect(endSec).toBeCloseTo(80, 1);

    // Slip middle (x = 118 -> 138 = +10s)
    canvas.dispatchEvent(pointerEvent("pointerdown", 118));
    canvas.dispatchEvent(pointerEvent("pointermove", 138));
    canvas.dispatchEvent(pointerEvent("pointerup", 138));
    expect(startSec).toBeCloseTo(40, 1);
    expect(endSec).toBeCloseTo(90, 1);

    // Double-click resets to full clip
    canvas.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(selectAll).toHaveBeenCalledTimes(1);
    expect(startSec).toBe(0);
    expect(endSec).toBe(100);

    visual.dispose();
    canvas.remove();
  });
});
