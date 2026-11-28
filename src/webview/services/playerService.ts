import { EventType } from "../events";
import Service from "../service";
import PlayerSettingsService from "./playerSettingsService";
import AnalyzeSettingsService from "./analyzeSettingsService";
import {
  monitorBandMaskAll,
  monitoringGainsForMode,
  sanitizeMonitorBandEdges,
  populationCountBits,
} from "../utils/liveMonitoring";
import {
  LoudnessWorkletNode,
  type LoudnessMeasurements,
} from "loudness-worklet";
import { loadLoudnessWorkletModule } from "../utils/loudnessWorkletLoader";
import type { EditListenMode } from "./editExportSettingsService";
import type HeadphoneEqSettingsService from "./headphoneEqSettingsService";
import { createEqChain, disposeEqNodes } from "./headphoneEqService";
import type { ISeekTransport } from "./transportInterface";
import {
  FoaMonitorGraph,
  connectFoaStereoOutput,
  type FoaRenderGraphOptions,
} from "../utils/foaRenderGraph";
import {
  resolveWebviewNonce,
  setOmnitoneScriptUri,
} from "../utils/omnitoneLoader";
import {
  FOA_MONITOR_CHANNEL_COUNT,
  foaRoute,
  type FoaPlaybackRoute,
  type FoaPlaybackRouteStage,
} from "../types/foaMonitor";

/**
 * Builds the FOA monitor graph for one playback session.
 *
 * Production uses {@link FoaMonitorGraph}; tests inject a fake factory so the
 * routing decisions (attach / detach / crossfade / fallback) can be asserted
 * without a real Web Audio implementation.
 */
export type FoaMonitorGraphFactory = (
  options: FoaRenderGraphOptions,
) => FoaMonitorGraph;

/** Optional constructor seams; omitted by every existing caller. */
export interface PlayerServiceOptions {
  /** Override the FOA graph factory (tests, alternative renderers). */
  foaGraphFactory?: FoaMonitorGraphFactory;
  /**
   * Webview URI of the vendored Omnitone script (`CONFIG.omnitoneUri`).
   *
   * When set, it is published to the shared loader once, so the binaural
   * renderer can be built. When omitted, the loader keeps whatever URI the host
   * already configured; if there is none, binaural reports `unavailable` and
   * the stereo decode keeps playing — never silence.
   */
  omnitoneScriptUri?: string | null;
}

/**
 * Where the playable source currently goes.
 *
 * - `direct`  — the pre-FOA path (source → EQ/HPF/LPF/gain), also used by a
 *   4-channel source while the monitor is off.
 * - `foa`     — the source feeds the monitor, whose decoded L/R pair feeds the
 *   same downstream chain.
 * - `bypass`  — the Processed edit-listen render. It is an offline product and
 *   the export never includes FOA, so monitoring it would be misleading.
 */
type ProgramPath = "direct" | "foa" | "bypass";

export default class PlayerService extends Service implements ISeekTransport {
  private _audioContext: AudioContext;
  private _audioBuffer: AudioBuffer;
  private _playerSettingsService: PlayerSettingsService;
  private _analyzeSettingsService: AnalyzeSettingsService;

  private _isPlaying: boolean = false;
  private _lastStartAcTime: number = 0;
  private _currentSec: number = 0;
  /** Fixed playback start / cue time (white line). Not advanced by pause or tick. */
  private _playbackPosition: number = 0;
  private _source: AudioBufferSourceNode;

  public get playbackPosition() {
    return this._playbackPosition;
  }

  /**
   * Sets the fixed playback cue (absolute seconds). Play always starts from here;
   * pausing does not move this value.
   */
  public setPlaybackPosition(sec: number) {
    this._playbackPosition = Math.max(
      0,
      Math.min(sec, this._audioBuffer.duration),
    );
    this.dispatchEvent(
      new CustomEvent(EventType.UPDATE_PLAYBACK_POSITION, {
        detail: {
          sec: this._playbackPosition,
          percent: (100 * this._playbackPosition) / this._audioBuffer.duration,
        },
      }),
    );
  }

  public get isPlaying() {
    return this._isPlaying;
  }

  public getAudioDuration(): number {
    return this._audioBuffer.duration;
  }
  public get currentSec() {
    return this._currentSec;
  }

  private _gainNode: GainNode;
  private _userVolume = 1;
  private _hearingProtectionActive = false;

  /** User-requested output gain (0–1.2); unaffected by hearing protection. */
  public get volume() {
    return this._userVolume;
  }
  public set volume(value: number) {
    this._userVolume = Math.max(0, Math.min(1.2, value));
    this._applyOutputGain();
  }

  public get hearingProtectionActive(): boolean {
    return this._hearingProtectionActive;
  }

  public setHearingProtectionActive(active: boolean): void {
    if (this._hearingProtectionActive === active) {
      return;
    }
    this._hearingProtectionActive = active;
    this._applyOutputGain();
    this.dispatchEvent(
      new CustomEvent(EventType.UPDATE_HEARING_PROTECTION, {
        detail: { active: this._hearingProtectionActive },
      }),
    );
  }

  private _applyOutputGain(): void {
    if (!this._gainNode) {
      return;
    }
    this._gainNode.gain.value = this._hearingProtectionActive
      ? 0
      : this._userVolume;
  }

  private _hpfNode: BiquadFilterNode;
  private _lpfNode: BiquadFilterNode;
  private _headphoneEqSettings: HeadphoneEqSettingsService | null = null;
  private _eqNodes: AudioNode[] = [];

  // Live analyser graph nodes (created/destroyed on demand)
  private _liveGraphActive: boolean = false;
  private _splitter: ChannelSplitterNode | null = null;
  private _merger: ChannelMergerNode | null = null;
  private _analyserL: AnalyserNode | null = null;
  private _analyserR: AnalyserNode | null = null;
  private _gLL: GainNode | null = null;
  private _gLR: GainNode | null = null;
  private _gRL: GainNode | null = null;
  private _gRR: GainNode | null = null;
  private _loudnessWorklet: AudioWorkletNode | null = null;
  private _loudnessWorkletPromise: Promise<AudioWorkletNode | null> | null =
    null;
  private _latestLoudness: LoudnessMeasurements | null = null;
  private _sessionMaxTruePeakDbTp = Number.NEGATIVE_INFINITY;

  private _seekbarValue: number = 0;
  private _animationFrameID: number = 0;

