import OfflineMonitorProgramService, {
  BINAURAL_UNAVAILABLE_REASON,
  OFFLINE_MONITOR_POSE_DEBOUNCE_MS,
  activeMonitorProgram,
  foaAnalysisLabel,
  monitorRenderKey,
  type OfflineMonitorRenderResult,
} from "./offlineMonitorProgramService";
import {
  FOA_MONITOR_DEFAULT_SETTINGS,
  sanitizeFoaMonitorSettings,
  type FoaMonitorSettings,
  type OfflineMonitorProgram,
} from "../types/foaMonitor";
import type { FoaOmnitoneRenderer } from "../utils/foaRenderGraph";
import { MockAudioBuffer } from "../../__mocks__/helper";

/**
 * Deterministic offline render engine.
 *
 * It evaluates the gain graph the provider builds (`FoaMonitorGraph` plus
 * `connectFoaStereoOutput`) channel by channel, so the stereo assertions below
 * check the real decode matrix instead of a stubbed output. It is a fake, not
 * Web Audio: it proves wiring and matrix arithmetic, not audible output.
 */

interface Connection {
  target: FakeNode;
  output: number;
  input: number;
}

class FakeParam {
  value = 1;
  cancelScheduledValues(): void {}
  setValueAtTime(value: number): void {
    this.value = value;
  }
  linearRampToValueAtTime(value: number): void {
    this.value = value;
  }
}

class FakeNode {
  connections: Connection[] = [];
  channelInterpretation: ChannelInterpretation = "speakers";

  constructor(readonly kind: string) {}

  connect(target: FakeNode, output = 0, input = 0): void {
    this.connections.push({ target, output, input });
  }

  disconnect(): void {
    this.connections = [];
  }
}

class FakeGain extends FakeNode {
  readonly gain = new FakeParam();
  channelCount = 2;
  channelCountMode: ChannelCountMode = "max";

  constructor() {
    super("gain");
  }
}

class FakeSplitter extends FakeNode {
  constructor(readonly outputs: number) {
    super("splitter");
  }
}

class FakeMerger extends FakeNode {
  constructor(
    readonly inputs: number,
    readonly forcedChannels?: number,
  ) {
    super("merger");
    this.channelInterpretation = "discrete";
  }
}

class FakeSource extends FakeNode {
  buffer: AudioBuffer | null = null;
  started = false;

  constructor() {
    super("source");
  }

  start(): void {
    this.started = true;
  }

  stop(): void {}
}

class FakeDestination extends FakeNode {
  constructor(readonly channels: number) {
    super("destination");
  }
}

type Streams = Float32Array[][];

function sumStreams(streams: Streams, forced?: number): Float32Array[] {
  const channelCount = Math.max(
    forced ?? 0,
    ...streams.map((channels) => channels.length),
    1,
  );
  const length = streams.reduce(
    (max, channels) => Math.max(max, channels[0]?.length ?? 0),
    0,
  );
  const out: Float32Array[] = [];
  for (let c = 0; c < channelCount; c++) {
    const channel = new Float32Array(length);
    for (const channels of streams) {
      const source = channels[c] ?? channels[0];
      if (!source) {
        continue;
      }
      for (let i = 0; i < length; i++) {
        channel[i] += source[i] ?? 0;
      }
    }
    out.push(channel);
  }
  return out;
}

class FakeOfflineContext {
  readonly sampleRate: number;
  readonly length: number;
  readonly destination: FakeDestination;
  readonly gains: FakeGain[] = [];
  readonly splitters: FakeSplitter[] = [];
  readonly mergers: FakeMerger[] = [];
  readonly sources: FakeSource[] = [];
  readonly nodes: FakeNode[] = [];
  currentTime = 0;
  startCalls = 0;
  /** Optional latch: a manual render settles only when the test releases it. */
  gate?: Promise<void>;

  private readonly _cache = new Map<FakeNode, Streams>();

  constructor(channels: number, length: number, sampleRate: number) {
    this.length = length;
    this.sampleRate = sampleRate;
    this.destination = new FakeDestination(channels);
  }

