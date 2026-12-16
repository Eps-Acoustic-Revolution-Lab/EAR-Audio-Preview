import "./analyzerComponent.css";
import { EventType } from "../../events";
import Component from "../../component";
import PlayerService from "../../services/playerService";
import AnalyzeService from "../../services/analyzeService";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import SpectrogramComponent from "../spectrogram/spectrogramComponent";
import FigureInteractionComponent from "../figureInteraction/figureInteractionComponent";
import LoudnessService from "../../services/loudnessService";
import {
  encodeMidSideTimeDomain,
  type LiveMonitoringMode,
} from "../../utils/liveMonitoring";
import {
  channelLabelAt,
  isRawMultichannelCount,
  normalizeRawSourceViewOptions,
  rawChannelLabels,
  type RawSourceViewOptions,
} from "../../utils/rawChannelLabels";

type DisplayAnalyzeChannel = {
  analyzeService: AnalyzeService;
  audioBuffer: AudioBuffer;
  ch: number;
  numOfCh: number;
};

/** A derived mid/side source that only becomes owned once a render commits. */
type DerivedAnalyzeSource = {
  analyzeService: AnalyzeService;
  audioBuffer: AudioBuffer;
};

type DisplayPlan = {
  channels: DisplayAnalyzeChannel[];
  derived?: DerivedAnalyzeSource;
};

export default class AnalyzerComponent extends Component {
  /** DOM tag class for the raw channel labels drawn beside each spectrogram. */
  public static readonly CHANNEL_LABEL_CLASS = "analyzer__channelLabel";

  private _componentRootSelector: string;
  private _componentRoot: HTMLElement;

  private _audioBuffer: AudioBuffer;
  private _analyzeService: AnalyzeService;
  private _analyzeSettingsService: AnalyzeSettingsService;
  private _playerService: PlayerService;
  private _loudnessService: LoudnessService | undefined;
  private _rawView: RawSourceViewOptions;
  /** DOM tags of the mounted spectrogram rows, in display order. */
  private _labelEls: HTMLElement[] = [];
  /** Decoded channel index behind each entry of {@link _labelEls}. */
  private _labelChannels: number[] = [];

  /** Monotonic render token: a stale async render can never paint. */
  private _renderSeq = 0;

  /** Mid/side path uses a dedicated buffer + {@link AnalyzeService}; released on re-render and dispose. */
  private _midSideDerived: DerivedAnalyzeSource | undefined;

  private _analyzeResultBox: HTMLElement;

  constructor(
    componentRootSelector: string,
    audioBuffer: AudioBuffer,
    analyzeService: AnalyzeService,
    analyzeSettingsService: AnalyzeSettingsService,
    playerService: PlayerService,
    loudnessService?: LoudnessService,
    rawView?: RawSourceViewOptions,
  ) {
    super();
    this._audioBuffer = audioBuffer;
    this._analyzeService = analyzeService;
    this._analyzeSettingsService = analyzeSettingsService;
    this._playerService = playerService;
    this._loudnessService = loudnessService;
    this._rawView = normalizeRawSourceViewOptions(rawView);

    this._componentRootSelector = componentRootSelector;
    this._componentRoot = document.querySelector(this._componentRootSelector);
    this._componentRoot.innerHTML = `
      <div class="analyzerComponent">
        <div class="analyzeResultBox"></div>
      </div>
    `;

    this._analyzeResultBox =
      this._componentRoot.querySelector(".analyzeResultBox");
    this._analyzeResultBox.style.display = "block";

    this._addEventlistener(this._analyzeService, EventType.ANALYZE, () => {
      void this.renderAnalyzeResult();
    });
    this._addEventlistener(
      this._analyzeSettingsService,
      EventType.AS_UPDATE_LIVE_MONITORING_MODE,
      () => {
        // Raw source views keep every original channel on screen; the legacy
        // stereo monitor program cannot change the analyzed set.
        if (this._isRawMultichannel()) {
          return;
        }
        void this.renderAnalyzeResult();
      },
    );

    this._analyzeService.analyze();
  }

