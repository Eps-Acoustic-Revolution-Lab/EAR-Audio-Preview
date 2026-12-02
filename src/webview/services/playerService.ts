import { EventType } from "../events";
import Service from "../service";
import PlayerSettingsService from "./playerSettingsService";
import AnalyzeSettingsService from "./analyzeSettingsService";
import {
  monitorBandCount,
  monitoringGainsForMode,
  sanitizeMonitorBandEdges,
  populationCountBits,
} from "../utils/liveMonitoring";
import { MonitorBandFilterBranch } from "../utils/monitorBandFilterBranch";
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
  type FoaMonitorSettings,
  type FoaPlaybackRoute,
  type FoaPlaybackRouteStage,
} from "../types/foaMonitor";
import {
  foaEffectiveProgramFor,
  type FoaEffectiveProgram,
} from "../utils/foaLiveProgram";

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
 * Where the playable source currently connects.
 *
 * - `direct`  — the pre-FOA path (source → EQ/HPF/LPF/gain). This is the Off
 *   program, the untouched 4-channel bypass, and the original-source fallback a
 *   failed binaural init returns to.
 * - `foa`     — the source feeds the monitor, whose decoded L/R pair feeds the
 *   same downstream chain.
 *
 * There is deliberately no "skip FOA because this is an offline render" path:
 * Dry and Processed audition both follow the same eligibility rule, and FOA is
 * only ever applied to the realtime output — never written into the processed
 * buffer or the exported WAV.
 */
