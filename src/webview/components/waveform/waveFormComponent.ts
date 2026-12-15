import "../../styles/figure.css";
import AnalyzeService from "../../services/analyzeService";
import { getActiveUiTheme } from "../../utils/uiTheme";
import { AnalyzeSettingsProps } from "../../services/analyzeSettingsService";
import {
  plotWidthPx,
  readTimelinePadFromElement,
} from "../../utils/timelinePlotLayout";

export interface ChannelPeaks {
  readonly blockSize: number;
  readonly mins: Float32Array;
  readonly maxs: Float32Array;
}

export interface WaveformAppearance {
  color?: string;
  envelope?: (from: number, to: number) => readonly [number, number];
  peaks?: ChannelPeaks;
  channelLabel?: string;
  paintChannelLabel?: boolean;
}

export function sampleRangeMinMaxFromPeaks(
  channelData: Float32Array,
  peaks: ChannelPeaks,
  from: number,
  to: number,
): readonly [number, number] {
  const blockSize = peaks.blockSize;
  const mins = peaks.mins;
  const maxs = peaks.maxs;
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;

  const firstFullBlock = Math.floor((from + blockSize - 1) / blockSize);
  const lastFullBlock = Math.floor(to / blockSize);

  if (firstFullBlock < lastFullBlock) {
    const leftEnd = firstFullBlock * blockSize;
    for (let i = from; i < leftEnd; i++) {
      const v = channelData[i];
      if (v < lo) {
        lo = v;
      }
      if (v > hi) {
        hi = v;
      }
    }
    for (let b = firstFullBlock; b < lastFullBlock; b++) {
      const bMin = mins[b];
      const bMax = maxs[b];
      if (bMin < lo) {
        lo = bMin;
      }
      if (bMax > hi) {
        hi = bMax;
      }
    }
    const rightStart = lastFullBlock * blockSize;
    for (let i = rightStart; i < to; i++) {
      const v = channelData[i];
      if (v < lo) {
        lo = v;
      }
      if (v > hi) {
        hi = v;
      }
    }
    return [lo, hi];
  }

  for (let i = from; i < to; i++) {
    const v = channelData[i];
    if (v < lo) {
      lo = v;
    }
    if (v > hi) {
      hi = v;
    }
  }
  return [lo, hi];
}

function hasValidChannelPeaks(
  peaks: ChannelPeaks | undefined,
  sampleLength: number,
): peaks is ChannelPeaks {
  if (!peaks || peaks.blockSize <= 0) {
    return false;
  }
  const requiredBlocks = Math.ceil(sampleLength / peaks.blockSize);
  return (
    peaks.mins.length >= requiredBlocks && peaks.maxs.length >= requiredBlocks
  );
}
export default class WaveFormComponent {
  public static readonly MIN_DATA_POINTS_PER_PIXEL = 5;

