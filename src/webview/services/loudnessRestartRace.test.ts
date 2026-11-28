/**
 * Cross-service regression for the Loudness analysis restart race.
 *
 * These tests use the real `LoudnessService` and `SequenceFeatureService` with
 * their real `PS_UPDATE_FOA_MONITOR` registrations. Only the DSP boundaries are
 * stubbed: the loudness worklet pass, the sequence provider render and the host
 * RPC transport. The construction order mirrors the planned `webview.ts` wiring
 * (LoudnessService first), which is what makes the ordering bug reproducible.
 */
import LoudnessService from "./loudnessService";
import SequenceFeatureService from "./sequenceFeatureService";
import LoudnessAnalysisState from "../components/loudness/loudnessAnalysisState";
import { PageRpcClient } from "./pageRpcClient";
import {
  BINAURAL_UNAVAILABLE_REASON,
  type OfflineMonitorRender,
  type OfflineMonitorRenderProvider,
  type OfflineMonitorRenderResult,
} from "./offlineMonitorProgramService";
import type { FoaMonitorSettings } from "../types/foaMonitor";
import {
  ExtMessageType,
  WebviewMessageType,
  type PostMessage,
} from "../../message";
import { EventType } from "../events";
import { profileToWire } from "../../shared/sequenceFeatureCompute";
import { MockAudioBuffer } from "../../__mocks__/helper";

type SettingsValue = Readonly<FoaMonitorSettings>;

class FakeSettingsSource extends EventTarget {
  public constructor(private _value: SettingsValue) {
    super();
  }

  public get foaMonitorSettings(): SettingsValue {
    return this._value;
  }

  /** Apply a patch and dispatch synchronously, like `PlayerSettingsService`. */
  public apply(patch: Partial<FoaMonitorSettings>): void {
    this._value = Object.freeze({ ...this._value, ...patch });
    this.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
  }
}

function baseSettings(
  overrides: Partial<FoaMonitorSettings> = {},
): SettingsValue {
  return Object.freeze({
    mode: "off" as const,
    order: "WYZX" as const,
    normalization: "SN3D" as const,
    yawDeg: 0,
    pitchDeg: 0,
    ...overrides,
  });
}

/** Deterministic rendered pair derived from the requested program and pose. */
function renderFor(
  program: "stereo" | "binaural",
  settings: SettingsValue,
): OfflineMonitorRender {
  const length = 32;
  const seed = program === "binaural" ? 0.8 + settings.yawDeg / 1000 : 0.2;
  return {
    program,
    settings,
    key: `${program}|${settings.order}|${settings.normalization}|${settings.yawDeg}`,
    revision: 1,
    sampleRate: 48000,
    length,
    left: Float32Array.from({ length }, () => seed),
    right: Float32Array.from({ length }, () => seed),
  };
}

interface StubProvider extends OfflineMonitorRenderProvider {
  readonly requests: Array<{ program: string; settings: SettingsValue }>;
  readonly cancelCalls: () => number;
  readonly resolvePending: () => void;
  readonly mode: "auto" | "manual" | "unavailable";
  readonly setMode: (mode: "auto" | "manual" | "unavailable") => void;
}

function stubProvider(): StubProvider {
  const requests: Array<{ program: string; settings: SettingsValue }> = [];
  const pending: Array<() => void> = [];
  let mode: "auto" | "manual" | "unavailable" = "auto";
  let cancels = 0;
  return {
    requests,
    revision: 1,
    get mode() {
      return mode;
    },
    setMode: (next) => {
      mode = next;
    },
    cancelCalls: () => cancels,
    resolvePending: () => {
      const next = pending.shift();
      next?.();
    },
    cancelQueued: () => {
      cancels += 1;
      return true;
    },
    request(program, settings) {
      requests.push({ program, settings });
      if (mode === "unavailable") {
        return Promise.resolve<OfflineMonitorRenderResult>({
          status: "unavailable",
          reason: BINAURAL_UNAVAILABLE_REASON,
          revision: 1,
        });
      }
      const result = {
        status: "ready" as const,
        render: renderFor(program, settings),
      };
      if (mode === "auto") {
        return Promise.resolve<OfflineMonitorRenderResult>(result);
      }
      return new Promise<OfflineMonitorRenderResult>((resolve) => {
        pending.push(() => resolve(result));
      });
    },
  };
}

function audioBuffer(seconds = 0.5, channels = 4): AudioBuffer {
  return new MockAudioBuffer(
    channels,
    Math.round(48000 * seconds),
    48000,
  ) as unknown as AudioBuffer;
}

interface Harness {
  settings: FakeSettingsSource;
  provider: StubProvider;
  state: LoudnessAnalysisState;
  loudness: LoudnessService;
  sequence: SequenceFeatureService;
  rpc: PageRpcClient;
  posted: Array<{ type: string; data: Record<string, unknown> }>;
  workletCalls: Array<{ left: Float32Array; hopSec: number }>;
  dispose: () => void;
}

