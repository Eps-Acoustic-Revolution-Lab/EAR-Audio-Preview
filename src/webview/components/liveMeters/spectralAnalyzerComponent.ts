import SpectralDescriptorLane from "./spectralDescriptorLane";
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
import { aWeightDb } from "../../../shared/aWeighting";
import { EventType } from "../../events";
import Component from "../../component";
import type {
  LivePlayback,
  LiveComparisonInput,
  LiveTrackFrame,
} from "./liveAnalysisInput";
import { traceColor } from "./liveAnalysisInput";
import type { LiveSettings } from "./liveAnalysisInput";
import { quinticBSplineSmoothInto } from "../../utils/quinticBSpline";
import { akimaResampleInto } from "../../utils/modifiedAkima";
import {
  emaDecayFromReleaseDbPerSec,
  peakFallDbPerFrameFromRelease,
} from "../../utils/liveBallistics";
import {
  monitoringGainsForMode,
  spectrumTiltDbAboveFloor,
  applyMonitoringToTimeDomain,
} from "../../utils/liveMonitoring";
import {
  buildPazBandLayout,
  buildCqtCacheFromLayout,
  pazCacheValid,
  goertzelCqt,
  CQT_AXIS_START_HZ,
  type PazBandLayout,
  type CqtCache,
} from "../../utils/goertzelCqt";
import {
  smoothPeakDisplayAlongBinsInto,
  stepSpectralPeakDisplay,
} from "../../utils/spectralPeakDisplay";
import {
  lerpF32,
  fmtHzLive,
  formatFreqTickLabel,
  freqToCanvasXParam,
  hzFromCanvasXParam,
  logIndexFromHzParam,
  logFreqPointsParam,
  fftSpectrumFreqTicksForSr,
  cqtSpectrumFreqTicksForSr,
} from "../../utils/liveLogSpectrumAxis";

const dbFloor = -90;
const dbCeil = 0;
const dbTicks = [0, -12, -24, -36, -48, -60, -90];
const maxCanvasPx = 4096;

function dbFromCanvasY(y: number, padT: number, drawH: number): number {
  const t = (y - padT) / drawH;
  const tl = Math.max(0, Math.min(1, t));
  return dbFloor + (1 - tl) * (dbCeil - dbFloor);
}
export default class SpectralAnalyzerComponent extends Component {
  private _descriptorLane: SpectralDescriptorLane;
  private _container: HTMLElement;
  private _canvas: HTMLCanvasElement;
  private _readoutEl: HTMLElement;
  private _playerService: LivePlayback;
  private _analyzeSettingsService: LiveSettings;
  private _rafId: number = 0;
  private _bufL: Float32Array = new Float32Array(1024);
  private _bufR: Float32Array = new Float32Array(1024);

  // ── Dynamic state arrays (sized to _numPoints: 300 for FFT, numBins for CQT) ──
  private _emaPeakLogical = new Float32Array(0);
  /** Smoothed toward {@link _emaPeakLogical} for stroked outline + readout (reduces spatial kinks across bins). */
  private _emaPeakDisplay = new Float32Array(0);
  /** Temp for one pass of {@link smoothPeakDisplayAlongBinsInto}. */
  private _peakSpatialScratch = new Float32Array(0);
  private _emaRms = new Float32Array(0);
  /** Wall-clock expiry (ms since `performance.now()` origin) after last peak crest; decay only after this time. */
  private _peakHoldUntilMs = new Float64Array(0);

  private _hoverCx = 0;
  private _hoverCy = 0;
  private _hoverClientX = 0;
  private _hoverClientY = 0;
  private _hoverActive = false;
  private _cqtCache: CqtCache | null = null;
  private _cqtDbBuf: Float32Array = new Float32Array(0);
  private _nativeCqtLayout: {
    sampleRate: number;
    lf: number;
    layout: PazBandLayout;
  } | null = null;
  private _timeBufL: Float32Array = new Float32Array(0);
  private _timeBufR: Float32Array = new Float32Array(0);
  private _timeMixL: Float32Array = new Float32Array(0);
  private _timeMixR: Float32Array = new Float32Array(0);

