import "../../styles/figure.css";
import AnalyzeService from "../../services/analyzeService";
import {
  FrequencyScale,
  AnalyzeSettingsProps,
} from "../../services/analyzeSettingsService";
import {
  renderSpectrogramWithSharedWebGL,
  padLogBounds,
} from "./spectrogramRenderer";
import type { FlatSpectrogram } from "../../../shared/stftEssentiaCompute";
import {
  hzToPiecewiseEqualSegmentY,
  piecewiseLogAxisBoundaries,
  hybridHzFromNorm,
  clampFrequencyScaleHybridRatio,
} from "../../../shared/spectrogramFrequencyLayout";

/** GPU texture/canvas safety caps for the supersampled backing store
    (desktop WebGL2 implementations expose ≥ 16384; stay conservative). */
const maxSpectrogramCanvasPx = 8192;
const maxSpectrogramCanvasHeightPx = 4096;

const specAxisLabelColor = "#e4f3ea";
const specAxisGridColor = "rgba(182, 226, 200, 0.24)";

/** Axis label font size (px in backing pixels) keeps the design ratio of
    20px per 600px canvas height at any resolution / dpr. */
function axisFontPx(canvasHeight: number): string {
  return `${Math.max(8, Math.round((canvasHeight / 600) * 18))}px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`;
}

function drawAxisLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
): void {
  ctx.save();
  ctx.shadowColor = "rgba(6, 11, 8, 0.9)";
  ctx.shadowBlur = 4;
  ctx.fillStyle = specAxisLabelColor;
  ctx.fillText(text, x, y);
  ctx.restore();
}

function drawDottedHorizontalGrid(
  ctx: CanvasRenderingContext2D,
  width: number,
  y: number,
): void {
  const step = Math.max(8, Math.round(width / 180));
  const dot = Math.max(2, Math.round(step * 0.25));
  ctx.fillStyle = specAxisGridColor;
  for (let j = 0; j < width; j += step) {
    ctx.fillRect(j, y, dot, 2);
  }
}

function drawDottedVerticalGrid(
  ctx: CanvasRenderingContext2D,
  height: number,
  x: number,
): void {
  const step = Math.max(8, Math.round(height / 80));
  const dot = Math.max(2, Math.round(step * 0.25));
  ctx.fillStyle = specAxisGridColor;
  for (let j = 0; j < height; j += step) {
    ctx.fillRect(x, j, 2, dot);
  }
}

/** Baseline (backing px) that keeps top-row labels fully inside the canvas:
    one font-height plus a small pad, scaled like axisFontPx. A fixed 18px
    baseline put most of the glyphs above the canvas once the backing store
    was supersampled. */
function axisTopLabelBaselinePx(canvasHeight: number): number {
  return Math.max(18, Math.round((canvasHeight / 600) * 26));
}

export interface SpectrogramLabelOptions {
  /** Painted channel tag override (raw source label); omit for legacy text. */
  channelLabel?: string;
  /** `false` when the caller draws the tag as DOM beside the canvas. */
  paintChannelLabel?: boolean;
}

export default class WaveFormComponent {
  private _analyzeService: AnalyzeService;
  private readonly _label: SpectrogramLabelOptions;