/**
 * Build the services in the planned webview order: LoudnessService registers
 * its settings listener before SequenceFeatureService does.
 */
function harness(initial: Partial<FoaMonitorSettings> = {}): Harness {
  const settings = new FakeSettingsSource(baseSettings(initial));
  const provider = stubProvider();
  const posted: Array<{ type: string; data: Record<string, unknown> }> = [];
  const post: PostMessage = (message) => {
    posted.push(
      message as unknown as { type: string; data: Record<string, unknown> },
    );
  };
  const rpc = new PageRpcClient(post);
  const buffer = audioBuffer();
  const workletCalls: Array<{ left: Float32Array; hopSec: number }> = [];

  const loudness = new LoudnessService(buffer, {
    provider,
    settings,
    createStereoBuffer: (left, right, sampleRate) =>
      asBuffer(left, right, sampleRate),
    runWorkletPass: async (passBuffer, hopSec) => {
      const left = passBuffer.getChannelData(0);
      workletCalls.push({ left: left.slice(), hopSec });
      const level = left[0] ?? 0;
      const frames = 2;
      return {
        timeSec: Float32Array.from({ length: frames }, (_, i) => i * 0.1),
        momentaryLufs: Float32Array.from({ length: frames }, () => level * 100),
        shortTermLufs: Float32Array.from({ length: frames }, () => level * 100),
        truePeakDbTp: Float32Array.from({ length: frames }, () => level * 100),
        integratedLufs: level * 100,
        loudnessRangeLu: 1,
        maxTruePeakDbTp: level * 100,
        plrLu: 0,
      };
    },
  });

  const sequence = new SequenceFeatureService(
    buffer,
    rpc,
    undefined,
    {},
    { provider, settings },
  );

  const state = new LoudnessAnalysisState({
    settings,
    services: { loudness, sequence },
  });

  return {
    settings,
    provider,
    state,
    loudness,
    sequence,
    rpc,
    posted,
    workletCalls,
    dispose: () => {
      state.dispose();
      sequence.dispose();
      loudness.dispose();
      rpc.dispose();
    },
  };
}

function asBuffer(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
): AudioBuffer {
  const buffer = new MockAudioBuffer(2, left.length, sampleRate);
  buffer.copyToChannel(left, 0);
  buffer.copyToChannel(right, 1);
  return buffer as unknown as AudioBuffer;
}

/** Flush microtasks and pending immediate work. */
async function settle(rounds = 12): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

/**
 * Drive analysis to quiescence.
 *
 * The sequence lane posts a host RPC, so awaiting `ensureLoaded()` alone would
 * block on a reply the test itself must send. This answers each request as it
 * appears, flushing microtasks between rounds.
 */
async function drive(h: Harness, f0 = 440, rounds = 40): Promise<void> {
  const pending = h.state.ensureLoaded().catch(() => undefined);
  for (let i = 0; i < rounds; i++) {
    answerSequenceRequests(h, f0);
    await settle(4);
  }
  answerSequenceRequests(h, f0);
  await pending;
  answerSequenceRequests(h, f0);
  await settle();
}

/** Answer every sequence host request with a profile of distinct F0 values. */
function answerSequenceRequests(h: Harness, f0 = 440): void {
  for (const message of h.posted) {
    if (
      message.type !== WebviewMessageType.ANALYZE_SEQUENCE_FEATURES ||
      message.data.answered
    ) {
      continue;
    }
    message.data.answered = true;
    h.rpc.handleResponse({
      type: ExtMessageType.SEQUENCE_FEATURES,
      data: {
        requestId: message.data.requestId as string,
        payload: profileToWire({
          timeSec: new Float32Array([0, 0.1]),
          f0Hz: new Float32Array([f0, f0]),
          f0Confidence: new Float32Array([1, 1]),
          onsetFlux: new Float32Array([0, 0.5]),
          sampleRate: 44100,
          hopSec: 0.1,
        }),
      },
    });
  }
}