  constructor(
    componentRootSelector: string | HTMLElement,
    width: number,
    height: number,
    settings: Pick<
      AnalyzeSettingsProps,
      | "minTime"
      | "maxTime"
      | "minAmplitude"
      | "maxAmplitude"
      | "waveformVerticalScale"
    >,
    sampleRate: number,
    channelData: Float32Array,
    ch: number,
    numOfCh: number,
    appearance: WaveformAppearance = {},
  ) {
    const componentRoot =
      typeof componentRootSelector === "string"
        ? (document.querySelector(componentRootSelector) as HTMLElement)
        : componentRootSelector;
    const dpr = Math.min(
      typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
      2,
    );

    /** Match layout width so the bitmap is not narrower than the flex-stretched box (avoids empty right margin). */
    const layoutW = Math.max(
      1,
      Math.floor(
        componentRoot.clientWidth ||
          componentRoot.getBoundingClientRect().width,
      ) || width,
    );

    const { left: padL, right: padR } =
      readTimelinePadFromElement(componentRoot);
    const plotW = plotWidthPx(layoutW, padL, padR);
    const plotRight = padL + plotW;
    const timeSpan = settings.maxTime - settings.minTime;

    const canvasW = Math.max(1, Math.floor(layoutW * dpr));
    const canvasH = Math.max(1, Math.floor(height * dpr));

    const canvas = document.createElement("canvas");
    canvas.className = "mainCanvas";
    canvas.width = canvasW;
    canvas.height = canvasH;
    canvas.style.width = "100%";
    canvas.style.height = `${height}px`;
    const context = canvas.getContext("2d");
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    const theme = getActiveUiTheme();
    const waveColor = appearance.color ?? theme.accentMid;
    context.fillStyle = waveColor;
    context.strokeStyle = waveColor;
    componentRoot.appendChild(canvas);

    const axisCanvas = document.createElement("canvas");
    axisCanvas.className = "axisCanvas";
    axisCanvas.width = canvasW;
    axisCanvas.height = canvasH;
    axisCanvas.style.width = "100%";
    axisCanvas.style.height = `${height}px`;
    const axisContext = axisCanvas.getContext("2d");
    axisContext.setTransform(dpr, 0, 0, dpr, 0, 0);
    axisContext.font =
      '10.5px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
    componentRoot.appendChild(axisCanvas);

    const drawAxisText = (
      text: string,
      x: number,
      y: number,
      color: string,
    ) => {
      axisContext.save();
      const tw = Math.ceil(text.length * 6.4) + 6;
      axisContext.fillStyle = "rgba(7, 8, 8, 0.92)";
      axisContext.fillRect(Math.floor(x) - 3, Math.floor(y) - 10, tw, 13);
      axisContext.fillStyle = color;
      axisContext.fillText(text, x, y);
      axisContext.restore();
    };

    // draw horizontal axis (time) inside plot area
    const [niceT, digitT] = AnalyzeService.roundToNearestNiceNumber(
      timeSpan / 10,
    );
    const dx = plotW / Math.max(1e-9, timeSpan);
    const t0 = Math.ceil(settings.minTime / niceT) * niceT;
    const numTAxis = Math.floor(timeSpan / niceT);
    for (let i = 0; i <= numTAxis; i++) {
      const t = t0 + niceT * i;
      const x = padL + (t - settings.minTime) * dx;

      if (plotRight * (5 / 100) < x && x < plotRight * (95 / 100)) {
        drawAxisText(
          `${t.toFixed(digitT)}`,
          x + 3,
          11,
          appearance.color ? `${appearance.color}dd` : "#d5ebdf",
        );
      }

      axisContext.fillStyle = appearance.color
        ? `${appearance.color}26`
        : "rgba(182, 232, 204, 0.18)";
      for (let j = 0; j < height; j += 6) {
        axisContext.fillRect(Math.floor(x), j, 1, 2);
      }
    }

    // draw vertical axis (amplitude)
    const [niceA, digitA] = AnalyzeService.roundToNearestNiceNumber(
      (settings.maxAmplitude - settings.minAmplitude) /
        (10 * settings.waveformVerticalScale),
    );
    const dy = height / (settings.maxAmplitude - settings.minAmplitude);
    const a0 = Math.ceil(settings.minAmplitude / niceA) * niceA;
    const numAAxis = Math.floor(
      (settings.maxAmplitude - settings.minAmplitude) / niceA,
    );
    for (let i = 0; i <= numAAxis; i++) {
      const a = a0 + niceA * i;
      const y = height - (a - settings.minAmplitude) * dy;
      const isZero = Math.abs(a) < 1e-6;

      if (12 < y && y < height) {
        drawAxisText(
          `${a.toFixed(digitA)}`,
          4,
          y - 2,
          appearance.color
            ? `${appearance.color}dd`
            : isZero
              ? "#eefcf4"
              : "#cde4d7",
        );
      }

      axisContext.fillStyle = appearance.color
        ? `${appearance.color}26`
        : isZero
          ? "rgba(228, 243, 234, 0.36)"
          : "rgba(182, 232, 204, 0.16)";
      if (12 < y && y < height) {
        for (let j = padL; j < plotRight; j += 6) {
          axisContext.fillRect(Math.floor(j), Math.floor(y), 2, 1);
        }
      }
    }

    const startIndex = Math.floor(settings.minTime * sampleRate);
    const endIndex = Math.min(
      Math.floor(settings.maxTime * sampleRate),
      channelData.length,
    );
    const validSamples = Math.max(0, endIndex - startIndex);
    // Time geometry follows the shared view even when this source ends earlier.
    const n = Math.max(0, Math.floor(timeSpan * sampleRate));
    const ar = settings.maxAmplitude - settings.minAmplitude;

    if (n > 0 && ar > 0 && plotW > 0) {
      const ymin = new Float32Array(plotW).fill(Number.POSITIVE_INFINITY);
      const ymax = new Float32Array(plotW).fill(Number.NEGATIVE_INFINITY);
      const maxSamplesPerColumn = 16384;
      const validPeaks = hasValidChannelPeaks(
        appearance.peaks,
        channelData.length,
      )
        ? appearance.peaks
        : undefined;
      for (let col = 0; col < plotW; col++) {
        const t0i = Math.floor((col / plotW) * n);
        const t1i = Math.min(validSamples, Math.ceil(((col + 1) / plotW) * n));
        if (t0i >= t1i) {
          continue;
        }
        if (appearance.envelope) {
          const [lo, hi] = appearance.envelope(
            startIndex + t0i,
            startIndex + t1i,
          );
          ymin[col] = lo;
          ymax[col] = hi;
          continue;
        }
        const span = Math.max(1, t1i - t0i);
        if (validPeaks && span >= validPeaks.blockSize) {
          const [lo, hi] = sampleRangeMinMaxFromPeaks(
            channelData,
            validPeaks,
            startIndex + t0i,
            startIndex + t1i,
          );
          ymin[col] = lo;
          ymax[col] = hi;
          continue;
        }
        const step = Math.max(1, Math.ceil(span / maxSamplesPerColumn));
        for (let k = t0i; k < t1i; k += step) {
          const v = channelData[startIndex + k];
          if (v < ymin[col]) {
            ymin[col] = v;
          }
          if (v > ymax[col]) {
            ymax[col] = v;
          }
        }
      }

      context.fillStyle = waveColor;
      for (let col = 0; col < plotW; col++) {
        const lo = ymin[col];
        const hi = ymax[col];
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
          continue;
        }
        const yLo = height * (1 - (hi - settings.minAmplitude) / ar);
        const yHi = height * (1 - (lo - settings.minAmplitude) / ar);
        let top = Math.min(yLo, yHi);
        let bot = Math.max(yLo, yHi);
        top = Math.max(0, Math.min(height, top));
        bot = Math.max(0, Math.min(height, bot));
        const h = Math.max(1, bot - top);
        context.fillRect(padL + col, top, 1, h);
      }
    }

    if (numOfCh > 1 && appearance.paintChannelLabel !== false) {
      let channelText = "";
      if (appearance.channelLabel) {
        channelText = appearance.channelLabel;
      } else if (numOfCh === 2) {
        channelText = ch === 0 ? "Lch" : "Rch";
      } else {
        channelText = "ch" + String(ch + 1);
      }

      axisContext.font =
        '600 10.5px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
      drawAxisText(channelText, 33, 11, "#e4f3ea");
    }
  }
}
