import {
  fillDotMatrixBackdrop,
  getOscilloscopeTheme,
} from "../utils/dotMatrixCanvas";
import {
  PIXEL_ICON_CLOSE,
  PIXEL_ICON_HEADPHONE,
  PIXEL_ICON_PLAY,
  PIXEL_ICON_PLUS,
  PIXEL_ICON_RELOAD,
  PIXEL_ICON_SLIDERS,
  pixelIconSvg,
} from "../utils/pixelIcons";
import type { ComparisonTrack } from "./comparisonSession";

export const PIXEL_ICON_ALIGN =
  '<path d="M11 2h2v20h-2V2ZM3 6h6v4H3V6Zm2 2h2V8H5Zm10 6h6v4h-6v-4Zm-9 0h3v4H6v-4Zm9-8h3v4h-3V6Z"/>';

export const PIXEL_ICON_CHEVRON_RIGHT =
  '<path d="M8 5h2v2H8V5Zm2 2h2v2h-2V7Zm2 2h2v2h-2V9Zm2 2h2v2h-2v-2Zm-2 2h2v2h-2v-2Zm-2 2h2v2h-2v-2Zm-2 2h2v2H8v-2Z"/>';

export const PIXEL_ICON_SPEAKER_BASE =
  '<path d="M12 20h-2v-2H8v-2H4V8h4V6h2V4h2v16ZM8 14h2v2h0V8H8v2H6v4h2Z"/>';

export const PIXEL_ICON_SPEAKER_ON_WAVES =
  '<path class="speakerOn" d="M14 9h2v6h-2V9Zm3-2h2v10h-2V7Zm3-2h2v14h-2V5Z"/>';

export const PIXEL_ICON_SPEAKER_OFF_X =
  '<path class="speakerOff" d="M14 8h2v2h-2V8Zm2 2h2v2h-2v-2Zm2 2h2v2h-2v-2Zm2 2h2v2h-2v-2Zm0-6h2v2h-2V8Zm-2 2h2v2h-2v-2Zm-2 2h2v2h-2v-2Zm-2 2h2v2h-2v-2Z"/>';

export function comparisonTrackItemMarkup(): string {
  const speakerSvg = `<svg class="earPixelIcon" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true">${PIXEL_ICON_SPEAKER_BASE}${PIXEL_ICON_SPEAKER_ON_WAVES}${PIXEL_ICON_SPEAKER_OFF_X}</svg>`;
  return `<button class="comparisonTrack__active" data-action="active" aria-label="Participate in comparison"><span aria-hidden="true"></span></button><button class="comparisonTrack__name" data-action="focus"></button><div class="comparisonTrack__actions"><button class="comparisonTrack__icon" data-action="mute" aria-label="Mute track">${speakerSvg}</button><button class="comparisonTrack__icon" data-action="reload" aria-label="Reload changed source file" title="Reload changed source file" hidden>${pixelIconSvg(PIXEL_ICON_RELOAD, "earPixelIcon", 13)}</button><button class="comparisonTrack__icon" data-action="remove" aria-label="Remove from comparison" title="Remove from comparison (does not delete file)">${pixelIconSvg(PIXEL_ICON_CLOSE, "earPixelIcon", 13)}</button></div>`;
}

export function comparisonShellMarkup(): string {
  const tabs = [
    ["stft", "STFT"],
    ["live", "Live Spec"],
    ["edit", "Edit & Export"],
    ["loudness", "Loudness"],
  ]
    .map(
      ([id, label]) =>
        `<button class="workspacePane__tab" role="tab" data-pane="${id}">${label}</button>`,
    )
    .join("");
  return `<header class="comparisonChrome stickyHeaderChrome"><nav class="comparisonTabs workspaceChrome" role="tablist" aria-label="Visualization mode"><div class="workspaceChrome__tabs"><div class="workspaceChrome__focus earEqSlidingFocus" aria-hidden="true"></div>${tabs}</div><div class="comparisonStatus" role="status" aria-live="polite" data-status>Loading audio…</div><button data-add class="workspaceChrome__settingsBtn" aria-label="Add audio" title="Add audio">${pixelIconSvg(PIXEL_ICON_PLUS, "workspaceChrome__settingsIcon", 14)}</button><button class="workspaceChrome__settingsBtn js-openSettings" aria-label="Pane settings" aria-haspopup="dialog" aria-expanded="false" title="Settings">${pixelIconSvg(PIXEL_ICON_SLIDERS, "workspaceChrome__settingsIcon", 15)}</button></nav><div class="comparisonTracks workspaceChrome" data-tracks></div><div class="comparisonSettings"><label>Window <input data-window type="number" min="10" max="320" step="10" value="80">ms</label><label>Hop <input data-hop type="number" min="5" max="200" step="5" value="20">ms</label><label>Spectrum weighting <select data-weight><option value="none">None</option><option value="a">A-weighted</option></select></label><label>Tilt <input data-tilt type="number" min="-12" max="12" step="0.5" value="0">dB/oct</label><button data-reset>Reset view</button></div></header><section class="comparisonWave" data-waves></section><main class="comparisonDeck" data-deck></main><div class="comparisonTransport"><button class="comparisonTransport__play" data-play data-playing="false" aria-label="Play comparison">${pixelIconSvg(PIXEL_ICON_PLAY, "comparisonTransport__playIcon", 12)}<span>Play</span></button><input class="comparisonTransport__slider" data-seek aria-label="Global playback position" type="range" min="0" max="0" step="0.001" value="0" style="--ear-slider-pct: 0%"><label class="comparisonTime"><input data-time-input type="number" min="0" max="0" step="0.01" value="0.00" aria-label="Playback time in seconds"><span data-time>/ 0.00 s</span></label><label class="comparisonLoop"><input type="checkbox" data-loop><span class="comparisonLoop__dot" aria-hidden="true"></span><span>Loop</span></label><label class="comparisonVolume"><span class="comparisonVolume__label">Vol</span><input class="comparisonTransport__slider" data-volume title="Double-click to reset to 100%" aria-label="Master volume" type="range" min="0" max="120" value="100" style="--ear-slider-pct: 83.3%"></label><button class="workspaceChrome__settingsBtn comparisonTransport__monitorBtn" data-open-monitor aria-label="Open monitor" aria-haspopup="dialog" aria-expanded="false" title="Monitor">${pixelIconSvg(PIXEL_ICON_HEADPHONE, "comparisonTransport__monitorIcon", 13)}<span>Monitor</span></button><span class="comparisonMeter"><span class="comparisonMeter__bars" aria-hidden="true"><i data-meter-left></i><i data-meter-right></i></span><span data-meter>−∞ dBFS</span></span></div><div id="comparisonSettingsOverlayMount"></div>`;
}