  // ── Dynamic axis state ──
  private static readonly _fftFreqMin = 10;
  private static readonly _fftLogPoints = 300;

  private _pazLayout: PazBandLayout | null = null;
  private _pazLfRes = 0;
  private _pazFreqMax = 0;
  private _cqtRenderFreqs: Float64Array | null = null;
  private _cqtRenderSr = 0;

  private _axisMin = 10;
  private _axisMax = 20000;
  private _numPoints = 0;

  // Per-frame scratch buffers (reused across RAF ticks to avoid GC churn).
  private _fftSrcXs: Float64Array = new Float64Array(0);
  private _fftSrcYs: Float64Array = new Float64Array(0);
  private _cqtSrcXs: Float64Array = new Float64Array(0);
  private _cqtSrcYs: Float64Array = new Float64Array(0);
  private _resampleOut: Float32Array = new Float32Array(0);
  private _smoothOut: Float32Array = new Float32Array(0);
  private _overlapDbScratch: Float32Array = new Float32Array(0);
  /** X-positions for curve control points: logFreqs(300) for both FFT and CQT. */
  private _curveFreqs: Float64Array = new Float64Array(0);
  private _fftLogFreqs: Float64Array | null = null;
  private _fftSampleRate = 0;
  private _comparisonTraces = new Map<
    string,
    {
      state: ReturnType<SpectralAnalyzerComponent["_captureTraceState"]>;
      stamp: number;
      track: LiveTrackFrame;
    }
  >();

  private _captureTraceState() {
    return {
      _emaPeakLogical: this._emaPeakLogical,
      _emaPeakDisplay: this._emaPeakDisplay,
      _peakSpatialScratch: this._peakSpatialScratch,
      _emaRms: this._emaRms,
      _peakHoldUntilMs: this._peakHoldUntilMs,
      _cqtCache: this._cqtCache,
      _cqtDbBuf: this._cqtDbBuf,
      _nativeCqtLayout: this._nativeCqtLayout,
      _cqtSrcXs: this._cqtSrcXs,
      _cqtSrcYs: this._cqtSrcYs,
      _timeBufL: this._timeBufL,
      _timeBufR: this._timeBufR,
      _timeMixL: this._timeMixL,
      _timeMixR: this._timeMixR,
    };
  }
  private _comparisonFrame(track: LiveTrackFrame, cqt: boolean): Float32Array {
    if (cqt) {
      return this._computeCqtFrame(null, track);
    }
    let count = 0;
    while (
      count < track.spectrumDb.length &&
      Number.isFinite(track.spectrumDb[count])
    ) {
      count++;
    }
    this._ensureCurveScratch();
    if (count < 2) {
      this._smoothOut.fill(dbFloor);
      return this._smoothOut;
    }
    akimaResampleInto(
      track.frequencies.subarray(0, count),
      track.spectrumDb.subarray(0, count),
      this._curveFreqs,
      this._resampleOut,
    );
    quinticBSplineSmoothInto(this._resampleOut, this._smoothOut);
    return this._smoothOut;
  }

  /** Keep animating while playing or while the pointer is over the plot (crosshair / readout when paused). */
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