describe("Loudness restart race across real services", () => {
  test("a stereo change publishes both lanes instead of losing F0/onset", async () => {
    const h = harness();
    try {
      await drive(h);
      expect(h.state.snapshot.loudnessStatus).toBe("ready");
      expect(h.state.snapshot.sequenceStatus).toBe("ready");

      h.settings.apply({ mode: "stereo" });
      // The UI clears synchronously, before any restart is allowed to run.
      expect(h.state.loudnessProfile).toBeNull();
      expect(h.state.sequenceProfile).toBeNull();
      await drive(h);

      // The restarted work belongs to the newest generation: no lane may be
      // left in the analysing state or claiming sequence unavailability.
      expect(h.state.snapshot.loudnessStatus).toBe("ready");
      expect(h.state.snapshot.sequenceStatus).toBe("ready");
      expect(h.state.sequenceProfile).not.toBeNull();
      expect(h.state.snapshot.sequenceMessage).toBeNull();
    } finally {
      h.dispose();
    }
  });

  test("the newest render reaches both lanes after stereo -> binaural -> off", async () => {
    const h = harness();
    try {
      await drive(h);

      h.settings.apply({ mode: "stereo" });
      await drive(h);
      expect(h.workletCalls[h.workletCalls.length - 1].left[0]).toBeCloseTo(
        0.2,
        6,
      );

      h.settings.apply({
        mode: "binaural",
        yawDeg: 100,
        pitchDeg: -10,
      });
      await drive(h);
      // Binaural at yaw 100 renders 0.8 + 0.1 = 0.9.
      expect(h.workletCalls[h.workletCalls.length - 1].left[0]).toBeCloseTo(
        0.9,
        6,
      );
      expect(h.state.snapshot.loudnessStatus).toBe("ready");
      expect(h.state.snapshot.sequenceStatus).toBe("ready");
      expect(h.state.snapshot.label).toContain("yaw 100°");

      h.settings.apply({ mode: "off" });
      await drive(h);

      // Off analyses the decoded source again; both lanes publish.
      expect(h.state.snapshot.loudnessStatus).toBe("ready");
      expect(h.state.snapshot.sequenceStatus).toBe("ready");
      expect(h.state.snapshot.label).toBe("Source");
      expect(h.state.sequenceProfile).not.toBeNull();
    } finally {
      h.dispose();
    }
  });

  test("rapid distinct changes restart once for the final settings", async () => {
    const h = harness();
    try {
      await drive(h);
      const before = h.workletCalls.length;

      h.settings.apply({ mode: "stereo" });
      h.settings.apply({ mode: "binaural", yawDeg: 40 });
      h.settings.apply({ mode: "off" });
      await settle();
      answerSequenceRequests(h);
      await settle();

      // One restart for the settled state, not one per intermediate step.
      expect(h.workletCalls.length).toBe(before + 1);
      expect(h.state.snapshot.label).toBe("Source");
      expect(h.state.snapshot.loudnessStatus).toBe("ready");
      expect(h.state.snapshot.sequenceStatus).toBe("ready");
    } finally {
      h.dispose();
    }
  });

  test("disposing during a pending restart cancels it", async () => {
    const h = harness();
    await drive(h);
    const before = h.workletCalls.length;

    h.settings.apply({ mode: "stereo" });
    h.dispose();
    await settle(20);

    expect(h.workletCalls.length).toBe(before);
    expect(h.state.loudnessProfile).toBeNull();
  });

  test("a binaural render failure surfaces as unavailable, not a stale profile", async () => {
    const h = harness();
    try {
      await drive(h);
      expect(h.state.snapshot.loudnessStatus).toBe("ready");

      h.provider.setMode("unavailable");
      h.settings.apply({ mode: "binaural" });
      await settle();

      expect(h.state.loudnessProfile).toBeNull();
      expect(h.state.snapshot.loudnessStatus).toBe("error");
      expect(h.state.snapshot.loudnessMessage).toMatch(/unavailable/i);
    } finally {
      h.dispose();
    }
  });

  test("off-order and stereo pose changes do not restart without sample changes", async () => {
    const h = harness();
    try {
      await drive(h);

      const workletBefore = h.workletCalls.length;
      const requestsBefore = h.provider.requests.length;

      // Order is irrelevant while the monitor is off.
      h.settings.apply({ order: "WXYZ" });
      await settle();
      expect(h.workletCalls.length).toBe(workletBefore);

      h.settings.apply({ mode: "stereo" });
      await drive(h);
      const workletAfterStereo = h.workletCalls.length;
      const requestsAfterStereo = h.provider.requests.length;

      // The fixed stereo matrix has no head pose: these must not re-render.
      h.settings.apply({ yawDeg: 45 });
      await settle();
      h.settings.apply({ pitchDeg: -20 });
      await settle();

      expect(h.workletCalls.length).toBe(workletAfterStereo);
      expect(h.provider.requests.length).toBe(requestsAfterStereo);
      expect(h.provider.requests.length).toBeGreaterThan(requestsBefore);
      // And the numbers are still there: no spurious invalidation.
      expect(h.state.snapshot.loudnessStatus).toBe("ready");
    } finally {
      h.dispose();
    }
  });

  test("going off cancels queued FOA work without aborting the running render", async () => {
    const h = harness();
    try {
      await drive(h);

      h.provider.setMode("manual");
      h.settings.apply({ mode: "binaural" });
      await settle();
      const cancelsBefore = h.provider.cancelCalls();

      h.settings.apply({ mode: "off" });
      await settle();
      expect(h.provider.cancelCalls()).toBeGreaterThan(cancelsBefore);

      // The superseded render still resolves; its output must not be published
      // as an FOA result while the monitor is off.
      h.provider.resolvePending();
      answerSequenceRequests(h);
      await settle();
      expect(h.state.snapshot.label).toBe("Source");
      expect(h.state.snapshot.loudnessStatus).toBe("ready");
    } finally {
      h.dispose();
    }
  });
});
