import type {
  WavExportFormat,
  OverloadChoice,
} from "../../services/wavExportFormat";
import { exportSampleRates } from "../../services/wavExportFormat";
import { PIXEL_ICON_CHEVRON_DOWN, pixelIconSvg } from "../../utils/pixelIcons";
import "./wavFormatControls.css";

const QUICK_RATES: readonly { value: string; label: string }[] = [
  { value: "auto", label: "Source" },
  { value: "16000", label: "16k" },
  { value: "44100", label: "44.1k" },
  { value: "48000", label: "48k" },
  { value: "96000", label: "96k" },
];

const QUICK_RATE_SET = new Set(QUICK_RATES.map((r) => r.value));

const BIT_DEPTH_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "8", label: "8b" },
  { value: "16", label: "16b" },
  { value: "24", label: "24b" },
  { value: "32", label: "32f" },
];

function formatRateCompact(value: string): string {
  const hz = Number(value);
  if (!Number.isFinite(hz) || hz <= 0) {
    return "Source";
  }
  const khz = hz / 1000;
  return Number.isInteger(khz) ? `${khz}k` : `${khz}k`;
}

/** Shared by single-file export and the comparison mixer. */
export class WavFormatControls {
  public readonly element = document.createElement("div");
  private readonly _rate: HTMLSelectElement;
  private readonly _depth: HTMLSelectElement;
  private readonly _ratePills: HTMLButtonElement[];
  private readonly _depthPills: HTMLButtonElement[];
  private readonly _moreCap: HTMLElement;
  private readonly _moreLabel: HTMLElement;