  private _editListenActive = false;
  private _editListenMode: EditListenMode = "dry";
  private _editRegionStart = 0;
  private _editRegionEnd = 0;
  private _editProcessedBuffer: AudioBuffer | null = null;
  /** Playback offset (seconds) passed to AudioBufferSourceNode.start for the current session. */
  private _editPlayStartOffset = 0;
  /** Bumps on each gain-routing reconnect to ignore stale async worklet callbacks. */
  private _gainConnectGeneration = 0;

  // ─── FOA monitor (v0.7.0) ──────────────────────────────────────────────────
  private readonly _foaGraphFactory: FoaMonitorGraphFactory;
  /** Lazy monitor graph; only allocated for a 4-channel document with FOA on. */
  private _foaGraph: FoaMonitorGraph | null = null;
  /** Which program the chain head is fed by. */
  private _programPath: ProgramPath = "direct";
  /** Last published route, so identical states do not re-emit or reset meters. */
  private _foaRoute: FoaPlaybackRoute | null = null;
  /** Async binaural work is only applied if this token is still current. */
  private _foaLoadGeneration = 0;
  /** Source node currently connected to the monitor input, for teardown. */
  private _foaFedSource: AudioBufferSourceNode | null = null;
  /** Stereo merger that carries the monitor's L/R pair into the chain head. */
  private _foaOutputMerger: ChannelMergerNode | null = null;
  /**
   * Monotonic counter for the source node. `pause()` / natural end bump it so a
   * binaural `initialize()` that resolves afterwards cannot resurrect audio.
   */
  private _sourceGeneration = 0;
  /** Buffer decoded for this session (processed loop buffer during edit listen). */
  private _programBuffer: AudioBuffer | null = null;
  /** First node of the downstream chain (EQ input / HPF / LPF / gain). */
  private _programHeadNode: AudioNode | null = null;
  /** Reason attached to a failed binaural route (`unavailable` only). */
  private _foaRouteDetail: string | undefined;
  /** A binaural attempt failed; the flag holds until a retry or mode change. */
  private _foaBinauralFailed = false;
  /** Program that was audible before the failed binaural attempt. */
  private _foaFallback: "raw" | "stereo" = "raw";

  constructor(
    audioContext: AudioContext,
    audioBuffer: AudioBuffer,
    playerSettingsService: PlayerSettingsService,
    analyzeSettingsService: AnalyzeSettingsService,
    headphoneEqSettings?: HeadphoneEqSettingsService,
    options?: PlayerServiceOptions,
  ) {
    super();
    this._foaGraphFactory =
      options?.foaGraphFactory ?? ((opts) => new FoaMonitorGraph(opts));
    // Publish the packaged script URI through the shared loader. The host reads
    // it from the existing CONFIG payload; passing it here keeps `webview.ts`
    // free of FOA-specific wiring, and a missing URI simply leaves binaural
    // unavailable (stereo decode still plays).
    if (options?.omnitoneScriptUri) {
      setOmnitoneScriptUri(options.omnitoneScriptUri);
    }
    this._audioContext = audioContext;
    this._audioBuffer = audioBuffer;
    this._playerSettingsService = playerSettingsService;
    this._analyzeSettingsService = analyzeSettingsService;
    this._headphoneEqSettings = headphoneEqSettings ?? null;

    // init volume — do NOT connect to destination here; routing is decided in play()
    this._gainNode = this._audioContext.createGain();

    // init high-pass filter
    this._hpfNode = this._audioContext.createBiquadFilter();
    this._hpfNode.type = "highpass";
    this._hpfNode.Q.value = Math.SQRT1_2; // butterworth

    // init low-pass filter
    this._lpfNode = this._audioContext.createBiquadFilter();
    this._lpfNode.type = "lowpass";
    this._lpfNode.Q.value = Math.SQRT1_2; // butterworth

    // play again if filter related setting is changed
    const applyFilters = () => {
      if (!this._isPlaying) {
        return;
      }
      if (this._editListenActive && this._editListenMode === "processed") {
        return;
      }
      this.pause();
      this.play();
    };
    this._playerSettingsService.addEventListener(
      EventType.PS_UPDATE_ENABLE_HPF,
      applyFilters,
    );
    this._playerSettingsService.addEventListener(
      EventType.PS_UPDATE_HPF_FREQUENCY,
      applyFilters,
    );
    this._playerSettingsService.addEventListener(
      EventType.PS_UPDATE_ENABLE_LPF,
      applyFilters,
    );
    this._playerSettingsService.addEventListener(
      EventType.PS_UPDATE_LPF_FREQUENCY,
      applyFilters,
    );

    const applyHeadphoneEq = () => {
      if (!this._isPlaying) {
        return;
      }
      if (this._editListenActive && this._editListenMode === "processed") {
        return;
      }
      this.pause();
      this.play();
    };
    if (this._headphoneEqSettings) {
      this._headphoneEqSettings.addEventListener(
        EventType.HE_UPDATE_BYPASSED,
        applyHeadphoneEq,
      );
      this._headphoneEqSettings.addEventListener(
        EventType.HE_UPDATE_PROFILE,
        applyHeadphoneEq,
      );
    }

    // Reconfigure downstream routing without restarting the source at its cue.
    const onLiveToggle = () => this._refreshLiveRouting();
    this._analyzeSettingsService.addEventListener(
      EventType.AS_UPDATE_SHOW_LEVEL_METER,
      onLiveToggle,
    );
    this._analyzeSettingsService.addEventListener(
      EventType.AS_UPDATE_SHOW_LIVE_ANALYSIS,
      onLiveToggle,
    );
    this._analyzeSettingsService.addEventListener(
      EventType.AS_UPDATE_HEARING_PROTECTION_ENABLED,
      () => {
        if (!this._analyzeSettingsService.hearingProtectionEnabled) {
          this.setHearingProtectionActive(false);
        }
        onLiveToggle();
      },
    );

    // fftSize change — only update fftSize if analysers exist; no glitch since
    // analysers are not in the signal path (they tap, not block)
    this._analyzeSettingsService.addEventListener(
      EventType.AS_UPDATE_LIVE_ANALYSIS_FFT_SIZE,
      () => this._syncAnalyserFftSize(),
    );

    this._analyzeSettingsService.addEventListener(
      EventType.AS_UPDATE_LIVE_SPECTRUM_MODE,
      () => this._syncAnalyserFftSize(),
    );

    this._analyzeSettingsService.addEventListener(
      EventType.AS_UPDATE_LIVE_MONITORING_MODE,
      onLiveToggle,
    );

    this._analyzeSettingsService.addEventListener(
      EventType.AS_UPDATE_MONITOR_BAND_EDGES,
      onLiveToggle,
    );
    this._analyzeSettingsService.addEventListener(
      EventType.AS_UPDATE_MONITOR_BAND_SOLO_MASK,
      onLiveToggle,
    );

    // FOA monitor selection/pose. Mode, order, normalization and pose are all
    // in-place graph updates: none of them may restart the source or move the
    // cue, so this deliberately does not reuse the `applyFilters` path.
    this._playerSettingsService.addEventListener(
      EventType.PS_UPDATE_FOA_MONITOR,
      () => this._applyFoaSettings(),
    );
  }