  public dispose(): void {
    // Invalidate any in-flight render before releasing its services.
    this._renderSeq++;
    this._disposeMidSideDerived();
    this._labelEls = [];
    this._labelChannels = [];
    super.dispose();
  }

  /**
   * Replace raw label inputs and retag mounted rows in place.
   *
   * Labels are DOM only: no STFT request, no canvas repaint and no change to
   * the current selection or zoom. The span text and the row's
   * `data-channel-label` stay in sync, and hover readouts resolve the label
   * again on every interaction.
   */
  public setRawViewOptions(rawView?: RawSourceViewOptions | null): void {
    this._rawView = normalizeRawSourceViewOptions(rawView);
    this._labelEls.forEach((tag, index) => {
      const label = this._labelForChannel(this._labelChannels[index] ?? index);
      tag.textContent = label;
      const row = tag.parentElement;
      if (row) {
        row.dataset.channelLabel = label;
      }
    });
  }

  /** Channel tags currently shown, in display order. */
  public get channelLabels(): readonly string[] {
    return this._labelEls.map((el) => el.textContent ?? "");
  }

  /** Current raw label for one decoded channel, from the latest options. */
  private _labelForChannel(ch: number): string {
    const labels = rawChannelLabels(
      this._audioBuffer.numberOfChannels,
      this._rawView,
    );
    return channelLabelAt(labels, ch);
  }

  private _isRawMultichannel(): boolean {
    return isRawMultichannelCount(this._audioBuffer.numberOfChannels);
  }

  private _disposeMidSideDerived(): void {
    if (!this._midSideDerived) {
      return;
    }
    this._midSideDerived.analyzeService.dispose();
    this._midSideDerived = undefined;
  }

  private clearAnalyzeResult() {
    for (const c of Array.from(this._analyzeResultBox.children)) {
      this._analyzeResultBox.removeChild(c);
    }
    this._labelEls = [];
    this._labelChannels = [];
  }

  private _createMonoBuffer(data: Float32Array): AudioBuffer {
    const buffer = this._playerService.audioContext.createBuffer(
      1,
      data.length,
      this._audioBuffer.sampleRate,
    );
    buffer.copyToChannel(data, 0);
    return buffer;
  }

  /**
   * Decide what to analyze. Derived sources are returned to the caller and
   * only adopted on commit, so a superseded render can release its own.
   *
   * The plan deliberately carries no labels: labels are resolved when the rows
   * actually mount, because FOA settings can change while a host STFT request
   * is still in flight.
   */
  private _displayChannels(): DisplayPlan {
    const mode: LiveMonitoringMode =
      this._analyzeSettingsService.liveMonitoringMode;
    const channels = this._audioBuffer.numberOfChannels;
    // Raw source views: >2 channels keep every original index and label, no
    // matter which legacy stereo monitor program is selected.
    if (isRawMultichannelCount(channels)) {
      return {
        channels: Array.from({ length: channels }, (_, ch) => ({
          analyzeService: this._analyzeService,
          audioBuffer: this._audioBuffer,
          ch,
          numOfCh: channels,
        })),
      };
    }
    if (mode === "lr" || mode === "swap" || channels < 2) {
      // Mono/stereo keeps the legacy painted lane tags unchanged.
      return {
        channels: Array.from({ length: channels }, (_, ch) => ({
          analyzeService: this._analyzeService,
          audioBuffer: this._audioBuffer,
          ch,
          numOfCh: channels,
        })),
      };
    }
    if (mode === "l" || mode === "r") {
      const ch = mode === "l" ? 0 : 1;
      return {
        channels: [
          {
            analyzeService: this._analyzeService,
            audioBuffer: this._audioBuffer,
            ch,
            numOfCh: channels,
          },
        ],
      };
    }

    const left = this._audioBuffer.getChannelData(0);
    const right = this._audioBuffer.getChannelData(1);
    const mid = new Float32Array(left.length);
    const side = new Float32Array(left.length);
    encodeMidSideTimeDomain(left, right, mid, side);
    const data = mode === "m" ? mid : side;
    const audioBuffer = this._createMonoBuffer(data);
    const analyzeService = new AnalyzeService(audioBuffer);
    this._analyzeService.shareHostClientWith(analyzeService);
    return {
      channels: [
        {
          analyzeService,
          audioBuffer,
          ch: 0,
          numOfCh: 1,
        },
      ],
      derived: { analyzeService, audioBuffer },
    };
  }

