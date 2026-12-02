import { colorStftColumns } from "./stftColor";
import type { ComparisonSession } from "./comparisonSession";
import {
  applyUiColorTheme,
  getActiveUiTheme,
  UI_THEMES,
  UI_THEME_CHANGE_EVENT,
  type UiColorTheme,
} from "../utils/uiTheme";
import { triggerPixelMatrixRipple } from "../utils/pixelMatrixRipple";

/** Comparison controls keep physical window duration common across sample rates. */
export class ComparisonSettings {
  private readonly _onExternalThemeChange = () => {
    this._syncThemeButtons();
  };

  constructor(
    private readonly root: HTMLElement,
    private readonly session: ComparisonSession,
    private readonly onThemeChange?: (theme: UiColorTheme) => void,
  ) {
    const number = (
      key: string,
      label: string,
      min: number,
      max: number,
      step = 1,
    ) =>
      `<label>${label} <input data-compare-setting="${key}" type="number" min="${min}" max="${max}" step="${step}"></label>`;
    const check = (key: string, label: string) =>
      `<label class="comparisonSettings__check"><input data-compare-setting="${key}" type="checkbox"><span>${label}</span></label>`;
    const select = (key: string, label: string, options: [string, string][]) =>
      `<label>${label} <select data-compare-setting="${key}">${options.map(([value, text]) => `<option value="${value}">${text}</option>`).join("")}</select></label>`;
    const themeCards = UI_THEMES.map(
      (t) => `
        <button
          type="button"
          class="comparisonThemePicker__card"
          data-compare-theme="${t.id}"
          aria-pressed="false"
          title="${t.subtitle}"
        >
          <span class="comparisonThemePicker__swatch" style="--swatch-accent: ${t.accent}; --swatch-bg: ${t.canvas.bg};" aria-hidden="true"></span>
          <span class="comparisonThemePicker__label">${t.label}</span>
        </button>`,
    ).join("");
    root.innerHTML = `<div class="panelGroup comparisonThemePicker"><h3>Color Theme</h3><div class="comparisonThemePicker__grid" role="group" aria-label="Color theme">${themeCards}</div></div>
      <div class="panelGroup"><h3>Time range</h3>${number("start", "Start (s)", 0, 1e9, 0.001)}${number("end", "End (s)", 0, 1e9, 0.001)}</div>
      <div class="panelGroup"><h3>Waveform</h3>${check("waveformVisible", "Visible")}${number("waveformScale", "Height scale", 0.2, 2, 0.05)}${number("minAmplitude", "Minimum amplitude", -10, 10, 0.1)}${number("maxAmplitude", "Maximum amplitude", -10, 10, 0.1)}</div>
      <div class="panelGroup workspacePaneSection workspacePaneSection--stft"><h3>Spectrogram</h3>
      ${check("visible", "Visible")}${check("highResolution", "High resolution")}
      ${number("height", "Height (px)", 130, 1080, 10)}
      ${select("windowSamples", "Window size", [
        ["0", "Time window (ms, above)"],
        ["-1", "Auto (visible time range)"],
        ...[256, 512, 1024, 2048, 4096, 8192, 16384, 32768].map(
          (n) => [String(n), `${n} samples`] as [string, string],
        ),
      ])}
      ${select("fftBackend", "FFT backend", [
        ["ooura", "Ooura (faster)"],
        ["essentia", "Essentia WASM"],
      ])}
      ${select("windowType", "Window type", [
        ["hann", "Hann"],
        ["hamming", "Hamming"],
        ["blackman-harris", "Blackman-Harris"],
        ["triangular", "Triangular"],
      ])}
      ${select("frequencyScale", "Frequency scale", [
        ["linear", "Linear"],
        ["log", "Log"],
        ["mel", "Mel"],
        ["hybrid", "Hybrid (linear–log)"],
      ])}
      ${number("hybridRatio", "Hybrid blend", 0, 1, 0.05)}
      ${number("minHz", "Minimum frequency (Hz)", 0, 1e6)}${number("maxHz", "Maximum frequency (Hz)", 20, 1e6)}
      ${number("dbLow", "Minimum level (dBFS)", -160, 20)}${number("dbHigh", "Maximum level (dBFS)", -159, 40)}
      <label>Color map <canvas data-color-map width="256" height="16" aria-label="STFT color scale"></canvas></label><p data-color-range></p>
      <p>Native-rate FFT · shared absolute dBFS scale. Mel changes the frequency axis; it does not apply a mel filter bank.</p></div>`;
    root.onclick = (event) => {
      const btn = (
        event.target as HTMLElement | null
      )?.closest<HTMLButtonElement>("[data-compare-theme]");
      if (!btn) {
        return;
      }
      const next = btn.dataset.compareTheme as UiColorTheme | undefined;
      if (!next) {
        return;
      }
      applyUiColorTheme(next);
      this._syncThemeButtons();
      this.onThemeChange?.(next);
      const picker = this.root.querySelector<HTMLElement>(
        ".comparisonThemePicker",
      );
      if (picker) {
        triggerPixelMatrixRipple(picker, {
          direction: "outward",
          durationMs: 360,
        });
      }
    };
    root.onchange = (event) => {
      const input = event.target as HTMLInputElement;
      const key = input.dataset.compareSetting;
      if (!key) {
        return;
      }
      let value: string | number | boolean = input.value;
      if (input.type === "checkbox") {
        value = input.checked;
      } else if (input.type === "number") {
        value = input.valueAsNumber;
        if (!Number.isFinite(value)) {
          this.sync();
          return;
        }
        value = Math.max(Number(input.min), Math.min(Number(input.max), value));
      } else if (key === "windowSamples") {
        value = Number(value);
      }
      if (["start", "end", "minHz", "maxHz"].includes(key)) {
        session.setView({ [key]: value });
      } else {
        // Explicit setters keep DOM input names outside mutable domain state.
        const setters: Record<string, () => void> = {
          waveformVisible: () =>
            session.updateWaveform({ waveformVisible: Boolean(value) }),
          waveformScale: () =>
            session.updateWaveform({ waveformScale: Number(value) }),
          minAmplitude: () =>
            session.updateWaveform({ minAmplitude: Number(value) }),
          maxAmplitude: () =>
            session.updateWaveform({ maxAmplitude: Number(value) }),
          visible: () => session.updateStft({ visible: Boolean(value) }),
          highResolution: () =>
            session.updateStft({ highResolution: Boolean(value) }),
          height: () => session.updateStft({ height: Number(value) }),
          windowSamples: () =>
            session.updateStft({ windowSamples: Number(value) }),
          hybridRatio: () => session.updateStft({ hybridRatio: Number(value) }),
          dbLow: () => session.updateStft({ dbLow: Number(value) }),
          dbHigh: () => session.updateStft({ dbHigh: Number(value) }),
          fftBackend: () => {
            if (value === "ooura" || value === "essentia") {
              session.updateStft({ fftBackend: value });
            }
          },
          windowType: () => {
            if (
              value === "hann" ||
              value === "hamming" ||
              value === "blackman-harris" ||
              value === "triangular"
            ) {
              session.updateStft({ windowType: value });
            }
          },
          frequencyScale: () => {
            if (
              value === "linear" ||
              value === "log" ||
              value === "mel" ||
              value === "hybrid"
            ) {
              session.updateStft({ frequencyScale: value });
            }
          },
        };
        setters[key]?.();
      }
      this.sync();
    };
    if (typeof window !== "undefined") {
      window.addEventListener(
        UI_THEME_CHANGE_EVENT,
        this._onExternalThemeChange,
      );
    }
    this.sync();
  }
  sync(): void {
    this._syncThemeButtons();
    this.drawColorScale();
    const values = {
      ...this.session,
      ...this.session.stft,
      ...this.session.view,
    };
    for (const input of this.root.querySelectorAll<HTMLInputElement>(
      "[data-compare-setting]",
    )) {
      const value = Reflect.get(values, input.dataset.compareSetting);
      if (input.type === "checkbox") {
        input.checked = Boolean(value);
      } else {
        input.value = String(value);
      }
    }
  }
  private _syncThemeButtons(): void {
    const active = getActiveUiTheme().id;
    for (const btn of this.root.querySelectorAll<HTMLButtonElement>(
      "[data-compare-theme]",
    )) {
      btn.setAttribute(
        "aria-pressed",
        btn.dataset.compareTheme === active ? "true" : "false",
      );
    }
  }
  private drawColorScale(): void {
    const canvas =
      this.root.querySelector<HTMLCanvasElement>("[data-color-map]");
    const ctx = canvas.getContext("2d");
    const { dbLow, dbHigh } = this.session.stft;
    const image = ctx.createImageData(256, 1);
    const values = Float32Array.from(
      { length: 256 },
      (_, i) => dbLow + ((dbHigh - dbLow) * i) / 255,
    );
    colorStftColumns(values, 256, 1, 0, 256, image.data, dbLow, dbHigh);
    for (let row = 0; row < 16; row++) {
      ctx.putImageData(image, 0, row);
    }
    this.root.querySelector("[data-color-range]").textContent =
      `${dbLow} … ${dbHigh} dBFS`;
  }
  dispose(): void {
    this.root.onchange = null;
    this.root.onclick = null;
    if (typeof window !== "undefined") {
      window.removeEventListener(
        UI_THEME_CHANGE_EVENT,
        this._onExternalThemeChange,
      );
    }
  }
}
