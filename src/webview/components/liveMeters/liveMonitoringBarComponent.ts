import { EventType } from "../../events";
import Component from "../../component";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import {
  monitorBandCount,
  monitorBandSoloBypassActive,
  sanitizeMonitorBandEdges,
  type LiveMonitoringMode,
} from "../../utils/liveMonitoring";
import type HeadphoneEqSettingsService from "../../services/headphoneEqSettingsService";
import EqMonitorStripComponent from "./eqMonitorStripComponent";
import { FoaRouteBadgeComponent } from "./foaRouteBadgeComponent";
import type { FoaRouteBadgeHost } from "./foaRouteBadgeComponent";

const MODE_LABELS: Record<LiveMonitoringMode, string> = {
  lr: "STEREO L/R",
  swap: "SWAPPED R⇄L",
  l: "SOLO LEFT",
  r: "SOLO RIGHT",
  m: "MID SUM (L+R)",
  s: "SIDE DIFF (L−R)",
};

const BAND_SHORT_LABELS = ["SUB", "LOW", "L-MID", "H-MID", "HIGH"] as const;

function formatEdgeHz(hz: number): string {
  if (!Number.isFinite(hz)) {
    return "—";
  }
  if (hz >= 1000) {
    const k = hz / 1000;
    return k >= 10 ? `${Math.round(k)}k` : `${k.toFixed(1)}k`;
  }
  return `${Math.round(hz)}`;
}

function buildBandpassSvgMarkup(
  rawEdges: readonly number[],
  mask: number,
  sampleRate = 48000,
): string {
  const edges = sanitizeMonitorBandEdges(rawEdges, sampleRate);
  const w = 320;
  const padX = 6;
  const topY = 9;
  const botY = 46;
  const plotW = w - padX * 2;
  const fMin = Math.max(10, edges[0] || 20);
  const fMax = Math.max(fMin * 2, edges[edges.length - 1] || 20000);
  const lo = Math.log10(fMin);
  const hi = Math.log10(fMax);
  const fx = (f: number) => {
    const clamped = Math.max(fMin, Math.min(fMax, f));
    return (
      padX + ((Math.log10(clamped) - lo) / Math.max(1e-6, hi - lo)) * plotW
    );
  };

  const bypass = monitorBandSoloBypassActive(mask);
  const paths: string[] = [];

  paths.push(
    `<line x1="${padX}" y1="${topY}" x2="${w - padX}" y2="${topY}" class="lmBandDeck__guide" />`,
    `<line x1="${padX}" y1="${botY}" x2="${w - padX}" y2="${botY}" class="lmBandDeck__guide" />`,
  );

  for (let i = 0; i < monitorBandCount; i++) {
    const x0 = fx(edges[i]);
    const x1 = fx(edges[i + 1]);
    const span = Math.max(0, x1 - x0);
    const skirt = Math.min(10, span * 0.24);
    const active = !bypass && ((mask >> i) & 1) !== 0;

    if (bypass) {
      paths.push(
        `<path d="M ${x0.toFixed(1)} ${botY} L ${(x0 + skirt * 0.4).toFixed(1)} ${topY + 4} L ${(x1 - skirt * 0.4).toFixed(1)} ${topY + 4} L ${x1.toFixed(1)} ${botY} Z" class="lmBandDeck__curve lmBandDeck__curve--bypass" />`,
      );
    } else if (active) {
      paths.push(
        `<path d="M ${x0.toFixed(1)} ${botY} L ${(x0 + skirt).toFixed(1)} ${topY} L ${(x1 - skirt).toFixed(1)} ${topY} L ${x1.toFixed(1)} ${botY} Z" class="lmBandDeck__curve lmBandDeck__curve--active" />`,
      );
    } else {
      paths.push(
        `<path d="M ${x0.toFixed(1)} ${botY} L ${(x0 + skirt).toFixed(1)} ${botY - 5} L ${(x1 - skirt).toFixed(1)} ${botY - 5} L ${x1.toFixed(1)} ${botY} Z" class="lmBandDeck__curve lmBandDeck__curve--muted" />`,
      );
    }

    if (i > 0) {
      paths.push(
        `<line x1="${x0.toFixed(1)}" y1="${topY - 3}" x2="${x0.toFixed(1)}" y2="${botY + 2}" class="lmBandDeck__divider" />`,
      );
    }
  }

  return paths.join("");
}