  /** Returns the live analyser pair, or null when the live graph is not active. */
  public getAnalysers(): { left: AnalyserNode; right: AnalyserNode } | null {
    if (!this._liveGraphActive || !this._analyserL || !this._analyserR) {
      return null;
    }
    return { left: this._analyserL, right: this._analyserR };
  }

  /** Set analyser fftSize: CQT mode forces 32768; FFT mode uses the user setting. */
  private _syncAnalyserFftSize(): void {
    const fftSize =
      this._analyzeSettingsService.liveSpectrumMode === "cqt"
        ? 32768
        : this._analyzeSettingsService.liveAnalysisFftSize;
    if (this._analyserL) {
      this._analyserL.fftSize = fftSize;
    }
    if (this._analyserR) {
      this._analyserR.fftSize = fftSize;
    }
  }

  public get audioContext(): AudioContext {
    return this._audioContext;
  }

  /** Current live FOA route snapshot, or null when no monitor is running. */
  public get foaRoute(): FoaPlaybackRoute | null {
    return this._foaRoute;
  }

  /**
   * Monitor program that is actually audible.
   *
   * A 4-channel document with the monitor `off` (or a document that is not
   * 4-channel at all) is listening to the untouched source channels, which the
   * UI reports as `source`.
   */
  public get effectiveFoaStage(): FoaPlaybackRouteStage {
    return this._foaGraph?.stage ?? "source";
  }

  public get sampleRate(): number {
    return this._audioBuffer.sampleRate;
  }

  public get editListenActive() {
    return this._editListenActive;
  }

  public setEditListenState(opts: {
    active: boolean;
    mode?: EditListenMode;
    regionStart?: number;
    regionEnd?: number;
    processedBuffer?: AudioBuffer | null;
  }): void {
    this._editListenActive = opts.active;
    if (!opts.active) {
      this._editProcessedBuffer = null;
      return;
    }
    if (opts.mode !== undefined) {
      this._editListenMode = opts.mode;
    }
    if (opts.regionStart !== undefined) {
      this._editRegionStart = opts.regionStart;
    }
    if (opts.regionEnd !== undefined) {
      this._editRegionEnd = opts.regionEnd;
    }
    if (opts.processedBuffer !== undefined) {
      this._editProcessedBuffer = opts.processedBuffer;
    }
  }

  private _clampToEditRegion(sec: number): number {
    if (!this._editListenActive) {
      return sec;
    }
    const lo = this._editRegionStart;
    const hi = this._editRegionEnd;
    if (hi <= lo) {
      return lo;
    }
    return Math.max(lo, Math.min(sec, hi - 1e-6));
  }

  private _playbackSecAtAcTime(acTime: number): number {
    const elapsed = acTime - this._lastStartAcTime;
    if (!this._editListenActive) {
      return this._currentSec + elapsed;
    }
    const regionLen = this._editRegionEnd - this._editRegionStart;
    if (regionLen <= 0) {
      return this._editRegionStart;
    }
    if (this._editListenMode === "processed" && this._editProcessedBuffer) {
      const bufDur = Math.max(this._editProcessedBuffer.duration, 1e-6);
      const offsetInRegion = (this._editPlayStartOffset + elapsed) % bufDur;
      return this._editRegionStart + offsetInRegion;
    }
    const offsetInRegion =
      (this._editPlayStartOffset - this._editRegionStart + elapsed) % regionLen;
    return this._editRegionStart + offsetInRegion;
  }

  /** Latest loudness-worklet measurements (stereo program). */
  public getLoudnessMeasurements(): LoudnessMeasurements | null {
    return this._latestLoudness;
  }

  /** Session maximum true peak (dBTP) from loudness-worklet. */
  public get sessionMaxTruePeakDbTp(): number {
    return this._sessionMaxTruePeakDbTp;
  }

  public resetLoudnessSessionPeaks(): void {
    this._sessionMaxTruePeakDbTp = Number.NEGATIVE_INFINITY;
  }

  // ─── Private graph helpers ─────────────────────────────────────────────────

  private _monitorBandNodes: AudioNode[] = [];

  // ─── FOA monitor helpers ───────────────────────────────────────────────────

  /** Decoded channel count of the buffer currently loaded for playback. */
  private _programChannelCount(): number {
    return (
      this._programBuffer?.numberOfChannels ??
      this._audioBuffer.numberOfChannels
    );
  }

  /**
   * `true` when this playback session must be auditioned through the monitor.
   *
   * Only an exactly four-channel program with a selected monitor program
   * qualifies. A 4-channel file is not ambisonic by construction, so the user
   * has to opt in; every other channel count keeps the untouched path.
   */
  private _shouldUseFoa(channels = this._programChannelCount()): boolean {
    return (
      channels === FOA_MONITOR_CHANNEL_COUNT &&
      this._playerSettingsService.canUseFoaMonitor &&
      this._playerSettingsService.foaMonitorSettings.mode !== "off"
    );
  }

  /** Create the monitor graph for this context on first use. */
  private _ensureFoaGraph(): FoaMonitorGraph {
    if (this._foaGraph) {
      return this._foaGraph;
    }
    const settings = this._playerSettingsService.foaMonitorSettings;
    const graph = this._foaGraphFactory({
      context: this._audioContext,
      mode: settings.mode,
      order: settings.order,
      normalization: settings.normalization,
      yawDeg: settings.yawDeg,
      pitchDeg: settings.pitchDeg,
      realtime: true,
      createOmnitone: (context) =>
        FoaMonitorGraph.fromPackagedScript(context, {
          nonce: resolveWebviewNonce(),
        }),
    });
    this._foaGraph = graph;
    return graph;
  }

  /** Release the monitor graph and every node/renderer it owns. */
  private _disposeFoaGraph(): void {
    this._foaLoadGeneration++;
    this._foaFedSource = null;
    this._detachFoaOutput();
    const graph = this._foaGraph;
    this._foaGraph = null;
    if (!graph) {
      return;
    }
    try {
      graph.dispose();
    } catch {
      /* teardown must never break playback */
    }
  }