    containerEl.innerHTML = `<div class="spectralAnalyzerComponent">
      <canvas class="spectralAnalyzer__canvas"></canvas>
      <div class="spectralAnalyzer__hoverReadout" style="visibility:hidden" aria-live="polite"></div>
    </div>`;
    this._descriptorLane = this._register(
      new SpectralDescriptorLane(
        containerEl.querySelector(".spectralAnalyzerComponent"),
        playerService,
        analyzeSettingsService,
        _comparison,
      ),
    );
    this._canvas = containerEl.querySelector(".spectralAnalyzer__canvas");
    this._readoutEl = containerEl.querySelector(
      ".spectralAnalyzer__hoverReadout",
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
      // Redraw once: stopping RAF cancels the next frame, which would otherwise
      // leave the last crosshair painted on the canvas.
      this._draw();
      this._syncRafToState();
    });

    this._addEventlistener(containerEl, "dblclick", () => {
      this._emaPeakLogical.fill(dbFloor);
      this._emaPeakDisplay.fill(dbFloor);
      for (const trace of this._comparisonTraces.values()) {
        trace.state._emaPeakLogical.fill(dbFloor);
        trace.state._emaPeakDisplay.fill(dbFloor);
      }
    });

    this._addEventlistener(playerService, EventType.UPDATE_IS_PLAYING, () => {
      this._descriptorLane.update(true);
      this._syncRafToState();
    });

    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_LIVE_SPECTRUM_MODE,
      () => {
        this._comparisonTraces.clear();
        this._resetBallistics();
        this._cqtCache = null;
        this._syncRafToState();
        if (this._comparison && containerEl.clientWidth > 0) {
          this._draw();
        }
      },
    );
    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_LIVE_CQT_LF_RES,
      () => {
        this._cqtCache = null;
        this._pazLayout = null;
        this._cqtRenderFreqs = null;
        this._comparisonTraces.clear();
        this._resetBallistics();
        if (this._comparison && containerEl.clientWidth > 0) {
          this._draw();
        }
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

  private _ensureArraySize(n: number): void {
    if (this._emaRms.length === n) {
      return;
    }
    this._numPoints = n;
    this._emaPeakLogical = new Float32Array(n);
    this._emaPeakDisplay = new Float32Array(n);
    this._peakSpatialScratch = new Float32Array(n);
    this._emaRms = new Float32Array(n);
    this._peakHoldUntilMs = new Float64Array(n);
    this._resetBallistics();
  }

  private _resetBallistics(): void {
    if (this._emaRms.length === 0) {
      return;
    }
    this._emaPeakLogical.fill(dbFloor);
    this._emaPeakDisplay.fill(dbFloor);
    this._peakSpatialScratch.fill(0);
    this._emaRms.fill(dbFloor);
    this._peakHoldUntilMs.fill(0);
  }

  /** Resize resample/smooth outputs to follow the active curve grid. */
  private _ensureCurveScratch(): void {
    const n = this._curveFreqs.length;
    if (this._resampleOut.length !== n) {
      this._resampleOut = new Float32Array(n);
      this._smoothOut = new Float32Array(n);
    }
  }

  /** Recompute axis range, point count, and curve-point frequencies for the current mode + sample rate. */
  private _configureAxis(isCqt: boolean, sampleRate: number): void {
    const nyquist = sampleRate / 2;

    if (isCqt) {
      const lfRes = this._analyzeSettingsService.liveCqtLfRes;
      if (
        !this._pazLayout ||
        this._pazLfRes !== lfRes ||
        this._pazFreqMax !== nyquist
      ) {
        this._pazLayout = buildPazBandLayout(lfRes, nyquist);
        this._pazLfRes = lfRes;
        this._pazFreqMax = nyquist;
      }
      this._axisMin = CQT_AXIS_START_HZ;
      this._axisMax = nyquist;
      const crossIdx = this._pazLayout.crossoverIdx;
      const numHfPts = SpectralAnalyzerComponent._fftLogPoints - crossIdx;
      this._ensureArraySize(crossIdx + numHfPts);
      if (!this._cqtRenderFreqs || this._cqtRenderSr !== sampleRate) {
        const grid = new Float64Array(crossIdx + numHfPts);
        for (let i = 0; i < crossIdx; i++) {
          grid[i] = this._pazLayout.leftEdges[i];
        }
        const hfStart = this._pazLayout.leftEdges[crossIdx];
        const loHf = Math.log10(hfStart);
        const hiHf = Math.log10(nyquist);
        for (let i = 0; i < numHfPts; i++) {
          grid[crossIdx + i] = Math.pow(
            10,
            loHf + (i / (numHfPts - 1)) * (hiHf - loHf),
          );
        }
        this._cqtRenderFreqs = grid;
        this._cqtRenderSr = sampleRate;
      }
      this._curveFreqs = this._cqtRenderFreqs;
    } else {
      this._axisMin = SpectralAnalyzerComponent._fftFreqMin;
      this._axisMax = nyquist;
      this._ensureArraySize(SpectralAnalyzerComponent._fftLogPoints);
      if (this._fftSampleRate !== sampleRate || !this._fftLogFreqs) {
        this._fftLogFreqs = logFreqPointsParam(
          this._axisMin,
          this._axisMax,
          SpectralAnalyzerComponent._fftLogPoints,
        );
        this._fftSampleRate = sampleRate;
      }
      this._curveFreqs = this._fftLogFreqs;
    }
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

  private _computeFftFrame(analysers: {
    left: import("../../../sdk/core").AnalysisAnalyser;
    right: import("../../../sdk/core").AnalysisAnalyser;
  }): Float32Array {
    const fftSize = analysers.left.fftSize;
    if (this._bufL.length !== fftSize / 2) {
      this._bufL = new Float32Array(fftSize / 2);
      this._bufR = new Float32Array(fftSize / 2);
      this._resetBallistics();
    }

    analysers.left.getFloatFrequencyData(this._bufL);
    analysers.right.getFloatFrequencyData(this._bufR);

    const sampleRate = analysers.left.context.sampleRate;
    const binCount = this._bufL.length;
    const binHz = sampleRate / fftSize;
    const g = monitoringGainsForMode(
      this._analyzeSettingsService.liveMonitoringMode,
    );
    const tilt = this._analyzeSettingsService.liveSpectrumTiltDbPerOct;

    if (this._fftSrcXs.length !== binCount) {
      this._fftSrcXs = new Float64Array(binCount);
      this._fftSrcYs = new Float64Array(binCount);
    }
    const srcXs = this._fftSrcXs;
    const srcYs = this._fftSrcYs;
    for (let k = 0; k < binCount; k++) {
      const f = (k + 0.5) * binHz;
      srcXs[k] = f;
      const dBL = isFinite(this._bufL[k])
        ? Math.max(this._bufL[k], dbFloor)
        : dbFloor;
      const dBR = isFinite(this._bufR[k])
        ? Math.max(this._bufR[k], dbFloor)
        : dbFloor;
      const lLin = Math.pow(10, dBL / 20);
      const rLin = Math.pow(10, dBR / 20);
      const oL = g.ll * lLin + g.rl * rLin;
      const oR = g.lr * lLin + g.rr * rLin;
      const pLin = Math.sqrt(oL * oL + oR * oR) / Math.SQRT2 + 1e-15;
      let db = 20 * Math.log10(pLin);
      db = Math.max(dbFloor, Math.min(dbCeil + 12, db));
      db += spectrumTiltDbAboveFloor(f, tilt, db, dbFloor, 18);
      srcYs[k] = Math.max(dbFloor, Math.min(dbCeil + 12, db));
    }

    this._ensureCurveScratch();
    akimaResampleInto(srcXs, srcYs, this._curveFreqs, this._resampleOut);
    quinticBSplineSmoothInto(this._resampleOut, this._smoothOut);
    return this._smoothOut;
  }

  private _computeCqtFrame(
    analysers: {
      left: import("../../../sdk/core").AnalysisAnalyser;
      right: import("../../../sdk/core").AnalysisAnalyser;
    },
    track?: LiveTrackFrame,
  ): Float32Array {
    const fftSize = track ? track.left.length : analysers.left.fftSize;
    const sampleRate = track
      ? track.sampleRate
      : analysers.left.context.sampleRate;
    if (
      track &&
      (!this._nativeCqtLayout ||
        this._nativeCqtLayout.sampleRate !== sampleRate ||
        this._nativeCqtLayout.lf !== this._analyzeSettingsService.liveCqtLfRes)
    ) {
      this._nativeCqtLayout = {
        sampleRate,
        lf: this._analyzeSettingsService.liveCqtLfRes,
        layout: buildPazBandLayout(
          this._analyzeSettingsService.liveCqtLfRes,
          sampleRate / 2,
        ),
      };
    }
    const layout = track ? this._nativeCqtLayout.layout : this._pazLayout!;
    const numBins = layout.numBins;

    if (this._timeBufL.length !== fftSize) {
      this._timeBufL = new Float32Array(fftSize);
      this._timeBufR = new Float32Array(fftSize);
      this._timeMixL = new Float32Array(fftSize);
      this._timeMixR = new Float32Array(fftSize);
      // Native time slices can differ by one sample. Resizing input scratch
      // must not restart the display envelope; mode/axis changes reset it.
    }

    if (!pazCacheValid(this._cqtCache, layout, sampleRate, fftSize)) {
      this._cqtCache = buildCqtCacheFromLayout(layout, sampleRate, fftSize);
      this._cqtDbBuf = new Float32Array(numBins);
    }

    if (track) {
      this._timeMixL.set(track.left);
      this._timeMixR.set(track.right);
    } else {
      analysers.left.getFloatTimeDomainData(this._timeBufL);
      analysers.right.getFloatTimeDomainData(this._timeBufR);
      applyMonitoringToTimeDomain(
        this._analyzeSettingsService.liveMonitoringMode,
        this._timeBufL,
        this._timeBufR,
        this._timeMixL,
        this._timeMixR,
      );
    }

    for (let i = 0; i < fftSize; i++) {
      const l = this._timeMixL[i];
      const r = this._timeMixR[i];
      this._timeMixL[i] = Math.sqrt(l * l + r * r) / Math.SQRT2;
    }

    goertzelCqt(this._timeMixL, this._cqtCache, this._cqtDbBuf);

    const tilt = this._analyzeSettingsService.liveSpectrumTiltDbPerOct;
    const leftEdges = layout.leftEdges;
    const nyquist = sampleRate / 2;
    const srcN = numBins + 1;
    if (this._cqtSrcXs.length !== srcN) {
      this._cqtSrcXs = new Float64Array(srcN);
      this._cqtSrcYs = new Float64Array(srcN);
    }
    const srcXs = this._cqtSrcXs;
    const srcYs = this._cqtSrcYs;
    for (let k = 0; k < numBins; k++) {
      srcXs[k] = leftEdges[k];
      let db = this._cqtDbBuf[k];
      db = Math.max(dbFloor, Math.min(dbCeil + 12, db));
      db += spectrumTiltDbAboveFloor(layout.freqs[k], tilt, db, dbFloor, 18);
      if (track?.weighting === "a") {
        db += aWeightDb(layout.freqs[k]);
      }
      srcYs[k] = Math.max(dbFloor, Math.min(dbCeil + 12, db));
    }
    srcXs[numBins] = nyquist;
    srcYs[numBins] = srcYs[numBins - 1];

    this._ensureCurveScratch();
    akimaResampleInto(srcXs, srcYs, this._curveFreqs, this._resampleOut);
    return this._resampleOut;
  }

  private _draw() {
    if (this._sdkSuspended) {
      return;
    }
    this._descriptorLane.update();
    const analysers = this._playerService.getAnalysers();
    const playing = this._playerService.isPlaying;

    const isCqt = this._analyzeSettingsService.liveSpectrumMode === "cqt";
    const sampleRate = this._playerService.sampleRate;
    this._configureAxis(isCqt, sampleRate);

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
    const padR = 14 * dpr;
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

    const axMin = this._axisMin;
    const axMax = this._axisMax;
    const freqToX = (f: number) =>
      freqToCanvasXParam(f, padL, drawW, axMin, axMax);
    const dbToY = (db: number) =>
      padT + (1 - (db - dbFloor) / (dbCeil - dbFloor)) * drawH;

    const ticks = isCqt
      ? cqtSpectrumFreqTicksForSr(sampleRate, this._axisMin)
      : fftSpectrumFreqTicksForSr(sampleRate);

    const drawGridLines = () => {
      ctx.strokeStyle = theme.gridLine;
      ctx.lineWidth = 1;
      ctx.setLineDash([2 * dpr, 4 * dpr]);
      for (const db of dbTicks) {
        const y = dbToY(db);
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + drawW, y);
        ctx.stroke();
      }
      for (const f of ticks) {
        const x = freqToX(f);
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + drawH);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    };
    drawGridLines();

    ctx.fillStyle = theme.axisText;
    ctx.font = `${8.5 * dpr}px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`;

    ctx.textAlign = "right";
    for (const db of dbTicks) {
      ctx.fillText(
        db === 0 ? "0" : String(db),
        padL - 3 * dpr,
        dbToY(db) + 3 * dpr,
      );
    }

    for (let fi = 0; fi < ticks.length; fi++) {
      const f = ticks[fi];
      const label = formatFreqTickLabel(f);
      ctx.textAlign =
        fi === 0 ? "left" : fi === ticks.length - 1 ? "right" : "center";
      ctx.fillText(label, freqToX(f), padT + drawH + 11 * dpr);
    }

    const clampDb = (v: number): number => {
      if (!Number.isFinite(v)) {
        return dbFloor;
      }
      return Math.min(dbCeil + 6, Math.max(dbFloor, v));
    };

    const drawSpectrumFill = (
      rmsArr: Float32Array,
      color: string | null = null,
    ) => {
      const bottomY = padT + drawH;
      const nPts = this._numPoints;
      const cFreqs = this._curveFreqs;
      if (nPts < 2 || cFreqs.length < nPts) {
        return;
      }

      const rmsGradient = ctx.createLinearGradient(0, padT, 0, padT + drawH);
      rmsGradient.addColorStop(
        0,
        traceColor(color, 0.28, `rgba(${theme.accentRgb}, 0.34)`),
      );
      rmsGradient.addColorStop(
        1,
        traceColor(color, 0.05, `rgba(${theme.accentRgb}, 0.06)`),
      );
      ctx.fillStyle = rmsGradient;
      ctx.beginPath();
      ctx.moveTo(freqToX(cFreqs[0]), bottomY);
      for (let i = 0; i < nPts; i++) {
        ctx.lineTo(freqToX(cFreqs[i]), dbToY(clampDb(rmsArr[i])));
      }
      ctx.lineTo(freqToX(cFreqs[nPts - 1]), bottomY);
      ctx.closePath();
      ctx.fill();

      fillDotMatrixClipped(
        ctx,
        padL,
        padT,
        drawW,
        drawH,
        dpr,
        traceColor(color, 0.34, theme.hatchGreen),
        4,
        1.5,
      );
    };

    const drawSpectrumOverlap = (
      overlapDb: Float32Array,
      overlapColor: string,
    ) => {
      const bottomY = padT + drawH;
      const nPts = this._numPoints;
      const cFreqs = this._curveFreqs;
      if (nPts < 2 || cFreqs.length < nPts) {
        return;
      }
      let anyAboveFloor = false;
      for (let i = 0; i < nPts; i++) {
        if (overlapDb[i] > dbFloor + 0.5) {
          anyAboveFloor = true;
          break;
        }
      }
      if (!anyAboveFloor) {
        return;
      }
      ctx.beginPath();
      ctx.moveTo(freqToX(cFreqs[0]), bottomY);
      for (let i = 0; i < nPts; i++) {
        ctx.lineTo(freqToX(cFreqs[i]), dbToY(clampDb(overlapDb[i])));
      }
      ctx.lineTo(freqToX(cFreqs[nPts - 1]), bottomY);
      ctx.closePath();
      // Punch out stacked individual track fills so overlap renders purely in harmonic complement
      ctx.fillStyle = theme.canvasBg;
      ctx.fill();
      const ovGrad = ctx.createLinearGradient(0, padT, 0, padT + drawH);
      ovGrad.addColorStop(0, traceColor(overlapColor, 0.36, overlapColor));
      ovGrad.addColorStop(1, traceColor(overlapColor, 0.08, overlapColor));
      ctx.fillStyle = ovGrad;
      ctx.fill();
      fillDotMatrixClipped(
        ctx,
        padL,
        padT,
        drawW,
        drawH,
        dpr,
        traceColor(overlapColor, 0.44, overlapColor),
        4,
        1.5,
      );
    };

    const drawSpectrumStroke = (
      peakArr: Float32Array,
      color: string | null = null,
    ) => {
      const nPts = this._numPoints;
      const cFreqs = this._curveFreqs;
      if (nPts < 2 || cFreqs.length < nPts) {
        return;
      }
      ctx.strokeStyle = traceColor(
        color,
        0.95,
        `rgba(${theme.accentGlowRgb}, 0.95)`,
      );
      ctx.lineWidth = 1.35 * dpr;
      ctx.lineJoin = "round";
      ctx.beginPath();
      for (let i = 0; i < nPts; i++) {
        const x = freqToX(cFreqs[i]);
        const y = dbToY(clampDb(peakArr[i]));
        if (i === 0) {
          ctx.moveTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    };

    const drawSpectrumCurves = (color: string | null = null) => {
      drawSpectrumFill(this._emaRms, color);
      drawSpectrumStroke(this._emaPeakDisplay, color);
    };

    const updateSpectrum = (inst: Float32Array) => {
      const nPts = this._numPoints;
      const decay = emaDecayFromReleaseDbPerSec(
        this._analyzeSettingsService.liveSpectrumReleaseDbPerSec,
      );
      const peakFallDbPerFrame = peakFallDbPerFrameFromRelease(
        this._analyzeSettingsService.liveSpectrumReleaseDbPerSec,
      );
      const peakHoldMs =
        this._analyzeSettingsService.liveSpectrumPeakHoldSec * 1000;
      const nowMs = typeof performance !== "undefined" ? performance.now() : 0;

      for (let i = 0; i < nPts; i++) {
        const v = clampDb(inst[i]);

        if (isCqt) {
          this._emaRms[i] = decay * this._emaRms[i] + (1 - decay) * v;
          this._emaPeakLogical[i] = Math.max(
            this._emaPeakLogical[i],
            this._emaRms[i],
          );
        } else {
          const pk = this._emaPeakLogical[i];
          if (v >= pk) {
            this._emaPeakLogical[i] = v;
            this._peakHoldUntilMs[i] = nowMs + peakHoldMs;
          } else {
            const holdActive =
              peakHoldMs > 0 && nowMs < this._peakHoldUntilMs[i];
            if (!holdActive) {
              this._emaPeakLogical[i] = Math.max(v, pk - peakFallDbPerFrame);
            }
          }
          this._emaRms[i] = decay * this._emaRms[i] + (1 - decay) * v;
        }
      }

      if (isCqt) {
        this._emaPeakDisplay.set(this._emaPeakLogical.subarray(0, nPts));
      } else {
        for (let i = 0; i < nPts; i++) {
          this._emaPeakDisplay[i] = stepSpectralPeakDisplay(
            this._emaPeakLogical[i],
            this._emaPeakDisplay[i],
            peakFallDbPerFrame,
          );
        }
        smoothPeakDisplayAlongBinsInto(
          this._emaPeakDisplay,
          this._peakSpatialScratch,
          nPts,
        );
        this._emaPeakDisplay.set(this._peakSpatialScratch.subarray(0, nPts));
      }
    };
    const snapshot = this._comparison?.snapshot();
    if (snapshot) {
      const ids = new Set(snapshot.tracks.map((t) => t.id));
      for (const id of this._comparisonTraces.keys()) {
        if (!ids.has(id)) {
          this._comparisonTraces.delete(id);
        }
      }
      const prepared: Array<{
        color: string;
        rms: Float32Array;
        peak: Float32Array;
        maxHz: number;
      }> = [];
      for (const track of snapshot.tracks) {
        let trace = this._comparisonTraces.get(track.id);
        if (!trace || trace.track.revision !== track.revision) {
          this._ensureArraySize(0);
          this._ensureArraySize(this._curveFreqs.length);
          this._cqtCache = null;
          this._nativeCqtLayout = null;
          this._timeBufL =
            this._timeBufR =
            this._timeMixL =
            this._timeMixR =
              new Float32Array(0);
          trace = { state: this._captureTraceState(), stamp: -1, track };
          this._comparisonTraces.set(track.id, trace);
        }
        Object.assign(this, trace.state);
        if (trace.stamp !== snapshot.revision) {
          updateSpectrum(this._comparisonFrame(track, isCqt));
          trace.state = this._captureTraceState();
          trace.stamp = snapshot.revision;
        }
        trace.track = track;
        prepared.push({
          color: track.color,
          rms: trace.state._emaRms,
          peak: trace.state._emaPeakDisplay,
          maxHz: Math.min(track.sampleRate / 2, axMax),
        });
      }

      const clipMaxHz = (maxHz: number): boolean => {
        const spanW = freqToX(maxHz) - padL;
        if (spanW <= 0) {
          return false;
        }
        ctx.beginPath();
        ctx.rect(padL, padT, spanW, drawH);
        ctx.clip();
        return true;
      };

      // Pass 1: individual RMS shaded fills
      for (const item of prepared) {
        ctx.save();
        if (clipMaxHz(item.maxHz)) {
          drawSpectrumFill(item.rms, item.color);
        }
        ctx.restore();
      }

      // Pass 2: color-wheel harmonic overlap shading where track regions intersect
      const nPts = this._numPoints;
      if (prepared.length >= 2 && nPts >= 2) {
        if (this._overlapDbScratch.length !== nPts) {
          this._overlapDbScratch = new Float32Array(nPts);
        }
        const overlapDb = this._overlapDbScratch;
        for (let a = 0; a < prepared.length; a++) {
          for (let b = a + 1; b < prepared.length; b++) {
            const ta = prepared[a];
            const tb = prepared[b];
            const sharedMaxHz = Math.min(ta.maxHz, tb.maxHz);
            if (sharedMaxHz <= axMin) {
              continue;
            }
            for (let i = 0; i < nPts; i++) {
              overlapDb[i] = Math.min(clampDb(ta.rms[i]), clampDb(tb.rms[i]));
            }
            ctx.save();
            if (clipMaxHz(sharedMaxHz)) {
              drawSpectrumOverlap(
                overlapDb,
                computePairOverlapHex(ta.color, tb.color),
              );
            }
            ctx.restore();
          }
        }
        if (prepared.length >= 3) {
          const allMaxHz = Math.min(...prepared.map((p) => p.maxHz));
          if (allMaxHz > axMin) {
            for (let i = 0; i < nPts; i++) {
              let minDb = dbCeil + 6;
              for (const p of prepared) {
                minDb = Math.min(minDb, clampDb(p.rms[i]));
              }
              overlapDb[i] = minDb;
            }
            ctx.save();
            if (clipMaxHz(allMaxHz)) {
              drawSpectrumOverlap(
                overlapDb,
                computeOverlapHex(prepared.map((p) => p.color)),
              );
            }
            ctx.restore();
          }
        }
        // Re-draw calibration grid lines cleanly above overlap fills before peak strokes
        drawGridLines();
      }

      // Pass 3: crisp peak outlines on top of all shaded regions
      for (const item of prepared) {
        ctx.save();
        if (clipMaxHz(item.maxHz)) {
          drawSpectrumStroke(item.peak, item.color);
        }
        ctx.restore();
      }
    } else if (!this._comparison && analysers) {
      if (playing) {
        updateSpectrum(
          isCqt
            ? this._computeCqtFrame(analysers)
            : this._computeFftFrame(analysers),
        );
      }
      drawSpectrumCurves();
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

      const hz = hzFromCanvasXParam(
        mx,
        padL,
        drawW,
        this._axisMin,
        this._axisMax,
      );
      const dbY = dbFromCanvasY(my, padT, drawH);
      let pkStr = "—";
      let rmStr = "—";
      if (analysers && this._numPoints >= 2) {
        const li = logIndexFromHzParam(
          hz,
          this._axisMin,
          this._axisMax,
          this._numPoints,
        );
        pkStr = lerpF32(this._emaPeakDisplay, li, dbFloor).toFixed(1);
        rmStr = lerpF32(this._emaRms, li, dbFloor).toFixed(1);
      }
      this._readoutEl.style.visibility = "visible";
      this._readoutEl.innerHTML = `${fmtHzLive(hz)}<br>Y ${dbY.toFixed(1)} dBFS<br>Peak ${pkStr} dBFS<br>RMS ${rmStr} dBFS`;
      if (snapshot) {
        this._readoutEl.textContent = `${fmtHzLive(hz)} · Y ${dbY.toFixed(1)} dBFS`;
        const index = logIndexFromHzParam(
          hz,
          this._axisMin,
          this._axisMax,
          this._numPoints,
        );
        for (const track of snapshot.tracks) {
          const state = this._comparisonTraces.get(track.id)?.state;
          const row = document.createElement("div");
          row.style.color = track.color;
          row.textContent = `${track.name} · ${hz > track.sampleRate / 2 || !state ? "—" : `Peak ${lerpF32(state._emaPeakDisplay, index, dbFloor).toFixed(1)} / RMS ${lerpF32(state._emaRms, index, dbFloor).toFixed(1)} dBFS`}`;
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