  constructor(
    componentRootSelector: string,
    width: number,
    height: number,
    analyzeService: AnalyzeService,
    settings: AnalyzeSettingsProps,
    sampleRate: number,
    ch: number,
    numOfCh: number,
    label: SpectrogramLabelOptions = {},
  ) {
    const componentRoot = document.querySelector(componentRootSelector);
    this._analyzeService = analyzeService;
    this._label = label;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const fullNyquist = sampleRate / 2;
    const freqZoom =
      fullNyquist > 0
        ? fullNyquist /
          Math.max(1e-6, settings.maxFrequency - settings.minFrequency)
        : 1;
    const duration = analyzeService.audioBuffer?.duration ?? 0;
    const timeZoom =
      duration > 0
        ? duration / Math.max(1e-6, settings.maxTime - settings.minTime)
        : 1;
    const zoom = Math.max(freqZoom, timeZoom);
    const backingScale = zoom > 1.25 ? Math.min(dpr * 2, 3.5) : dpr;
    const backingW = Math.min(
      maxSpectrogramCanvasPx,
      Math.max(2, Math.round(width * backingScale)),
    );
    const backingH = Math.min(
      maxSpectrogramCanvasHeightPx,
      Math.max(2, Math.round(height * backingScale)),
    );

    const canvas = document.createElement("canvas");
    canvas.className = "mainCanvas";
    canvas.width = backingW;
    canvas.height = backingH;
    componentRoot.appendChild(canvas);

    const axisCanvas = document.createElement("canvas");
    axisCanvas.className = "axisCanvas";
    axisCanvas.width = backingW;
    axisCanvas.height = backingH;
    componentRoot.appendChild(axisCanvas);

    switch (settings.frequencyScale) {
      case FrequencyScale.Linear:
        this.drawLinearAxis(axisCanvas, settings, ch, numOfCh);
        this.drawSpectrogram(
          canvas,
          sampleRate,
          settings,
          ch,
          FrequencyScale.Linear,
        );
        break;
      case FrequencyScale.Log:
        this.drawLogAxis(axisCanvas, settings, ch, numOfCh);
        this.drawSpectrogram(
          canvas,
          sampleRate,
          settings,
          ch,
          FrequencyScale.Log,
        );
        break;
      case FrequencyScale.Mel:
        this.drawMelAxis(axisCanvas, settings, ch, numOfCh);
        this.drawSpectrogram(
          canvas,
          sampleRate,
          settings,
          ch,
          FrequencyScale.Mel,
        );
        break;
      case FrequencyScale.Hybrid:
        this.drawHybridAxis(axisCanvas, settings, ch, numOfCh);
        this.drawSpectrogram(
          canvas,
          sampleRate,
          settings,
          ch,
          FrequencyScale.Hybrid,
        );
        break;
    }
  }

  private drawSpectrogram(
    canvas: HTMLCanvasElement,
    sampleRate: number,
    settings: AnalyzeSettingsProps,
    ch: number,
    scale: FrequencyScale,
  ) {
    const spectrogram =
      scale === FrequencyScale.Mel
        ? this._analyzeService.getMelSpectrogramFlat(ch, settings)
        : this._analyzeService.getSpectrogramFlat(ch, settings);
    if (spectrogram.frameCount === 0 || spectrogram.binCount === 0) {
      return;
    }

    const fMin = settings.minFrequency;
    const fMax = settings.maxFrequency;
    const eps = 1e-6;
    const logMin = Math.log10(Math.max(fMin, eps));
    const logMax = Math.log10(Math.max(fMax, 1e-6));
    const melMin = AnalyzeService.hzToMel(fMin);
    const melMax = AnalyzeService.hzToMel(fMax);
    const freqMode =
      scale === FrequencyScale.Log
        ? 1
        : scale === FrequencyScale.Mel
          ? 2
          : scale === FrequencyScale.Hybrid
            ? 3
            : 0;
    const hybridRatio = clampFrequencyScaleHybridRatio(
      settings.frequencyScaleHybridRatio,
    );
    const logBounds = piecewiseLogAxisBoundaries(fMin, fMax);
    const { count: logBoundCount, padded: logBoundsPadded } =
      padLogBounds(logBounds);

    try {
      const rendered = renderSpectrogramWithSharedWebGL(
        canvas,
        spectrogram,
        settings.spectrogramAmplitudeLow,
        settings.spectrogramAmplitudeHigh,
        freqMode,
        fMin,
        fMax,
        logMin,
        logMax,
        melMin,
        melMax,
        hybridRatio,
        logBoundCount,
        logBoundsPadded,
      );
      if (rendered) {
        return;
      }
    } catch {
      this._drawSpectrogramCanvas2D(
        canvas,
        sampleRate,
        settings,
        spectrogram,
        scale,
      );
      return;
    }
    this._drawSpectrogramCanvas2D(
      canvas,
      sampleRate,
      settings,
      spectrogram,
      scale,
    );
  }

  private _drawSpectrogramCanvas2D(
    canvas: HTMLCanvasElement,
    sampleRate: number,
    settings: AnalyzeSettingsProps,
    spectrogram: FlatSpectrogram,
    scale: FrequencyScale,
  ) {
    if (scale === FrequencyScale.Linear) {
      this.drawLinearSpectrogram(canvas, sampleRate, settings, spectrogram);
    } else if (scale === FrequencyScale.Log) {
      this.drawLogSpectrogram(canvas, sampleRate, settings, spectrogram);
    } else if (scale === FrequencyScale.Hybrid) {
      this.drawHybridSpectrogram(canvas, sampleRate, settings, spectrogram);
    } else {
      this.drawMelSpectrogram(canvas, sampleRate, settings, spectrogram);
    }
  }

