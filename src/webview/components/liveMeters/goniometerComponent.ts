import { EventType } from "../../events";
import Component from "../../component";
import { getOscilloscopeTheme } from "../../utils/dotMatrixCanvas";
import {
  computeOverlapHex,
  computePairOverlapHex,
} from "../../utils/compareOverlapColor";
import { UI_THEME_CHANGE_EVENT } from "../../utils/uiTheme";
import type {
  LivePlayback,
  LiveComparisonInput,
  LiveTrackFrame,
} from "./liveAnalysisInput";
import { traceColor } from "./liveAnalysisInput";
import type { LiveSettings } from "./liveAnalysisInput";
import { applyMonitoringToTimeDomain } from "../../utils/liveMonitoring";
import {
  emaDecayFromReleaseDbPerSec,
  peakFallDbPerFrameFromRelease,
  scatterAlphaDecayFromReleaseDbPerSec,
  scatterFadeOverlayAlphaFromReleaseDbPerSec,
} from "../../utils/liveBallistics";
import {
  clipCircle,
  clipUpperSemicircle,
  computeInstantPolarBins,
  interpolatePolarRmsAtAngle,
  isInPhaseStereoAngle,
  polarFieldCanvasXY,
  polarLevelDrawLength,
  polarLevelDrawNorm,
  polarLevelDisplayScaleDecay,
  polarSampleDisplayRadius,
  polarSampleFillAlpha,
  shapePolarInstantForBallistics,
  stereoFieldAngleRad,
  updatePolarDisplayScale,
  updatePolarRmsPeak,
  type SoundFieldMode,
} from "../../utils/stereoPolarField";

const alphaMin = 0.02;
const maxBufferPoints = 2048 * 12;
const maxCanvasPx = 4096;
const minCanvasCss = 24;
const polarBinCount = 120;
const scatterSampleStride = 10;
const polarSampleStride = 5;
const scatterUnitRadius = 0.92;
const scatterPointAlpha = 0.65;
const scatterDrawAlpha = 0.78;
const polarSampleDrawAlpha = 0.86;
/** Dot-matrix lattice resolution for Polar Sample / Polar Level upper semicircle. */
const semiGridCols = 56;
const semiGridRows = 28;
const semiGridSize = semiGridCols * semiGridRows;
/** Dot-matrix lattice resolution for Lissajous full circle. */
const circleGridDim = 52;
const circleGridSize = circleGridDim * circleGridDim;
/** Extra label size (pt-equivalent, scaled by dpr) for semicircle sound-field grid. */
const soundFieldLabelPtBoost = 3;
/** Polar Level: no neighbor spread (avoids pre-ballistics smear). */
const polarLevelNeighborMix = 0;

function drawPixelCell(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  sz: number,
): void {
  const s = Math.max(1, Math.round(sz));
  ctx.fillRect(Math.round(x), Math.round(y), s, s);
}

interface LissajousPoint {
  s: number;
  m: number;
  alpha: number;
}

const fieldModeLabel: Record<SoundFieldMode, string> = {
  polarSample: "Polar Sample",
  polarLevel: "Polar Level",
  lissajous: "Lissajous",
};

export default class GoniometerComponent extends Component {
  private _canvasWrap: HTMLElement;
  private _fieldTag: HTMLElement;
  private _canvas: HTMLCanvasElement;

