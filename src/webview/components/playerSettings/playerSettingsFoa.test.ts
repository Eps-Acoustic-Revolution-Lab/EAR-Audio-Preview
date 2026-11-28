import { createAudioContext } from "../../../__mocks__/helper";
import { EventType } from "../../events";
import AnalyzeService from "../../services/analyzeService";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import PlayerSettingsService from "../../services/playerSettingsService";
import PlayerSettingsComponent from "./playerSettingsComponent";
import type { FoaPlaybackRoute } from "../../types/foaMonitor";
import type { FoaEffectiveProgram } from "../../utils/foaLiveProgram";

const basePlayerDefault = () => ({
  volumeUnitDb: true,
  initialVolumeDb: 0,
  initialVolume: 1,
  enableSpacekeyPlay: true,
  enableSeekToPlay: true,
  enableHpf: false,
  hpfFrequency: PlayerSettingsService.FILTER_FREQUENCY_HPF_DEFAULT,
  enableLpf: false,
  lpfFrequency: PlayerSettingsService.FILTER_FREQUENCY_LPF_DEFAULT,
  matchFilterFrequencyToSpectrogram: false,
});

const baseAnalyzeDefault = () => ({
  waveformVisible: undefined,
  waveformVerticalScale: undefined,
  spectrogramVisible: undefined,
  spectrogramVerticalScale: undefined,
  windowSizeIndex: undefined,
  minAmplitude: undefined,
  maxAmplitude: undefined,
  minFrequency: undefined,
  maxFrequency: undefined,
  spectrogramAmplitudeRange: undefined,
  frequencyScale: undefined,
  melFilterNum: undefined,
});

/** Playback host stand-in: only the FOA surface the panel reads. */
function makeHost(
  route: FoaPlaybackRoute | null,
  effective?: FoaEffectiveProgram,
) {
  const host = Object.assign(new EventTarget(), {
    isPlaying: false,
    sampleRate: 48000,
    getAnalysers: () => null,
    foaRoute: route,
    retryFoaBinaural: jest.fn(),
  }) as EventTarget & {
    foaRoute: FoaPlaybackRoute | null;
    readonly effectiveFoaProgram?: FoaEffectiveProgram;
    retryFoaBinaural: jest.Mock;
  };
  // Mirrors PlayerService: `unavailable` is raw passthrough, not Stereo.
  Object.defineProperty(host, "effectiveFoaProgram", {
    get: (): FoaEffectiveProgram => {
      if (effective) {
        return effective;
      }
      const stage = host.foaRoute?.stage;
      if (stage === "binaural") {
        return "binaural";
      }
      if (stage === "stereo") {
        return "stereo";
      }
      return "source";
    },
  });
  return host;
}

function route(
  stage: FoaPlaybackRoute["stage"],
  mode: "off" | "stereo" | "binaural",
): FoaPlaybackRoute {
  return Object.freeze({
    stage,
    settings: Object.freeze({
      mode,
      order: "WYZX" as const,
      normalization: "SN3D" as const,
      yawDeg: 0,
      pitchDeg: 0,
    }),
    channelCount: 4,
  });
}

function mountPanel(channels: number, host = makeHost(route("source", "off"))) {
  document.body.innerHTML = '<div id="playerSettings"></div>';
  const context = createAudioContext(48000);
  const audioBuffer = context.createBuffer(channels, 4800, 48000);
  const analyzeService = new AnalyzeService(audioBuffer);
  const analyzeSettingsService = AnalyzeSettingsService.fromDefaultSetting(
    baseAnalyzeDefault() as never,
    audioBuffer,
  );
  const playerSettingsService = PlayerSettingsService.fromDefaultSetting(
    basePlayerDefault(),
    audioBuffer,
  );
  const component = new PlayerSettingsComponent(
    "#playerSettings",
    playerSettingsService,
    analyzeService,
    analyzeSettingsService,
    host as never,
  );
  const panel = document.querySelector(".js-foaMonitorPanel") as HTMLElement;
  return {
    component,
    analyzeService,
    analyzeSettingsService,
    playerSettingsService,
    host,
    panel,
  };
}

