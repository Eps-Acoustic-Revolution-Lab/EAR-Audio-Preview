import "./playerSettingsComponent.css";
import Component from "../../component";
import { EventType } from "../../events";
import PlayerSettingsService from "../../services/playerSettingsService";
import AnalyzeService from "../../services/analyzeService";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import {
  FOA_MONITOR_CHANNEL_COUNT,
  foaSourceAxes,
  type FoaChannelOrder,
  type FoaMonitorMode,
  type FoaMonitorSettings,
  type FoaNormalization,
} from "../../types/foaMonitor";
import type { LivePlayback } from "../liveMeters/liveAnalysisInput";
import {
  BandCrossoverVisual,
  FilterResponseVisual,
  PeakCeilingVisual,
} from "./playerSettingsVisuals";

export default class PlayerSettingsComponent extends Component {
  private _componentRoot: HTMLElement;
  private _playerSettingsService: PlayerSettingsService;
  private _analyzeService: AnalyzeService;
  private _analyzeSettingService: AnalyzeSettingsService;
  private _playerService?: LivePlayback;

  constructor(
    componentRootSelector: string,
    playerSettingsService: PlayerSettingsService,
    analyzeService: AnalyzeService,
    analyzeSettingService: AnalyzeSettingsService,
    /**
     * Playback host that publishes the effective FOA route. Optional so the
     * settings panel still works without a live engine (and so the
     * comparison/SDK hosts, which have no monitor, simply show no readout).
     */
    playerService?: LivePlayback,
  ) {
    super();
    this._componentRoot = document.querySelector(componentRootSelector);
    this._playerSettingsService = playerSettingsService;
    this._analyzeService = analyzeService;
    this._analyzeSettingService = analyzeSettingService;
    this._playerService = playerService;

    this._componentRoot.innerHTML = `
    <div class="playerSetting">
      <div class="panelGroup playerSetting__rootGroup">
        <h3 class="panelGroup__title playerSetting__srEyebrow">Playback</h3>
        <div class="playerSetting__zones">
          <div class="playerSetting__zone" data-player-zone="playback">
            <section class="panelCard">
              <header class="panelCard__head">
                <h4 class="panelCard__title">Playback Filters</h4>
                <span class="playerSetting__badge js-playerSetting-filterBadge">BYPASS</span>
              </header>
              <div class="panelVisual playerSetting__filterVisual">
                <canvas class="panelVisual__canvas js-playerSetting-filterCanvas" width="520" height="114" aria-label="Interactive high-pass and low-pass filter response"></canvas>
                <span class="panelVisual__hint">Drag cutoffs · click HPF/LPF tags</span>
              </div>
              <div class="panelGrid">
                <div class="panelRow panelRow--compact">
                  <div class="playerSetting__inlineHead">
                    <span class="panelRow__label">High-pass</span>
                    <input class="js-playerSetting-enableHpf" type="checkbox" aria-label="Enable high-pass filter">
                  </div>
                  <div class="panelRow__control">
                    <span class="panelRow__field"><input class="js-playerSetting-hpfFrequency" type="number" min="10" max="100000" step="10"><span class="panelRow__suffix">Hz</span></span>
                  </div>
                </div>
                <div class="panelRow panelRow--compact">
                  <div class="playerSetting__inlineHead">
                    <span class="panelRow__label">Low-pass</span>
                    <input class="js-playerSetting-enableLpf" type="checkbox" aria-label="Enable low-pass filter">
                  </div>
                  <div class="panelRow__control">
                    <span class="panelRow__field"><input class="js-playerSetting-lpfFrequency" type="number" min="10" max="100000" step="10"><span class="panelRow__suffix">Hz</span></span>
                  </div>
                </div>
                <div class="panelRow panelRow--inlineToggle panelRow--span2">
                  <span class="panelRow__label">Match spectrogram frequency range</span>
                  <div class="panelRow__control">
                    <input class="js-playerSetting-matchFilterFrequencyToSpectrogram" type="checkbox">
                  </div>
                </div>
              </div>
            </section>

            <section class="panelCard">
              <header class="panelCard__head">
                <h4 class="panelCard__title">Hearing Protection</h4>
                <label class="playerSetting__headerToggle">
                  <span class="playerSetting__badge js-playerSetting-hpBadge">OFF</span>
                  <input class="js-playerSetting-hearingProtectionEnabled" type="checkbox">
                </label>
              </header>
              <p class="panelCard__sub">Mutes playback when the level meter peak exceeds the ceiling threshold.</p>
              <div class="panelVisual playerSetting__peakVisual">
                <canvas class="panelVisual__canvas js-playerSetting-peakCanvas" width="520" height="62" aria-label="Interactive hearing protection peak ceiling"></canvas>
              </div>
              <div class="panelRow">
                <span class="panelRow__label">Peak limit (dBFS)</span>
                <div class="panelRow__control panelRow__control--range">
                  <input class="js-playerSetting-hearingProtectionPeakDbFs" type="range" min="${AnalyzeSettingsService.HEARING_PROTECTION_PEAK_DBFS_MIN}" max="${AnalyzeSettingsService.HEARING_PROTECTION_PEAK_DBFS_MAX}" step="0.5">
                  <span class="panelRow__value js-playerSetting-hearingProtectionPeakDbFsLabel"></span>
                </div>
              </div>
            </section>
          </div>

          <div class="playerSetting__zone" data-player-zone="crossover">
            <section class="panelCard">
              <header class="panelCard__head">
                <h4 class="panelCard__title">Monitor Band Edges</h4>
                <span class="playerSetting__badge">5 BANDS · LIVE ONLY</span>
              </header>
              <p class="panelCard__sub">Drag crossover dividers directly or enter exact frequencies (Hz) for the five live monitoring bands.</p>
              <div class="panelVisual playerSetting__bandsVisual">
                <canvas class="panelVisual__canvas js-playerSetting-bandsCanvas" width="520" height="108" aria-label="Interactive five-band crossover response"></canvas>
                <span class="panelVisual__hint">Drag crossover edges</span>
              </div>
              <div class="panelGrid panelGrid--3 playerSetting__monitorEdges">
                <div class="panelRow panelRow--compact">
                  <span class="panelRow__label">E1 · Sub Lo</span>
                  <div class="panelRow__control"><span class="panelRow__field"><input class="js-monitorBand-edge-0" type="number" min="10" step="1"><span class="panelRow__suffix">Hz</span></span></div>
                </div>
                <div class="panelRow panelRow--compact">
                  <span class="panelRow__label">E2 · Sub / Low</span>
                  <div class="panelRow__control"><span class="panelRow__field"><input class="js-monitorBand-edge-1" type="number" min="10" step="1"><span class="panelRow__suffix">Hz</span></span></div>
                </div>
                <div class="panelRow panelRow--compact">
                  <span class="panelRow__label">E3 · Low / L-Mid</span>
                  <div class="panelRow__control"><span class="panelRow__field"><input class="js-monitorBand-edge-2" type="number" min="10" step="1"><span class="panelRow__suffix">Hz</span></span></div>
                </div>
                <div class="panelRow panelRow--compact">
                  <span class="panelRow__label">E4 · L-Mid / H-Mid</span>
                  <div class="panelRow__control"><span class="panelRow__field"><input class="js-monitorBand-edge-3" type="number" min="10" step="1"><span class="panelRow__suffix">Hz</span></span></div>
                </div>
                <div class="panelRow panelRow--compact">
                  <span class="panelRow__label">E5 · H-Mid / High</span>
                  <div class="panelRow__control"><span class="panelRow__field"><input class="js-monitorBand-edge-4" type="number" min="10" step="1"><span class="panelRow__suffix">Hz</span></span></div>
                </div>
                <div class="panelRow panelRow--compact">
                  <span class="panelRow__label">E6 · High Cut</span>
                  <div class="panelRow__control"><span class="panelRow__field"><input class="js-monitorBand-edge-5" type="number" min="10" step="1"><span class="panelRow__suffix">Hz</span></span></div>
                </div>
              </div>
            </section>
          </div>

          <div class="playerSetting__zone js-foaMonitorPanel playerSetting__foa" data-player-zone="foa" hidden>
            <section class="panelCard">
              <header class="panelCard__head">
                <h4 class="panelCard__title">First-Order Ambisonics Monitor</h4>
                <span class="playerSetting__badge">4CH MANUAL</span>
              </header>
              <p class="panelCard__sub">
                Four channels are <strong>not</strong> assumed to be ambisonic — choose a
                program to listen through it. Channel order and normalization describe
                the file; FuMa is not supported (ACN/SN3D or ACN/N3D only).
              </p>
              <div class="playerSetting__foaRoute js-foaMonitorRoute" aria-live="polite"></div>
              <div class="panelGroup__items">
                <div class="panelRow">
                  <span class="panelRow__label">Program</span>
                  <div class="panelRow__control panelRow__control--segmented js-foaMonitorModeGroup" role="group" aria-label="FOA monitor program">
                    <button type="button" class="earEqPill js-foaMonitorMode" data-mode="off" title="Play the four channels unchanged">Off</button>
                    <button type="button" class="earEqPill js-foaMonitorMode" data-mode="binaural" title="Omnitone binaural render for the head pose">Binaural</button>
                    <button type="button" class="earEqPill js-foaMonitorMode" data-mode="stereo" title="Fixed decode L/R = .5W + .25X ± .25Y">Stereo</button>
                  </div>
                </div>
                <div class="panelGrid">
                  <div class="panelRow panelRow--compact">
                    <span class="panelRow__label">Channel order</span>
                    <div class="panelRow__control panelRow__control--segmented js-foaMonitorOrderGroup" role="group" aria-label="FOA channel order">
                      <button type="button" class="earEqPill js-foaMonitorOrder" data-order="WYZX" title="W, Y, Z, X (ACN order)">WYZX</button>
                      <button type="button" class="earEqPill js-foaMonitorOrder" data-order="WXYZ" title="W, X, Y, Z (FuMa-like order, SN3D/N3D scaling only)">WXYZ</button>
                    </div>
                  </div>
                  <div class="panelRow panelRow--compact">
                    <span class="panelRow__label">Normalization</span>
                    <div class="panelRow__control panelRow__control--segmented js-foaMonitorNormGroup" role="group" aria-label="FOA normalization">
                      <button type="button" class="earEqPill js-foaMonitorNorm" data-norm="SN3D" title="SN3D: direction channels scaled by 1">SN3D</button>
                      <button type="button" class="earEqPill js-foaMonitorNorm" data-norm="N3D" title="N3D: direction channels divided by √3">N3D</button>
                    </div>
                  </div>
                  <div class="panelRow panelRow--compact">
                    <span class="panelRow__label">Yaw</span>
                    <div class="panelRow__control panelRow__control--range">
                      <input class="js-foaMonitorYaw" type="range" min="-180" max="180" step="1">
                      <span class="panelRow__value js-foaMonitorYawLabel"></span>
                    </div>
                  </div>
                  <div class="panelRow panelRow--compact">
                    <span class="panelRow__label">Pitch</span>
                    <div class="panelRow__control panelRow__control--range">
                      <input class="js-foaMonitorPitch" type="range" min="-87" max="87" step="1">
                      <span class="panelRow__value js-foaMonitorPitchLabel"></span>
                    </div>
                  </div>
                </div>
                <div class="panelRow">
                  <span class="panelRow__label">Head pose</span>
                  <div class="panelRow__control">
                    <button type="button" class="earEqPill js-foaMonitorResetPose" title="Reset yaw and pitch to 0°">Reset pose</button>
                    <button type="button" class="earEqPill js-foaMonitorRetry" title="Retry the binaural renderer" hidden>Retry binaural</button>
                  </div>
                </div>
                <p class="playerSetting__muted js-foaMonitorHint">
                  Angles only affect Binaural. They are kept (and disabled) in Stereo.
                </p>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
    `;

    this.initPlayerSettingUI();
    this.initHearingProtectionUI();
    this.initMonitorBandEdgesUI();
    this.initFoaMonitorUI();

    const filterCanvas = this._componentRoot.querySelector(
      ".js-playerSetting-filterCanvas",
    ) as HTMLCanvasElement | null;
    if (filterCanvas) {
      this._register(
        new FilterResponseVisual(
          filterCanvas,
          playerSettingsService,
          analyzeSettingService,
        ),
      );
    }
    const peakCanvas = this._componentRoot.querySelector(
      ".js-playerSetting-peakCanvas",
    ) as HTMLCanvasElement | null;
    if (peakCanvas) {
      this._register(new PeakCeilingVisual(peakCanvas, analyzeSettingService));
    }
    const bandsCanvas = this._componentRoot.querySelector(
      ".js-playerSetting-bandsCanvas",
    ) as HTMLCanvasElement | null;
    if (bandsCanvas) {
      this._register(
        new BandCrossoverVisual(bandsCanvas, analyzeSettingService),
      );
    }
  }