type ProgramPath = "direct" | "foa";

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
  /**
   * Owner token for the loudness worklet.
   *
   * Snapshots the processor posted before a route switch are still delivered
   * afterwards, because the port dispatches to whatever handler it holds when
   * the queued task runs. Retiring a node bumps this token, so its handler and
   * a load that settles late can never write into the new program's numbers.
   */
  private _loudnessWorkletToken = 0;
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
  /** Program the listener is actually hearing.
   *
   * `loading` and `unavailable` are states, not programs: while HRIRs load the
   * previous program stays audible, and a failed init drops back to `source`.
   * Everything user-visible (badge, labels, peak reset) derives from this, so
   * the raw 4-channel bypass is never described as FOA and Stereo is never
   * assumed while a binaural attempt is still unresolved.
   */
  private _effectiveProgram: FoaEffectiveProgram = "source";
  /** Graph whose `prepareBinaural()` is in flight, so a re-entry cannot restart it. */
  private _pendingBinauralPrepare: FoaMonitorGraph | null = null;
  /**
   * Audible program recorded with the last *published* route.
   *
   * Meter resets compare against this instead of re-deriving from the previous
   * stage, because by the time a `loading` route completes `_effectiveProgram`
   * already holds the new program — re-deriving would report "no change" and
   * skip the reset on a real raw/stereo → Binaural handoff.
   */
  private _publishedProgram: FoaEffectiveProgram = "source";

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
      () => this._retuneMonitorBands(),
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
   * Program that is actually audible right now.
   *
   * Unlike the requested `FoaMonitorSettings.mode`, this follows `loading`
   * (previous program keeps playing) and `unavailable` (raw passthrough), and
   * reports `source` for Off — so the untouched four channels are never
   * described as a decoded FOA layout.
   */
  public get effectiveFoaProgram(): FoaEffectiveProgram {
    return this._effectiveProgram;
  }

  /**
   * Route stage the monitors should key off.
   *
   * `source` when the chain head carries raw channels, plus the graph's own
   * `loading`/`stereo`/`binaural`/`unavailable` once a monitor is running.
   */
  public get effectiveFoaStage(): FoaPlaybackRouteStage {
    if (this._programPath !== "foa" || !this._foaGraph) {
      return this._foaBinauralFailed ? "unavailable" : "source";
    }
    return this._foaGraph.stage;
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

  /** Clear the session true-peak maximum; the tap restarts from zero too. */
  public resetLoudnessSessionPeaks(): void {
    this._sessionMaxTruePeakDbTp = Number.NEGATIVE_INFINITY;
    // The worklet reports a lifetime maximum, so clearing the counter alone
    // would let its next snapshot restore the value the caller just cleared;
    // retirement also drops the pending snapshot that would do it.
    this._restartLoudnessTap();
  }

  // ─── Private graph helpers ─────────────────────────────────────────────────

  private readonly _monitorBandBranches = new Map<
    number,
    [MonitorBandFilterBranch, MonitorBandFilterBranch]
  >();
  private _monitorBandMask = 0;
  private _monitorBandRouting: {
    validMask: number;
    input: ChannelSplitterNode;
    output: ChannelMergerNode;
    sums: [GainNode, GainNode];
  } | null = null;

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
    this._pendingBinauralPrepare = null;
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
   *
   * `audible` is the program playing *before* this call. It decides which side
   * of the monitor stays audible while a binaural renderer loads:
   *
   * - entering from Off (`source`) — the raw four channels keep playing, so the
   *   source stays on `head` and the graph is prepared but not yet fed;
   * - entering from Stereo — the fixed stereo decode is already audible, so the
   *   source moves onto the monitor input and the stereo branch keeps unity.
   *
   * Only one bus is ever connected to `head` at a time: feeding raw and decoded
   * audio simultaneously would double the program.
   */
  private _routeSourceToProgram(
    audible: FoaEffectiveProgram = this._effectiveProgram,
  ): void {
    const source = this._source;
    const head = this._programHeadNode;
    if (!source || !head) {
      return;
    }
    const channels = this._programChannelCount();
    const useFoa = this._shouldUseFoa(channels);

    if (!useFoa) {
      this._connectSourceDirect(head);
      this._programPath = "direct";
      this._disposeFoaGraph();
      this._setEffectiveProgram("source");
      return;
    }

    const graph = this._ensureFoaGraph();
    const loadingBinaural =
      graph.mode === "binaural" && graph.stage !== "binaural";

    if (
      loadingBinaural &&
      this._audibleBeforePending(graph, audible) !== "stereo"
    ) {
      // Entering binaural from Off (or from rest): keep the raw program audible
      // until the renderer is ready. The graph is prepared but its input stays
      // unconnected, so no partial decode leaks into the chain head.
      this._connectSourceDirect(head);
      this._programPath = "direct";
      this._setEffectiveProgram("source");
      this._prepareFoaBinaural(graph);
      return;
    }

    // The monitor drives the chain head from here on. The stereo branch is
    // unity whenever the graph is not yet on binaural, which is exactly the
    // "keep Stereo audible while loading" contract. The program recorded here
    // comes from the graph's real state, so a warmed renderer (stage already
    // `binaural` when this is called) is reported as Binaural rather than
    // inheriting whatever was audible before the switch.
    this._feedMonitor(graph, head, this._graphAudibleProgram(graph, audible));
    if (graph.mode === "binaural") {
      this._prepareFoaBinaural(graph);
    }
  }

  /**
   * What the graph is currently auditioning, given the program before this call.
   *
   * A settled renderer keeps its program even if this method is reached while
   * another program was audible a moment ago: after Binaural → Stereo → Binaural
   * the HRIR branch can still be ready, and skipping `prepareBinaural()` for it
   * must not leave the tracked program stale.
   */
  private _graphAudibleProgram(
    graph: FoaMonitorGraph,
    previous: FoaEffectiveProgram,
  ): FoaEffectiveProgram {
    if (graph.mode !== "binaural") {
      return "stereo";
    }
    if (graph.stage === "binaural") {
      return "binaural";
    }
    if (graph.stage === "unavailable") {
      return "source";
    }
    // Still loading: whatever was audible continues.
    return previous;
  }

  /** Audible program to use for the "keep something playing" decision. */
  private _audibleBeforePending(
    graph: FoaMonitorGraph,
    previous: FoaEffectiveProgram,
  ): FoaEffectiveProgram {
    // A warmed renderer is already binaural; there is nothing to wait for.
    if (graph.stage === "binaural") {
      return "binaural";
    }
    return previous;
  }

  /**
   * Move the single live source from the raw head onto the monitor input.
   *
   * Exactly one bus feeds the chain head at a time: the source is disconnected
   * from the raw path before it is connected to the monitor, and the monitor's
   * stereo pair is what the head receives from then on.
   */
  private _feedMonitor(
    graph: FoaMonitorGraph,
    head: AudioNode,
    program: FoaEffectiveProgram,
  ): void {
    const source = this._source;
    if (!source) {
      return;
    }
    try {
      source.disconnect();
    } catch {
      /* already detached */
    }
    this._attachFoaOutput(graph, head);
    source.connect(graph.input);
    this._programPath = "foa";
    this._foaFedSource = source;
    this._setEffectiveProgram(program);
  }

  /** Disconnect the source and connect it straight to the chain head. */
  private _connectSourceDirect(head: AudioNode): void {
    const source = this._source;
    if (!source) {
      return;
    }
    try {
      source.disconnect();
    } catch {
      /* already detached */
    }
    source.connect(head);
  }

  /** Record the audible program; the route publisher and meters follow it. */
  private _setEffectiveProgram(program: FoaEffectiveProgram): void {
    this._effectiveProgram = program;
  }

  /**
   * Apply the current FOA settings to the running graph.
   *
   * Layout and pose are in-place updates and mode is retargeted with the core's
   * 10 ms complementary fade, so nothing here rebuilds the source or the cue.
   *
   * The graph is synchronized *before* any attach decision: a graph left pending
   * by an earlier request (e.g. Off → Binaural → Stereo while raw was still
   * audible) must never complete against stale settings, and layout/pose edits
   * must land even while the source is still on the raw passthrough.
   */
  private _applyFoaSettings(): void {
    if (this._isDisposed) {
      return;
    }
    const settings = this._playerSettingsService.foaMonitorSettings;
    const channels = this._programChannelCount();

    if (!this._shouldUseFoa(channels)) {
      // Off (or an ineligible program): the monitor is not running at all, so a
      // previous binaural failure is no longer a state of this route. Clearing
      // it is what keeps the readout from reporting `unavailable` for Off.
      this._foaBinauralFailed = false;
      this._foaRouteDetail = undefined;
      if (this._programPath === "foa" && this._source) {
        this._routeSourceToProgram();
      } else {
        this._disposeFoaGraph();
        this._programPath = "direct";
        this._setEffectiveProgram("source");
      }
      this._publishFoaRoute();
      return;
    }

    // Idle documents keep no monitor nodes: the graph is built by play(), which
    // is also the point where the decoded program and its channel count exist.
    if (!this._source || !this._programHeadNode) {
      this._disposeFoaGraph();
      this._setEffectiveProgram("source");
      this._publishFoaRoute();
      return;
    }

    // Synchronize first, attach second. `_ensureFoaGraph` returns an existing
    // graph unchanged, so an unfed pending graph would otherwise keep the mode
    // it was created with and complete against a program the user has left.
    const graph = this._ensureFoaGraph();
    this._syncFoaGraphToSettings(graph, settings);

    if (this._programPath !== "foa") {
      // Raw passthrough is audible: attach now, or keep raw while a binaural
      // renderer loads (the freshly synchronized mode decides which).
      this._routeSourceToProgram();
      this._publishFoaRoute();
      return;
    }

    if (graph.mode === "binaural") {
      this._prepareFoaBinaural(graph);
    }
    this._publishFoaRoute();
  }

  /**
   * Make an existing monitor graph match the current settings.
   *
   * Layout and pose are always pushed, so edits made while the source is still on
   * the raw passthrough are not lost. A mode change is applied once and does two
   * things beyond `setMode`:
   *
   * - leaving Binaural bumps the load generation, so a renderer that finishes
   *   afterwards cannot flip the route back;
   * - the tracked audible program follows the program that is now settling.
   */
  private _syncFoaGraphToSettings(
    graph: FoaMonitorGraph,
    settings: Readonly<FoaMonitorSettings>,
  ): void {
    graph.setLayout(settings.order, settings.normalization);
    graph.setPose(settings.yawDeg, settings.pitchDeg);
    if (graph.mode === settings.mode) {
      return;
    }
    graph.setMode(settings.mode);
    this._foaRouteDetail = undefined;
    this._foaBinauralFailed = false;
    if (settings.mode !== "binaural") {
      // The user asked for a different program; a late HRIR success is stale.
      // Clearing the in-flight marker lets a later Binaural request start a new
      // attempt immediately instead of waiting for the abandoned one to settle.
      this._foaLoadGeneration++;
      this._pendingBinauralPrepare = null;
      if (this._programPath === "foa") {
        this._setEffectiveProgram(
          settings.mode === "stereo" ? "stereo" : "source",
        );
      }
    }
  }

  /**
   * Start (or retry) the binaural branch.
   *
   * Whatever is audible now keeps playing for the whole load. A failure always
   * returns the source to the untouched passthrough — even from Stereo — so the
   * listener is never left on a decode they did not ask for; the route then
   * reports `unavailable` with the reason and offers a retry.
   *
   * The generation check drops results that arrive after the source, the graph
   * or the mode changed.
   */
  private _prepareFoaBinaural(graph: FoaMonitorGraph, force = false): void {
    if (!graph) {
      return;
    }
    if (graph.stage === "binaural") {
      // Warmed renderer: there is nothing to load, but the tracked program must
      // still reflect what is now audible (Binaural → Stereo → Binaural can
      // reach here with the HRIR branch already built).
      if (this._programPath === "foa") {
        this._setEffectiveProgram("binaural");
      }
      return;
    }
    if (!force && graph.stage === "unavailable") {
      // Only `retryFoaBinaural()` may restart a failed attempt.
      return;
    }
    if (!force && this._pendingBinauralPrepare === graph) {
      // A load for this graph is already in flight; re-entering (e.g. a
      // layout/pose edit while raw is still audible) must not restart it and
      // burn the generation that the in-flight completion is checked against.
      return;
    }
    const generation = ++this._foaLoadGeneration;
    const sourceGeneration = this._sourceGeneration;
    this._pendingBinauralPrepare = graph;
    void graph.prepareBinaural().then((ready) => {
      if (this._pendingBinauralPrepare === graph) {
        this._pendingBinauralPrepare = null;
      }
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
          "Binaural renderer unavailable — playing the four channels " +
          "unchanged. Retry from the route badge.";
        this._returnToSourcePassthrough();
        this._publishFoaRoute();
        return;
      }
      this._foaBinauralFailed = false;
      this._foaRouteDetail = undefined;
      // The renderer became usable. If the raw passthrough was still audible
      // (entering from Off), move the one live source onto the monitor now;
      // if the monitor was already feeding the head, only the program changes.
      const head = this._programHeadNode;
      if (head) {
        this._feedMonitor(graph, head, "binaural");
      } else {
        this._setEffectiveProgram("binaural");
      }
      this._publishFoaRoute();
    });
  }

  /**
   * Abandon the monitor and put the source back on the untouched path.
   *
   * Used by a failed binaural init. The graph (and its merger/renderer) is
   * released, so no monitor node stays in the chain while the user decides to
   * retry; `_foaBinauralFailed` keeps the route reporting `unavailable`.
   */
  private _returnToSourcePassthrough(head = this._programHeadNode): void {
    this._disposeFoaGraph();
    this._programPath = "direct";
    this._setEffectiveProgram("source");
    if (head) {
      this._connectSourceDirect(head);
    }
  }

  /** Public retry for a failed binaural load (route badge / settings panel). */
  public retryFoaBinaural(): void {
    if (this._isDisposed) {
      return;
    }
    const settings = this._playerSettingsService.foaMonitorSettings;
    if (settings.mode !== "binaural") {
      return;
    }
    this._foaBinauralFailed = false;
    this._foaRouteDetail = undefined;

    // The failed attempt released the graph (raw fallback); rebuild from the
    // current settings and re-attach without restarting the source.
    if (!this._foaGraph) {
      // Entering a retry from the raw passthrough: raw stays audible while the
      // fresh attempt loads, exactly like a first entry from Off.
      this._setEffectiveProgram("source");
      if (this._source && this._programHeadNode) {
        this._routeSourceToProgram("source");
      } else {
        this._ensureFoaGraph();
      }
      this._publishFoaRoute();
      return;
    }
    this._prepareFoaBinaural(this._foaGraph, true);
    this._publishFoaRoute();
  }

  /**
   * Effective program of a published route.
   *
   * `loading` and `unavailable` are states: while HRIRs load, whatever was
   * audible before keeps playing; a failure drops to the raw passthrough. The
   * player tracks that program explicitly, so the route never claims Stereo just
   * because a binaural request is pending.
   */
  private _effectiveProgramFor(
    stage: FoaPlaybackRouteStage,
  ): FoaEffectiveProgram {
    return foaEffectiveProgramFor(stage, this._effectiveProgram);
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
   *
   * The stage comes from the graph (when one is running) and the *effective*
   * program comes from what the source is actually connected to, so a pending
   * binaural request never makes the route claim Stereo, and the untouched
   * four-channel bypass is reported as `source`, not as a declared FOA layout.
   */
  private _publishFoaRoute(): void {
    const settings = this._playerSettingsService.foaMonitorSettings;
    const channels = this._programChannelCount();
    const wanted = this._shouldUseFoa(channels);
    let stage: FoaPlaybackRouteStage;
    if (!wanted) {
      stage = "source";
    } else if (this._foaGraph) {
      stage = this._foaGraph.stage;
    } else {
      // A failed binaural attempt released the graph and fell back to the raw
      // path. Keeping `unavailable` published is what exposes the error and
      // keeps the retry affordance alive.
      stage = this._foaBinauralFailed ? "unavailable" : "source";
    }
    const route = foaRoute(stage, settings, channels, this._foaRouteDetail);

    // Resolve the program this route stands for *now*, then compare with the
    // program recorded on the previous published route. Deriving the previous
    // side from `previous.stage` would interpret a completed `loading` with the
    // already-updated program and miss the reset on raw/stereo → Binaural.
    const currentProgram = this._effectiveProgramFor(stage);
    const previous = this._foaRoute;
    const programChanged =
      previous !== null && this._publishedProgram !== currentProgram;
    const identityChanged =
      !previous || this._foaRouteKey(previous) !== this._foaRouteKey(route);
    this._foaRoute = route;
    this._publishedProgram = currentProgram;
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
    this._sessionMaxTruePeakDbTp = Number.NEGATIVE_INFINITY;
    this._restartLoudnessTap();
  }

  /**
   * Replace the loudness worklet so its lifetime maximum starts over.
   *
   * The worklet integrates R128 and true peak over its whole lifetime and has
   * no reset message, so a fresh node is the only honest reset. Retiring is
   * unconditional — also when paused, where the parked node would otherwise
   * carry its maximum into the next program's first snapshot.
   */
  private _restartLoudnessTap(): void {
    if (!this._retireLoudnessWorklet()) {
      return;
    }
    if (!this._liveGraphActive || !this._isPlaying || !this._splitter) {
      return;
    }
    // The worklet sits inside the tap chain, so the reconnect runs through the
    // normal routing path. This only happens on a real reset (never on a pose
    // drag), and the replacement node is created lazily.
    this._connectGainToLiveGraph();
  }

  /**
   * Retire the loudness worklet: release it and drop everything it published.
   *
   * `disconnect()` stops audio reaching the processor but does not stop the
   * `MessagePort`: snapshots posted before the route switch stay queued and are
   * delivered to the handler the port holds when the task runs. Clearing the
   * handler, closing the port and bumping the owner token is what keeps a
   * retired node's measurements out of the new program's numbers. Retirement is
   * the only path that ends a node's life, so closing here never interrupts a
   * live tap.
   *
   * Returns whether a node or an in-flight creation was retired, so the caller
   * knows the tap chain needs rebuilding.
   */
  private _retireLoudnessWorklet(): boolean {
    this._loudnessWorkletToken += 1;
    this._latestLoudness = null;
    const worklet = this._loudnessWorklet;
    const pending = this._loudnessWorkletPromise !== null;
    this._loudnessWorklet = null;
    this._loudnessWorkletPromise = null;
    if (!worklet) {
      return pending;
    }
    worklet.port.onmessage = null;
    // Stop the processor's snapshots at the source instead of dispatching them
    // into a handler that can only drop them.
    worklet.port.close?.();
    try {
      worklet.disconnect();
    } catch {
      /* already detached */
    }
    return true;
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

  private _disconnectMonitorBandRouting(): void {
    const routing = this._monitorBandRouting;
    if (!routing) {
      return;
    }
    routing.input.disconnect();
    routing.output.disconnect();
    for (const sum of routing.sums) {
      sum.disconnect();
    }
    for (const branches of this._monitorBandBranches.values()) {
      for (const branch of branches) {
        branch.output.disconnect();
      }
    }
    this._monitorBandRouting = null;
  }

  private _teardownMonitorBandChain(): void {
    this._disconnectMonitorBandRouting();
    for (const branches of this._monitorBandBranches.values()) {
      for (const branch of branches) {
        branch.dispose();
      }
    }
    this._monitorBandBranches.clear();
    this._monitorBandMask = 0;
  }

  private _monitorBandEdges(): number[] {
    return sanitizeMonitorBandEdges(
      this._analyzeSettingsService.monitorBandEdgesHz,
      this.sampleRate,
    );
  }

  private _validMonitorBandMask(edges: readonly number[]): number {
    let mask = 0;
    for (const band of this._monitorBandBranches.keys()) {
      if (edges[band + 1] - edges[band] > 0.5) {
        mask |= 1 << band;
      }
    }
    return mask;
  }

  private _retuneMonitorBands(): void {
    if (this._monitorBandBranches.size === 0) {
      return;
    }
    const edges = this._monitorBandEdges();
    this._setMonitorBandFrequencies(edges);
    if (
      this._isPlaying &&
      this._validMonitorBandMask(edges) !==
        (this._monitorBandRouting?.validMask ?? 0)
    ) {
      this._refreshLiveRouting();
    }
  }

  private _setMonitorBandFrequencies(edges: readonly number[]): void {
    for (const [band, branches] of this._monitorBandBranches) {
      for (const branch of branches) {
        branch.setEdges(edges[band], edges[band + 1]);
      }
    }
  }

  /** gain → split stereo → sum of valid bandpass limbs per channel → merge. */
  private _connectMonitorBands(): AudioNode {
    if (this._analyzeSettingsService.monitorBandBypassActive()) {
      this._teardownMonitorBandChain();
      return this._gainNode;
    }

    const ctx = this._audioContext;
    const mask = this._analyzeSettingsService.monitorBandSoloMask;
    const edges = this._monitorBandEdges();
    if (mask !== this._monitorBandMask) {
      this._teardownMonitorBandChain();
      for (let band = 0; band < monitorBandCount; band++) {
        if (mask & (1 << band)) {
          const lo = edges[band];
          const hi = edges[band + 1];
          this._monitorBandBranches.set(band, [
            new MonitorBandFilterBranch(ctx, lo, hi),
            new MonitorBandFilterBranch(ctx, lo, hi),
          ]);
        }
      }
      this._monitorBandMask = mask;
    } else {
      this._setMonitorBandFrequencies(edges);
    }

    // Restored/externally supplied edges can collapse at Nyquist. Keep their
    // filter nodes, but keep invalid limbs out of the sum and bypass if none remain.
    const validMask = this._validMonitorBandMask(edges);
    if (validMask !== (this._monitorBandRouting?.validMask ?? 0)) {
      this._disconnectMonitorBandRouting();
      if (validMask !== 0) {
        const input = ctx.createChannelSplitter(2);
        const output = ctx.createChannelMerger(2);
        const sums: [GainNode, GainNode] = [ctx.createGain(), ctx.createGain()];
        const normalizedGain = 1 / populationCountBits(mask);
        sums.forEach((sum, channel) => {
          sum.gain.value = normalizedGain;
          sum.connect(output, 0, channel);
        });
        for (const [band, branches] of this._monitorBandBranches) {
          if (validMask & (1 << band)) {
            branches.forEach((branch, channel) => {
              input.connect(branch.input, channel);
              branch.output.connect(sums[channel]);
            });
          }
        }
        this._monitorBandRouting = { validMask, input, output, sums };
      }
    }

    if (!this._monitorBandRouting) {
      return this._gainNode;
    }
    this._gainNode.connect(this._monitorBandRouting.input);
    return this._monitorBandRouting.output;
  }

  private _destroyLiveGraph(): void {
    this._teardownMonitorBandChain();
    // Retire rather than only disconnect: queued snapshots from a worklet that
    // is being torn down must not be attributed to a later graph.
    this._retireLoudnessWorklet();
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
    // Captured before the await: a route switch retires the tap while the
    // module is still downloading, and that attempt must not install a node.
    const token = this._loudnessWorkletToken;
    const attempt = (async () => {
      try {
        await loadLoudnessWorkletModule(this._audioContext);
        if (token !== this._loudnessWorkletToken) {
          return null;
        }
        const node = new LoudnessWorkletNode(this._audioContext, {
          // Snapshot at display rate (≈60 Hz): the getters stay current for the
          // meter reads, and a 50 ms interval made them visibly lag.
          processorOptions: { interval: 1 / 60, capacity: 0 },
        });
        // `_retireLoudnessWorklet()` is the only way this node goes away, and it
        // clears this handler and closes the port, so a snapshot queued before a
        // handoff can never be published into the program that replaced it.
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
        this._loudnessWorklet = node;
        return node;
      } catch {
        return null;
      } finally {
        // Identity, not the token: a retired attempt settling late must not
        // clear the promise of the attempt that replaced it.
        if (this._loudnessWorkletPromise === attempt) {
          this._loudnessWorkletPromise = null;
        }
      }
    })();
    this._loudnessWorkletPromise = attempt;
    return attempt;
  }

  private _connectGainToLiveGraph(): void {
    if (!this._splitter) {
      return;
    }
    const generation = ++this._gainConnectGeneration;
    this._monitorBandRouting?.output.disconnect();
    try {
      this._gainNode.disconnect();
    } catch {
      /* ok */
    }

    const upstream = this._connectMonitorBands();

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

    this._teardownMonitorBandChain();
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

    // Both Dry and Processed audition follow the same eligibility rule: the
    // monitor applies to the realtime output of whatever buffer is playing.
    // Nothing is ever written back into the processed buffer, and the export
    // renders without FOA because it never goes through this realtime path.
    // A source is chosen above but not connected yet, so the audible program at
    // this point is the passthrough.
    this._setEffectiveProgram("source");
    this._routeSourceToProgram("source");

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
    this._foaBinauralFailed = false;
    this._programPath = "direct";
    this._setEffectiveProgram("source");
    this._disposeFoaGraph();
    this._publishFoaRoute();
  }

  public dispose() {
    if (this._isPlaying) {
      this.pause();
    }
    this._teardownProgramPath();
    // A paused session keeps no source to publish a route for, so the worklet
    // is retired explicitly: its port must not deliver into a disposed service.
    this._retireLoudnessWorklet();
    this._teardownMonitorBandChain();
    // Release live rendering threads. A finished offline render has already
    // closed its context, so another close would reject.
    if (this._audioContext.state !== "closed") {
      try {
        void this._audioContext.close();
      } catch {
        // The supplied context may not provide a close operation.
      }
    }
    super.dispose();
  }
}