  /** Drop the stereo merger that carried the monitor into the chain head. */
  private _detachFoaOutput(): void {
    const merger = this._foaOutputMerger;
    this._foaOutputMerger = null;
    if (!merger) {
      return;
    }
    try {
      merger.disconnect();
    } catch {
      /* already detached */
    }
  }

  /**
   * Connect the monitor's L/R pair into the chain head, exactly once per graph.
   *
   * Re-running this would connect `left`/`right` to a second merger while the
   * first is still attached, so the existing merger is reused instead.
   */
  private _attachFoaOutput(graph: FoaMonitorGraph, head: AudioNode): void {
    if (this._foaOutputMerger) {
      return;
    }
    const merger = connectFoaStereoOutput(graph);
    this._foaOutputMerger = merger;
    merger.connect(head);
  }

  /**
   * Route the live source into either the monitor or the untouched chain head.
   *
   * This only moves connections; the source keeps its clock and cue, so mode,
   * order, normalization and pose changes never restart playback.
   */
  private _routeSourceToProgram(): void {
    const source = this._source;
    const head = this._programHeadNode;
    if (!source || !head) {
      return;
    }
    const channels = this._programChannelCount();
    const useFoa = this._shouldUseFoa(channels);

    try {
      source.disconnect();
    } catch {
      /* already detached */
    }

    if (!useFoa) {
      this._programPath = "direct";
      this._foaFedSource = null;
      this._disposeFoaGraph();
      source.connect(head);
      return;
    }

    const graph = this._ensureFoaGraph();
    this._attachFoaOutput(graph, head);
    source.connect(graph.input);
    this._programPath = "foa";
    this._foaFedSource = source;
    // The graph starts loading binaural in its constructor when asked to; own
    // the promise here so the route publication and stale-result guard apply to
    // the very first play as well as to later mode changes.
    if (graph.mode === "binaural") {
      this._prepareFoaBinaural(graph);
    }
  }

  /**
   * Connect the live source straight to the chain head (pre-FOA behaviour).
   *
   * Used for the Processed edit-listen loop, which is an offline product and is
   * therefore never monitored, and for every non-FOA program.
   */
  private _routeSourceDirect(
    head: AudioNode,
    path: ProgramPath = "direct",
  ): void {
    this._programPath = path;
    this._disposeFoaGraph();
    if (this._source) {
      try {
        this._source.disconnect();
      } catch {
        /* already detached */
      }
      this._source.connect(head);
    }
  }

  /**
   * Apply the current FOA settings to the running graph.
   *
   * Layout and pose are in-place updates and mode is retargeted with the core's
   * 10 ms complementary fade, so nothing here rebuilds the source or the cue.
   */
  private _applyFoaSettings(): void {
    if (this._isDisposed) {
      return;
    }
    const settings = this._playerSettingsService.foaMonitorSettings;
    const channels = this._programChannelCount();

    if (this._programPath === "bypass") {
      // A processed preview is an export product; keep its path and only
      // refresh the readout so the UI can explain why no monitor is running.
      this._publishFoaRoute();
      return;
    }

    if (!this._shouldUseFoa(channels)) {
      if (this._programPath === "foa" && this._source) {
        this._routeSourceToProgram();
      } else {
        this._disposeFoaGraph();
        this._programPath = "direct";
      }
      this._publishFoaRoute();
      return;
    }

    // Idle documents keep no monitor nodes: the graph is built by play(), which
    // is also the point where the decoded program and its channel count exist.
    if (!this._source || !this._programHeadNode) {
      this._disposeFoaGraph();
      this._publishFoaRoute();
      return;
    }

    if (this._programPath !== "foa" || !this._foaGraph) {
      // Entering the monitor from the raw path: rebuild with current settings,
      // then move only the connection (the source keeps its clock and cue).
      this._routeSourceToProgram();
      this._publishFoaRoute();
      return;
    }

    const graph = this._foaGraph;
    graph.setLayout(settings.order, settings.normalization);
    graph.setPose(settings.yawDeg, settings.pitchDeg);
    if (graph.mode !== settings.mode) {
      // Remember what was audible so a failed binaural load can restore it.
      if (
        settings.mode === "binaural" &&
        this._programPath === "foa" &&
        graph.mode === "stereo"
      ) {
        this._foaFallback = "stereo";
      } else if (settings.mode === "binaural" && this._programPath !== "foa") {
        this._foaFallback = "raw";
      }
      graph.setMode(settings.mode);
      this._foaRouteDetail = undefined;
      this._foaBinauralFailed = false;
      // Leaving Binaural invalidates an in-flight load: the user asked for a
      // different program, so a late success must not flip the route back.
      if (settings.mode !== "binaural") {
        this._foaLoadGeneration++;
      }
    }
    if (settings.mode === "binaural") {
      this._prepareFoaBinaural(graph);
    }
    this._publishFoaRoute();
  }

  /**
   * Start (or retry) the binaural branch.
   *
   * Stereo stays audible for the whole load, and a failure leaves the working
   * stereo decode at unity. The generation check drops results that arrive
   * after the source, the graph or the mode changed.
   */
  private _prepareFoaBinaural(graph: FoaMonitorGraph, force = false): void {
    if (!graph) {
      return;
    }
    // `prepareBinaural()` is idempotent in the core, so only skip the calls
    // that cannot make progress: an already-audible render, or a failure that
    // only `retryFoaBinaural()` may restart (`force`).
    if (
      !force &&
      (graph.stage === "binaural" || graph.stage === "unavailable")
    ) {
      return;
    }
    const generation = ++this._foaLoadGeneration;
    const sourceGeneration = this._sourceGeneration;
    void graph.prepareBinaural().then((ready) => {
      if (
        this._isDisposed ||
        generation !== this._foaLoadGeneration ||
        sourceGeneration !== this._sourceGeneration ||
        graph !== this._foaGraph
      ) {
        return;
      }
      if (!ready) {
        this._foaBinauralFailed = true;
        this._foaRouteDetail =
          "Binaural renderer unavailable — staying on the stereo decode.";
        if (this._foaFallback === "raw") {
          // Nothing FOA was audible before this attempt: hand the source back
          // to its original path instead of leaving it on a decode the user
          // never asked for. The graph goes away; retry rebuilds it.
          this._foaRouteDetail =
            "Binaural renderer unavailable — playing the four channels " +
            "unchanged.";
          this._disposeFoaGraph();
          this._programPath = "direct";
          const head = this._programHeadNode;
          if (this._source && head) {
            try {
              this._source.disconnect();
            } catch {
              /* already detached */
            }
            this._source.connect(head);
          }
        }
        this._publishFoaRoute();
        return;
      }
      this._foaBinauralFailed = false;
      this._foaRouteDetail = undefined;
      this._publishFoaRoute();
    });
  }

