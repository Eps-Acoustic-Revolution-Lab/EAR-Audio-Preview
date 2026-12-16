import { colorStftColumns } from "./stftColor";
import type { ComparisonSession } from "./comparisonSession";
import {
  StftEngineVisual,
  type StftEnginePreviewSource,
} from "../components/analyzeSettings/analyzeSettingsVisuals";
import {
  FrequencyScale,
  WindowType,
  inferFftWindowSamplesForTimeRange,
} from "../services/analyzeSettingsService";
import {
  applyUiColorTheme,
  getActiveUiTheme,
  UI_THEMES,
  UI_THEME_CHANGE_EVENT,
  type UiColorTheme,
} from "../utils/uiTheme";
import { triggerPixelMatrixRipple } from "../utils/pixelMatrixRipple";
import { PIXEL_ICON_CHEVRON_DOWN, pixelIconSvg } from "../utils/pixelIcons";

function toWindowType(name: string): WindowType {
  switch (name) {
    case "hamming":
      return WindowType.Hamming;
    case "blackman-harris":
      return WindowType.BlackmanHarris;
    case "triangular":
      return WindowType.Triangular;
    default:
      return WindowType.Hann;
  }
}

const SCALE_MAP: Record<string, FrequencyScale> = {
  linear: FrequencyScale.Linear,
  log: FrequencyScale.Log,
  mel: FrequencyScale.Mel,
  hybrid: FrequencyScale.Hybrid,
};

const QUICK_WINDOW_SAMPLES: readonly { value: string; label: string }[] = [
  { value: "0", label: "Time ms" },
  { value: "-1", label: "Auto" },
  { value: "1024", label: "1024" },
  { value: "2048", label: "2048" },
  { value: "4096", label: "4096" },
];

type CompareSettingsSection = "stft" | "view" | "appearance" | "all";

/**
 * Comparison settings workspace aligned with Single-File SettingTab:
 * sidebar navigation, live 3-zone StftEngineVisual, crisp segmented pills,
 * progressive disclosure (hiding irrelevant sub-controls), and studio theme picker.
 */
export class ComparisonSettings {
  private _activeSection: CompareSettingsSection = "stft";
  private _stftVisual: StftEngineVisual | null = null;
  private _rustEngineAvailable = false;
  private readonly _onExternalThemeChange = () => {
    this._syncThemeButtons();
  };

