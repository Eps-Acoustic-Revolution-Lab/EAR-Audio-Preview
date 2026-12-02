import "./analyzeSettingsComponent.css";
import Component from "../../component";
import { EventType } from "../../events";
import AnalyzeService from "../../services/analyzeService";
import AnalyzeSettingsService, {
  AnalyzeSettingsProps,
  FftBackend,
  FrequencyScale,
  WindowType,
} from "../../services/analyzeSettingsService";
import {
  formatReleaseDbPerSecLabel,
  liveReleaseDbpsMax,
  liveReleaseDbpsMin,
  liveSpectrumPeakHoldSecMax,
  liveSpectrumPeakHoldSecMin,
} from "../../utils/liveBallistics";
import {
  LiveBallisticsVisual,
  LiveSpectralVisual,
  StftEngineVisual,
} from "./analyzeSettingsVisuals";

function formatCompactNum(v: number, decimals = 3): string {
  if (!Number.isFinite(v)) {
    return "0";
  }
  const factor = Math.pow(10, decimals);
  return String(Math.round(v * factor) / factor);
}

export default class AnalyzeSettingsComponent extends Component {
  private _componentRoot: HTMLElement;
  private _analyzeService: AnalyzeService;
  private _analyzeSettingsService: AnalyzeSettingsService;

