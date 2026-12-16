import "./webview.css";
import "../liveMeters/workspaceLayout.css";
import { EventType } from "../../events";
import {
  createPostMessageBridge,
  type HostBridge,
} from "../../bridge/hostBridge";
import { createHostLoudnessContext } from "../../bridge/hostLoudnessClient";
import {
  ExtConfigMessageData,
  ExtMessage,
  ExtMessageType,
  PostMessage,
  WebviewMessageType,
} from "../../../message";
import Component from "../../component";
import { IAudioDecoder } from "../../decoders/audioDecoderInterface";
import PlayerService from "../../services/playerService";
import PlayerSettingsService from "../../services/playerSettingsService";
import AnalyzeService from "../../services/analyzeService";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import InfoTableComponent from "../infoTable/infoTableComponent";
import MetaFabComponent from "../metaFab/metaFabComponent";
import TransportFabComponent from "../transportFab/transportFabComponent";
import AnalyzerComponent from "../analyzer/analyzerComponent";
import type LevelMeterComponent from "../liveMeters/levelMeterComponent";
import WaveBandComponent from "../waveBand/waveBandComponent";
import LoudnessService from "../../services/loudnessService";
import OfflineMonitorProgramService from "../../services/offlineMonitorProgramService";
import EssentiaHostClient from "../../services/essentiaHostClient";
import { PageRpcClient } from "../../services/pageRpcClient";
import WavWriterClient from "../../services/wavWriterClient";
import { setLoudnessWorkletModuleUrl } from "../../utils/loudnessWorkletLoader";
import { FoaMonitorGraph } from "../../utils/foaRenderGraph";
import { setOmnitoneScriptUri } from "../../utils/omnitoneLoader";
import { foaChannelAxes } from "../../utils/rawChannelLabels";
import type { FoaChannelOrder } from "../../types/foaMonitor";
import {
  getActiveWorkspacePane,
  setActiveWorkspacePane,
} from "../../workspacePane";
import { applyUiColorTheme, normalizeUiColorTheme } from "../../utils/uiTheme";
import { ViewportWaterLoader } from "./viewportWaterLoader";
import { buildWebviewRootHtml } from "./webviewTemplate";
import { updateEarEqSlidingFocus } from "../../utils/earEqSlidingFocus";
import { isTypingTarget } from "../../utils/keyboardTarget";
import { createDecodedAudioBuffer } from "../../utils/decodedAudioBuffer";
import HeadphoneEqSettingsService from "../../services/headphoneEqSettingsService";
import { readInitialInlineConfig } from "./webviewBootstrap";
import type EditExportComponent from "../editExport/editExportComponent";
import type EditListenService from "../../services/editListenService";
import type LiveAnalysisComponent from "../liveMeters/liveAnalysisComponent";
import type LoudnessComponent from "../loudness/loudnessComponent";
import type SettingsOverlayComponent from "../settingsOverlay/settingsOverlayComponent";
import type KeyboardShortcutsOverlayComponent from "../keyboardShortcuts/keyboardShortcutsOverlayComponent";
import type OnboardingTourComponent from "../onboarding/onboardingTourComponent";
import type CurveCorrectionOverlayComponent from "../curveCorrection/curveCorrectionOverlayComponent";

type CreateAudioContext = (sampleRate: number) => AudioContext;
type CreateDecoder = (
  fileData: Uint8Array,
  ext: string,
) => Promise<IAudioDecoder>;

/**
 * Ownership token for one accepted audio load. Decoding is async, so the page
 * it started on may already be replaced (RELOAD) or gone (close) when the
 * decoder resolves; only the current lease may touch DOM, services or the
 * AudioContext.
 */
interface LoadLease {
  isCurrent(): boolean;
}

/** Ring geometry matches viewBox / circle `r` in webview template (px). */
const fabLoadRingRadiusPx = 23;
const fabLoadRingCircumference = 2 * Math.PI * fabLoadRingRadiusPx;
/** Portion of the ring reserved for file transfer into the webview (rest = decode + UI). */
const loadProgressReceiveShare = 0.38;

