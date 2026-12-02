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
import { PIXEL_ICON_REVERSE_LR, pixelIconSvg } from "../../utils/pixelIcons";
import {
  cancelPixelMatrixRipple,
  triggerPixelMatrixRipple,
} from "../../utils/pixelMatrixRipple";
import { getActiveUiTheme, UI_THEME_CHANGE_EVENT } from "../../utils/uiTheme";
import {
  LIVE_SPECTRUM_COLUMNS,
  type LiveMonitoringEnvelopeSource,
} from "../../utils/liveEnvelopeSource";

const MODE_LABELS: Record<LiveMonitoringMode, string> = {
  lr: "STEREO",
  swap: "SWAPPED",
  l: "LEFT",
  r: "RIGHT",
  m: "MID",
  s: "SIDE",
};

const BAND_SHORT_LABELS = ["SUB", "LOW", "L-MID", "H-MID", "HIGH"] as const;
const EDGE_LABELS = [
  "Sub low edge",
  "Sub to Low crossover",
  "Low to Low Mid crossover",
  "Low Mid to High Mid crossover",
  "High Mid to High crossover",
  "High upper edge",
] as const;
const EDGE_MIN_HZ = 10;
const EDGE_GAP_RATIO = 1.08;
const EDGE_MIN_GAP_HZ = 5;
const DECK_PAD_X = 12;
const DECK_TOP_Y = 26;
const DECK_BOT_Y = 86;
const EDGE_HIT_PX = 9;
const ANIM_DURATION_MS = 170;
const MID_HALF_DEG = 18;
const SIDE_MIN_DEG = 56;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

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
    if (Math.abs(edges[i] - defaults[i]) > 1e-6) {
      return false;
    }
  }
  return true;
}

