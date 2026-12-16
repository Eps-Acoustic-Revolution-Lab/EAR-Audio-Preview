import LoudnessService, {
  formatDbTp,
  formatLufs,
  mergeSnapshots,
  LOUDNESS_ANALYSIS_INVALIDATED,
  type LoudnessAnalysisContext,
} from "./loudnessService";
import * as ebur128Loader from "../utils/ebur128Loader";
import type {
  OfflineMonitorRender,
  OfflineMonitorRenderProvider,
  OfflineMonitorRenderResult,
} from "./offlineMonitorProgramService";
import type { FoaMonitorSettings } from "../types/foaMonitor";
import { EventType } from "../events";
import { MockAudioBuffer } from "../../__mocks__/helper";
import {
  createDecodedAudioBuffer,
  isDecodedAudioBuffer,
} from "../utils/decodedAudioBuffer";
import * as loudnessWorkletLoader from "../utils/loudnessWorkletLoader";
import { createHostLoudnessContext } from "../bridge/hostLoudnessClient";
import { PageRpcClient } from "./pageRpcClient";
import {
  ExtMessageType,
  WebviewMessageType,
  type WebviewMessage,
} from "../../message";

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

async function settle(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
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

  test("truePeakWindow stereo avoids redundant third stereo WASM pass", async () => {
    const sr = 48000;
    const buf = makeBuffer(sr, 2, 0.01, (ch) => (ch === 0 ? 0.5 : 0.25));
    const svc = new LoudnessService(buf);
    await svc.ensureReady();
    const monoSpy = jest.spyOn(ebur128Loader, "ebur128TruePeakMono");
    const stereoSpy = jest.spyOn(ebur128Loader, "ebur128TruePeakStereo");
    try {
      const tp = svc.truePeakWindow(
        buf.getChannelData(0),
        buf.getChannelData(1),
        sr,
      );
      expect(monoSpy).toHaveBeenCalledTimes(2);
      expect(stereoSpy).not.toHaveBeenCalled();
      expect(tp.l).toBeCloseTo(20 * Math.log10(0.5), 4);
      expect(tp.r).toBeCloseTo(20 * Math.log10(0.25), 4);
      expect(tp.max).toBeCloseTo(20 * Math.log10(0.5), 4);
    } finally {
      monoSpy.mockRestore();
      stereoSpy.mockRestore();
      svc.dispose();
    }
  });

  test("analyzeFileProfile skips ebur128 when worklet provides finite true peak and falls back when NaN", async () => {
    const sr = 48000;
    const buf = makeBuffer(sr, 2, 0.01, (ch) => (ch === 0 ? 0.5 : 0.25));
    const monoSpy = jest.spyOn(ebur128Loader, "ebur128TruePeakMono");
    const stereoSpy = jest.spyOn(ebur128Loader, "ebur128TruePeakStereo");
    const finiteSvc = new LoudnessService(buf, {
      provider: providerOf({ status: "cancelled", revision: 1 }),
      settings: settingsSource({ mode: "off" }),
      runWorkletPass: async () => ({
        timeSec: new Float32Array([0]),
        momentaryLufs: new Float32Array([-18]),
        shortTermLufs: new Float32Array([-18]),
        truePeakDbTp: new Float32Array([-3]),
        integratedLufs: -18,
        loudnessRangeLu: 2,
        maxTruePeakDbTp: -3,
        plrLu: 15,
      }),
    });
    const nanSvc = new LoudnessService(buf, {
      provider: providerOf({ status: "cancelled", revision: 1 }),
      settings: settingsSource({ mode: "off" }),
      runWorkletPass: async () => ({
        timeSec: new Float32Array([]),
        momentaryLufs: new Float32Array([]),
        shortTermLufs: new Float32Array([]),
        truePeakDbTp: new Float32Array([]),
        integratedLufs: -18,
        loudnessRangeLu: NaN,
        maxTruePeakDbTp: NaN,
        plrLu: NaN,
      }),
    });
    try {
      const finiteProfile = await finiteSvc.analyzeFileProfile(0.1);
      expect(finiteProfile.maxTruePeakDbTp).toBe(-3);
      expect(monoSpy).not.toHaveBeenCalled();
      expect(stereoSpy).not.toHaveBeenCalled();

      const fallbackProfile = await nanSvc.analyzeFileProfile(0.1);
      expect(monoSpy).not.toHaveBeenCalled();
      expect(stereoSpy).toHaveBeenCalledTimes(1);
      expect(fallbackProfile.maxTruePeakDbTp).toBeCloseTo(
        20 * Math.log10(0.5),
        4,
      );
      expect(fallbackProfile.plrLu).toBeCloseTo(20 * Math.log10(0.5) - -18, 4);
    } finally {
      monoSpy.mockRestore();
      stereoSpy.mockRestore();
      finiteSvc.dispose();
      nanSvc.dispose();
    }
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

describe("LoudnessService — effective key and revisions", () => {
  /**
   * Controlled worklet pass: each call resolves only when the test says so, so
   * overlapping jobs can be finished out of order.
   */
  function gatedPass() {
    const calls: Array<{
      release: (value: ReturnType<typeof profileWith>) => void;
      hopSec: number;
      level: number;
    }> = [];
    const pass = (
      buffer: AudioBuffer,
      hopSec: number,
    ): Promise<ReturnType<typeof profileWith>> =>
      new Promise((resolve) => {
        calls.push({
          release: resolve,
          hopSec,
          level: buffer.getChannelData(0)[0] ?? 0,
        });
      });
    return { pass, calls };
  }

  function profileWith(level: number, hopSec: number) {
    return {
      timeSec: Float32Array.from([0, hopSec]),
      momentaryLufs: Float32Array.from([level * 100, level * 100]),
      shortTermLufs: Float32Array.from([level * 100, level * 100]),
      truePeakDbTp: Float32Array.from([level * 100, level * 100]),
      integratedLufs: level * 100,
      loudnessRangeLu: 1,
      maxTruePeakDbTp: level * 100,
      plrLu: 0,
    };
  }

  function renderAt(level: number, program: "stereo" | "binaural" = "stereo") {
    return {
      program,
      settings: Object.freeze({
        mode: program,
        order: "WYZX" as const,
        normalization: "SN3D" as const,
        yawDeg: 0,
        pitchDeg: 0,
      }),
      key: `${program}|WYZX|SN3D`,
      revision: 1,
      sampleRate: 48000,
      length: 8,
      left: new Float32Array(8).fill(level),
      right: new Float32Array(8).fill(level),
    };
  }

  interface ControlledProvider extends OfflineMonitorRenderProvider {
    readonly requests: Array<{
      program: "stereo" | "binaural";
      settings: Readonly<FoaMonitorSettings>;
      resolve: (result: OfflineMonitorRenderResult) => void;
    }>;
    /** `true` holds every render until the test resolves it explicitly. */
    pending: boolean;
  }

  function controlledProvider(): ControlledProvider {
    const requests: ControlledProvider["requests"] = [];
    const provider: ControlledProvider = {
      revision: 1,
      requests,
      pending: false,
      request(program, settings) {
        const result = renderAt(program === "binaural" ? 0.9 : 0.2, program);
        if (!provider.pending) {
          return Promise.resolve({ status: "ready" as const, render: result });
        }
        return new Promise<OfflineMonitorRenderResult>((resolve) => {
          requests.push({ program, settings, resolve });
        });
      },
    };
    return provider;
  }

  function context(
    provider: OfflineMonitorRenderProvider,
    settings: FakeSettingsSource,
    pass: (
      buffer: AudioBuffer,
      hopSec: number,
    ) => Promise<ReturnType<typeof profileWith>>,
  ): LoudnessAnalysisContext {
    return {
      provider,
      settings,
      createStereoBuffer: (left, right, sampleRate) => {
        const buffer = new MockAudioBuffer(2, left.length, sampleRate);
        buffer.copyToChannel(left, 0);
        buffer.copyToChannel(right, 1);
        return buffer as unknown as AudioBuffer;
      },
      runWorkletPass: pass,
    };
  }

  test("the same samples at two hops are two distinct results", async () => {
    const buf = makeBuffer(48000, 4, 0.01, () => 0.1);
    const seen: number[] = [];
    const svc = new LoudnessService(buf, {
      provider: providerOf({ status: "cancelled", revision: 1 }),
      settings: settingsSource({ mode: "off" }),
      runWorkletPass: async (_buffer, hopSec) => {
        seen.push(hopSec);
        return profileWith(0.5, hopSec);
      },
    });
    try {
      const coarse = await svc.analyzeFileProfile(0.1);
      const fine = await svc.analyzeFileProfile(0.02);
      expect(seen).toEqual([0.1, 0.02]);
      expect(coarse).not.toBe(fine);
      // Re-asking for the hop that produced the cached numbers is a cache hit;
      // a different hop is always a new measurement.
      expect(await svc.analyzeFileProfile(0.02)).toBe(fine);
      expect(seen).toEqual([0.1, 0.02]);
    } finally {
      svc.dispose();
    }
  });

  test("A to B to A lets the newest A job win over the stale one", async () => {
    const buf = makeBuffer(48000, 4, 0.01, () => 0.1);
    const { pass, calls } = gatedPass();
    const provider = controlledProvider();
    const settings = settingsSource({ mode: "stereo" });
    const svc = new LoudnessService(buf, context(provider, settings, pass));
    try {
      const firstA = svc.analyzeFileProfile(0.1);
      await settle();
      expect(calls).toHaveLength(1);

      settings.foaMonitorSettings = Object.freeze({
        ...settings.foaMonitorSettings,
        order: "WXYZ",
      });
      settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
      const b = svc.analyzeFileProfile(0.1);
      await settle();
      expect(calls).toHaveLength(2);

      settings.foaMonitorSettings = Object.freeze({
        ...settings.foaMonitorSettings,
        order: "WYZX",
      });
      settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
      const secondA = svc.analyzeFileProfile(0.1);
      await settle();
      expect(calls).toHaveLength(3);

      // Finish out of order: the stale first-A job lands last.
      calls[2].release(profileWith(0.9, 0.1));
      await secondA;
      calls[0].release(profileWith(0.1, 0.1));
      await firstA;
      calls[1].release(profileWith(0.5, 0.1));
      await b.catch(() => undefined);

      // The stale first-A value must not have replaced the newer one.
      expect(svc.cachedProfile?.integratedLufs).toBeCloseTo(90, 6);
    } finally {
      svc.dispose();
    }
  });

  test("a failed measurement stays retryable", async () => {
    const buf = makeBuffer(48000, 4, 0.01, () => 0.1);
    let attempts = 0;
    const provider = controlledProvider();
    provider.pending = true;
    const settings = settingsSource({ mode: "stereo" });
    const svc = new LoudnessService(
      buf,
      context(provider, settings, async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("worklet exploded");
        }
        return profileWith(0.4, 0.1);
      }),
    );
    try {
      const first = svc.analyzeFileProfile(0.1);
      await settle();
      provider.requests[0].resolve({ status: "ready", render: renderAt(0.2) });
      await expect(first).rejects.toThrow("worklet exploded");

      // A second ask is a new job, not the cached rejected promise.
      const second = svc.analyzeFileProfile(0.1);
      await settle();
      provider.requests[1]?.resolve({ status: "ready", render: renderAt(0.2) });
      await expect(second).resolves.toMatchObject({ integratedLufs: 40 });
      expect(attempts).toBe(2);
    } finally {
      svc.dispose();
    }
  });

  test("off-order and stereo pose changes do not invalidate or restart", () => {
    const buf = makeBuffer(48000, 4, 0.01, () => 0.1);
    const provider = controlledProvider();
    const settings = settingsSource({ mode: "off" });
    const svc = new LoudnessService(buf, {
      provider,
      settings,
      runWorkletPass: async (_buffer, hop) => profileWith(0.1, hop),
    });
    const invalidations: string[] = [];
    svc.addEventListener(LOUDNESS_ANALYSIS_INVALIDATED, ((
      event: CustomEvent<{ label: string }>,
    ) => {
      invalidations.push(event.detail.label);
    }) as EventListener);
    try {
      // Off: order cannot change the decoded samples.
      settings.foaMonitorSettings = Object.freeze({
        ...settings.foaMonitorSettings,
        order: "WXYZ",
      });
      settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
      expect(invalidations).toHaveLength(0);

      settings.foaMonitorSettings = Object.freeze({
        ...settings.foaMonitorSettings,
        mode: "stereo",
      });
      settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
      expect(invalidations).toHaveLength(1);

      // Stereo: the fixed matrix ignores the head pose.
      settings.foaMonitorSettings = Object.freeze({
        ...settings.foaMonitorSettings,
        yawDeg: 30,
      });
      settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
      settings.foaMonitorSettings = Object.freeze({
        ...settings.foaMonitorSettings,
        pitchDeg: -12,
      });
      settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
      expect(invalidations).toHaveLength(1);

      // Binaural pose, by contrast, does change the samples.
      settings.foaMonitorSettings = Object.freeze({
        ...settings.foaMonitorSettings,
        mode: "binaural",
      });
      settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
      settings.foaMonitorSettings = Object.freeze({
        ...settings.foaMonitorSettings,
        yawDeg: 60,
      });
      settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
      expect(invalidations).toHaveLength(3);
    } finally {
      svc.dispose();
    }
  });

  test("going off asks the provider to drop queued FOA work", () => {
    const buf = makeBuffer(48000, 4, 0.01, () => 0.1);
    const cancels: number[] = [];
    const provider: OfflineMonitorRenderProvider = {
      revision: 1,
      request: () => Promise.resolve({ status: "cancelled", revision: 1 }),
      cancelQueued: () => {
        cancels.push(1);
        return true;
      },
    };
    const settings = settingsSource({ mode: "stereo" });
    const svc = new LoudnessService(buf, {
      provider,
      settings,
      runWorkletPass: async (_buffer, hop) => profileWith(0.1, hop),
    });
    try {
      settings.foaMonitorSettings = Object.freeze({
        ...settings.foaMonitorSettings,
        mode: "off",
      });
      settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
      expect(cancels).toHaveLength(1);

      // A stereo layout change is not "off" and must not cancel anything.
      settings.foaMonitorSettings = Object.freeze({
        ...settings.foaMonitorSettings,
        mode: "stereo",
      });
      settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
      expect(cancels).toHaveLength(1);
    } finally {
      svc.dispose();
    }
  });
});

describe("LoudnessService — stale render suppression", () => {
  test("a render that finished after the source changed never runs the worklet", async () => {
    const buf = makeBuffer(48000, 4, 0.01, () => 0.1);
    const requests: Array<() => void> = [];
    const passes: number[] = [];
    const settings = settingsSource({ mode: "stereo" });
    const provider: OfflineMonitorRenderProvider = {
      revision: 1,
      request: (program, current) =>
        new Promise<OfflineMonitorRenderResult>((resolve) => {
          requests.push(() =>
            resolve({
              status: "ready",
              render: {
                program,
                settings: current,
                key: "stale",
                revision: 1,
                sampleRate: 48000,
                length: 8,
                left: new Float32Array(8).fill(0.5),
                right: new Float32Array(8).fill(0.5),
              },
            }),
          );
        }),
    };
    const svc = new LoudnessService(buf, {
      provider,
      settings,
      createStereoBuffer: (left, right, sampleRate) => {
        const buffer = new MockAudioBuffer(2, left.length, sampleRate);
        buffer.copyToChannel(left, 0);
        buffer.copyToChannel(right, 1);
        return buffer as unknown as AudioBuffer;
      },
      runWorkletPass: async (_buffer, hop) => {
        passes.push(hop);
        return {
          timeSec: Float32Array.from([0]),
          momentaryLufs: Float32Array.from([-20]),
          shortTermLufs: Float32Array.from([-20]),
          truePeakDbTp: Float32Array.from([Number.NaN]),
          integratedLufs: -20,
          loudnessRangeLu: 1,
          maxTruePeakDbTp: -1,
          plrLu: 19,
        };
      },
    });
    try {
      const pending = svc.analyzeFileProfile(0.1);
      await Promise.resolve();
      await Promise.resolve();
      expect(requests).toHaveLength(1);

      // Turning the monitor off while the render runs invalidates the job.
      settings.foaMonitorSettings = Object.freeze({
        ...settings.foaMonitorSettings,
        mode: "off",
      });
      settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));

      requests[0]();
      await expect(pending).rejects.toBeInstanceOf(Error);
      // No worklet pass was spent on the superseded render.
      expect(passes).toHaveLength(0);
      expect(svc.cachedProfile).toBeNull();
    } finally {
      svc.dispose();
    }
  });

  test("_workletProfile materializes decoded shim buffers before constructing AudioBufferSourceNode", async () => {
    const shim = createDecodedAudioBuffer(
      [new Float32Array([0.1, -0.2, 0.3, -0.1]), new Float32Array(4)],
      4,
      48000,
    );
    expect(isDecodedAudioBuffer(shim)).toBe(true);
    const origOffline = (globalThis as Record<string, unknown>)
      .OfflineAudioContext;
    const origSourceNode = (globalThis as Record<string, unknown>)
      .AudioBufferSourceNode;
    let observedBuffer: AudioBuffer | null = null;
    jest
      .spyOn(loudnessWorkletLoader, "loadLoudnessWorkletModule")
      .mockResolvedValue(undefined);
    class FakeOfflineContext {
      public readonly destination = {};
      public createBuffer(channels: number, length: number, sr: number) {
        return new MockAudioBuffer(channels, length, sr);
      }
      public async startRendering() {
        return new MockAudioBuffer(2, 4, 48000);
      }
    }
    class FakeAudioBufferSourceNode {
      constructor(_ctx: unknown, options: { buffer: AudioBuffer }) {
        if (isDecodedAudioBuffer(options.buffer)) {
          throw new TypeError("decoded shim rejected by AudioBufferSourceNode");
        }
        observedBuffer = options.buffer;
      }
      public connect(node: unknown) {
        return node;
      }
      public start() {
        return;
      }
    }
    (globalThis as Record<string, unknown>).OfflineAudioContext =
      FakeOfflineContext;
    (globalThis as Record<string, unknown>).AudioBufferSourceNode =
      FakeAudioBufferSourceNode;
    const svc = new LoudnessService(shim);
    try {
      await svc.analyzeFileProfile(0.1);
      expect(observedBuffer).not.toBeNull();
      expect(isDecodedAudioBuffer(observedBuffer!)).toBe(false);
      expect(observedBuffer!.numberOfChannels).toBe(2);
    } finally {
      svc.dispose();
      (globalThis as Record<string, unknown>).OfflineAudioContext = origOffline;
      (globalThis as Record<string, unknown>).AudioBufferSourceNode =
        origSourceNode;
      jest.restoreAllMocks();
    }
  });

  test("routes loudness through Rust host first for source and FOA renders and falls back cleanly", async () => {
    const sent: WebviewMessage[] = [];
    const rpc = new PageRpcClient((msg) => {
      sent.push(msg);
      if (WebviewMessageType.isAnalyzeLoudness(msg)) {
        rpc.handleResponse({
          type: ExtMessageType.LOUDNESS_RESULT,
          data: {
            requestId: msg.data.requestId,
            payload: {
              timeSec: new Float32Array([0.1, 0.2]).buffer,
              momentaryLufs: new Float32Array([-16, -15]).buffer,
              shortTermLufs: new Float32Array([-16, -15.5]).buffer,
              truePeakDbTp: new Float32Array([-2, NaN]).buffer,
              integratedLufs: -15.4,
              loudnessRangeLu: 1.2,
              maxTruePeakDbTp: -2.0,
              plrLu: 13.4,
            },
          },
        });
      }
    });
    const svc = new LoudnessService(
      makeBuffer(48000, 2, 0.2, () => 0.1),
      undefined,
      createHostLoudnessContext(rpc, true),
    );
    try {
      const profile = await svc.analyzeFileProfile(0.1);
      expect(sent).toHaveLength(1);
      expect(sent[0].type).toBe(WebviewMessageType.ANALYZE_LOUDNESS);
      expect(profile.integratedLufs).toBeCloseTo(-15.4, 4);
      expect(profile.maxTruePeakDbTp).toBeCloseTo(-2.0, 4);
    } finally {
      svc.dispose();
      rpc.dispose();
    }

    const foaSent: WebviewMessage[] = [];
    const foaRpc = new PageRpcClient((msg) => {
      foaSent.push(msg);
      if (WebviewMessageType.isAnalyzeLoudness(msg)) {
        foaRpc.handleResponse({
          type: ExtMessageType.LOUDNESS_RESULT,
          data: {
            requestId: msg.data.requestId,
            payload: {
              timeSec: new Float32Array([0.1]).buffer,
              momentaryLufs: new Float32Array([-14]).buffer,
              shortTermLufs: new Float32Array([-14]).buffer,
              truePeakDbTp: new Float32Array([-1.5]).buffer,
              integratedLufs: -14.0,
              loudnessRangeLu: 0.5,
              maxTruePeakDbTp: -1.5,
              plrLu: 12.5,
            },
          },
        });
      }
    });
    const foaSvc = new LoudnessService(
      makeBuffer(48000, 4, 0.1, () => 0.05),
      {
        provider: providerOf({
          status: "ready",
          render: renderPair({ program: "stereo" }),
        }),
        settings: settingsSource({ mode: "stereo" }),
      },
      createHostLoudnessContext(foaRpc, true),
    );
    try {
      const profile = await foaSvc.analyzeFileProfile(0.1);
      expect(foaSent).toHaveLength(1);
      const req = foaSent[0];
      expect(WebviewMessageType.isAnalyzeLoudness(req)).toBe(true);
      if (WebviewMessageType.isAnalyzeLoudness(req)) {
        expect(req.data.channels).toHaveLength(2);
      }
      expect(profile.integratedLufs).toBeCloseTo(-14.0, 4);
    } finally {
      foaSvc.dispose();
      foaRpc.dispose();
    }
  });
});