  private drawLinearAxis(
    axisCanvas: HTMLCanvasElement,
    settings: AnalyzeSettingsProps,
    ch: number,
    numOfCh: number,
  ) {
    // draw horizontal axis
    this.drawTimeAxis(axisCanvas, settings);

    // draw vertical axis
    const axisContext = axisCanvas.getContext("2d");
    const width = axisCanvas.width;
    const height = axisCanvas.height;
    axisContext.font = axisFontPx(axisCanvas.height);

    const minFreq = settings.minFrequency;
    const maxFreq = settings.maxFrequency;
    const scale = (maxFreq - minFreq) / height;
    const numAxes = Math.round(10 * settings.spectrogramVerticalScale);
    for (let i = 0; i < numAxes; i++) {
      const freq = minFreq + (i * (maxFreq - minFreq)) / numAxes;
      const y = height - (freq - minFreq) / scale;
      drawAxisLabel(axisContext, `${Math.trunc(freq)}`, 6, y - 4);
      drawDottedHorizontalGrid(axisContext, width, y);
    }

    // draw channel label
    this.drawChannelLabel(axisCanvas, ch, numOfCh);
  }

  private drawLinearSpectrogram(
    canvas: HTMLCanvasElement,
    sampleRate: number,
    settings: AnalyzeSettingsProps,
    spectrogram: FlatSpectrogram,
  ) {
    const context = canvas.getContext("2d", { alpha: false });
    const width = canvas.width;
    const height = canvas.height;
    const stride = spectrogram.fullBinCount ?? spectrogram.binCount;
    const minBin = spectrogram.minBin ?? 0;

    const wholeSampleNum = (settings.maxTime - settings.minTime) * sampleRate;
    const rectWidth = (width * settings.hopSize) / wholeSampleNum;
    const rectHeight = height / spectrogram.binCount;

    for (let i = 0; i < spectrogram.frameCount; i++) {
      const x = i * rectWidth;
      const rowOff = i * stride + minBin;
      for (let j = 0; j < spectrogram.binCount; j++) {
        const y = height - (j + 1) * rectHeight;
        const value = spectrogram.data[rowOff + j];
        context.fillStyle = this._analyzeService.getSpectrogramColor(
          value,
          settings.spectrogramAmplitudeLow,
          settings.spectrogramAmplitudeHigh,
        );
        context.fillRect(x, y, rectWidth, rectHeight);
      }
    }
  }

  private drawLogAxis(
    axisCanvas: HTMLCanvasElement,
    settings: AnalyzeSettingsProps,
    ch: number,
    numOfCh: number,
  ) {
    // draw horizontal axis
    this.drawTimeAxis(axisCanvas, settings);

    // Vertical axis: endpoints fixed at settings min/max Hz; ticks 0 (if allowed), 100, 200, 400, …
    const axisContext = axisCanvas.getContext("2d");
    const width = axisCanvas.width;
    const height = axisCanvas.height;
    axisContext.font = axisFontPx(axisCanvas.height);

    const minF = settings.minFrequency;
    const maxF = settings.maxFrequency;
    const bounds = piecewiseLogAxisBoundaries(minF, maxF);
    const n = bounds.length;
    const segH = n > 1 ? height / (n - 1) : height;
    for (let k = 0; k < n; k++) {
      const y = height - k * segH;
      drawAxisLabel(axisContext, `${Math.trunc(bounds[k])}`, 6, y - 4);
      drawDottedHorizontalGrid(axisContext, width, y);
    }

    // draw channel label
    this.drawChannelLabel(axisCanvas, ch, numOfCh);
  }