  /** Public retry for a failed binaural load (route badge / settings panel). */
  public retryFoaBinaural(): void {
    if (this._isDisposed) {
      return;
    }
    const settings = this._playerSettingsService.foaMonitorSettings;
    if (settings.mode !== "binaural" || this._programPath === "bypass") {
      return;
    }
    this._foaBinauralFailed = false;
    this._foaRouteDetail = undefined;

    // The failed attempt may have released the graph (raw fallback); rebuild
    // from the current settings and re-attach without restarting the source.
    const graph =
      this._foaGraph ??
      (this._source && this._programHeadNode
        ? (this._routeSourceToProgram(), this._foaGraph)
        : this._ensureFoaGraph());
    if (graph) {
      this._prepareFoaBinaural(graph, true);
    }
    this._publishFoaRoute();
  }

  /** Effective audible program, with `loading` folding onto the still-audible one. */
  private _effectiveProgram(
    stage: FoaPlaybackRouteStage | null,
  ): "source" | "stereo" | "binaural" {
    if (!stage) {
      return "source";
    }
    switch (stage) {
      case "binaural":
        return "binaural";
      case "loading":
        // Stereo stays audible while HRIRs load.
        return "stereo";
      case "unavailable":
        // A failed binaural attempt falls back to whatever was audible before.
        return this._foaFallback === "raw" ? "source" : "stereo";
      case "stereo":
        return "stereo";
      default:
        return "source";
    }
  }

  /** Stable identity of a route: pose alone must not re-emit or reset meters. */
  private _foaRouteKey(route: FoaPlaybackRoute): string {
    return [
      route.stage,
      route.channelCount,
      route.settings.mode,
      route.settings.order,
      route.settings.normalization,
      route.detail ?? "",
    ].join("|");
  }

  /**
   * Publish the FOA route when its identity changed.
   *
   * Dragging yaw/pitch updates the pose continuously; the snapshot getter stays
   * current but the event (and the level-meter reset it triggers) only fires on
   * an effective source/program transition.
   */
  private _publishFoaRoute(): void {
    const settings = this._playerSettingsService.foaMonitorSettings;
    const channels = this._programChannelCount();
    const bypassed = this._programPath === "bypass";
    const wanted = !bypassed && this._shouldUseFoa(channels);
    let stage: FoaPlaybackRouteStage;
    if (bypassed || !wanted) {
      stage = "source";
    } else if (this._foaGraph) {
      stage = this._foaGraph.stage;
    } else {
      // A failed binaural attempt released the graph and fell back to the raw
      // path. Keeping `unavailable` published is what exposes the error and
      // keeps the retry affordance alive.
      stage = this._foaBinauralFailed ? "unavailable" : "source";
    }
    const detail = bypassed
      ? "Processed preview is not monitored: the processed render is " +
        "exported without FOA."
      : this._foaRouteDetail;
    const route = foaRoute(stage, settings, channels, detail);
    const previous = this._foaRoute;
    const programChanged =
      this._effectiveProgram(previous?.stage ?? null) !==
      this._effectiveProgram(route.stage);
    const identityChanged =
      !previous || this._foaRouteKey(previous) !== this._foaRouteKey(route);
    this._foaRoute = route;
    if (programChanged) {
      this._resetLiveMeteringState();
    }
    if (identityChanged) {
      this.dispatchEvent(
        new CustomEvent(EventType.PLAYER_FOA_ROUTE_CHANGED, {
          detail: { route },
        }),
      );
    }
  }

  /** Drop accumulated peak/loudness history after an effective program change. */
  private _resetLiveMeteringState(): void {
    this._latestLoudness = null;
    this._sessionMaxTruePeakDbTp = Number.NEGATIVE_INFINITY;
    if (!this._liveGraphActive || !this._isPlaying) {
      return;
    }
    // The worklet integrates R128/true peak over its whole lifetime and has no
    // reset message, so the only honest reset is a fresh node. It sits inside
    // the tap chain, so this only runs on a real program transition (never on a
    // pose drag) and the reconnect happens through the normal routing path.
    const worklet = this._loudnessWorklet;
    if (!worklet) {
      return;
    }
    try {
      worklet.disconnect();
    } catch {
      /* already detached */
    }
    this._loudnessWorklet = null;
    this._loudnessWorkletPromise = null;
    if (this._splitter) {
      this._connectGainToLiveGraph();
    }
  }

  private _needsLiveGraph(): boolean {
    return (
      this._analyzeSettingsService.showLevelMeter ||
      this._analyzeSettingsService.showLiveAnalysis ||
      this._analyzeSettingsService.hearingProtectionEnabled ||
      this._analyzeSettingsService.liveMonitoringMode !== "lr" ||
      !this._analyzeSettingsService.monitorBandBypassActive()
    );
  }

  /** Create or destroy the splitter→analyser→merger sub-graph as needed. */
  private _updateLiveGraph(): void {
    const needed = this._needsLiveGraph();
    if (needed === this._liveGraphActive) {
      return;
    }
    if (needed) {
      this._createLiveGraph();
    } else {
      this._destroyLiveGraph();
    }
  }

  private _applyMonitoringGains(): void {
    if (!this._gLL || !this._gLR || !this._gRL || !this._gRR) {
      return;
    }
    const g = monitoringGainsForMode(
      this._analyzeSettingsService.liveMonitoringMode,
    );
    this._gLL.gain.value = g.ll;
    this._gLR.gain.value = g.lr;
    this._gRL.gain.value = g.rl;
    this._gRR.gain.value = g.rr;
  }