  createGain(): FakeGain {
    const node = new FakeGain();
    this.gains.push(node);
    this.nodes.push(node);
    return node;
  }

  createChannelSplitter(outputs: number): FakeSplitter {
    const node = new FakeSplitter(outputs);
    this.splitters.push(node);
    this.nodes.push(node);
    return node;
  }

  createChannelMerger(inputs: number, forced?: number): FakeMerger {
    const node = new FakeMerger(inputs, forced);
    this.mergers.push(node);
    this.nodes.push(node);
    return node;
  }

  createBufferSource(): FakeSource {
    const node = new FakeSource();
    this.sources.push(node);
    this.nodes.push(node);
    return node;
  }

  async startRendering(): Promise<{
    numberOfChannels: number;
    length: number;
    sampleRate: number;
    getChannelData(index: number): Float32Array;
  }> {
    this.startCalls += 1;
    if (this.gate) {
      await this.gate;
    }
    const rendered = this._outputs(this.destination)[0] ?? [];
    return {
      numberOfChannels: rendered.length,
      length: rendered[0]?.length ?? 0,
      sampleRate: this.sampleRate,
      getChannelData: (index: number) => rendered[index],
    };
  }

  private _outputs(node: FakeNode): Streams {
    const cached = this._cache.get(node);
    if (cached) {
      return cached;
    }
    const result = this._computeOutputs(node);
    this._cache.set(node, result);
    return result;
  }

  private _incoming(node: FakeNode, input?: number): Streams {
    const streams: Streams = [];
    for (const source of this.nodes) {
      for (const connection of source.connections) {
        if (connection.target !== node) {
          continue;
        }
        if (input !== undefined && connection.input !== input) {
          continue;
        }
        const upstream = this._outputs(source);
        streams.push(upstream[connection.output] ?? []);
      }
    }
    return streams;
  }

  private _mixedInput(node: FakeNode, forced?: number): Float32Array[] {
    return sumStreams(this._incoming(node), forced);
  }

  private _computeOutputs(node: FakeNode): Streams {
    if (node instanceof FakeSource) {
      const buffer = node.buffer;
      if (!buffer) {
        return [[]];
      }
      const channels: Float32Array[] = [];
      for (let c = 0; c < buffer.numberOfChannels; c++) {
        channels.push(buffer.getChannelData(c));
      }
      return [channels];
    }
    if (node instanceof FakeSplitter) {
      const mixed = this._mixedInput(node);
      const outputs: Streams = [];
      for (let index = 0; index < node.outputs; index++) {
        outputs.push([mixed[index] ?? new Float32Array(0)]);
      }
      return outputs;
    }
    if (node instanceof FakeMerger || node instanceof FakeDestination) {
      if (node instanceof FakeDestination) {
        // The destination sums whatever the upstream node presents; a discrete
        // 2-input merger (connectFoaStereoOutput) yields exactly L and R.
        return [this._mixedInput(node, node.channels)];
      }
      const channels: Float32Array[] = [];
      for (let index = 0; index < node.inputs; index++) {
        // A discrete merger writes each input to its own output channel.
        channels.push(
          sumStreams(this._incoming(node, index))[0] ?? new Float32Array(0),
        );
      }
      return [channels];
    }
    if (node instanceof FakeGain) {
      const forced =
        node.channelCountMode === "explicit" ? node.channelCount : undefined;
      const mixed = this._mixedInput(node, forced);
      return [
        mixed.map((channel) => {
          const scaled = new Float32Array(channel.length);
          for (let i = 0; i < channel.length; i++) {
            scaled[i] = channel[i] * node.gain.value;
          }
          return scaled;
        }),
      ];
    }
    return [this._mixedInput(node)];
  }
}

function asOfflineContext(context: FakeOfflineContext): OfflineAudioContext {
  return context as unknown as OfflineAudioContext;
}

