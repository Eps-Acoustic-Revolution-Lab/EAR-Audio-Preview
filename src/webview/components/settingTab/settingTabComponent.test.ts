import { MockAudioBuffer } from "../../../__mocks__/helper";
import { AnalyzeDefault, PlayerDefault } from "../../../config";
import AnalyzeService from "../../services/analyzeService";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import PlayerSettingsService from "../../services/playerSettingsService";
import { EventType } from "../../events";
import { setActiveWorkspacePane } from "../../workspacePane";
import SettingTab from "./settingTabComponent";

describe("settingTabComponent", () => {
  let playerSettingService: PlayerSettingsService;
  let analyzeService: AnalyzeService;
  let analyzeSettingsService: AnalyzeSettingsService;
  let settingTabComponent: SettingTab;

  beforeAll(() => {
    document.body.innerHTML = '<div id="settingTab"></div>';
    document.documentElement.dataset.workspacePane = "stft";
    const audioBuffer = new MockAudioBuffer(
      44100,
      1,
      44100,
    ) as unknown as AudioBuffer;
    analyzeService = new AnalyzeService(audioBuffer);
    const analyzeDefault = {} as AnalyzeDefault;
    analyzeSettingsService = AnalyzeSettingsService.fromDefaultSetting(
      analyzeDefault,
      audioBuffer,
    );
    const playerDefault = {} as PlayerDefault;
    playerSettingService = PlayerSettingsService.fromDefaultSetting(
      playerDefault,
      audioBuffer,
    );
    settingTabComponent = new SettingTab(
      "#settingTab",
      playerSettingService,
      analyzeService,
      analyzeSettingsService,
    );
  });

  afterAll(() => {
    analyzeService.dispose();
    analyzeSettingsService.dispose();
    settingTabComponent.dispose();
  });

  test("Save button triggers spectrogram re-analyze", () => {
    const spy = jest.spyOn(analyzeService, "analyze");
    const saveBtn = document.querySelector(
      ".js-saveSpectrogram",
    ) as HTMLButtonElement;
    expect(saveBtn).toBeTruthy();
    saveBtn.click();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  test("Playback section is always visible", () => {
    const playback = document.querySelector(
      ".js-settingTabContent-player .panelGroup__title",
    ) as HTMLElement;
    expect(playback).toBeTruthy();
    expect(playback.textContent).toBe("Playback");

    setActiveWorkspacePane("loudness");
    expect(
      document.querySelector(".js-settingTabContent-player .panelGroup"),
    ).not.toBeNull();

    setActiveWorkspacePane("stft");
  });

  test("Save footer is visible only on STFT pane", () => {
    const footer = document.querySelector(
      ".js-settingTabFooter",
    ) as HTMLElement;

    setActiveWorkspacePane("stft");
    expect(footer.hasAttribute("hidden")).toBe(false);

    setActiveWorkspacePane("liveSpec");
    expect(footer.hasAttribute("hidden")).toBe(true);

    document.dispatchEvent(
      new CustomEvent(EventType.WORKSPACE_ACTIVE_PANE, {
        detail: { pane: "stft" },
      }),
    );
  });

  test("left category rail switches sections and lights status dot when filters are active", () => {
    const root = document.querySelector(".settingTab") as HTMLElement;
    const playbackNav = document.querySelector(
      '.js-settingsNav[data-section="playback"]',
    ) as HTMLButtonElement;
    const playbackDot = document.querySelector(
      ".js-settingsNavDot-playback",
    ) as HTMLElement;

    // Monitor band crossovers live inside the Transport monitoring stage now
    expect(
      document.querySelector('.js-settingsNav[data-section="crossover"]'),
    ).toBeNull();

    setActiveWorkspacePane("stft");
    expect(root.dataset.settingsSection).toBe("view");

    playbackNav.click();
    expect(root.dataset.settingsSection).toBe("playback");
    expect(playbackNav.classList.contains("settingTab__navItem--active")).toBe(
      true,
    );

    const prevHp = analyzeSettingsService.hearingProtectionEnabled;
    analyzeSettingsService.hearingProtectionEnabled = false;
    playerSettingService.enableHpf = false;
    playerSettingService.enableLpf = false;
    expect(playbackDot.classList.contains("settingTab__navDot--lit")).toBe(
      false,
    );
    playerSettingService.enableHpf = true;
    expect(playbackDot.classList.contains("settingTab__navDot--lit")).toBe(
      true,
    );
    playerSettingService.enableHpf = false;
    expect(playbackDot.classList.contains("settingTab__navDot--lit")).toBe(
      false,
    );
    analyzeSettingsService.hearingProtectionEnabled = prevHp;
  });

  test("Color Theme section switches curated studio palettes live and updates DOM theme", () => {
    const root = document.querySelector(".settingTab") as HTMLElement;
    const appearanceNav = document.querySelector(
      '.js-settingsNav[data-section="appearance"]',
    ) as HTMLButtonElement;
    expect(appearanceNav).toBeTruthy();

    appearanceNav.click();
    expect(root.dataset.settingsSection).toBe("appearance");

    const cards = document.querySelectorAll(".js-themeCard");
    expect(cards.length).toBe(5);

    const amberCard = document.querySelector(
      '.js-themeCard[data-theme-id="amber"]',
    ) as HTMLButtonElement;
    const badge = document.querySelector(".js-themeActiveBadge") as HTMLElement;
    amberCard.click();
    expect(analyzeSettingsService.uiColorTheme).toBe("amber");
    expect(document.documentElement.dataset.earTheme).toBe("amber");
    expect(amberCard.getAttribute("aria-checked")).toBe("true");
    expect(badge.textContent).toBe("WARM PHOSPHOR");

    // Restore mono default
    (
      document.querySelector(
        '.js-themeCard[data-theme-id="mono"]',
      ) as HTMLButtonElement
    ).click();
    expect(analyzeSettingsService.uiColorTheme).toBe("mono");
    expect(document.documentElement.dataset.earTheme).toBe("mono");
  });

  test("replaces legacy FFT backend toggle with read-only DSP engine status badge", () => {
    expect(document.querySelector(".js-seg-fftBackend")).toBeNull();
    expect(document.querySelector(".js-analyzeSetting-fftBackend")).toBeNull();
    const badge = document.querySelector(
      ".js-analyzeSetting-dspEngine",
    ) as HTMLElement | null;
    expect(badge).not.toBeNull();
    expect(badge?.dataset.engineMode).toBe("fallback");
    expect(badge?.textContent?.trim()).toBe("WASM / JS Fallback");

    const rustMount = document.createElement("div");
    rustMount.id = "settingTabRust";
    document.body.appendChild(rustMount);
    const rustAnalyze = Object.create(analyzeService) as AnalyzeService;
    Object.defineProperty(rustAnalyze, "rustEngineAvailable", {
      get: () => true,
    });
    const rustTab = new SettingTab(
      "#settingTabRust",
      playerSettingService,
      rustAnalyze,
      analyzeSettingsService,
    );
    try {
      const rustBadge = rustMount.querySelector(
        ".js-analyzeSetting-dspEngine",
      ) as HTMLElement | null;
      expect(rustBadge?.dataset.engineMode).toBe("rust");
      expect(rustBadge?.textContent?.trim()).toBe("Rust Native");
    } finally {
      rustTab.dispose();
      rustMount.remove();
    }
  });
});