  constructor(
    componentRootSelector: string,
    analyzeService: AnalyzeService,
    analyzeSettingsService: AnalyzeSettingsService,
  ) {
    super();
    this._componentRoot = document.querySelector(componentRootSelector);
    this._analyzeService = analyzeService;
    this._analyzeSettingsService = analyzeSettingsService;

    this._componentRoot.innerHTML = `
    <div class="analyzeSetting">
      <div class="workspacePaneSection workspacePaneSection--stft">
        <section class="panelCard">
          <header class="panelCard__head">
            <h3 class="panelCard__title">Viewport &amp; Axes</h3>
            <span class="analyzeSetting__tag">TIME · WAVEFORM</span>
          </header>
          <div class="panelGrid">
            <div class="panelRow panelRow--compact">
              <span class="panelRow__label">Visible time range</span>
              <div class="panelRow__control panelRow__control--dual">
                <span class="panelRow__field"><input class="js-analyzeSetting-minTime" type="number" step="0.1"><span class="panelRow__suffix">s</span></span>
                <span class="panelRow__sep">–</span>
                <span class="panelRow__field"><input class="js-analyzeSetting-maxTime" type="number" step="0.1"><span class="panelRow__suffix">s</span></span>
              </div>
            </div>
            <div class="panelRow panelRow--compact">
              <span class="panelRow__label">Waveform amplitude</span>
              <div class="panelRow__control panelRow__control--dual">
                <span class="panelRow__field"><input class="js-analyzeSetting-minAmplitude" type="number" step="0.1"></span>
                <span class="panelRow__sep">–</span>
                <span class="panelRow__field"><input class="js-analyzeSetting-maxAmplitude" type="number" step="0.1"></span>
              </div>
            </div>
          </div>
        </section>

        <section class="panelCard">
          <header class="panelCard__head">
            <h3 class="panelCard__title">Spectrogram Engine</h3>
            <span class="analyzeSetting__tag">STFT · FILTERBANK</span>
          </header>
          <div class="panelVisual analyzeSetting__stftVisual">
            <canvas class="panelVisual__canvas js-analyzeSetting-stftVisualCanvas" width="560" height="120" aria-label="Live STFT window, resolution grid, and frequency scale preview"></canvas>
          </div>
          <div class="panelGrid">
            <div class="panelRow panelRow--inlineToggle">
              <span class="panelRow__label">Show spectrogram</span>
              <div class="panelRow__control">
                <input class="js-analyzeSetting-spectrogramVisible" type="checkbox">
              </div>
            </div>
            <div class="panelRow panelRow--inlineToggle">
              <span class="panelRow__label">High resolution</span>
              <div class="panelRow__control">
                <input class="js-analyzeSetting-highResolutionSpectrogram" type="checkbox">
              </div>
            </div>
            <div class="panelRow panelRow--compact panelRow--span2">
              <span class="panelRow__label">Window size (samples)</span>
              <div class="panelRow__control">
                <div class="earSeg js-seg-windowSize" role="group" aria-label="Window size">
                  <button type="button" class="earSeg__btn earSeg__btn--mono js-seg-windowSize-autoBtn" data-val="auto">Auto</button>
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="0">256</button>
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="1">512</button>
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="2">1k</button>
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="3">2k</button>
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="4">4k</button>
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="5">8k</button>
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="6">16k</button>
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="7">32k</button>
                </div>
                <select class="earSrSelect js-analyzeSetting-windowSize" tabindex="-1" aria-hidden="true">
                  <option value="auto" class="js-analyzeSetting-windowSize-autoOpt">Auto</option>
                  <option value="0">256</option>
                  <option value="1">512</option>
                  <option value="2">1024</option>
                  <option value="3">2048</option>
                  <option value="4">4096</option>
                  <option value="5">8192</option>
                  <option value="6">16384</option>
                  <option value="7">32768</option>
                </select>
              </div>
            </div>
            <div class="panelRow panelRow--compact panelRow--span2">
              <span class="panelRow__label">Window kernel</span>
              <div class="panelRow__control">
                <div class="earSeg js-seg-windowType" role="group" aria-label="Window type">
                  <button type="button" class="earSeg__btn" data-idx="0">Hann</button>
                  <button type="button" class="earSeg__btn" data-idx="1">Hamming</button>
                  <button type="button" class="earSeg__btn" data-idx="2">Blackman-H</button>
                  <button type="button" class="earSeg__btn" data-idx="3">Triangular</button>
                </div>
                <select class="earSrSelect js-analyzeSetting-windowType" tabindex="-1" aria-hidden="true">
                  <option value="0">Hann</option>
                  <option value="1">Hamming</option>
                  <option value="2">Blackman-Harris</option>
                  <option value="3">Triangular</option>
                </select>
              </div>
            </div>
            <div class="panelRow panelRow--compact">
              <span class="panelRow__label">FFT backend</span>
              <div class="panelRow__control">
                <div class="earSeg js-seg-fftBackend" role="group" aria-label="FFT backend">
                  <button type="button" class="earSeg__btn" data-idx="0">Ooura</button>
                  <button type="button" class="earSeg__btn" data-idx="1">Essentia</button>
                </div>
                <select class="earSrSelect js-analyzeSetting-fftBackend" tabindex="-1" aria-hidden="true">
                  <option value="0">Ooura (faster)</option>
                  <option value="1">Essentia WASM (multi-window)</option>
                </select>
              </div>
            </div>
            <div class="panelRow panelRow--compact">
              <span class="panelRow__label">Frequency scale</span>
              <div class="panelRow__control">
                <div class="earSeg js-seg-frequencyScale" role="group" aria-label="Frequency scale">
                  <button type="button" class="earSeg__btn" data-idx="0">Linear</button>
                  <button type="button" class="earSeg__btn" data-idx="1">Log</button>
                  <button type="button" class="earSeg__btn" data-idx="2">Mel</button>
                  <button type="button" class="earSeg__btn" data-idx="3">Hybrid</button>
                </div>
                <select class="earSrSelect js-analyzeSetting-frequencyScale" tabindex="-1" aria-hidden="true">
                  <option value="0">Linear</option>
                  <option value="1">Log</option>
                  <option value="2">Mel</option>
                  <option value="3">Hybrid (linear–log)</option>
                </select>
              </div>
            </div>
            <div class="panelRow panelRow--compact js-hybridRatioRow panelRow--span2">
              <span class="panelRow__label">Hybrid linear–log blend</span>
              <div class="panelRow__control panelRow__control--range">
                <input class="js-analyzeSetting-hybridRatio" type="range" min="0" max="1" step="0.05">
                <span class="panelRow__value js-analyzeSetting-hybridRatioLabel"></span>
              </div>
            </div>
            <div class="panelRow panelRow--compact js-melFilterRow">
              <span class="panelRow__label">Mel filter count</span>
              <div class="panelRow__control">
                <input class="js-analyzeSetting-melFilterNum" type="number" step="10">
              </div>
            </div>
            <div class="panelRow panelRow--compact">
              <span class="panelRow__label">Dynamic range</span>
              <div class="panelRow__control panelRow__control--dual">
                <span class="panelRow__field"><input class="js-analyzeSetting-spectrogramAmplitudeLow" type="number" step="10"><span class="panelRow__suffix">dB</span></span>
                <span class="panelRow__sep">–</span>
                <span class="panelRow__field"><input class="js-analyzeSetting-spectrogramAmplitudeHigh" type="number" step="10"><span class="panelRow__suffix">dB</span></span>
              </div>
            </div>
            <div class="panelRow panelRow--compact panelRow--span2">
              <span class="panelRow__label">Frequency range</span>
              <div class="panelRow__control panelRow__control--dual">
                <span class="panelRow__field"><input class="js-analyzeSetting-minFrequency" type="number" step="1000"><span class="panelRow__suffix">Hz</span></span>
                <span class="panelRow__sep">–</span>
                <span class="panelRow__field"><input class="js-analyzeSetting-maxFrequency" type="number" step="1000"><span class="panelRow__suffix">Hz</span></span>
              </div>
            </div>
          </div>
        </section>

        <section class="panelCard">
          <header class="panelCard__head">
            <h3 class="panelCard__title">Color Map</h3>
            <span class="analyzeSetting__tag">INTENSITY SCALE</span>
          </header>
          <div class="panelRow panelRow--stacked">
            <div class="panelRow__control analyzeSetting__colorBarStack">
              <canvas class="analyzeSetting__canvas js-analyzeSetting-spectrogramColorAxis" width="800" height="30"></canvas>
              <canvas class="analyzeSetting__canvas js-analyzeSetting-spectrogramColor" width="100" height="8"></canvas>
            </div>
          </div>
        </section>
      </div>

      <div class="workspacePaneSection workspacePaneSection--live">
        <section class="panelCard">
          <header class="panelCard__head">
            <h3 class="panelCard__title">Spectral Analysis</h3>
            <span class="analyzeSetting__tag">LIVE ENGINE</span>
          </header>
          <div class="panelVisual analyzeSetting__liveVisual">
            <canvas class="panelVisual__canvas js-analyzeSetting-liveSpectralCanvas" width="520" height="76" aria-label="Live spectrum bin density and tilt slope preview"></canvas>
          </div>
          <div class="panelGrid">
            <div class="panelRow panelRow--compact">
              <span class="panelRow__label">Spectrum mode</span>
              <div class="panelRow__control">
                <div class="earSeg js-seg-liveSpectrumMode" role="group" aria-label="Spectrum mode">
                  <button type="button" class="earSeg__btn" data-val="fft">FFT</button>
                  <button type="button" class="earSeg__btn" data-val="cqt">CQT</button>
                </div>
                <select class="earSrSelect js-analyzeSetting-liveSpectrumMode" tabindex="-1" aria-hidden="true">
                  <option value="fft">FFT</option>
                  <option value="cqt">CQT (Constant-Q)</option>
                </select>
              </div>
            </div>
            <div class="panelRow panelRow--compact js-liveCqtRow">
              <span class="panelRow__label">CQT LF resolution</span>
              <div class="panelRow__control">
                <div class="earSeg js-seg-liveCqtLfRes" role="group" aria-label="CQT LF resolution">
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="40">40 Hz</button>
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="20">20 Hz</button>
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="10">10 Hz</button>
                </div>
                <select class="earSrSelect js-analyzeSetting-liveCqtLfRes" tabindex="-1" aria-hidden="true">
                  <option value="40">40 Hz</option>
                  <option value="20">20 Hz</option>
                  <option value="10">10 Hz</option>
                </select>
              </div>
            </div>
            <div class="panelRow panelRow--compact">
              <span class="panelRow__label">FFT size</span>
              <div class="panelRow__control">
                <div class="earSeg js-seg-liveAnalysisFftSize" role="group" aria-label="Live FFT size">
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="512">512</button>
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="1024">1k</button>
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="2048">2k</button>
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="4096">4k</button>
                </div>
                <select class="earSrSelect js-analyzeSetting-liveAnalysisFftSize" tabindex="-1" aria-hidden="true">
                  <option value="512">512</option>
                  <option value="1024">1024</option>
                  <option value="2048">2048</option>
                  <option value="4096">4096</option>
                </select>
              </div>
            </div>
            <div class="panelRow panelRow--compact">
              <span class="panelRow__label">Spectrum tilt (dB/oct)</span>
              <div class="panelRow__control">
                <div class="earSeg js-seg-liveSpectrumTilt" role="group" aria-label="Spectrum tilt">
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="0">Flat</button>
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="1.5">1.5</button>
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="3">3</button>
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="4.5">4.5</button>
                  <button type="button" class="earSeg__btn earSeg__btn--mono" data-val="6">6</button>
                </div>
                <select class="earSrSelect js-analyzeSetting-liveSpectrumTilt" tabindex="-1" aria-hidden="true">
                  <option value="0">Off</option>
                  <option value="1.5">Roll 1.5 dB/oct</option>
                  <option value="3">Roll 3 dB/oct</option>
                  <option value="4.5">Roll 4.5 dB/oct</option>
                  <option value="6">Roll 6 dB/oct</option>
                </select>
              </div>
            </div>
          </div>
        </section>

        <section class="panelCard">
          <header class="panelCard__head">
            <h3 class="panelCard__title">Sound Field</h3>
            <span class="analyzeSetting__tag">GONIOMETER</span>
          </header>
          <div class="panelGrid">
            <div class="panelRow panelRow--compact panelRow--span2">
              <span class="panelRow__label">Mode</span>
              <div class="panelRow__control">
                <div class="earSeg js-seg-liveSoundFieldMode" role="group" aria-label="Sound field mode">
                  <button type="button" class="earSeg__btn" data-val="polarSample">Polar Sample</button>
                  <button type="button" class="earSeg__btn" data-val="polarLevel">Polar Level</button>
                  <button type="button" class="earSeg__btn" data-val="lissajous">Lissajous</button>
                </div>
                <select class="earSrSelect js-analyzeSetting-liveSoundFieldMode" tabindex="-1" aria-hidden="true">
                  <option value="polarSample">Polar Sample</option>
                  <option value="polarLevel">Polar Level</option>
                  <option value="lissajous">Lissajous</option>
                </select>
              </div>
            </div>
            <div class="panelRow panelRow--compact js-polarLevelGateRow">
              <span class="panelRow__label">Polar level gate</span>
              <div class="panelRow__control panelRow__control--range">
                <input class="js-analyzeSetting-livePolarLevelGatePct" type="range" min="0" max="100" step="1">
                <span class="panelRow__value js-analyzeSetting-livePolarLevelGatePctLabel"></span>
              </div>
            </div>
            <div class="panelRow panelRow--compact js-polarSampleGammaRow">
              <span class="panelRow__label">Sample radius γ</span>
              <div class="panelRow__control panelRow__control--range">
                <input class="js-analyzeSetting-livePolarSampleRadiusGamma" type="range" min="0.5" max="2" step="0.05">
                <span class="panelRow__value js-analyzeSetting-livePolarSampleRadiusGammaLabel"></span>
              </div>
            </div>
            <div class="panelRow panelRow--compact panelRow--span2 js-polarSampleBrightRow">
              <span class="panelRow__label">Fill brightness</span>
              <div class="panelRow__control panelRow__control--range">
                <input class="js-analyzeSetting-livePolarSampleFillBrightnessPct" type="range" min="0" max="50" step="1">
                <span class="panelRow__value js-analyzeSetting-livePolarSampleFillBrightnessPctLabel"></span>
              </div>
            </div>
          </div>
        </section>

        <section class="panelCard">
          <header class="panelCard__head">
            <h3 class="panelCard__title">Ballistics &amp; Dynamics</h3>
            <span class="analyzeSetting__tag">DECAY · HOLD</span>
          </header>
          <div class="panelVisual analyzeSetting__ballisticsVisual">
            <canvas class="panelVisual__canvas js-analyzeSetting-ballisticsCanvas" width="520" height="74" aria-label="Peak hold and release decay curve preview"></canvas>
          </div>
          <div class="panelGrid">
            <div class="panelRow panelRow--compact">
              <span class="panelRow__label">Sound field release</span>
              <div class="panelRow__control panelRow__control--range">
                <input class="js-analyzeSetting-livePolarFieldReleaseDbPerSec" type="range" min="${liveReleaseDbpsMin}" max="${liveReleaseDbpsMax}" step="0.5">
                <span class="panelRow__value js-analyzeSetting-livePolarFieldReleaseDbPerSecLabel"></span>
              </div>
            </div>
            <div class="panelRow panelRow--compact">
              <span class="panelRow__label">Spectrum release</span>
              <div class="panelRow__control panelRow__control--range">
                <input class="js-analyzeSetting-liveSpectrumReleaseDbPerSec" type="range" min="${liveReleaseDbpsMin}" max="${liveReleaseDbpsMax}" step="0.5">
                <span class="panelRow__value js-analyzeSetting-liveSpectrumReleaseDbPerSecLabel"></span>
              </div>
            </div>
            <div class="panelRow panelRow--compact">
              <span class="panelRow__label">Peak hold</span>
              <div class="panelRow__control panelRow__control--range">
                <input class="js-analyzeSetting-liveSpectrumPeakHoldSec" type="range" min="${liveSpectrumPeakHoldSecMin}" max="${liveSpectrumPeakHoldSecMax}" step="0.05">
                <span class="panelRow__value js-analyzeSetting-liveSpectrumPeakHoldSecLabel"></span>
              </div>
            </div>
            <div class="panelRow panelRow--compact">
              <span class="panelRow__label">Level meter release</span>
              <div class="panelRow__control panelRow__control--range">
                <input class="js-analyzeSetting-liveLevelMeterReleaseDbPerSec" type="range" min="${liveReleaseDbpsMin}" max="${liveReleaseDbpsMax}" step="0.5">
                <span class="panelRow__value js-analyzeSetting-liveLevelMeterReleaseDbPerSecLabel"></span>
              </div>
            </div>
          </div>
        </section>
      </div>

      <div class="workspacePaneSection workspacePaneSection--edit">
        <section class="panelCard">
          <header class="panelCard__head">
            <h3 class="panelCard__title">Edit &amp; Export</h3>
            <span class="analyzeSetting__tag">WORKSPACE PANE</span>
          </header>
          <p class="panelRow__hint workspacePaneSection__editHint">Region selection, channel conversion, filters, and WAV export are configured directly in the <strong>Edit &amp; Export</strong> workspace tab. Use the left rail for global Filters &amp; Safety or Monitor Bands.</p>
        </section>
      </div>

      <div class="workspacePaneSection workspacePaneSection--loudness">
        <section class="panelCard">
          <header class="panelCard__head">
            <h3 class="panelCard__title">Loudness</h3>
            <span class="analyzeSetting__tag">ITU-R BS.1770</span>
          </header>
          <p class="panelRow__hint">Loudness analysis uses calibrated ITU-R BS.1770 / EBU R128 metering with no view-specific overrides. Use the left rail for global Filters &amp; Safety or Monitor Bands.</p>
        </section>
      </div>
    </div>
    `;

    this.initAnalyzerSettingUI();
  }

