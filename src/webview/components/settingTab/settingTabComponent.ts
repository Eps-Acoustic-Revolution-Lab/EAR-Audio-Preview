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
import { triggerPixelMatrixRipple } from "../../utils/pixelMatrixRipple";
import {
  applyUiColorTheme,
  getActiveUiTheme,
  getUiThemeSpec,
  UI_THEMES,
  type UiColorTheme,
} from "../../utils/uiTheme";

type SettingsSectionId = "view" | "playback" | "foa" | "appearance" | "all";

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
              <button type="button" class="settingTab__navItem js-settingsNav js-settingsNav-foa" data-section="foa" hidden>
                <span class="settingTab__navIndex">03</span>
                <span class="settingTab__navLabel">Spatial FOA</span>
                <span class="settingTab__navDot js-settingsNavDot-foa" aria-hidden="true"></span>
              </button>
            </div>
            <div class="settingTab__navGroup">
              <span class="settingTab__navHeading">Interface</span>
              <button type="button" class="settingTab__navItem js-settingsNav" data-section="appearance">
                <span class="settingTab__navIndex js-settingsNavIndex-theme">03</span>
                <span class="settingTab__navLabel">Color Theme</span>
                <span class="settingTab__navDot settingTab__navDot--lit js-settingsNavDot-theme" aria-hidden="true"></span>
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
              <div class="settingTab__appearanceSection js-settingTabContent-appearance">
                <section class="panelCard">
                  <header class="panelCard__head">
                    <h3 class="panelCard__title">Color Theme</h3>
                    <span class="themePicker__activeBadge js-themeActiveBadge">OBSIDIAN MONO</span>
                  </header>
                  <div class="themePicker__stage js-themePreviewStage" aria-hidden="true">
                    <div class="themePicker__bars">${[
                      38, 62, 86, 98, 74, 52, 84, 92, 68, 44, 72, 95, 64, 48,
                      36,
                    ]
                      .map(
                        (pct) =>
                          `<span class="themePicker__bar" style="height:${pct}%"></span>`,
                      )
                      .join("")}</div>
                    <span class="themePicker__stageTag">ACTIVE SIGNAL</span>
                  </div>
                  <div class="themePicker__grid" role="radiogroup" aria-label="Color theme">${UI_THEMES.map(
                    (t) => `
                    <button
                      type="button"
                      class="themeCard js-themeCard"
                      role="radio"
                      aria-checked="false"
                      data-theme-id="${t.id}"
                    >
                      <span class="themeCard__swatches" aria-hidden="true">
                        <span class="themeCard__dot" style="background:${t.swatches[0]}"></span>
                        <span class="themeCard__dot" style="background:${t.swatches[1]}"></span>
                        <span class="themeCard__dot" style="background:${t.swatches[2]}"></span>
                      </span>
                      <span class="themeCard__meta">
                        <span class="themeCard__name">${t.label}</span>
                        <span class="themeCard__sub">${t.subtitle}</span>
                      </span>
                    </button>`,
                  ).join("")}</div>
                </section>
              </div>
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
        const stftMount = document.getElementById("stftGraphMount");
        triggerPixelMatrixRipple(stftMount, {
          direction: "outward",
          durationMs: 360,
        });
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

    const themeCards = Array.from(
      this._componentRoot.querySelectorAll<HTMLButtonElement>(".js-themeCard"),
    );
    const themeBadge = this._componentRoot.querySelector(
      ".js-themeActiveBadge",
    ) as HTMLElement | null;
    const themePreviewStage = this._componentRoot.querySelector(
      ".js-themePreviewStage",
    ) as HTMLElement | null;

    const syncThemeCards = () => {
      const current = analyzeSettingsService.uiColorTheme;
      const spec = getUiThemeSpec(current);
      if (themeBadge) {
        themeBadge.textContent = spec.label.toUpperCase();
      }
      for (const card of themeCards) {
        const active = card.dataset.themeId === current;
        card.classList.toggle("themeCard--active", active);
        card.setAttribute("aria-checked", active ? "true" : "false");
      }
    };
    syncThemeCards();

    for (const card of themeCards) {
      this._addEventlistener(card, EventType.CLICK, () => {
        const next = card.dataset.themeId as UiColorTheme | undefined;
        if (!next) {
          return;
        }
        analyzeSettingsService.uiColorTheme = next;
        if (getActiveUiTheme().id !== next) {
          applyUiColorTheme(next);
        }
        syncThemeCards();
        triggerPixelMatrixRipple(themePreviewStage, {
          direction: "outward",
          durationMs: 340,
        });
      });
    }

    this._addEventlistener(
      analyzeSettingsService,
      EventType.AS_UPDATE_UI_COLOR_THEME,
      () => {
        syncThemeCards();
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
    this._syncFooterVisibility();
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
    const themeIdx = this._componentRoot.querySelector(
      ".js-settingsNavIndex-theme",
    );
    if (themeIdx) {
      themeIdx.textContent = ps.canUseFoaMonitor ? "04" : "03";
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
    const showForStft =
      getActiveWorkspacePane() === "stft" &&
      (this._activeSection === "view" || this._activeSection === "all");
    if (showForStft) {
      footer.removeAttribute("hidden");
    } else {
      footer.setAttribute("hidden", "");
    }
  }
}
