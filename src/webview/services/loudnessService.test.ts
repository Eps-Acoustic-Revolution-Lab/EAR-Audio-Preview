import LoudnessService, {
  formatDbTp,
  formatLufs,
  mergeSnapshots,
  LOUDNESS_ANALYSIS_INVALIDATED,
  type LoudnessAnalysisContext,
} from "./loudnessService";
import type {
  OfflineMonitorRender,
  OfflineMonitorRenderProvider,
  OfflineMonitorRenderResult,
} from "./offlineMonitorProgramService";
import type { FoaMonitorSettings } from "../types/foaMonitor";
import { EventType } from "../events";
import { MockAudioBuffer } from "../../__mocks__/helper";

function makeBuffer(
  sampleRate: number,
  channels: number,
  seconds: number,
  fill: (ch: number, i: number) => number,
): AudioBuffer {
  const length = Math.max(1, Math.round(sampleRate * seconds));
  const buf = new MockAudioBuffer(
    channels,
    length,
    sampleRate,
  ) as unknown as AudioBuffer;
  for (let ch = 0; ch < channels; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = fill(ch, i);
    }
  }
  return buf;
}

interface FakeSettingsSource extends EventTarget {
  foaMonitorSettings: Readonly<FoaMonitorSettings>;
}

function settingsSource(initial: Partial<FoaMonitorSettings> = {}) {
  const source = new EventTarget() as FakeSettingsSource;
  source.foaMonitorSettings = Object.freeze({
    mode: "off",
    order: "WYZX",
    normalization: "SN3D",
    yawDeg: 0,
    pitchDeg: 0,
    ...initial,
  });
  return source;
}

function renderPair(
  overrides: Partial<OfflineMonitorRender> & {
    program?: "stereo" | "binaural";
  } = {},
): OfflineMonitorRender {
  const length = 64;
  return {
    program: overrides.program ?? "stereo",
    settings: Object.freeze({
      mode: overrides.program ?? "stereo",
      order: "WYZX",
      normalization: "SN3D",
      yawDeg: 0,
      pitchDeg: 0,
    }),
    key: overrides.key ?? "stereo|WYZX|SN3D",
    revision: overrides.revision ?? 1,
    sampleRate: overrides.sampleRate ?? 48000,
    length,
    left:
      overrides.left ??
      Float32Array.from({ length }, (_, i) => (i === 5 ? 0.5 : 0)),
    right:
      overrides.right ??
      Float32Array.from({ length }, (_, i) => (i === 7 ? -0.25 : 0)),
  };
}

function providerOf(
  result:
    | OfflineMonitorRenderResult
    | (() => Promise<OfflineMonitorRenderResult>),
) {
  const calls: Array<{
    program: string;
    settings: Readonly<FoaMonitorSettings>;
  }> = [];
  const provider: OfflineMonitorRenderProvider & { calls: typeof calls } = {
    revision: 1,
    calls,
    request(program, settings) {
      calls.push({ program, settings });
      return typeof result === "function" ? result() : Promise.resolve(result);
    },
  };
  return provider;
}

function stereoContext(
  provider: OfflineMonitorRenderProvider,
  settings: FakeSettingsSource,
): LoudnessAnalysisContext & { created: AudioBuffer[] } {
  const created: AudioBuffer[] = [];
  return {
    provider,
    settings,
    created,
    createStereoBuffer: (left, right, sampleRate) => {
      const buffer = new MockAudioBuffer(2, left.length, sampleRate);
      buffer.copyToChannel(left, 0);
      buffer.copyToChannel(right, 1);
      created.push(buffer as unknown as AudioBuffer);
      return buffer as unknown as AudioBuffer;
    },
  };
}