export function phosphorWaveformColor(hex: string): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) {
    return hex;
  }
  const n = Number.parseInt(clean, 16);
  if (!Number.isFinite(n)) {
    return hex;
  }
  const r = Math.round(((n >> 16) & 255) * 0.62 + 207 * 0.38);
  const g = Math.round(((n >> 8) & 255) * 0.62 + 214 * 0.38);
  const b = Math.round((n & 255) * 0.62 + 211 * 0.38);
  const toHex = (v: number) =>
    Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function computeStftDisplayHeight(
  configuredHeight: number,
  columns: number,
  trackCount: number,
): number {
  const vh = typeof window !== "undefined" ? window.innerHeight : 0;
  if (configuredHeight === 260 && columns >= trackCount && vh >= 800) {
    return Math.min(430, Math.max(260, Math.round(vh - 445)));
  }
  return configuredHeight;
}

export function formatTrackTelemetry(track: ComparisonTrack): string {
  const srKhz = track.buffer.sampleRate / 1000;
  const srText = Number.isInteger(srKhz)
    ? `${srKhz} kHz`
    : `${srKhz.toFixed(1)} kHz`;
  const chText = track.buffer.numberOfChannels === 1 ? "1ch" : "2ch";
  return `${srText} · ${chText} · ${track.buffer.duration.toFixed(2)} s`;
}

export function formatStftScaleReadout(
  minHz: number,
  maxHz: number,
  frequencyScale: string,
  dbLow: number,
  dbHigh: number,
): string {
  const maxText =
    maxHz >= 1000
      ? `${Number.isInteger(maxHz / 1000) ? maxHz / 1000 : (maxHz / 1000).toFixed(1)} kHz`
      : `${Math.round(maxHz)} Hz`;
  return `${Math.round(minHz)} Hz–${maxText} · ${frequencyScale} · ${dbLow}..${dbHigh} dB`;
}

export function renderWaveExpandButton(
  button: HTMLButtonElement,
  expanded: boolean,
  others: ComparisonTrack[],
): void {
  button.dataset.expanded = String(expanded);
  button.setAttribute("aria-expanded", String(expanded));
  const pips = others
    .map(
      (track) =>
        `<span class="comparisonWave__pip" style="--track-color:${track.color}" title="${track.name.replace(/"/g, "&quot;")}"></span>`,
    )
    .join("");
  const unit = others.length === 1 ? "waveform" : "waveforms";
  button.innerHTML = `<span class="comparisonWave__expandLeft">${pixelIconSvg(PIXEL_ICON_CHEVRON_RIGHT, "comparisonWave__expandChevron", 12)}<span>${others.length} more ${unit}</span></span><span class="comparisonWave__expandPips" aria-hidden="true">${pips}</span>`;
}

export const COMPARISON_SHORTCUT_GROUPS = [
  {
    title: "Playback",
    shortcuts: [
      { keys: ["Space"], description: "Play / pause comparison" },
      { keys: ["Click figure"], description: "Set playback position" },
    ],
  },
  {
    title: "Zoom & navigation",
    shortcuts: [
      {
        keys: ["Drag"],
        description: "Zoom selected time and frequency range",
      },
      {
        keys: ["Ctrl / Cmd", "+", "Drag"],
        description: "Zoom time axis only",
      },
      {
        keys: ["Shift", "+", "Drag"],
        description: "Zoom frequency axis only",
      },
      { keys: ["Double-click"], description: "Reset both axes" },
      {
        keys: ["Right-click"],
        description: "Open comparison actions and layout menu",
      },
    ],
  },
  {
    title: "Panels",
    shortcuts: [
      { keys: ["?"], description: "Show / hide this shortcut panel" },
      {
        keys: ["Esc"],
        description: "Close help, settings or fullscreen",
      },
    ],
  },
];

