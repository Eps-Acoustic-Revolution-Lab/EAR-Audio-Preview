import { SequenceWorkerClient } from "./sequenceWorkerClient";
import { PageRpcClient } from "./pageRpcClient";
import SequenceFeatureService from "./sequenceFeatureService";
import {
  computeSequenceFeatures,
  profileFromWire,
  profileToWire,
  type SequenceFeatureProfile,
} from "../../shared/sequenceFeatureCompute";
import type { EssentiaInstance } from "../../shared/essentiaTypes";
import {
  ExtMessageType,
  WebviewMessageType,
  type PostMessage,
} from "../../message";
import { EventType } from "../events";
import { SEQUENCE_ANALYSIS_INVALIDATED } from "./sequenceFeatureService";

function makeMockEssentia() {
  let prevSpecLen = 0;
  let frameIdx = 0;
  return {
    arrayToVector: (arr: Float32Array) => arr,
    vectorToArray: (vec: unknown) => vec as Float32Array,
    Windowing: (frame: unknown) => ({ frame }),
    Spectrum: (frame: unknown) => {
      const f = frame as Float32Array;
      const spectrum = new Float32Array(f.length / 2);
      for (let i = 0; i < spectrum.length; i++) {
        spectrum[i] = Math.abs(f[i] ?? 0);
      }
      return { spectrum };
    },
    PitchYinFFT: () => {
      frameIdx++;
      if (frameIdx % 3 === 0) {
        return { pitch: 0, pitchConfidence: 0.1 };
      }
      return { pitch: 220 + frameIdx, pitchConfidence: 0.9 };
    },
    Flux: () => {
      prevSpecLen++;
      return { flux: prevSpecLen <= 1 ? 0 : 0.5 + frameIdx * 0.01 };
    },
  };
}

function makeAudioBuffer(length: number, sampleRate = 44100): AudioBuffer {
  return {
    duration: length / sampleRate,
    sampleRate,
    numberOfChannels: 1,
    length,
    getChannelData: () => new Float32Array(length),
    copyFromChannel: () => {},
    copyToChannel: () => {},
  } as unknown as AudioBuffer;
}

describe("computeSequenceFeatures", () => {
  test("produces aligned time stamps and marks unvoiced F0 as NaN", async () => {
    const sampleRate = 44100;
    const hopSec = 0.1;
    const hopSize = Math.round(hopSec * sampleRate);
    const data = new Float32Array(sampleRate * 2);
    for (let i = 0; i < data.length; i++) {
      data[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate);
    }

    const essentia = makeMockEssentia();
    const profile = await computeSequenceFeatures(
      essentia as unknown as EssentiaInstance,
      data,
      sampleRate,
      hopSec,
    );

    expect(profile.timeSec.length).toBeGreaterThan(0);
    expect(profile.f0Hz.length).toBe(profile.timeSec.length);
    expect(profile.onsetFlux.length).toBe(profile.timeSec.length);
    expect(profile.onsetFlux[0]).toBe(0);

    const startCenter = 1024;
    expect(profile.timeSec[0]).toBeCloseTo(startCenter / sampleRate, 5);
    expect(profile.timeSec[1]).toBeCloseTo(
      (startCenter + hopSize) / sampleRate,
      5,
    );

    const unvoiced = profile.f0Hz.filter((v) => !Number.isFinite(v));
    const voiced = profile.f0Hz.filter((v) => Number.isFinite(v));
    expect(unvoiced.length).toBeGreaterThan(0);
    expect(voiced.length).toBeGreaterThan(0);
  });
});

describe("profile wire roundtrip", () => {
  test("preserves float arrays through ArrayBuffer transfer", () => {
    const profile: SequenceFeatureProfile = {
      timeSec: new Float32Array([0, 0.1, 0.2]),
      f0Hz: new Float32Array([220, NaN, 440]),
      f0Confidence: new Float32Array([0.9, 0.1, 0.8]),
      onsetFlux: new Float32Array([0, 0.5, 1.2]),
      sampleRate: 44100,
      hopSec: 0.1,
    };
    const restored = profileFromWire(profileToWire(profile));
    expect(Array.from(restored.timeSec)).toEqual(Array.from(profile.timeSec));
    expect(Array.from(restored.f0Hz)).toEqual(Array.from(profile.f0Hz));
    expect(Array.from(restored.onsetFlux)).toEqual(
      Array.from(profile.onsetFlux),
    );
  });
});