  private _createLiveGraph(): void {
    const ctx = this._audioContext;
    const fftSize =
      this._analyzeSettingsService.liveSpectrumMode === "cqt"
        ? 32768
        : this._analyzeSettingsService.liveAnalysisFftSize;
    const numChannels = Math.min(2, this._audioBuffer.numberOfChannels);

    this._splitter = ctx.createChannelSplitter(numChannels);
    this._merger = ctx.createChannelMerger(2);

    this._analyserL = ctx.createAnalyser();
    // Each splitter output is mono. Fix the layout before connecting so the
    // first render quantum cannot transiently use a stereo analyser limb.
    this._analyserL.channelCount = 1;
    this._analyserL.channelCountMode = "explicit";
    this._analyserL.fftSize = fftSize;
    this._analyserL.smoothingTimeConstant = 0;

    this._analyserR = ctx.createAnalyser();
    this._analyserR.channelCount = 1;
    this._analyserR.channelCountMode = "explicit";
    this._analyserR.fftSize = fftSize;
    this._analyserR.smoothingTimeConstant = 0;

    this._gLL = ctx.createGain();
    this._gLR = ctx.createGain();
    this._gRL = ctx.createGain();
    this._gRR = ctx.createGain();

    this._splitter.connect(this._analyserL, 0);
    if (numChannels >= 2) {
      this._splitter.connect(this._analyserR, 1);
    } else {
      this._splitter.connect(this._analyserR, 0);
    }

    this._analyserL.connect(this._gLL);
    this._analyserL.connect(this._gLR);
    this._analyserR.connect(this._gRL);
    this._analyserR.connect(this._gRR);

    this._gLL.connect(this._merger, 0, 0);
    this._gLR.connect(this._merger, 0, 1);
    this._gRL.connect(this._merger, 0, 0);
    this._gRR.connect(this._merger, 0, 1);

    this._merger.connect(ctx.destination);
    this._liveGraphActive = true;
    this._applyMonitoringGains();
  }

  private _refreshLiveRouting(): void {
    if (this._isPlaying) {
      this._connectGainOutput();
    } else {
      this._updateLiveGraph();
    }
    this._applyMonitoringGains();
  }

  private _teardownMonitorBandChain(): void {
    for (const n of [...this._monitorBandNodes].reverse()) {
      try {
        (n as AudioNode).disconnect();
      } catch {
        /* ok */
      }
    }
    this._monitorBandNodes = [];
  }

  /**
   * Sum of band-pass limbs per channel between gainNode and downstream live chain.
   * Each band uses two cascaded Butterworth SOS per edge (~4th-order rolloff vs 12 dB/oct
   * single biquads) for moderate adjacent-band bleed reduction without extreme resonances.
   * `gain → split stereo → Σ(HPᵢ²·LPᵢ²) → merger` (per channel).
   */
  private _buildMonitorBandStereoMerger(): ChannelMergerNode | null {
    const ctx = this._audioContext;
    const edges = sanitizeMonitorBandEdges(
      [...this._analyzeSettingsService.monitorBandEdgesHz],
      this.sampleRate,
    );
    const mask =
      this._analyzeSettingsService.monitorBandSoloMask & monitorBandMaskAll;
    const activeBandCount = populationCountBits(mask);

    const splitIn = ctx.createChannelSplitter(2);
    const mergeStereo = ctx.createChannelMerger(2);
    const sumL = ctx.createGain();
    const sumR = ctx.createGain();
    const normalizedGain = activeBandCount > 0 ? 1 / activeBandCount : 1;
    sumL.gain.value = normalizedGain;
    sumR.gain.value = normalizedGain;
    this._monitorBandNodes.push(splitIn, mergeStereo, sumL, sumR);

    let anyBand = false;
    for (let band = 0; band < 5; band++) {
      if (((mask >> band) & 1) === 0) {
        continue;
      }
      const lo = edges[band];
      const hi = edges[band + 1];
      if (!(lo < hi && hi - lo > 0.5)) {
        continue;
      }

      const hpL1 = ctx.createBiquadFilter();
      hpL1.type = "highpass";
      hpL1.Q.value = Math.SQRT1_2;
      hpL1.frequency.value = lo;
      const hpL2 = ctx.createBiquadFilter();
      hpL2.type = "highpass";
      hpL2.Q.value = Math.SQRT1_2;
      hpL2.frequency.value = lo;
      const lpL1 = ctx.createBiquadFilter();
      lpL1.type = "lowpass";
      lpL1.Q.value = Math.SQRT1_2;
      lpL1.frequency.value = hi;
      const lpL2 = ctx.createBiquadFilter();
      lpL2.type = "lowpass";
      lpL2.Q.value = Math.SQRT1_2;
      lpL2.frequency.value = hi;

      const hpR1 = ctx.createBiquadFilter();
      hpR1.type = "highpass";
      hpR1.Q.value = Math.SQRT1_2;
      hpR1.frequency.value = lo;
      const hpR2 = ctx.createBiquadFilter();
      hpR2.type = "highpass";
      hpR2.Q.value = Math.SQRT1_2;
      hpR2.frequency.value = lo;
      const lpR1 = ctx.createBiquadFilter();
      lpR1.type = "lowpass";
      lpR1.Q.value = Math.SQRT1_2;
      lpR1.frequency.value = hi;
      const lpR2 = ctx.createBiquadFilter();
      lpR2.type = "lowpass";
      lpR2.Q.value = Math.SQRT1_2;
      lpR2.frequency.value = hi;

      splitIn.connect(hpL1, 0, 0);
      hpL1.connect(hpL2);
      hpL2.connect(lpL1);
      lpL1.connect(lpL2);
      lpL2.connect(sumL);

      splitIn.connect(hpR1, 1, 0);
      hpR1.connect(hpR2);
      hpR2.connect(lpR1);
      lpR1.connect(lpR2);
      lpR2.connect(sumR);

      this._monitorBandNodes.push(
        hpL1,
        hpL2,
        lpL1,
        lpL2,
        hpR1,
        hpR2,
        lpR1,
        lpR2,
      );
      anyBand = true;
    }

    if (!anyBand) {
      this._teardownMonitorBandChain();
      return null;
    }

    sumL.connect(mergeStereo, 0, 0);
    sumR.connect(mergeStereo, 0, 1);
    this._gainNode.connect(splitIn);
    return mergeStereo;
  }

  private _destroyLiveGraph(): void {
    this._teardownMonitorBandChain();
    try {
      this._loudnessWorklet?.disconnect();
    } catch {
      /* ok */
    }
    try {
      this._merger?.disconnect();
    } catch (_) {
      /* already disconnected */
    }
    try {
      this._gLL?.disconnect();
    } catch (_) {
      /* already disconnected */
    }
    try {
      this._gLR?.disconnect();
    } catch (_) {
      /* already disconnected */
    }
    try {
      this._gRL?.disconnect();
    } catch (_) {
      /* already disconnected */
    }
    try {
      this._gRR?.disconnect();
    } catch (_) {
      /* already disconnected */
    }
    try {
      this._analyserL?.disconnect();
    } catch (_) {
      /* already disconnected */
    }
    try {
      this._analyserR?.disconnect();
    } catch (_) {
      /* already disconnected */
    }
    try {
      this._splitter?.disconnect();
    } catch (_) {
      /* already disconnected */
    }

    this._splitter = null;
    this._merger = null;
    this._analyserL = null;
    this._analyserR = null;
    this._gLL = null;
    this._gLR = null;
    this._gRL = null;
    this._gRR = null;
    this._loudnessWorklet = null;
    this._loudnessWorkletPromise = null;
    this._latestLoudness = null;
    this._liveGraphActive = false;
  }