interface FakeRenderer {
  input: FakeNode;
  output: FakeNode;
  rotations: ArrayLike<number>[];
  initialize: () => Promise<void>;
  setRotationMatrixFromCamera: (camera: {
    elements: ArrayLike<number>;
  }) => void;
}

/** Binaural stand-in: Omnitone's input merger is folded into two outputs. */
function makeRenderer(context: FakeOfflineContext): FakeRenderer {
  const input = context.createChannelMerger(4);
  const output = context.createChannelMerger(2);
  const rotations: ArrayLike<number>[] = [];
  const renderer: FakeRenderer = {
    input,
    output,
    rotations,
    initialize: async () => {
      const left = context.createGain();
      const right = context.createGain();
      input.connect(left);
      input.connect(right);
      left.connect(output, 0, 0);
      right.connect(output, 0, 1);
    },
    setRotationMatrixFromCamera: (camera) => {
      rotations.push(camera.elements);
    },
  };
  return renderer;
}

/** 4-channel program: W impulse, X/Y/Z distinct so the matrix is observable. */
function makeFoaBuffer(sampleRate = 48000): AudioBuffer {
  const length = 64;
  const buffer = new MockAudioBuffer(4, length, sampleRate);
  const values = [1, 0.5, 0.25, 0.75];
  for (let ch = 0; ch < 4; ch++) {
    const data = buffer.getChannelData(ch);
    data[10] = values[ch];
  }
  return buffer as unknown as AudioBuffer;
}

function settings(
  overrides: Partial<FoaMonitorSettings> = {},
): Readonly<FoaMonitorSettings> {
  return Object.freeze({
    ...sanitizeFoaMonitorSettings({
      ...FOA_MONITOR_DEFAULT_SETTINGS,
      ...overrides,
    }),
  });
}

interface Harness {
  service: OfflineMonitorProgramService;
  contexts: FakeOfflineContext[];
  /** Release the oldest held render (only with `manualRender: true`). */
  releaseRender: () => void;
  renderer: FakeRenderer;
  factoryCalls: number;
}

function harness(
  options: {
    channels?: number;
    buffer?: AudioBuffer;
    poseDebounceMs?: number;
    withRenderer?: boolean;
    /** Hold every render until released, to model a long-running pass. */
    manualRender?: boolean;
  } = {},
): Harness {
  const contexts: FakeOfflineContext[] = [];
  const gates: Array<() => void> = [];
  let factoryCalls = 0;
  const renderers: FakeRenderer[] = [];
  const buffer = options.buffer ?? makeFoaBuffer();
  const service = new OfflineMonitorProgramService(buffer, {
    createContext: (channels, length, sampleRate) => {
      const context = new FakeOfflineContext(channels, length, sampleRate);
      if (options.manualRender) {
        context.gate = new Promise<void>((resolve) => gates.push(resolve));
      }
      contexts.push(context);
      return asOfflineContext(context);
    },
    createOmnitone:
      options.withRenderer === false
        ? undefined
        : () => {
            factoryCalls += 1;
            const context = contexts[contexts.length - 1];
            const renderer = makeRenderer(context);
            renderers.push(renderer);
            return renderer as unknown as FoaOmnitoneRenderer;
          },
    poseDebounceMs: options.poseDebounceMs,
  });
  return {
    service,
    contexts,
    /** Release the oldest held render. */
    releaseRender: () => gates.shift()?.(),
    get renderer() {
      return renderers[0];
    },
    get factoryCalls() {
      return factoryCalls;
    },
  };
}