describe("SequenceFeatureService", () => {
  test("returns null when extension reports no profile", async () => {
    const buffer = makeAudioBuffer(44100);
    let capturedRequestId = "";
    const postMessage: PostMessage = (msg) => {
      if (WebviewMessageType.isAnalyzeSequenceFeatures(msg)) {
        capturedRequestId = msg.data.requestId;
        queueMicrotask(() => {
          rpc.handleResponse({
            type: ExtMessageType.SEQUENCE_FEATURES,
            data: { requestId: capturedRequestId },
          });
        });
      }
    };

    const rpc = new PageRpcClient(postMessage);
    const svc = new SequenceFeatureService(buffer, rpc);
    const profile = await svc.analyzeProfile(0.1);
    expect(profile).toBeNull();
  });

  test("caches profile after first analysis", async () => {
    const buffer = makeAudioBuffer(22050);
    const postMessage: PostMessage = (msg) => {
      if (WebviewMessageType.isAnalyzeSequenceFeatures(msg)) {
        const { requestId } = msg.data;
        queueMicrotask(() => {
          rpc.handleResponse({
            type: ExtMessageType.SEQUENCE_FEATURES,
            data: {
              requestId,
              payload: profileToWire({
                timeSec: new Float32Array([0, 0.1]),
                f0Hz: new Float32Array([220, 440]),
                f0Confidence: new Float32Array([0.9, 0.9]),
                onsetFlux: new Float32Array([0, 0.3]),
                sampleRate: 44100,
                hopSec: 0.1,
              }),
            },
          });
        });
      }
    };

    const rpc = new PageRpcClient(postMessage);
    const svc = new SequenceFeatureService(buffer, rpc);
    const first = await svc.analyzeProfile(0.1);
    const second = await svc.analyzeProfile(0.1);
    expect(first).not.toBeNull();
    expect(second).toBe(first);
  });
});

test("disposal sends cancellation only for its own request and ignores late results", async () => {
  const post = jest.fn();
  const rpc = new PageRpcClient(post);
  const first = new SequenceFeatureService(makeAudioBuffer(44100), rpc);
  const second = new SequenceFeatureService(makeAudioBuffer(44100), rpc);
  const firstResult = first.analyzeProfile();
  const firstId = post.mock.calls[0][0].data.requestId;
  const secondResult = second.analyzeProfile();
  const secondId = post.mock.calls[1][0].data.requestId;
  first.dispose();
  expect(await firstResult).toBeNull();
  expect(post.mock.calls[2][0]).toEqual({
    type: WebviewMessageType.CANCEL_ANALYSIS,
    data: { requestId: firstId },
  });
  rpc.handleResponse({
    type: ExtMessageType.SEQUENCE_FEATURES,
    data: { requestId: firstId, error: "obsolete failure" },
  });
  rpc.handleResponse({
    type: ExtMessageType.SEQUENCE_FEATURES,
    data: { requestId: secondId },
  });
  expect(await secondResult).toBeNull();
  second.dispose();
  expect(post).toHaveBeenCalledTimes(3);
});

test("failed sends settle immediately and permit a fresh request", async () => {
  const post = jest.fn().mockImplementationOnce(() => {
    throw new Error("send failed");
  });
  const rpc = new PageRpcClient(post);
  const service = new SequenceFeatureService(makeAudioBuffer(44100), rpc);
  await expect(service.analyzeProfile()).rejects.toThrow("send failed");
  const result = service.analyzeProfile();
  const requestId = post.mock.calls[1][0].data.requestId;
  rpc.handleResponse({
    type: ExtMessageType.SEQUENCE_FEATURES,
    data: { requestId },
  });
  expect(await result).toBeNull();
  service.dispose();
  expect(post).toHaveBeenCalledTimes(2);
});

