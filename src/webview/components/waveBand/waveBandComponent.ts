import "../../styles/figure.css";
import Component from "../../component";
import { EventType } from "../../events";
import { UI_THEME_CHANGE_EVENT } from "../../utils/uiTheme";
import AnalyzeService from "../../services/analyzeService";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import PlayerService from "../../services/playerService";
import WaveFormComponent, {
  type ChannelPeaks,
  type WaveformAppearance,
} from "../waveform/waveFormComponent";
import type { PrecomputedPeaks } from "../../decoders/audioDecoderInterface";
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

function clampWaveformScale(v: number): number {
  return Math.min(
    AnalyzeSettingsService.WAVEFORM_CANVAS_VERTICAL_SCALE_MAX,
    Math.max(AnalyzeSettingsService.WAVEFORM_CANVAS_VERTICAL_SCALE_MIN, v),
  );
}

/** Full-width waveform row; always mounted after decode (no STFT / analyze). */
export default class WaveBandComponent extends Component {
  /** DOM tag class for raw lanes; painted canvas text stays off for them. */
  public static readonly CHANNEL_LABEL_CLASS = "waveBand__channelLabel";

  private _channelsRoot: HTMLElement;
  private _analyzeSettingsService: AnalyzeSettingsService;
  private _audioBuffer: AudioBuffer;
  private _playerService: PlayerService;
  private _analyzeService: AnalyzeService;
  private _loudnessService: LoudnessService | undefined;
  private _rootSelector: string;
  private _figures: FigureInteractionComponent[] = [];
  private _rawView: RawSourceViewOptions;
  private _precomputedPeaks: PrecomputedPeaks | undefined;
  private _labelEls: HTMLElement[] = [];

