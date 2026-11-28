import { createAudioContext } from "../../__mocks__/helper";
import { PlayerDefault } from "../../config";
import { EventType } from "../events";
import type { FoaMonitorSettings } from "../types/foaMonitor";
import PlayerSettingsService from "./playerSettingsService";

describe("playerSettingsService", () => {
  let audioBuffer: AudioBuffer;
  let defaultSettings: PlayerDefault;
  beforeEach(() => {
    const audioContext = createAudioContext(44100);
    audioBuffer = audioContext.createBuffer(2, 44100, 44100);
    defaultSettings = {
      volumeUnitDb: undefined,
      initialVolumeDb: undefined,
      initialVolume: undefined,
      enableSpacekeyPlay: true,
      enableSeekToPlay: true,
      enableHpf: false,
      hpfFrequency: PlayerSettingsService.FILTER_FREQUENCY_HPF_DEFAULT,
      enableLpf: false,
      lpfFrequency: PlayerSettingsService.FILTER_FREQUENCY_LPF_DEFAULT,
      matchFilterFrequencyToSpectrogram: false,
    };
  });

  // volumeUnitDb
  test("volumeUnitDb should be false if no default value is provided", () => {
    const ps = PlayerSettingsService.fromDefaultSetting(
      defaultSettings,
      audioBuffer,
    );
    expect(ps.volumeUnitDb).toBe(false);
  });
  test("volumeUnitDb should be true if default value is true", () => {
    defaultSettings.volumeUnitDb = true;
    const ps = PlayerSettingsService.fromDefaultSetting(
      defaultSettings,
      audioBuffer,
    );
    expect(ps.volumeUnitDb).toBe(true);
  });
  test("volumeUnitDb should be false if default value is false", () => {
    defaultSettings.volumeUnitDb = false;
    const ps = PlayerSettingsService.fromDefaultSetting(
      defaultSettings,
      audioBuffer,
    );
    expect(ps.volumeUnitDb).toBe(false);
  });

  // initialVolumeDb
  test("initialVolumeDb should be 0.0 if no default value is provided", () => {
    const ps = PlayerSettingsService.fromDefaultSetting(
      defaultSettings,
      audioBuffer,
    );
    expect(ps.initialVolumeDb).toBe(0.0);
  });
  test("initialVolumeDb should be default value", () => {
    defaultSettings.initialVolumeDb = -20.0;
    const ps = PlayerSettingsService.fromDefaultSetting(
      defaultSettings,
      audioBuffer,
    );
    expect(ps.initialVolumeDb).toBe(-20.0);
  });
  test("initialVolumeDb should be in valid range (check lower limit)", () => {
    defaultSettings.initialVolumeDb = -100.0;
    const ps = PlayerSettingsService.fromDefaultSetting(
      defaultSettings,
      audioBuffer,
    );
    expect(ps.initialVolumeDb).toBe(PlayerSettingsService.VOLUME_DB_MAX);
  });
  test("initialVolumeDb should be in valid range (check upper limit)", () => {
    defaultSettings.initialVolumeDb = 10.0;
    const ps = PlayerSettingsService.fromDefaultSetting(
      defaultSettings,
      audioBuffer,
    );
    expect(ps.initialVolumeDb).toBe(PlayerSettingsService.VOLUME_DB_MAX);
  });

  // initialVolume
  test("initialVolume should be 100 if no default value is provided", () => {
    const ps = PlayerSettingsService.fromDefaultSetting(
      defaultSettings,
      audioBuffer,
    );
    expect(ps.initialVolume).toBe(100);
  });
  test("initialVolume should be default value", () => {
    defaultSettings.initialVolume = 50;
    const ps = PlayerSettingsService.fromDefaultSetting(
      defaultSettings,
      audioBuffer,
    );
    expect(ps.initialVolume).toBe(50);
  });
  test("initialVolume should be in valid range (check lower limit)", () => {
    defaultSettings.initialVolume = -10;
    const ps = PlayerSettingsService.fromDefaultSetting(
      defaultSettings,
      audioBuffer,
    );
    expect(ps.initialVolume).toBe(PlayerSettingsService.VOLUME_MAX);
  });
  test("initialVolume should be in valid range (check upper limit)", () => {
    defaultSettings.initialVolume = 200;
    const ps = PlayerSettingsService.fromDefaultSetting(
      defaultSettings,
      audioBuffer,
    );
    expect(ps.initialVolume).toBe(PlayerSettingsService.VOLUME_MAX);
  });

  // enableSpacekeyPlay
  test("enableSpacekeyPlay should be true if no default value is provided", () => {
    const ps = PlayerSettingsService.fromDefaultSetting(
      defaultSettings,
      audioBuffer,
    );
    expect(ps.enableSpacekeyPlay).toBe(true);
  });
  test("enableSpacekeyPlay should be true if default value is true", () => {
    defaultSettings.enableSpacekeyPlay = true;
    const ps = PlayerSettingsService.fromDefaultSetting(
      defaultSettings,
      audioBuffer,
    );
    expect(ps.enableSpacekeyPlay).toBe(true);
  });
  test("enableSpacekeyPlay should be false if default value is false", () => {
    defaultSettings.enableSpacekeyPlay = false;
    const ps = PlayerSettingsService.fromDefaultSetting(
      defaultSettings,
      audioBuffer,
    );
    expect(ps.enableSpacekeyPlay).toBe(false);
  });

  // enableSeekToPlay
  test("enableSeekToPlay should be true if no default value is provided", () => {
    const ps = PlayerSettingsService.fromDefaultSetting(
      defaultSettings,
      audioBuffer,
    );
    expect(ps.enableSeekToPlay).toBe(true);
  });
  test("enableSeekToPlay should be true if default value is true", () => {
    defaultSettings.enableSeekToPlay = true;
    const ps = PlayerSettingsService.fromDefaultSetting(
      defaultSettings,
      audioBuffer,
    );
    expect(ps.enableSeekToPlay).toBe(true);
  });
  test("enableSeekToPlay should be false if default value is false", () => {
    defaultSettings.enableSeekToPlay = false;
    const ps = PlayerSettingsService.fromDefaultSetting(
      defaultSettings,
      audioBuffer,
    );
    expect(ps.enableSeekToPlay).toBe(false);
  });
});