  /**
   * Four-channel monitor controls.
   *
   * Everything here is manual and per-document: a 4-channel file keeps playing
   * its channels untouched until a program is selected, and nothing is written
   * to `PlayerDefault`. Angles are recorded in Stereo but disabled, because the
   * fixed decode has no head pose; erasing them would silently change what the
   * user hears when they switch back to Binaural.
   */
  private initFoaMonitorUI(): void {
    const settings = this._playerSettingsService;
    const panel = this._componentRoot.querySelector(
      ".js-foaMonitorPanel",
    ) as HTMLElement | null;
    if (!panel) {
      return;
    }

    const modeButtons = [
      ...panel.querySelectorAll<HTMLButtonElement>(".js-foaMonitorMode"),
    ];
    const orderButtons = [
      ...panel.querySelectorAll<HTMLButtonElement>(".js-foaMonitorOrder"),
    ];
    const normButtons = [
      ...panel.querySelectorAll<HTMLButtonElement>(".js-foaMonitorNorm"),
    ];
    const yawInput = panel.querySelector(
      ".js-foaMonitorYaw",
    ) as HTMLInputElement;
    const yawLabel = panel.querySelector(
      ".js-foaMonitorYawLabel",
    ) as HTMLElement;
    const pitchInput = panel.querySelector(
      ".js-foaMonitorPitch",
    ) as HTMLInputElement;
    const pitchLabel = panel.querySelector(
      ".js-foaMonitorPitchLabel",
    ) as HTMLElement;
    const resetPoseBtn = panel.querySelector(
      ".js-foaMonitorResetPose",
    ) as HTMLButtonElement;
    const retryBtn = panel.querySelector(
      ".js-foaMonitorRetry",
    ) as HTMLButtonElement;
    const hint = panel.querySelector(".js-foaMonitorHint") as HTMLElement;
    const routeEl = panel.querySelector(".js-foaMonitorRoute") as HTMLElement;

    const sync = (): void => {
      const s = settings.foaMonitorSettings;
      panel.hidden = !settings.canUseFoaMonitor;
      for (const btn of modeButtons) {
        btn.classList.toggle("earEqPill--active", btn.dataset.mode === s.mode);
      }
      for (const btn of orderButtons) {
        btn.classList.toggle(
          "earEqPill--active",
          btn.dataset.order === s.order,
        );
      }
      for (const btn of normButtons) {
        btn.classList.toggle(
          "earEqPill--active",
          btn.dataset.norm === s.normalization,
        );
      }

      // Angles only drive the binaural renderer. Stereo keeps the values but
      // cannot use them, so the sliders are disabled rather than hidden.
      const poseEnabled = s.mode === "binaural";
      yawInput.disabled = !poseEnabled;
      pitchInput.disabled = !poseEnabled;
      resetPoseBtn.disabled = !poseEnabled;
      yawInput.value = String(Math.round(s.yawDeg));
      pitchInput.value = String(Math.round(s.pitchDeg));
      yawLabel.textContent = `${Math.round(s.yawDeg)}°`;
      pitchLabel.textContent = `${Math.round(s.pitchDeg)}°`;
      hint.textContent = poseEnabled
        ? "Angles apply to the binaural render. Drag to look around; the pose does not affect Stereo."
        : "Angles only affect Binaural. They are kept (and disabled) in Stereo.";

      routeEl.textContent = this._foaRouteText(s);
      const route = this._playerService?.foaRoute ?? null;
      retryBtn.hidden = !(route?.stage === "unavailable");
      routeEl.classList.toggle(
        "playerSetting__foaRoute--warn",
        route?.stage === "unavailable",
      );
      const axes = foaSourceAxes(s.order);
      routeEl.dataset.axes = axes.join(" ");
    };

    const update = (partial: Partial<FoaMonitorSettings>): void => {
      settings.updateFoaMonitorSettings(partial);
      sync();
    };

    for (const btn of modeButtons) {
      this._addEventlistener(btn, EventType.CLICK, () => {
        update({ mode: btn.dataset.mode as FoaMonitorMode });
      });
    }
    for (const btn of orderButtons) {
      this._addEventlistener(btn, EventType.CLICK, () => {
        update({ order: btn.dataset.order as FoaChannelOrder });
      });
    }
    for (const btn of normButtons) {
      this._addEventlistener(btn, EventType.CLICK, () => {
        update({ normalization: btn.dataset.norm as FoaNormalization });
      });
    }
    this._addEventlistener(yawInput, EventType.INPUT, () => {
      update({ yawDeg: Number(yawInput.value) });
    });
    this._addEventlistener(pitchInput, EventType.INPUT, () => {
      update({ pitchDeg: Number(pitchInput.value) });
    });
    this._addEventlistener(resetPoseBtn, EventType.CLICK, () => {
      update({ yawDeg: 0, pitchDeg: 0 });
    });
    this._addEventlistener(retryBtn, EventType.CLICK, () => {
      this._playerService?.retryFoaBinaural?.();
      sync();
    });

    this._addEventlistener(settings, EventType.PS_UPDATE_FOA_MONITOR, () =>
      sync(),
    );
    if (this._playerService) {
      this._addEventlistener(
        this._playerService,
        EventType.PLAYER_FOA_ROUTE_CHANGED,
        () => sync(),
      );
    }

    sync();
  }