export default class LiveMonitoringBarComponent extends Component {
  constructor(
    rootSelector: string,
    analyzeSettingsService: AnalyzeSettingsService,
    headphoneEqSettings?: HeadphoneEqSettingsService,
    onOpenCurveCorrection?: () => void,
    /** Playback host that owns the FOA monitor; omit for comparison/SDK. */
    foaHost?: FoaRouteBadgeHost,
  ) {
    super();
    const root = document.querySelector(rootSelector) as HTMLElement;
    if (!root) {
      return;
    }

    root.innerHTML = `
      <div class="liveMonitoringBar" role="toolbar" aria-label="Live monitoring">
        <div class="liveMonitoringBar__route" data-foa-route-mount></div>

        <div class="liveMonitoringBar__core">
          <div class="lmStage" data-active-mode="lr">
            <div class="lmStage__head">
              <span class="lmStage__title">Channel Stage</span>
              <span class="lmStage__readout js-lm-modeReadout">STEREO L/R</span>
            </div>
            <div class="lmStage__canvasWrap">
              <svg class="lmStage__svg" viewBox="0 0 320 112" aria-hidden="true">
                <!-- Left monitor & acoustic waves -->
                <g class="lmStage__wave lmStage__wave--l">
                  <path d="M 46 28 Q 92 40 132 68" fill="none" stroke-width="1.5" stroke-dasharray="2 3" />
                  <path d="M 58 24 A 24 24 0 0 1 70 46" fill="none" stroke-width="1.25" />
                  <path d="M 70 18 A 38 38 0 0 1 88 54" fill="none" stroke-width="1.1" />
                </g>
                <!-- Right monitor & acoustic waves -->
                <g class="lmStage__wave lmStage__wave--r">
                  <path d="M 274 28 Q 228 40 188 68" fill="none" stroke-width="1.5" stroke-dasharray="2 3" />
                  <path d="M 262 24 A 24 24 0 0 0 250 46" fill="none" stroke-width="1.25" />
                  <path d="M 250 18 A 38 38 0 0 0 232 54" fill="none" stroke-width="1.1" />
                </g>
                <!-- Swap bridge -->
                <g class="lmStage__wave lmStage__wave--swap">
                  <path d="M 72 22 Q 160 4 248 22" fill="none" stroke-width="1.5" />
                  <path d="M 248 28 Q 160 44 72 28" fill="none" stroke-width="1.2" stroke-dasharray="3 3" />
                </g>
                <!-- Mid center summing axis -->
                <g class="lmStage__wave lmStage__wave--m">
                  <line x1="160" y1="26" x2="160" y2="66" stroke-width="1.8" />
                  <circle cx="160" cy="46" r="4" fill="none" stroke-width="1.4" />
                </g>
                <!-- Side lateral dipole arcs -->
                <g class="lmStage__wave lmStage__wave--s">
                  <path d="M 74 84 Q 112 72 136 82" fill="none" stroke-width="1.6" />
                  <path d="M 246 84 Q 208 72 184 82" fill="none" stroke-width="1.6" />
                  <line x1="68" y1="84" x2="132" y2="84" stroke-width="1" stroke-dasharray="2 3" />
                  <line x1="188" y1="84" x2="252" y2="84" stroke-width="1" stroke-dasharray="2 3" />
                </g>
                <!-- Top-down listener head silhouette -->
                <g class="lmStage__headGlyph">
                  <ellipse cx="143" cy="84" rx="3" ry="6" />
                  <ellipse cx="177" cy="84" rx="3" ry="6" />
                  <path d="M 155 68 L 160 61 L 165 68 Z" />
                  <circle cx="160" cy="82" r="14" />
                </g>
              </svg>

              <button type="button" class="lmStage__hotspot lmStage__hotspot--swap js-lm-mode js-lm-swap-mode" title="Stereo, left/right outputs swapped">SW⇄LR</button>
              <button type="button" class="lmStage__hotspot lmStage__hotspot--l js-lm-mode js-lm-l" title="Solo L">L</button>
              <button type="button" class="lmStage__hotspot lmStage__hotspot--r js-lm-mode js-lm-r" title="Solo R">R</button>
              <button type="button" class="lmStage__hotspot lmStage__hotspot--m js-lm-mode js-lm-m" title="Mid (L+R)">M</button>
              <button type="button" class="lmStage__hotspot lmStage__hotspot--lr js-lm-mode js-lm-lr" title="Stereo">LR</button>
              <button type="button" class="lmStage__hotspot lmStage__hotspot--s js-lm-mode js-lm-s" title="Side (L−R)">S</button>
            </div>
          </div>

          <div class="lmBandDeck">
            <div class="lmBandDeck__head">
              <span class="lmBandDeck__title">Bandpass Solo</span>
              <span class="lmBandDeck__readout js-lm-bandReadout">FULL BAND</span>
              <button type="button" class="lmBandDeck__reset js-lm-bands-reset" title="Clear band solo (full bandwidth)">RESET</button>
            </div>
            <div class="lmBandDeck__visual">
              <svg class="lmBandDeck__svg js-lm-bandSvg" viewBox="0 0 320 54" preserveAspectRatio="none" aria-hidden="true"></svg>
            </div>
            <div class="liveMonitoringBar__bands" role="group" aria-label="Monitor band solo">${BAND_SHORT_LABELS.map(
              (label, i) =>
                `<button type="button" class="lmBand__cell js-lm-band" data-band="${i}" title="Band ${i + 1}: ${label}"><span class="lmBand__name">${label}</span><span class="lmBand__hz js-lm-bandHz-${i}"></span></button>`,
            ).join("")}
            </div>
          </div>
        </div>
        <div id="eqMonitorStripMount" class="liveMonitoringBar__eqStrip"></div>
      </div>`;

    const stageEl = root.querySelector(".lmStage") as HTMLElement | null;
    const modeReadoutEl = root.querySelector(
      ".js-lm-modeReadout",
    ) as HTMLElement | null;
    const bandReadoutEl = root.querySelector(
      ".js-lm-bandReadout",
    ) as HTMLElement | null;
    const bandSvgEl = root.querySelector(".js-lm-bandSvg") as SVGElement | null;
    const resetBandsBtn = root.querySelector(
      ".js-lm-bands-reset",
    ) as HTMLButtonElement;

    const setModeActive = (mode: LiveMonitoringMode) => {
      for (const b of root.querySelectorAll<HTMLButtonElement>(".js-lm-mode")) {
        b.classList.remove("earEqPill--active");
        b.setAttribute("aria-pressed", "false");
      }
      const map: Record<LiveMonitoringMode, string> = {
        lr: ".js-lm-lr",
        swap: ".js-lm-swap-mode",
        l: ".js-lm-l",
        r: ".js-lm-r",
        m: ".js-lm-m",
        s: ".js-lm-s",
      };
      const activeBtn = root.querySelector(map[mode]);
      activeBtn?.classList.add("earEqPill--active");
      activeBtn?.setAttribute("aria-pressed", "true");
      if (stageEl) {
        stageEl.dataset.activeMode = mode;
      }
      if (modeReadoutEl) {
        modeReadoutEl.textContent = MODE_LABELS[mode] ?? "STEREO L/R";
      }
    };

    const bandButtons = Array.from({ length: monitorBandCount }, (_, i) =>
      root.querySelector<HTMLButtonElement>(`.js-lm-band[data-band="${i}"]`),
    );
    const bandHzSpans = Array.from({ length: monitorBandCount }, (_, i) =>
      root.querySelector<HTMLElement>(`.js-lm-bandHz-${i}`),
    );

    const syncBands = () => {
      const mask = analyzeSettingsService.monitorBandSoloMask;
      const bypass = monitorBandSoloBypassActive(mask);
      const edges = sanitizeMonitorBandEdges(
        analyzeSettingsService.monitorBandEdgesHz,
        analyzeSettingsService.sampleRate,
      );
      const activeNames: string[] = [];

      for (let i = 0; i < monitorBandCount; i++) {
        const btn = bandButtons[i];
        if (!btn) {
          continue;
        }
        const lit = !bypass && ((mask >> i) & 1) !== 0;
        btn.classList.toggle("earEqPill--active", lit);
        btn.setAttribute("aria-pressed", lit ? "true" : "false");
        if (lit) {
          activeNames.push(BAND_SHORT_LABELS[i]);
        }
        const hzSpan = bandHzSpans[i];
        if (hzSpan) {
          const text = `${formatEdgeHz(edges[i])}–${formatEdgeHz(edges[i + 1])}`;
          if (hzSpan.textContent !== text) {
            hzSpan.textContent = text;
          }
        }
      }

      if (bandSvgEl) {
        bandSvgEl.innerHTML = buildBandpassSvgMarkup(
          edges,
          mask,
          analyzeSettingsService.sampleRate,
        );
      }
      if (bandReadoutEl) {
        bandReadoutEl.textContent = bypass
          ? "FULL BAND"
          : activeNames.join(" + ");
        bandReadoutEl.classList.toggle("lmBandDeck__readout--active", !bypass);
      }
      resetBandsBtn.classList.toggle("lmBandDeck__reset--dim", bypass);
    };

    setModeActive(analyzeSettingsService.liveMonitoringMode);
    syncBands();

    const wireMode = (sel: string, mode: LiveMonitoringMode) => {
      const btn = root.querySelector(sel) as HTMLButtonElement;
      this._addEventlistener(btn, EventType.CLICK, () => {
        analyzeSettingsService.liveMonitoringMode = mode;
      });
    };
    wireMode(".js-lm-lr", "lr");
    wireMode(".js-lm-swap-mode", "swap");
    wireMode(".js-lm-l", "l");
    wireMode(".js-lm-r", "r");
    wireMode(".js-lm-m", "m");
    wireMode(".js-lm-s", "s");

    this._addEventlistener(resetBandsBtn, EventType.CLICK, () => {
      analyzeSettingsService.resetMonitorBandSolo();
    });

    for (let i = 0; i < monitorBandCount; i++) {
      const btn = root.querySelector(
        `.js-lm-band[data-band="${i}"]`,
      ) as HTMLButtonElement;
      this._addEventlistener(btn, EventType.CLICK, () => {
        analyzeSettingsService.toggleMonitorBandSolo(i);
      });
    }

    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_LIVE_MONITORING_MODE,
      (e: CustomEvent<{ value: LiveMonitoringMode }>) => {
        setModeActive(e.detail.value);
      },
    );
    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_MONITOR_BAND_SOLO_MASK,
      () => syncBands(),
    );
    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_MONITOR_BAND_EDGES,
      () => syncBands(),
    );

    const stereoOnlyButtons = [
      ".js-lm-swap-mode",
      ".js-lm-l",
      ".js-lm-r",
      ".js-lm-m",
      ".js-lm-s",
    ]
      .map(
        (selector) =>
          root.querySelector(`.js-lm-mode${selector}`) as HTMLButtonElement,
      )
      .filter(Boolean);
    const baseTitles = new Map(
      stereoOnlyButtons.map((btn) => [btn, btn.title]),
    );
    const syncSoloAvailability = () => {
      const allowed = analyzeSettingsService.canUseSoloMonitoringModes;
      for (const btn of stereoOnlyButtons) {
        btn.disabled = !allowed;
        const base = baseTitles.get(btn) ?? btn.textContent ?? "";
        btn.title = allowed
          ? base
          : `${base} — unavailable for multichannel sources`;
      }
      root
        .querySelector(".liveMonitoringBar")
        ?.classList.toggle("liveMonitoringBar--soloLocked", !allowed);
    };
    syncSoloAvailability();

    if (foaHost) {
      const routeMount = root.querySelector(
        "[data-foa-route-mount]",
      ) as HTMLElement | null;
      if (routeMount) {
        this._register(new FoaRouteBadgeComponent(routeMount, foaHost));
      }
    }

    if (headphoneEqSettings && onOpenCurveCorrection) {
      const eqStrip = new EqMonitorStripComponent(
        "#eqMonitorStripMount",
        headphoneEqSettings,
        onOpenCurveCorrection,
      );
      this._disposables.push(eqStrip);
    }
  }
}