/** Error text for the ERROR message; non-Error rejections must stay readable. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function updateWorkspaceTabFocus(): void {
  const strip = document.getElementById("workspaceStrip");
  const focus = strip?.querySelector(
    ".workspaceChrome__focus",
  ) as HTMLElement | null;
  if (!strip || !focus) {
    return;
  }
  updateEarEqSlidingFocus(strip, focus, ".workspacePane__tab--active");
}

export default class WebView extends Component {
  private _fileData: Uint8Array;

  private readonly _bridge: HostBridge;
  private readonly _ownsBridge: boolean;
  private _postMessage: PostMessage;
  private _rpc: PageRpcClient;
  private _wavWriter: WavWriterClient;
  private _createAudioContext: CreateAudioContext;
  private _createDecoder: CreateDecoder;
  private _fileExt: string = "";

  private _config: ExtConfigMessageData;
  private _consumedInitialConfig = false;

  private _loadGeneration = 0;

  private _metaFab: MetaFabComponent | null = null;
  private _transportFab: TransportFabComponent | null = null;
  private _settingsFab: HTMLButtonElement | null = null;
  private _fabPercentEl: HTMLSpanElement | null = null;
  private _loadRingSvg: SVGSVGElement | null = null;
  private _loadRingBar: SVGCircleElement | null = null;
  private _waterLoader: ViewportWaterLoader | null = null;
  private _viewportRippleHost: HTMLElement | null = null;
  private _decodeProgressRaf = 0;
  private _decodeProgressStartedAt = 0;
  private _loadRingHideRaf = 0;
  private _loadRingHideTimer = 0;
  private _tabFocusRaf = 0;
  private _visualLoadProgress = 0;
  private _reduceMotion = false;
  /** Lazily mounted single-file export view; owns pending WRITE_WAV waits. */
  private _editExportComponent: EditExportComponent | null = null;

  constructor(
    bridgeOrPostMessage: HostBridge | PostMessage,
    createAudioContext: CreateAudioContext,
    createDecoder: CreateDecoder,
  ) {
    super();
    if (typeof bridgeOrPostMessage === "function") {
      this._ownsBridge = true;
      this._bridge = createPostMessageBridge(bridgeOrPostMessage);
    } else {
      this._ownsBridge = false;
      this._bridge = bridgeOrPostMessage;
    }
    this._postMessage = (message) => this._bridge.postMessage(message);
    this._createAudioContext = createAudioContext;
    this._createDecoder = createDecoder;
    this.initWebview(false);
  }

  private initWebview(isReload = false) {
    this._isDisposed = false;
    // Any decoder still resolving belongs to the previous page.
    this._beginLoad();
    this._editExportComponent = null;
    this._register({
      dispose: () => this._cancelDecodeProgressRaf(),
    });
    this._rpc = this._register(new PageRpcClient(this._postMessage));
    this._wavWriter = new WavWriterClient(this._rpc);
    this._fileData = undefined;
    this._transportFab = null;
    this._visualLoadProgress = 0;

    this._register(this._bridge.onMessage((msg) => this.onReceiveMessage(msg)));

    const root = document.getElementById("root");
    root.innerHTML = buildWebviewRootHtml(fabLoadRingRadiusPx);

    this._reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this._settingsFab = document.getElementById(
      "settingsFab",
    ) as HTMLButtonElement | null;
    this._fabPercentEl = this._settingsFab?.querySelector(
      ".js-settingsFabPercent",
    ) as HTMLSpanElement | null;
    this._loadRingSvg = this._settingsFab?.querySelector(
      ".settingsDock__fabRingSvg",
    ) as SVGSVGElement | null;
    this._loadRingBar = this._loadRingSvg?.querySelector(
      ".settingsDock__fabRingBar",
    ) as SVGCircleElement | null;
    const loaderEl = document.getElementById("viewportLoader");
    this._viewportRippleHost = document.getElementById("viewportRippleHost");
    this._waterLoader = loaderEl
      ? new ViewportWaterLoader(loaderEl, this._reduceMotion)
      : null;
    if (this._waterLoader) {
      this._disposables.push(this._waterLoader);
    }
    this._primeLoadRingGeometry();
    this._metaFab = new MetaFabComponent("#metaPopoverMount", "#settingsFab");
    this._disposables.push(this._metaFab);
    setActiveWorkspacePane("stft");

    const inlineConfig =
      !isReload && !this._consumedInitialConfig
        ? readInitialInlineConfig()
        : null;
    if (inlineConfig) {
      this._consumedInitialConfig = true;
      void this._applyConfig(inlineConfig);
    } else {
      this._postMessage({ type: WebviewMessageType.CONFIG });
    }
  }

  private _primeLoadRingGeometry() {
    if (!this._loadRingBar) {
      return;
    }
    this._loadRingBar.style.strokeDasharray = `${fabLoadRingCircumference}`;
    this._paintLoadRingProgress(0);
  }

  private _paintLoadRingProgress(unit: number) {
    if (!this._loadRingBar) {
      return;
    }
    const u = Number.isFinite(unit) ? Math.max(0, Math.min(1, unit)) : 0;
    this._loadRingBar.style.strokeDashoffset = `${fabLoadRingCircumference * (1 - u)}`;
    if (
      this._settingsFab?.classList.contains("settingsDock__fab--loading") &&
      this._fabPercentEl
    ) {
      const pct = Math.min(100, Math.max(0, Math.round(u * 100)));
      this._fabPercentEl.textContent = `${pct}%`;
    }
    this._waterLoader?.setProgress(u);
  }

  private _showLoadRing() {
    this._cancelLoadRingHide();
    this._metaFab?.setLoading(true);
    this._transportFab?.setLoading(true);
    this._settingsFab?.classList.add("settingsDock__fab--loading");
    this._loadRingSvg?.classList.remove("settingsDock__fabRingSvg--hidden");
    this._settingsFab?.setAttribute("aria-busy", "true");
    this._settingsFab?.setAttribute("title", "Loading audio…");
    this._waterLoader?.scheduleShow();
    this._paintLoadRingProgress(this._visualLoadProgress);
  }

  private _setReceiveLoadProgress(end: number, whole: number) {
    if (whole <= 0) {
      return;
    }
    const ratio = Math.min(1, end / whole);
    this._visualLoadProgress = loadProgressReceiveShare * ratio;
    this._paintLoadRingProgress(this._visualLoadProgress);
    this._showLoadRing();
  }

  private _cancelDecodeProgressRaf() {
    if (this._decodeProgressRaf !== 0) {
      cancelAnimationFrame(this._decodeProgressRaf);
      this._decodeProgressRaf = 0;
    }
  }

  /** Cancels the deferred load-ring reset so a new page keeps its own state. */
  private _cancelLoadRingHide() {
    if (this._loadRingHideRaf !== 0) {
      cancelAnimationFrame(this._loadRingHideRaf);
      this._loadRingHideRaf = 0;
    }
    if (this._loadRingHideTimer !== 0) {
      window.clearTimeout(this._loadRingHideTimer);
      this._loadRingHideTimer = 0;
    }
  }

  /**
   * Starts a load owned by the current page and retires every earlier one.
   * A load begun here stays current until RELOAD, close, or the next load.
   */
  private _beginLoad(): LoadLease {
    const generation = ++this._loadGeneration;
    return { isCurrent: () => generation === this._loadGeneration };
  }

  private _teardownPage() {
    // Retire in-flight decoders so a late resolution cannot rebuild a page
    // whose DOM, services and AudioContext were already released.
    this._beginLoad();
    this._prepareForReplacement();
    super.dispose();
  }

  public dispose() {
    this._teardownPage();
    if (this._ownsBridge) {
      this._bridge.dispose();
    }
  }

  /**
   * Releases everything the previous page owned. Deferred load-ring callbacks
   * are canceled before the generation retires so they cannot reset the ring
   * of the page that replaces this one.
   */
  private _scheduleWorkspaceTabFocus(): void {
    if (this._tabFocusRaf !== 0) {
      cancelAnimationFrame(this._tabFocusRaf);
    }
    this._tabFocusRaf = requestAnimationFrame(() => {
      this._tabFocusRaf = 0;
      if (!this._isDisposed) {
        updateWorkspaceTabFocus();
      }
    });
  }

  private _prepareForReplacement() {
    this._cancelLoadRingHide();
    this._cancelDecodeProgressRaf();
    if (this._tabFocusRaf !== 0) {
      cancelAnimationFrame(this._tabFocusRaf);
      this._tabFocusRaf = 0;
    }
    this._waterLoader?.hideAndReset();
  }

  private _beginDecodePhaseProgress() {
    this._cancelDecodeProgressRaf();
    this._visualLoadProgress = Math.max(
      this._visualLoadProgress,
      loadProgressReceiveShare,
    );
    this._paintLoadRingProgress(this._visualLoadProgress);
    if (this._reduceMotion) {
      return;
    }
    this._decodeProgressStartedAt = performance.now();
    const tick = () => {
      const elapsed = performance.now() - this._decodeProgressStartedAt;
      const headroom = 1 - loadProgressReceiveShare - 0.03;
      const asymptote =
        loadProgressReceiveShare + headroom * (1 - Math.exp(-elapsed / 3200));
      const target = Math.min(asymptote, 0.97);
      this._visualLoadProgress += (target - this._visualLoadProgress) * 0.06;
      this._paintLoadRingProgress(this._visualLoadProgress);
      this._decodeProgressRaf = requestAnimationFrame(tick);
    };
    this._decodeProgressRaf = requestAnimationFrame(tick);
  }

  private _finishAndHideLoadRing(success: boolean) {
    this._cancelDecodeProgressRaf();
    this._cancelLoadRingHide();
    if (!this._settingsFab) {
      this._waterLoader?.hideAndReset();
      return;
    }
    this._settingsFab.setAttribute("aria-busy", "false");
    this._metaFab?.setLoading(false);
    this._transportFab?.setLoading(false);
    if (!success) {
      this._settingsFab.disabled = true;
      this._settingsFab.setAttribute("title", "Could not load audio");
      this._settingsFab.classList.remove("settingsDock__fab--loading");
      this._loadRingSvg?.classList.add("settingsDock__fabRingSvg--hidden");
      this._waterLoader?.hideAndReset();
      this._visualLoadProgress = 0;
      this._paintLoadRingProgress(0);
      if (this._fabPercentEl) {
        this._fabPercentEl.textContent = "0%";
      }
      return;
    }

    this._paintLoadRingProgress(1);
    this._settingsFab.disabled = false;
    this._settingsFab.setAttribute("title", "Audio file info");
    this._settingsFab.setAttribute("aria-label", "Audio file info");
    this._waterLoader?.finishWithRipple(this._viewportRippleHost);
    this._loadRingHideRaf = requestAnimationFrame(() => {
      this._loadRingHideRaf = 0;
      this._settingsFab?.classList.remove("settingsDock__fab--loading");
    });
    this._loadRingHideTimer = window.setTimeout(() => {
      this._loadRingHideTimer = 0;
      this._loadRingSvg?.classList.add("settingsDock__fabRingSvg--hidden");
      this._visualLoadProgress = 0;
      this._paintLoadRingProgress(0);
      if (this._fabPercentEl) {
        this._fabPercentEl.textContent = "0%";
      }
    }, 220);
  }

  private _requestChunkedData(): void {
    this._postMessage({
      type: WebviewMessageType.DATA,
      data: { start: 0, end: 500000 },
    });
  }

  private async _decodeAndActivate(lease: LoadLease): Promise<void> {
    this._beginDecodePhaseProgress();
    try {
      const applied = await this.activateUI(lease);
      if (!applied || !lease.isCurrent()) {
        return;
      }
      this._finishAndHideLoadRing(true);
    } catch (err) {
      if (!lease.isCurrent()) {
        return;
      }
      this._finishAndHideLoadRing(false);
      this._postMessage({
        type: WebviewMessageType.ERROR,
        data: { message: errorMessage(err) },
      });
    }
  }

  private async _fetchAudioDirect(audioFileUri: string): Promise<void> {
    const lease = this._beginLoad();
    this._visualLoadProgress = 0;
    this._primeLoadRingGeometry();
    this._showLoadRing();
    try {
      const response = await fetch(audioFileUri);
      if (!lease.isCurrent()) {
        return;
      }
      if (!response.ok) {
        this._requestChunkedData();
        return;
      }
      const buffer = await response.arrayBuffer();
      if (!lease.isCurrent()) {
        return;
      }
      this._fileData = new Uint8Array(buffer);
      const total = Math.max(1, this._fileData.byteLength);
      this._setReceiveLoadProgress(total, total);
      await this._decodeAndActivate(lease);
    } catch {
      if (!lease.isCurrent()) {
        return;
      }
      this._requestChunkedData();
    }
  }

  private _applyConfig(config: ExtConfigMessageData): void {
    this._config = config;
    this._fileExt = config.fileExt ?? "";
    applyUiColorTheme(
      normalizeUiColorTheme(config.analyzeDefault?.uiColorTheme),
    );
    setOmnitoneScriptUri(config.omnitoneUri ?? null);
    if (config.loudnessWorkletUri) {
      setLoudnessWorkletModuleUrl(config.loudnessWorkletUri);
    }
    if (config.audioFileUri && typeof fetch === "function") {
      void this._fetchAudioDirect(config.audioFileUri);
    } else {
      this._requestChunkedData();
    }
  }

  private async onReceiveMessage(msg: ExtMessage) {
    switch (msg.type) {
      case ExtMessageType.CONFIG:
        if (ExtMessageType.isCONFIG(msg)) {
          this._applyConfig(msg.data);
        }
        break;

      case ExtMessageType.DATA:
        if (ExtMessageType.isDATA(msg)) {
          if (!this._fileData) {
            this._fileData = new Uint8Array(msg.data.wholeLength);
            this._visualLoadProgress = 0;
            this._primeLoadRingGeometry();
            this._showLoadRing();
          }

          const samples = new Uint8Array(msg.data.samples);
          this._fileData.set(samples, msg.data.start);

          this._setReceiveLoadProgress(msg.data.end, msg.data.wholeLength);

          if (msg.data.end < msg.data.wholeLength) {
            this._postMessage({
              type: WebviewMessageType.DATA,
              data: { start: msg.data.end, end: msg.data.end + 3000000 },
            });
            break;
          }

          this._setReceiveLoadProgress(
            msg.data.wholeLength,
            msg.data.wholeLength,
          );
          const lease = this._beginLoad();
          await this._decodeAndActivate(lease);
        }
        break;

      case ExtMessageType.RELOAD: {
        let teardownError: unknown;
        try {
          this._teardownPage();
        } catch (err) {
          teardownError = err;
        }
        this.initWebview(true);
        if (teardownError !== undefined) {
          this._postMessage({
            type: WebviewMessageType.ERROR,
            data: { message: errorMessage(teardownError) },
          });
        }
        break;
      }

      case ExtMessageType.SEQUENCE_FEATURES:
        if (ExtMessageType.isSequenceFeatures(msg)) {
          this._rpc.handleResponse({
            ...msg,
            data: { ...msg.data, payload: msg.data.profile },
          });
        }
        break;

      case ExtMessageType.LOUDNESS_RESULT:
        if (ExtMessageType.isLoudnessResult(msg)) {
          this._rpc.handleResponse({
            ...msg,
            data: { ...msg.data, payload: msg.data.profile },
          });
        }
        break;

      case ExtMessageType.STFT_RESULT:
        if (ExtMessageType.isStftResult(msg)) {
          this._rpc.handleResponse({
            ...msg,
            data: { ...msg.data, payload: msg.data.wire },
          });
        }
        break;

      case ExtMessageType.AUTOEQ_RESULT:
        if (ExtMessageType.isAutoEqResult(msg)) {
          this._rpc.handleResponse(msg);
        }
        break;

      case ExtMessageType.EQ_PRESET_OP_RESULT:
        if (ExtMessageType.isEqPresetOpResult(msg)) {
          this._rpc.handleResponse(msg);
        }
        break;

      case ExtMessageType.WRITE_WAV_RESULT:
        if (ExtMessageType.isWriteWavResult(msg)) {
          // Page-scoped RPC ownership: only the request this page issued can
          // settle, so a reloaded page never adopts a stale export result.
          this._rpc.handleResponse(msg);
        }
        break;
    }
  }

  private async activateUI(lease: LoadLease): Promise<boolean> {
    const rawFileData = this._fileData;
    const decoder = await this._createDecoder(rawFileData, this._fileExt);
    if (!lease.isCurrent()) {
      try {
        decoder.dispose();
      } catch {
        return false;
      }
      return false;
    }
    this._fileData = undefined;
    const sourceBitDepth = decoder.bitDepth;

    decoder.readAudioInfo();
    const infoTableComponent = new InfoTableComponent(
      this._metaFab?.audioMetaSelector ?? "#audioMeta",
    );
    infoTableComponent.showInfo(
      decoder.numChannels,
      decoder.sampleRate,
      decoder.fileSize,
      decoder.format,
      decoder.encoding,
      decoder.bitDepth,
    );

    if (decoder.samples.length === 0) {
      decoder.decode();
    }

    infoTableComponent.showAdditionalInfo(decoder.duration);
    this._disposables.push(infoTableComponent);

    const sampleRate = decoder.sampleRate;
    const channels = decoder.samples.slice();
    const precomputedMinMax = decoder.precomputedMinMax;
    const precomputedPeaks = decoder.precomputedPeaks;
    const audioBuffer = createDecodedAudioBuffer(
      channels,
      decoder.length,
      sampleRate,
    );

    const playerSettingsService = this._register(
      PlayerSettingsService.fromDefaultSetting(
        this._config.playerDefault,
        audioBuffer,
      ),
    );
    const offlineMonitor = playerSettingsService.canUseFoaMonitor
      ? {
          settings: playerSettingsService,
          provider: this._register(
            new OfflineMonitorProgramService(audioBuffer, {
              createOmnitone: (context) =>
                FoaMonitorGraph.fromPackagedScript(context),
            }),
          ),
        }
      : undefined;

    const analyzeService = new AnalyzeService(audioBuffer);
    analyzeService.attachEssentiaHostClient(
      this._register(
        new EssentiaHostClient(this._rpc, {
          stftWorkerUri: this._config.stftWorkerUri,
          essentiaWasmUri: this._config.essentiaWasmUri,
          hostAvailable: Boolean(
            this._config.stftHostAvailable || this._config.rustEngineAvailable,
          ),
          rustEngineAvailable: Boolean(this._config.rustEngineAvailable),
          precomputedStftAvailable: this._config.precomputedStftAvailable,
        }),
      ),
    );
    const loudnessService = this._register(
      new LoudnessService(
        audioBuffer,
        offlineMonitor,
        createHostLoudnessContext(
          this._rpc,
          Boolean(this._config.rustEngineAvailable),
        ),
      ),
    );
    const analyzeSettingsService = AnalyzeSettingsService.fromDefaultSetting(
      this._config.analyzeDefault,
      audioBuffer,
      precomputedMinMax,
    );
    applyUiColorTheme(analyzeSettingsService.uiColorTheme);
    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_UI_COLOR_THEME,
      () => {
        applyUiColorTheme(analyzeSettingsService.uiColorTheme);
      },
    );

    analyzeSettingsService.waveformVisible = true;
    analyzeSettingsService.showLiveAnalysis = false;

    const headphoneEqSettings = new HeadphoneEqSettingsService();
    headphoneEqSettings.loadPersisted(this._config.headphoneEq);
    this._disposables.push(headphoneEqSettings);

    let curveCorrectionOverlay: CurveCorrectionOverlayComponent | null = null;
    let curveCorrectionPromise: Promise<CurveCorrectionOverlayComponent | null> | null =
      null;
    const ensureCurveCorrection = async () => {
      if (curveCorrectionOverlay) {
        return curveCorrectionOverlay;
      }
      if (!curveCorrectionPromise) {
        curveCorrectionPromise = (async () => {
          const mod = await import("./curveCorrectionBundle");
          if (!lease.isCurrent() || this._isDisposed) {
            return null;
          }
          const autoEqHostClient = new mod.AutoEqHostClient(this._rpc);
          const autoEqApi = this._register(
            new mod.AutoEqApiClient((request) =>
              autoEqHostClient.request(request),
            ),
          );
          const eqPresetHostClient = new mod.EqPresetHostClient(this._rpc);
          const overlay = new mod.CurveCorrectionOverlayComponent(
            "#curveCorrectionOverlayMount",
            headphoneEqSettings,
            sampleRate,
            this._postMessage,
            eqPresetHostClient,
            autoEqApi,
          );
          this._disposables.push(overlay);
          curveCorrectionOverlay = overlay;
          return overlay;
        })();
      }
      return curveCorrectionPromise;
    };
    const openCurveCorrection = async () => {
      const overlay = await ensureCurveCorrection();
      if (overlay && lease.isCurrent() && !this._isDisposed) {
        overlay.open();
      }
    };
    this._addEventlistener(
      headphoneEqSettings,
      EventType.HE_OPEN_OVERLAY,
      () => {
        if (!curveCorrectionOverlay) {
          void openCurveCorrection();
        }
      },
    );
    const isMac = navigator.platform.toLowerCase().includes("mac");
    this._addEventlistener(document, EventType.KEY_DOWN, (e: KeyboardEvent) => {
      if (curveCorrectionOverlay || e.isComposing || isTypingTarget(e.target)) {
        return;
      }
      const lower = e.key.toLowerCase();
      const plainE = lower === "e" && !e.metaKey && !e.ctrlKey && !e.altKey;
      const mod = isMac ? e.metaKey : e.ctrlKey;
      const modShiftE = lower === "e" && e.shiftKey && mod;
      if (plainE || modShiftE) {
        e.preventDefault();
        void openCurveCorrection();
      }
    });

    const playerService = new PlayerService(
      () => this._createAudioContext(sampleRate),
      audioBuffer,
      playerSettingsService,
      analyzeSettingsService,
      headphoneEqSettings,
      { omnitoneScriptUri: this._config.omnitoneUri },
    );
    this._disposables.push(playerService);

    const transportFab = new TransportFabComponent(
      "#transportDock",
      playerService,
      playerSettingsService,
      analyzeSettingsService,
      headphoneEqSettings,
      () => {
        void openCurveCorrection();
      },
    );
    this._transportFab = transportFab;
    this._disposables.push(transportFab);

    const waveBandComponent = new WaveBandComponent(
      "#waveBand .waveBand__channels",
      audioBuffer,
      analyzeSettingsService,
      playerService,
      analyzeService,
      loudnessService,
      undefined,
      precomputedPeaks,
    );
    this._disposables.push(waveBandComponent);

    let persistTimer: ReturnType<typeof setTimeout> | undefined;
    const debouncedPersist = () => {
      clearTimeout(persistTimer);
      persistTimer = setTimeout(() => {
        this._postMessage({
          type: WebviewMessageType.SAVE_ANALYZE_UI,
          data: analyzeSettingsService.toCachedDefaults(),
        });
      }, 500);
    };
    analyzeSettingsService.setPersistHook(debouncedPersist);
    this._register({
      dispose: () => {
        analyzeSettingsService.setPersistHook(undefined);
        clearTimeout(persistTimer);
      },
    });

    let settingsOverlay: SettingsOverlayComponent | null = null;
    let settingsOverlayPromise: Promise<SettingsOverlayComponent | null> | null =
      null;
    const ensureSettingsOverlay = async () => {
      if (settingsOverlay) {
        return settingsOverlay;
      }
      if (!settingsOverlayPromise) {
        settingsOverlayPromise = (async () => {
          const mod = await import("./settingsOverlayBundle");
          if (!lease.isCurrent() || this._isDisposed) {
            return null;
          }
          const overlay = new mod.SettingsOverlayComponent(
            "#settingsOverlayMount",
          );
          const tab = new mod.SettingTab(
            "#settingTab",
            playerSettingsService,
            analyzeService,
            analyzeSettingsService,
            playerService,
          );
          this._disposables.push(overlay, tab);
          settingsOverlay = overlay;
          return overlay;
        })();
      }
      return settingsOverlayPromise;
    };
    const openSettingsOverlay = async () => {
      const overlay = await ensureSettingsOverlay();
      if (overlay && lease.isCurrent() && !this._isDisposed) {
        overlay.open();
      }
    };
    const openSettingsBtn = document.querySelector(".js-openSettings");
    if (openSettingsBtn) {
      this._addEventlistener(openSettingsBtn, EventType.CLICK, () => {
        if (!settingsOverlay) {
          void openSettingsOverlay();
        }
      });
    }
    this._addEventlistener(document, EventType.KEY_DOWN, (e: KeyboardEvent) => {
      if (settingsOverlay || e.isComposing) {
        return;
      }
      if (e.key === "/" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void openSettingsOverlay();
      }
    });

    let keyboardShortcutsOverlay: KeyboardShortcutsOverlayComponent | null =
      null;
    let keyboardShortcutsPromise: Promise<KeyboardShortcutsOverlayComponent | null> | null =
      null;
    const ensureKeyboardShortcuts = async () => {
      if (keyboardShortcutsOverlay) {
        return keyboardShortcutsOverlay;
      }
      if (!keyboardShortcutsPromise) {
        keyboardShortcutsPromise = (async () => {
          const mod = await import(
            "../keyboardShortcuts/keyboardShortcutsOverlayComponent"
          );
          if (!lease.isCurrent() || this._isDisposed) {
            return null;
          }
          const overlay = new mod.default("#keyboardShortcutsOverlay");
          this._disposables.push(overlay);
          keyboardShortcutsOverlay = overlay;
          return overlay;
        })();
      }
      return keyboardShortcutsPromise;
    };
    this._addEventlistener(document, EventType.KEY_DOWN, (e: KeyboardEvent) => {
      if (keyboardShortcutsOverlay || e.isComposing || e.repeat) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA")
      ) {
        return;
      }
      if (e.key === "?") {
        e.preventDefault();
        void ensureKeyboardShortcuts().then((overlay) => {
          if (overlay && lease.isCurrent() && !this._isDisposed) {
            overlay.show();
          }
        });
      }
    });

    let onboardingTour: OnboardingTourComponent | null = null;
    let onboardingPromise: Promise<OnboardingTourComponent | null> | null =
      null;
    const startOnboardingTour = async () => {
      if (!onboardingTour) {
        if (!onboardingPromise) {
          onboardingPromise = (async () => {
            const mod = await import("../onboarding/onboardingTourSteps");
            if (!lease.isCurrent() || this._isDisposed) {
              return null;
            }
            const tour = mod.createWebviewOnboardingTour(
              "#onboardingTourMount",
              analyzeSettingsService,
              () =>
                this._postMessage({
                  type: WebviewMessageType.SAVE_ONBOARDING_SEEN,
                }),
            );
            this._disposables.push(tour);
            onboardingTour = tour;
            return tour;
          })();
        }
        await onboardingPromise;
      }
      if (
        onboardingTour &&
        !onboardingTour.active &&
        lease.isCurrent() &&
        !this._isDisposed
      ) {
        onboardingTour.start();
      }
    };
    const openTourBtn = document.querySelector(".js-openTour");
    if (openTourBtn) {
      this._addEventlistener(openTourBtn, EventType.CLICK, () => {
        void startOnboardingTour();
      });
    }
    if (this._config.onboardingSeen !== true) {
      requestAnimationFrame(() => {
        if (lease.isCurrent() && !this._isDisposed) {
          void startOnboardingTour();
        }
      });
    }

    this._disposables.push(analyzeService, analyzeSettingsService);

    const mainVisualizer = document.getElementById(
      "mainVisualizer",
    ) as HTMLElement;
    const meterColumnResizeHandle = document.getElementById(
      "meterColumnResizeHandle",
    ) as HTMLElement;
    const liveMetersRight = document.getElementById(
      "liveMetersRight",
    ) as HTMLElement;

    let levelMeterComponent: LevelMeterComponent | null = null;
    let levelMeterPromise: Promise<void> | null = null;
    const ensureLevelMeterMounted = () => {
      if (levelMeterComponent || levelMeterPromise) {
        return;
      }
      levelMeterPromise = import("./levelMeterBundle").then((mod) => {
        if (levelMeterComponent || !lease.isCurrent() || this._isDisposed) {
          return;
        }
        levelMeterComponent = new mod.LevelMeterComponent(
          liveMetersRight,
          playerService,
          analyzeSettingsService,
        );
        this._disposables.push(levelMeterComponent);
      });
    };

    let meterColumnWidthPx = 112;
    const clampMeterColumnWidth = (width: number) =>
      Math.max(72, Math.min(220, width));
    const updateMeterColumn = () => {
      if (analyzeSettingsService.showLevelMeter) {
        ensureLevelMeterMounted();
      }
      mainVisualizer.style.setProperty(
        "--meter-col-width",
        analyzeSettingsService.showLevelMeter
          ? `${meterColumnWidthPx}px`
          : "0px",
      );
      if (meterColumnResizeHandle) {
        meterColumnResizeHandle.hidden = !analyzeSettingsService.showLevelMeter;
      }
    };
    const meterToggleBtn = document.querySelector(
      ".js-toggleLevelMeter",
    ) as HTMLButtonElement;
    const syncMeterToggle = () => {
      const on = analyzeSettingsService.showLevelMeter;
      meterToggleBtn.classList.toggle("workspaceChrome__meterToggle--on", on);
      meterToggleBtn.setAttribute("aria-pressed", String(on));
    };
    this._addEventlistener(meterToggleBtn, EventType.CLICK, () => {
      analyzeSettingsService.showLevelMeter =
        !analyzeSettingsService.showLevelMeter;
    });
    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_SHOW_LEVEL_METER,
      syncMeterToggle,
    );
    syncMeterToggle();

    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_SHOW_LEVEL_METER,
      updateMeterColumn,
    );
    updateMeterColumn();

    let meterColumnRaf = 0;
    const scheduleMeterColumnUpdate = () => {
      if (meterColumnRaf) {
        return;
      }
      meterColumnRaf = requestAnimationFrame(() => {
        meterColumnRaf = 0;
        updateMeterColumn();
      });
    };
    const flushMeterColumnUpdate = () => {
      if (meterColumnRaf) {
        cancelAnimationFrame(meterColumnRaf);
        meterColumnRaf = 0;
      }
      updateMeterColumn();
    };

    this._addEventlistener(
      meterColumnResizeHandle,
      EventType.MOUSE_DOWN,
      (e: MouseEvent) => {
        e.preventDefault();
        const startX = e.clientX;
        const startWidth = meterColumnWidthPx;
        const move = (ev: MouseEvent) => {
          meterColumnWidthPx = clampMeterColumnWidth(
            startWidth + (startX - ev.clientX),
          );
          scheduleMeterColumnUpdate();
        };
        const up = () => {
          document.removeEventListener("mousemove", move);
          document.removeEventListener("mouseup", up);
          flushMeterColumnUpdate();
        };
        document.addEventListener("mousemove", move);
        document.addEventListener("mouseup", up);
      },
    );

    if (typeof ResizeObserver !== "undefined") {
      const resizeObserver = new ResizeObserver(() => updateMeterColumn());
      resizeObserver.observe(mainVisualizer);
      this._register({ dispose: () => resizeObserver.disconnect() });
    }

    let rawFoaOrder: FoaChannelOrder | null = null;
    let stftAnalyzer: AnalyzerComponent | undefined;
    const stftGraphMount = document.getElementById(
      "stftGraphMount",
    ) as HTMLElement | null;
    const ensureStftMounted = async () => {
      if (stftAnalyzer || !stftGraphMount) {
        return;
      }
      stftGraphMount.removeAttribute("hidden");
      analyzeSettingsService.spectrogramVisible = true;
      stftAnalyzer = new AnalyzerComponent(
        "#stftGraphMount",
        audioBuffer,
        analyzeService,
        analyzeSettingsService,
        playerService,
        loudnessService,
        { foaOrder: rawFoaOrder },
      );
      this._disposables.push(stftAnalyzer);
    };

    let liveAnalysisComponent: LiveAnalysisComponent | undefined;
    let liveMountPromise: Promise<void> | null = null;
    const liveSpecGraphMount = document.getElementById(
      "liveSpecGraphMount",
    ) as HTMLElement | null;
    const ensureLiveMounted = async () => {
      if (liveAnalysisComponent || !liveSpecGraphMount) {
        return;
      }
      if (!liveMountPromise) {
        liveMountPromise = (async () => {
          const mod = await import("../liveMeters/liveAnalysisComponent");
          if (liveAnalysisComponent || !lease.isCurrent() || this._isDisposed) {
            return;
          }
          analyzeSettingsService.showLiveAnalysis = true;
          liveSpecGraphMount.removeAttribute("hidden");
          liveAnalysisComponent = new mod.default(
            liveSpecGraphMount,
            playerService,
            analyzeSettingsService,
          );
          this._disposables.push(liveAnalysisComponent);
          updateMeterColumn();
        })();
      }
      await liveMountPromise;
    };

    let loudnessComponent: LoudnessComponent | undefined;
    let loudnessMountPromise: Promise<void> | null = null;
    const loudnessGraphMount = document.getElementById(
      "loudnessGraphMount",
    ) as HTMLElement | null;
    const ensureLoudnessMounted = async () => {
      if (loudnessComponent || !loudnessGraphMount) {
        return;
      }
      if (!loudnessMountPromise) {
        loudnessMountPromise = (async () => {
          const mod = await import("./loudnessBundle");
          if (loudnessComponent || !lease.isCurrent() || this._isDisposed) {
            return;
          }
          const sequenceFeatureService = new mod.SequenceFeatureService(
            audioBuffer,
            this._rpc,
            undefined,
            this._config,
            offlineMonitor,
          );
          this._disposables.push(sequenceFeatureService);
          loudnessGraphMount.removeAttribute("hidden");
          loudnessComponent = new mod.LoudnessComponent(
            loudnessGraphMount,
            loudnessService,
            playerService,
            analyzeSettingsService,
            audioBuffer,
            sequenceFeatureService,
          );
          this._disposables.push(loudnessComponent);
        })();
      }
      await loudnessMountPromise;
    };

    let editListenService: EditListenService | null = null;
    let editMountPromise: Promise<void> | null = null;
    const editGraphMount = document.getElementById(
      "editGraphMount",
    ) as HTMLElement | null;
    const ensureEditMounted = async () => {
      if (this._editExportComponent || !editGraphMount) {
        return;
      }
      if (!editMountPromise) {
        editMountPromise = (async () => {
          const mod = await import("./editExportBundle");
          if (
            this._editExportComponent ||
            !lease.isCurrent() ||
            this._isDisposed
          ) {
            return;
          }
          const editExportSettingsService =
            mod.EditExportSettingsService.create(audioBuffer);
          editListenService = new mod.EditListenService(
            audioBuffer,
            editExportSettingsService,
            playerSettingsService,
            analyzeSettingsService,
            playerService,
          );
          this._disposables.push(editListenService);
          editGraphMount.removeAttribute("hidden");
          this._editExportComponent = new mod.EditExportComponent(
            "#editGraphMount",
            audioBuffer,
            editExportSettingsService,
            editListenService,
            playerSettingsService,
            analyzeSettingsService,
            playerService,
            this._wavWriter,
            sourceBitDepth,
            headphoneEqSettings,
            foaChannelAxes(audioBuffer.numberOfChannels, rawFoaOrder),
          );
          this._disposables.push(this._editExportComponent);
          if (getActiveWorkspacePane() === "edit") {
            editListenService.enter();
          }
        })();
      }
      await editMountPromise;
    };

    if (playerSettingsService.canUseFoaMonitor) {
      this._addEventlistener(
        playerSettingsService,
        EventType.PS_UPDATE_FOA_MONITOR,
        () => {
          const { mode, order } = playerSettingsService.foaMonitorSettings;
          const next = mode === "off" ? null : order;
          if (next === rawFoaOrder) {
            return;
          }
          rawFoaOrder = next;
          const rawView = { foaOrder: next };
          infoTableComponent.setFoaDeclared(next !== null);
          waveBandComponent.setRawViewOptions(rawView);
          stftAnalyzer?.setRawViewOptions(rawView);
          this._editExportComponent?.setRawChannelLabels(
            foaChannelAxes(audioBuffer.numberOfChannels, next),
          );
        },
      );
    }

    const wirePaneSelect = (
      sel: string,
      pane: "stft" | "liveSpec" | "edit" | "loudness",
      onSelect?: () => void | Promise<void>,
    ) => {
      const btn = document.querySelector(sel) as HTMLButtonElement | null;
      if (!btn) {
        return;
      }
      this._addEventlistener(btn, EventType.CLICK, () => {
        void (async () => {
          setActiveWorkspacePane(pane);
          await onSelect?.();
        })();
      });
    };
    wirePaneSelect(".js-paneSelect-stft", "stft", ensureStftMounted);
    wirePaneSelect(".js-paneSelect-liveSpec", "liveSpec", ensureLiveMounted);
    wirePaneSelect(".js-paneSelect-edit", "edit", ensureEditMounted);
    wirePaneSelect(
      ".js-paneSelect-loudness",
      "loudness",
      ensureLoudnessMounted,
    );

    this._addEventlistener(document, EventType.WORKSPACE_ACTIVE_PANE, ((
      ev: Event,
    ) => {
      const e = ev as CustomEvent<{ pane: string }>;
      const p = e.detail?.pane;
      for (const el of document.querySelectorAll<HTMLElement>(
        ".workspacePane__tab--active",
      )) {
        el.classList.remove("workspacePane__tab--active");
      }
      const stftDeck = document.getElementById("deckStft");
      const liveDeck = document.getElementById("deckLive");
      const editDeck = document.getElementById("deckEdit");
      const loudnessDeck = document.getElementById("deckLoudness");
      if (p === "none" || !p) {
        if (stftDeck && liveDeck && editDeck && loudnessDeck) {
          stftDeck.setAttribute("hidden", "");
          liveDeck.setAttribute("hidden", "");
          editDeck.setAttribute("hidden", "");
          loudnessDeck.setAttribute("hidden", "");
        }
        document
          .getElementById("tabStft")
          ?.setAttribute("aria-selected", "false");
        document
          .getElementById("tabLiveSpec")
          ?.setAttribute("aria-selected", "false");
        document
          .getElementById("tabEdit")
          ?.setAttribute("aria-selected", "false");
        document
          .getElementById("tabLoudness")
          ?.setAttribute("aria-selected", "false");
        editListenService?.leave();
        this._scheduleWorkspaceTabFocus();
        return;
      }
      const map: Record<string, string> = {
        stft: ".js-paneSelect-stft",
        liveSpec: ".js-paneSelect-liveSpec",
        edit: ".js-paneSelect-edit",
        loudness: ".js-paneSelect-loudness",
      };
      const hit = map[p];
      if (hit) {
        document
          .querySelector(hit)
          ?.classList.add("workspacePane__tab--active");
      }
      if (
        p === "stft" ||
        p === "liveSpec" ||
        p === "edit" ||
        p === "loudness"
      ) {
        if (stftDeck && liveDeck && editDeck && loudnessDeck) {
          stftDeck.toggleAttribute("hidden", p !== "stft");
          liveDeck.toggleAttribute("hidden", p !== "liveSpec");
          editDeck.toggleAttribute("hidden", p !== "edit");
          loudnessDeck.toggleAttribute("hidden", p !== "loudness");
        }
        const tabSel: Record<string, [string, string, string, string]> = {
          stft: ["true", "false", "false", "false"],
          liveSpec: ["false", "true", "false", "false"],
          edit: ["false", "false", "true", "false"],
          loudness: ["false", "false", "false", "true"],
        };
        const tri = tabSel[p];
        document
          .getElementById("tabStft")
          ?.setAttribute("aria-selected", tri[0]);
        document
          .getElementById("tabLiveSpec")
          ?.setAttribute("aria-selected", tri[1]);
        document
          .getElementById("tabEdit")
          ?.setAttribute("aria-selected", tri[2]);
        document
          .getElementById("tabLoudness")
          ?.setAttribute("aria-selected", tri[3]);
      }
      if (p === "edit") {
        void ensureEditMounted();
        editListenService?.enter();
      } else {
        editListenService?.leave();
      }
      this._scheduleWorkspaceTabFocus();
    }) as EventListener);

    this._addEventlistener(window, "resize", () => {
      this._scheduleWorkspaceTabFocus();
    });

    if (this._config.autoAnalyze) {
      setActiveWorkspacePane("stft");
      void ensureStftMounted();
    } else {
      setActiveWorkspacePane("none");
    }

    decoder.dispose();
    return true;
  }
}