  /**
   * Requested → effective line, so a fallback is never silently hidden.
   *
   * The effective side is the program the source is actually connected to:
   * a pending binaural load reports the program that is still audible, and a
   * failure reports the raw passthrough rather than an assumed Stereo.
   */
  private _foaRouteText(settings: Readonly<FoaMonitorSettings>): string {
    const requested =
      settings.mode === "off"
        ? "Off"
        : settings.mode === "binaural"
          ? "Binaural"
          : "Stereo";
    const host = this._playerService as
      | (typeof this._playerService & {
          effectiveFoaProgram?: import("../../utils/foaLiveProgram").FoaEffectiveProgram;
        })
      | undefined;
    const route = host?.foaRoute ?? null;
    if (!route || !host?.effectiveFoaProgram) {
      return `Requested ${requested} · ${settings.order}/${settings.normalization}`;
    }

    const audible =
      host.effectiveFoaProgram === "binaural"
        ? "Binaural"
        : host.effectiveFoaProgram === "stereo"
          ? "Stereo"
          : `Raw ${FOA_MONITOR_CHANNEL_COUNT}ch`;

    const notes: string[] = [];
    if (route.stage === "loading") {
      notes.push("Binaural loading");
    } else if (route.stage === "unavailable") {
      notes.push("Binaural unavailable");
    }
    const note = notes.length > 0 ? ` (${notes.join(" · ")})` : "";
    const effective = `${audible}${note}`;

    const suffix = `${settings.order} · ${settings.normalization}`;
    const axes =
      host.effectiveFoaProgram === "source"
        ? " · not decoded"
        : ` (${foaSourceAxes(settings.order).join(" ")})`;
    if (requested === audible) {
      return `Effective ${effective} · ${suffix}${axes}`;
    }
    return `Requested ${requested} → effective ${effective} · ${suffix}${axes}`;
  }