test("analysis timeout cancels host work and permits a retry", async () => {
  jest.useFakeTimers();
  try {
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const service = new SequenceFeatureService(makeAudioBuffer(44100), rpc);
    const result = service.analyzeProfile();
    const failed = expect(result).rejects.toThrow("timed out");
    const oldId = post.mock.calls[0][0].data.requestId;
    jest.advanceTimersByTime(10 * 60 * 1000);
    await failed;
    expect(post.mock.calls[1][0]).toEqual({
      type: WebviewMessageType.CANCEL_ANALYSIS,
      data: { requestId: oldId },
    });
    expect(
      rpc.handleResponse({
        type: ExtMessageType.SEQUENCE_FEATURES,
        data: { requestId: oldId },
      }),
    ).toBe(false);
    const next = service.analyzeProfile();
    const requestId = post.mock.calls[2][0].data.requestId;
    rpc.handleResponse({
      type: ExtMessageType.SEQUENCE_FEATURES,
      data: { requestId },
    });
    expect(await next).toBeNull();
    service.dispose();
    rpc.dispose();
  } finally {
    jest.useRealTimers();
  }
});

test("harmonics require a worker and never fall back to the host", async () => {
  const post = jest.fn();
  const rpc = new PageRpcClient(post);
  const service = new SequenceFeatureService(makeAudioBuffer(44100), rpc);
  await expect(service.analyzeHarmonics()).rejects.toThrow(
    "requires the background worker",
  );
  expect(post).not.toHaveBeenCalled();
  service.dispose();
  rpc.dispose();
});

test("worker failure falls back once for F0 but not for harmonics", async () => {
  const analyze = jest
    .spyOn(SequenceWorkerClient.prototype, "analyze")
    .mockRejectedValue(new Error("worker failed"));
  const warning = jest.spyOn(console, "warn").mockImplementation(() => {});
  const post = jest.fn();
  const rpc = new PageRpcClient(post);
  const service = new SequenceFeatureService(
    makeAudioBuffer(44100),
    rpc,
    undefined,
    { sequenceWorkerUri: "worker", essentiaWasmUri: "wasm" },
  );
  const pending = service.analyzeProfile();
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
  }
  expect(post).toHaveBeenCalledTimes(1);
  rpc.handleResponse({
    type: ExtMessageType.SEQUENCE_FEATURES,
    data: { requestId: post.mock.calls[0][0].data.requestId },
  });
  await expect(pending).resolves.toBeNull();
  await expect(service.analyzeHarmonics()).rejects.toThrow("worker failed");
  expect(post).toHaveBeenCalledTimes(1);
  service.dispose();
  rpc.dispose();
  analyze.mockRestore();
  warning.mockRestore();
});

test("worker harmonic requests deduplicate and preserve the normal profile cache", async () => {
  const profile: SequenceFeatureProfile = {
    timeSec: new Float32Array([0]),
    f0Hz: new Float32Array([440]),
    f0Confidence: new Float32Array([1]),
    onsetFlux: new Float32Array([0]),
    sampleRate: 44100,
    hopSec: 0.05,
  };
  const harmonic = {
    chroma: new Float32Array(12),
    chromaTimeSec: new Float32Array([0]),
    melodyHz: new Float32Array([440]),
    melodyConfidence: new Float32Array([1]),
    melodyHopSec: 128 / 44100,
  };
  const analyze = jest
    .spyOn(SequenceWorkerClient.prototype, "analyze")
    .mockResolvedValueOnce(profileToWire(profile))
    .mockResolvedValueOnce(profileToWire({ ...profile, harmonic }));
  const post = jest.fn();
  const rpc = new PageRpcClient(post);
  const service = new SequenceFeatureService(
    makeAudioBuffer(44100),
    rpc,
    undefined,
    { sequenceWorkerUri: "worker", essentiaWasmUri: "wasm" },
  );
  try {
    const normal = await service.analyzeProfile();
    const first = service.analyzeHarmonics();
    expect(service.analyzeHarmonics()).toBe(first);
    const result = await first;
    expect(result?.harmonic?.melodyHz[0]).toBe(440);
    expect(await service.analyzeHarmonics()).toBe(result);
    expect(await service.analyzeProfile()).toBe(normal);
    expect(analyze).toHaveBeenCalledTimes(2);
    expect(analyze.mock.calls[1][5]).toBe(true);
    expect(post).not.toHaveBeenCalled();
  } finally {
    service.dispose();
    rpc.dispose();
    analyze.mockRestore();
  }
});