  private async renderAnalyzeResult() {
    const token = ++this._renderSeq;
    const settings = this._analyzeSettingsService.toProps();
    const plan = this._displayChannels();
    const { channels: displayChannels, derived } = plan;

    const superseded = () => token !== this._renderSeq || this._isDisposed;
    const release = () => derived?.analyzeService.dispose();

    if (
      displayChannels.some((entry) =>
        entry.analyzeService.shouldUseHostStft(settings),
      )
    ) {
      try {
        await Promise.all(
          displayChannels.map((entry) =>
            entry.analyzeService.ensureHostStftReady(entry.ch, settings),
          ),
        );
      } catch {
        // A failed host round-trip leaves the previous figure in place.
        release();
        return;
      }
      // A newer render (mode / order / zoom change) superseded this one while
      // the host STFT round-trip was in flight: drop the stale payload before
      // it can replace a newer canvas.
      if (superseded()) {
        release();
        return;
      }
    }

    this.clearAnalyzeResult();
    this._disposeMidSideDerived();
    this._midSideDerived = derived;

    const rawMultichannel = this._isRawMultichannel();
    displayChannels.forEach((entry, index) => {
      if (this._analyzeSettingsService.spectrogramVisible) {
        // Resolve the tag from the *latest* raw options at mount time: FOA
        // order/labels may have changed while the host STFT was in flight.
        // This reads options only; no extra STFT request and no sample change.
        const label = rawMultichannel ? this._labelForChannel(entry.ch) : "";
        const canvasBox = document.createElement("div");
        const canvasBoxClass = `js-canvasBoxSpectrogram${index}`;
        canvasBox.classList.add("canvasBox", canvasBoxClass);
        canvasBox.dataset.channelIndex = `${entry.ch}`;
        this._analyzeResultBox.appendChild(canvasBox);

        // Raw rows carry a DOM tag so a label/order change never repaints the
        // spectrogram; other layouts keep the painted text.
        const showDomLabel = rawMultichannel;
        if (showDomLabel) {
          canvasBox.dataset.channelLabel = label;
        }

        new SpectrogramComponent(
          `${this._componentRootSelector} .analyzeResultBox .${canvasBoxClass}`,
          AnalyzeSettingsService.spectrogramRenderWidth(
            this._analyzeSettingsService.highResolutionSpectrogram,
          ),
          AnalyzeSettingsService.spectrogramRenderHeightBase(
            this._analyzeSettingsService.highResolutionSpectrogram,
          ) * this._analyzeSettingsService.spectrogramVerticalScale,
          entry.analyzeService,
          settings,
          entry.audioBuffer.sampleRate,
          entry.ch,
          entry.numOfCh,
          showDomLabel
            ? { paintChannelLabel: false, channelLabel: label }
            : undefined,
        );

        if (showDomLabel) {
          const tag = document.createElement("span");
          tag.className = AnalyzerComponent.CHANNEL_LABEL_CLASS;
          tag.textContent = label;
          canvasBox.appendChild(tag);
          this._labelEls.push(tag);
          this._labelChannels.push(entry.ch);
        }

        new FigureInteractionComponent(
          `${this._componentRootSelector} .analyzeResultBox .${canvasBoxClass}`,
          false,
          this._playerService,
          entry.analyzeService,
          this._analyzeSettingsService,
          entry.audioBuffer,
          entry.ch,
          this._loudnessService,
          showDomLabel
            ? {
                channelLabel: label,
                channelLabelProvider: () => this._labelForChannel(entry.ch),
              }
            : undefined,
        );
      }
    });
  }
}