  private initHearingProtectionUI(): void {
    const as = this._analyzeSettingService;
    const enabledInput = this._componentRoot.querySelector(
      ".js-playerSetting-hearingProtectionEnabled",
    ) as HTMLInputElement;
    const peakInput = this._componentRoot.querySelector(
      ".js-playerSetting-hearingProtectionPeakDbFs",
    ) as HTMLInputElement;
    const peakLabel = this._componentRoot.querySelector(
      ".js-playerSetting-hearingProtectionPeakDbFsLabel",
    ) as HTMLElement;

    const hpBadge = this._componentRoot.querySelector(
      ".js-playerSetting-hpBadge",
    ) as HTMLElement | null;

    const syncPeak = () => {
      const db = as.hearingProtectionPeakDbFs;
      peakLabel.textContent = db > 0 ? `+${db.toFixed(1)}` : db.toFixed(1);
      peakInput.value = String(db);
      peakInput.disabled = !enabledInput.checked;
      if (hpBadge) {
        hpBadge.textContent = enabledInput.checked ? "ACTIVE" : "OFF";
        hpBadge.classList.toggle(
          "playerSetting__badge--active",
          enabledInput.checked,
        );
      }
    };

    enabledInput.checked = as.hearingProtectionEnabled;
    syncPeak();

    this._addEventlistener(enabledInput, EventType.CHANGE, () => {
      as.hearingProtectionEnabled = enabledInput.checked;
      syncPeak();
    });
    this._addEventlistener(peakInput, EventType.INPUT, () => {
      as.hearingProtectionPeakDbFs = Number(peakInput.value);
      syncPeak();
    });
    this._addEventlistener(
      as,
      EventType.AS_UPDATE_HEARING_PROTECTION_ENABLED,
      (e: CustomEventInit<{ value: boolean }>) => {
        enabledInput.checked = e.detail.value;
        syncPeak();
      },
    );
    this._addEventlistener(
      as,
      EventType.AS_UPDATE_HEARING_PROTECTION_PEAK_DBFS,
      (e: CustomEventInit<{ value: number }>) => {
        const db = e.detail.value;
        peakInput.value = String(db);
        peakLabel.textContent = db > 0 ? `+${db.toFixed(1)}` : db.toFixed(1);
      },
    );
  }