// ---------------------------------------------------------------------------
// FOA monitor option
// ---------------------------------------------------------------------------

type FakeSettingsSource = EventTarget & {
  foaMonitorSettings: Readonly<{
    mode: "off" | "stereo" | "binaural";
    order: "WYZX" | "WXYZ";
    normalization: "SN3D" | "N3D";
    yawDeg: number;
    pitchDeg: number;
  }>;
};

function foaSettingsSource(
  initial: Partial<FakeSettingsSource["foaMonitorSettings"]> = {},
): FakeSettingsSource {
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

function foaAudioBuffer(
  channels: number,
  length: number,
  fill: (ch: number, i: number) => number,
): AudioBuffer {
  return {
    duration: length / 48000,
    sampleRate: 48000,
    numberOfChannels: channels,
    length,
    getChannelData: (ch: number) =>
      Float32Array.from({ length }, (_, i) => fill(ch, i)),
    copyFromChannel: () => {},
    copyToChannel: () => {},
  } as unknown as AudioBuffer;
}

function fakeProvider(
  left: Float32Array,
  right: Float32Array,
  program: "stereo" | "binaural" = "stereo",
) {
  const calls: Array<{ program: string; settings: unknown }> = [];
  return {
    calls,
    revision: 1,
    request: (requested: "stereo" | "binaural", settings: unknown) => {
      calls.push({ program: requested, settings });
      return Promise.resolve({
        status: "ready" as const,
        render: {
          program,
          settings: settings as never,
          key: `${program}|WYZX|SN3D`,
          revision: 1,
          sampleRate: 48000,
          length: left.length,
          left,
          right,
        },
      });
    },
  };
}

describe("SequenceFeatureService — FOA monitor samples", () => {
  test("off keeps the legacy ch0/ch1 downmix and never calls the provider", async () => {
    const buffer = foaAudioBuffer(4, 8, (ch) => (ch + 1) * 0.1);
    const provider = fakeProvider(new Float32Array(8), new Float32Array(8));
    const settings = foaSettingsSource({ mode: "off" });
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const service = new SequenceFeatureService(
      buffer,
      rpc,
      undefined,
      {},
      {
        provider,
        settings,
      },
    );
    const pending = service.analyzeProfile(0.1);
    expect(post).toHaveBeenCalledTimes(1);
    // Legacy selection: decoded channels 0 and 1 averaged.
    const sent = new Float32Array(post.mock.calls[0][0].data.samples);
    expect(sent[0]).toBeCloseTo((0.1 + 0.2) / 2, 6);
    rpc.handleResponse({
      type: ExtMessageType.SEQUENCE_FEATURES,
      data: { requestId: post.mock.calls[0][0].data.requestId },
    });
    await pending;
    expect(provider.calls).toHaveLength(0);
    service.dispose();
    rpc.dispose();
  });

  test("stereo analyses (L+R)/2 of the render, never W or the raw channels", async () => {
    // Render L/R carry a stereo image; decoded W and X are both 1.
    const left = Float32Array.from([0.8, 0.6, 0.4, 0.2]);
    const right = Float32Array.from([-0.8, -0.6, -0.4, -0.2]);
    const buffer = foaAudioBuffer(4, 4, () => 1);
    const provider = fakeProvider(left, right);
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const service = new SequenceFeatureService(
      buffer,
      rpc,
      undefined,
      {},
      {
        provider,
        settings: foaSettingsSource({ mode: "stereo" }),
      },
    );
    expect(service.usesMonitorRender).toBe(true);
    const pending = service.analyzeProfile(0.1);
    await Promise.resolve();
    await Promise.resolve();
    const sent = new Float32Array(post.mock.calls[0][0].data.samples);
    // (L + R) / 2 cancels to silence: a W/ch0 downmix would be 1 everywhere.
    expect(Array.from(sent)).toEqual([0, 0, 0, 0]);
    rpc.handleResponse({
      type: ExtMessageType.SEQUENCE_FEATURES,
      data: { requestId: post.mock.calls[0][0].data.requestId },
    });
    await pending;
    expect(provider.calls[0].program).toBe("stereo");
    service.dispose();
    rpc.dispose();
  });

  test("binaural passes the current pose through to the provider", async () => {
    const provider = fakeProvider(
      new Float32Array(4),
      new Float32Array(4),
      "binaural",
    );
    const settings = foaSettingsSource({
      mode: "binaural",
      yawDeg: 33,
      pitchDeg: 4,
    });
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const service = new SequenceFeatureService(
      foaAudioBuffer(4, 4, () => 0),
      rpc,
      undefined,
      {},
      { provider, settings },
    );
    void service.analyzeProfile(0.1);
    await Promise.resolve();
    await Promise.resolve();
    expect(provider.calls[0]).toMatchObject({ program: "binaural" });
    const passed = provider.calls[0].settings as {
      yawDeg: number;
      pitchDeg: number;
    };
    expect(passed.yawDeg).toBe(33);
    expect(passed.pitchDeg).toBe(4);
    service.dispose();
    rpc.dispose();
  });

  test("an unavailable render rejects and does not fall back to decoded audio", async () => {
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const service = new SequenceFeatureService(
      foaAudioBuffer(4, 4, () => 1),
      rpc,
      undefined,
      {},
      {
        provider: {
          revision: 1,
          request: () =>
            Promise.resolve({
              status: "unavailable" as const,
              reason: "Binaural FOA renderer unavailable",
              revision: 1,
            }),
        },
        settings: foaSettingsSource({ mode: "binaural" }),
      },
    );
    await expect(service.analyzeProfile(0.1)).rejects.toThrow(/Binaural/);
    expect(post).not.toHaveBeenCalled();
    service.dispose();
    rpc.dispose();
  });

  test("a parameter change cancels in-flight host work and ignores its reply", async () => {
    const left = Float32Array.from([0.5, 0.5]);
    const right = Float32Array.from([0.5, 0.5]);
    const provider = fakeProvider(left, right);
    const settings = foaSettingsSource({ mode: "stereo" });
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const service = new SequenceFeatureService(
      foaAudioBuffer(4, 2, () => 0),
      rpc,
      undefined,
      {},
      { provider, settings },
    );
    const pending = service.analyzeProfile(0.1);
    await Promise.resolve();
    await Promise.resolve();
    const firstId = post.mock.calls[0][0].data.requestId;

    settings.foaMonitorSettings = Object.freeze({
      ...settings.foaMonitorSettings,
      yawDeg: 20,
      mode: "binaural",
    });
    settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));

    // Cancellation went out and the old reply cannot install a profile.
    expect(post.mock.calls[1][0]).toEqual({
      type: WebviewMessageType.CANCEL_ANALYSIS,
      data: { requestId: firstId },
    });
    expect(
      rpc.handleResponse({
        type: ExtMessageType.SEQUENCE_FEATURES,
        data: { requestId: firstId },
      }),
    ).toBe(false);
    await expect(pending).resolves.toBeNull();
    expect(service.analysisRevision).toBeGreaterThan(0);
    service.dispose();
    rpc.dispose();
  });

  test("stale or aborted worker failure never starts the host fallback", async () => {
    let rejectWorker: (error: Error) => void = () => {};
    const analyze = jest
      .spyOn(SequenceWorkerClient.prototype, "analyze")
      .mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            rejectWorker = reject;
          }),
      );
    const provider = fakeProvider(
      Float32Array.from([0.5, 0.5]),
      Float32Array.from([0.5, 0.5]),
    );
    const settings = foaSettingsSource({ mode: "stereo" });
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const service = new SequenceFeatureService(
      foaAudioBuffer(4, 2, () => 0),
      rpc,
      undefined,
      { sequenceWorkerUri: "worker", essentiaWasmUri: "wasm" },
      { provider, settings },
    );
    try {
      const pending = service.analyzeProfile(0.1);
      await Promise.resolve();
      await Promise.resolve();
      // Abort by parameter change, then let the worker fail.
      settings.foaMonitorSettings = Object.freeze({
        ...settings.foaMonitorSettings,
        order: "WXYZ",
      });
      settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
      rejectWorker(new Error("worker failed"));
      await expect(pending).resolves.toBeNull();
      // No host request was posted for the abandoned generation.
      expect(post).not.toHaveBeenCalled();
    } finally {
      service.dispose();
      rpc.dispose();
      analyze.mockRestore();
    }
  });

  test("harmonic data clears on a parameter change and recomputes only on click", async () => {
    const profile: SequenceFeatureProfile = {
      timeSec: new Float32Array([0]),
      f0Hz: new Float32Array([440]),
      f0Confidence: new Float32Array([1]),
      onsetFlux: new Float32Array([0]),
      sampleRate: 44100,
      hopSec: 0.05,
    };
    const harmonic = {
      chroma: new Float32Array(12),
      chromaTimeSec: new Float32Array([0]),
      melodyHz: new Float32Array([440]),
      melodyConfidence: new Float32Array([1]),
      melodyHopSec: 128 / 44100,
    };
    const analyze = jest
      .spyOn(SequenceWorkerClient.prototype, "analyze")
      .mockResolvedValue(profileToWire({ ...profile, harmonic }));
    const settings = foaSettingsSource({ mode: "stereo" });
    const rpc = new PageRpcClient(jest.fn());
    const service = new SequenceFeatureService(
      foaAudioBuffer(4, 2, () => 0),
      rpc,
      undefined,
      { sequenceWorkerUri: "worker", essentiaWasmUri: "wasm" },
      {
        provider: fakeProvider(
          Float32Array.from([0.5, 0.5]),
          Float32Array.from([0.5, 0.5]),
        ),
        settings,
      },
    );
    try {
      await service.analyzeHarmonics();
      expect(analyze).toHaveBeenCalledTimes(1);
      settings.foaMonitorSettings = Object.freeze({
        ...settings.foaMonitorSettings,
        yawDeg: 15,
        mode: "binaural",
      });
      settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
      // Cleared, not carried over, and nothing recomputed automatically: a
      // second call is a fresh click-driven request, not a cache hit.
      expect(service.hasHarmonicCache).toBe(false);
      await service.analyzeHarmonics();
      expect(analyze).toHaveBeenCalledTimes(2);
    } finally {
      service.dispose();
      rpc.dispose();
      analyze.mockRestore();
    }
  });
});

