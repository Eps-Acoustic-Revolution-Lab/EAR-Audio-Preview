import "./settingTabComponent.css";
import Component from "../../component";
import { EventType } from "../../events";
import PlayerSettingsService from "../../services/playerSettingsService";
import PlayerSettingsComponent from "../playerSettings/playerSettingsComponent";
import AnalyzeService from "../../services/analyzeService";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import AnalyzeSettingsComponent from "../analyzeSettings/analyzeSettingsComponent";
import type { LivePlayback } from "../liveMeters/liveAnalysisInput";
import {
  getActiveWorkspacePane,
  type WorkspacePaneId,
} from "../../workspacePane";

type SettingsSectionId = "view" | "playback" | "crossover" | "foa" | "all";

const VIEW_NAV_LABELS: Record<WorkspacePaneId, string> = {
  none: "View",
  stft: "STFT",
  liveSpec: "Live Spec",
  edit: "Edit & Export",
  loudness: "Loudness",
};

export default class SettingTab extends Component {
  private _componentRoot: HTMLElement;
  private _playerSettingsService: PlayerSettingsService;
  private _analyzeSettingsService: AnalyzeSettingsService;
  private _activeSection: SettingsSectionId = "view";
  private _userPickedSection = false;

  constructor(
    coponentRootSelector: string,
    playerSettingsService: PlayerSettingsService,
    analyzeService: AnalyzeService,
    analyzeSettingsService: AnalyzeSettingsService,
    /** Playback host whose live FOA route the settings panel reports. */
    playerService?: LivePlayback,
  ) {
    super();

    this._componentRoot = document.querySelector(coponentRootSelector);
    this._playerSettingsService = playerSettingsService;
    this._analyzeSettingsService = analyzeSettingsService;

    this._componentRoot.innerHTML = `
      <div class="settingTab" data-settings-section="view">
        <div class="settingTab__workspace">
          <nav class="settingTab__nav" aria-label="Settings categories">
            <div class="settingTab__navGroup">
              <span class="settingTab__navHeading">Workspace</span>
              <button type="button" class="settingTab__navItem js-settingsNav" data-section="view">
                <span class="settingTab__navIndex">01</span>
                <span class="settingTab__navLabel js-settingsNavViewLabel">STFT</span>
                <span class="settingTab__navDot" aria-hidden="true"></span>
              </button>
            </div>
            <div class="settingTab__navGroup">
              <span class="settingTab__navHeading">Signal Chain</span>
              <button type="button" class="settingTab__navItem js-settingsNav" data-section="playback">
                <span class="settingTab__navIndex">02</span>
                <span class="settingTab__navLabel">Filters &amp; Safety</span>
                <span class="settingTab__navDot js-settingsNavDot-playback" aria-hidden="true"></span>
              </button>
              <button type="button" class="settingTab__navItem js-settingsNav" data-section="crossover">
                <span class="settingTab__navIndex">03</span>
                <span class="settingTab__navLabel">Monitor Bands</span>
                <span class="settingTab__navDot" aria-hidden="true"></span>
              </button>
              <button type="button" class="settingTab__navItem js-settingsNav js-settingsNav-foa" data-section="foa" hidden>
                <span class="settingTab__navIndex">04</span>
                <span class="settingTab__navLabel">Spatial FOA</span>
                <span class="settingTab__navDot js-settingsNavDot-foa" aria-hidden="true"></span>
              </button>
            </div>
            <div class="settingTab__navFoot">
              <button type="button" class="settingTab__navItem settingTab__navItem--all js-settingsNav" data-section="all">
                <span class="settingTab__navIndex">::</span>
                <span class="settingTab__navLabel">All Sections</span>
              </button>
            </div>
          </nav>

          <div class="settingTab__main">
            <div class="settingTab__scroll">
              <div class="settingTab__analyzeSection js-settingTabContent-analyze"></div>
              <div class="settingTab__playbackSection js-settingTabContent-player"></div>
            </div>
            <footer class="settingTab__footer js-settingTabFooter">
              <span class="settingTab__footerNote">STFT parameters apply on redraw</span>
              <button
                type="button"
                class="settingTab__saveSpectrogram panelAction panelAction--primary js-saveSpectrogram"
                title="Redraw spectrogram with current analysis settings"
              >
                Save
              </button>
            </footer>
          </div>
        </div>
      </div>
    `;

    this._register(
      new AnalyzeSettingsComponent(
        `${coponentRootSelector} .js-settingTabContent-analyze`,
        analyzeService,
        analyzeSettingsService,
      ),
    );
    this._register(
      new PlayerSettingsComponent(
        `${coponentRootSelector} .js-settingTabContent-player`,
        playerSettingsService,
        analyzeService,
        analyzeSettingsService,
        playerService,
      ),
    );

    const saveSpectrogramBtn = this._componentRoot.querySelector(
      ".js-saveSpectrogram",
    ) as HTMLButtonElement | null;
    if (saveSpectrogramBtn) {
      this._addEventlistener(saveSpectrogramBtn, EventType.CLICK, () => {
        analyzeService.analyze();
      });
    }

    const navButtons = Array.from(
      this._componentRoot.querySelectorAll<HTMLButtonElement>(
        ".js-settingsNav",
      ),
    );
    for (const btn of navButtons) {
      this._addEventlistener(btn, EventType.CLICK, () => {
        const target = btn.dataset.section as SettingsSectionId | undefined;
        if (!target) {
          return;
        }
        this._userPickedSection = true;
        this._setActiveSection(target);
      });
    }

    this._syncForActivePane(true);
    this._syncNavIndicators();

    this._addEventlistener(document, EventType.WORKSPACE_ACTIVE_PANE, () => {
      this._userPickedSection = false;
      this._syncForActivePane(true);
    });

    for (const evt of [
      EventType.PS_UPDATE_ENABLE_HPF,
      EventType.PS_UPDATE_ENABLE_LPF,
      EventType.PS_UPDATE_FOA_MONITOR,
    ]) {
      this._addEventlistener(playerSettingsService, evt, () => {
        this._syncNavIndicators();
      });
    }
    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_HEARING_PROTECTION_ENABLED,
      () => {
        this._syncNavIndicators();
      },
    );
  }

  private _setActiveSection(section: SettingsSectionId): void {
    this._activeSection = section;
    const root = this._componentRoot.querySelector(
      ".settingTab",
    ) as HTMLElement | null;
    if (root) {
      root.dataset.settingsSection = section;
    }
    const navButtons =
      this._componentRoot.querySelectorAll<HTMLButtonElement>(
        ".js-settingsNav",
      );
    for (const btn of navButtons) {
      const isActive = btn.dataset.section === section;
      btn.classList.toggle("settingTab__navItem--active", isActive);
      btn.setAttribute("aria-current", isActive ? "true" : "false");
    }
    const scroll = this._componentRoot.querySelector(
      ".settingTab__scroll",
    ) as HTMLElement | null;
    if (scroll) {
      scroll.scrollTop = 0;
    }
  }

  private _syncForActivePane(resetSection: boolean): void {
    const pane = getActiveWorkspacePane();
    const viewLabel = this._componentRoot.querySelector(
      ".js-settingsNavViewLabel",
    );
    if (viewLabel) {
      viewLabel.textContent = VIEW_NAV_LABELS[pane] ?? VIEW_NAV_LABELS.none;
    }
    this._syncFooterVisibility();

    if (resetSection && !this._userPickedSection) {
      const preferred: SettingsSectionId =
        pane === "stft" || pane === "liveSpec" ? "view" : "playback";
      this._setActiveSection(preferred);
    } else {
      this._setActiveSection(this._activeSection);
    }
  }

  private _syncNavIndicators(): void {
    const ps = this._playerSettingsService;
    const as = this._analyzeSettingsService;
    const playbackActive =
      ps.enableHpf || ps.enableLpf || as.hearingProtectionEnabled;
    const playbackDot = this._componentRoot.querySelector(
      ".js-settingsNavDot-playback",
    );
    playbackDot?.classList.toggle("settingTab__navDot--lit", playbackActive);

    const foaBtn = this._componentRoot.querySelector(
      ".js-settingsNav-foa",
    ) as HTMLElement | null;
    if (foaBtn) {
      foaBtn.hidden = !ps.canUseFoaMonitor;
    }
    const foaDot = this._componentRoot.querySelector(".js-settingsNavDot-foa");
    foaDot?.classList.toggle(
      "settingTab__navDot--lit",
      ps.canUseFoaMonitor && ps.foaMonitorSettings.mode !== "off",
    );
  }

  private _syncFooterVisibility(): void {
    const footer = this._componentRoot.querySelector(
      ".js-settingTabFooter",
    ) as HTMLElement | null;
    if (!footer) {
      return;
    }
    if (getActiveWorkspacePane() === "stft") {
      footer.removeAttribute("hidden");
    } else {
      footer.setAttribute("hidden", "");
    }
  }
}