  private drawLogSpectrogram(
    canvas: HTMLCanvasElement,
    sampleRate: number,
    settings: AnalyzeSettingsProps,
    spectrogram: FlatSpectrogram,
  ) {
    const context = canvas.getContext("2d", { alpha: false });
    const width = canvas.width;
    const height = canvas.height;
    const stride = spectrogram.fullBinCount ?? spectrogram.binCount;
    const minBin = spectrogram.minBin ?? 0;

    const wholeSampleNum = (settings.maxTime - settings.minTime) * sampleRate;
    const rectWidth = (width * settings.hopSize) / wholeSampleNum;

    const df = sampleRate / settings.windowSize;
    const minF = settings.minFrequency;
    const maxF = settings.maxFrequency;
    const bounds = piecewiseLogAxisBoundaries(minF, maxF);

    const minFreqIndex = Math.floor(settings.minFrequency / df);

    for (let i = 0; i < spectrogram.frameCount; i++) {
      const x = i * rectWidth;
      const rowOff = i * stride + minBin;
      for (let j = 0; j < spectrogram.binCount; j++) {
        const absJ = j + minFreqIndex;
        const freq = absJ * df;
        const prevFreq = Math.max(1e-6, (absJ - 1) * df);
        const y0 = hzToPiecewiseEqualSegmentY(freq, bounds, height);
        const y1 = hzToPiecewiseEqualSegmentY(prevFreq, bounds, height);
        const top = Math.min(y0, y1);
        const rectHeight = Math.max(1, Math.abs(y1 - y0));

        const value = spectrogram.data[rowOff + j];
        context.fillStyle = this._analyzeService.getSpectrogramColor(
          value,
          settings.spectrogramAmplitudeLow,
          settings.spectrogramAmplitudeHigh,
        );
        context.fillRect(x, top, rectWidth, rectHeight);
      }
    }
  }

  private drawHybridAxis(
    axisCanvas: HTMLCanvasElement,
    settings: AnalyzeSettingsProps,
    ch: number,
    numOfCh: number,
  ) {
    // draw horizontal axis
    this.drawTimeAxis(axisCanvas, settings);

    // Vertical axis: even pixel rows, labels from the hybrid Hz mapping so
    // ticks always sit exactly on the grid lines the shader draws.
    const axisContext = axisCanvas.getContext("2d");
    const width = axisCanvas.width;
    const height = axisCanvas.height;
    axisContext.font = axisFontPx(axisCanvas.height);

    const minFreq = settings.minFrequency;
    const maxFreq = settings.maxFrequency;
    const ratio = settings.frequencyScaleHybridRatio;
    const numAxes = Math.round(10 * settings.spectrogramVerticalScale);
    for (let i = 0; i < numAxes; i++) {
      const yNorm = i / numAxes;
      const freq = hybridHzFromNorm(yNorm, minFreq, maxFreq, ratio);
      const y = height - yNorm * height;
      drawAxisLabel(axisContext, `${Math.trunc(freq)}`, 6, y - 4);
      drawDottedHorizontalGrid(axisContext, width, y);
    }

    // draw channel label
    this.drawChannelLabel(axisCanvas, ch, numOfCh);
  }

  private drawHybridSpectrogram(
    canvas: HTMLCanvasElement,
    sampleRate: number,
    settings: AnalyzeSettingsProps,
    spectrogram: FlatSpectrogram,
  ) {
    const context = canvas.getContext("2d", { alpha: false });
    const width = canvas.width;
    const height = canvas.height;
    const stride = spectrogram.fullBinCount ?? spectrogram.binCount;
    const minBin = spectrogram.minBin ?? 0;

    const wholeSampleNum = (settings.maxTime - settings.minTime) * sampleRate;
    const rectWidth = (width * settings.hopSize) / wholeSampleNum;
    const rowH = Math.max(1, Math.round(height / 400));

    const df = sampleRate / settings.windowSize;
    const minFreqIndex = Math.floor(settings.minFrequency / df);
    const numBins = spectrogram.binCount;
    const minF = settings.minFrequency;
    const maxF = settings.maxFrequency;
    const ratio = settings.frequencyScaleHybridRatio;

    for (let i = 0; i < spectrogram.frameCount; i++) {
      const x = i * rectWidth;
      const rowOff = i * stride + minBin;
      for (let yTop = 0; yTop < height; yTop += rowH) {
        const yNorm = 1 - yTop / height;
        const hz = hybridHzFromNorm(yNorm, minF, maxF, ratio);
        const bin = Math.min(
          Math.max(0, Math.round(hz / df) - minFreqIndex),
          numBins - 1,
        );
        context.fillStyle = this._analyzeService.getSpectrogramColor(
          spectrogram.data[rowOff + bin],
          settings.spectrogramAmplitudeLow,
          settings.spectrogramAmplitudeHigh,
        );
        context.fillRect(x, yTop, rectWidth, rowH);
      }
    }
  }