  private _playerService: LivePlayback;
  private _analyzeSettingsService: LiveSettings;
  private _rafId: number = 0;
  private _bufL: Float32Array = new Float32Array(2048);
  private _bufR: Float32Array = new Float32Array(2048);
  private _mixL: Float32Array = new Float32Array(2048);
  private _mixR: Float32Array = new Float32Array(2048);
  private _lissajouPoints: LissajousPoint[] = [];
  private _polarSampleGrid: Float32Array = new Float32Array(semiGridSize);
  private _lissajousGrid: Float32Array = new Float32Array(circleGridSize);
  private _polarInstant: Float32Array = new Float32Array(polarBinCount);
  private _polarScratch: Float32Array = new Float32Array(polarBinCount);
  private _polarRms: Float32Array = new Float32Array(polarBinCount);
  private _polarPeak: Float32Array = new Float32Array(polarBinCount);
  private _polarSampleInstant: Float32Array = new Float32Array(polarBinCount);
  private _polarSampleScratch: Float32Array = new Float32Array(polarBinCount);
  private _polarSampleRms: Float32Array = new Float32Array(polarBinCount);
  private _polarSamplePeak: Float32Array = new Float32Array(polarBinCount);
  private _polarDisplayScale = 0;
  private _traceColor: string | null = null;
  private _comparisonTraces = new Map<
    string,
    {
      revision: string;
      stamp: number;
      state: ReturnType<GoniometerComponent["_captureTraceState"]>;
    }
  >();
  private _captureTraceState() {
    return {
      _lissajouPoints: this._lissajouPoints,
      _polarSampleGrid: this._polarSampleGrid,
      _lissajousGrid: this._lissajousGrid,
      _polarInstant: this._polarInstant,
      _polarScratch: this._polarScratch,
      _polarRms: this._polarRms,
      _polarPeak: this._polarPeak,
      _polarSampleInstant: this._polarSampleInstant,
      _polarSampleScratch: this._polarSampleScratch,
      _polarSampleRms: this._polarSampleRms,
      _polarSamplePeak: this._polarSamplePeak,
      _polarDisplayScale: this._polarDisplayScale,
    };
  }
  private _freshTraceState(): ReturnType<
    GoniometerComponent["_captureTraceState"]
  > {
    return {
      _lissajouPoints: [],
      _polarSampleGrid: new Float32Array(semiGridSize),
      _lissajousGrid: new Float32Array(circleGridSize),
      _polarDisplayScale: 0,
      _polarInstant: new Float32Array(polarBinCount),
      _polarScratch: new Float32Array(polarBinCount),
      _polarRms: new Float32Array(polarBinCount),
      _polarPeak: new Float32Array(polarBinCount),
      _polarSampleInstant: new Float32Array(polarBinCount),
      _polarSampleScratch: new Float32Array(polarBinCount),
      _polarSampleRms: new Float32Array(polarBinCount),
      _polarSamplePeak: new Float32Array(polarBinCount),
    };
  }
  private _forEachTrace(draw: () => void, update = false) {
    const snapshot = this._comparison?.snapshot();
    if (!snapshot) {
      return;
    }
    const ids = new Set(snapshot.tracks.map((t) => t.id));
    for (const id of this._comparisonTraces.keys()) {
      if (!ids.has(id)) {
        this._comparisonTraces.delete(id);
      }
    }
    for (const track of snapshot.tracks) {
      let entry = this._comparisonTraces.get(track.id);
      if (!entry || entry.revision !== track.revision) {
        entry = {
          revision: track.revision,
          stamp: -1,
          state: this._freshTraceState(),
        };
        this._comparisonTraces.set(track.id, entry);
      }
      Object.assign(this, entry.state);
      this._traceColor = track.color;
      if (update && entry.stamp !== snapshot.revision) {
        if (this._updateAudioData(track) !== false) {
          entry.stamp = snapshot.revision;
        }
      }
      draw();
      entry.state = this._captureTraceState();
    }
    this._traceColor = null;
  }

