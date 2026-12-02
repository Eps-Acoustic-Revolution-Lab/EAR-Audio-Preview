import { EventType } from "../../events";
import Component from "../../component";
import {
  fillDotMatrixBackdrop,
  fillDotMatrixClipped,
  getOscilloscopeTheme,
} from "../../utils/dotMatrixCanvas";
import {
  computeOverlapHex,
  computePairOverlapHex,
} from "../../utils/compareOverlapColor";
import { UI_THEME_CHANGE_EVENT } from "../../utils/uiTheme";
import type { LivePlayback, LiveComparisonInput } from "./liveAnalysisInput";
import { traceColor } from "./liveAnalysisInput";
import type { LiveSettings } from "./liveAnalysisInput";
import { quinticBSplineSmooth } from "../../utils/quinticBSpline";
import { akimaResample } from "../../utils/modifiedAkima";
import { emaDecayFromReleaseDbPerSec } from "../../utils/liveBallistics";
import {
  logFreqs,
  logPoints,
  freqMin,
  freqMax,
  phaseCorrFreqTicks,
  freqToCanvasX,
  hzFromCanvasX,
  logIndexFromHz,
  lerpF32,
  fmtHzLive,
  formatFreqTickLabel,
} from "../../utils/liveLogSpectrumAxis";
import {
  ensureStereoFrameBuffers,
  fetchMonitoringStereoFrame,
  type StereoFrameBuffers,
} from "../../utils/liveStereoFrame";
import { FrequencyPhaseCorrelationEngine } from "../../utils/frequencyPhaseCorrelation";

const corrMin = -1;
const corrMax = 1;
const corrTicks = [1, 0.5, 0, -0.5, -1];
const maxCanvasPx = 4096;
const meterBarW = 10;

/** Matches anti-phase calibrated coral. */
const antiPhaseStroke = "rgba(232, 100, 100, 0.9)";
const antiPhaseFillDeep = "rgba(232, 100, 100, 0.34)";
const antiPhaseFillMid = "rgba(232, 100, 100, 0.14)";

function corrFromCanvasY(y: number, padT: number, drawH: number): number {
  const t = (y - padT) / drawH;
  const tl = Math.max(0, Math.min(1, t));
  return corrMax - tl * (corrMax - corrMin);
}

function clampCorr(v: number): number {
  if (!Number.isFinite(v)) {
    return 0;
  }
  return Math.max(corrMin, Math.min(corrMax, v));
}

export default class PhaseCorrelationSpectrumComponent extends Component {
  private _container: HTMLElement;
  private _canvas: HTMLCanvasElement;
  private _readoutEl: HTMLElement;
  private _playerService: LivePlayback;
  private _analyzeSettingsService: LiveSettings;
  private _rafId = 0;
  private _frameBuffers: StereoFrameBuffers = ensureStereoFrameBuffers(2048);
  private _engine = new FrequencyPhaseCorrelationEngine();
  private _emaRho = new Float32Array(logPoints);
  private _posOverlapScratch = new Float32Array(logPoints);
  private _negOverlapScratch = new Float32Array(logPoints);
  private _broadbandRho = 0;
  private _comparisonTraces = new Map<
    string,
    { revision: string; stamp: number; rho: Float32Array; broadband: number }
  >();
  private _hoverCx = 0;
  private _hoverCy = 0;
  private _hoverClientX = 0;
  private _hoverClientY = 0;
  private _hoverActive = false;

  private _shouldRunRaf(): boolean {
    return (
      (!this._comparison && this._playerService.isPlaying) || this._hoverActive
    );
  }

  private _syncRafToState() {
    if (this._shouldRunRaf()) {
      this._startRaf();
    } else {
      this._stopRaf();
    }
  }

  private _sdkSuspended = false;
  suspend(): void {
    this._sdkSuspended = true;
    this._stopRaf();
  }
  resume(): void {
    this._sdkSuspended = false;
    this._syncRafToState();
    this.resize();
  }
  resize(): void {
    if (!this._sdkSuspended) {
      this._draw();
    }
  }