function drawRoundedCell(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

/**
 * Computes normalized activation [0..1] for a polar pixel at angle `deg`
 * (-90 = far left, 0 = straight ahead, +90 = far right) under a given mode.
 */
function polarCellActivation(deg: number, mode: LiveMonitoringMode): number {
  const absDeg = Math.abs(deg);
  switch (mode) {
    case "lr":
    case "swap":
      return 1;
    case "m":
      return absDeg <= MID_HALF_DEG ? 1 : 0;
    case "s":
      return absDeg >= SIDE_MIN_DEG ? 1 : 0;
    case "l":
      return deg <= -8 ? 1 : 0;
    case "r":
      return deg >= 8 ? 1 : 0;
    default:
      return 1;
  }
}

function polarGeometry(
  w: number,
  h: number,
): {
  cx: number;
  cy: number;
  maxR: number;
  minR: number;
} {
  const cx = w / 2;
  const cy = h - 12;
  const maxR = Math.max(44, Math.min(w / 2 - 18, cy - 12));
  const minR = Math.min(20, maxR * 0.2);
  return { cx, cy, maxR, minR };
}

/**
 * Maps a pointer position on the 180° polar semicircle to its intuitive spatial
 * monitoring zone:
 *  - Bottom-center hub (dist < minR) → full stereo ("lr")
 *  - Narrow top-center beam (|deg| <= MID_HALF_DEG) → Mid ("m")
 *  - Outer lateral wings (|deg| >= SIDE_MIN_DEG) → Side ("s")
 *  - Left / Right quadrants → Solo Left ("l") / Solo Right ("r")
 */
function hitPolarZone(
  x: number,
  y: number,
  w: number,
  h: number,
): LiveMonitoringMode | null {
  const { cx, cy, maxR, minR } = polarGeometry(w, h);
  const dx = x - cx;
  const dy = cy - y; // positive upward
  if (dy < -10) {
    return null;
  }
  const dist = Math.hypot(dx, Math.max(0, dy));
  if (dist > maxR + 10) {
    return null;
  }
  if (dist < minR) {
    return "lr";
  }
  const deg = (Math.atan2(dx, Math.max(0.001, dy)) * 180) / Math.PI;
  const absDeg = Math.abs(deg);
  if (absDeg <= MID_HALF_DEG) {
    return "m";
  }
  if (absDeg >= SIDE_MIN_DEG) {
    return "s";
  }
  return deg < 0 ? "l" : "r";
}

function directionalEnvelope(
  deg: number,
  mode: LiveMonitoringMode,
  envL: number,
  envR: number,
): number {
  switch (mode) {
    case "m":
      return (envL + envR) * 0.5;
    case "s":
      return Math.max(envL, envR);
    case "l":
      return envL;
    case "r":
      return envR;
    case "swap": {
      const u = Math.max(0, Math.min(1, (deg + 90) / 180));
      return envR * (1 - u) + envL * u;
    }
    case "lr":
    default: {
      const u = Math.max(0, Math.min(1, (deg + 90) / 180));
      return envL * (1 - u) + envR * u;
    }
  }
}

function sampleSpectrumAtNorm(bins: Float32Array, u: number): number {
  const n = bins.length;
  if (n === 0) {
    return 0;
  }
  const clamped = Math.max(0, Math.min(1, u));
  const pos = Math.max(0, Math.min(n - 1, clamped * n - 0.5));
  const i0 = Math.floor(pos);
  const i1 = Math.min(n - 1, i0 + 1);
  const frac = pos - i0;
  return bins[i0] * (1 - frac) + bins[i1] * frac;
}

export default class LiveMonitoringBarComponent extends Component {
  private _setEnvelopeActive: (active: boolean) => void = () => undefined;

  constructor(
    rootSelector: string,
    analyzeSettingsService: AnalyzeSettingsService,
    headphoneEqSettings?: HeadphoneEqSettingsService,
    onOpenCurveCorrection?: () => void,
    /** Playback host that owns the FOA monitor; omit for comparison/SDK. */
    foaHost?: FoaRouteBadgeHost,
    /** Optional playback volume envelope & live spectrum source. */
    envelopeSource?: LiveMonitoringEnvelopeSource,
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
              <span class="lmStage__readout js-lm-modeReadout">STEREO</span>
            </div>
            <div class="lmStage__polarWrap js-lm-polarWrap">
              <canvas class="lmStage__polarCanvas js-lm-polarCanvas" width="340" height="156" aria-label="Interactive polar stereo monitoring stage"></canvas>

              <button
                type="button"
                class="lmStage__swapBtn js-lm-mode js-lm-swap-mode"
                title="Reverse Left / Right channels"
                aria-label="Reverse Left and Right channels"
                aria-pressed="false"
              >
                ${pixelIconSvg(PIXEL_ICON_REVERSE_LR, "lmStage__swapIcon", 16)}
              </button>
            </div>
            <!-- Accessible semantic mode buttons mirroring polar canvas zones -->
            <div class="lmStage__srControls">
              <button type="button" class="lmStage__srBtn js-lm-mode js-lm-lr" title="Stereo">LR</button>
              <button type="button" class="lmStage__srBtn js-lm-mode js-lm-l" title="Solo L">L</button>
              <button type="button" class="lmStage__srBtn js-lm-mode js-lm-r" title="Solo R">R</button>
              <button type="button" class="lmStage__srBtn js-lm-mode js-lm-m" title="Mid (L+R)">M</button>
              <button type="button" class="lmStage__srBtn js-lm-mode js-lm-s" title="Side (L−R)">S</button>
            </div>
          </div>

          <div class="lmBandDeck">
            <div class="lmBandDeck__head">
              <span class="lmBandDeck__title">Bandpass &amp; Crossovers</span>
              <span class="lmBandDeck__readout js-lm-bandReadout">FULL</span>
              <button type="button" class="lmBandDeck__reset js-lm-edges-reset" title="Reset crossover edges" hidden>EDGES</button>
              <button type="button" class="lmBandDeck__reset js-lm-bands-reset" title="Restore full bandwidth">RESET</button>
            </div>
            <div class="lmBandDeck__visual js-lm-bandVisual">
              <canvas class="lmBandDeck__canvas js-lm-bandCanvas" width="340" height="108" aria-label="Interactive 5-band solo and draggable crossovers"></canvas>
            </div>
            <div class="lmBandDeck__edges" role="group" aria-label="Crossover frequencies in Hz">
              ${EDGE_LABELS.map(
                (label, i) =>
                  `<label class="lmBandDeck__edge"><span aria-hidden="true">${i + 1}</span><input class="lmBandDeck__edgeInput js-lm-edge" type="number" step="any" aria-label="${label} (Hz)"></label>`,
              ).join("")}
            </div>
            <!-- Accessible semantic band controls synchronized with canvas -->
            <div class="lmBandDeck__srControls" role="group" aria-label="Monitor band solo">${BAND_SHORT_LABELS.map(
              (label, i) =>
                `<button type="button" class="lmBand__srBtn js-lm-band" data-band="${i}" title="Band ${i + 1}: ${label}">${label}</button>`,
            ).join("")}</div>
          </div>
        </div>
        <div id="eqMonitorStripMount" class="liveMonitoringBar__eqStrip"></div>
      </div>`;

    const stageEl = root.querySelector(".lmStage") as HTMLElement | null;
    const polarWrapEl = root.querySelector(
      ".js-lm-polarWrap",
    ) as HTMLElement | null;
    const polarCanvas = root.querySelector(
      ".js-lm-polarCanvas",
    ) as HTMLCanvasElement | null;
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

    const modeButtons = Array.from(
      root.querySelectorAll<HTMLButtonElement>(".js-lm-mode"),
    );
    const modeButtonMap: Record<LiveMonitoringMode, HTMLButtonElement | null> =
      {
        lr: root.querySelector(".js-lm-lr"),
        swap: root.querySelector(".js-lm-swap-mode"),
        l: root.querySelector(".js-lm-l"),
        r: root.querySelector(".js-lm-r"),
        m: root.querySelector(".js-lm-m"),
        s: root.querySelector(".js-lm-s"),
      };
    const bandButtons = Array.from({ length: monitorBandCount }, (_, i) =>
      root.querySelector<HTMLButtonElement>(`.js-lm-band[data-band="${i}"]`),
    );

    const edgeInputs = Array.from(
      root.querySelectorAll<HTMLInputElement>(".js-lm-edge"),
    );

    // ── Instrument 1: Polar Pixel-Matrix Stereo Field + Radial Envelope Pulse ─
    let polarW = 340;
    let polarH = 156;
    let currentMode: LiveMonitoringMode =
      analyzeSettingsService.liveMonitoringMode;
    let fromMode: LiveMonitoringMode = currentMode;
    let hoverPolarZone: LiveMonitoringMode | null = null;
    let hoverSwapBtn = false;
    let polarAnimStart = 0;
    let polarAnimT = 1;
    let polarRaf = 0;

    // Unified live playback envelope + spectrum animation state (single rAF)
    let envActive = false;
    let envRaf = 0;
    let envLastMs = 0;
    let envSmoothL = 0;
    let envSmoothR = 0;
    let envBlend = 0; // 0 = resting silhouette, 1 = live playback animation
    const specSmooth = new Float32Array(LIVE_SPECTRUM_COLUMNS);
    let specMaxHz = 23808;
    let hasLiveSpectrum = false;

    const syncModeReadout = () => {
      if (!modeReadoutEl) {
        return;
      }
      const locked = !analyzeSettingsService.canUseSoloMonitoringModes;
      if (!locked && hoverSwapBtn) {
        modeReadoutEl.textContent =
          currentMode === "swap" ? "STEREO" : "REVERSE";
        modeReadoutEl.classList.add("lmStage__readout--preview");
        return;
      }
      if (!locked && hoverPolarZone !== null) {
        modeReadoutEl.textContent = MODE_LABELS[hoverPolarZone] ?? "STEREO";
        modeReadoutEl.classList.toggle(
          "lmStage__readout--preview",
          hoverPolarZone !== currentMode,
        );
        return;
      }
      modeReadoutEl.textContent = MODE_LABELS[currentMode] ?? "STEREO";
      modeReadoutEl.classList.remove("lmStage__readout--preview");
    };

    const stopPolarAnim = () => {
      if (polarRaf !== 0) {
        cancelAnimationFrame(polarRaf);
        polarRaf = 0;
      }
    };

    const stopEnvLoop = () => {
      if (envRaf !== 0) {
        cancelAnimationFrame(envRaf);
        envRaf = 0;
      }
    };

    const drawPolarStage = () => {
      if (!polarCanvas) {
        return;
      }
      const ctx = polarCanvas.getContext("2d");
      if (!ctx) {
        return;
      }
      const cw = polarCanvas.clientWidth;
      const ch = polarCanvas.clientHeight;
      if (cw > 0 && ch > 0) {
        polarW = cw;
        polarH = ch;
      }
      const w = polarW;
      const h = polarH;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pw = Math.max(1, Math.round(w * dpr));
      const ph = Math.max(1, Math.round(h * dpr));
      if (polarCanvas.width !== pw || polarCanvas.height !== ph) {
        polarCanvas.width = pw;
        polarCanvas.height = ph;
      }

      const theme = getActiveUiTheme();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const { cx, cy, maxR, minR } = polarGeometry(w, h);
      const locked = !analyzeSettingsService.canUseSoloMonitoringModes;

      // Subtle polar coordinate rings + baseline
      ctx.strokeStyle = `rgba(${theme.dotTintRgb}, 0.13)`;
      ctx.lineWidth = 1;
      for (const frac of [0.54, 1.0]) {
        ctx.beginPath();
        ctx.arc(cx, cy, maxR * frac, Math.PI, Math.PI * 2);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(cx - maxR - 4, cy + 0.5);
      ctx.lineTo(cx + maxR + 4, cy + 0.5);
      ctx.stroke();

      // Subtle sector angle guide hairlines
      ctx.save();
      ctx.setLineDash([2, 4]);
      ctx.strokeStyle = `rgba(${theme.dotTintRgb}, 0.14)`;
      for (const deg of [
        -SIDE_MIN_DEG,
        -MID_HALF_DEG,
        MID_HALF_DEG,
        SIDE_MIN_DEG,
      ]) {
        const rad = ((deg - 90) * Math.PI) / 180;
        ctx.beginPath();
        ctx.moveTo(
          cx + Math.cos(rad) * (minR + 2),
          cy + Math.sin(rad) * (minR + 2),
        );
        ctx.lineTo(cx + Math.cos(rad) * maxR, cy + Math.sin(rad) * maxR);
        ctx.stroke();
      }
      ctx.restore();

      // Symmetric centered chunky rounded-pixel polar dot matrix inside 180° semicircle
      // Zero text around the arc — status & hover preview live cleanly in the header readout.
      const pitch = 9;
      const cellSz = 6;
      const cornerR = 1.7;
      const t = polarAnimT;
      const fullModeHover =
        !locked &&
        hoverPolarZone !== null &&
        hoverPolarZone !== "lr" &&
        (currentMode === "lr" || currentMode === "swap");

      const dimCells: number[] = [];
      const softSectorCells: number[] = [];
      const hoverCells: number[] = [];
      const midLitCells: number[] = [];
      const brightLitCells: number[] = [];

      const halfCols = Math.floor(maxR / pitch);
      const maxRows = Math.floor(maxR / pitch);
      for (let r = 1; r <= maxRows; r++) {
        const dy = r * pitch - 3;
        const py = cy - dy;
        for (let c = -halfCols; c <= halfCols; c++) {
          const dx = c * pitch;
          const px = cx + dx;
          const dist = Math.hypot(dx, dy);
          if (dist < minR || dist > maxR - 2) {
            continue;
          }
          const deg = (Math.atan2(dx, Math.max(0.001, dy)) * 180) / Math.PI;
          const aFrom = polarCellActivation(deg, fromMode);
          const aTo = polarCellActivation(deg, currentMode);
          const active = aFrom + (aTo - aFrom) * t;
          const isHoverPreview =
            !locked &&
            hoverPolarZone !== null &&
            hoverPolarZone !== currentMode &&
            polarCellActivation(deg, hoverPolarZone) > 0.5;

          const rx = Math.round(px - cellSz / 2);
          const ry = Math.round(py - cellSz / 2);
          const rNorm = (dist - minR) / Math.max(1, maxR - minR);

          if (active >= 0.72) {
            if (fullModeHover) {
              if (isHoverPreview) {
                brightLitCells.push(rx, ry);
              } else {
                hoverCells.push(rx, ry);
              }
            } else if (envBlend > 0.02) {
              const envVal = directionalEnvelope(
                deg,
                currentMode,
                envSmoothL,
                envSmoothR,
              );
              const reach =
                (1 - envBlend) * 1 + envBlend * (0.26 + 0.74 * envVal);
              if (rNorm <= reach) {
                const nearWavefront =
                  rNorm >= Math.max(0, reach - 0.18) || rNorm < 0.2;
                if (nearWavefront) {
                  brightLitCells.push(rx, ry);
                } else {
                  midLitCells.push(rx, ry);
                }
              } else {
                softSectorCells.push(rx, ry);
              }
            } else {
              const isBright =
                currentMode === "m" ||
                currentMode === "s" ||
                rNorm > 0.68 ||
                rNorm < 0.24;
              if (isBright) {
                brightLitCells.push(rx, ry);
              } else {
                midLitCells.push(rx, ry);
              }
            }
          } else if (active > 0.2 || isHoverPreview) {
            hoverCells.push(rx, ry);
          } else {
            dimCells.push(rx, ry);
          }
        }
      }

      const fillBucket = (
        coords: number[],
        style: string,
        sz: number,
        rad: number,
        inset = 0,
      ) => {
        if (coords.length === 0) {
          return;
        }
        ctx.beginPath();
        for (let i = 0; i < coords.length; i += 2) {
          drawRoundedCell(
            ctx,
            coords[i] + inset,
            coords[i + 1] + inset,
            sz,
            sz,
            rad,
          );
        }
        ctx.fillStyle = style;
        ctx.fill();
      };

      fillBucket(
        dimCells,
        `rgba(${theme.dotTintRgb}, 0.12)`,
        cellSz - 1,
        1.4,
        0.5,
      );
      fillBucket(
        softSectorCells,
        `rgba(${theme.accentRgb}, 0.24)`,
        cellSz - 0.4,
        1.5,
        0.2,
      );
      fillBucket(hoverCells, `rgba(${theme.accentRgb}, 0.42)`, cellSz, cornerR);
      fillBucket(
        midLitCells,
        `rgba(${theme.accentRgb}, 0.74)`,
        cellSz,
        cornerR,
      );
      fillBucket(brightLitCells, theme.accentBright, cellSz, cornerR);

      // Crossing bidirectional reverse arc when in SWAPPED mode
      if (currentMode === "swap") {
        ctx.save();
        ctx.strokeStyle = `rgba(${theme.accentGlowRgb}, 0.86)`;
        ctx.lineWidth = 1.6;
        ctx.setLineDash([4, 3]);
        const leftX = cx - maxR * 0.76;
        const rightX = cx + maxR * 0.76;
        const baseY = cy - 8;
        ctx.beginPath();
        ctx.moveTo(leftX, baseY);
        ctx.quadraticCurveTo(cx, cy - maxR * 0.94, rightX, baseY);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = theme.accentBright;
        ctx.beginPath();
        ctx.moveTo(leftX - 2, baseY + 1);
        ctx.lineTo(leftX + 5, baseY - 2);
        ctx.lineTo(leftX + 1, baseY - 6);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(rightX + 2, baseY + 1);
        ctx.lineTo(rightX - 5, baseY - 2);
        ctx.lineTo(rightX - 1, baseY - 6);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // Bottom-center listener pivot hub (click to restore full stereo LR)
      const hubHovered = !locked && hoverPolarZone === "lr";
      const hubLit =
        currentMode === "lr" || currentMode === "swap" || hubHovered;
      ctx.beginPath();
      ctx.arc(cx, cy, 11, Math.PI, Math.PI * 2);
      ctx.closePath();
      ctx.fillStyle = "#080909";
      ctx.fill();
      ctx.strokeStyle = hubLit
        ? theme.accentBright
        : `rgba(${theme.dotTintRgb}, 0.36)`;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = hubLit
        ? theme.accentBright
        : `rgba(${theme.dotTintRgb}, 0.52)`;
      ctx.fillRect(Math.round(cx - 2), Math.round(cy - 6), 4, 4);
    };

    const animatePolarTo = (nextMode: LiveMonitoringMode) => {
      if (nextMode === currentMode) {
        drawPolarStage();
        return;
      }
      fromMode = currentMode;
      currentMode = nextMode;
      if (
        prefersReducedMotion() ||
        !polarCanvas ||
        polarCanvas.clientWidth <= 0
      ) {
        stopPolarAnim();
        polarAnimT = 1;
        drawPolarStage();
        return;
      }
      stopPolarAnim();
      polarAnimStart = performance.now();
      polarAnimT = 0;
      const tick = (nowMs: number) => {
        if (!polarCanvas.isConnected) {
          polarRaf = 0;
          return;
        }
        const raw = Math.min(
          1,
          Math.max(0, (nowMs - polarAnimStart) / ANIM_DURATION_MS),
        );
        polarAnimT = 1 - Math.pow(1 - raw, 3);
        if (envRaf === 0) {
          drawPolarStage();
        }
        if (raw < 1) {
          polarRaf = requestAnimationFrame(tick);
        } else {
          polarRaf = 0;
          fromMode = currentMode;
          polarAnimT = 1;
          if (envRaf === 0) {
            drawPolarStage();
          }
        }
      };
      polarRaf = requestAnimationFrame(tick);
    };

    const setModeActive = (mode: LiveMonitoringMode) => {
      for (const b of modeButtons) {
        b.classList.remove("earEqPill--active");
        b.setAttribute("aria-pressed", "false");
      }
      const activeBtn = modeButtonMap[mode];
      activeBtn?.classList.add("earEqPill--active");
      activeBtn?.setAttribute("aria-pressed", "true");
      if (stageEl) {
        stageEl.dataset.activeMode = mode;
      }
      animatePolarTo(mode);
      syncModeReadout();
    };

    if (polarCanvas) {
      const getLocal = (e: PointerEvent | MouseEvent) => {
        const r = polarCanvas.getBoundingClientRect();
        const w = r.width > 0 ? r.width : polarW;
        const h = r.height > 0 ? r.height : polarH;
        return { x: e.clientX - r.left, y: e.clientY - r.top, w, h };
      };

      this._addEventlistener(polarCanvas, "pointermove", (e: PointerEvent) => {
        if (!analyzeSettingsService.canUseSoloMonitoringModes) {
          if (hoverPolarZone !== null) {
            hoverPolarZone = null;
            polarCanvas.style.cursor = "";
            syncModeReadout();
            drawPolarStage();
          }
          return;
        }
        const { x, y, w, h } = getLocal(e);
        const zone = hitPolarZone(x, y, w, h);
        if (zone !== hoverPolarZone) {
          hoverPolarZone = zone;
          polarCanvas.style.cursor = zone ? "pointer" : "";
          syncModeReadout();
          drawPolarStage();
        }
      });

      this._addEventlistener(polarCanvas, "pointerleave", () => {
        if (hoverPolarZone !== null) {
          hoverPolarZone = null;
          polarCanvas.style.cursor = "";
          syncModeReadout();
          drawPolarStage();
        }
      });

      this._addEventlistener(polarCanvas, "pointerdown", (e: PointerEvent) => {
        if (
          e.button !== 0 ||
          !analyzeSettingsService.canUseSoloMonitoringModes
        ) {
          return;
        }
        const { x, y, w, h } = getLocal(e);
        const zone = hitPolarZone(x, y, w, h);
        if (!zone) {
          return;
        }
        const next: LiveMonitoringMode =
          zone === "lr"
            ? "lr"
            : analyzeSettingsService.liveMonitoringMode === zone
              ? "lr"
              : zone;
        analyzeSettingsService.liveMonitoringMode = next;
      });

      if (typeof ResizeObserver !== "undefined") {
        const ro = new ResizeObserver(() => {
          if (polarCanvas.clientWidth > 0 && polarCanvas.clientHeight > 0) {
            drawPolarStage();
          }
        });
        ro.observe(polarCanvas);
        this._register({ dispose: () => ro.disconnect() });
      }
      this._register({
        dispose: () => {
          stopPolarAnim();
          stopEnvLoop();
          envelopeSource?.reset?.();
          cancelPixelMatrixRipple(polarWrapEl);
        },
      });
    }

    // ── Instrument 2: Direct-Manipulation Bandpass & Live Spectrum Matrix ────
    let dragEdgeIdx = -1;
    let hoverEdgeIdx = -1;
    let hoverBandIdx = -1;
    let cachedCanvasW = 340;
    let cachedCanvasH = 108;
    const bandAnim = new Float32Array(monitorBandCount).fill(1);
    const bandTarget = new Float32Array(monitorBandCount).fill(1);
    let bandRaf = 0;

    const stopBandAnim = () => {
      if (bandRaf !== 0) {
        cancelAnimationFrame(bandRaf);
        bandRaf = 0;
      }
    };

    const syncBandReadout = () => {
      if (!bandReadoutEl) {
        return;
      }
      const mask = analyzeSettingsService.monitorBandSoloMask;
      const bypass = monitorBandSoloBypassActive(mask);
      if (hoverBandIdx >= 0 && hoverBandIdx < monitorBandCount) {
        bandReadoutEl.textContent = BAND_SHORT_LABELS[hoverBandIdx];
        bandReadoutEl.classList.add("lmBandDeck__readout--preview");
        bandReadoutEl.classList.toggle("lmBandDeck__readout--active", !bypass);
        return;
      }
      const activeNames: string[] = [];
      if (!bypass) {
        for (let i = 0; i < monitorBandCount; i++) {
          if (((mask >> i) & 1) !== 0) {
            activeNames.push(BAND_SHORT_LABELS[i]);
          }
        }
      }
      bandReadoutEl.textContent = bypass ? "FULL" : activeNames.join(" + ");
      bandReadoutEl.classList.remove("lmBandDeck__readout--preview");
      bandReadoutEl.classList.toggle("lmBandDeck__readout--active", !bypass);
    };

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
      if (cw > 0 && ch > 0) {
        cachedCanvasW = cw;
        cachedCanvasH = ch;
      }
      const w = cachedCanvasW;
      const h = cachedCanvasH;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.max(1, Math.round(w * dpr));
      const targetH = Math.max(1, Math.round(h * dpr));
      if (bandCanvas.width !== targetW || bandCanvas.height !== targetH) {
        bandCanvas.width = targetW;
        bandCanvas.height = targetH;
      }

      const theme = getActiveUiTheme();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const edges = sanitizeMonitorBandEdges(
        analyzeSettingsService.monitorBandEdgesHz,
        analyzeSettingsService.sampleRate,
      );
      const topY = DECK_TOP_Y;
      const botY = Math.max(topY + 38, Math.min(h - 21, DECK_BOT_Y));
      const bandH = botY - topY;
      const specLogMin = Math.log10(EDGE_MIN_HZ);
      const specLogSpan = Math.max(
        1e-6,
        Math.log10(Math.max(EDGE_MIN_HZ * 2, specMaxHz)) - specLogMin,
      );

      // Solid dark footer strip behind bottom Hz ticks
      ctx.fillStyle = theme.canvas.bg;
      ctx.fillRect(0, botY + 1, w, h - (botY + 1));

      // Subtle reference baseline
      ctx.strokeStyle = `rgba(${theme.dotTintRgb}, 0.16)`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(DECK_PAD_X, botY + 0.5);
      ctx.lineTo(w - DECK_PAD_X, botY + 0.5);
      ctx.stroke();

      // Five sculptural rounded-pixel filter bands (ZERO text inside trapezoids)
      // During playback, live log-spectrum from Live Spec analysers dances directly inside active bands.
      const cellPitch = 7;
      const cellSize = 4.5;
      const liveSpecActive = hasLiveSpectrum && envBlend > 0.02;

      for (let i = 0; i < monitorBandCount; i++) {
        const x0 = freqToX(edges[i], w);
        const x1 = freqToX(edges[i + 1], w);
        const span = Math.max(0, x1 - x0);
        const skirt = Math.min(9, span * 0.22);
        const litAmt = bandAnim[i];
        const isHovered =
          hoverBandIdx === i && hoverEdgeIdx < 0 && dragEdgeIdx < 0;

        const curTopY = botY - Math.max(8, bandH * (0.14 + 0.86 * litAmt));
        const curH = Math.max(1, botY - curTopY);

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(x0 + 1, botY);
        ctx.lineTo(x0 + skirt, curTopY);
        ctx.lineTo(x1 - skirt, curTopY);
        ctx.lineTo(x1 - 1, botY);
        ctx.closePath();

        const fillAlpha = liveSpecActive
          ? 0.02 + litAmt * (isHovered ? 0.14 : 0.07)
          : 0.03 + litAmt * (isHovered ? 0.2 : 0.13);
        ctx.fillStyle = `rgba(${theme.accentRgb}, ${fillAlpha.toFixed(3)})`;
        ctx.fill();

        // Clip rounded pixel-matrix cells cleanly inside the filter trapezoid
        ctx.clip();
        const startGx = Math.ceil((x0 + 2) / cellPitch) * cellPitch;

        if (liveSpecActive && litAmt > 0.08) {
          const softCells: number[] = [];
          const midCells: number[] = [];
          const brightCells: number[] = [];

          for (let gx = startGx; gx <= x1 - 3; gx += cellPitch) {
            const hz = xToFreq(gx, w);
            const specVal =
              hz > specMaxHz
                ? 0
                : sampleSpectrumAtNorm(
                    specSmooth,
                    (Math.log10(Math.max(EDGE_MIN_HZ, hz)) - specLogMin) /
                      specLogSpan,
                  );
            const colReach =
              (1 - envBlend) * 1 + envBlend * (0.14 + 0.86 * specVal);
            for (let gy = botY - 5; gy >= curTopY; gy -= cellPitch) {
              const rowFrac = (botY - gy) / curH;
              const rx = gx - cellSize / 2;
              const ry = gy - cellSize / 2;
              if (rowFrac <= colReach) {
                if (rowFrac >= colReach - 0.24) {
                  brightCells.push(rx, ry);
                } else {
                  midCells.push(rx, ry);
                }
              } else {
                softCells.push(rx, ry);
              }
            }
          }

          const fillBandBucket = (coords: number[], style: string) => {
            if (coords.length === 0) {
              return;
            }
            ctx.beginPath();
            for (let k = 0; k < coords.length; k += 2) {
              drawRoundedCell(
                ctx,
                coords[k],
                coords[k + 1],
                cellSize,
                cellSize,
                1.2,
              );
            }
            ctx.fillStyle = style;
            ctx.fill();
          };

          fillBandBucket(
            softCells,
            `rgba(${theme.accentRgb}, ${(0.16 * litAmt).toFixed(3)})`,
          );
          fillBandBucket(
            midCells,
            `rgba(${theme.accentRgb}, ${((isHovered ? 0.78 : 0.64) * litAmt).toFixed(3)})`,
          );
          fillBandBucket(
            brightCells,
            `rgba(${theme.accentGlowRgb}, ${Math.min(1, 0.2 + 0.8 * litAmt).toFixed(3)})`,
          );
        } else {
          ctx.beginPath();
          for (let gx = startGx; gx <= x1 - 3; gx += cellPitch) {
            for (let gy = botY - 5; gy >= curTopY; gy -= cellPitch) {
              drawRoundedCell(
                ctx,
                gx - cellSize / 2,
                gy - cellSize / 2,
                cellSize,
                cellSize,
                1.2,
              );
            }
          }
          const dotAlpha = 0.09 + litAmt * (isHovered ? 0.48 : 0.36);
          ctx.fillStyle = `rgba(${theme.accentGlowRgb}, ${dotAlpha.toFixed(3)})`;
          ctx.fill();
        }
        ctx.restore();

        // Crisp luminous top crest + filter skirts
        ctx.beginPath();
        ctx.moveTo(x0 + 1, botY);
        ctx.lineTo(x0 + skirt, curTopY);
        ctx.lineTo(x1 - skirt, curTopY);
        ctx.lineTo(x1 - 1, botY);
        if (litAmt > 0.35) {
          ctx.strokeStyle = isHovered
            ? theme.accentBright
            : `rgba(${theme.accentGlowRgb}, ${(0.46 + 0.48 * litAmt).toFixed(2)})`;
          ctx.lineWidth = isHovered ? 1.8 : 1.5;
          ctx.stroke();
        } else {
          ctx.save();
          ctx.setLineDash([2, 3]);
          ctx.strokeStyle = isHovered
            ? `rgba(${theme.accentGlowRgb}, 0.65)`
            : `rgba(${theme.dotTintRgb}, 0.28)`;
          ctx.lineWidth = 1.1;
          ctx.stroke();
          ctx.restore();
        }
      }

      // 6 draggable crossover dividers + animated handles
      for (let i = 0; i < edges.length; i++) {
        const x = freqToX(edges[i], w);
        const lit = i === dragEdgeIdx || i === hoverEdgeIdx;

        ctx.save();
        ctx.setLineDash(lit ? [] : [2, 3]);
        ctx.strokeStyle = lit
          ? theme.accentBright
          : `rgba(${theme.dotTintRgb}, 0.24)`;
        ctx.lineWidth = lit ? 1.6 : 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, topY - 6);
        ctx.lineTo(Math.round(x) + 0.5, botY + 2);
        ctx.stroke();
        ctx.restore();

        const hw = lit ? 8 : 6;
        const hh = lit ? 8 : 6;
        const hx = Math.round(x - hw / 2);
        const hy = Math.round(topY - 9 - (hh - 6) / 2);
        ctx.beginPath();
        drawRoundedCell(ctx, hx, hy, hw, hh, 1.8);
        ctx.fillStyle = lit ? theme.accentBright : "#0b0c0c";
        ctx.fill();
        ctx.strokeStyle = lit ? "#ffffff" : theme.accent;
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }

      // Collision-free bottom frequency ticks on solid obsidian footer strip
      ctx.font = '600 10px "JetBrains Mono", ui-monospace, monospace';
      ctx.textBaseline = "top";
      const activeIdx = dragEdgeIdx >= 0 ? dragEdgeIdx : hoverEdgeIdx;
      const tickInfos = edges.map((hz, i) => {
        const x = freqToX(hz, w);
        const label = formatEdgeHz(hz);
        const tw = label.length * 6.1;
        const align: CanvasTextAlign =
          i === 0 ? "left" : i === edges.length - 1 ? "right" : "center";
        const left =
          align === "left" ? x : align === "right" ? x - tw : x - tw / 2;
        const right = left + tw;
        return { i, x, label, align, left, right, lit: i === activeIdx };
      });
      const placed: Array<[number, number]> = [];
      const tryPlace = (idx: number) => {
        const info = tickInfos[idx];
        if (!info || info.left < 2 || info.right > w - 2) {
          return;
        }
        const pad = 5;
        for (const [l, r] of placed) {
          if (info.left < r + pad && info.right > l - pad) {
            return;
          }
        }
        placed.push([info.left, info.right]);
        ctx.fillStyle = info.lit
          ? theme.canvas.textBright
          : theme.canvas.textMuted;
        ctx.textAlign = info.align;
        ctx.fillText(info.label, info.x, botY + 5);
      };
      if (activeIdx >= 0 && activeIdx < tickInfos.length) {
        tryPlace(activeIdx);
      }
      tryPlace(0);
      tryPlace(tickInfos.length - 1);
      for (let i = 1; i < tickInfos.length - 1; i++) {
        if (i !== activeIdx) {
          tryPlace(i);
        }
      }

      // Live floating Hz badge while hovering/dragging a divider (y = 1..15, above handles)
      if (activeIdx >= 0 && activeIdx < edges.length) {
        const x = freqToX(edges[activeIdx], w);
        const text = `${Math.round(edges[activeIdx])} Hz`;
        ctx.font = '600 9.5px "JetBrains Mono", ui-monospace, monospace';
        const pillW = Math.max(48, text.length * 6 + 10);
        const pillH = 14;
        const px = Math.max(4, Math.min(w - pillW - 4, x - pillW / 2));
        const py = 1;
        ctx.beginPath();
        drawRoundedCell(ctx, px, py, pillW, pillH, 3);
        ctx.fillStyle = theme.canvas.labelPlateBg;
        ctx.fill();
        ctx.strokeStyle = theme.accent;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = theme.canvas.textBright;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(text, px + pillW / 2, py + pillH / 2 + 0.5);
      }
    };

    const startEnvLoop = () => {
      if (!envelopeSource || !envActive || envRaf !== 0 || !polarCanvas) {
        return;
      }
      if (prefersReducedMotion()) {
        envBlend = 0;
        hasLiveSpectrum = false;
        drawPolarStage();
        drawBandCanvas();
        return;
      }
      const env = envelopeSource.getEnvelope();
      if (!env?.playing && envBlend <= 0.01) {
        return;
      }
      envLastMs = performance.now();
      const tick = (nowMs: number) => {
        if (!polarCanvas.isConnected || !envActive) {
          envRaf = 0;
          return;
        }
        const dt = Math.min(64, Math.max(4, nowMs - envLastMs));
        envLastMs = nowMs;
        const cur = envelopeSource.getEnvelope();
        const isPlaying = Boolean(cur?.playing);
        const targetL = isPlaying
          ? Math.max(0, Math.min(1, cur?.left ?? 0))
          : 0;
        const targetR = isPlaying
          ? Math.max(0, Math.min(1, cur?.right ?? 0))
          : 0;
        const kAtk = 1 - Math.exp(-dt / 32);
        const kRel = 1 - Math.exp(-dt / 135);
        envSmoothL +=
          (targetL - envSmoothL) * (targetL > envSmoothL ? kAtk : kRel);
        envSmoothR +=
          (targetR - envSmoothR) * (targetR > envSmoothR ? kAtk : kRel);

        const spec = isPlaying ? cur?.spectrum : undefined;
        if (spec && spec.length > 0) {
          hasLiveSpectrum = true;
          if (cur?.spectrumMaxHz && Number.isFinite(cur.spectrumMaxHz)) {
            specMaxHz = cur.spectrumMaxHz;
          }
          const sAtk = 1 - Math.exp(-dt / 26);
          const sRel = 1 - Math.exp(-dt / 120);
          const count = Math.min(specSmooth.length, spec.length);
          for (let i = 0; i < count; i++) {
            const v = Math.max(0, Math.min(1, spec[i]));
            specSmooth[i] +=
              (v - specSmooth[i]) * (v > specSmooth[i] ? sAtk : sRel);
          }
        } else if (!isPlaying && hasLiveSpectrum) {
          const sRel = 1 - Math.exp(-dt / 120);
          for (let i = 0; i < specSmooth.length; i++) {
            specSmooth[i] *= 1 - sRel;
          }
        }

        const targetBlend = isPlaying ? 1 : 0;
        envBlend += (targetBlend - envBlend) * (1 - Math.exp(-dt / 120));
        if (!isPlaying && envBlend < 0.015) {
          envBlend = 0;
          envSmoothL = 0;
          envSmoothR = 0;
          specSmooth.fill(0);
          hasLiveSpectrum = false;
          drawPolarStage();
          drawBandCanvas();
          envRaf = 0;
          return;
        }

        drawPolarStage();
        if (hasLiveSpectrum && bandRaf === 0) {
          drawBandCanvas();
        }
        envRaf = requestAnimationFrame(tick);
      };
      envRaf = requestAnimationFrame(tick);
    };

    this._setEnvelopeActive = (active: boolean) => {
      envActive = active;
      if (!active) {
        stopEnvLoop();
        envelopeSource?.reset?.();
        stopPolarAnim();
        stopBandAnim();
        envBlend = 0;
        envSmoothL = 0;
        envSmoothR = 0;
        specSmooth.fill(0);
        hasLiveSpectrum = false;
        hoverPolarZone = null;
        hoverSwapBtn = false;
        hoverBandIdx = -1;
        hoverEdgeIdx = -1;
        dragEdgeIdx = -1;
        if (polarCanvas) {
          polarCanvas.style.cursor = "";
        }
        if (bandCanvas) {
          bandCanvas.style.cursor = "";
        }
        syncModeReadout();
        syncBandReadout();
        return;
      }
      drawPolarStage();
      drawBandCanvas();
      startEnvLoop();
    };

    if (envelopeSource?.subscribePlaying) {
      const unsub = envelopeSource.subscribePlaying(() => {
        if (envActive) {
          startEnvLoop();
        }
      });
      this._register({ dispose: unsub });
    }

    let bandAnimLastMs = 0;
    const runBandAnim = () => {
      if (
        prefersReducedMotion() ||
        !bandCanvas ||
        bandCanvas.clientWidth <= 0
      ) {
        stopBandAnim();
        for (let i = 0; i < monitorBandCount; i++) {
          bandAnim[i] = bandTarget[i];
        }
        drawBandCanvas();
        return;
      }
      if (bandRaf !== 0) {
        return;
      }
      bandAnimLastMs = performance.now();
      const step = (nowMs: number) => {
        if (!bandCanvas.isConnected) {
          bandRaf = 0;
          return;
        }
        const dt = Math.min(64, Math.max(4, nowMs - bandAnimLastMs));
        bandAnimLastMs = nowMs;
        const alpha = 1 - Math.exp(-dt / 55);
        let moving = false;
        for (let i = 0; i < monitorBandCount; i++) {
          const diff = bandTarget[i] - bandAnim[i];
          if (Math.abs(diff) > 0.012) {
            bandAnim[i] += diff * alpha;
            moving = true;
          } else {
            bandAnim[i] = bandTarget[i];
          }
        }
        drawBandCanvas();
        if (moving) {
          bandRaf = requestAnimationFrame(step);
        } else {
          bandRaf = 0;
        }
      };
      bandRaf = requestAnimationFrame(step);
    };

    const toggleBand = (bandIdx: number) => {
      if (
        monitorBandSoloBypassActive(analyzeSettingsService.monitorBandSoloMask)
      ) {
        analyzeSettingsService.monitorBandSoloMask = 1 << bandIdx;
      } else {
        analyzeSettingsService.toggleMonitorBandSolo(bandIdx);
      }
    };

    const edgeBounds = (idx: number, edges: readonly number[]) => {
      const prev = edges[idx - 1];
      const next = edges[idx + 1];
      return {
        min:
          idx === 0
            ? EDGE_MIN_HZ
            : Math.ceil(
                Math.max(prev * EDGE_GAP_RATIO, prev + EDGE_MIN_GAP_HZ),
              ),
        max:
          idx === edges.length - 1
            ? nyquistHz()
            : Math.floor(
                Math.min(next / EDGE_GAP_RATIO, next - EDGE_MIN_GAP_HZ),
              ),
      };
    };

    const syncEdges = () => {
      const edges = analyzeSettingsService.monitorBandEdgesHz;
      edgeInputs.forEach((input, i) => {
        const { min, max } = edgeBounds(i, edges);
        input.min = String(min);
        input.max = String(max);
        input.value = String(edges[i]);
      });
      resetEdgesBtn.hidden = edgesMatchDefault(
        edges,
        analyzeSettingsService.sampleRate,
      );
    };

    const setEdge = (idx: number, hz: number) => {
      const current = analyzeSettingsService.monitorBandEdgesHz;
      const { min, max } = edgeBounds(idx, current);
      if (min <= max && Number.isFinite(hz)) {
        const next = [...current];
        next[idx] = Math.max(min, Math.min(max, hz));
        analyzeSettingsService.monitorBandEdgesHz = next;
      }
    };

    const syncBands = (instant = false) => {
      const mask = analyzeSettingsService.monitorBandSoloMask;
      const bypass = monitorBandSoloBypassActive(mask);

      for (let i = 0; i < monitorBandCount; i++) {
        const btn = bandButtons[i];
        const soloLit = !bypass && ((mask >> i) & 1) !== 0;
        bandTarget[i] = bypass || soloLit ? 1 : 0;
        if (instant) {
          bandAnim[i] = bandTarget[i];
        }
        if (btn) {
          btn.classList.toggle("earEqPill--active", soloLit);
          btn.setAttribute("aria-pressed", soloLit ? "true" : "false");
        }
      }

      if (instant) {
        drawBandCanvas();
      } else {
        runBandAnim();
      }

      syncBandReadout();
      resetBandsBtn.classList.toggle("lmBandDeck__reset--dim", bypass);
    };

    if (bandCanvas) {
      const getLocal = (
        e: PointerEvent | MouseEvent,
      ): { x: number; y: number; w: number; h: number } => {
        const rect = bandCanvas.getBoundingClientRect();
        const w = rect.width > 0 ? rect.width : cachedCanvasW;
        const h = rect.height > 0 ? rect.height : cachedCanvasH;
        return { x: e.clientX - rect.left, y: e.clientY - rect.top, w, h };
      };

      const findNearestEdge = (
        x: number,
        y: number,
        w: number,
        h: number,
      ): number => {
        const botY = Math.max(DECK_TOP_Y + 38, Math.min(h - 21, DECK_BOT_Y));
        if (y > botY + 4) {
          return -1;
        }
        const edges = sanitizeMonitorBandEdges(
          analyzeSettingsService.monitorBandEdgesHz,
          analyzeSettingsService.sampleRate,
        );
        const xs = edges.map((hz) => freqToX(hz, w));
        let best = -1;
        let bestDist = Infinity;
        for (let i = 0; i < xs.length; i++) {
          let hitRadius = EDGE_HIT_PX;
          if (y >= DECK_TOP_Y) {
            const leftSpan = i > 0 ? xs[i] - xs[i - 1] : Infinity;
            const rightSpan = i < xs.length - 1 ? xs[i + 1] - xs[i] : Infinity;
            hitRadius = Math.min(
              EDGE_HIT_PX,
              Math.max(4, Math.min(leftSpan, rightSpan) * 0.28),
            );
          }
          const d = Math.abs(x - xs[i]);
          if (d <= hitRadius && d < bestDist) {
            bestDist = d;
            best = i;
          }
        }
        return best;
      };

      const findBandAt = (
        x: number,
        y: number,
        w: number,
        h: number,
      ): number => {
        const botY = Math.max(DECK_TOP_Y + 38, Math.min(h - 21, DECK_BOT_Y));
        if (
          x < DECK_PAD_X ||
          x > w - DECK_PAD_X ||
          y < DECK_TOP_Y - 4 ||
          y > botY + 2
        ) {
          return -1;
        }
        const edges = sanitizeMonitorBandEdges(
          analyzeSettingsService.monitorBandEdgesHz,
          analyzeSettingsService.sampleRate,
        );
        const hz = xToFreq(x, w);
        for (let i = 0; i < monitorBandCount; i++) {
          if (hz >= edges[i] && hz <= edges[i + 1]) {
            return i;
          }
        }
        return -1;
      };

      this._addEventlistener(bandCanvas, "pointerdown", (e: PointerEvent) => {
        if (e.button !== 0) {
          return;
        }
        const { x, y, w, h } = getLocal(e);
        const hit = findNearestEdge(x, y, w, h);
        if (hit >= 0) {
          dragEdgeIdx = hit;
          hoverEdgeIdx = hit;
          hoverBandIdx = -1;
          syncBandReadout();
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
        const band = findBandAt(x, y, w, h);
        if (band >= 0) {
          hoverBandIdx = -1;
          toggleBand(band);
        }
      });

      this._addEventlistener(bandCanvas, "pointermove", (e: PointerEvent) => {
        const { x, y, w, h } = getLocal(e);
        if (dragEdgeIdx >= 0) {
          setEdge(dragEdgeIdx, Math.round(xToFreq(x, w)));
          return;
        }
        const nextEdge = findNearestEdge(x, y, w, h);
        const nextBand = nextEdge >= 0 ? -1 : findBandAt(x, y, w, h);
        if (nextEdge !== hoverEdgeIdx || nextBand !== hoverBandIdx) {
          hoverEdgeIdx = nextEdge;
          hoverBandIdx = nextBand;
          bandCanvas.style.cursor =
            nextEdge >= 0 ? "ew-resize" : nextBand >= 0 ? "pointer" : "default";
          syncBandReadout();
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
            e.type !== "lostpointercapture" &&
            rect.width > 0 &&
            rect.height > 0 &&
            e.clientX >= rect.left &&
            e.clientX <= rect.right &&
            e.clientY >= rect.top &&
            e.clientY <= rect.bottom;
          hoverEdgeIdx = inside
            ? findNearestEdge(
                e.clientX - rect.left,
                e.clientY - rect.top,
                rect.width,
                rect.height,
              )
            : -1;
          hoverBandIdx =
            inside && hoverEdgeIdx < 0
              ? findBandAt(
                  e.clientX - rect.left,
                  e.clientY - rect.top,
                  rect.width,
                  rect.height,
                )
              : -1;
          bandCanvas.style.cursor =
            hoverEdgeIdx >= 0
              ? "ew-resize"
              : hoverBandIdx >= 0
                ? "pointer"
                : "default";
          syncBandReadout();
          drawBandCanvas();
        }
      };
      this._addEventlistener(bandCanvas, "pointerup", endDrag);
      this._addEventlistener(bandCanvas, "pointercancel", endDrag);
      this._addEventlistener(bandCanvas, "lostpointercapture", endDrag);
      this._addEventlistener(bandCanvas, "pointerleave", () => {
        if (dragEdgeIdx < 0 && (hoverEdgeIdx >= 0 || hoverBandIdx >= 0)) {
          hoverEdgeIdx = -1;
          hoverBandIdx = -1;
          bandCanvas.style.cursor = "default";
          syncBandReadout();
          drawBandCanvas();
        }
      });

      if (typeof ResizeObserver !== "undefined") {
        const ro = new ResizeObserver(() => {
          if (bandCanvas.clientWidth > 0 && bandCanvas.clientHeight > 0) {
            drawBandCanvas();
          }
        });
        ro.observe(bandCanvas);
        this._register({ dispose: () => ro.disconnect() });
      }
      this._register({
        dispose: () => {
          stopBandAnim();
          cancelPixelMatrixRipple(bandVisualEl);
        },
      });
    }

    setModeActive(analyzeSettingsService.liveMonitoringMode);
    syncBands(true);
    syncEdges();

    edgeInputs.forEach((input, i) => {
      const commitEdge = () => {
        setEdge(i, input.valueAsNumber);
        input.value = String(analyzeSettingsService.monitorBandEdgesHz[i]);
      };
      this._addEventlistener(input, "change", commitEdge);
      this._addEventlistener(input, "keydown", (event: KeyboardEvent) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commitEdge();
        }
      });
    });

    // Reverse button toggles swap ↔ lr cleanly + previews function in top-right readout on hover
    const swapBtn = modeButtonMap.swap;
    if (swapBtn) {
      this._addEventlistener(swapBtn, EventType.CLICK, () => {
        hoverSwapBtn = false;
        const next: LiveMonitoringMode =
          analyzeSettingsService.liveMonitoringMode === "swap" ? "lr" : "swap";
        analyzeSettingsService.liveMonitoringMode = next;
        triggerPixelMatrixRipple(polarWrapEl, {
          direction: "outward",
          durationMs: 240,
        });
      });
      this._addEventlistener(swapBtn, "pointerenter", () => {
        hoverSwapBtn = true;
        syncModeReadout();
      });
      this._addEventlistener(swapBtn, "pointerleave", () => {
        hoverSwapBtn = false;
        syncModeReadout();
      });
    }

    const wireMode = (mode: Exclude<LiveMonitoringMode, "swap">) => {
      const btn = modeButtonMap[mode];
      if (!btn) {
        return;
      }
      this._addEventlistener(btn, EventType.CLICK, () => {
        analyzeSettingsService.liveMonitoringMode = mode;
      });
    };
    wireMode("lr");
    wireMode("l");
    wireMode("r");
    wireMode("m");
    wireMode("s");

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
      const btn = bandButtons[i];
      if (!btn) {
        continue;
      }
      this._addEventlistener(btn, EventType.CLICK, () => {
        toggleBand(i);
      });
    }

    const stereoOnlyButtons = [
      modeButtonMap.swap,
      modeButtonMap.l,
      modeButtonMap.r,
      modeButtonMap.m,
      modeButtonMap.s,
    ].filter((b): b is HTMLButtonElement => Boolean(b));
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
      if (polarCanvas) {
        polarCanvas.setAttribute("aria-disabled", allowed ? "false" : "true");
        polarCanvas.title = allowed
          ? ""
          : "Stereo solo unavailable for multichannel sources";
        if (!allowed) {
          hoverPolarZone = null;
          hoverSwapBtn = false;
          polarCanvas.style.cursor = "";
        }
      }
      root
        .querySelector(".liveMonitoringBar")
        ?.classList.toggle("liveMonitoringBar--multichannel", !allowed);
      syncModeReadout();
      drawPolarStage();
    };
    syncSoloAvailability();

    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_LIVE_MONITORING_MODE,
      (e: CustomEvent<{ value: LiveMonitoringMode }>) => {
        setModeActive(e.detail.value);
        syncSoloAvailability();
        if (envActive) {
          startEnvLoop();
        }
      },
    );
    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_MONITOR_BAND_SOLO_MASK,
      () => {
        syncBands(false);
        if (envActive) {
          startEnvLoop();
        }
      },
    );
    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_MONITOR_BAND_EDGES,
      () => {
        syncEdges();
        drawBandCanvas();
      },
    );
    this._addEventlistener(window, UI_THEME_CHANGE_EVENT, () => {
      drawPolarStage();
      drawBandCanvas();
    });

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

  /**
   * Enable or pause live playback envelope & spectrum animations when the
   * hosting popover/dialog opens or closes.
   */
  public setActive(active: boolean): void {
    if (this._isDisposed) {
      return;
    }
    this._setEnvelopeActive(active);
  }
}