describe("playerSettings FOA panel", () => {
  test("stays hidden for mono and stereo documents", () => {
    for (const channels of [1, 2]) {
      const rig = mountPanel(channels);
      try {
        expect(rig.panel.hidden).toBe(true);
      } finally {
        rig.component.dispose();
        rig.analyzeService.dispose();
        rig.analyzeSettingsService.dispose();
      }
    }
  });

  test("appears for four channels with all three programs", () => {
    const rig = mountPanel(4);
    try {
      expect(rig.panel.hidden).toBe(false);
      const modes = [
        ...rig.panel.querySelectorAll<HTMLButtonElement>(".js-foaMonitorMode"),
      ].map((b) => b.dataset.mode);
      expect(modes).toEqual(["off", "binaural", "stereo"]);
      // Order/N3D choice is offered, but FuMa is not.
      const orders = [
        ...rig.panel.querySelectorAll<HTMLButtonElement>(".js-foaMonitorOrder"),
      ].map((b) => b.dataset.order);
      expect(orders).toEqual(["WYZX", "WXYZ"]);
      expect(rig.panel.textContent).toMatch(/FuMa is not supported/i);
      expect(rig.panel.textContent).toMatch(/not.*assumed to be ambisonic/i);
    } finally {
      rig.component.dispose();
      rig.analyzeService.dispose();
      rig.analyzeSettingsService.dispose();
    }
  });

  test("clicking a program updates the shared settings service", () => {
    const rig = mountPanel(4);
    try {
      const stereo = rig.panel.querySelector(
        '.js-foaMonitorMode[data-mode="stereo"]',
      ) as HTMLButtonElement;
      stereo.dispatchEvent(new MouseEvent(EventType.CLICK));
      expect(rig.playerSettingsService.foaMonitorSettings.mode).toBe("stereo");
      expect(stereo.classList.contains("earEqPill--active")).toBe(true);
    } finally {
      rig.component.dispose();
      rig.analyzeService.dispose();
      rig.analyzeSettingsService.dispose();
    }
  });

  test("angles are kept but disabled in Stereo", () => {
    const rig = mountPanel(4);
    try {
      rig.playerSettingsService.updateFoaMonitorSettings({
        mode: "binaural",
        yawDeg: 30,
        pitchDeg: -10,
      });
      const yaw = rig.panel.querySelector(
        ".js-foaMonitorYaw",
      ) as HTMLInputElement;
      const pitch = rig.panel.querySelector(
        ".js-foaMonitorPitch",
      ) as HTMLInputElement;
      expect(yaw.disabled).toBe(false);
      expect(yaw.value).toBe("30");

      rig.playerSettingsService.updateFoaMonitorSettings({ mode: "stereo" });
      expect(yaw.disabled).toBe(true);
      expect(pitch.disabled).toBe(true);
      // Disabled ≠ erased: the values survive for the next binaural switch.
      expect(rig.playerSettingsService.foaMonitorSettings.yawDeg).toBe(30);
      expect(rig.playerSettingsService.foaMonitorSettings.pitchDeg).toBe(-10);
      expect(yaw.value).toBe("30");
    } finally {
      rig.component.dispose();
      rig.analyzeService.dispose();
      rig.analyzeSettingsService.dispose();
    }
  });

  test("reset pose returns both angles to zero", () => {
    const rig = mountPanel(4);
    try {
      rig.playerSettingsService.updateFoaMonitorSettings({
        mode: "binaural",
        yawDeg: 55,
        pitchDeg: 20,
      });
      const reset = rig.panel.querySelector(
        ".js-foaMonitorResetPose",
      ) as HTMLButtonElement;
      reset.dispatchEvent(new MouseEvent(EventType.CLICK));
      expect(rig.playerSettingsService.foaMonitorSettings.yawDeg).toBe(0);
      expect(rig.playerSettingsService.foaMonitorSettings.pitchDeg).toBe(0);
    } finally {
      rig.component.dispose();
      rig.analyzeService.dispose();
      rig.analyzeSettingsService.dispose();
    }
  });

  test("shows requested vs effective and offers a retry after a failure", () => {
    const host = makeHost(route("source", "binaural"));
    const rig = mountPanel(4, host);
    try {
      rig.playerSettingsService.updateFoaMonitorSettings({ mode: "binaural" });
      const routeEl = rig.panel.querySelector(
        ".js-foaMonitorRoute",
      ) as HTMLElement;
      expect(routeEl.textContent).toContain("Requested Binaural");
      expect(routeEl.textContent).toContain("effective Raw 4ch");
      // Raw passthrough is not decoded, so no ambisonic axes are claimed.
      expect(routeEl.textContent).toContain("not decoded");

      host.foaRoute = route("unavailable", "binaural");
      host.dispatchEvent(new CustomEvent(EventType.PLAYER_FOA_ROUTE_CHANGED));
      expect(routeEl.textContent).toContain("Binaural unavailable");
      expect(routeEl.textContent).toContain("effective Raw 4ch");
      const retry = rig.panel.querySelector(
        ".js-foaMonitorRetry",
      ) as HTMLButtonElement;
      expect(retry.hidden).toBe(false);
      retry.dispatchEvent(new MouseEvent(EventType.CLICK));
      expect(host.retryFoaBinaural).toHaveBeenCalledTimes(1);
    } finally {
      rig.component.dispose();
      rig.analyzeService.dispose();
      rig.analyzeSettingsService.dispose();
    }
  });

  test("loading reports the program that is still audible", () => {
    const host = makeHost(route("loading", "binaural"), "stereo");
    const rig = mountPanel(4, host);
    try {
      rig.playerSettingsService.updateFoaMonitorSettings({ mode: "binaural" });
      const routeEl = rig.panel.querySelector(
        ".js-foaMonitorRoute",
      ) as HTMLElement;
      expect(routeEl.textContent).toContain("effective Stereo");
      expect(routeEl.textContent).toContain("Binaural loading");
    } finally {
      rig.component.dispose();
      rig.analyzeService.dispose();
      rig.analyzeSettingsService.dispose();
    }
  });

  test("an effective route change switches the readout without a reload", () => {
    const host = makeHost(route("source", "off"));
    const rig = mountPanel(4, host);
    try {
      rig.playerSettingsService.updateFoaMonitorSettings({ mode: "stereo" });
      const routeEl = rig.panel.querySelector(
        ".js-foaMonitorRoute",
      ) as HTMLElement;
      expect(routeEl.textContent).toContain("Raw 4ch");
      expect(routeEl.textContent).toContain("not decoded");

      host.foaRoute = route("stereo", "stereo");
      host.dispatchEvent(new CustomEvent(EventType.PLAYER_FOA_ROUTE_CHANGED));
      expect(routeEl.textContent).toContain("Effective Stereo");
      expect(routeEl.textContent).toContain("WYZX");
      expect(routeEl.textContent).not.toContain("not decoded");
    } finally {
      rig.component.dispose();
      rig.analyzeService.dispose();
      rig.analyzeSettingsService.dispose();
    }
  });
});