describe("LoudnessService", () => {
  test("truePeakBuffer on full-scale sine is near 0 dBTP", async () => {
    const sr = 48000;
    const buf = makeBuffer(sr, 1, 0.05, (_ch, i) =>
      Math.sin((2 * Math.PI * 1000 * i) / sr),
    );
    const svc = new LoudnessService(buf);
    await svc.ensureReady();
    const ch0 = buf.getChannelData(0);
    const tp = svc.truePeakBuffer(ch0, sr);
    expect(Number.isFinite(tp)).toBe(true);
    expect(tp).toBeGreaterThan(-1);
    expect(tp).toBeLessThan(0.5);
    svc.dispose();
  });

  test("truePeakFile stereo returns finite max", async () => {
    const sr = 44100;
    const buf = makeBuffer(
      sr,
      2,
      0.02,
      (ch, i) =>
        (ch === 0 ? 0.5 : -0.5) * Math.sin((2 * Math.PI * 440 * i) / sr),
    );
    const svc = new LoudnessService(buf);
    await svc.ensureReady();
    const tp = svc.truePeakFile();
    expect(Number.isFinite(tp.max)).toBe(true);
    svc.dispose();
  });

  test("format helpers", () => {
    expect(formatLufs(-14.2)).toBe("-14.2 LUFS");
    expect(formatDbTp(0.3)).toBe("+0.3 dBTP");
    expect(formatLufs(Number.NaN)).toBe("—");
  });

  test("mergeSnapshots preserves per-frame true peak profile", () => {
    const profile = mergeSnapshots([
      {
        currentFrame: 1,
        currentTime: 0.1,
        currentMeasurements: [
          {
            momentaryLoudness: -20,
            shortTermLoudness: -18,
            integratedLoudness: -19,
            maximumMomentaryLoudness: -20,
            maximumShortTermLoudness: -18,
            loudnessRange: 4,
            maximumTruePeakLevel: -1,
          },
        ],
      },
      {
        currentFrame: 2,
        currentTime: 0.2,
        currentMeasurements: [
          {
            momentaryLoudness: -15,
            shortTermLoudness: -16,
            integratedLoudness: -17,
            maximumMomentaryLoudness: -15,
            maximumShortTermLoudness: -16,
            loudnessRange: 5,
            maximumTruePeakLevel: 0.4,
          },
        ],
      },
    ]);

    expect(profile.timeSec[0]).toBeCloseTo(0.1);
    expect(profile.timeSec[1]).toBeCloseTo(0.2);
    expect(profile.truePeakDbTp[0]).toBeCloseTo(-1);
    expect(profile.truePeakDbTp[1]).toBeCloseTo(0.4);
    expect(profile.maxTruePeakDbTp).toBe(0.4);
  });
});

