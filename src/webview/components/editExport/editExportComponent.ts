import type HeadphoneEqSettingsService from "../../services/headphoneEqSettingsService";
import { snapshotExportEq } from "../../services/headphoneEqService";
import "../figureInteraction/figureInteractionComponent.css";
import "./editExportComponent.css";
import type { WavWriteResultPayload } from "../../../message";
import type WavWriterClient from "../../services/wavWriterClient";
import Component from "../../component";
import { EventType } from "../../events";
import AnalyzeSettingsService, {
  AnalyzeSettingsProps,
} from "../../services/analyzeSettingsService";
import EditExportSettingsService, {
  EditListenMode,
  ExportChannelMode,
  isMultichannelSource,
} from "../../services/editExportSettingsService";
import EditListenService from "../../services/editListenService";
import PlayerSettingsService from "../../services/playerSettingsService";
import PlayerService from "../../services/playerService";
import WaveFormComponent from "../waveform/waveFormComponent";
import {
  renderExportWav,
  resolveExportSettings,
} from "../../services/audioExportService";
import { WavFormatControls, chooseOverload } from "./wavFormatControls";
import { RegionTrimVisual } from "./regionTrimVisual";
import {
  FilterResponseVisual,
  type FilterResponseController,
} from "../playerSettings/playerSettingsVisuals";
import EarEqSegmentedControl from "../../utils/earEqSegmentedControl";

function formatTime(sec: number): string {
  if (!Number.isFinite(sec)) {
    return "";
  }
  return sec.toFixed(3);
}

function parseTime(raw: string): number | null {
  const v = Number.parseFloat(raw.trim());
  return Number.isFinite(v) ? v : null;
}