  constructor(
    containerEl: HTMLElement,
    playerService: LivePlayback,
    analyzeSettingsService: LiveSettings,
    private readonly _comparison?: LiveComparisonInput,
  ) {
    super();
    this._playerService = playerService;
    this._analyzeSettingsService = analyzeSettingsService;
    this._container = containerEl;

    containerEl.innerHTML = `<div class="phaseCorrelationSpectrumComponent">
      <canvas class="phaseCorrelationSpectrum__canvas"></canvas>
      <div class="phaseCorrelationSpectrum__hoverReadout" style="visibility:hidden" aria-live="polite"></div>
    </div>`;
    this._canvas = containerEl.querySelector(
      ".phaseCorrelationSpectrum__canvas",
    );
    this._readoutEl = containerEl.querySelector(
      ".phaseCorrelationSpectrum__hoverReadout",
    ) as HTMLElement;

    this._addEventlistener(
      containerEl,
      EventType.MOUSE_MOVE,
      (e: MouseEvent) => {
        const r = this._canvas.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) {
          return;
        }
        this._hoverActive = true;
        this._hoverClientX = e.clientX;
        this._hoverClientY = e.clientY;
        this._hoverCx = (e.clientX - r.left) * (this._canvas.width / r.width);
        this._hoverCy = (e.clientY - r.top) * (this._canvas.height / r.height);
        this._syncRafToState();
      },
    );
    this._addEventlistener(containerEl, "mouseleave", () => {
      this._hoverActive = false;
      this._readoutEl.style.visibility = "hidden";
      this._draw();
      this._syncRafToState();
    });