/** Flush pending microtasks and resolved render promises. */
async function settle(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

function ready(result: OfflineMonitorRenderResult) {
  if (result.status !== "ready") {
    throw new Error(`expected ready, received ${result.status}`);
  }
  return result.render;
}

describe("monitorRenderKey", () => {
  test("includes program, order and normalization only for stereo", () => {
    const base = settings({
      mode: "stereo",
      order: "WYZX",
      normalization: "SN3D",
    });
    expect(monitorRenderKey("stereo", base)).toBe("stereo|WYZX|SN3D");
    expect(
      monitorRenderKey(
        "stereo",
        settings({ mode: "stereo", order: "WXYZ", normalization: "N3D" }),
      ),
    ).toBe("stereo|WXYZ|N3D");
    // Stereo ignores pose: the fixed matrix has no head orientation.
    expect(
      monitorRenderKey("stereo", settings({ mode: "stereo", yawDeg: 40 })),
    ).toBe(monitorRenderKey("stereo", base));
  });

  test("adds the pose for binaural and changes with every angle", () => {
    const base = settings({ mode: "binaural", yawDeg: 0, pitchDeg: 0 });
    const key = monitorRenderKey("binaural", base);
    expect(key).toBe("binaural|WYZX|SN3D|yaw=0|pitch=0");
    expect(
      monitorRenderKey("binaural", settings({ mode: "binaural", yawDeg: 10 })),
    ).not.toBe(key);
    expect(
      monitorRenderKey(
        "binaural",
        settings({ mode: "binaural", pitchDeg: -5 }),
      ),
    ).not.toBe(key);
  });

  test("ignores playback controls that are not part of the FOA contract", () => {
    const base = settings({ mode: "binaural", yawDeg: 12 });
    const noisy = {
      ...base,
      // Cast: playback state (EQ, HPF/LPF, gain, mute, bands, protection) is
      // never part of the effective key even when a caller passes it along.
      eqBypassed: true,
      enableHpf: true,
      hpfFrequency: 120,
      enableLpf: true,
      lpfFrequency: 9000,
      volume: 0.3,
      muted: true,
      monitorBandSoloMask: 3,
      hearingProtectionEnabled: true,
    } as unknown as Readonly<FoaMonitorSettings>;
    expect(monitorRenderKey("binaural", noisy)).toBe(
      monitorRenderKey("binaural", base),
    );
  });
});

describe("analysis labels", () => {
  test("off is the decoded source", () => {
    expect(activeMonitorProgram(settings({ mode: "off" }))).toBeNull();
    expect(foaAnalysisLabel(settings({ mode: "off" }))).toBe("Source");
    expect(foaAnalysisLabel(null)).toBe("Source");
  });

  test("stereo and binaural carry the layout, and binaural adds the pose", () => {
    expect(
      activeMonitorProgram(settings({ mode: "stereo", order: "WXYZ" })),
    ).toBe("stereo");
    expect(
      foaAnalysisLabel(
        settings({ mode: "stereo", order: "WXYZ", normalization: "N3D" }),
      ),
    ).toBe("FOA stereo render · WXYZ · N3D");
    expect(
      foaAnalysisLabel(
        settings({ mode: "binaural", yawDeg: 30, pitchDeg: -12.5 }),
      ),
    ).toBe("FOA binaural render · WYZX · SN3D · yaw 30° · pitch -12.5°");
  });
});

describe("OfflineMonitorProgramService — stereo render", () => {
  test("renders one full-length 2ch context at the source rate", async () => {
    const { service, contexts } = harness();
    const buffer = makeFoaBuffer(44100);
    const local = new OfflineMonitorProgramService(buffer, {
      createContext: (channels, length, sampleRate) => {
        const context = new FakeOfflineContext(channels, length, sampleRate);
        contexts.push(context);
        return asOfflineContext(context);
      },
    });
    try {
      const render = ready(
        await local.request("stereo", settings({ mode: "stereo" })),
      );
      expect(contexts).toHaveLength(1);
      // Exactly one context: 2 channels, the decoded length, the source rate.
      expect(contexts[0].destination.channels).toBe(2);
      expect(contexts[0].length).toBe(buffer.length);
      expect(contexts[0].sampleRate).toBe(44100);
      // No FIR tail: the rendered pair is the decoded duration.
      expect(render.left).toHaveLength(buffer.length);
      expect(render.right).toHaveLength(buffer.length);
      expect(render.sampleRate).toBe(44100);
      expect(render.program).toBe("stereo");
      // The source was started once and the graph rendered exactly once.
      expect(contexts[0].sources[0].started).toBe(true);
      expect(contexts[0].startCalls).toBe(1);
    } finally {
      local.dispose();
      service.dispose();
    }
  });

  test("applies the fixed L/R matrix and never the raw first two channels", async () => {
    const { service } = harness();
    const render = ready(
      await service.request("stereo", settings({ mode: "stereo" })),
    );
    // W=1, Y=.5, Z=.25, X=.75 at sample 10; L=.5W+.25X+.25Y, R=.5W+.25X-.25Y.
    expect(render.left[10]).toBeCloseTo(0.5 * 1 + 0.25 * 0.75 + 0.25 * 0.5, 6);
    expect(render.right[10]).toBeCloseTo(0.5 * 1 + 0.25 * 0.75 - 0.25 * 0.5, 6);
    // Decoded channels 0/1 alone would give 1 and 0.5.
    expect(render.left[10]).not.toBeCloseTo(1, 6);
    expect(render.right[10]).not.toBeCloseTo(0.5, 6);
    // Z is unused by the stereo decode.
    expect(render.left[10]).toBeCloseTo(render.right[10] + 0.25, 6);
    service.dispose();
  });

  test("WXYZ N3D reorders and rescales the direction channels", async () => {
    const buffer = new MockAudioBuffer(4, 8, 48000) as unknown as AudioBuffer;
    // Decoded order W, X, Y, Z; all ones so the mapping is measurable.
    for (let ch = 0; ch < 4; ch++) {
      buffer.getChannelData(ch).fill(1);
    }
    const { service } = harness({ buffer });
    const render = ready(
      await service.request(
        "stereo",
        settings({ mode: "stereo", order: "WXYZ", normalization: "N3D" }),
      ),
    );
    const directional = 1 / Math.sqrt(3);
    const expectedLeft = 0.5 + 0.25 * directional + 0.25 * directional;
    expect(render.left[0]).toBeCloseTo(expectedLeft, 6);
    service.dispose();
  });
});

describe("OfflineMonitorProgramService — cache and concurrency", () => {
  test("concurrent requests for one key share a single render", async () => {
    const { service, contexts } = harness();
    const stereo = settings({ mode: "stereo" });
    const [a, b] = await Promise.all([
      service.request("stereo", stereo),
      service.request("stereo", stereo),
    ]);
    expect(contexts).toHaveLength(1);
    expect(ready(a)).toBe(ready(b));
    service.dispose();
  });

  test("a completed render is served from cache without new work", async () => {
    const { service, contexts } = harness();
    const stereo = settings({ mode: "stereo" });
    const first = ready(await service.request("stereo", stereo));
    const second = ready(await service.request("stereo", stereo));
    expect(second).toBe(first);
    expect(contexts).toHaveLength(1);
    expect(service.getCached("stereo", stereo)).toBe(first);
    service.dispose();
  });

  test("a new key invalidates immediately and supersedes the running render", async () => {
    const { service, contexts } = harness({ withRenderer: false });
    const first = service.request("stereo", settings({ mode: "stereo" }));
    // One non-abortable render is running; the newer key supersedes it.
    expect(service.isRendering).toBe(true);
    const invalidated: number[] = [];
    service.addEventListener("offline-monitor-render-invalidated", ((
      event: CustomEvent<{ revision: number }>,
    ) => {
      invalidated.push(event.detail.revision);
    }) as EventListener);

    const second = service.request(
      "stereo",
      settings({ mode: "stereo", order: "WXYZ" }),
    );
    const firstResult = await first;
    expect(firstResult.status).toBe("cancelled");
    expect(invalidated).toHaveLength(1);
    const secondRender = ready(await second);
    expect(secondRender.key).toBe("stereo|WXYZ|SN3D");
    // The stale render still ran (it cannot be aborted) but was not cached.
    expect(contexts.length).toBe(2);
    expect(service.cached).toBe(secondRender);
    service.dispose();
  });

  test("only the latest queued input starts after the running render", async () => {
    const { service, contexts } = harness();
    const a = service.request("stereo", settings({ mode: "stereo" }));
    const b = service.request(
      "stereo",
      settings({ mode: "stereo", order: "WXYZ" }),
    );
    const c = service.request(
      "stereo",
      settings({ mode: "stereo", normalization: "N3D" }),
    );
    const [ra, rb, rc] = await Promise.all([a, b, c]);
    // `a` was running, `b` was queued and then replaced by `c`.
    expect(ra.status).toBe("cancelled");
    expect(rb.status).toBe("cancelled");
    expect(ready(rc).key).toBe("stereo|WYZX|N3D");
    // Two renders, never three: the superseded queued input never ran.
    expect(contexts).toHaveLength(2);
    service.dispose();
  });

  test("dispose settles every waiter and never caches a late result", async () => {
    const { service, contexts } = harness();
    const pending = service.request("stereo", settings({ mode: "stereo" }));
    service.dispose();
    const result = await pending;
    expect(result.status).toBe("cancelled");
    expect(service.cached).toBeNull();
    // The context was already created, so the render finished into nothing.
    expect(contexts).toHaveLength(1);
    expect(contexts[0].startCalls).toBe(1);
  });

  test("late progress from a superseded render cannot overwrite the cache", async () => {
    const { service } = harness();
    const stereo = settings({ mode: "stereo" });
    const first = service.request("stereo", stereo);
    const second = service.request(
      "stereo",
      settings({ mode: "stereo", order: "WXYZ" }),
    );
    await first;
    // Anything arriving for the old revision is ignored: the cache is either
    // empty or exactly the newest render.
    const latest = ready(await second);
    expect(service.cached).toBe(latest);
    expect(service.cached?.key).toBe("stereo|WXYZ|SN3D");
    service.dispose();
  });
});

describe("OfflineMonitorProgramService — binaural", () => {
  test("renders with the selected layout and pose, applying one rotation", async () => {
    const h = harness();
    const render = ready(
      await h.service.request(
        "binaural",
        settings({
          mode: "binaural",
          order: "WXYZ",
          normalization: "N3D",
          yawDeg: 25,
          pitchDeg: -8,
        }),
      ),
    );
    expect(h.factoryCalls).toBe(1);
    expect(render.program).toBe("binaural");
    expect(render.key).toBe("binaural|WXYZ|N3D|yaw=25|pitch=-8");
    expect(render.left).toHaveLength(64);
    expect(render.right).toHaveLength(64);
    // Pose is applied exactly once, before rendering.
    expect(h.renderer.rotations).toHaveLength(1);
    const elements = h.renderer.rotations[0];
    expect(Number(elements[0])).toBeCloseTo(Math.cos((25 * Math.PI) / 180), 5);
    h.service.dispose();
  });

  test("no renderer reports unavailable instead of legacy numbers", async () => {
    const { service } = harness({ withRenderer: false });
    const result = await service.request(
      "binaural",
      settings({ mode: "binaural" }),
    );
    expect(result).toEqual({
      status: "unavailable",
      reason: BINAURAL_UNAVAILABLE_REASON,
      revision: expect.any(Number),
    });
    expect(service.cached).toBeNull();
    service.dispose();
  });

  test("a failing HRIR load reports unavailable and caches nothing", async () => {
    const contexts: FakeOfflineContext[] = [];
    const service = new OfflineMonitorProgramService(makeFoaBuffer(), {
      createContext: (channels, length, sampleRate) => {
        const context = new FakeOfflineContext(channels, length, sampleRate);
        contexts.push(context);
        return asOfflineContext(context);
      },
      createOmnitone: () => {
        const renderer = makeRenderer(contexts[contexts.length - 1]);
        renderer.initialize = async () => {
          throw new Error("HRIR failed");
        };
        return renderer as unknown as FoaOmnitoneRenderer;
      },
    });
    const result = await service.request(
      "binaural",
      settings({ mode: "binaural" }),
    );
    expect(result.status).toBe("unavailable");
    if (result.status === "unavailable") {
      expect(result.reason).toBe(BINAURAL_UNAVAILABLE_REASON);
    }
    expect(service.cached).toBeNull();
    service.dispose();
  });

  test("stereo never builds a renderer", async () => {
    const h = harness();
    ready(await h.service.request("stereo", settings({ mode: "stereo" })));
    expect(h.factoryCalls).toBe(0);
    h.service.dispose();
  });
});

describe("OfflineMonitorProgramService — pose debounce", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test("continuous pose changes render once, 250 ms after the last one", async () => {
    const { service, contexts } = harness();
    const debounce = OFFLINE_MONITOR_POSE_DEBOUNCE_MS;
    expect(debounce).toBe(250);

    ready(
      await service.request(
        "binaural",
        settings({ mode: "binaural", yawDeg: 0 }),
      ),
    );
    expect(contexts).toHaveLength(1);

    const poses = [10, 20, 30].map((yawDeg) =>
      service.request("binaural", settings({ mode: "binaural", yawDeg })),
    );
    await Promise.resolve();
    // Nothing starts while the pose keeps moving.
    expect(contexts).toHaveLength(1);
    jest.advanceTimersByTime(debounce - 1);
    expect(contexts).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(contexts).toHaveLength(2);
    const [first, second, third] = await Promise.all(poses);
    expect(first.status).toBe("cancelled");
    expect(second.status).toBe("cancelled");
    expect(ready(third).key).toBe("binaural|WYZX|SN3D|yaw=30|pitch=0");
    service.dispose();
  });

  test("stereo and layout changes are not debounced", async () => {
    const { service, contexts } = harness();
    const pending = service.request("stereo", settings({ mode: "stereo" }));
    await Promise.resolve();
    // The render started in the same turn: pose debounce is binaural-only.
    expect(contexts).toHaveLength(1);
    ready(await pending);
    service.dispose();
  });

  test("disposing during the debounce window cancels the queued pose", async () => {
    const { service, contexts } = harness();
    ready(
      await service.request(
        "binaural",
        settings({ mode: "binaural", yawDeg: 0 }),
      ),
    );
    const pending = service.request(
      "binaural",
      settings({ mode: "binaural", yawDeg: 45 }),
    );
    service.dispose();
    jest.advanceTimersByTime(OFFLINE_MONITOR_POSE_DEBOUNCE_MS * 2);
    expect((await pending).status).toBe("cancelled");
    expect(contexts).toHaveLength(1);
  });
});