describe("LoudnessService — FOA monitor option", () => {
  test("without a monitor context the service is unchanged and reads no provider", () => {
    const buf = makeBuffer(48000, 4, 0.01, (ch) => ch * 0.1);
    const svc = new LoudnessService(buf);
    expect(svc.usesMonitorRender).toBe(false);
    expect(svc.analysisLabel).toBe("Source");
    svc.dispose();
  });

  test("off keeps the decoded-buffer path and the legacy true-peak channels", async () => {
    const buf = makeBuffer(48000, 4, 0.01, (ch) => ch * 0.1);
    const provider = providerOf({
      status: "cancelled",
      revision: 1,
    });
    const settings = settingsSource({ mode: "off" });
    const svc = new LoudnessService(buf, stereoContext(provider, settings));
    expect(svc.usesMonitorRender).toBe(false);
    expect(svc.analysisLabel).toBe("Source");
    // Decoded source channels 0 and 1 are the true-peak pair, as before.
    const tp = svc.truePeakFile();
    expect(tp.max).toBeCloseTo(20 * Math.log10(0.1), 4);
    expect(provider.calls).toHaveLength(0);
    svc.dispose();
  });

  test("stereo is labelled and lazy: no render until analysis is requested", async () => {
    const buf = makeBuffer(48000, 4, 0.01, () => 0);
    const render = renderPair();
    const provider = providerOf({ status: "ready", render });
    const settings = settingsSource({ mode: "stereo", order: "WXYZ" });
    const context = stereoContext(provider, settings);
    const svc = new LoudnessService(buf, context);
    expect(svc.usesMonitorRender).toBe(true);
    expect(svc.analysisLabel).toBe("FOA stereo render · WXYZ · SN3D");
    // Constructing the service performs no render: analysis is triggered by the
    // Loudness pane, not by mounting the editor.
    expect(provider.calls).toHaveLength(0);
    expect(context.created).toHaveLength(0);
    svc.dispose();
  });

  test("binaural label includes the exact yaw and pitch", async () => {
    const buf = makeBuffer(48000, 4, 0.01, () => 0);
    const provider = providerOf({
      status: "ready",
      render: renderPair({ program: "binaural" }),
    });
    const settings = settingsSource({
      mode: "binaural",
      yawDeg: 42,
      pitchDeg: -7.5,
    });
    const svc = new LoudnessService(buf, stereoContext(provider, settings));
    expect(svc.analysisLabel).toBe(
      "FOA binaural render · WYZX · SN3D · yaw 42° · pitch -7.5°",
    );
    svc.dispose();
  });

  test("a cancelled render rejects instead of returning legacy numbers", async () => {
    const buf = makeBuffer(48000, 4, 0.01, () => 0);
    const provider = providerOf({ status: "cancelled", revision: 4 });
    const settings = settingsSource({ mode: "stereo" });
    const svc = new LoudnessService(buf, stereoContext(provider, settings));
    await expect(svc.analyzeFileProfile()).rejects.toThrow(/superseded/);
    expect(svc.cachedProfile).toBeNull();
    svc.dispose();
  });

  test("an unavailable binaural render surfaces the reason, not stale values", async () => {
    const buf = makeBuffer(48000, 4, 0.01, () => 0);
    const provider = providerOf({
      status: "unavailable",
      reason: "Binaural FOA renderer unavailable",
      revision: 2,
    });
    const settings = settingsSource({ mode: "binaural" });
    const svc = new LoudnessService(buf, stereoContext(provider, settings));
    await expect(svc.analyzeFileProfile()).rejects.toThrow(/Binaural/);
    expect(svc.cachedProfile).toBeNull();
    expect(svc.usesMonitorRender).toBe(true);
    svc.dispose();
  });

  test("a settings change invalidates the cache immediately", async () => {
    const buf = makeBuffer(48000, 4, 0.01, () => 0);
    const provider = providerOf({
      status: "ready",
      render: renderPair(),
    });
    const settings = settingsSource({ mode: "stereo" });
    const svc = new LoudnessService(buf, stereoContext(provider, settings));
    const labels: string[] = [];
    svc.addEventListener(LOUDNESS_ANALYSIS_INVALIDATED, ((
      event: CustomEvent<{ label: string }>,
    ) => {
      labels.push(event.detail.label);
    }) as EventListener);

    settings.foaMonitorSettings = Object.freeze({
      ...settings.foaMonitorSettings,
      mode: "stereo",
      order: "WXYZ",
    });
    settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));

    expect(labels).toEqual(["FOA stereo render · WXYZ · SN3D"]);
    expect(svc.cachedProfile).toBeNull();
    svc.dispose();
  });

  test("dispose stops listening to the settings source", () => {
    const buf = makeBuffer(48000, 4, 0.01, () => 0);
    const provider = providerOf({ status: "cancelled", revision: 1 });
    const settings = settingsSource({ mode: "stereo" });
    const svc = new LoudnessService(buf, stereoContext(provider, settings));
    const labels: string[] = [];
    svc.addEventListener(LOUDNESS_ANALYSIS_INVALIDATED, ((
      event: CustomEvent<{ label: string }>,
    ) => {
      labels.push(event.detail.label);
    }) as EventListener);
    svc.dispose();
    settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
    expect(labels).toHaveLength(0);
  });

  test("truePeakFile and truePeakBuffer keep reading caller-supplied data", () => {
    const buf = makeBuffer(48000, 2, 0.01, (ch) => (ch === 0 ? 0.8 : 0.2));
    const provider = providerOf({
      status: "ready",
      render: renderPair(),
    });
    const settings = settingsSource({ mode: "stereo" });
    const svc = new LoudnessService(buf, stereoContext(provider, settings));
    // Waveform hover and the live meter never touch the monitor render.
    const window = svc.truePeakWindow(
      buf.getChannelData(0),
      buf.getChannelData(1),
      48000,
    );
    expect(window.max).toBeCloseTo(20 * Math.log10(0.8), 4);
    expect(svc.truePeakBuffer(buf.getChannelData(1), 48000)).toBeCloseTo(
      20 * Math.log10(0.2),
      4,
    );
    expect(provider.calls).toHaveLength(0);
    svc.dispose();
  });
});