  private initAnalyzerSettingUI() {
    const settings = this._analyzeSettingsService;

    // NOTE: the waveform is always rendered (webview forces waveformVisible
    // to true at startup and no renderer reads the flag), so the former
    // "Visible" toggle was dead UI and has been removed.

    // init spectrogram visible checkbox
    const spectrogramVisible = <HTMLInputElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-spectrogramVisible")
    );
    spectrogramVisible.checked = settings.spectrogramVisible;
    this._addEventlistener(spectrogramVisible, EventType.CHANGE, () => {
      settings.spectrogramVisible = spectrogramVisible.checked;
    });
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_SPECTROGRAM_VISIBLE,
      (e: CustomEventInit) => {
        spectrogramVisible.checked = e.detail.value;
      },
    );

    const highResolutionSpectrogram = <HTMLInputElement>(
      this._componentRoot.querySelector(
        ".js-analyzeSetting-highResolutionSpectrogram",
      )
    );
    highResolutionSpectrogram.checked = settings.highResolutionSpectrogram;
    this._addEventlistener(highResolutionSpectrogram, EventType.CHANGE, () => {
      settings.highResolutionSpectrogram = highResolutionSpectrogram.checked;
    });
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_HIGH_RESOLUTION_SPECTROGRAM,
      (e: CustomEventInit) => {
        highResolutionSpectrogram.checked = e.detail.value;
      },
    );

    // init fft window size index select
    const windowSizeSelect = <HTMLSelectElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-windowSize")
    );
    const syncWindowSizeSelectUi = () => {
      const opt = windowSizeSelect.querySelector<HTMLOptionElement>(
        ".js-analyzeSetting-windowSize-autoOpt",
      );
      if (opt) {
        opt.textContent = settings.fftWindowAuto
          ? `Auto (${settings.inferredAutoWindowSamples})`
          : "Auto";
      }
      if (settings.fftWindowAuto) {
        windowSizeSelect.value = "auto";
      } else {
        windowSizeSelect.value = String(settings.windowSizeIndex);
      }
    };
    syncWindowSizeSelectUi();
    this._addEventlistener(windowSizeSelect, EventType.CHANGE, () => {
      const v = windowSizeSelect.value;
      if (v === "auto") {
        settings.fftWindowAuto = true;
      } else {
        settings.fftWindowAuto = false;
        settings.windowSizeIndex = Number(v);
      }
      syncWindowSizeSelectUi();
    });
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_WINDOW_SIZE_INDEX,
      () => {
        syncWindowSizeSelectUi();
      },
    );
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_FFT_WINDOW_AUTO,
      () => {
        syncWindowSizeSelectUi();
      },
    );
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_HIGH_RESOLUTION_SPECTROGRAM,
      () => {
        syncWindowSizeSelectUi();
      },
    );
    this._addEventlistener(settings, EventType.AS_UPDATE_MIN_TIME, () => {
      syncWindowSizeSelectUi();
    });
    this._addEventlistener(settings, EventType.AS_UPDATE_MAX_TIME, () => {
      syncWindowSizeSelectUi();
    });

    // init window type select
    const windowTypeSelect = <HTMLSelectElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-windowType")
    );
    windowTypeSelect.selectedIndex = settings.windowType;
    this._addEventlistener(windowTypeSelect, EventType.CHANGE, () => {
      settings.windowType = Number(
        windowTypeSelect.selectedIndex,
      ) as WindowType;
    });
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_WINDOW_TYPE,
      (e: CustomEventInit) => {
        windowTypeSelect.selectedIndex = e.detail.value;
      },
    );

    // init fft backend select
    const fftBackendSelect = <HTMLSelectElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-fftBackend")
    );
    fftBackendSelect.selectedIndex = settings.fftBackend;
    this._addEventlistener(fftBackendSelect, EventType.CHANGE, () => {
      settings.fftBackend = Number(
        fftBackendSelect.selectedIndex,
      ) as FftBackend;
    });
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_FFT_BACKEND,
      (e: CustomEventInit) => {
        fftBackendSelect.selectedIndex = e.detail.value;
      },
    );

    // init frequency scale select
    const frequencyScaleSelect = <HTMLSelectElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-frequencyScale")
    );
    frequencyScaleSelect.selectedIndex = settings.frequencyScale;
    this._addEventlistener(frequencyScaleSelect, EventType.CHANGE, () => {
      settings.frequencyScale = Number(frequencyScaleSelect.selectedIndex);
    });
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_FREQUENCY_SCALE,
      (e: CustomEventInit) => {
        frequencyScaleSelect.selectedIndex = e.detail.value;
        syncHybridRatioUi();
      },
    );

    // hybrid blend ratio (visible only when Frequency scale = Hybrid)
    const hybridRatioRow = <HTMLElement>(
      this._componentRoot.querySelector(".js-hybridRatioRow")
    );
    const hybridRatioInput = <HTMLInputElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-hybridRatio")
    );
    const hybridRatioLabel = <HTMLElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-hybridRatioLabel")
    );
    const syncHybridRatioUi = () => {
      const isHybrid = settings.frequencyScale === FrequencyScale.Hybrid;
      hybridRatioRow.hidden = !isHybrid;
      hybridRatioInput.value = `${settings.frequencyScaleHybridRatio}`;
      hybridRatioLabel.textContent =
        settings.frequencyScaleHybridRatio.toFixed(2);
    };
    this._addEventlistener(hybridRatioInput, EventType.INPUT, () => {
      settings.frequencyScaleHybridRatio = Number(hybridRatioInput.value);
    });
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_FREQUENCY_SCALE_HYBRID_RATIO,
      () => {
        syncHybridRatioUi();
      },
    );
    syncHybridRatioUi();

    // init mel filter num input
    const melFilterNumInput = <HTMLInputElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-melFilterNum")
    );
    melFilterNumInput.value = `${settings.melFilterNum}`;
    this._addEventlistener(melFilterNumInput, EventType.CHANGE, () => {
      settings.melFilterNum = Number(melFilterNumInput.value);
    });
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_MEL_FILTER_NUM,
      (e: CustomEventInit) => {
        melFilterNumInput.value = `${e.detail.value}`;
      },
    );

    // init frequency range input
    const minFreqInput = <HTMLInputElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-minFrequency")
    );
    minFreqInput.value = `${settings.minFrequency}`;
    this._addEventlistener(minFreqInput, EventType.CHANGE, () => {
      settings.minFrequency = Number(minFreqInput.value);
    });
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_MIN_FREQUENCY,
      (e: CustomEventInit) => {
        minFreqInput.value = `${e.detail.value}`;
      },
    );

    const maxFreqInput = <HTMLInputElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-maxFrequency")
    );
    maxFreqInput.value = `${settings.maxFrequency}`;
    this._addEventlistener(maxFreqInput, EventType.CHANGE, () => {
      settings.maxFrequency = Number(maxFreqInput.value);
    });
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_MAX_FREQUENCY,
      (e: CustomEventInit) => {
        maxFreqInput.value = `${e.detail.value}`;
      },
    );

    // init time range input (formatted compactly to avoid overflowing dual inputs)
    const minTimeInput = <HTMLInputElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-minTime")
    );
    minTimeInput.value = formatCompactNum(settings.minTime);
    this._addEventlistener(minTimeInput, EventType.CHANGE, () => {
      settings.minTime = Number(minTimeInput.value);
    });
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_MIN_TIME,
      (e: CustomEventInit) => {
        minTimeInput.value = formatCompactNum(Number(e.detail.value));
      },
    );

    const maxTimeInput = <HTMLInputElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-maxTime")
    );
    maxTimeInput.value = formatCompactNum(settings.maxTime);
    this._addEventlistener(maxTimeInput, EventType.CHANGE, () => {
      settings.maxTime = Number(maxTimeInput.value);
    });
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_MAX_TIME,
      (e: CustomEventInit) => {
        maxTimeInput.value = formatCompactNum(Number(e.detail.value));
      },
    );

    // init amplitude range input (formatted compactly to prevent IEEE-754 truncation)
    const minAmplitudeInput = <HTMLInputElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-minAmplitude")
    );
    minAmplitudeInput.value = formatCompactNum(settings.minAmplitude);
    this._addEventlistener(minAmplitudeInput, EventType.CHANGE, () => {
      settings.minAmplitude = Number(minAmplitudeInput.value);
    });
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_MIN_AMPLITUDE,
      (e: CustomEventInit) => {
        minAmplitudeInput.value = formatCompactNum(Number(e.detail.value));
      },
    );

    const maxAmplitudeInput = <HTMLInputElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-maxAmplitude")
    );
    maxAmplitudeInput.value = formatCompactNum(settings.maxAmplitude);
    this._addEventlistener(maxAmplitudeInput, EventType.CHANGE, () => {
      settings.maxAmplitude = Number(maxAmplitudeInput.value);
    });
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_MAX_AMPLITUDE,
      (e: CustomEventInit) => {
        maxAmplitudeInput.value = formatCompactNum(Number(e.detail.value));
      },
    );

    // init spectrogram amplitude low input
    // (live meters controls appended after spectrogram block, see bottom of method)
    const spectrogramAmplitudeLowInput = <HTMLInputElement>(
      this._componentRoot.querySelector(
        ".js-analyzeSetting-spectrogramAmplitudeLow",
      )
    );
    spectrogramAmplitudeLowInput.value = `${settings.spectrogramAmplitudeLow}`;
    this.updateColorBar(settings.toProps());
    this._addEventlistener(
      spectrogramAmplitudeLowInput,
      EventType.CHANGE,
      () => {
        settings.spectrogramAmplitudeLow = Number(
          spectrogramAmplitudeLowInput.value,
        );
      },
    );
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_SPECTROGRAM_AMPLITUDE_LOW,
      (e: CustomEventInit) => {
        spectrogramAmplitudeLowInput.value = `${e.detail.value}`;
        this.updateColorBar(settings.toProps());
      },
    );

    // init spectrogram amplitude high input
    const spectrogramAmplitudeHighInput = <HTMLInputElement>(
      this._componentRoot.querySelector(
        ".js-analyzeSetting-spectrogramAmplitudeHigh",
      )
    );
    spectrogramAmplitudeHighInput.value = `${settings.spectrogramAmplitudeHigh}`;
    this._addEventlistener(
      spectrogramAmplitudeHighInput,
      EventType.CHANGE,
      () => {
        settings.spectrogramAmplitudeHigh = Number(
          spectrogramAmplitudeHighInput.value,
        );
      },
    );
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_SPECTROGRAM_AMPLITUDE_HIGH,
      (e: CustomEventInit) => {
        spectrogramAmplitudeHighInput.value = `${e.detail.value}`;
        this.updateColorBar(settings.toProps());
      },
    );

    const liveAnalysisFftSizeSelect = <HTMLSelectElement>(
      this._componentRoot.querySelector(
        ".js-analyzeSetting-liveAnalysisFftSize",
      )
    );
    liveAnalysisFftSizeSelect.value = String(settings.liveAnalysisFftSize);
    this._addEventlistener(liveAnalysisFftSizeSelect, EventType.CHANGE, () => {
      settings.liveAnalysisFftSize = Number(liveAnalysisFftSizeSelect.value) as
        | 512
        | 1024
        | 2048
        | 4096;
    });
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_LIVE_ANALYSIS_FFT_SIZE,
      (e: CustomEventInit) => {
        liveAnalysisFftSizeSelect.value = String(e.detail.value);
      },
    );

    const wirePctSlider = (
      inputSel: string,
      labelSel: string,
      getVal: () => number,
      setVal: (n: number) => void,
      eventType: string,
      format: (v: number) => string = (v) => String(v),
    ) => {
      const input = this._componentRoot.querySelector(
        inputSel,
      ) as HTMLInputElement;
      const label = this._componentRoot.querySelector(labelSel) as HTMLElement;
      const sync = () => {
        label.textContent = format(getVal());
      };
      input.value = String(getVal());
      sync();
      this._addEventlistener(input, EventType.INPUT, () => {
        setVal(Number(input.value));
        sync();
      });
      this._addEventlistener(
        settings,
        eventType,
        (e: CustomEventInit<{ value: number }>) => {
          input.value = String(e.detail.value);
          label.textContent = format(e.detail.value);
        },
      );
    };

    const wireReleaseSlider = (
      inputSel: string,
      labelSel: string,
      getVal: () => number,
      setVal: (n: number) => void,
      eventType: string,
    ) => {
      const input = this._componentRoot.querySelector(
        inputSel,
      ) as HTMLInputElement;
      const label = this._componentRoot.querySelector(labelSel) as HTMLElement;
      const sync = () => {
        label.textContent = formatReleaseDbPerSecLabel(getVal());
      };
      input.value = String(getVal());
      sync();
      this._addEventlistener(input, EventType.INPUT, () => {
        setVal(Number(input.value));
        sync();
      });
      this._addEventlistener(
        settings,
        eventType,
        (e: CustomEventInit<{ value: number }>) => {
          input.value = String(e.detail.value);
          label.textContent = formatReleaseDbPerSecLabel(e.detail.value);
        },
      );
    };

    wirePctSlider(
      ".js-analyzeSetting-livePolarLevelGatePct",
      ".js-analyzeSetting-livePolarLevelGatePctLabel",
      () => settings.livePolarLevelGatePct,
      (n) => {
        settings.livePolarLevelGatePct = n;
      },
      EventType.AS_UPDATE_LIVE_POLAR_LEVEL_GATE,
      (v) => `${v}%`,
    );
    wirePctSlider(
      ".js-analyzeSetting-livePolarSampleRadiusGamma",
      ".js-analyzeSetting-livePolarSampleRadiusGammaLabel",
      () => settings.livePolarSampleRadiusGamma,
      (n) => {
        settings.livePolarSampleRadiusGamma = n;
      },
      EventType.AS_UPDATE_LIVE_POLAR_SAMPLE_RADIUS_GAMMA,
      (v) => `γ ${v.toFixed(2)}`,
    );
    wirePctSlider(
      ".js-analyzeSetting-livePolarSampleFillBrightnessPct",
      ".js-analyzeSetting-livePolarSampleFillBrightnessPctLabel",
      () => settings.livePolarSampleFillBrightnessPct,
      (n) => {
        settings.livePolarSampleFillBrightnessPct = n;
      },
      EventType.AS_UPDATE_LIVE_POLAR_SAMPLE_FILL_BRIGHTNESS,
      (v) => `+${v}%`,
    );
    wireReleaseSlider(
      ".js-analyzeSetting-livePolarFieldReleaseDbPerSec",
      ".js-analyzeSetting-livePolarFieldReleaseDbPerSecLabel",
      () => settings.livePolarFieldReleaseDbPerSec,
      (n) => {
        settings.livePolarFieldReleaseDbPerSec = n;
      },
      EventType.AS_UPDATE_LIVE_POLAR_FIELD_SMOOTHING,
    );
    wireReleaseSlider(
      ".js-analyzeSetting-liveSpectrumReleaseDbPerSec",
      ".js-analyzeSetting-liveSpectrumReleaseDbPerSecLabel",
      () => settings.liveSpectrumReleaseDbPerSec,
      (n) => {
        settings.liveSpectrumReleaseDbPerSec = n;
      },
      EventType.AS_UPDATE_LIVE_SPECTRUM_SMOOTHING,
    );
    {
      const input = <HTMLInputElement>(
        this._componentRoot.querySelector(
          ".js-analyzeSetting-liveSpectrumPeakHoldSec",
        )
      );
      const label = <HTMLSpanElement>(
        this._componentRoot.querySelector(
          ".js-analyzeSetting-liveSpectrumPeakHoldSecLabel",
        )
      );
      const fmt = (sec: number) => `${sec.toFixed(2)} s`;
      const sync = () => {
        label.textContent = fmt(settings.liveSpectrumPeakHoldSec);
      };
      input.value = String(settings.liveSpectrumPeakHoldSec);
      sync();
      this._addEventlistener(input, EventType.INPUT, () => {
        settings.liveSpectrumPeakHoldSec = Number(input.value);
        sync();
      });
      this._addEventlistener(
        settings,
        EventType.AS_UPDATE_LIVE_SPECTRUM_PEAK_HOLD,
        (e: CustomEventInit<{ value: number }>) => {
          input.value = String(e.detail.value);
          label.textContent = fmt(e.detail.value);
        },
      );
    }
    wireReleaseSlider(
      ".js-analyzeSetting-liveLevelMeterReleaseDbPerSec",
      ".js-analyzeSetting-liveLevelMeterReleaseDbPerSecLabel",
      () => settings.liveLevelMeterReleaseDbPerSec,
      (n) => {
        settings.liveLevelMeterReleaseDbPerSec = n;
      },
      EventType.AS_UPDATE_LIVE_LEVEL_METER_SMOOTHING,
    );

    const liveSoundFieldModeSelect = <HTMLSelectElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-liveSoundFieldMode")
    );
    liveSoundFieldModeSelect.value = settings.liveSoundFieldMode;
    this._addEventlistener(liveSoundFieldModeSelect, EventType.CHANGE, () => {
      settings.liveSoundFieldMode = liveSoundFieldModeSelect.value as
        | "polarSample"
        | "polarLevel"
        | "lissajous";
    });
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_LIVE_SOUND_FIELD_MODE,
      (e: CustomEventInit) => {
        liveSoundFieldModeSelect.value = String(e.detail.value);
      },
    );

    const liveSpectrumTiltSelect = <HTMLSelectElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-liveSpectrumTilt")
    );
    liveSpectrumTiltSelect.value = String(settings.liveSpectrumTiltDbPerOct);
    this._addEventlistener(liveSpectrumTiltSelect, EventType.CHANGE, () => {
      settings.liveSpectrumTiltDbPerOct = Number(
        liveSpectrumTiltSelect.value,
      ) as 0 | 1.5 | 3 | 4.5 | 6;
    });
    this._addEventlistener(
      settings,
      EventType.AS_UPDATE_LIVE_SPECTRUM_TILT,
      (e: CustomEventInit) => {
        liveSpectrumTiltSelect.value = String(e.detail.value);
      },
    );

    // Spectrum mode (FFT / CQT)
    const liveSpectrumModeSelect = <HTMLSelectElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-liveSpectrumMode")
    );
    liveSpectrumModeSelect.value = settings.liveSpectrumMode;
    this._addEventlistener(liveSpectrumModeSelect, EventType.CHANGE, () => {
      settings.liveSpectrumMode = liveSpectrumModeSelect.value as "fft" | "cqt";
    });
    this._addEventlistener(settings, EventType.AS_UPDATE_LIVE_SPECTRUM_MODE, ((
      e: CustomEvent,
    ) => {
      liveSpectrumModeSelect.value = String(e.detail.value);
    }) as EventListener);

    // CQT LF resolution
    const liveCqtLfResSelect = <HTMLSelectElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-liveCqtLfRes")
    );
    liveCqtLfResSelect.value = String(settings.liveCqtLfRes);
    this._addEventlistener(liveCqtLfResSelect, EventType.CHANGE, () => {
      settings.liveCqtLfRes = Number(liveCqtLfResSelect.value) as 40 | 20 | 10;
    });
    this._addEventlistener(settings, EventType.AS_UPDATE_LIVE_CQT_LF_RES, ((
      e: CustomEvent,
    ) => {
      liveCqtLfResSelect.value = String(e.detail.value);
    }) as EventListener);

    this._initSegmentedMirrors(settings);
    this._initVisualCanvases(settings);
  }

  /**
   * Wire visual segmented strips bidirectionally to their sr-only <select>
   * counterparts so dropdown walls are eliminated while all existing tests and
   * scripts targeting .js-analyzeSetting-* selects stay 100% compatible.
   */
  private _initSegmentedMirrors(settings: AnalyzeSettingsService): void {
    const bindByValue = (
      segSel: string,
      selectSel: string,
      events: string[],
      extraSync?: () => void,
    ) => {
      const seg = this._componentRoot.querySelector(segSel);
      const sel = this._componentRoot.querySelector(
        selectSel,
      ) as HTMLSelectElement | null;
      if (!seg || !sel) {
        return;
      }
      const buttons = Array.from(
        seg.querySelectorAll<HTMLButtonElement>(".earSeg__btn"),
      );
      const sync = () => {
        const cur = sel.value;
        for (const btn of buttons) {
          const active = btn.dataset.val === cur;
          btn.classList.toggle("earSeg__btn--active", active);
          btn.setAttribute("aria-pressed", active ? "true" : "false");
        }
        extraSync?.();
      };
      for (const btn of buttons) {
        this._addEventlistener(btn, EventType.CLICK, () => {
          if (btn.dataset.val === undefined) {
            return;
          }
          sel.value = btn.dataset.val;
          sel.dispatchEvent(new Event(EventType.CHANGE));
          sync();
        });
      }
      this._addEventlistener(sel, EventType.CHANGE, sync);
      for (const evt of events) {
        this._addEventlistener(settings, evt, sync);
      }
      sync();
    };

    const bindByIndex = (
      segSel: string,
      selectSel: string,
      events: string[],
      extraSync?: () => void,
    ) => {
      const seg = this._componentRoot.querySelector(segSel);
      const sel = this._componentRoot.querySelector(
        selectSel,
      ) as HTMLSelectElement | null;
      if (!seg || !sel) {
        return;
      }
      const buttons = Array.from(
        seg.querySelectorAll<HTMLButtonElement>(".earSeg__btn"),
      );
      const sync = () => {
        const cur = sel.selectedIndex;
        for (const btn of buttons) {
          const active = Number(btn.dataset.idx) === cur;
          btn.classList.toggle("earSeg__btn--active", active);
          btn.setAttribute("aria-pressed", active ? "true" : "false");
        }
        extraSync?.();
      };
      for (const btn of buttons) {
        this._addEventlistener(btn, EventType.CLICK, () => {
          if (btn.dataset.idx === undefined) {
            return;
          }
          sel.selectedIndex = Number(btn.dataset.idx);
          sel.dispatchEvent(new Event(EventType.CHANGE));
          sync();
        });
      }
      this._addEventlistener(sel, EventType.CHANGE, sync);
      for (const evt of events) {
        this._addEventlistener(settings, evt, sync);
      }
      sync();
    };

    const autoBtn = this._componentRoot.querySelector(
      ".js-seg-windowSize-autoBtn",
    );
    bindByValue(
      ".js-seg-windowSize",
      ".js-analyzeSetting-windowSize",
      [
        EventType.AS_UPDATE_WINDOW_SIZE_INDEX,
        EventType.AS_UPDATE_FFT_WINDOW_AUTO,
        EventType.AS_UPDATE_HIGH_RESOLUTION_SPECTROGRAM,
        EventType.AS_UPDATE_MIN_TIME,
        EventType.AS_UPDATE_MAX_TIME,
      ],
      () => {
        if (autoBtn) {
          autoBtn.textContent = settings.fftWindowAuto
            ? `Auto (${settings.inferredAutoWindowSamples})`
            : "Auto";
        }
      },
    );

    bindByIndex(".js-seg-windowType", ".js-analyzeSetting-windowType", [
      EventType.AS_UPDATE_WINDOW_TYPE,
    ]);
    bindByIndex(".js-seg-fftBackend", ".js-analyzeSetting-fftBackend", [
      EventType.AS_UPDATE_FFT_BACKEND,
    ]);

    const melRow =
      this._componentRoot.querySelector<HTMLElement>(".js-melFilterRow");
    bindByIndex(
      ".js-seg-frequencyScale",
      ".js-analyzeSetting-frequencyScale",
      [EventType.AS_UPDATE_FREQUENCY_SCALE],
      () => {
        if (melRow) {
          melRow.hidden = settings.frequencyScale !== FrequencyScale.Mel;
        }
      },
    );

    bindByValue(
      ".js-seg-liveAnalysisFftSize",
      ".js-analyzeSetting-liveAnalysisFftSize",
      [EventType.AS_UPDATE_LIVE_ANALYSIS_FFT_SIZE],
    );

    const cqtRow =
      this._componentRoot.querySelector<HTMLElement>(".js-liveCqtRow");
    bindByValue(
      ".js-seg-liveSpectrumMode",
      ".js-analyzeSetting-liveSpectrumMode",
      [EventType.AS_UPDATE_LIVE_SPECTRUM_MODE],
      () => {
        if (cqtRow) {
          cqtRow.hidden = settings.liveSpectrumMode !== "cqt";
        }
      },
    );
    bindByValue(".js-seg-liveCqtLfRes", ".js-analyzeSetting-liveCqtLfRes", [
      EventType.AS_UPDATE_LIVE_CQT_LF_RES,
    ]);
    bindByValue(
      ".js-seg-liveSpectrumTilt",
      ".js-analyzeSetting-liveSpectrumTilt",
      [EventType.AS_UPDATE_LIVE_SPECTRUM_TILT],
    );
    const polarGateRow = this._componentRoot.querySelector<HTMLElement>(
      ".js-polarLevelGateRow",
    );
    const polarGammaRow = this._componentRoot.querySelector<HTMLElement>(
      ".js-polarSampleGammaRow",
    );
    const polarBrightRow = this._componentRoot.querySelector<HTMLElement>(
      ".js-polarSampleBrightRow",
    );
    bindByValue(
      ".js-seg-liveSoundFieldMode",
      ".js-analyzeSetting-liveSoundFieldMode",
      [EventType.AS_UPDATE_LIVE_SOUND_FIELD_MODE],
      () => {
        const mode = settings.liveSoundFieldMode;
        if (polarGateRow) {
          polarGateRow.hidden = mode !== "polarLevel";
        }
        if (polarGammaRow) {
          polarGammaRow.hidden = mode !== "polarSample";
        }
        if (polarBrightRow) {
          polarBrightRow.hidden = mode !== "polarSample";
        }
      },
    );
  }

  private _initVisualCanvases(settings: AnalyzeSettingsService): void {
    const stftCanvas = this._componentRoot.querySelector(
      ".js-analyzeSetting-stftVisualCanvas",
    ) as HTMLCanvasElement | null;
    if (stftCanvas) {
      this._register(new StftEngineVisual(stftCanvas, settings));
    }
    const liveSpecCanvas = this._componentRoot.querySelector(
      ".js-analyzeSetting-liveSpectralCanvas",
    ) as HTMLCanvasElement | null;
    if (liveSpecCanvas) {
      this._register(new LiveSpectralVisual(liveSpecCanvas, settings));
    }
    const ballisticsCanvas = this._componentRoot.querySelector(
      ".js-analyzeSetting-ballisticsCanvas",
    ) as HTMLCanvasElement | null;
    if (ballisticsCanvas) {
      this._register(new LiveBallisticsVisual(ballisticsCanvas, settings));
    }
  }

  private updateColorBar(settings: AnalyzeSettingsProps) {
    const colorCanvas = <HTMLCanvasElement>(
      this._componentRoot.querySelector(".js-analyzeSetting-spectrogramColor")
    );
    const colorAxisCanvas = <HTMLCanvasElement>(
      this._componentRoot.querySelector(
        ".js-analyzeSetting-spectrogramColorAxis",
      )
    );
    const colorContext = colorCanvas.getContext("2d", { alpha: false });
    const colorAxisContext = colorAxisCanvas.getContext("2d", { alpha: false });
    if (!colorContext || !colorAxisContext) {
      return;
    }

    const low = settings.spectrogramAmplitudeLow;
    const high = settings.spectrogramAmplitudeHigh;
    const range = high - low;

    colorAxisContext.fillStyle = "#070808";
    colorAxisContext.fillRect(
      0,
      0,
      colorAxisCanvas.width,
      colorAxisCanvas.height,
    );
    colorAxisContext.font =
      '14px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
    colorAxisContext.fillStyle = "#a4afa9";
    colorAxisContext.textBaseline = "middle";
    const steps = 6;
    for (let i = 0; i <= steps; i++) {
      const amp = low + (i * range) / steps;
      const x = (i * colorAxisCanvas.width) / steps;
      colorAxisContext.textAlign =
        i === 0 ? "left" : i === steps ? "right" : "center";
      colorAxisContext.fillText(
        `${amp.toFixed(0)} dB`,
        i === 0 ? 4 : i === steps ? colorAxisCanvas.width - 4 : x,
        colorAxisCanvas.height / 2,
      );
    }

    for (let i = 0; i < 100; i++) {
      const amp = low + (i * range) / 100;
      const x = (i * colorCanvas.width) / 100;
      colorContext.fillStyle = this._analyzeService.getSpectrogramColor(
        amp,
        low,
        high,
      );
      colorContext.fillRect(x, 0, colorCanvas.width / 100, colorCanvas.height);
    }
  }
}