  private _sdkSuspended = false;
  suspend(): void {
    this._sdkSuspended = true;
    this._stopRaf();
  }
  resume(): void {
    this._sdkSuspended = false;
    this._syncRaf();
    this.resize();
  }
  resize(): void {
    if (!this._sdkSuspended) {
      // Comparison publication may have advanced while this view was suspended.
      // Consume the latest batch on resume/layout, deduplicated by trace stamp.
      this._drawFrame(!!this._comparison);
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

    containerEl.innerHTML = `
      <div class="goniometerComponent">
        <div class="gonioMain" title="Sound field (Polar Sample / Polar Level / Lissajous)">
          <span class="gonioView__tag js-gonioFieldTag">Field</span>
          <div class="gonioCanvasWrap">
            <canvas class="goniometer__canvas"></canvas>
          </div>
        </div>
      </div>`;

    this._canvasWrap = containerEl.querySelector(".gonioCanvasWrap");
    this._fieldTag = containerEl.querySelector(".js-gonioFieldTag");
    this._canvas = this._canvasWrap.querySelector("canvas");

    this._syncFieldTag();

    this._addEventlistener(playerService, EventType.UPDATE_IS_PLAYING, () => {
      if (!playerService.isPlaying && !_comparison) {
        // /* Freeze last frame like spectral analyzer; do not wipe buffers. */
        // TODO: Make it a choise in setting, freeze or erase
        this._lissajouPoints.length = 0;
        this._clearPolarSampleState();
        this._clearPolarLevelState();
        this._drawFrame(false);
      }
      this._syncRaf();
    });

    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_LIVE_SOUND_FIELD_MODE,
      () => {
        this._clearPolarSampleState();
        this._clearPolarLevelState();
        this._syncFieldTag();
        this._drawFrame(!!this._comparison);
      },
    );

    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => this._drawFrame(!!this._comparison));
      ro.observe(this._canvasWrap);
      this._register({ dispose: () => ro.disconnect() });
    }

    requestAnimationFrame(() => {
      requestAnimationFrame(() => this._drawFrame(!!this._comparison));
    });

    if (_comparison) {
      const redraw = () => {
        if (containerEl.clientWidth > 0 && containerEl.clientHeight > 0) {
          this._drawFrame(true);
        }
      };
      this._register({ dispose: _comparison.subscribe(redraw) });
    }
    this._addEventlistener(window, UI_THEME_CHANGE_EVENT, () => {
      this._drawFrame(!!this._comparison);
    });
    this._syncRaf();
  }

  private _syncFieldTag() {
    const mode = this._analyzeSettingsService.liveSoundFieldMode;
    this._fieldTag.textContent = fieldModeLabel[mode] ?? "Field";
  }

  private _fieldDecay(): number {
    return scatterAlphaDecayFromReleaseDbPerSec(
      this._analyzeSettingsService.livePolarFieldReleaseDbPerSec,
    );
  }

  private _fieldFadeOverlayAlpha(): number {
    return scatterFadeOverlayAlphaFromReleaseDbPerSec(
      this._analyzeSettingsService.livePolarFieldReleaseDbPerSec,
    );
  }

  private _clearPolarSampleState(): void {
    this._comparisonTraces.clear();
    this._polarSampleRms.fill(0);
    this._polarSamplePeak.fill(0);
    this._polarSampleGrid.fill(0);
  }

  /** Ballistics + display scale carry over between sessions; clear so Polar Level starts from zero. */
  private _clearPolarLevelState(): void {
    this._polarInstant.fill(0);
    this._polarScratch.fill(0);
    this._polarRms.fill(0);
    this._polarPeak.fill(0);
    this._polarDisplayScale = 0;
  }

  private _updatePolarSampleGrid(fftSize: number, gamma: number): void {
    const fadeKeep = Math.max(0.55, 1 - this._fieldFadeOverlayAlpha() * 1.4);
    const grid = this._polarSampleGrid;
    for (let i = 0; i < semiGridSize; i++) {
      const next = grid[i] * fadeKeep;
      grid[i] = next < 0.015 ? 0 : next;
    }

    const deposit = 0.42;
    const neighborDeposit = 0.11;
    for (let i = 0; i < fftSize; i += polarSampleStride) {
      const left = this._mixL[i];
      const right = this._mixR[i];
      const mag = Math.hypot(left, right);
      if (mag < 1e-9) {
        continue;
      }
      const theta = stereoFieldAngleRad(left, right);
      const smoothMag = interpolatePolarRmsAtAngle(this._polarSampleRms, theta);
      if (smoothMag < 1e-9) {
        continue;
      }
      const r = polarSampleDisplayRadius(smoothMag, gamma);
      const ux = r * Math.cos(theta);
      const uy = r * Math.sin(theta);
      if (uy < -0.02) {
        continue;
      }
      const col = Math.max(
        0,
        Math.min(semiGridCols - 1, Math.floor((ux + 1) * 0.5 * semiGridCols)),
      );
      const row = Math.max(
        0,
        Math.min(
          semiGridRows - 1,
          Math.floor((1 - Math.max(0, uy)) * semiGridRows),
        ),
      );
      const idx = row * semiGridCols + col;
      grid[idx] = Math.min(1, grid[idx] + deposit);
      if (col > 0) {
        grid[idx - 1] = Math.min(1, grid[idx - 1] + neighborDeposit);
      }
      if (col + 1 < semiGridCols) {
        grid[idx + 1] = Math.min(1, grid[idx + 1] + neighborDeposit);
      }
      if (row > 0) {
        grid[idx - semiGridCols] = Math.min(
          1,
          grid[idx - semiGridCols] + neighborDeposit,
        );
      }
      if (row + 1 < semiGridRows) {
        grid[idx + semiGridCols] = Math.min(
          1,
          grid[idx + semiGridCols] + neighborDeposit,
        );
      }
    }
  }

  private _canvasReady(wrap: HTMLElement): boolean {
    return (
      wrap.clientWidth >= minCanvasCss && wrap.clientHeight >= minCanvasCss
    );
  }

  private _syncRaf() {
    if (!this._comparison && this._playerService.isPlaying) {
      this._startRaf();
    } else {
      this._stopRaf();
    }
  }

  private _startRaf() {
    if (this._sdkSuspended) {
      return;
    }
    if (this._rafId) {
      return;
    }
    const loop = () => {
      this._drawFrame(true);
      if (this._playerService.isPlaying) {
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

  private _decayPointAlpha<T extends { alpha: number }>(
    points: T[],
    decay: number,
  ): void {
    let writeIdx = 0;
    for (let i = 0; i < points.length; i++) {
      points[i].alpha *= decay;
      if (points[i].alpha >= alphaMin) {
        points[writeIdx++] = points[i];
      }
    }
    points.length = writeIdx;
  }

  private _pushSideMidPoint(
    buf: LissajousPoint[],
    left: number,
    right: number,
    alpha: number,
  ) {
    const s = (left - right) / Math.SQRT2;
    const m = (left + right) / Math.SQRT2;
    const mag = Math.hypot(s, m);
    if (mag <= scatterUnitRadius) {
      buf.push({ s, m, alpha });
    } else {
      const scale = scatterUnitRadius / mag;
      buf.push({ s: s * scale, m: m * scale, alpha });
    }
  }

  private _updateAudioData(track?: LiveTrackFrame): boolean {
    const analysers = track ? null : this._playerService.getAnalysers();
    if (!track && (!analysers || !this._playerService.isPlaying)) {
      return false;
    }
    const fftSize = track ? track.left.length : analysers.left.fftSize;
    if (track) {
      this._mixL = track.left;
      this._mixR = track.right;
    } else {
      if (this._bufL.length !== fftSize) {
        this._bufL = new Float32Array(fftSize);
        this._bufR = new Float32Array(fftSize);
        this._mixL = new Float32Array(fftSize);
        this._mixR = new Float32Array(fftSize);
      }
      analysers.left.getFloatTimeDomainData(this._bufL);
      analysers.right.getFloatTimeDomainData(this._bufR);
      applyMonitoringToTimeDomain(
        this._analyzeSettingsService.liveMonitoringMode,
        this._bufL,
        this._bufR,
        this._mixL,
        this._mixR,
      );
    }

    if (!this._canvasReady(this._canvasWrap)) {
      return false;
    }

    const fieldDecay = this._fieldDecay();
    const fieldReleaseDbPerSec =
      this._analyzeSettingsService.livePolarFieldReleaseDbPerSec;
    const gateFloorRatio =
      this._analyzeSettingsService.livePolarLevelGatePct / 100;
    const mode = this._analyzeSettingsService.liveSoundFieldMode;

    if (mode === "lissajous") {
      for (let i = 0; i < fftSize; i += scatterSampleStride) {
        this._pushSideMidPoint(
          this._lissajouPoints,
          this._mixL[i],
          this._mixR[i],
          scatterPointAlpha,
        );
      }
      this._decayPointAlpha(this._lissajouPoints, fieldDecay);
      if (this._lissajouPoints.length > maxBufferPoints) {
        this._lissajouPoints.splice(
          0,
          this._lissajouPoints.length - maxBufferPoints,
        );
      }
    }

    if (mode === "polarSample") {
      computeInstantPolarBins(
        this._mixL,
        this._mixR,
        this._polarSampleInstant,
        polarSampleStride,
        polarLevelNeighborMix,
      );
      shapePolarInstantForBallistics(
        this._polarSampleInstant,
        this._polarSampleScratch,
        gateFloorRatio,
      );
      updatePolarRmsPeak(
        this._polarSampleInstant,
        this._polarSampleRms,
        this._polarSamplePeak,
        emaDecayFromReleaseDbPerSec(fieldReleaseDbPerSec),
        peakFallDbPerFrameFromRelease(fieldReleaseDbPerSec),
      );

      const gamma = this._analyzeSettingsService.livePolarSampleRadiusGamma;
      this._updatePolarSampleGrid(fftSize, gamma);
    }

    if (mode === "polarLevel") {
      computeInstantPolarBins(
        this._mixL,
        this._mixR,
        this._polarInstant,
        2,
        polarLevelNeighborMix,
      );
      shapePolarInstantForBallistics(
        this._polarInstant,
        this._polarScratch,
        gateFloorRatio,
      );
      const rmsDecay = emaDecayFromReleaseDbPerSec(fieldReleaseDbPerSec);
      const peakFallDf = peakFallDbPerFrameFromRelease(fieldReleaseDbPerSec);
      updatePolarRmsPeak(
        this._polarInstant,
        this._polarRms,
        this._polarPeak,
        rmsDecay,
        peakFallDf,
      );

      this._polarDisplayScale = updatePolarDisplayScale(
        this._polarDisplayScale,
        this._polarRms,
        this._polarPeak,
        polarLevelDisplayScaleDecay(fieldReleaseDbPerSec),
      );
    }
    return true;
  }

  private _drawFrame(updateAudio: boolean) {
    if (this._sdkSuspended) {
      return;
    }
    if (this._comparison) {
      this._forEachTrace(() => undefined, updateAudio);
    } else if (updateAudio) {
      this._updateAudioData();
    }
    this._drawSoundField();
  }

  private _resizeCanvas(
    canvas: HTMLCanvasElement,
    wrap: HTMLElement,
  ): {
    w: number;
    h: number;
    dpr: number;
    ctx: CanvasRenderingContext2D;
  } | null {
    if (!this._canvasReady(wrap)) {
      return null;
    }

    const dpr = window.devicePixelRatio || 1;
    const cssW = Math.floor(wrap.clientWidth);
    const cssH = Math.floor(wrap.clientHeight);
    const w = Math.min(maxCanvasPx, Math.max(1, Math.round(cssW * dpr)));
    const h = Math.min(maxCanvasPx, Math.max(1, Math.round(cssH * dpr)));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return null;
    }
    return { w, h, dpr, ctx };
  }

  private _circularLayout(w: number, h: number, dpr: number) {
    const pad = 14 * dpr;
    const cx = w / 2;
    const cy = h / 2;
    const radius = Math.min(cx - pad, cy - pad) * scatterUnitRadius;
    return { cx, cy, radius, pad };
  }

  /**
   * Upper semicircle sound field, vertically centered like Lissajous.
   * Baseline at cy; dome spans [cy − radius, cy] with midpoint at canvas center.
   */
  private _semicircleLayout(w: number, h: number, dpr: number) {
    const pad = 14 * dpr;
    const cx = w / 2;
    const radius = Math.min(cx - pad, (h - 2 * pad) / 2) * scatterUnitRadius;
    const cy = h / 2 + radius / 2;
    return { cx, cy, radius, pad };
  }

  private _drawLabelPlate(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    dpr: number,
    color: string,
  ): void {
    const theme = getOscilloscopeTheme();
    const metrics = ctx.measureText(text);
    const padX = 3.5 * dpr;
    const padY = 2 * dpr;
    const tw = metrics.width;
    const fh = 10 * dpr;
    let left = x - tw * 0.5 - padX;
    if (ctx.textAlign === "left") {
      left = x - padX;
    } else if (ctx.textAlign === "right") {
      left = x - tw - padX;
    }
    let top = y - fh * 0.5 - padY;
    if (ctx.textBaseline === "bottom") {
      top = y - fh - padY;
    } else if (ctx.textBaseline === "top") {
      top = y - padY * 0.5;
    }
    ctx.fillStyle = theme.canvasBg;
    ctx.fillRect(left, top, tw + padX * 2, fh + padY * 2);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  private _drawCircularMsGrid(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    dpr: number,
  ) {
    const theme = getOscilloscopeTheme();
    const labelFs = Math.max(9, 10 * dpr);
    const font = `${labelFs}px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`;

    ctx.strokeStyle = theme.gridLine;
    ctx.lineWidth = 1;
    ctx.setLineDash([2 * dpr, 3 * dpr]);
    for (const r of [0.25, 0.5, 0.75, 1.0]) {
      ctx.beginPath();
      ctx.arc(cx, cy, radius * r, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.setLineDash([]);
    ctx.strokeStyle = theme.gridMajor;
    ctx.beginPath();
    ctx.moveTo(cx - radius, cy);
    ctx.lineTo(cx + radius, cy);
    ctx.moveTo(cx, cy - radius);
    ctx.lineTo(cx, cy + radius);
    ctx.stroke();

    ctx.strokeStyle = theme.gridMajor;
    ctx.setLineDash([4 * dpr, 4 * dpr]);
    ctx.beginPath();
    ctx.moveTo(cx - radius * 0.707, cy - radius * 0.707);
    ctx.lineTo(cx + radius * 0.707, cy + radius * 0.707);
    ctx.moveTo(cx + radius * 0.707, cy - radius * 0.707);
    ctx.lineTo(cx - radius * 0.707, cy + radius * 0.707);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = font;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    this._drawLabelPlate(
      ctx,
      "M",
      cx,
      cy - radius - 3 * dpr,
      dpr,
      theme.axisText,
    );
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    this._drawLabelPlate(
      ctx,
      "L",
      cx - radius * 0.78 - 4 * dpr,
      cy - radius * 0.78,
      dpr,
      theme.axisText,
    );
    ctx.textAlign = "left";
    this._drawLabelPlate(
      ctx,
      "R",
      cx + radius * 0.78 + 4 * dpr,
      cy - radius * 0.78,
      dpr,
      theme.axisText,
    );
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    this._drawLabelPlate(
      ctx,
      "−S",
      cx - radius - 2 * dpr,
      cy + 4 * dpr,
      dpr,
      theme.axisText,
    );
    this._drawLabelPlate(
      ctx,
      "+S",
      cx + radius + 2 * dpr,
      cy + 4 * dpr,
      dpr,
      theme.axisText,
    );
  }

  private _soundFieldLabelFont(dpr: number, secondary = false): string {
    const basePt = secondary ? 9 : 10;
    const pt = basePt + soundFieldLabelPtBoost;
    const fs = Math.max(pt - 1, pt * dpr);
    return `${fs}px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`;
  }

  private _drawSoundFieldGridSemicircleLines(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    dpr: number,
  ) {
    const theme = getOscilloscopeTheme();
    ctx.strokeStyle = theme.gridLine;
    ctx.lineWidth = 1;
    ctx.setLineDash([2 * dpr, 3 * dpr]);
    for (const r of [0.25, 0.5, 0.75, 1.0]) {
      ctx.beginPath();
      ctx.arc(cx, cy, radius * r, Math.PI, 0);
      ctx.stroke();
    }

    ctx.strokeStyle = theme.gridMajor;
    ctx.setLineDash([4 * dpr, 4 * dpr]);
    for (const theta of [Math.PI / 4, (3 * Math.PI) / 4]) {
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + radius * Math.cos(theta), cy - radius * Math.sin(theta));
      ctx.stroke();
    }
    ctx.setLineDash([]);

    ctx.strokeStyle = theme.zeroLine;
    ctx.beginPath();
    ctx.moveTo(cx - radius, cy);
    ctx.lineTo(cx + radius, cy);
    ctx.stroke();
  }

  private _drawSoundFieldGridSemicircleLabels(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    dpr: number,
  ) {
    const theme = getOscilloscopeTheme();
    const labelInset = 10 * dpr;
    const lTip = polarFieldCanvasXY(cx, cy, radius, (3 * Math.PI) / 4, 1);
    const rTip = polarFieldCanvasXY(cx, cy, radius, Math.PI / 4, 1);

    ctx.font = this._soundFieldLabelFont(dpr);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    this._drawLabelPlate(
      ctx,
      "L",
      lTip.x - labelInset * 0.5,
      lTip.y - labelInset * 0.3,
      dpr,
      theme.axisText,
    );
    this._drawLabelPlate(
      ctx,
      "R",
      rTip.x + labelInset * 0.5,
      rTip.y - labelInset * 0.3,
      dpr,
      theme.axisText,
    );
    ctx.textBaseline = "bottom";
    this._drawLabelPlate(
      ctx,
      "M",
      cx,
      cy - radius - 2 * dpr,
      dpr,
      theme.axisText,
    );
    ctx.textBaseline = "top";
    ctx.font = this._soundFieldLabelFont(dpr, true);
    this._drawLabelPlate(
      ctx,
      "−OOP",
      cx - radius + labelInset,
      cy + 3 * dpr,
      dpr,
      theme.axisText,
    );
    this._drawLabelPlate(
      ctx,
      "+OOP",
      cx + radius - labelInset * 2,
      cy + 3 * dpr,
      dpr,
      theme.axisText,
    );
  }

  private _drawSoundFieldGridSemicircle(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    dpr: number,
  ) {
    this._drawSoundFieldGridSemicircleLines(ctx, cx, cy, radius, dpr);
    this._drawSoundFieldGridSemicircleLabels(ctx, cx, cy, radius, dpr);
  }

  private _drawSoundField() {
    const sized = this._resizeCanvas(this._canvas, this._canvasWrap);
    if (!sized) {
      return;
    }
    const { w, h, dpr, ctx } = sized;
    const mode = this._analyzeSettingsService.liveSoundFieldMode;

    const theme = getOscilloscopeTheme();
    ctx.fillStyle = theme.canvasBg;
    ctx.fillRect(0, 0, w, h);

    if (mode === "lissajous") {
      const { cx, cy, radius } = this._circularLayout(w, h, dpr);
      ctx.save();
      clipCircle(ctx, cx, cy, radius);
      this._drawLissajousMatrix(ctx, cx, cy, radius);
      ctx.restore();
      this._drawCircularMsGrid(ctx, cx, cy, radius, dpr);
      return;
    }

    const { cx, cy, radius } = this._semicircleLayout(w, h, dpr);

    ctx.save();
    clipUpperSemicircle(ctx, cx, cy, radius);

    if (mode === "polarSample") {
      this._drawPolarSampleMatrix(ctx, cx, cy, radius);
    } else {
      this._drawPolarLevelMatrix(ctx, cx, cy, radius);
    }

    ctx.restore();

    ctx.fillStyle = theme.canvasBg;
    ctx.fillRect(0, cy + 1, w, h - cy);

    this._drawSoundFieldGridSemicircle(ctx, cx, cy, radius, dpr);

    ctx.fillStyle = theme.zeroLine;
    ctx.fillRect(cx - 2 * dpr, cy - 2 * dpr, 4 * dpr, 4 * dpr);
  }

  private _collectComparisonTraces(): Array<{
    color: string;
    state: ReturnType<GoniometerComponent["_captureTraceState"]>;
  }> {
    const snapshot = this._comparison?.snapshot();
    if (!snapshot) {
      return [];
    }
    const out: Array<{
      color: string;
      state: ReturnType<GoniometerComponent["_captureTraceState"]>;
    }> = [];
    for (const track of snapshot.tracks) {
      const entry = this._comparisonTraces.get(track.id);
      if (entry) {
        out.push({ color: track.color, state: entry.state });
      }
    }
    return out;
  }

  private _drawSemicircleDotBackdrop(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    cellPx: number,
    dotGridStyle: string,
  ): void {
    const smallPx = Math.max(1.5, cellPx * 0.68);
    const halfSmall = smallPx * 0.5;
    ctx.fillStyle = dotGridStyle;
    for (let row = 0; row < semiGridRows; row++) {
      const uy = 1 - (row + 0.5) / semiGridRows;
      const py = cy - uy * radius - halfSmall;
      for (let col = 0; col < semiGridCols; col++) {
        const ux = ((col + 0.5) / semiGridCols) * 2 - 1;
        if (ux * ux + uy * uy > 1.0) {
          continue;
        }
        drawPixelCell(ctx, cx + ux * radius - halfSmall, py, smallPx);
      }
    }
  }

  private _drawCircleDotBackdrop(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    cellPx: number,
    dotGridStyle: string,
  ): void {
    const smallPx = Math.max(1.5, cellPx * 0.68);
    const halfSmall = smallPx * 0.5;
    ctx.fillStyle = dotGridStyle;
    for (let row = 0; row < circleGridDim; row++) {
      const uy = 1 - ((row + 0.5) / circleGridDim) * 2;
      const py = cy - uy * radius - halfSmall;
      for (let col = 0; col < circleGridDim; col++) {
        const ux = ((col + 0.5) / circleGridDim) * 2 - 1;
        if (ux * ux + uy * uy > 1.0) {
          continue;
        }
        drawPixelCell(ctx, cx + ux * radius - halfSmall, py, smallPx);
      }
    }
  }

  private _drawPolarSampleMatrix(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
  ): void {
    const theme = getOscilloscopeTheme();
    const fillBrightnessPct =
      this._analyzeSettingsService.livePolarSampleFillBrightnessPct;
    const brightnessScale = polarSampleFillAlpha(
      polarSampleDrawAlpha,
      fillBrightnessPct,
    );
    const stepPx = (2 * radius) / semiGridCols;
    const cellPx = Math.max(2, stepPx * 0.72);
    const halfCell = cellPx * 0.5;
    this._drawSemicircleDotBackdrop(ctx, cx, cy, radius, cellPx, theme.dotGrid);

    const compTraces = this._comparison
      ? this._collectComparisonTraces()
      : null;
    const hitColors: string[] = [];

    for (let row = 0; row < semiGridRows; row++) {
      const uy = 1 - (row + 0.5) / semiGridRows;
      const py = cy - uy * radius - halfCell;
      for (let col = 0; col < semiGridCols; col++) {
        const ux = ((col + 0.5) / semiGridCols) * 2 - 1;
        if (ux * ux + uy * uy > 1.0) {
          continue;
        }
        const idx = row * semiGridCols + col;

        if (compTraces) {
          hitColors.length = 0;
          let maxEnergy = 0;
          for (let t = 0; t < compTraces.length; t++) {
            const e = compTraces[t].state._polarSampleGrid[idx];
            if (e >= 0.045) {
              hitColors.push(compTraces[t].color);
              if (e > maxEnergy) {
                maxEnergy = e;
              }
            }
          }
          if (hitColors.length === 0) {
            continue;
          }
          const alpha = Math.min(
            0.96,
            (0.24 + 0.72 * Math.pow(maxEnergy, 0.75)) * brightnessScale,
          );
          const color =
            hitColors.length === 1
              ? hitColors[0]
              : hitColors.length === 2
                ? computePairOverlapHex(hitColors[0], hitColors[1])
                : computeOverlapHex(hitColors);
          ctx.fillStyle = traceColor(color, alpha, color);
          drawPixelCell(ctx, cx + ux * radius - halfCell, py, cellPx);
        } else {
          const e = this._polarSampleGrid[idx];
          if (e < 0.03) {
            continue;
          }
          const theta = Math.atan2(uy, ux);
          const inPhase = isInPhaseStereoAngle(theta);
          const alpha = Math.min(
            0.96,
            (0.2 + 0.76 * Math.pow(e, 0.75)) * brightnessScale,
          );
          if (inPhase) {
            const rgb = e > 0.65 ? theme.accentGlowRgb : theme.accentRgb;
            ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(2)})`;
          } else {
            ctx.fillStyle = `rgba(226, 178, 86, ${(alpha * 0.92).toFixed(2)})`;
          }
          drawPixelCell(ctx, cx + ux * radius - halfCell, py, cellPx);
        }
      }
    }
  }

  private _drawPolarLevelMatrix(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
  ): void {
    const theme = getOscilloscopeTheme();
    const stepPx = (2 * radius) / semiGridCols;
    const cellPx = Math.max(2, stepPx * 0.72);
    const halfCell = cellPx * 0.5;
    this._drawSemicircleDotBackdrop(ctx, cx, cy, radius, cellPx, theme.dotGrid);

    const compTraces = this._comparison
      ? this._collectComparisonTraces()
      : null;
    const singleNorm = compTraces
      ? 0
      : polarLevelDrawNorm(this._polarDisplayScale);
    if (!compTraces && singleNorm <= 0) {
      return;
    }
    const compNorms = compTraces
      ? compTraces.map((t) => polarLevelDrawNorm(t.state._polarDisplayScale))
      : null;
    const hitColors: string[] = [];

    for (let row = 0; row < semiGridRows; row++) {
      const uy = 1 - (row + 0.5) / semiGridRows;
      const py = cy - uy * radius - halfCell;
      for (let col = 0; col < semiGridCols; col++) {
        const ux = ((col + 0.5) / semiGridCols) * 2 - 1;
        const rSq = ux * ux + uy * uy;
        if (rSq > 1.0) {
          continue;
        }
        const rNorm = Math.sqrt(rSq);
        const theta = Math.atan2(uy, ux);

        if (compTraces && compNorms) {
          hitColors.length = 0;
          let maxEdgeFactor = 0;
          for (let t = 0; t < compTraces.length; t++) {
            const norm = compNorms[t];
            if (norm <= 0) {
              continue;
            }
            const rmsVal = interpolatePolarRmsAtAngle(
              compTraces[t].state._polarRms,
              theta,
            );
            const envNorm = polarLevelDrawLength(rmsVal, norm);
            if (rNorm <= envNorm && envNorm > 0.02) {
              hitColors.push(compTraces[t].color);
              const edge =
                envNorm - rNorm < 0.085 ? 1 : 0.4 + 0.45 * (rNorm / envNorm);
              if (edge > maxEdgeFactor) {
                maxEdgeFactor = edge;
              }
            }
          }
          if (hitColors.length === 0) {
            continue;
          }
          const color =
            hitColors.length === 1
              ? hitColors[0]
              : hitColors.length === 2
                ? computePairOverlapHex(hitColors[0], hitColors[1])
                : computeOverlapHex(hitColors);
          const alpha = Math.min(0.95, 0.25 + 0.68 * maxEdgeFactor);
          ctx.fillStyle = traceColor(color, alpha, color);
          drawPixelCell(ctx, cx + ux * radius - halfCell, py, cellPx);
        } else {
          const rmsVal = interpolatePolarRmsAtAngle(this._polarRms, theta);
          const envNorm = polarLevelDrawLength(rmsVal, singleNorm);
          if (rNorm > envNorm || envNorm <= 0.02) {
            continue;
          }
          const isCrest = envNorm - rNorm < 0.085;
          const radialRatio = rNorm / Math.max(0.05, envNorm);
          const alpha = isCrest ? 0.92 : 0.24 + 0.48 * radialRatio;
          const rgb = isCrest ? theme.accentGlowRgb : theme.accentRgb;
          ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(2)})`;
          drawPixelCell(ctx, cx + ux * radius - halfCell, py, cellPx);
        }
      }
    }
  }

  private _rasterizeLissajousInto(
    points: readonly LissajousPoint[],
    out: Float32Array,
  ): void {
    out.fill(0);
    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      const ux = -pt.s;
      const uy = pt.m;
      const col = Math.max(
        0,
        Math.min(circleGridDim - 1, Math.floor((ux + 1) * 0.5 * circleGridDim)),
      );
      const row = Math.max(
        0,
        Math.min(circleGridDim - 1, Math.floor((1 - uy) * 0.5 * circleGridDim)),
      );
      const idx = row * circleGridDim + col;
      if (pt.alpha > out[idx]) {
        out[idx] = pt.alpha;
      }
    }
  }

  private _drawLissajousMatrix(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
  ): void {
    const theme = getOscilloscopeTheme();
    const stepPx = (2 * radius) / circleGridDim;
    const cellPx = Math.max(2, stepPx * 0.72);
    const halfCell = cellPx * 0.5;
    this._drawCircleDotBackdrop(ctx, cx, cy, radius, cellPx, theme.dotGrid);

    const compTraces = this._comparison
      ? this._collectComparisonTraces()
      : null;

    if (compTraces) {
      for (let t = 0; t < compTraces.length; t++) {
        this._rasterizeLissajousInto(
          compTraces[t].state._lissajouPoints,
          compTraces[t].state._lissajousGrid,
        );
      }
      const hitColors: string[] = [];
      for (let row = 0; row < circleGridDim; row++) {
        const uy = 1 - ((row + 0.5) / circleGridDim) * 2;
        const py = cy - uy * radius - halfCell;
        for (let col = 0; col < circleGridDim; col++) {
          const ux = ((col + 0.5) / circleGridDim) * 2 - 1;
          if (ux * ux + uy * uy > 1.0) {
            continue;
          }
          const idx = row * circleGridDim + col;
          hitColors.length = 0;
          let maxAlpha = 0;
          for (let t = 0; t < compTraces.length; t++) {
            const a = compTraces[t].state._lissajousGrid[idx];
            if (a >= alphaMin) {
              hitColors.push(compTraces[t].color);
              if (a > maxAlpha) {
                maxAlpha = a;
              }
            }
          }
          if (hitColors.length === 0) {
            continue;
          }
          const color =
            hitColors.length === 1
              ? hitColors[0]
              : hitColors.length === 2
                ? computePairOverlapHex(hitColors[0], hitColors[1])
                : computeOverlapHex(hitColors);
          const alpha = Math.min(0.95, 0.25 + maxAlpha * scatterDrawAlpha);
          ctx.fillStyle = traceColor(color, alpha, color);
          drawPixelCell(ctx, cx + ux * radius - halfCell, py, cellPx);
        }
      }
      return;
    }

    this._rasterizeLissajousInto(this._lissajouPoints, this._lissajousGrid);
    const grid = this._lissajousGrid;
    for (let row = 0; row < circleGridDim; row++) {
      const uy = 1 - ((row + 0.5) / circleGridDim) * 2;
      const py = cy - uy * radius - halfCell;
      for (let col = 0; col < circleGridDim; col++) {
        const ux = ((col + 0.5) / circleGridDim) * 2 - 1;
        if (ux * ux + uy * uy > 1.0) {
          continue;
        }
        const a = grid[row * circleGridDim + col];
        if (a < alphaMin) {
          continue;
        }
        const alpha = Math.min(0.96, 0.24 + a * scatterDrawAlpha);
        const rgb = a > 0.45 ? theme.accentGlowRgb : theme.accentRgb;
        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(2)})`;
        drawPixelCell(ctx, cx + ux * radius - halfCell, py, cellPx);
      }
    }
  }

  override dispose() {
    this._sdkSuspended = true;
    this._stopRaf();
    this._comparisonTraces.clear();
    super.dispose();
  }
}