describe("SequenceFeatureService — effective key and hop", () => {
  /** Answer one posted sequence request with a real, cacheable profile. */
  function answer(rpc: PageRpcClient, requestId: string, hopSec: number): void {
    rpc.handleResponse({
      type: ExtMessageType.SEQUENCE_FEATURES,
      data: {
        requestId,
        payload: profileToWire({
          timeSec: new Float32Array([0, hopSec]),
          f0Hz: new Float32Array([440, 440]),
          f0Confidence: new Float32Array([1, 1]),
          onsetFlux: new Float32Array([0, 0.5]),
          sampleRate: 48000,
          hopSec,
        }),
      },
    });
  }

  test("the same samples at two hops are cached separately", async () => {
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const service = new SequenceFeatureService(
      foaAudioBuffer(4, 8, () => 0),
      rpc,
      undefined,
      {},
      {
        provider: fakeProvider(new Float32Array(8), new Float32Array(8)),
        settings: foaSettingsSource({ mode: "stereo" }),
      },
    );
    try {
      const coarse = service.analyzeProfile(0.1);
      await Promise.resolve();
      await Promise.resolve();
      answer(rpc, post.mock.calls[0][0].data.requestId, 0.1);
      const coarseProfile = await coarse;
      expect(post).toHaveBeenCalledTimes(1);

      // A different hop is a different measurement, not a cache hit.
      const fine = service.analyzeProfile(0.02);
      await Promise.resolve();
      await Promise.resolve();
      expect(post).toHaveBeenCalledTimes(2);
      expect(post.mock.calls[1][0].data.hopSec).toBe(0.02);
      answer(rpc, post.mock.calls[1][0].data.requestId, 0.02);
      const fineProfile = await fine;
      expect(fineProfile).not.toBe(coarseProfile);
      expect(fineProfile?.hopSec).toBe(0.02);

      // Re-asking for the hop that produced the cached numbers is a cache hit.
      expect(await service.analyzeProfile(0.02)).toBe(fineProfile);
      expect(post).toHaveBeenCalledTimes(2);
    } finally {
      service.dispose();
      rpc.dispose();
    }
  });

  test("off-order and stereo pose changes neither invalidate nor restart", async () => {
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const settings = foaSettingsSource({ mode: "off" });
    const service = new SequenceFeatureService(
      foaAudioBuffer(4, 8, () => 0),
      rpc,
      undefined,
      {},
      {
        provider: fakeProvider(new Float32Array(8), new Float32Array(8)),
        settings,
      },
    );
    const invalidations: number[] = [];
    service.addEventListener(SEQUENCE_ANALYSIS_INVALIDATED, ((
      event: CustomEvent<{ revision: number }>,
    ) => {
      invalidations.push(event.detail.revision);
    }) as EventListener);
    try {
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

      settings.foaMonitorSettings = Object.freeze({
        ...settings.foaMonitorSettings,
        yawDeg: 40,
      });
      settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
      expect(invalidations).toHaveLength(1);

      // Binaural pose changes the rendered samples, so it must invalidate.
      settings.foaMonitorSettings = Object.freeze({
        ...settings.foaMonitorSettings,
        mode: "binaural",
      });
      settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
      settings.foaMonitorSettings = Object.freeze({
        ...settings.foaMonitorSettings,
        yawDeg: 80,
      });
      settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
      expect(invalidations).toHaveLength(3);
    } finally {
      service.dispose();
      rpc.dispose();
    }
  });

  test("going off asks the provider to drop queued FOA work", () => {
    let cancels = 0;
    const settings = foaSettingsSource({ mode: "binaural" });
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const service = new SequenceFeatureService(
      foaAudioBuffer(4, 8, () => 0),
      rpc,
      undefined,
      {},
      {
        provider: {
          revision: 1,
          request: () => Promise.resolve({ status: "cancelled", revision: 1 }),
          cancelQueued: () => {
            cancels += 1;
            return true;
          },
        },
        settings,
      },
    );
    try {
      settings.foaMonitorSettings = Object.freeze({
        ...settings.foaMonitorSettings,
        mode: "off",
      });
      settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
      expect(cancels).toBe(1);

      // A pose change while off is a no-op and must not cancel again.
      settings.foaMonitorSettings = Object.freeze({
        ...settings.foaMonitorSettings,
        yawDeg: 10,
      });
      settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
      expect(cancels).toBe(1);
    } finally {
      service.dispose();
      rpc.dispose();
    }
  });

  test("routes both F0/Onset and Harmonic to Extension Host Rust first when rustEngineAvailable is true", async () => {
    const workerSpy = jest
      .spyOn(SequenceWorkerClient.prototype, "analyze")
      .mockRejectedValue(
        new Error("worker should not be used when Rust host succeeds"),
      );
    const sent: unknown[] = [];
    const rpc = new PageRpcClient((msg) => {
      sent.push(msg);
      if (WebviewMessageType.isAnalyzeSequenceFeatures(msg)) {
        const wire = profileToWire({
          timeSec: new Float32Array([0.1, 0.2]),
          f0Hz: new Float32Array([220, 440]),
          f0Confidence: new Float32Array([0.9, 0.9]),
          onsetFlux: new Float32Array([0.1, 0.5]),
          sampleRate: 44100,
          hopSec: msg.data.hopSec,
          ...(msg.data.harmonic
            ? {
                harmonic: {
                  chroma: new Float32Array(24),
                  chromaTimeSec: new Float32Array([0, 0.05]),
                  melodyHz: new Float32Array([440, 440]),
                  melodyConfidence: new Float32Array([0.9, 0.9]),
                  melodyHopSec: 128 / 44100,
                },
              }
            : {}),
        });
        rpc.handleResponse({
          type: ExtMessageType.SEQUENCE_FEATURES,
          data: { requestId: msg.data.requestId, payload: wire },
        });
      }
    });
    const service = new SequenceFeatureService(
      makeAudioBuffer(44100),
      rpc,
      undefined,
      {
        sequenceWorkerUri: "https://example.test/sequenceWorker.js",
        essentiaWasmUri: "https://example.test/essentia.wasm",
        rustEngineAvailable: true,
      },
    );
    try {
      const seq = await service.analyzeProfile(0.1);
      expect(seq?.f0Hz[0]).toBeCloseTo(220, 3);
      const harm = await service.analyzeHarmonics();
      expect(harm?.harmonic?.melodyHz[0]).toBeCloseTo(440, 3);
      expect(workerSpy).not.toHaveBeenCalled();
      expect(sent).toHaveLength(2);
    } finally {
      service.dispose();
      rpc.dispose();
      workerSpy.mockRestore();
    }
  });

  test("falls back to browser worker when rustEngineAvailable is false or host returns null", async () => {
    const wire = profileToWire({
      timeSec: new Float32Array([0.1]),
      f0Hz: new Float32Array([330]),
      f0Confidence: new Float32Array([0.85]),
      onsetFlux: new Float32Array([0.2]),
      sampleRate: 44100,
      hopSec: 0.1,
    });
    const workerSpy = jest
      .spyOn(SequenceWorkerClient.prototype, "analyze")
      .mockResolvedValue(wire);

    const webPost = jest.fn();
    const webRpc = new PageRpcClient(webPost);
    const webService = new SequenceFeatureService(
      makeAudioBuffer(44100),
      webRpc,
      undefined,
      {
        sequenceWorkerUri: "https://example.test/sequenceWorker.js",
        essentiaWasmUri: "https://example.test/essentia.wasm",
        rustEngineAvailable: false,
      },
    );
    try {
      const profile = await webService.analyzeProfile(0.1);
      expect(profile?.f0Hz[0]).toBeCloseTo(330, 3);
      expect(workerSpy).toHaveBeenCalledTimes(1);
      expect(webPost).not.toHaveBeenCalled();
    } finally {
      webService.dispose();
      webRpc.dispose();
    }

    const hostNullRpc = new PageRpcClient((msg) => {
      if (WebviewMessageType.isAnalyzeSequenceFeatures(msg)) {
        hostNullRpc.handleResponse({
          type: ExtMessageType.SEQUENCE_FEATURES,
          data: { requestId: msg.data.requestId, payload: undefined },
        });
      }
    });
    const fallbackService = new SequenceFeatureService(
      makeAudioBuffer(44100),
      hostNullRpc,
      undefined,
      {
        sequenceWorkerUri: "https://example.test/sequenceWorker.js",
        essentiaWasmUri: "https://example.test/essentia.wasm",
        rustEngineAvailable: true,
      },
    );
    try {
      const profile = await fallbackService.analyzeProfile(0.1);
      expect(profile?.f0Hz[0]).toBeCloseTo(330, 3);
      expect(workerSpy).toHaveBeenCalledTimes(2);
    } finally {
      fallbackService.dispose();
      hostNullRpc.dispose();
      workerSpy.mockRestore();
    }
  });
});