  private initPlayerSettingUI() {
    const settings = this._playerSettingsService;
    const filterBadge = this._componentRoot.querySelector(
      ".js-playerSetting-filterBadge",
    ) as HTMLElement | null;

    const syncFilterBadge = (): void => {
      if (!filterBadge) {
        return;
      }
      const active: string[] = [];
      if (settings.enableHpf) {
        active.push("HPF");
      }
      if (settings.enableLpf) {
        active.push("LPF");
      }
      filterBadge.textContent =
        active.length > 0 ? active.join(" + ") : "BYPASS";
      filterBadge.classList.toggle(
        "playerSetting__badge--active",
        active.length > 0,
      );
    };

    // init enable high-pass filter checkbox
    const enableHpfInput = this._componentRoot.querySelector(
      ".js-playerSetting-enableHpf",
    ) as HTMLInputElement;
    enableHpfInput.checked = settings.enableHpf;
    this._addEventlistener(enableHpfInput, EventType.CHANGE, () => {
      settings.enableHpf = enableHpfInput.checked;
      syncFilterBadge();
    });
    this._addEventlistener(
      settings,
      EventType.PS_UPDATE_ENABLE_HPF,
      (e: CustomEventInit) => {
        enableHpfInput.checked = e.detail.value;
        syncFilterBadge();
      },
    );

    // init high-pass filter frequency input
    const hpfFrequencyInput = this._componentRoot.querySelector(
      ".js-playerSetting-hpfFrequency",
    ) as HTMLInputElement;
    hpfFrequencyInput.value = `${settings.hpfFrequency}`;
    this._addEventlistener(hpfFrequencyInput, EventType.CHANGE, () => {
      settings.hpfFrequency = Number(hpfFrequencyInput.value);
    });
    this._addEventlistener(
      settings,
      EventType.PS_UPDATE_HPF_FREQUENCY,
      (e: CustomEventInit) => {
        hpfFrequencyInput.value = `${e.detail.value}`;
      },
    );

    // init enable low-pass filter checkbox
    const enableLpfInput = this._componentRoot.querySelector(
      ".js-playerSetting-enableLpf",
    ) as HTMLInputElement;
    enableLpfInput.checked = settings.enableLpf;
    this._addEventlistener(enableLpfInput, EventType.CHANGE, () => {
      settings.enableLpf = enableLpfInput.checked;
      syncFilterBadge();
    });
    this._addEventlistener(
      settings,
      EventType.PS_UPDATE_ENABLE_LPF,
      (e: CustomEventInit) => {
        enableLpfInput.checked = e.detail.value;
        syncFilterBadge();
      },
    );
    syncFilterBadge();

    // init low-pass filter frequency input
    const lpfFrequencyInput = this._componentRoot.querySelector(
      ".js-playerSetting-lpfFrequency",
    ) as HTMLInputElement;
    lpfFrequencyInput.value = `${settings.lpfFrequency}`;
    this._addEventlistener(lpfFrequencyInput, EventType.CHANGE, () => {
      settings.lpfFrequency = Number(lpfFrequencyInput.value);
    });
    this._addEventlistener(
      settings,
      EventType.PS_UPDATE_LPF_FREQUENCY,
      (e: CustomEventInit) => {
        lpfFrequencyInput.value = `${e.detail.value}`;
      },
    );

    // init match filter frequency checkbox
    const matchFilterFrequencyToSpectrogramInput =
      this._componentRoot.querySelector(
        ".js-playerSetting-matchFilterFrequencyToSpectrogram",
      ) as HTMLInputElement;
    matchFilterFrequencyToSpectrogramInput.checked =
      settings.matchFilterFrequencyToSpectrogram;
    hpfFrequencyInput.readOnly = settings.matchFilterFrequencyToSpectrogram;
    lpfFrequencyInput.readOnly = settings.matchFilterFrequencyToSpectrogram;
    this._addEventlistener(
      matchFilterFrequencyToSpectrogramInput,
      EventType.CHANGE,
      () => {
        hpfFrequencyInput.readOnly =
          matchFilterFrequencyToSpectrogramInput.checked;
        lpfFrequencyInput.readOnly =
          matchFilterFrequencyToSpectrogramInput.checked;
        settings.matchFilterFrequencyToSpectrogram =
          matchFilterFrequencyToSpectrogramInput.checked;

        if (matchFilterFrequencyToSpectrogramInput.checked) {
          hpfFrequencyInput.value = `${this._analyzeSettingService.minFrequency}`;
          lpfFrequencyInput.value = `${this._analyzeSettingService.maxFrequency}`;
          settings.hpfFrequency = Number(hpfFrequencyInput.value);
          settings.lpfFrequency = Number(lpfFrequencyInput.value);
        }
      },
    );
    this._addEventlistener(
      settings,
      EventType.PS_UPDATE_MATCH_FILTER_FREQUENCY_TO_SPECTROGRAM,
      (e: CustomEventInit) => {
        const matched = Boolean(e.detail.value);
        matchFilterFrequencyToSpectrogramInput.checked = matched;
        hpfFrequencyInput.readOnly = matched;
        lpfFrequencyInput.readOnly = matched;
      },
    );

    this._addEventlistener(this._analyzeService, EventType.ANALYZE, () => {
      if (matchFilterFrequencyToSpectrogramInput.checked) {
        hpfFrequencyInput.value = `${this._analyzeSettingService.minFrequency}`;
        settings.hpfFrequency = Number(hpfFrequencyInput.value);

        lpfFrequencyInput.value = `${this._analyzeSettingService.maxFrequency}`;
        settings.lpfFrequency = Number(lpfFrequencyInput.value);
      }
    });
  }

  private initMonitorBandEdgesUI(): void {
    const as = this._analyzeSettingService;
    const inputs = [0, 1, 2, 3, 4, 5].map(
      (i) =>
        this._componentRoot.querySelector(
          `.js-monitorBand-edge-${i}`,
        ) as HTMLInputElement,
    );

    const sync = (): void => {
      const nyquist = Math.max(11, Math.floor(as.sampleRate / 2));
      const e = as.monitorBandEdgesHz;
      inputs.forEach((inp, idx) => {
        inp.min = "10";
        inp.max = String(nyquist);
        inp.step = "1";
        inp.value =
          typeof e[idx] === "number" && Number.isFinite(e[idx])
            ? String(Math.round(e[idx] * 1000) / 1000)
            : "";
      });
    };

    sync();

    const push = (): void => {
      const vals = inputs.map((inp) => Number(inp.value));
      as.monitorBandEdgesHz = vals;
      sync();
    };

    for (const inp of inputs) {
      this._addEventlistener(inp, EventType.CHANGE, push);
    }
    this._addEventlistener(as, EventType.AS_UPDATE_MONITOR_BAND_EDGES, sync);
  }
}
