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
import {
  PIXEL_ICON_HEADPHONE,
  PIXEL_ICON_SIDE_ARROWS,
  PIXEL_ICON_SPEAKER_WAVES,
  PIXEL_ICON_SWAP,
} from "../../utils/pixelIcons";
import {
  cancelPixelMatrixRipple,
  triggerPixelMatrixRipple,
} from "../../utils/pixelMatrixRipple";

const MODE_LABELS: Record<LiveMonitoringMode, string> = {
  lr: "STEREO L/R",
  swap: "SWAPPED R⇄L",
  l: "SOLO LEFT",
  r: "SOLO RIGHT",
  m: "MID SUM (L+R)",
  s: "SIDE DIFF (L−R)",
};

const BAND_SHORT_LABELS = ["SUB", "LOW", "L-MID", "H-MID", "HIGH"] as const;
const EDGE_MIN_HZ = 10;
const EDGE_GAP_RATIO = 1.08;
const EDGE_MIN_GAP_HZ = 5;
const DECK_PAD_X = 12;
const DECK_TOP_Y = 16;
const DECK_BOT_Y = 56;
const EDGE_HIT_PX = 9;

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

function defaultMonitorEdges(sampleRate: number): readonly number[] {
  return sanitizeMonitorBandEdges(undefined, sampleRate);
}