  private drawMelAxis(
    axisCanvas: HTMLCanvasElement,
    settings: AnalyzeSettingsProps,
    ch: number,
    numOfCh: number,
  ) {
    // draw horizontal axis
    this.drawTimeAxis(axisCanvas, settings);

    // draw vertical axis
    const axisContext = axisCanvas.getContext("2d");
    const width = axisCanvas.width;
    const height = axisCanvas.height;
    axisContext.font = axisFontPx(axisCanvas.height);

    const numAxes = Math.round(10 * settings.spectrogramVerticalScale);
    const minMel = AnalyzeService.hzToMel(settings.minFrequency);
    const maxMel = AnalyzeService.hzToMel(settings.maxFrequency);
    const melSpan = maxMel - minMel;
    if (melSpan <= 0) {
      this.drawChannelLabel(axisCanvas, ch, numOfCh);
      return;
    }
    for (let i = 0; i <= numAxes; i++) {
      const mel = minMel + (i * melSpan) / numAxes;
      const f = AnalyzeService.melToHz(mel);
      const y = height - ((mel - minMel) / melSpan) * height;
      drawAxisLabel(axisContext, `${Math.trunc(f)}`, 6, y - 4);
      drawDottedHorizontalGrid(axisContext, width, y);
    }

    // draw channel label
    this.drawChannelLabel(axisCanvas, ch, numOfCh);
  }

  private drawMelSpectrogram(
    canvas: HTMLCanvasElement,
    sampleRate: number,
    settings: AnalyzeSettingsProps,
    spectrogram: FlatSpectrogram,
  ) {
    const context = canvas.getContext("2d", { alpha: false });
    const width = canvas.width;
    const height = canvas.height;
    const stride = spectrogram.fullBinCount ?? spectrogram.binCount;
    const minBin = spectrogram.minBin ?? 0;

    const wholeSampleNum = (settings.maxTime - settings.minTime) * sampleRate;
    const rectWidth = (width * settings.hopSize) / wholeSampleNum;
    const rectHeight = height / spectrogram.binCount;

    for (let i = 0; i < spectrogram.frameCount; i++) {
      const x = i * rectWidth;
      const rowOff = i * stride + minBin;
      for (let j = 0; j < spectrogram.binCount; j++) {
        const y = height - (j + 1) * rectHeight;
        const value = spectrogram.data[rowOff + j];
        context.fillStyle = this._analyzeService.getSpectrogramColor(
          value,
          settings.spectrogramAmplitudeLow,
          settings.spectrogramAmplitudeHigh,
        );
        context.fillRect(x, y, rectWidth, rectHeight);
      }
    }
  }

  private drawTimeAxis(
    axisCanvas: HTMLCanvasElement,
    settings: AnalyzeSettingsProps,
  ) {
    const axisContext = axisCanvas.getContext("2d");
    const width = axisCanvas.width;
    const height = axisCanvas.height;
    axisContext.font = axisFontPx(axisCanvas.height);

    const [niceT, digit] = AnalyzeService.roundToNearestNiceNumber(
      (settings.maxTime - settings.minTime) / 10,
    );
    const labelY = axisTopLabelBaselinePx(height);
    const dx = width / (settings.maxTime - settings.minTime);
    const t0 = Math.ceil(settings.minTime / niceT) * niceT;
    const numAxis = Math.floor((settings.maxTime - settings.minTime) / niceT);
    for (let i = 0; i <= numAxis; i++) {
      const t = t0 + niceT * i;
      const x = (t - settings.minTime) * dx;

      if (width * (5 / 100) < x && x < width * (95 / 100)) {
        drawAxisLabel(axisContext, `${t.toFixed(digit)}`, x + 4, labelY);
      } // don't draw near the edge

      drawDottedVerticalGrid(axisContext, height, x);
    }
  }

  private drawChannelLabel(
    axisCanvas: HTMLCanvasElement,
    ch: number,
    numOfCh: number,
  ) {
    if (this._label.paintChannelLabel === false) {
      return;
    }
    const axisContext = axisCanvas.getContext("2d");
    axisContext.font = axisFontPx(axisCanvas.height);

    if (numOfCh > 1) {
      let channelText = "";
      if (this._label.channelLabel) {
        channelText = this._label.channelLabel;
      } else if (numOfCh === 2) {
        channelText = ch === 0 ? "Lch" : "Rch";
      } else {
        channelText = "ch" + String(ch + 1);
      }

      drawAxisLabel(
        axisContext,
        channelText,
        Math.round((axisCanvas.height / 600) * 60),
        axisTopLabelBaselinePx(axisCanvas.height),
      );
    }
  }
}
