import { ViewportWaterLoader } from "./viewportWaterLoader";

describe("ViewportWaterLoader", () => {
  function mountOverlay(): HTMLElement {
    document.body.innerHTML = `
      <div id="viewportLoader" class="viewportLoader" hidden>
        <canvas class="viewportLoader__canvas"></canvas>
        <div class="viewportLoader__readout">
          <span class="viewportLoader__pct js-viewportLoaderPct">0%</span>
          <span class="viewportLoader__stage js-viewportLoaderStage">LOADING STREAM</span>
        </div>
      </div>
      <button id="settingsFab" type="button"></button>
    `;
    return document.getElementById("viewportLoader") as HTMLElement;
  }

  test("ignores non-finite progress values and tracks stages cleanly", () => {
    const overlay = mountOverlay();
    const loader = new ViewportWaterLoader(overlay, true);

    loader.show();
    expect(overlay.hasAttribute("hidden")).toBe(false);

    loader.setProgress(0.25);
    expect(overlay.querySelector(".js-viewportLoaderPct")?.textContent).toBe(
      "25%",
    );
    expect(overlay.querySelector(".js-viewportLoaderStage")?.textContent).toBe(
      "LOADING STREAM",
    );

    loader.setProgress(Number.NaN);
    expect(overlay.querySelector(".js-viewportLoaderPct")?.textContent).toBe(
      "25%",
    );

    loader.setProgress(0.62);
    expect(overlay.querySelector(".js-viewportLoaderPct")?.textContent).toBe(
      "62%",
    );
    expect(overlay.querySelector(".js-viewportLoaderStage")?.textContent).toBe(
      "DECODING AUDIO",
    );

    const fab = document.getElementById("settingsFab");
    loader.beginMorphToFab(fab);
    expect(overlay.classList.contains("viewportLoader--morphing")).toBe(true);
    // Reduced-motion mode suppresses the arrival glow pulse
    expect(fab?.classList.contains("settingsDock__fab--arrived")).toBe(false);
    expect(overlay.querySelector(".js-viewportLoaderPct")?.textContent).toBe(
      "100%",
    );
    expect(overlay.querySelector(".js-viewportLoaderStage")?.textContent).toBe(
      "READY",
    );

    loader.hideAndReset();
    expect(overlay.hasAttribute("hidden")).toBe(true);
    expect(overlay.classList.contains("viewportLoader--morphing")).toBe(false);
    expect(overlay.querySelector(".js-viewportLoaderPct")?.textContent).toBe(
      "0%",
    );

    loader.dispose();
  });

  test("pulses arrival ring on settingsFab in motion mode and clears on hideAndReset", () => {
    const overlay = mountOverlay();
    const fab = document.getElementById("settingsFab");
    const loader = new ViewportWaterLoader(overlay, false);

    loader.show();
    loader.beginMorphToFab(fab);
    expect(overlay.classList.contains("viewportLoader--morphing")).toBe(true);
    expect(fab?.classList.contains("settingsDock__fab--arrived")).toBe(true);

    loader.hideAndReset();
    expect(fab?.classList.contains("settingsDock__fab--arrived")).toBe(false);
    loader.dispose();
  });
});