  constructor(
    rootSelector: string,
    audioBuffer: AudioBuffer,
    analyzeSettingsService: AnalyzeSettingsService,
    playerService: PlayerService,
    analyzeService: AnalyzeService,
    loudnessService?: LoudnessService,
    rawView?: RawSourceViewOptions,
    precomputedPeaks?: PrecomputedPeaks,
  ) {
    super();
    this._rootSelector = rootSelector;
    this._audioBuffer = audioBuffer;
    this._analyzeSettingsService = analyzeSettingsService;
    this._playerService = playerService;
    this._analyzeService = analyzeService;
    this._loudnessService = loudnessService;
    this._rawView = normalizeRawSourceViewOptions(rawView);
    this._precomputedPeaks = precomputedPeaks;

    const root = document.querySelector(rootSelector) as HTMLElement;
    this._channelsRoot = root;

    const onWaveSetting = () => {
      this._rebuildChannels();
    };
    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_MIN_TIME,
      onWaveSetting,
    );
    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_MAX_TIME,
      onWaveSetting,
    );
    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_MIN_AMPLITUDE,
      onWaveSetting,
    );
    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_MAX_AMPLITUDE,
      onWaveSetting,
    );
    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_WAVEFORM_VERTICAL_SCALE,
      onWaveSetting,
    );
    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_LIVE_MONITORING_MODE,
      () => {
        // A raw multichannel view plots every original channel, so the legacy
        // mono/stereo monitor program cannot change what is drawn.
        if (this._isRawMultichannel()) {
          return;
        }
        this._rebuildChannels();
      },
    );

    this._addEventlistener(window, UI_THEME_CHANGE_EVENT, onWaveSetting);

    this._rebuildChannels();
    this._wireResizeHandle();
  }

  /**
   * Replace the raw label inputs (FOA order and/or explicit labels).
   *
   * Only the DOM tags of the mounted lanes are rewritten: canvases, the
   * selection overlays, the zoom range and any pending STFT work are untouched.
   */
  public setRawViewOptions(rawView?: RawSourceViewOptions | null): void {
    this._rawView = normalizeRawSourceViewOptions(rawView);
    this._retagLanes();
  }

  /** Channel tags currently shown, in display order. */
  public get channelLabels(): readonly string[] {
    return this._labelEls.map((el) => el.textContent ?? "");
  }

  public dispose() {
    for (const f of this._figures) {
      f.dispose();
    }
    this._figures = [];
    this._labelEls = [];
    super.dispose();
  }

  private _peaksForChannel(
    audioBuffer: AudioBuffer,
    ch: number,
  ): ChannelPeaks | undefined {
    if (
      !this._precomputedPeaks ||
      audioBuffer !== this._audioBuffer ||
      ch < 0 ||
      ch >= this._precomputedPeaks.mins.length ||
      ch >= this._precomputedPeaks.maxs.length
    ) {
      return undefined;
    }
    return {
      blockSize: this._precomputedPeaks.blockSize,
      mins: this._precomputedPeaks.mins[ch],
      maxs: this._precomputedPeaks.maxs[ch],
    };
  }

  private _isRawMultichannel(): boolean {
    return isRawMultichannelCount(this._audioBuffer.numberOfChannels);
  }

  private _labelsForDisplayCount(count: number): string[] {
    return rawChannelLabels(count, this._rawView);
  }

  /**
   * Current raw tag for one lane. Mirrors {@link _retagLanes} exactly so the
   * span text, the row dataset and the hover readout cannot disagree.
   */
  private _labelForChannel(ch: number, numOfCh: number): string {
    if (!isRawMultichannelCount(this._audioBuffer.numberOfChannels)) {
      return "";
    }
    const labels = this._labelsForDisplayCount(numOfCh);
    return channelLabelAt(labels, ch);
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

  private _displayChannels(): {
    data: Float32Array;
    audioBuffer: AudioBuffer;
    ch: number;
    numOfCh: number;
    label: string;
  }[] {
    const mode: LiveMonitoringMode =
      this._analyzeSettingsService.liveMonitoringMode;
    const channels = this._audioBuffer.numberOfChannels;
    // Raw source views: >2 channels keep every original index and label, no
    // matter which legacy stereo monitor program is selected.
    if (isRawMultichannelCount(channels)) {
      const labels = this._labelsForDisplayCount(channels);
      return Array.from({ length: channels }, (_, ch) => ({
        data: this._audioBuffer.getChannelData(ch),
        audioBuffer: this._audioBuffer,
        ch,
        numOfCh: channels,
        label: channelLabelAt(labels, ch),
      }));
    }
    if (mode === "lr" || mode === "swap" || channels < 2) {
      // Mono/stereo keeps the legacy painted lane tags unchanged.
      return Array.from({ length: channels }, (_, ch) => ({
        data: this._audioBuffer.getChannelData(ch),
        audioBuffer: this._audioBuffer,
        ch,
        numOfCh: channels,
        label: "",
      }));
    }
    if (mode === "l") {
      return [
        {
          data: this._audioBuffer.getChannelData(0),
          audioBuffer: this._audioBuffer,
          ch: 0,
          numOfCh: channels,
          label: "",
        },
      ];
    }
    if (mode === "r") {
      return [
        {
          data: this._audioBuffer.getChannelData(1),
          audioBuffer: this._audioBuffer,
          ch: 1,
          numOfCh: channels,
          label: "",
        },
      ];
    }

    const left = this._audioBuffer.getChannelData(0);
    const right = this._audioBuffer.getChannelData(1);
    const mid = new Float32Array(left.length);
    const side = new Float32Array(left.length);
    encodeMidSideTimeDomain(left, right, mid, side);
    const data = mode === "m" ? mid : side;
    return [
      {
        data,
        audioBuffer: this._createMonoBuffer(data),
        ch: 0,
        numOfCh: 1,
        label: "",
      },
    ];
  }

  private _rebuildChannels() {
    for (const f of this._figures) {
      f.dispose();
    }
    this._figures = [];
    this._labelEls = [];
    this._channelsRoot.innerHTML = "";

    const settings = this._analyzeSettingsService.toProps();
    const displayChannels = this._displayChannels();
    const rawMultichannel = this._isRawMultichannel();
    displayChannels.forEach((entry, index) => {
      const boxClass = `js-waveBandCh${index}`;
      const box = document.createElement("div");
      box.className = `canvasBox waveBand__channel ${boxClass}`;
      box.dataset.channelIndex = `${entry.ch}`;
      this._channelsRoot.appendChild(box);

      const showDomLabel = rawMultichannel || !!entry.label;
      if (showDomLabel) {
        box.dataset.channelLabel = entry.label;
      }
      const channelPeaks = this._peaksForChannel(entry.audioBuffer, entry.ch);
      const appearance: WaveformAppearance | undefined =
        showDomLabel || channelPeaks
          ? {
              ...(showDomLabel
                ? { paintChannelLabel: false, channelLabel: entry.label }
                : {}),
              ...(channelPeaks ? { peaks: channelPeaks } : {}),
            }
          : undefined;
      new WaveFormComponent(
        `${this._rootSelector} .${boxClass}`,
        AnalyzeSettingsService.WAVEFORM_CANVAS_WIDTH,
        AnalyzeSettingsService.WAVEFORM_CANVAS_HEIGHT *
          this._analyzeSettingsService.waveformVerticalScale,
        settings,
        this._audioBuffer.sampleRate,
        entry.data,
        entry.ch,
        entry.numOfCh,
        appearance,
      );

      if (showDomLabel) {
        const tag = document.createElement("span");
        tag.className = WaveBandComponent.CHANNEL_LABEL_CLASS;
        tag.textContent = entry.label;
        box.appendChild(tag);
        this._labelEls.push(tag);
      }

      const fig = new FigureInteractionComponent(
        `${this._rootSelector} .${boxClass}`,
        true,
        this._playerService,
        this._analyzeService,
        this._analyzeSettingsService,
        entry.audioBuffer,
        entry.ch,
        this._loudnessService,
        showDomLabel
          ? {
              channelLabel: entry.label,
              // Resolve the tag on every hover so a later retag is reflected
              // without rebuilding the figure.
              channelLabelProvider: () =>
                this._labelForChannel(entry.ch, entry.numOfCh),
            }
          : undefined,
      );
      this._figures.push(fig);
    });
  }

  /** Rewrite lane tags in place; never rebuilds canvases or re-reads audio. */
  private _retagLanes(): void {
    if (!this._labelEls.length) {
      return;
    }
    const total = this._audioBuffer.numberOfChannels;
    this._labelEls.forEach((tag, index) => {
      // Raw lanes are enumerated in channel order, so display index == channel.
      const label = this._labelForChannel(index, total);
      tag.textContent = label;
      const box = tag.parentElement;
      if (box) {
        box.dataset.channelLabel = label;
      }
    });
  }

  private _wireResizeHandle() {
    const band = this._channelsRoot.closest("#waveBand") as HTMLElement | null;
    const handle = band?.querySelector(
      ".waveBand__resizeHandle",
    ) as HTMLElement | null;
    if (!band || !handle) {
      return;
    }

    let cleanupActiveDrag: (() => void) | null = null;
    this._register({
      dispose: () => {
        cleanupActiveDrag?.();
        cleanupActiveDrag = null;
      },
    });

    this._addEventlistener(handle, EventType.MOUSE_DOWN, (e: MouseEvent) => {
      e.preventDefault();
      cleanupActiveDrag?.();
      const startY = e.clientY;
      const startScale = this._analyzeSettingsService.waveformVerticalScale;
      let pendingScale: number | null = null;
      let dragRaf = 0;
      const flush = () => {
        dragRaf = 0;
        if (!this._isDisposed && pendingScale !== null) {
          this._analyzeSettingsService.waveformVerticalScale = pendingScale;
          pendingScale = null;
        }
      };
      const move = (ev: MouseEvent) => {
        const dy = ev.clientY - startY;
        pendingScale = clampWaveformScale(startScale + dy * 0.006);
        if (dragRaf === 0) {
          dragRaf = requestAnimationFrame(flush);
        }
      };
      const detach = () => {
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup", up);
        if (dragRaf !== 0) {
          cancelAnimationFrame(dragRaf);
          dragRaf = 0;
        }
        cleanupActiveDrag = null;
      };
      const up = () => {
        detach();
        flush();
      };
      cleanupActiveDrag = () => {
        pendingScale = null;
        detach();
      };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    });
  }
}