describe("FOA monitor settings", () => {
  function service(channels: number) {
    const context = createAudioContext(48000);
    const buffer = context.createBuffer(channels, 4800, 48000);
    return PlayerSettingsService.fromDefaultSetting(
      {
        volumeUnitDb: false,
        initialVolumeDb: 0,
        initialVolume: 100,
        enableSpacekeyPlay: true,
        enableSeekToPlay: true,
        enableHpf: false,
        hpfFrequency: PlayerSettingsService.FILTER_FREQUENCY_HPF_DEFAULT,
        enableLpf: false,
        lpfFrequency: PlayerSettingsService.FILTER_FREQUENCY_LPF_DEFAULT,
        matchFilterFrequencyToSpectrogram: false,
      },
      buffer,
    );
  }

  function capture(ps: PlayerSettingsService) {
    const seen: Readonly<FoaMonitorSettings>[] = [];
    const handler = (event: Event) => {
      seen.push((event as CustomEvent).detail.value);
    };
    ps.addEventListener(EventType.PS_UPDATE_FOA_MONITOR, handler);
    return { seen };
  }

  test("a 4-channel document starts off / WYZX / SN3D / 0 / 0", () => {
    const ps = service(4);
    expect(ps.canUseFoaMonitor).toBe(true);
    expect(ps.foaChannelCount).toBe(4);
    expect(ps.foaMonitorSettings).toEqual({
      mode: "off",
      order: "WYZX",
      normalization: "SN3D",
      yawDeg: 0,
      pitchDeg: 0,
    });
  });

  test("the snapshot is frozen and updating it does not mutate old snapshots", () => {
    const ps = service(4);
    const snapshot = ps.foaMonitorSettings;
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(() => {
      (snapshot as { mode: string }).mode = "binaural";
    }).toThrow();
    ps.updateFoaMonitorSettings({ mode: "stereo" });
    expect(snapshot.mode).toBe("off");
  });

  test("selection is manual: no mode is chosen on load", () => {
    for (const channels of [1, 2, 4, 6]) {
      expect(service(channels).foaMonitorSettings.mode).toBe("off");
    }
  });

  test("only exactly 4 decoded channels enable the monitor", () => {
    expect(service(1).canUseFoaMonitor).toBe(false);
    expect(service(2).canUseFoaMonitor).toBe(false);
    expect(service(4).canUseFoaMonitor).toBe(true);
    expect(service(6).canUseFoaMonitor).toBe(false);
  });

  test("a non-4-channel document keeps the monitor off but records layout fields", () => {
    const ps = service(6);
    const next = ps.updateFoaMonitorSettings({
      mode: "binaural",
      order: "WXYZ",
      normalization: "N3D",
    });
    expect(next.mode).toBe("off");
    expect(next.order).toBe("WXYZ");
    expect(next.normalization).toBe("N3D");
  });

  test("updateFoaMonitorSettings applies a partial update and emits once", () => {
    const ps = service(4);
    const { seen } = capture(ps);
    const next = ps.updateFoaMonitorSettings({ mode: "binaural" });
    expect(next.mode).toBe("binaural");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual(ps.foaMonitorSettings);
    expect(Object.isFrozen(seen[0])).toBe(true);
  });

  test("an unchanged update emits nothing", () => {
    const ps = service(4);
    const { seen } = capture(ps);
    ps.updateFoaMonitorSettings({ mode: "off" });
    ps.updateFoaMonitorSettings({});
    expect(seen).toHaveLength(0);
  });

  test("each field is validated on the way in", () => {
    const ps = service(4);
    const next = ps.updateFoaMonitorSettings({
      order: "FUMA" as never,
      normalization: "N3D",
      yawDeg: 400,
      pitchDeg: 100,
    });
    expect(next.order).toBe("WYZX");
    expect(next.normalization).toBe("N3D");
    expect(next.yawDeg).toBe(40);
    expect(next.pitchDeg).toBe(87);
  });

  test("all three programs are selectable for a 4-channel file", () => {
    const ps = service(4);
    for (const mode of ["stereo", "binaural", "off"] as const) {
      expect(ps.updateFoaMonitorSettings({ mode }).mode).toBe(mode);
    }
  });

  test("settings are not shared or persisted between documents", () => {
    const first = service(4);
    first.updateFoaMonitorSettings({ mode: "binaural", order: "WXYZ" });
    const second = service(4);
    expect(second.foaMonitorSettings.mode).toBe("off");
    expect(second.foaMonitorSettings.order).toBe("WYZX");
  });

  test("a disposed service stops emitting", () => {
    const ps = service(4);
    const { seen } = capture(ps);
    ps.dispose();
    ps.updateFoaMonitorSettings({ mode: "stereo" });
    expect(seen).toHaveLength(0);
  });
});