  private async _ensureLoudnessWorklet(): Promise<AudioWorkletNode | null> {
    if (!this._liveGraphActive) {
      return null;
    }
    if (this._loudnessWorklet) {
      return this._loudnessWorklet;
    }
    if (this._loudnessWorkletPromise) {
      return this._loudnessWorkletPromise;
    }
    this._loudnessWorkletPromise = (async () => {
      try {
        await loadLoudnessWorkletModule(this._audioContext);
        const node = new LoudnessWorkletNode(this._audioContext, {
          // Snapshot at display rate (≈60 Hz) so the LUFS / true-peak readouts
          // update every animation frame instead of every 3rd one (was 50 ms).
          processorOptions: { interval: 1 / 60, capacity: 0 },
        });
        node.port.onmessage = (
          e: MessageEvent<{ currentMeasurements: LoudnessMeasurements[] }>,
        ) => {
          const m = e.data.currentMeasurements?.[0];
          if (!m) {
            return;
          }
          this._latestLoudness = m;
          if (
            Number.isFinite(m.maximumTruePeakLevel) &&
            m.maximumTruePeakLevel > this._sessionMaxTruePeakDbTp
          ) {
            this._sessionMaxTruePeakDbTp = m.maximumTruePeakLevel;
          }
        };
        if (!this._liveGraphActive) {
          node.disconnect();
          return null;
        }
        this._loudnessWorklet = node;
        return node;
      } catch {
        return null;
      } finally {
        this._loudnessWorkletPromise = null;
      }
    })();
    return this._loudnessWorkletPromise;
  }

  private _connectGainToLiveGraph(): void {
    if (!this._splitter) {
      return;
    }
    const generation = ++this._gainConnectGeneration;
    this._teardownMonitorBandChain();
    try {
      this._gainNode.disconnect();
    } catch {
      /* ok */
    }

    const bypassBands = this._analyzeSettingsService.monitorBandBypassActive();
    let upstream: AudioNode = this._gainNode;
    if (!bypassBands) {
      const merged = this._buildMonitorBandStereoMerger();
      if (merged) {
        upstream = merged;
      }
    }

    if (this._loudnessWorklet) {
      upstream.connect(this._loudnessWorklet);
      this._loudnessWorklet.connect(this._splitter);
    } else {
      upstream.connect(this._splitter);
      void this._ensureLoudnessWorklet().then((node) => {
        if (
          generation !== this._gainConnectGeneration ||
          !node ||
          !this._liveGraphActive ||
          !this._isPlaying
        ) {
          return;
        }
        try {
          this._gainNode.disconnect();
        } catch {
          /* ok */
        }
        this._connectGainToLiveGraph();
      });
    }
  }

  /**
   * Connect _gainNode to the correct output endpoint.
   * Must be called each time play() rebuilds the source chain.
   */
  private _connectGainOutput(): void {
    this._gainConnectGeneration++;
    // gainNode always disconnects before reconnecting to avoid double-connections
    try {
      this._gainNode.disconnect();
    } catch (_) {
      /* ok */
    }

    this._updateLiveGraph();

    if (this._liveGraphActive && this._splitter) {
      this._connectGainToLiveGraph();
    } else {
      this._gainNode.connect(this._audioContext.destination);
    }
  }

  // ─── Public playback API ───────────────────────────────────────────────────

  public play() {
    const useProcessed =
      this._editListenActive &&
      this._editListenMode === "processed" &&
      this._editProcessedBuffer !== null;
    const useDryLoop = this._editListenActive && this._editListenMode === "dry";

    if (
      this._editListenActive &&
      this._editListenMode === "processed" &&
      !this._editProcessedBuffer
    ) {
      return;
    }

    // connect nodes: source → [hpf →] [lpf →] gain → [splitter → analysers → merger →] destination
    let lastNode: AudioNode = this._gainNode;

    this._lpfNode.disconnect();
    if (!useProcessed && this._playerSettingsService.enableLpf) {
      this._lpfNode.frequency.value = this._playerSettingsService.lpfFrequency;
      this._lpfNode.connect(lastNode);
      lastNode = this._lpfNode;
    }

    this._hpfNode.disconnect();
    if (!useProcessed && this._playerSettingsService.enableHpf) {
      this._hpfNode.frequency.value = this._playerSettingsService.hpfFrequency;
      this._hpfNode.connect(lastNode);
      lastNode = this._hpfNode;
    }

    disposeEqNodes(this._eqNodes);
    this._eqNodes = [];
    if (!useProcessed && this._headphoneEqSettings?.shouldApplyEq()) {
      const { nodes, chain } = createEqChain(
        this._audioContext,
        this._headphoneEqSettings,
      );
      this._eqNodes = nodes;
      if (chain) {
        chain.output.connect(lastNode);
        lastNode = chain.input;
      }
    }

    this._connectGainOutput();

    // create audioBufferSourceNode every time,
    // because audioBufferSourceNode.start() can't be called more than once.
    // https://developer.mozilla.org/en-US/docs/Web/API/AudioBufferSourceNode
    this._source = this._audioContext.createBufferSource();
    this._sourceGeneration++;

    let startOffset = this._playbackPosition;
    if (useProcessed && this._editProcessedBuffer) {
      this._source.buffer = this._editProcessedBuffer;
      this._source.loop = true;
      this._source.loopStart = 0;
      this._source.loopEnd = this._editProcessedBuffer.duration;
      const regionLen = this._editRegionEnd - this._editRegionStart;
      let inRegion = this._playbackPosition - this._editRegionStart;
      if (inRegion < 0 || inRegion >= regionLen) {
        inRegion = 0;
      }
      startOffset = inRegion;
      this._editPlayStartOffset = inRegion;
      this._currentSec = this._editRegionStart + inRegion;
    } else if (useDryLoop) {
      this._source.buffer = this._audioBuffer;
      this._source.loop = true;
      this._source.loopStart = this._editRegionStart;
      this._source.loopEnd = this._editRegionEnd;
      startOffset = this._clampToEditRegion(this._playbackPosition);
      this._editPlayStartOffset = startOffset;
      this._currentSec = startOffset;
    } else {
      this._source.buffer = this._audioBuffer;
      this._source.loop = false;
      this._currentSec = this._playbackPosition;
    }

    // The monitor is chosen from the buffer that actually plays, and the chain
    // head is captured here because `lastNode` becomes the EQ input when the
    // headphone curve is active.
    this._programBuffer = this._source.buffer;
    this._programHeadNode = lastNode;

    // Insert the monitor (or keep the untouched path). Region monitoring of the
    // Dry buffer follows the same rule; a Processed render is an offline
    // product and is never monitored, because the export does not include FOA.
    if (useProcessed) {
      this._routeSourceDirect(lastNode, "bypass");
    } else {
      this._routeSourceToProgram();
    }

    // Always start from the fixed cue (white line), not from where we last paused.
    this._isPlaying = true;
    this._lastStartAcTime = this._audioContext.currentTime;
    this._source.start(this._audioContext.currentTime, startOffset);

    // update playing status
    this.dispatchEvent(
      new CustomEvent(EventType.UPDATE_IS_PLAYING, {
        detail: {
          value: this._isPlaying,
        },
      }),
    );

    this._publishFoaRoute();

    // move seek bar
    this._animationFrameID = requestAnimationFrame(() => this.tick());
  }

