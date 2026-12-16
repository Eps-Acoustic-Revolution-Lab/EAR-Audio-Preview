import { ComparisonSession } from "./comparisonSession";
import { ComparisonSettings } from "./comparisonSettings";

describe("ComparisonSettings DSP engine status", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("omits legacy fftBackend toggle and updates read-only DSP engine badge", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const session = new ComparisonSession();
    const settings = new ComparisonSettings(root, session);
    try {
      expect(
        root.querySelector('[data-compare-setting="fftBackend"]'),
      ).toBeNull();
      expect(root.querySelector('[data-seg-for="fftBackend"]')).toBeNull();

      const badge = root.querySelector(
        ".js-compare-dspEngine",
      ) as HTMLElement | null;
      expect(badge).not.toBeNull();
      expect(badge?.dataset.engineMode).toBe("fallback");
      expect(badge?.textContent?.trim()).toBe("WASM / JS Fallback");

      settings.setRustEngineAvailable(true);
      expect(badge?.dataset.engineMode).toBe("rust");
      expect(badge?.textContent?.trim()).toBe("Rust Native");
    } finally {
      settings.dispose();
    }
  });
});