    this._addEventlistener(playerService, EventType.UPDATE_IS_PLAYING, () => {
      this._syncRafToState();
    });

    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_LIVE_ANALYSIS_FFT_SIZE,
      () => {
        this._frameBuffers = ensureStereoFrameBuffers(
          analyzeSettingsService.liveAnalysisFftSize,
        );
      },
    );

    if (_comparison) {
      const redraw = () => {
        if (containerEl.clientWidth > 0 && containerEl.clientHeight > 0) {
          this._draw();
        }
      };
      this._register({ dispose: _comparison.subscribe(redraw) });
    }
    this._addEventlistener(window, UI_THEME_CHANGE_EVENT, () => {
      if (containerEl.clientWidth > 0) {
        this._draw();
      }
    });
    this._syncRafToState();
  }

  private _startRaf() {
    if (this._sdkSuspended) {
      return;
    }
    if (!this._shouldRunRaf() || this._rafId) {
      return;
    }
    const loop = () => {
      this._draw();
      if (this._shouldRunRaf()) {
        this._rafId = requestAnimationFrame(loop);
      } else {
        this._rafId = 0;
      }
    };
    this._rafId = requestAnimationFrame(loop);
  }

  private _stopRaf() {
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = 0;
    }
  }

  private _draw() {
    if (this._sdkSuspended) {
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    const cssW = Math.max(1, Math.floor(this._container.clientWidth));
    const cssH = Math.max(1, Math.floor(this._container.clientHeight));
    const w = Math.min(maxCanvasPx, Math.max(1, Math.round(cssW * dpr)));
    const h = Math.min(maxCanvasPx, Math.max(1, Math.round(cssH * dpr)));
    if (this._canvas.width !== w || this._canvas.height !== h) {
      this._canvas.width = w;
      this._canvas.height = h;
    }
    const ctx = this._canvas.getContext("2d");
    if (!ctx || w <= 0 || h <= 0) {
      return;
    }

    const padL = 28 * dpr;
    const padB = 16 * dpr;
    const padT = 6 * dpr;
    const padR = (meterBarW + 22) * dpr;
    const drawW = w - padL - padR;
    const drawH = h - padB - padT;

    const theme = getOscilloscopeTheme();
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = theme.canvasBg;
    ctx.fillRect(0, 0, w, h);

    if (drawW <= 0 || drawH <= 0) {
      return;
    }

    fillDotMatrixBackdrop(ctx, padL, padT, drawW, drawH, dpr, theme.dotGrid);

    const corrToY = (c: number) =>
      padT + ((corrMax - c) / (corrMax - corrMin)) * drawH;
    const zeroY = corrToY(0);

    const snapshot = this._comparison?.snapshot();
    const frame = this._comparison
      ? null
      : fetchMonitoringStereoFrame(
          this._playerService,
          this._analyzeSettingsService.liveMonitoringMode,
          this._frameBuffers,
        );

    if (frame) {
      const { srcXs, srcYs, broadbandRho } = this._engine.computeRhoPerBin(
        frame.mixL,
        frame.mixR,
        frame.sampleRate,
      );

      if (srcXs.length >= 2) {
        const resampled = akimaResample(srcXs, srcYs, logFreqs);
        const inst = quinticBSplineSmooth(resampled);
        const decay = emaDecayFromReleaseDbPerSec(
          this._analyzeSettingsService.liveSpectrumReleaseDbPerSec,
        );

        for (let i = 0; i < logPoints; i++) {
          const v = clampCorr(inst[i]);
          this._emaRho[i] = decay * this._emaRho[i] + (1 - decay) * v;
        }

        const bbDecay = emaDecayFromReleaseDbPerSec(
          this._analyzeSettingsService.liveSpectrumReleaseDbPerSec,
        );
        this._broadbandRho =
          bbDecay * this._broadbandRho + (1 - bbDecay) * broadbandRho;
      }
    }

    const drawGridLines = () => {
      ctx.strokeStyle = theme.gridLine;
      ctx.lineWidth = 1;
      ctx.setLineDash([2 * dpr, 4 * dpr]);
      for (const c of corrTicks) {
        const y = corrToY(c);
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + drawW, y);
        ctx.stroke();
      }
      for (const f of phaseCorrFreqTicks) {
        if (f < freqMin || f > freqMax) {
          continue;
        }
        const x = freqToCanvasX(f, padL, drawW);
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + drawH);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      ctx.strokeStyle = theme.zeroLine;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, zeroY);
      ctx.lineTo(padL + drawW, zeroY);
      ctx.stroke();
    };
    drawGridLines();

    ctx.fillStyle = theme.axisText;
    ctx.font = `${8.5 * dpr}px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`;

    ctx.textAlign = "left";
    for (const c of corrTicks) {
      const label = c === 1 || c === -1 ? String(c) : String(c);
      ctx.fillText(label, padL + drawW + 4 * dpr, corrToY(c) + 3 * dpr);
    }

    ctx.textAlign = "center";
    for (const f of phaseCorrFreqTicks) {
      if (f < freqMin || f > freqMax) {
        continue;
      }
      ctx.fillText(
        formatFreqTickLabel(f),
        freqToCanvasX(f, padL, drawW),
        padT + drawH + 11 * dpr,
      );
    }

    const xAt = (i: number) => freqToCanvasX(logFreqs[i], padL, drawW);

    const drawFills = (
      rhoValues = this._emaRho,
      color: string | null = null,
    ) => {
      const inPhaseFill = ctx.createLinearGradient(0, padT, 0, zeroY);
      inPhaseFill.addColorStop(
        0,
        traceColor(color, 0.24, `rgba(${theme.accentRgb}, 0.34)`),
      );
      inPhaseFill.addColorStop(
        1,
        traceColor(color, 0.08, `rgba(${theme.accentRgb}, 0.12)`),
      );
      ctx.fillStyle = inPhaseFill;
      ctx.beginPath();
      ctx.moveTo(xAt(0), zeroY);
      for (let i = 0; i < logPoints; i++) {
        const rho = clampCorr(rhoValues[i]);
        ctx.lineTo(xAt(i), corrToY(Math.max(0, rho)));
      }
      ctx.lineTo(xAt(logPoints - 1), zeroY);
      ctx.closePath();
      ctx.fill();
      fillDotMatrixClipped(
        ctx,
        padL,
        padT,
        drawW,
        zeroY - padT,
        dpr,
        traceColor(color, 0.3, theme.hatchGreen),
        4,
        1.5,
      );

      const antiPhaseFill = ctx.createLinearGradient(0, zeroY, 0, padT + drawH);
      antiPhaseFill.addColorStop(0, traceColor(color, 0.08, antiPhaseFillMid));
      antiPhaseFill.addColorStop(1, traceColor(color, 0.24, antiPhaseFillDeep));
      ctx.fillStyle = antiPhaseFill;
      ctx.beginPath();
      ctx.moveTo(xAt(0), zeroY);
      for (let i = 0; i < logPoints; i++) {
        const rho = clampCorr(rhoValues[i]);
        ctx.lineTo(xAt(i), corrToY(Math.min(0, rho)));
      }
      ctx.lineTo(xAt(logPoints - 1), zeroY);
      ctx.closePath();
      ctx.fill();
      fillDotMatrixClipped(
        ctx,
        padL,
        zeroY,
        drawW,
        padT + drawH - zeroY,
        dpr,
        traceColor(color, 0.26, theme.hatchCoral),
        4,
        1.5,
      );
    };

    const drawOverlapRegion = (
      posEnvelope: Float32Array,
      negEnvelope: Float32Array,
      overlapColor: string,
    ) => {
      // Positive intersection zone: punch muddy stack underneath, then paint harmonic complement
      let hasPos = false;
      for (let i = 0; i < logPoints; i++) {
        if (posEnvelope[i] > 0.002) {
          hasPos = true;
          break;
        }
      }
      if (hasPos) {
        ctx.beginPath();
        ctx.moveTo(xAt(0), zeroY);
        for (let i = 0; i < logPoints; i++) {
          ctx.lineTo(xAt(i), corrToY(posEnvelope[i]));
        }
        ctx.lineTo(xAt(logPoints - 1), zeroY);
        ctx.closePath();
        ctx.fillStyle = theme.canvasBg;
        ctx.fill();
        const ovPosGrad = ctx.createLinearGradient(0, padT, 0, zeroY);
        ovPosGrad.addColorStop(0, traceColor(overlapColor, 0.34, overlapColor));
        ovPosGrad.addColorStop(1, traceColor(overlapColor, 0.12, overlapColor));
        ctx.fillStyle = ovPosGrad;
        ctx.fill();
        fillDotMatrixClipped(
          ctx,
          padL,
          padT,
          drawW,
          zeroY - padT,
          dpr,
          traceColor(overlapColor, 0.44, overlapColor),
          4,
          1.5,
        );
      }

      // Negative intersection zone
      let hasNeg = false;
      for (let i = 0; i < logPoints; i++) {
        if (negEnvelope[i] < -0.002) {
          hasNeg = true;
          break;
        }
      }
      if (hasNeg) {
        ctx.beginPath();
        ctx.moveTo(xAt(0), zeroY);
        for (let i = 0; i < logPoints; i++) {
          ctx.lineTo(xAt(i), corrToY(negEnvelope[i]));
        }
        ctx.lineTo(xAt(logPoints - 1), zeroY);
        ctx.closePath();
        ctx.fillStyle = theme.canvasBg;
        ctx.fill();
        const ovNegGrad = ctx.createLinearGradient(0, zeroY, 0, padT + drawH);
        ovNegGrad.addColorStop(0, traceColor(overlapColor, 0.12, overlapColor));
        ovNegGrad.addColorStop(1, traceColor(overlapColor, 0.34, overlapColor));
        ctx.fillStyle = ovNegGrad;
        ctx.fill();
        fillDotMatrixClipped(
          ctx,
          padL,
          zeroY,
          drawW,
          padT + drawH - zeroY,
          dpr,
          traceColor(overlapColor, 0.4, overlapColor),
          4,
          1.5,
        );
      }
    };

    const drawStroke = (
      rhoValues = this._emaRho,
      color: string | null = null,
    ) => {
      const yAt = (i: number) => corrToY(clampCorr(rhoValues[i]));
      ctx.lineWidth = 1.25 * dpr;
      ctx.lineJoin = "round";
      for (let i = 1; i < logPoints; i++) {
        const r0 = clampCorr(rhoValues[i - 1]);
        const r1 = clampCorr(rhoValues[i]);
        const x0 = xAt(i - 1);
        const x1 = xAt(i);
        const y0 = yAt(i - 1);
        const y1 = yAt(i);

        const drawSeg = (
          sx: number,
          sy: number,
          ex: number,
          ey: number,
          positive: boolean,
        ) => {
          ctx.strokeStyle = traceColor(
            color,
            positive ? 0.95 : 0.65,
            positive ? `rgba(${theme.accentGlowRgb}, 0.95)` : antiPhaseStroke,
          );
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(ex, ey);
          ctx.stroke();
        };

        if (r0 >= 0 && r1 >= 0) {
          drawSeg(x0, y0, x1, y1, true);
        } else if (r0 <= 0 && r1 <= 0) {
          drawSeg(x0, y0, x1, y1, false);
        } else {
          const t = r0 / (r0 - r1);
          const xc = x0 + t * (x1 - x0);
          drawSeg(x0, y0, xc, zeroY, r0 >= 0);
          drawSeg(xc, zeroY, x1, y1, r1 >= 0);
        }
      }
    };

    const drawCurves = (
      rhoValues = this._emaRho,
      color: string | null = null,
    ) => {
      drawFills(rhoValues, color);
      drawStroke(rhoValues, color);
    };

    if (snapshot) {
      const ids = new Set(snapshot.tracks.map((track) => track.id));
      for (const id of this._comparisonTraces.keys()) {
        if (!ids.has(id)) {
          this._comparisonTraces.delete(id);
        }
      }
      const prepared: Array<{
        color: string;
        rho: Float32Array;
        lowHz: number;
        highHz: number;
      }> = [];
      for (const track of snapshot.tracks) {
        let state = this._comparisonTraces.get(track.id);
        if (!state || state.revision !== track.revision) {
          state = {
            revision: track.revision,
            stamp: -1,
            rho: new Float32Array(logPoints),
            broadband: 0,
          };
          this._comparisonTraces.set(track.id, state);
        }
        if (state.stamp !== snapshot.revision) {
          let count = 0;
          while (
            count < track.phaseRho.length &&
            track.frequencies[count] <= track.sampleRate / 2
          ) {
            count++;
          }
          if (count >= 2) {
            const inst = quinticBSplineSmooth(
              akimaResample(
                track.frequencies.subarray(0, count),
                Float32Array.from(track.phaseRho.subarray(0, count), clampCorr),
                logFreqs,
              ),
            );
            const decay = emaDecayFromReleaseDbPerSec(
              this._analyzeSettingsService.liveSpectrumReleaseDbPerSec,
            );
            for (let i = 0; i < logPoints; i++) {
              state.rho[i] =
                decay * state.rho[i] + (1 - decay) * clampCorr(inst[i]);
            }
            state.broadband =
              decay * state.broadband + (1 - decay) * track.broadbandRho;
          }
          state.stamp = snapshot.revision;
        }
        prepared.push({
          color: track.color,
          rho: state.rho,
          lowHz: Math.max(freqMin, track.frequencies[0] ?? freqMin),
          highHz: Math.min(freqMax, track.sampleRate / 2),
        });
      }

      const clipBand = (lowHz: number, highHz: number): boolean => {
        if (highHz <= lowHz) {
          return false;
        }
        const lowX = freqToCanvasX(lowHz, padL, drawW);
        const highX = freqToCanvasX(highHz, padL, drawW);
        if (highX <= lowX) {
          return false;
        }
        ctx.beginPath();
        ctx.rect(lowX, padT, highX - lowX, drawH);
        ctx.clip();
        return true;
      };

      // Pass 1: individual track fills
      for (const item of prepared) {
        ctx.save();
        if (clipBand(item.lowHz, item.highHz)) {
          drawFills(item.rho, item.color);
        }
        ctx.restore();
      }

      // Pass 2: color-wheel harmonic overlap shading for intersecting regions
      if (prepared.length >= 2) {
        const posOv = this._posOverlapScratch;
        const negOv = this._negOverlapScratch;
        for (let a = 0; a < prepared.length; a++) {
          for (let b = a + 1; b < prepared.length; b++) {
            const ta = prepared[a];
            const tb = prepared[b];
            const lowHz = Math.max(ta.lowHz, tb.lowHz);
            const highHz = Math.min(ta.highHz, tb.highHz);
            if (highHz <= lowHz) {
              continue;
            }
            for (let i = 0; i < logPoints; i++) {
              const ra = clampCorr(ta.rho[i]);
              const rb = clampCorr(tb.rho[i]);
              posOv[i] = Math.min(Math.max(0, ra), Math.max(0, rb));
              negOv[i] = Math.max(Math.min(0, ra), Math.min(0, rb));
            }
            ctx.save();
            if (clipBand(lowHz, highHz)) {
              drawOverlapRegion(
                posOv,
                negOv,
                computePairOverlapHex(ta.color, tb.color),
              );
            }
            ctx.restore();
          }
        }
        // Global 3+ track common intersection tint
        if (prepared.length >= 3) {
          const allLow = Math.max(...prepared.map((p) => p.lowHz));
          const allHigh = Math.min(...prepared.map((p) => p.highHz));
          if (allHigh > allLow) {
            for (let i = 0; i < logPoints; i++) {
              let minPos = 1;
              let maxNeg = -1;
              for (const p of prepared) {
                const r = clampCorr(p.rho[i]);
                minPos = Math.min(minPos, Math.max(0, r));
                maxNeg = Math.max(maxNeg, Math.min(0, r));
              }
              posOv[i] = minPos;
              negOv[i] = maxNeg;
            }
            ctx.save();
            if (clipBand(allLow, allHigh)) {
              drawOverlapRegion(
                posOv,
                negOv,
                computeOverlapHex(prepared.map((p) => p.color)),
              );
            }
            ctx.restore();
          }
        }
        // Re-draw calibration grid + rho=0 axis cleanly over overlap fills before strokes
        drawGridLines();
      }

      // Pass 3: crisp track outlines on top
      for (const item of prepared) {
        ctx.save();
        if (clipBand(item.lowHz, item.highHz)) {
          drawStroke(item.rho, item.color);
        }
        ctx.restore();
      }
    } else if (!this._comparison) {
      drawCurves();
    }

    const barX = padL + drawW + 14 * dpr;
    const barW = 6 * dpr;
    const barTop = padT;
    const barH = drawH;
    ctx.fillStyle = "rgba(255,255,255,0.08)";
    ctx.fillRect(barX, barTop, barW, barH);
    const drawBar = (
      value: number,
      x: number,
      width: number,
      color: string | null = null,
    ) => {
      const theme = getOscilloscopeTheme();
      const bb = clampCorr(value),
        top = bb >= 0 ? corrToY(bb) : zeroY,
        bottom = bb >= 0 ? zeroY : corrToY(bb);
      ctx.fillStyle = traceColor(
        color,
        0.85,
        bb >= 0 ? `rgba(${theme.accentRgb}, 0.84)` : antiPhaseStroke,
      );
      ctx.fillRect(x, top, width, bottom - top);
    };
    if (snapshot) {
      const width = barW / Math.max(1, snapshot.tracks.length);
      snapshot.tracks.forEach((track, i) =>
        drawBar(
          this._comparisonTraces.get(track.id)?.broadband ?? 0,
          barX + i * width,
          width,
          track.color,
        ),
      );
    } else {
      drawBar(this._broadbandRho, barX, barW);
    }

    if (this._hoverActive && drawW > 0 && drawH > 0) {
      const mx = this._hoverCx;
      const my = this._hoverCy;
      const hx = Math.min(padL + drawW, Math.max(padL, mx));
      const hy = Math.min(padT + drawH, Math.max(padT, my));
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.82)";
      ctx.lineWidth = 1 * dpr;
      ctx.beginPath();
      ctx.moveTo(hx, padT);
      ctx.lineTo(hx, padT + drawH);
      ctx.moveTo(padL, hy);
      ctx.lineTo(padL + drawW, hy);
      ctx.stroke();
      ctx.restore();

      const hz = hzFromCanvasX(mx, padL, drawW);
      const corrY = corrFromCanvasY(my, padT, drawH);
      const li = logIndexFromHz(hz);
      const rhoStr = lerpF32(this._emaRho, li, 0).toFixed(2);
      this._readoutEl.style.visibility = "visible";
      this._readoutEl.innerHTML = `${fmtHzLive(hz)}<br>ρ ${rhoStr}<br>Y ${corrY.toFixed(2)}<br>BB ${this._broadbandRho.toFixed(2)}`;
      if (snapshot) {
        this._readoutEl.textContent = `${fmtHzLive(hz)} · Y ${corrY.toFixed(2)}`;
        for (const track of snapshot.tracks) {
          const state = this._comparisonTraces.get(track.id),
            row = document.createElement("div");
          row.style.color = track.color;
          row.textContent = `${track.name} · ${hz > track.sampleRate / 2 || !state ? "—" : `ρ ${lerpF32(state.rho, li, 0).toFixed(2)} · broadband ${state.broadband.toFixed(2)}`}`;
          this._readoutEl.append(row);
        }
      }
      this._readoutEl.style.left = `${Math.min(
        this._hoverClientX + 12,
        window.innerWidth - this._readoutEl.offsetWidth - 8,
      )}px`;
      this._readoutEl.style.top = `${Math.max(4, this._hoverClientY - this._readoutEl.offsetHeight - 10)}px`;
    } else {
      this._readoutEl.style.visibility = "hidden";
    }
  }

  override dispose() {
    this._sdkSuspended = true;
    this._stopRaf();
    this._comparisonTraces.clear();
    super.dispose();
  }
}