  public pause() {
    // Idempotent: pause without an active source (double pause, natural end) is a no-op.
    if (!this._source) {
      return;
    }
    cancelAnimationFrame(this._animationFrameID);

    this._source.stop();
    const acTime =
      typeof this._audioContext.getOutputTimestamp === "function"
        ? this._audioContext.getOutputTimestamp()?.contextTime ??
          this._audioContext.currentTime
        : this._audioContext.currentTime;
    const stopped = Math.max(
      0,
      Math.min(this._playbackSecAtAcTime(acTime), this._audioBuffer.duration),
    );
    // Keep _playbackPosition (fixed cue / white line); only update playhead display.
    this._currentSec = stopped;
    this._seekbarValue =
      this._audioBuffer.duration > 0
        ? (100 * stopped) / this._audioBuffer.duration
        : 0;
    this._isPlaying = false;
    this._source = undefined;
    this._sourceGeneration++;
    // Stop feeding the monitor and release it; the decoder-side nodes and the
    // binaural renderer are reclaimed now instead of on the next play.
    this._teardownProgramPath();

    this.dispatchEvent(
      new CustomEvent(EventType.UPDATE_SEEKBAR, {
        detail: {
          value: this._seekbarValue,
          pos: stopped,
        },
      }),
    );

    this.dispatchEvent(
      new CustomEvent(EventType.UPDATE_IS_PLAYING, {
        detail: {
          value: this._isPlaying,
        },
      }),
    );
  }

  public tick() {
    // Prefer getOutputTimestamp for sub-buffer-size latency compensation
    const ts =
      typeof this._audioContext.getOutputTimestamp === "function"
        ? this._audioContext.getOutputTimestamp()
        : null;
    const acTime =
      ts && ts.contextTime > 0
        ? ts.contextTime
        : this._audioContext.currentTime;

    const current = this._playbackSecAtAcTime(acTime);
    this._seekbarValue = (100 * current) / this._audioBuffer.duration;

    // update seek bar value
    this.dispatchEvent(
      new CustomEvent(EventType.UPDATE_SEEKBAR, {
        detail: {
          value: this._seekbarValue,
          pos: current,
        },
      }),
    );

    if (!this._editListenActive && current > this._audioBuffer.duration) {
      cancelAnimationFrame(this._animationFrameID);
      this._source.stop();
      const dur = this._audioBuffer.duration;
      this._currentSec = dur;
      this._seekbarValue = dur > 0 ? 100 : 0;
      this._isPlaying = false;
      this._source = undefined;
      this._sourceGeneration++;
      this._teardownProgramPath();

      this.dispatchEvent(
        new CustomEvent(EventType.UPDATE_SEEKBAR, {
          detail: {
            value: this._seekbarValue,
            pos: dur,
          },
        }),
      );
      this.dispatchEvent(
        new CustomEvent(EventType.UPDATE_IS_PLAYING, {
          detail: {
            value: this._isPlaying,
          },
        }),
      );
      return;
    }

    if (this._isPlaying) {
      this._animationFrameID = requestAnimationFrame(() => this.tick());
    }
  }

  /**
   * Live update UI while dragging the position slider (does not restart playback).
   * seek value is 0~100.
   */
  public previewSeekFromPercent(value: number) {
    const sec = this._clampToEditRegion(
      (value * this._audioBuffer.duration) / 100,
    );
    this.setPlaybackPosition(sec);
    this._currentSec = this._playbackPosition;
    this._seekbarValue = value;
    this.dispatchEvent(
      new CustomEvent(EventType.UPDATE_SEEKBAR, {
        detail: {
          value: this._seekbarValue,
          pos: this._currentSec,
        },
      }),
    );
  }

  // seekbar value is 0~100
  public onSeekbarInput(value: number) {
    const resumeRequired = this._isPlaying;

    if (this._isPlaying) {
      this.pause();
    }

    const sec = this._clampToEditRegion(
      (value * this._audioBuffer.duration) / 100,
    );
    this.setPlaybackPosition(sec);
    this._currentSec = this._playbackPosition;
    this._seekbarValue = value;
    this.dispatchEvent(
      new CustomEvent(EventType.UPDATE_SEEKBAR, {
        detail: {
          value: this._seekbarValue,
          pos: this._currentSec,
        },
      }),
    );

    // restart from selected place
    if (resumeRequired || this._playerSettingsService.enableSeekToPlay) {
      this.play();
    }
  }

  /** Tear down the monitor and forget the program nodes on stop/end/pause. */
  private _teardownProgramPath(): void {
    const fed = this._foaFedSource;
    this._foaFedSource = null;
    if (fed) {
      try {
        fed.disconnect();
      } catch {
        /* already stopped/detached */
      }
    }
    this._programHeadNode = null;
    this._programBuffer = null;
    this._foaRouteDetail = undefined;
    this._disposeFoaGraph();
    this._publishFoaRoute();
  }

  public dispose() {
    if (this._isPlaying) {
      this.pause();
    }
    this._teardownProgramPath();
    // Close the AudioContext so switching files does not accumulate live
    // audio rendering threads in long webview sessions.
    try {
      void this._audioContext.close();
    } catch {
      // context may already be closed/closing — nothing to release
    }
    super.dispose();
  }
}