function defaultExportFilename(): string {
  const date = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `export_${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function sanitizeFilename(filename: string): string {
  if (!filename.trim()) {
    return `${defaultExportFilename()}.wav`;
  }
  return filename.replace(/[<>:"/\\|?*]+/g, "_") + ".wav";
}

function mixDownMono(audioBuffer: AudioBuffer): Float32Array {
  const { length, numberOfChannels } = audioBuffer;
  const out = new Float32Array(length);
  if (numberOfChannels === 1) {
    out.set(audioBuffer.getChannelData(0));
    return out;
  }
  const left = audioBuffer.getChannelData(0);
  const right = audioBuffer.getChannelData(1);
  for (let i = 0; i < length; i++) {
    out[i] = (left[i] + right[i]) * 0.5;
  }
  return out;
}

function channelModeLabel(mode: ExportChannelMode): string {
  switch (mode) {
    case "mono_mix":
      return "Mono mix";
    case "mono_left":
      return "L only";
    case "mono_right":
      return "R only";
    case "fake_stereo":
      return "Fake stereo";
    default:
      return "As-is";
  }
}

export default class EditExportComponent extends Component {
  /** Stacked raw lanes for >2 channel sources; keeps tall layouts scrollable. */
  public static readonly MULTICHANNEL_LANE_HEIGHT_PX = 72;

  private _audioBuffer: AudioBuffer;
  private _rawChannelLabels: readonly string[] | null = null;
  private _editExportSettings: EditExportSettingsService;
  private _editListenService: EditListenService;
  private _playerSettings: PlayerSettingsService;
  private _analyzeSettings: AnalyzeSettingsService;
  private _playerService: PlayerService;
  private _wavWriter: WavWriterClient;

  private _waveMount: HTMLElement;
  private _waveBoxSelector: string;
  private _regionStartInput: HTMLInputElement;
  private _regionEndInput: HTMLInputElement;
  private _durationHint: HTMLElement;
  private _filenameInput: HTMLInputElement;
  private _exportButton: HTMLButtonElement;
  private _statusEl: HTMLElement;
  private _syncFilterHint: HTMLElement;
  private _enableHpfInput: HTMLInputElement;
  private _hpfHzInput: HTMLInputElement;
  private _enableLpfInput: HTMLInputElement;
  private _lpfHzInput: HTMLInputElement;
  private _filterVisual: FilterResponseVisual | null = null;
  private _regionTrimVisual: RegionTrimVisual | null = null;
  private _specBadge: HTMLElement | null = null;
  private _selectionOverlay: HTMLDivElement | null = null;
  private _selectionBand: HTMLDivElement | null = null;
  private _channelSegment: EarEqSegmentedControl;
  private _listenSegment: EarEqSegmentedControl;
  private _destinationSegment: EarEqSegmentedControl;
  private _busy = false;
  private readonly _format = new WavFormatControls();

  constructor(
    componentRootSelector: string,
    audioBuffer: AudioBuffer,
    editExportSettingsService: EditExportSettingsService,
    editListenService: EditListenService,
    playerSettingsService: PlayerSettingsService,
    analyzeSettingsService: AnalyzeSettingsService,
    playerService: PlayerService,
    wavWriter: WavWriterClient,
    private readonly _sourceBitDepth: number | null = null,
    private readonly _headphoneEq?: HeadphoneEqSettingsService,
    /** Optional raw channel labels (e.g. W/Y/Z/X) supplied by integration. */
    rawChannelLabels: readonly string[] | null = null,
  ) {
    super();
    this._audioBuffer = audioBuffer;
    this._rawChannelLabels = rawChannelLabels ? [...rawChannelLabels] : null;
    this._editExportSettings = editExportSettingsService;
    this._editListenService = editListenService;
    this._playerSettings = playerSettingsService;
    this._analyzeSettings = analyzeSettingsService;
    this._playerService = playerService;
    this._wavWriter = wavWriter;

    const root = document.querySelector(componentRootSelector) as HTMLElement;
    root.innerHTML = `
      <div class="editExport">
        <div class="editExport__waveMount js-editExport-waveMount"></div>
        <div class="editExport__deck">
          <section class="panelCard editExport__card editExport__card--filters">
            <div class="panelCard__head">
              <h3 class="panelCard__title">Filters &amp; Routing</h3>
              <label class="editExport__syncPill" title="Follow playback HPF/LPF settings">
                <input class="js-editExport-syncFilters" type="checkbox">
                <span class="editExport__syncDot" aria-hidden="true"></span>
                <span>Sync Playback</span>
              </label>
            </div>
            <div class="panelVisual editExport__filterVisual">
              <canvas class="panelVisual__canvas js-editExport-filterCanvas" width="520" height="148"></canvas>
            </div>
            <div class="editExport__filterNums">
              <label class="editExport__filterField">
                <input class="js-editExport-enableHpf" type="checkbox" aria-label="Enable high-pass filter">
                <span>HPF</span>
                <span class="panelRow__field"><input class="js-editExport-hpfHz" type="number" min="10" step="10"><span class="panelRow__suffix">Hz</span></span>
              </label>
              <label class="editExport__filterField">
                <input class="js-editExport-enableLpf" type="checkbox" aria-label="Enable low-pass filter">
                <span>LPF</span>
                <span class="panelRow__field"><input class="js-editExport-lpfHz" type="number" min="10" step="10"><span class="panelRow__suffix">Hz</span></span>
              </label>
              <span class="panelRow__hint js-editExport-syncFilterHint" hidden>Synced to playback</span>
            </div>
            <div class="editExport__routeRow">
              <span class="editExport__inlineLabel">Route</span>
              <div class="editExport__segmentSlot js-editExport-channelModes"></div>
            </div>
          </section>

          <section class="panelCard editExport__card editExport__card--export">
            <div class="panelCard__head">
              <h3 class="panelCard__title">Region &amp; Export</h3>
              <div class="editExport__auditionSlot js-editExport-listenModes" title="Audition dry source or filtered export chain"></div>
            </div>

            <div class="editExport__regionZone">
              <div class="panelVisual editExport__trimVisual">
                <canvas class="panelVisual__canvas js-editExport-trimCanvas" width="420" height="46"></canvas>
              </div>
              <div class="editExport__regionMicroBar">
                <div class="editExport__rangeInline">
                  <input class="editExport__timeInput js-editExport-regionStart" type="text" inputmode="decimal" aria-label="Region start">
                  <span class="editExport__rangeSep" aria-hidden="true">–</span>
                  <input class="editExport__timeInput js-editExport-regionEnd" type="text" inputmode="decimal" aria-label="Region end">
                  <span class="editExport__timeUnit">s</span>
                  <span class="editExport__durSr js-editExport-durationHint"></span>
                </div>
                <div class="editExport__microActions">
                  <button type="button" class="editExport__microBtn js-editExport-setPlayhead" title="Set region start to playhead">In@Play</button>
                  <button type="button" class="editExport__microBtn js-editExport-importAnalyzer" title="Match current analyzer zoom window">View</button>
                  <button type="button" class="editExport__microBtn js-editExport-selectAll" title="Select full clip">All</button>
                </div>
              </div>
            </div>

            <div class="editExport__formatSlot js-editExport-formatSlot"></div>

            <div class="editExport__outputZone">
              <div class="editExport__fileRow">
                <span class="panelRow__field editExport__filenameField">
                  <input class="js-editExport-filename" type="text" aria-label="Export filename">
                  <span class="panelRow__suffix">.wav</span>
                </span>
                <div class="editExport__destSlot js-editExport-destinations"></div>
              </div>
              <div class="editExport__ctaRow">
                <div class="editExport__statusWrap">
                  <div class="editExport__status js-editExport-status" aria-live="polite"></div>
                  <div class="editExport__specBadge js-editExport-specBadge"></div>
                </div>
                <button type="button" class="panelAction editExport__exportBtn js-editExport-export">Export WAV</button>
              </div>
            </div>
          </section>
        </div>
      </div>
    `;

    this._waveMount = root.querySelector(
      ".js-editExport-waveMount",
    ) as HTMLElement;
    this._waveBoxSelector = `${componentRootSelector} .editExport__waveBox`;
    this._regionStartInput = root.querySelector(
      ".js-editExport-regionStart",
    ) as HTMLInputElement;
    this._regionEndInput = root.querySelector(
      ".js-editExport-regionEnd",
    ) as HTMLInputElement;
    this._durationHint = root.querySelector(
      ".js-editExport-durationHint",
    ) as HTMLElement;
    this._filenameInput = root.querySelector(
      ".js-editExport-filename",
    ) as HTMLInputElement;
    this._exportButton = root.querySelector(
      ".js-editExport-export",
    ) as HTMLButtonElement;
    this._statusEl = root.querySelector(".js-editExport-status") as HTMLElement;
    this._specBadge = root.querySelector(".js-editExport-specBadge");
    this._syncFilterHint = root.querySelector(
      ".js-editExport-syncFilterHint",
    ) as HTMLElement;
    this._enableHpfInput = root.querySelector(
      ".js-editExport-enableHpf",
    ) as HTMLInputElement;
    this._hpfHzInput = root.querySelector(
      ".js-editExport-hpfHz",
    ) as HTMLInputElement;
    this._enableLpfInput = root.querySelector(
      ".js-editExport-enableLpf",
    ) as HTMLInputElement;
    this._lpfHzInput = root.querySelector(
      ".js-editExport-lpfHz",
    ) as HTMLInputElement;

    this._filenameInput.value = defaultExportFilename();
    root
      .querySelector(".js-editExport-formatSlot")
      ?.append(this._format.element);

    const trimCanvas = root.querySelector<HTMLCanvasElement>(
      ".js-editExport-trimCanvas",
    );
    if (trimCanvas) {
      this._regionTrimVisual = this._register(
        new RegionTrimVisual(trimCanvas, {
          getState: () => ({
            startSec: this._editExportSettings.regionStartSec,
            endSec: this._editExportSettings.regionEndSec,
            durationSec: this._audioBuffer.duration,
            playheadSec: this._playerService.playbackPosition,
          }),
          setRegion: (s, e) => this._editExportSettings.setRegion(s, e),
          selectAll: () => this._editExportSettings.selectAll(),
        }),
      );
    }

    const filterCanvas = root.querySelector<HTMLCanvasElement>(
      ".js-editExport-filterCanvas",
    );
    if (filterCanvas) {
      const controller: FilterResponseController = {
        getState: () => {
          const synced = this._editExportSettings.syncFiltersFromPlayer;
          return {
            enableHpf: synced
              ? this._playerSettings.enableHpf
              : this._editExportSettings.enableHpf,
            hpfFrequency: synced
              ? this._playerSettings.hpfFrequency
              : this._editExportSettings.hpfHz,
            enableLpf: synced
              ? this._playerSettings.enableLpf
              : this._editExportSettings.enableLpf,
            lpfFrequency: synced
              ? this._playerSettings.lpfFrequency
              : this._editExportSettings.lpfHz,
            maxFreqHz: Math.max(
              1000,
              Math.floor(this._audioBuffer.sampleRate / 2),
            ),
            locked: synced,
            lockLabel: "SYNCED TO PLAYBACK",
          };
        },
        setHpfFrequency: (hz: number) => {
          this._editExportSettings.hpfHz = hz;
          this._updateFilterControlsState();
        },
        setLpfFrequency: (hz: number) => {
          this._editExportSettings.lpfHz = hz;
          this._updateFilterControlsState();
        },
        toggleHpf: () => {
          this._editExportSettings.enableHpf =
            !this._editExportSettings.enableHpf;
          this._updateFilterControlsState();
        },
        toggleLpf: () => {
          this._editExportSettings.enableLpf =
            !this._editExportSettings.enableLpf;
          this._updateFilterControlsState();
        },
      };
      this._filterVisual = this._register(
        new FilterResponseVisual(filterCanvas, controller),
      );
    }
    const s = this._editExportSettings;
    const sourceChannels = this._audioBuffer.numberOfChannels;
    const channelModeOptions = isMultichannelSource(sourceChannels)
      ? [{ value: "as_is", label: channelModeLabel("as_is") }]
      : (
          [
            "as_is",
            "mono_mix",
            "mono_left",
            "mono_right",
            "fake_stereo",
          ] as const
        ).map((mode) => ({ value: mode, label: channelModeLabel(mode) }));
    this._channelSegment = this._mountSegment(
      root.querySelector(".js-editExport-channelModes") as HTMLElement,
      channelModeOptions,
      s.channelMode,
      (value) => {
        this._editExportSettings.channelMode = value as ExportChannelMode;
      },
    );
    if (isMultichannelSource(sourceChannels)) {
      const hint = document.createElement("p");
      hint.className = "panelRow__hint js-editExport-multichannelHint";
      hint.textContent = `${sourceChannels} raw channels are exported As-is; channel order and count are preserved.`;
      this._channelSegment.root.insertAdjacentElement("afterend", hint);
    }
    this._listenSegment = this._mountSegment(
      root.querySelector(".js-editExport-listenModes") as HTMLElement,
      [
        { value: "dry", label: "Dry" },
        { value: "processed", label: "Processed" },
      ],
      s.listenMode,
      (value) => {
        this._editExportSettings.listenMode = value as EditListenMode;
        void this._editListenService.onListenModeChanged();
      },
    );
    this._destinationSegment = this._mountSegment(
      root.querySelector(".js-editExport-destinations") as HTMLElement,
      [
        { value: "source_dir", label: "Source" },
        { value: "workspace_root", label: "Workspace" },
      ],
      s.destination,
      (value) => {
        this._editExportSettings.destination =
          value === "workspace_root" ? "workspace_root" : "source_dir";
      },
    );
    this._buildWaveform();
    this._wireRegionDrag();
    this._wireControls(root);
    this._syncUiFromSettings();
    this._wireSettingsEvents();
    this._updateFilterControlsState();
  }

  private _waveformSettings(): AnalyzeSettingsProps {
    const base = this._analyzeSettings.toProps();
    return {
      ...base,
      minTime: 0,
      maxTime: this._audioBuffer.duration,
      minAmplitude: this._analyzeSettings.minAmplitudeOfAudioBuffer,
      maxAmplitude: this._analyzeSettings.maxAmplitudeOfAudioBuffer,
      waveformVerticalScale: 1,
    };
  }

  /** Raw per-index labels: dynamic labels if supplied, else ch1..chN. */
  public channelLabel(index: number): string {
    const supplied = this._rawChannelLabels?.[index];
    return supplied && supplied.trim() ? supplied : `ch${index + 1}`;
  }

  /**
   * Replace raw channel labels after mount. Only existing lane tags are
   * rewritten, so canvases, the shared region overlay and scroll are kept;
   * labels outside a raw multichannel preview are ignored.
   */
  public setRawChannelLabels(labels: readonly string[] | null): void {
    this._rawChannelLabels = labels ? [...labels] : null;
    if (!this.multichannel) {
      return;
    }
    const lanes = Array.from(
      this._waveMount.querySelectorAll<HTMLElement>(".editExport__lane"),
    );
    for (const lane of lanes) {
      const index = Number(lane.dataset.channelIndex);
      if (!Number.isInteger(index) || index < 0) {
        continue;
      }
      const label = this.channelLabel(index);
      lane.dataset.channelLabel = label;
      const tag = lane.querySelector<HTMLElement>(".editExport__laneLabel");
      if (tag) {
        tag.textContent = label;
      }
    }
  }

  public get multichannel() {
    return isMultichannelSource(this._audioBuffer.numberOfChannels);
  }

  private _waveBoxSelectorFor(index: number): string {
    return `${this._waveBoxSelector}[data-channel-index="${index}"]`;
  }

  private _buildWaveform() {
    if (this.multichannel) {
      this._buildMultichannelWaveform();
      return;
    }
    const box = document.createElement("div");
    box.className = "canvasBox editExport__waveBox";
    this._waveMount.appendChild(box);

    const mono = mixDownMono(this._audioBuffer);
    new WaveFormComponent(
      this._waveBoxSelector,
      AnalyzeSettingsService.WAVEFORM_CANVAS_WIDTH,
      AnalyzeSettingsService.WAVEFORM_CANVAS_HEIGHT,
      this._waveformSettings(),
      this._audioBuffer.sampleRate,
      mono,
      0,
      1,
    );
  }

  /**
   * Raw multichannel preview: one lane per source channel index, in order, so
   * no channel is folded away before the shared region selection is applied.
   */
  private _buildMultichannelWaveform() {
    this._waveMount.classList.add("editExport__waveMount--multichannel");
    const lanes = document.createElement("div");
    lanes.className = "editExport__lanes";
    this._waveMount.appendChild(lanes);

    for (let ch = 0; ch < this._audioBuffer.numberOfChannels; ch++) {
      const lane = document.createElement("div");
      lane.className = "canvasBox editExport__waveBox editExport__lane";
      lane.dataset.channelIndex = `${ch}`;
      const label = this.channelLabel(ch);
      lane.dataset.channelLabel = label;
      lanes.appendChild(lane);
      new WaveFormComponent(
        this._waveBoxSelectorFor(ch),
        AnalyzeSettingsService.WAVEFORM_CANVAS_WIDTH,
        EditExportComponent.MULTICHANNEL_LANE_HEIGHT_PX,
        this._waveformSettings(),
        this._audioBuffer.sampleRate,
        this._audioBuffer.getChannelData(ch),
        ch,
        // Own per-lane tag below carries the raw index label; suppress the
        // canvas channel text so a lane never shows two different names.
        1,
      );
      const tag = document.createElement("span");
      tag.className = "editExport__laneLabel";
      tag.textContent = label;
      lane.appendChild(tag);
    }
  }

  private _mountSegment(
    host: HTMLElement,
    options: { value: string; label: string }[],
    initialValue: string,
    onChange: (value: string) => void,
  ): EarEqSegmentedControl {
    const segment = new EarEqSegmentedControl(options, initialValue, {
      onChange,
    });
    host.appendChild(segment.root);
    this._register({ dispose: () => segment.dispose() });
    return segment;
  }

  private _wireRegionDrag() {
    const box = (
      this.multichannel
        ? this._waveMount.querySelector(".editExport__lanes")
        : this._waveMount.querySelector(".editExport__waveBox")
    ) as HTMLElement;
    const dragLayer = document.createElement("div");
    dragLayer.className = "editExport__dragLayer";
    box.appendChild(dragLayer);

    const overlay = document.createElement("div");
    overlay.className = "figureSelectionOverlay";
    const band = document.createElement("div");
    band.className = "figureSelection__band";
    overlay.appendChild(band);
    box.appendChild(overlay);
    this._selectionOverlay = overlay;
    this._selectionBand = band;

    let dragging = false;
    let downX = 0;

    const xToTime = (clientX: number): number => {
      const rect = box.getBoundingClientRect();
      const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
      return (x / Math.max(1, rect.width)) * this._audioBuffer.duration;
    };

    const updateBand = () => {
      if (!this._selectionBand) {
        return;
      }
      const rect = box.getBoundingClientRect();
      const start = this._editExportSettings.regionStartSec;
      const end = this._editExportSettings.regionEndSec;
      const dur = this._audioBuffer.duration;
      const left = (start / dur) * rect.width;
      const width = ((end - start) / dur) * rect.width;
      this._selectionBand.style.left = `${left}px`;
      this._selectionBand.style.top = "0";
      this._selectionBand.style.width = `${Math.max(1, width)}px`;
      this._selectionBand.style.height = "100%";
    };

    const onRegionUi = () => {
      updateBand();
      this._regionStartInput.value = formatTime(
        this._editExportSettings.regionStartSec,
      );
      this._regionEndInput.value = formatTime(
        this._editExportSettings.regionEndSec,
      );
      this._updateDurationHint();
    };

    /* Pointer events can arrive far faster than the display refresh; coalesce
       region UI updates into one rAF so dragging stays at frame rate instead
       of re-laying-out on every event (setRegion also fires two events per
       move, which all funnel through the same coalesced refresh). */
    let regionUiRaf = 0;
    const scheduleRegionUi = () => {
      if (regionUiRaf) {
        return;
      }
      regionUiRaf = requestAnimationFrame(() => {
        regionUiRaf = 0;
        onRegionUi();
      });
    };
    const flushRegionUi = () => {
      if (regionUiRaf) {
        cancelAnimationFrame(regionUiRaf);
        regionUiRaf = 0;
      }
      onRegionUi();
    };

    this._addEventlistener(dragLayer, EventType.MOUSE_DOWN, (e: MouseEvent) => {
      if (e.button !== 0) {
        return;
      }
      dragging = true;
      downX = e.clientX;
      const t = xToTime(e.clientX);
      this._editExportSettings.setRegion(t, t);
      flushRegionUi();
      e.preventDefault();
    });

    const onMove = (e: MouseEvent) => {
      if (!dragging) {
        return;
      }
      const t0 = xToTime(downX);
      const t1 = xToTime(e.clientX);
      this._editExportSettings.setRegion(Math.min(t0, t1), Math.max(t0, t1));
      scheduleRegionUi();
    };

    const onUp = () => {
      if (!dragging) {
        return;
      }
      dragging = false;
      flushRegionUi();
    };

    this._addEventlistener(document, EventType.MOUSE_MOVE, onMove);
    this._addEventlistener(document, EventType.MOUSE_UP, onUp);

    for (const type of [
      EventType.EE_UPDATE_REGION_START,
      EventType.EE_UPDATE_REGION_END,
    ]) {
      this._addEventlistener(this._editExportSettings, type, scheduleRegionUi);
    }
    onRegionUi();
  }

  private _wireControls(root: HTMLElement) {
    const applyStart = () => {
      const v = parseTime(this._regionStartInput.value);
      if (v !== null) {
        this._editExportSettings.regionStartSec = v;
      }
    };
    const applyEnd = () => {
      const v = parseTime(this._regionEndInput.value);
      if (v !== null) {
        this._editExportSettings.regionEndSec = v;
      }
    };
    this._addEventlistener(
      this._regionStartInput,
      EventType.CHANGE,
      applyStart,
    );
    this._addEventlistener(this._regionEndInput, EventType.CHANGE, applyEnd);

    this._addEventlistener(
      root.querySelector(".js-editExport-setPlayhead") as HTMLButtonElement,
      EventType.CLICK,
      () => {
        const pos = this._playerService.playbackPosition;
        this._editExportSettings.setRegion(
          pos,
          this._editExportSettings.regionEndSec,
        );
      },
    );
    this._addEventlistener(
      root.querySelector(".js-editExport-selectAll") as HTMLButtonElement,
      EventType.CLICK,
      () => this._editExportSettings.selectAll(),
    );
    this._addEventlistener(
      root.querySelector(".js-editExport-importAnalyzer") as HTMLButtonElement,
      EventType.CLICK,
      () => {
        this._editExportSettings.importFromAnalyzer(
          this._analyzeSettings.minTime,
          this._analyzeSettings.maxTime,
        );
        this._setStatus("Imported selection from analyzer.");
      },
    );

    const syncFilters = root.querySelector(
      ".js-editExport-syncFilters",
    ) as HTMLInputElement;

    this._addEventlistener(this._enableHpfInput, EventType.CHANGE, () => {
      this._editExportSettings.enableHpf = this._enableHpfInput.checked;
      this._filterVisual?.draw();
    });
    this._addEventlistener(this._hpfHzInput, EventType.CHANGE, () => {
      this._editExportSettings.hpfHz = Number(this._hpfHzInput.value);
      this._filterVisual?.draw();
    });
    this._addEventlistener(this._enableLpfInput, EventType.CHANGE, () => {
      this._editExportSettings.enableLpf = this._enableLpfInput.checked;
      this._filterVisual?.draw();
    });
    this._addEventlistener(this._lpfHzInput, EventType.CHANGE, () => {
      this._editExportSettings.lpfHz = Number(this._lpfHzInput.value);
      this._filterVisual?.draw();
    });
    this._addEventlistener(syncFilters, EventType.CHANGE, () => {
      this._editExportSettings.syncFiltersFromPlayer = syncFilters.checked;
      if (syncFilters.checked) {
        this._editExportSettings.applyPlayerFilterSync(this._playerSettings);
      }
      this._updateFilterControlsState();
    });

    for (const type of [
      EventType.PS_UPDATE_ENABLE_HPF,
      EventType.PS_UPDATE_HPF_FREQUENCY,
      EventType.PS_UPDATE_ENABLE_LPF,
      EventType.PS_UPDATE_LPF_FREQUENCY,
    ]) {
      this._addEventlistener(this._playerSettings, type, () => {
        if (this._editExportSettings.syncFiltersFromPlayer) {
          this._editExportSettings.applyPlayerFilterSync(this._playerSettings);
          this._updateFilterControlsState();
        }
      });
    }

    this._addEventlistener(this._exportButton, EventType.CLICK, () => {
      void this._export();
    });
    this._addEventlistener(this._format.element, EventType.CHANGE, () => {
      this._updateSpecBadge();
    });
  }

  private _wireSettingsEvents() {
    const onRegion = () => {
      this._regionStartInput.value = formatTime(
        this._editExportSettings.regionStartSec,
      );
      this._regionEndInput.value = formatTime(
        this._editExportSettings.regionEndSec,
      );
      this._updateDurationHint();
    };
    this._addEventlistener(
      this._editExportSettings,
      EventType.EE_UPDATE_REGION_START,
      onRegion,
    );
    this._addEventlistener(
      this._editExportSettings,
      EventType.EE_UPDATE_REGION_END,
      onRegion,
    );
    this._addEventlistener(
      this._editExportSettings,
      EventType.EE_UPDATE_CHANNEL_MODE,
      (e: CustomEventInit<{ value: ExportChannelMode }>) => {
        this._channelSegment.setValue(e.detail.value, true);
        this._updateSpecBadge();
      },
    );
    this._addEventlistener(
      this._editExportSettings,
      EventType.EE_UPDATE_LISTEN_MODE,
      (e: CustomEventInit<{ value: EditListenMode }>) => {
        this._listenSegment.setValue(e.detail.value, true);
      },
    );
    this._addEventlistener(
      this._editExportSettings,
      EventType.EE_UPDATE_DESTINATION,
      (e: CustomEventInit<{ value: string }>) => {
        this._destinationSegment.setValue(e.detail.value, true);
      },
    );
  }

  private _updateFilterControlsState() {
    const synced = this._editExportSettings.syncFiltersFromPlayer;
    this._syncFilterHint.hidden = !synced;
    if (synced) {
      this._editExportSettings.applyPlayerFilterSync(this._playerSettings);
    }
    this._enableHpfInput.checked = synced
      ? this._playerSettings.enableHpf
      : this._editExportSettings.enableHpf;
    this._hpfHzInput.value = synced
      ? `${this._playerSettings.hpfFrequency}`
      : `${this._editExportSettings.hpfHz}`;
    this._enableLpfInput.checked = synced
      ? this._playerSettings.enableLpf
      : this._editExportSettings.enableLpf;
    this._lpfHzInput.value = synced
      ? `${this._playerSettings.lpfFrequency}`
      : `${this._editExportSettings.lpfHz}`;
    this._enableHpfInput.disabled = synced;
    this._hpfHzInput.disabled = synced;
    this._enableLpfInput.disabled = synced;
    this._lpfHzInput.disabled = synced;
    this._filterVisual?.draw();
  }

  private _syncUiFromSettings() {
    const s = this._editExportSettings;
    this._regionStartInput.value = formatTime(s.regionStartSec);
    this._regionEndInput.value = formatTime(s.regionEndSec);
    this._updateDurationHint();

    this._channelSegment.setValue(s.channelMode, true);
    this._listenSegment.setValue(s.listenMode, true);
    this._destinationSegment.setValue(s.destination, true);

    const syncFilters = document.querySelector(
      ".js-editExport-syncFilters",
    ) as HTMLInputElement;
    syncFilters.checked = s.syncFiltersFromPlayer;
    this._updateFilterControlsState();
  }

  private _updateDurationHint() {
    const len =
      this._editExportSettings.regionEndSec -
      this._editExportSettings.regionStartSec;
    this._durationHint.textContent = `${formatTime(len)} s`;
    this._regionTrimVisual?.draw();
    this._updateSpecBadge();
  }

  private _updateSpecBadge() {
    if (!this._specBadge) {
      return;
    }
    const fmt = this._format.value;
    const rateHz = fmt.sampleRate ?? this._audioBuffer.sampleRate;
    const khz = rateHz / 1000;
    const rateText = `${Number.isInteger(khz) ? khz : khz.toFixed(1)} kHz`;
    const depthText =
      fmt.bitDepth === "auto"
        ? this._sourceBitDepth
          ? `${this._sourceBitDepth}b`
          : "32f"
        : fmt.bitDepth === 32
          ? "32f"
          : `${fmt.bitDepth}b`;
    const mode = this._editExportSettings.channelMode;
    const chLabel =
      mode === "as_is"
        ? this._audioBuffer.numberOfChannels === 1
          ? "Mono"
          : this._audioBuffer.numberOfChannels === 2
            ? "Stereo"
            : `${this._audioBuffer.numberOfChannels}ch`
        : channelModeLabel(mode);
    const len = Math.max(
      0,
      this._editExportSettings.regionEndSec -
        this._editExportSettings.regionStartSec,
    );
    const eqTag = this._format.applyHeadphoneEq ? " · EQ" : "";
    this._specBadge.textContent = `${rateText} · ${depthText} · ${chLabel} · ${len.toFixed(2)}s${eqTag}`;
  }

  private _resolvedSettings() {
    this._editExportSettings.applyPlayerFilterSync(this._playerSettings);
    return resolveExportSettings(
      this._editExportSettings.toProps(),
      this._playerSettings,
    );
  }

  private _setBusy(busy: boolean, message?: string) {
    this._busy = busy;
    this._exportButton.disabled = busy;
    this._statusEl.textContent = message ?? "";
    this._statusEl.classList.toggle("editExport__status--busy", busy);
  }

  private _setStatus(message: string) {
    if (!this._busy) {
      this._statusEl.textContent = message;
      this._statusEl.classList.remove("editExport__status--busy");
    }
  }

  private async _export() {
    if (this._busy) {
      return;
    }
    this._setBusy(true, "Rendering export…");
    try {
      const settings = this._resolvedSettings();
      const samples = await renderExportWav(
        this._audioBuffer,
        settings,
        this._sourceBitDepth,
        this._format.value,
        chooseOverload,
        this._format.applyHeadphoneEq
          ? snapshotExportEq(this._headphoneEq)
          : undefined,
      );
      if (this._isDisposed) {
        return;
      }
      if (!samples) {
        this._setBusy(false, "Export cancelled");
        return;
      }
      const filename = sanitizeFilename(this._filenameInput.value);
      let written: WavWriteResultPayload;
      try {
        written = await this._wavWriter.write({
          filename,
          samples,
          destination: settings.destination,
        });
      } catch (err) {
        if (this._isDisposed) {
          return;
        }
        this._setBusy(false);
        this._setStatus(
          err instanceof Error
            ? `Export failed: ${err.message}`
            : "Export failed.",
        );
        return;
      }
      if (this._isDisposed) {
        return;
      }
      this._setBusy(false, `Exported ${written.path}`);
    } catch (err) {
      if (this._isDisposed) {
        return;
      }
      this._setBusy(false);
      this._setStatus(err instanceof Error ? err.message : "Export failed.");
    }
  }
}
