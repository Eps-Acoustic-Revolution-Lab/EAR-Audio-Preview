import {
  LOADER_SHOW_DELAY_MS,
  ViewportWaterLoader,
} from "./viewportWaterLoader";

describe("ViewportWaterLoader", () => {
  function mountOverlay(): { overlay: HTMLElement; rippleHost: HTMLElement } {
    document.body.innerHTML = `
      <div id="viewportLoader" class="viewportLoader" hidden>
        <canvas class="viewportLoader__canvas"></canvas>
        <div class="viewportLoader__readout">
          <span class="viewportLoader__pct js-viewportLoaderPct">0%</span>
          <span class="viewportLoader__stage js-viewportLoaderStage">LOADING STREAM</span>
        </div>
      </div>
      <div id="viewportRippleHost"></div>
    `;
    const overlay = document.getElementById("viewportLoader") as HTMLElement;
    const rippleHost = document.getElementById(
      "viewportRippleHost",
    ) as HTMLElement;
    Object.defineProperty(rippleHost, "clientWidth", { value: 800 });
    Object.defineProperty(rippleHost, "clientHeight", { value: 600 });
    return { overlay, rippleHost };
  }

  test("fast loads skip the water overlay and finish with a pixel ripple", () => {
    jest.useFakeTimers();
    try {
      const { overlay, rippleHost } = mountOverlay();
      const loader = new ViewportWaterLoader(overlay, false);

      loader.scheduleShow(LOADER_SHOW_DELAY_MS);
      loader.setProgress(0.45);
      jest.advanceTimersByTime(LOADER_SHOW_DELAY_MS - 40);
      // Overlay stays hidden for fast local loads — no flicker
      expect(overlay.hasAttribute("hidden")).toBe(true);
      expect(loader.isVisible).toBe(false);

      loader.finishWithRipple(rippleHost);
      expect(overlay.hasAttribute("hidden")).toBe(true);
      expect(rippleHost.querySelector(".earPixelRipple")).not.toBeNull();

      // Timer was cancelled so advancing past delay never re-opens the overlay
      jest.advanceTimersByTime(LOADER_SHOW_DELAY_MS * 2);
      expect(overlay.hasAttribute("hidden")).toBe(true);
      loader.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  test("slow loads reveal after delay, ignore non-finite progress, and exit cleanly via ripple", () => {
    jest.useFakeTimers();
    try {
      const { overlay, rippleHost } = mountOverlay();
      const loader = new ViewportWaterLoader(overlay, true);

      loader.scheduleShow(LOADER_SHOW_DELAY_MS);
      loader.setProgress(0.25);
      expect(overlay.hasAttribute("hidden")).toBe(true);

      jest.advanceTimersByTime(LOADER_SHOW_DELAY_MS + 10);
      expect(overlay.hasAttribute("hidden")).toBe(false);
      expect(overlay.querySelector(".js-viewportLoaderPct")?.textContent).toBe(
        "25%",
      );
      expect(
        overlay.querySelector(".js-viewportLoaderStage")?.textContent,
      ).toBe("LOADING STREAM");

      loader.setProgress(Number.NaN);
      expect(overlay.querySelector(".js-viewportLoaderPct")?.textContent).toBe(
        "25%",
      );

      loader.setProgress(0.62);
      expect(overlay.querySelector(".js-viewportLoaderPct")?.textContent).toBe(
        "62%",
      );
      expect(
        overlay.querySelector(".js-viewportLoaderStage")?.textContent,
      ).toBe("DECODING AUDIO");

      loader.finishWithRipple(rippleHost);
      // Reduced-motion hides immediately without spawning a ripple canvas
      expect(overlay.hasAttribute("hidden")).toBe(true);
      expect(rippleHost.querySelector(".earPixelRipple")).toBeNull();
      loader.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  test("slow loads in motion mode fade out smoothly and fire a pixel ripple", () => {
    jest.useFakeTimers();
    try {
      const { overlay, rippleHost } = mountOverlay();
      const loader = new ViewportWaterLoader(overlay, false);

      loader.show();
      expect(overlay.hasAttribute("hidden")).toBe(false);

      loader.finishWithRipple(rippleHost);
      expect(overlay.classList.contains("viewportLoader--exiting")).toBe(true);
      expect(rippleHost.querySelector(".earPixelRipple")).not.toBeNull();

      jest.advanceTimersByTime(220);
      expect(overlay.hasAttribute("hidden")).toBe(true);
      expect(overlay.classList.contains("viewportLoader--exiting")).toBe(false);
      loader.dispose();
    } finally {
      jest.useRealTimers();
    }
  });
});