describe("OfflineMonitorProgramService — queued pose keeps its deadline", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test("a render that finishes early still waits the full 250 ms for the pose", async () => {
    const h = harness({ manualRender: true });
    const debounce = OFFLINE_MONITOR_POSE_DEBOUNCE_MS;

    ready(
      await (async () => {
        const first = h.service.request(
          "binaural",
          settings({ mode: "binaural", yawDeg: 0 }),
        );
        await Promise.resolve();
        h.releaseRender();
        return first;
      })(),
    );
    expect(h.contexts).toHaveLength(1);

    // Start a long non-pose render (layout change), then queue a pose change
    // while it is still running.
    const longRun = h.service.request(
      "binaural",
      settings({ mode: "binaural", normalization: "N3D", yawDeg: 0 }),
    );
    await Promise.resolve();
    const pose = h.service.request(
      "binaural",
      settings({ mode: "binaural", normalization: "N3D", yawDeg: 30 }),
    );
    await Promise.resolve();
    expect(h.contexts).toHaveLength(2);

    // The running render finishes immediately: the queued pose must NOT start,
    // because its own 250 ms window has not elapsed yet.
    h.releaseRender();
    await settle(10);
    expect((await longRun).status).toBe("cancelled");
    expect(h.contexts).toHaveLength(2);

    jest.advanceTimersByTime(debounce - 1);
    expect(h.contexts).toHaveLength(2);
    jest.advanceTimersByTime(1);
    expect(h.contexts).toHaveLength(3);

    h.releaseRender();
    const result = await pose;
    expect(ready(result).key).toBe("binaural|WYZX|N3D|yaw=30|pitch=0");
    h.service.dispose();
  });

  test("going off drops queued FOA work and suppresses the stale result", async () => {
    const h = harness({ manualRender: true });

    const running = h.service.request(
      "binaural",
      settings({ mode: "binaural", yawDeg: 0 }),
    );
    await Promise.resolve();
    const queued = h.service.request(
      "binaural",
      settings({ mode: "binaural", yawDeg: 20 }),
    );
    await Promise.resolve();
    expect(h.contexts).toHaveLength(1);

    // Off: queued and active waiters both settle at once, and the running pass
    // becomes stale (it cannot be aborted, so it keeps running to its finish).
    expect(h.service.cancelQueued()).toBe(true);
    expect((await queued).status).toBe("cancelled");
    expect((await running).status).toBe("cancelled");
    expect(h.service.isRendering).toBe(true);
    // A second cancel has nothing left to drop.
    expect(h.service.cancelQueued()).toBe(false);

    // The running render still finishes (it cannot be aborted) but may not
    // publish an FOA render as current.
    h.releaseRender();
    await Promise.resolve();
    await Promise.resolve();
    jest.advanceTimersByTime(OFFLINE_MONITOR_POSE_DEBOUNCE_MS * 2);
    expect(h.contexts).toHaveLength(1);
    expect(h.service.cached).toBeNull();
    h.service.dispose();
  });

  test("off during an active render settles it at once; a later on queues a fresh pass", async () => {
    const h = harness({ manualRender: true });
    const key = settings({ mode: "binaural", yawDeg: 15 });

    const running = h.service.request("binaural", key);
    await settle();
    expect(h.contexts).toHaveLength(1);
    expect(h.service.isRendering).toBe(true);

    // Off with an active render and nothing queued: the caller must not stay
    // pending just because startRendering cannot be aborted.
    expect(h.service.cancelQueued()).toBe(true);
    expect((await running).status).toBe("cancelled");
    // The native pass is still running and may not republish later.
    expect(h.service.isRendering).toBe(true);
    expect(h.service.cached).toBeNull();
    // Both services announce Off; the second cancel is a no-op.
    expect(h.service.cancelQueued()).toBe(false);

    // On again with the same settings: no cache, so a fresh pass is queued
    // behind the still-running render instead of joining stale work.
    const again = h.service.request("binaural", key);
    await settle();
    expect(h.contexts).toHaveLength(1);

    // The Off-era render finishes: it is stale, so it caches nothing and the
    // fresh pass starts.
    h.releaseRender();
    await settle();
    expect(h.contexts).toHaveLength(2);

    h.releaseRender();
    const result = await again;
    expect(ready(result).key).toBe("binaural|WYZX|SN3D|yaw=15|pitch=0");
    expect(h.service.cached).toBe(ready(result));
    h.service.dispose();
  });
});

describe("OfflineMonitorProgramService — applicability", () => {
  test("a non-4-channel source is unavailable for both programs", async () => {
    const buffer = new MockAudioBuffer(2, 32, 48000) as unknown as AudioBuffer;
    const { service, contexts } = harness({ buffer });
    expect(service.isApplicable).toBe(false);
    for (const program of ["stereo", "binaural"] as OfflineMonitorProgram[]) {
      const result = await service.request(
        program,
        settings({ mode: program }),
      );
      expect(result.status).toBe("unavailable");
    }
    expect(contexts).toHaveLength(0);
    service.dispose();
  });

  test("an empty source is unavailable rather than a zero-length render", async () => {
    const buffer = new MockAudioBuffer(4, 0, 48000) as unknown as AudioBuffer;
    const { service } = harness({ buffer });
    const result = await service.request(
      "stereo",
      settings({ mode: "stereo" }),
    );
    expect(result.status).toBe("unavailable");
    service.dispose();
  });
});