function edgesMatchDefault(
  edges: readonly number[],
  sampleRate: number,
): boolean {
  const defaults = defaultMonitorEdges(sampleRate);
  if (edges.length !== defaults.length) {
    return false;
  }
  for (let i = 0; i < edges.length; i++) {
    if (Math.abs(edges[i] - defaults[i]) > 1) {
      return false;
    }
  }
  return true;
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
              <svg class="lmStage__svg" viewBox="0 0 340 118" aria-hidden="true">
                <!-- Quantized sweet-spot reticle -->
                <g class="lmStage__reticle">
                  <line x1="170" y1="16" x2="170" y2="108" stroke-dasharray="2 4" />
                  <line x1="68" y1="78" x2="272" y2="78" stroke-dasharray="2 4" />
                  <rect x="148" y="56" width="44" height="44" rx="2" fill="none" stroke-dasharray="2 3" />
                </g>

                <!-- Left monitor beam + Pixelarticons speaker -->
                <g class="lmStage__wave lmStage__wave--l">
                  <line x1="88" y1="30" x2="148" y2="66" stroke-width="1.6" stroke-dasharray="3 3" />
                  <g transform="translate(54, 14) scale(1.08)" fill="currentColor" stroke="none" shape-rendering="crispEdges">
                    ${PIXEL_ICON_SPEAKER_WAVES}
                  </g>
                </g>

                <!-- Right monitor beam + mirrored Pixelarticons speaker -->
                <g class="lmStage__wave lmStage__wave--r">
                  <line x1="252" y1="30" x2="192" y2="66" stroke-width="1.6" stroke-dasharray="3 3" />
                  <g transform="translate(286, 14) scale(-1.08, 1.08)" fill="currentColor" stroke="none" shape-rendering="crispEdges">
                    ${PIXEL_ICON_SPEAKER_WAVES}
                  </g>
                </g>

                <!-- Swap cross-routing bridge (Pixelarticons switch) -->
                <g class="lmStage__wave lmStage__wave--swap">
                  <path d="M 88 20 Q 170 5 252 20" fill="none" stroke-width="1.4" stroke-dasharray="3 3" />
                  <g transform="translate(159, 6) scale(0.92)" fill="currentColor" stroke="none" shape-rendering="crispEdges">
                    ${PIXEL_ICON_SWAP}
                  </g>
                </g>

                <!-- Mid center summing beam (L+R) -->
                <g class="lmStage__wave lmStage__wave--m">
                  <line x1="170" y1="36" x2="170" y2="62" stroke-width="2" />
                  <rect x="167" y="45" width="6" height="6" fill="currentColor" stroke="none" />
                </g>

                <!-- Side lateral dipole arrows (Pixelarticons arrows-horizontal) -->
                <g class="lmStage__wave lmStage__wave--s">
                  <line x1="78" y1="78" x2="144" y2="78" stroke-width="1.5" stroke-dasharray="2 3" />
                  <line x1="196" y1="78" x2="262" y2="78" stroke-width="1.5" stroke-dasharray="2 3" />
                  <g transform="translate(118, 69) scale(0.75)" fill="currentColor" stroke="none" shape-rendering="crispEdges">
                    ${PIXEL_ICON_SIDE_ARROWS}
                  </g>
                  <g transform="translate(204, 69) scale(0.75)" fill="currentColor" stroke="none" shape-rendering="crispEdges">
                    ${PIXEL_ICON_SIDE_ARROWS}
                  </g>
                </g>

                <!-- Center listener glyph (Pixelarticons headphone) -->
                <g class="lmStage__headGlyph" transform="translate(154, 62) scale(1.33)" shape-rendering="crispEdges">
                  ${PIXEL_ICON_HEADPHONE}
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
              <span class="lmBandDeck__title">Bandpass &amp; Crossovers</span>
              <span class="lmBandDeck__readout js-lm-bandReadout">FULL BAND</span>
              <button type="button" class="lmBandDeck__reset js-lm-edges-reset" title="Reset crossover edges to default frequencies" hidden>EDGES</button>
              <button type="button" class="lmBandDeck__reset js-lm-bands-reset" title="Clear band solo (full bandwidth)">RESET</button>
            </div>
            <div class="lmBandDeck__visual js-lm-bandVisual">
              <canvas class="lmBandDeck__canvas js-lm-bandCanvas" width="336" height="74" aria-label="Interactive 5-band bandpass solo and draggable crossover edges"></canvas>
              <span class="lmBandDeck__hint">Drag dividers to tune Hz · Click band to solo</span>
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
    const bandVisualEl = root.querySelector(
      ".js-lm-bandVisual",
    ) as HTMLElement | null;
    const bandCanvas = root.querySelector(
      ".js-lm-bandCanvas",
    ) as HTMLCanvasElement | null;
    const resetBandsBtn = root.querySelector(
      ".js-lm-bands-reset",
    ) as HTMLButtonElement;
    const resetEdgesBtn = root.querySelector(
      ".js-lm-edges-reset",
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

    let dragEdgeIdx = -1;
    let hoverEdgeIdx = -1;
    let cachedCanvasW = 336;
    let cachedCanvasH = 74;

    const nyquistHz = () => {
      const sr = analyzeSettingsService.sampleRate;
      const safeSr = Number.isFinite(sr) && sr > 0 ? sr : 48000;
      return Math.max(22050, Math.min(safeSr / 2, safeSr * 0.496));
    };

    const freqToX = (hz: number, w: number): number => {
      const lo = Math.log10(EDGE_MIN_HZ);
      const hi = Math.log10(nyquistHz());
      const clamped = Math.max(EDGE_MIN_HZ, Math.min(nyquistHz(), hz));
      const plotW = Math.max(1, w - DECK_PAD_X * 2);
      return (
        DECK_PAD_X +
        ((Math.log10(clamped) - lo) / Math.max(1e-6, hi - lo)) * plotW
      );
    };

    const xToFreq = (x: number, w: number): number => {
      const lo = Math.log10(EDGE_MIN_HZ);
      const hi = Math.log10(nyquistHz());
      const plotW = Math.max(1, w - DECK_PAD_X * 2);
      const t = Math.max(0, Math.min(1, (x - DECK_PAD_X) / plotW));
      return Math.pow(10, lo + t * (hi - lo));
    };

    const drawBandCanvas = () => {
      if (!bandCanvas) {
        return;
      }
      const ctx = bandCanvas.getContext("2d");
      if (!ctx) {
        return;
      }
      const cw = bandCanvas.clientWidth;
      const ch = bandCanvas.clientHeight;
      const isBrowserSized = cw > 0 && ch > 0;
      const w = isBrowserSized ? cw : cachedCanvasW;
      const h = isBrowserSized ? ch : cachedCanvasH;
      if (isBrowserSized) {
        cachedCanvasW = cw;
        cachedCanvasH = ch;
      }
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.max(1, Math.round(w * dpr));
      const targetH = Math.max(1, Math.round(h * dpr));
      if (bandCanvas.width !== targetW || bandCanvas.height !== targetH) {
        bandCanvas.width = targetW;
        bandCanvas.height = targetH;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const edges = sanitizeMonitorBandEdges(
        analyzeSettingsService.monitorBandEdgesHz,
        analyzeSettingsService.sampleRate,
      );
      const mask = analyzeSettingsService.monitorBandSoloMask;
      const bypass = monitorBandSoloBypassActive(mask);
      const topY = DECK_TOP_Y;
      const botY = Math.max(topY + 20, Math.min(h - 16, DECK_BOT_Y));

      // Horizontal reference guides
      ctx.strokeStyle = "rgba(215, 232, 222, 0.1)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(DECK_PAD_X, topY + 0.5);
      ctx.lineTo(w - DECK_PAD_X, topY + 0.5);
      ctx.moveTo(DECK_PAD_X, botY + 0.5);
      ctx.lineTo(w - DECK_PAD_X, botY + 0.5);
      ctx.stroke();

      // Five band trapezoids
      for (let i = 0; i < monitorBandCount; i++) {
        const x0 = freqToX(edges[i], w);
        const x1 = freqToX(edges[i + 1], w);
        const span = Math.max(0, x1 - x0);
        const skirt = Math.min(9, span * 0.24);
        const active = !bypass && ((mask >> i) & 1) !== 0;

        ctx.beginPath();
        if (bypass) {
          ctx.moveTo(x0, botY);
          ctx.lineTo(x0 + skirt * 0.45, topY + 5);
          ctx.lineTo(x1 - skirt * 0.45, topY + 5);
          ctx.lineTo(x1, botY);
          ctx.closePath();
          ctx.fillStyle = "rgba(164, 175, 169, 0.09)";
          ctx.fill();
          ctx.strokeStyle = "rgba(180, 196, 188, 0.46)";
          ctx.lineWidth = 1.25;
          ctx.stroke();
        } else if (active) {
          ctx.moveTo(x0, botY);
          ctx.lineTo(x0 + skirt, topY);
          ctx.lineTo(x1 - skirt, topY);
          ctx.lineTo(x1, botY);
          ctx.closePath();
          ctx.fillStyle = "rgba(76, 184, 126, 0.26)";
          ctx.fill();
          ctx.strokeStyle = "#82d9a8";
          ctx.lineWidth = 1.6;
          ctx.stroke();
        } else {
          ctx.moveTo(x0, botY);
          ctx.lineTo(x0 + skirt, botY - 5);
          ctx.lineTo(x1 - skirt, botY - 5);
          ctx.lineTo(x1, botY);
          ctx.closePath();
          ctx.fillStyle = "rgba(124, 134, 128, 0.05)";
          ctx.fill();
          ctx.save();
          ctx.setLineDash([2, 3]);
          ctx.strokeStyle = "rgba(124, 134, 128, 0.3)";
          ctx.lineWidth = 1.1;
          ctx.stroke();
          ctx.restore();
        }

        // Band label inside wide enough bands
        if (span >= 32) {
          ctx.font = '600 8.5px "JetBrains Mono", ui-monospace, monospace';
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = active
            ? "#e9f7ef"
            : bypass
              ? "rgba(204, 214, 208, 0.65)"
              : "rgba(140, 150, 144, 0.42)";
          ctx.fillText(
            BAND_SHORT_LABELS[i],
            (x0 + x1) / 2,
            (topY + botY) / 2 + 2,
          );
        }
      }

      // 6 draggable crossover handles + bottom Hz ticks
      ctx.font = '500 8.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.textBaseline = "top";
      let lastTickRight = -Infinity;
      for (let i = 0; i < edges.length; i++) {
        const x = freqToX(edges[i], w);
        const lit = i === dragEdgeIdx || i === hoverEdgeIdx;

        // Vertical crossover stem
        ctx.save();
        ctx.setLineDash(lit ? [] : [2, 2]);
        ctx.strokeStyle = lit ? "#8fe6b5" : "rgba(190, 210, 198, 0.28)";
        ctx.lineWidth = lit ? 1.5 : 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, topY - 4);
        ctx.lineTo(Math.round(x) + 0.5, botY + 2);
        ctx.stroke();
        ctx.restore();

        // Pixel square handle on top rail
        const size = lit ? 7 : 5;
        const hx = Math.round(x - size / 2);
        const hy = Math.round(topY - 7 - (size - 5) / 2);
        ctx.fillStyle = lit ? "#7dd8a5" : "#0b0e0d";
        ctx.fillRect(hx, hy, size, size);
        ctx.strokeStyle = lit ? "#e9f8ef" : "#5da87f";
        ctx.lineWidth = 1;
        ctx.strokeRect(hx + 0.5, hy + 0.5, size - 1, size - 1);

        // Non-overlapping Hz tick below baseline
        const label = formatEdgeHz(edges[i]);
        const tw = label.length * 5.2;
        const leftBound = x - tw / 2;
        if (lit || leftBound > lastTickRight + 4 || i === edges.length - 1) {
          ctx.fillStyle = lit ? "#e9f8ef" : "rgba(164, 178, 170, 0.72)";
          ctx.textAlign =
            i === 0 ? "left" : i === edges.length - 1 ? "right" : "center";
          ctx.fillText(label, x, botY + 4);
          lastTickRight = x + tw / 2;
        }
      }

      // Active drag/hover floating Hz pill
      const activeIdx = dragEdgeIdx >= 0 ? dragEdgeIdx : hoverEdgeIdx;
      if (activeIdx >= 0 && activeIdx < edges.length) {
        const x = freqToX(edges[activeIdx], w);
        const text = `${Math.round(edges[activeIdx])} Hz`;
        ctx.font = '600 9px "JetBrains Mono", ui-monospace, monospace';
        const pillW = Math.max(44, text.length * 5.8 + 10);
        const pillH = 14;
        const px = Math.max(4, Math.min(w - pillW - 4, x - pillW / 2));
        const py = 1;
        ctx.fillStyle = "rgba(8, 11, 9, 0.94)";
        ctx.fillRect(px, py, pillW, pillH);
        ctx.strokeStyle = "#6cc997";
        ctx.lineWidth = 1;
        ctx.strokeRect(px + 0.5, py + 0.5, pillW - 1, pillH - 1);
        ctx.fillStyle = "#e8f7ee";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(text, px + pillW / 2, py + pillH / 2 + 0.5);
      }
    };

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

      drawBandCanvas();

      if (bandReadoutEl) {
        bandReadoutEl.textContent = bypass
          ? "FULL BAND"
          : activeNames.join(" + ");
        bandReadoutEl.classList.toggle("lmBandDeck__readout--active", !bypass);
      }
      resetBandsBtn.classList.toggle("lmBandDeck__reset--dim", bypass);
      resetEdgesBtn.hidden = edgesMatchDefault(
        edges,
        analyzeSettingsService.sampleRate,
      );
    };

    // Wire interactive crossover dragging & click-to-solo on the bandpass canvas
    if (bandCanvas) {
      const getLocalX = (
        e: PointerEvent | MouseEvent,
      ): { x: number; w: number } => {
        const rect = bandCanvas.getBoundingClientRect();
        const w = rect.width > 0 ? rect.width : cachedCanvasW;
        return { x: e.clientX - rect.left, w };
      };

      const findNearestEdge = (x: number, w: number): number => {
        const edges = sanitizeMonitorBandEdges(
          analyzeSettingsService.monitorBandEdgesHz,
          analyzeSettingsService.sampleRate,
        );
        let best = -1;
        let bestDist = EDGE_HIT_PX;
        for (let i = 0; i < edges.length; i++) {
          const d = Math.abs(x - freqToX(edges[i], w));
          if (d <= bestDist) {
            bestDist = d;
            best = i;
          }
        }
        return best;
      };

      const applyDraggedEdge = (idx: number, x: number, w: number) => {
        const current = sanitizeMonitorBandEdges(
          analyzeSettingsService.monitorBandEdgesHz,
          analyzeSettingsService.sampleRate,
        );
        const nyq = nyquistHz();
        const rawHz = xToFreq(x, w);
        const prevHz =
          idx > 0
            ? Math.max(
                current[idx - 1] * EDGE_GAP_RATIO,
                current[idx - 1] + EDGE_MIN_GAP_HZ,
              )
            : EDGE_MIN_HZ;
        const nextHz =
          idx < current.length - 1
            ? Math.min(
                current[idx + 1] / EDGE_GAP_RATIO,
                current[idx + 1] - EDGE_MIN_GAP_HZ,
              )
            : nyq;
        if (prevHz > nextHz) {
          return;
        }
        const clamped = Math.round(Math.max(prevHz, Math.min(nextHz, rawHz)));
        const next = [...current];
        next[idx] = clamped;
        analyzeSettingsService.monitorBandEdgesHz = sanitizeMonitorBandEdges(
          next,
          analyzeSettingsService.sampleRate,
        );
      };

      this._addEventlistener(bandCanvas, "pointerdown", (e: PointerEvent) => {
        if (e.button !== 0) {
          return;
        }
        const { x, w } = getLocalX(e);
        const hit = findNearestEdge(x, w);
        if (hit >= 0) {
          dragEdgeIdx = hit;
          hoverEdgeIdx = hit;
          if (typeof bandCanvas.setPointerCapture === "function") {
            try {
              bandCanvas.setPointerCapture(e.pointerId);
            } catch {
              // Ignore synthetic events in tests
            }
          }
          drawBandCanvas();
          return;
        }
        // Clicked inside a band region -> toggle solo for that band directly
        const edges = sanitizeMonitorBandEdges(
          analyzeSettingsService.monitorBandEdgesHz,
          analyzeSettingsService.sampleRate,
        );
        const hz = xToFreq(x, w);
        for (let i = 0; i < monitorBandCount; i++) {
          if (hz >= edges[i] && hz <= edges[i + 1]) {
            analyzeSettingsService.toggleMonitorBandSolo(i);
            break;
          }
        }
      });

      this._addEventlistener(bandCanvas, "pointermove", (e: PointerEvent) => {
        const { x, w } = getLocalX(e);
        if (dragEdgeIdx >= 0) {
          applyDraggedEdge(dragEdgeIdx, x, w);
          return;
        }
        const nextHover = findNearestEdge(x, w);
        if (nextHover !== hoverEdgeIdx) {
          hoverEdgeIdx = nextHover;
          bandCanvas.style.cursor = nextHover >= 0 ? "ew-resize" : "pointer";
          drawBandCanvas();
        }
      });

      const endDrag = (e: PointerEvent) => {
        if (dragEdgeIdx >= 0) {
          dragEdgeIdx = -1;
          if (typeof bandCanvas.releasePointerCapture === "function") {
            try {
              bandCanvas.releasePointerCapture(e.pointerId);
            } catch {
              // Ignore synthetic events in tests
            }
          }
          const rect = bandCanvas.getBoundingClientRect();
          const inside =
            e.type !== "pointercancel" &&
            rect.width > 0 &&
            e.clientX >= rect.left &&
            e.clientX <= rect.right &&
            e.clientY >= rect.top &&
            e.clientY <= rect.bottom;
          hoverEdgeIdx = inside
            ? findNearestEdge(e.clientX - rect.left, rect.width)
            : -1;
          bandCanvas.style.cursor = hoverEdgeIdx >= 0 ? "ew-resize" : "pointer";
          drawBandCanvas();
        }
      };
      this._addEventlistener(bandCanvas, "pointerup", endDrag);
      this._addEventlistener(bandCanvas, "pointercancel", endDrag);
      this._addEventlistener(bandCanvas, "pointerleave", () => {
        if (dragEdgeIdx < 0 && hoverEdgeIdx >= 0) {
          hoverEdgeIdx = -1;
          bandCanvas.style.cursor = "pointer";
          drawBandCanvas();
        }
      });

      this._register({
        dispose: () => cancelPixelMatrixRipple(bandVisualEl),
      });

      if (typeof ResizeObserver !== "undefined") {
        const ro = new ResizeObserver(() => drawBandCanvas());
        ro.observe(bandCanvas);
        this._register({ dispose: () => ro.disconnect() });
      }
    }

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
      triggerPixelMatrixRipple(bandVisualEl, {
        direction: "inward",
        durationMs: 220,
      });
    });

    this._addEventlistener(resetEdgesBtn, EventType.CLICK, () => {
      analyzeSettingsService.monitorBandEdgesHz = [
        ...defaultMonitorEdges(analyzeSettingsService.sampleRate),
      ];
      triggerPixelMatrixRipple(bandVisualEl, {
        direction: "outward",
        durationMs: 240,
      });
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
        ?.classList.toggle("liveMonitoringBar--multichannel", !allowed);
    };
    syncSoloAvailability();

    if (headphoneEqSettings && onOpenCurveCorrection) {
      this._register(
        new EqMonitorStripComponent(
          `${rootSelector} #eqMonitorStripMount`,
          headphoneEqSettings,
          onOpenCurveCorrection,
        ),
      );
    }

    const foaMount = root.querySelector<HTMLElement>("[data-foa-route-mount]");
    if (foaHost && foaMount) {
      this._register(new FoaRouteBadgeComponent(foaMount, foaHost));
    }
  }
}