  constructor(
    private readonly root: HTMLElement,
    private readonly session: ComparisonSession,
    private readonly onThemeChange?: (theme: UiColorTheme) => void,
  ) {
    const numberField = (
      key: string,
      label: string,
      min: number,
      max: number,
      step = 1,
      suffix = "",
    ) => `
      <label class="compareSettings__fieldRow">
        <span class="compareSettings__fieldLabel">${label}</span>
        <span class="panelRow__field">
          <input data-compare-setting="${key}" type="number" min="${min}" max="${max}" step="${step}">
          ${suffix ? `<span class="panelRow__suffix">${suffix}</span>` : ""}
        </span>
      </label>`;

    const togglePill = (key: string, label: string) => `
      <label class="compareSettings__togglePill">
        <input data-compare-setting="${key}" type="checkbox">
        <span class="compareSettings__toggleDot" aria-hidden="true"></span>
        <span>${label}</span>
      </label>`;

    const segSelect = (
      key: string,
      label: string,
      options: readonly [string, string][],
    ) => `
      <div class="compareSettings__segGroup">
        <span class="compareSettings__fieldLabel">${label}</span>
        <div class="earSeg" role="group" aria-label="${label}">
          ${options
            .map(
              ([value, text]) =>
                `<button type="button" class="earSeg__btn" data-seg-for="${key}" data-seg-value="${value}" aria-pressed="false">${text}</button>`,
            )
            .join("")}
        </div>
        <select class="compareSettings__srSelect" data-compare-setting="${key}" tabindex="-1" aria-label="${label}">
          ${options.map(([value, text]) => `<option value="${value}">${text}</option>`).join("")}
        </select>
      </div>`;

    const themeCards = UI_THEMES.map(
      (t) => `
        <button
          type="button"
          class="themeCard"
          data-compare-theme="${t.id}"
          aria-pressed="false"
        >
          <span class="themeCard__swatches" aria-hidden="true">
            <span class="themeCard__dot" style="background: ${t.swatches[0]}"></span>
            <span class="themeCard__dot" style="background: ${t.swatches[1]}"></span>
            <span class="themeCard__dot" style="background: ${t.swatches[2]}"></span>
          </span>
          <span class="themeCard__meta">
            <span class="themeCard__name">${t.label}</span>
            <span class="themeCard__sub">${t.subtitle}</span>
          </span>
        </button>`,
    ).join("");

    root.innerHTML = `
      <div class="compareSettings" data-compare-section="${this._activeSection}">
        <nav class="compareSettings__nav" aria-label="Comparison settings sections">
          <div class="settingTab__navGroup">
            <div class="settingTab__navHeading">Workspace</div>
            <button type="button" class="settingTab__navItem" data-compare-nav="stft" aria-current="page">
              <span class="settingTab__navLabel">Spectrogram</span>
            </button>
            <button type="button" class="settingTab__navItem" data-compare-nav="view">
              <span class="settingTab__navLabel">Waveform &amp; Time</span>
            </button>
            <button type="button" class="settingTab__navItem" data-compare-nav="appearance">
              <span class="settingTab__navLabel">Color Theme</span>
            </button>
          </div>
          <div class="settingTab__navFooter">
            <button type="button" class="settingTab__navAllBtn" data-compare-nav="all">
              All sections
            </button>
          </div>
        </nav>

        <div class="compareSettings__main">
          <section class="compareSettings__section" data-section-panel="stft">
            <div class="panelCard">
              <div class="panelCard__head">
                <h3 class="panelCard__title">Spectrogram Engine</h3>
                <div class="compareSettings__headToggles">
                  ${togglePill("visible", "Visible")}
                  ${togglePill("highResolution", "High Res")}
                </div>
              </div>
              <div class="panelVisual compareSettings__stftVisual">
                <canvas class="panelVisual__canvas js-compare-stftCanvas" width="560" height="120"></canvas>
              </div>
              <div class="compareSettings__stftBody" data-stft-body>
                <div class="compareSettings__segGrid">
                  <div class="compareSettings__segGroup">
                    <span class="compareSettings__fieldLabel">DSP Engine</span>
                    <span class="compareSettings__engineBadge js-compare-dspEngine" data-engine-mode="fallback" role="status">
                      <span class="compareSettings__engineDot" aria-hidden="true"></span>
                      <span class="compareSettings__engineText">WASM / JS Fallback</span>
                    </span>
                  </div>
                  ${segSelect("windowType", "Window Type", [
                    ["hann", "Hann"],
                    ["hamming", "Hamming"],
                    ["blackman-harris", "B-Harris"],
                    ["triangular", "Tri"],
                  ])}
                  ${segSelect("frequencyScale", "Frequency Scale", [
                    ["linear", "Linear"],
                    ["log", "Log"],
                    ["mel", "Mel"],
                    ["hybrid", "Hybrid"],
                  ])}
                </div>

                <div class="compareSettings__windowRow">
                  <span class="compareSettings__fieldLabel">Window Size</span>
                  <div class="compareSettings__windowControls">
                    <div class="earSeg" role="group" aria-label="Quick window size">
                      ${QUICK_WINDOW_SAMPLES.map(
                        (w) =>
                          `<button type="button" class="earSeg__btn earSeg__btn--mono" data-seg-for="windowSamples" data-seg-value="${w.value}" aria-pressed="false">${w.label}</button>`,
                      ).join("")}
                    </div>
                    <span class="compareSettings__selectWrap">
                      <select class="compareSettings__select" data-compare-setting="windowSamples" aria-label="Window size">
                        <option value="0">Time window (ms)</option>
                        <option value="-1">Auto (visible range)</option>
                        ${[256, 512, 1024, 2048, 4096, 8192, 16384, 32768]
                          .map((n) => `<option value="${n}">${n} smp</option>`)
                          .join("")}
                      </select>
                      ${pixelIconSvg(PIXEL_ICON_CHEVRON_DOWN, "compareSettings__chevron", 11)}
                    </span>
                  </div>
                </div>

                <div class="compareSettings__numGrid">
                  <div class="compareSettings__hybridWrap" data-hybrid-row hidden>
                    ${numberField("hybridRatio", "Hybrid blend", 0, 1, 0.05)}
                  </div>
                  ${numberField("height", "Height", 130, 1080, 10, "px")}
                  ${numberField("minHz", "Min freq", 0, 1e6, 10, "Hz")}
                  ${numberField("maxHz", "Max freq", 20, 1e6, 100, "Hz")}
                  ${numberField("dbLow", "Floor", -160, 20, 1, "dB")}
                  ${numberField("dbHigh", "Ceiling", -159, 40, 1, "dB")}
                </div>

                <div class="compareSettings__colorScale">
                  <span class="compareSettings__fieldLabel">Color Scale</span>
                  <canvas data-color-map width="256" height="12" aria-label="STFT color scale"></canvas>
                  <span class="compareSettings__colorRange" data-color-range></span>
                </div>
              </div>
            </div>
          </section>

          <section class="compareSettings__section" data-section-panel="view">
            <div class="panelCard">
              <div class="panelCard__head">
                <h3 class="panelCard__title">Viewport &amp; Waveform</h3>
                ${togglePill("waveformVisible", "Waveform")}
              </div>
              <div class="compareSettings__numGrid">
                ${numberField("start", "Start", 0, 1e9, 0.001, "s")}
                ${numberField("end", "End", 0, 1e9, 0.001, "s")}
              </div>
              <div class="compareSettings__numGrid" data-wave-body>
                ${numberField("waveformScale", "Height scale", 0.2, 2, 0.05, "×")}
                ${numberField("minAmplitude", "Min amp", -10, 10, 0.1)}
                ${numberField("maxAmplitude", "Max amp", -10, 10, 0.1)}
              </div>
            </div>
          </section>

          <section class="compareSettings__section" data-section-panel="appearance">
            <div class="panelCard compareThemeCard">
              <div class="panelCard__head">
                <h3 class="panelCard__title">Color Theme</h3>
                <span class="themePicker__activeBadge js-compare-themeBadge"></span>
              </div>
              <div class="themePicker__stage js-compare-themeStage" aria-hidden="true">
                <div class="themePicker__bars">
                  ${[38, 62, 86, 98, 74, 52, 84, 92, 68, 44, 72, 95, 64, 48, 36]
                    .map(
                      (h) =>
                        `<span class="themePicker__bar" style="height:${h}%"></span>`,
                    )
                    .join("")}
                </div>
              </div>
              <div class="themePicker__grid" role="group" aria-label="Color theme">
                ${themeCards}
              </div>
            </div>
          </section>
        </div>
      </div>
    `;

    // Mount live 3-zone StftEngineVisual driven directly by ComparisonSession
    const stftCanvas = root.querySelector<HTMLCanvasElement>(
      ".js-compare-stftCanvas",
    );
    if (stftCanvas) {
      const source: StftEnginePreviewSource = {
        get spectrogramVisible() {
          return session.stft.visible;
        },
        get highResolutionSpectrogram() {
          return session.stft.highResolution;
        },
        get windowType() {
          return toWindowType(session.stft.windowType);
        },
        get windowSize() {
          if (session.stft.windowSamples > 0) {
            return session.stft.windowSamples;
          }
          const sr = session.focus?.buffer.sampleRate ?? 48000;
          return Math.max(256, Math.round((session.windowMs / 1000) * sr));
        },
        get fftWindowAuto() {
          return session.stft.windowSamples === -1;
        },
        get inferredAutoWindowSamples() {
          const sr = session.focus?.buffer.sampleRate ?? 48000;
          const span = Math.max(0.01, session.view.end - session.view.start);
          return inferFftWindowSamplesForTimeRange(span, sr, 1200);
        },
        get windowBadgeText() {
          const hi = session.stft.highResolution ? " · HI" : "";
          if (session.stft.windowSamples === 0) {
            return `${session.windowMs}ms${hi}`;
          }
          if (session.stft.windowSamples === -1) {
            return `AUTO${hi}`;
          }
          return `${session.stft.windowSamples}${hi}`;
        },
        get frequencyScale() {
          return (
            SCALE_MAP[session.stft.frequencyScale] ?? FrequencyScale.Hybrid
          );
        },
        get frequencyScaleHybridRatio() {
          return session.stft.hybridRatio;
        },
        get melFilterNum() {
          return 40;
        },
        melAxisOnly: true,
        get sampleRate() {
          return session.focus?.buffer.sampleRate ?? 48000;
        },
        get minFrequency() {
          return session.view.minHz;
        },
        get maxFrequency() {
          return session.view.maxHz;
        },
        get spectrogramAmplitudeLow() {
          return session.stft.dbLow;
        },
        get spectrogramAmplitudeHigh() {
          return session.stft.dbHigh;
        },
      };
      this._stftVisual = new StftEngineVisual(stftCanvas, source);
    }

    root.onclick = (event) => {
      const target = event.target as HTMLElement | null;
      const navBtn = target?.closest<HTMLButtonElement>("[data-compare-nav]");
      if (navBtn) {
        const next = navBtn.dataset.compareNav as
          | CompareSettingsSection
          | undefined;
        if (next) {
          this._setSection(next);
        }
        return;
      }

      const segBtn = target?.closest<HTMLButtonElement>("[data-seg-for]");
      if (segBtn) {
        const key = segBtn.dataset.segFor;
        const val = segBtn.dataset.segValue;
        if (key && val !== undefined) {
          const select = root.querySelector<HTMLSelectElement>(
            `select[data-compare-setting="${key}"]`,
          );
          if (select) {
            select.value = val;
            select.dispatchEvent(new Event("change", { bubbles: true }));
          }
        }
        return;
      }

      const themeBtn = target?.closest<HTMLButtonElement>(
        "[data-compare-theme]",
      );
      if (themeBtn) {
        const next = themeBtn.dataset.compareTheme as UiColorTheme | undefined;
        if (!next) {
          return;
        }
        applyUiColorTheme(next);
        this._syncThemeButtons();
        this.onThemeChange?.(next);
        const stage = this.root.querySelector<HTMLElement>(
          ".js-compare-themeStage",
        );
        if (stage) {
          triggerPixelMatrixRipple(stage, {
            direction: "outward",
            durationMs: 450,
          });
        }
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

  private _setSection(section: CompareSettingsSection): void {
    this._activeSection = section;
    const shell = this.root.querySelector<HTMLElement>(".compareSettings");
    if (shell) {
      shell.dataset.compareSection = section;
    }
    for (const btn of this.root.querySelectorAll<HTMLButtonElement>(
      "[data-compare-nav]",
    )) {
      if (btn.dataset.compareNav === section) {
        btn.setAttribute("aria-current", "page");
      } else {
        btn.removeAttribute("aria-current");
      }
    }
    if (section === "stft" || section === "all") {
      requestAnimationFrame(() => this._stftVisual?.draw());
    }
  }

  public setRustEngineAvailable(available: boolean): void {
    this._rustEngineAvailable = available;
    this._syncEngineBadge();
  }

  private _syncEngineBadge(): void {
    const badge = this.root.querySelector<HTMLElement>(".js-compare-dspEngine");
    const text = this.root.querySelector<HTMLElement>(
      ".compareSettings__engineText",
    );
    if (badge) {
      badge.dataset.engineMode = this._rustEngineAvailable
        ? "rust"
        : "fallback";
    }
    if (text) {
      text.textContent = this._rustEngineAvailable
        ? "Rust Native"
        : "WASM / JS Fallback";
    }
  }

  sync(): void {
    this._syncEngineBadge();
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
    // Sync segmented pills with their underlying select controls
    for (const segBtn of this.root.querySelectorAll<HTMLButtonElement>(
      "[data-seg-for]",
    )) {
      const key = segBtn.dataset.segFor!;
      const cur = String(Reflect.get(values, key));
      segBtn.setAttribute(
        "aria-pressed",
        segBtn.dataset.segValue === cur ? "true" : "false",
      );
    }
    // Progressive disclosure: hide irrelevant sub-controls
    const hybridRow = this.root.querySelector<HTMLElement>("[data-hybrid-row]");
    if (hybridRow) {
      hybridRow.hidden = this.session.stft.frequencyScale !== "hybrid";
    }
    const stftBody = this.root.querySelector<HTMLElement>("[data-stft-body]");
    if (stftBody) {
      stftBody.hidden = !this.session.stft.visible;
    }
    const waveBody = this.root.querySelector<HTMLElement>("[data-wave-body]");
    if (waveBody) {
      waveBody.hidden = !this.session.waveformVisible;
    }
    this._stftVisual?.draw();
  }

  private _syncThemeButtons(): void {
    const active = getActiveUiTheme();
    const badge = this.root.querySelector<HTMLElement>(
      ".js-compare-themeBadge",
    );
    if (badge) {
      badge.textContent = active.label;
    }
    for (const btn of this.root.querySelectorAll<HTMLButtonElement>(
      "[data-compare-theme]",
    )) {
      const isSelected = btn.dataset.compareTheme === active.id;
      btn.setAttribute("aria-pressed", isSelected ? "true" : "false");
      btn.classList.toggle("themeCard--active", isSelected);
    }
  }

  private drawColorScale(): void {
    const canvas =
      this.root.querySelector<HTMLCanvasElement>("[data-color-map]");
    if (!canvas) {
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    const { dbLow, dbHigh } = this.session.stft;
    const image = ctx.createImageData(256, 1);
    const values = Float32Array.from(
      { length: 256 },
      (_, i) => dbLow + ((dbHigh - dbLow) * i) / 255,
    );
    colorStftColumns(values, 256, 1, 0, 256, image.data, dbLow, dbHigh);
    for (let row = 0; row < canvas.height; row++) {
      ctx.putImageData(image, 0, row);
    }
    const rangeEl = this.root.querySelector("[data-color-range]");
    if (rangeEl) {
      rangeEl.textContent = `${dbLow} … ${dbHigh} dBFS`;
    }
  }

  dispose(): void {
    this._stftVisual?.dispose();
    this._stftVisual = null;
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