  constructor(defaults: Partial<WavExportFormat> = {}) {
    this.element.className = "wavFormatControls";
    this.element.innerHTML = `
      <div class="wavFormatControls__row">
        <span class="wavFormatControls__label">Rate</span>
        <div class="earSeg wavFormatControls__seg" role="group" aria-label="Export sample rate presets">
          ${QUICK_RATES.map(
            (r) =>
              `<button type="button" class="earSeg__btn earSeg__btn--mono" data-rate-pill="${r.value}" aria-pressed="false">${r.label}</button>`,
          ).join("")}
          <span class="wavFormatControls__moreCap" data-rate-more title="More sample rates">
            <span class="wavFormatControls__moreLabel" data-rate-more-label></span>
            ${pixelIconSvg(PIXEL_ICON_CHEVRON_DOWN, "wavFormatControls__chevron", 10)}
            <select class="wavFormatControls__overlaySelect" aria-label="Export sample rate">
              <option value="auto">Source / mix rate</option>
              ${exportSampleRates
                .map(
                  (rate) =>
                    `<option value="${rate}">${rate / 1000} kHz</option>`,
                )
                .join("")}
            </select>
          </span>
        </div>
      </div>
      <div class="wavFormatControls__row wavFormatControls__row--depth">
        <span class="wavFormatControls__label">Depth</span>
        <div class="earSeg wavFormatControls__seg" role="group" aria-label="Quick WAV encoding">
          ${BIT_DEPTH_OPTIONS.map(
            (d) =>
              `<button type="button" class="earSeg__btn earSeg__btn--mono" data-depth-pill="${d.value}" aria-pressed="false">${d.label}</button>`,
          ).join("")}
        </div>
        <select class="wavFormatControls__srSelect" aria-label="WAV encoding" tabindex="-1">
          <option value="auto">Source depth / float32</option>
          <option value="8">8-bit PCM</option>
          <option value="16">16-bit PCM</option>
          <option value="24">24-bit PCM</option>
          <option value="32">32-bit float</option>
        </select>
        <label class="wavFormatControls__eqPill" title="Bake enabled Headphone EQ into WAV (master volume excluded)">
          <input type="checkbox" data-export-eq>
          <span class="wavFormatControls__eqDot" aria-hidden="true"></span>
          <span>Bake EQ</span>
        </label>
      </div>
    `;
    this._rate = this.element.querySelector<HTMLSelectElement>(
      'select[aria-label="Export sample rate"]',
    )!;
    this._depth = this.element.querySelector<HTMLSelectElement>(
      'select[aria-label="WAV encoding"]',
    )!;
    this._ratePills = Array.from(
      this.element.querySelectorAll<HTMLButtonElement>("[data-rate-pill]"),
    );
    this._depthPills = Array.from(
      this.element.querySelectorAll<HTMLButtonElement>("[data-depth-pill]"),
    );
    this._moreCap =
      this.element.querySelector<HTMLElement>("[data-rate-more]")!;
    this._moreLabel = this.element.querySelector<HTMLElement>(
      "[data-rate-more-label]",
    )!;

    this._rate.value = defaults.sampleRate
      ? String(defaults.sampleRate)
      : "auto";
    this._depth.value = String(defaults.bitDepth ?? "auto");

    const syncPills = () => {
      const rateVal = this._rate.value;
      const isCustomRate = !QUICK_RATE_SET.has(rateVal);
      for (const btn of this._ratePills) {
        btn.setAttribute(
          "aria-pressed",
          btn.dataset.ratePill === rateVal ? "true" : "false",
        );
      }
      this._moreCap.dataset.active = isCustomRate ? "true" : "false";
      this._moreLabel.textContent = isCustomRate
        ? formatRateCompact(rateVal)
        : "";
      for (const btn of this._depthPills) {
        btn.setAttribute(
          "aria-pressed",
          btn.dataset.depthPill === this._depth.value ? "true" : "false",
        );
      }
    };

    for (const btn of this._ratePills) {
      btn.addEventListener("click", () => {
        this._rate.value = btn.dataset.ratePill ?? "auto";
        syncPills();
        this._rate.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
    for (const btn of this._depthPills) {
      btn.addEventListener("click", () => {
        this._depth.value = btn.dataset.depthPill ?? "auto";
        syncPills();
        this._depth.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
    this._rate.addEventListener("change", syncPills);
    this._depth.addEventListener("change", syncPills);
    syncPills();
  }

  public get applyHeadphoneEq(): boolean {
    return this.element.querySelector<HTMLInputElement>("[data-export-eq]")!
      .checked;
  }

  public get value(): WavExportFormat {
    return {
      sampleRate: this._rate.value === "auto" ? null : Number(this._rate.value),
      bitDepth:
        this._depth.value === "auto"
          ? "auto"
          : (Number(this._depth.value) as 8 | 16 | 24 | 32),
      channelMode: "as_is",
    };
  }
}

export function chooseOverload(peak: number): Promise<OverloadChoice> {
  return new Promise((resolve) => {
    const prior = document.activeElement as HTMLElement;
    const backdrop = document.createElement("div");
    backdrop.className = "earExportDialogBackdrop";
    const dialog = document.createElement("div");
    dialog.className = "earExportDialog";
    dialog.role = "dialog";
    dialog.setAttribute("aria-modal", "true");
    const title = document.createElement("h3");
    title.textContent = "Mix exceeds integer WAV headroom";
    const description = document.createElement("p");
    description.textContent = `Peak: +${(20 * Math.log10(peak)).toFixed(2)} dBFS. Choose how to export.`;
    const actions = document.createElement("div");
    actions.className = "earExportDialog__actions";
    dialog.append(title, description, actions);
    const finish = (choice: OverloadChoice) => {
      document.removeEventListener("keydown", key, true);
      backdrop.remove();
      if (prior?.isConnected) {
        prior.focus();
      }
      resolve(choice);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finish("cancel");
      }
      if (event.key === "Tab") {
        event.preventDefault();
        const buttons = Array.from(dialog.querySelectorAll("button"));
        const index = buttons.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        buttons[
          (index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length
        ]?.focus();
      }
    };
    for (const [label, choice] of [
      ["Use float32", "float"],
      ["Attenuate mix", "attenuate"],
      ["Accept clipping", "clip"],
      ["Cancel", "cancel"],
    ] as const) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "earEqPill earExportDialog__btn";
      button.textContent = label;
      button.onclick = () => finish(choice);
      actions.append(button);
    }
    backdrop.append(dialog);
    document.body.append(backdrop);
    document.addEventListener("keydown", key, true);
    dialog.querySelector("button")?.focus();
  });
}