export function drawProfileSeries(
  ctx: CanvasRenderingContext2D,
  times: Float32Array,
  values: Float32Array,
  bounds: {
    start: number;
    end: number;
    width: number;
    height: number;
    feature: string | undefined;
    onsetMax: number;
  },
): void {
  const { start, end, width, height, feature, onsetMax } = bounds;
  const span = Math.max(0.001, end - start),
    f0Scale = Math.log2(4000 / 50),
    plotHeight = height - 8;
  ctx.beginPath();
  let drawing = false;
  for (let i = 0; i < times.length; i++) {
    const time = times[i],
      value = values[i];
    if (time < start || time > end || !Number.isFinite(value)) {
      drawing = false;
      continue;
    }
    const x = ((time - start) / span) * width;
    const normalized =
      feature === "lufs"
        ? (value + 70) / 70
        : feature === "f0"
          ? Math.log2(Math.max(50, value) / 50) / f0Scale
          : value / onsetMax;
    const y = height - Math.max(0, Math.min(1, normalized)) * plotHeight;
    if (drawing) {
      ctx.lineTo(x, y);
    } else {
      ctx.moveTo(x, y);
      drawing = true;
    }
  }
  ctx.stroke();
}

export function buildComparisonTimeAxis(
  start: number,
  end: number,
  existing?: HTMLElement | null,
): HTMLElement {
  const axis = existing ?? document.createElement("div");
  axis.replaceChildren();
  axis.className = "comparisonFigure__axis";
  for (let i = 0; i < 3; i++) {
    const tick = document.createElement("span");
    tick.textContent = (start + ((end - start) * i) / 2).toFixed(2) + " s";
    axis.append(tick);
  }
  return axis;
}

export function createWaveRowHeader(track: ComparisonTrack): HTMLElement {
  const header = document.createElement("div");
  header.className = "comparisonWave__header";
  const label = document.createElement("div");
  label.className = "comparisonWave__label";
  const led = document.createElement("span");
  led.className = "comparisonLed";
  led.setAttribute("aria-hidden", "true");
  const nameSpan = document.createElement("span");
  nameSpan.className = "comparisonWave__name";
  nameSpan.textContent = track.name;
  label.append(led, nameSpan);
  const meta = document.createElement("span");
  meta.className = "comparisonWave__meta";
  meta.textContent = formatTrackTelemetry(track);
  header.append(label, meta);
  return header;
}

export function buildProfileYAxis(feature: string): HTMLElement {
  const rail = document.createElement("div");
  rail.className = "comparisonFigure__yAxis";
  rail.setAttribute("aria-hidden", "true");
  const marks: readonly [number, string][] =
    feature === "lufs"
      ? [
          [9, "-6"],
          [20, "-14"],
          [34, "-24"],
          [51, "-36"],
          [69, "-48"],
        ]
      : feature === "f0"
        ? [
            [16, "2k"],
            [37, "800"],
            [68, "200"],
            [89, "80"],
          ]
        : [
            [15, "MAX"],
            [50, "MID"],
            [88, "0.0"],
          ];
  for (let i = 0; i < marks.length; i++) {
    const [topPct, text] = marks[i];
    const span = document.createElement("span");
    span.style.top = `${topPct}%`;
    span.textContent = text;
    rail.append(span);
  }
  return rail;
}

export function drawComparisonProfileBackdrop(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  feature: string | undefined,
): void {
  const theme = getOscilloscopeTheme();
  ctx.fillStyle = theme.canvasBg;
  ctx.fillRect(0, 0, width, height);
  fillDotMatrixBackdrop(ctx, 0, 0, width, height, 1, theme.dotGrid, 6, 1.25);

  const plotHeight = height - 8;
  if (feature === "lufs") {
    const marks = [-6, -14, -24, -36, -48];
    for (let i = 0; i < marks.length; i++) {
      const db = marks[i];
      const y = Math.round(height - ((db + 70) / 70) * plotHeight);
      ctx.fillStyle = db === -14 ? theme.gridMajor : theme.gridLine;
      ctx.fillRect(0, y, width, 1);
    }
    return;
  }

  if (feature === "f0") {
    const f0Scale = Math.log2(4000 / 50);
    const marks = [2000, 800, 200, 80];
    for (let i = 0; i < marks.length; i++) {
      const norm = Math.log2(marks[i] / 50) / f0Scale;
      const y = Math.round(height - norm * plotHeight);
      ctx.fillStyle = theme.gridLine;
      ctx.fillRect(0, y, width, 1);
    }
    return;
  }

  const levels = [0.75, 0.5, 0.25];
  for (let i = 0; i < levels.length; i++) {
    const y = Math.round(height - levels[i] * plotHeight);
    ctx.fillStyle = theme.gridLine;
    ctx.fillRect(0, y, width, 1);
  }
}
