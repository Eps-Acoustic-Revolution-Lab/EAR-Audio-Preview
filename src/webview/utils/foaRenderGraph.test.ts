import {
  FoaMonitorGraph,
  connectFoaStereoOutput,
  type FoaOmnitoneRenderer,
} from "./foaRenderGraph";
import {
  loadOmnitone,
  resetOmnitoneLoaderForTests,
  setOmnitoneScriptUri,
} from "./omnitoneLoader";

/**
 * Deterministic fake Web Audio graph.
 *
 * It records node creation, connections and gain automation so the tests can
 * assert topology and the complementary fade exactly. It is a fake, not a Web
 * Audio implementation: these tests prove wiring and scheduling math, not
 * audible output. Real Web Audio behaviour still needs a browser smoke run.
 */

type Connection = { target: FakeNode; output: number; input: number };

interface ParamEvent {
  type: "cancel" | "set" | "ramp";
  value: number;
  time: number;
}

class FakeParam {
  value = 1;
  /** This param's own automation, in call order. */
  readonly events: ParamEvent[] = [];

  constructor(private readonly _log: (event: ParamEvent) => void) {}

  cancelScheduledValues(time: number): void {
    this._push({ type: "cancel", value: this.value, time });
  }

  setValueAtTime(value: number, time: number): void {
    this.value = value;
    this._push({ type: "set", value, time });
  }

  linearRampToValueAtTime(value: number, time: number): void {
    this.value = value;
    this._push({ type: "ramp", value, time });
  }

  private _push(event: ParamEvent): void {
    this.events.push(event);
    this._log(event);
  }
}

class FakeNode {
  readonly connections: Connection[] = [];
  channelInterpretation: ChannelInterpretation = "speakers";
  disconnected = 0;

  constructor(
    readonly kind: string,
    readonly index: number,
  ) {}

  connect(target: FakeNode, output = 0, input = 0): void {
    this.connections.push({ target, output, input });
  }

  disconnect(): void {
    this.connections.length = 0;
    this.disconnected++;
  }
}

class FakeGain extends FakeNode {
  readonly gain: FakeParam;
  channelCount = 2;
  channelCountMode: ChannelCountMode = "max";
  channelInterpretation: ChannelInterpretation = "speakers";

  constructor(index: number, log: (event: ParamEvent) => void) {
    super("gain", index);
    this.gain = new FakeParam(log);
  }
}

class FakeSplitter extends FakeNode {
  constructor(
    index: number,
    readonly outputs: number,
  ) {
    super("splitter", index);
  }
}

class FakeMerger extends FakeNode {
  constructor(
    index: number,
    readonly inputs: number,
  ) {
    super("merger", index);
  }
}

class FakeAudioContext {
  currentTime = 0;
  readonly nodes: FakeNode[] = [];
  readonly gains: FakeGain[] = [];
  readonly splitters: FakeSplitter[] = [];
  readonly mergers: FakeMerger[] = [];

  /** Every automation call, in true chronological order across all gains. */
  readonly log: ParamEvent[] = [];

  private _next = 0;

  createGain(): FakeGain {
    const gain = new FakeGain(this._next++, (event) => this.log.push(event));
    this.gains.push(gain);
    this.nodes.push(gain);
    return gain;
  }

  createChannelSplitter(outputs: number): FakeSplitter {
    const splitter = new FakeSplitter(this._next++, outputs);
    this.splitters.push(splitter);
    this.nodes.push(splitter);
    return splitter;
  }

  createChannelMerger(inputs: number): FakeMerger {
    const merger = new FakeMerger(this._next++, inputs);
    this.mergers.push(merger);
    this.nodes.push(merger);
    return merger;
  }
}

/**
 * AudioParam value at `time`, per Web Audio semantics.
 *
 * `cancelScheduledValues(t)` drops every previously scheduled event at or after
 * `t`; the remaining schedule holds each `setValueAtTime` and interpolates each
 * `linearRampToValueAtTime` from the value in force when it starts.
 */
function paramValueAt(rawEvents: ParamEvent[], time: number): number {
  // Replay calls in order: `cancelScheduledValues(t)` only removes events that
  // were already scheduled at or after `t` when the cancel itself was called.
  const events: ParamEvent[] = [];
  for (const event of rawEvents) {
    if (event.type === "cancel") {
      for (let i = events.length - 1; i >= 0; i--) {
        if (events[i].time >= event.time) {
          events.splice(i, 1);
        }
      }
      continue;
    }
    events.push(event);
  }

  let value = 1;
  let at = 0;
  for (const event of events) {
    if (event.type === "set") {
      if (event.time <= time) {
        value = event.value;
        at = event.time;
      }
      continue;
    }
    // Ramp: interpolates from `value` at `at` to `event.value` at `event.time`.
    if (event.time <= time) {
      value = event.value;
      at = event.time;
    } else if (time > at) {
      const span = event.time - at;
      value += (event.value - value) * Math.min(1, (time - at) / span);
      at = event.time;
      break;
    } else {
      break;
    }
  }
  return value;
}

function asContext(context: FakeAudioContext): BaseAudioContext {
  return context as unknown as BaseAudioContext;
}

interface FakeRenderer {
  input: FakeGain;
  output: FakeGain;
  initialize: jest.Mock<Promise<void>, []>;
  setRotationMatrixFromCamera: jest.Mock<
    void,
    [{ elements: ArrayLike<number> }]
  >;
  dispose: jest.Mock<void, []>;
  rotations: ArrayLike<number>[];
}

function makeRenderer(context: FakeAudioContext): FakeRenderer {
  const rotations: ArrayLike<number>[] = [];
  return {
    input: context.createGain(),
    output: context.createGain(),
    initialize: jest.fn(() => Promise.resolve()),
    setRotationMatrixFromCamera: jest.fn(
      (camera: { elements: ArrayLike<number> }) => {
        rotations.push(camera.elements);
      },
    ),
    dispose: jest.fn(),
    rotations,
  };
}

/** The fake is structurally smaller than `AudioNode`; cast at the boundary. */
function factoryOf(renderer: FakeRenderer): () => FoaOmnitoneRenderer {
  return () => renderer as unknown as FoaOmnitoneRenderer;
}

/** Connections of a splitter, as `[outputIndex, target, targetInput]`. */
function splitterMap(
  splitter: FakeSplitter,
): Array<[number, FakeNode, number]> {
  return splitter.connections.map((c) => [c.output, c.target, c.input]);
}

describe("FoaMonitorGraph — input and layout", () => {
  test("input is a 4-channel explicit discrete program bus", () => {
    const context = new FakeAudioContext();
    const graph = new FoaMonitorGraph({ context: asContext(context) });
    const input = graph.input as unknown as FakeGain;
    expect(input.channelCount).toBe(4);
    expect(input.channelCountMode).toBe("explicit");
    expect(input.channelInterpretation).toBe("discrete");
    expect(input.gain.value).toBe(1);
    graph.dispose();
  });

  test("WYZX SN3D wires splitter outputs straight through", () => {
    const context = new FakeAudioContext();
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      order: "WYZX",
      normalization: "SN3D",
    });
    const splitter = context.splitters[0];
    expect(splitter.outputs).toBe(4);
    const taps = splitterMap(splitter);
    expect(taps.map(([output]) => output)).toEqual([0, 1, 2, 3]);
    for (const [, node] of taps) {
      expect((node as FakeGain).gain.value).toBe(1);
    }
    graph.dispose();
  });

  test("WXYZ reads [0,2,3,1] and N3D scales only the direction channels", () => {
    const context = new FakeAudioContext();
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      order: "WXYZ",
      normalization: "N3D",
    });
    const taps = splitterMap(context.splitters[0]);
    expect(taps.map(([output]) => output)).toEqual([0, 2, 3, 1]);
    const gains = taps.map(([, node]) => (node as FakeGain).gain.value);
    expect(gains[0]).toBe(1);
    for (const gain of gains.slice(1)) {
      expect(gain).toBeCloseTo(1 / Math.sqrt(3), 12);
    }
    graph.dispose();
  });

  test("setLayout rewires without rebuilding the audible path", () => {
    const context = new FakeAudioContext();
    const graph = new FoaMonitorGraph({ context: asContext(context) });
    const left = graph.left;
    const gainsBefore = context.gains.length;
    graph.setLayout("WXYZ", "N3D");
    expect(splitterMap(context.splitters[0]).map(([o]) => o)).toEqual([
      0, 2, 3, 1,
    ]);
    expect(context.gains.length).toBe(gainsBefore);
    expect(graph.left).toBe(left);
    expect(graph.order).toBe("WXYZ");
    expect(graph.normalization).toBe("N3D");
    graph.dispose();
  });

  test("setLayout is a no-op for identical values", () => {
    const context = new FakeAudioContext();
    const graph = new FoaMonitorGraph({ context: asContext(context) });
    const splitter = context.splitters[0];
    splitter.connections.length = 0;
    graph.setLayout("WYZX", "SN3D");
    expect(splitter.connections).toHaveLength(0);
    graph.dispose();
  });

  test("the stereo branch sums .5W + .25X +/- .25Y from the canonical taps", () => {
    const context = new FakeAudioContext();
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "stereo",
    });
    // Canonical taps are W, Y, Z, X; stereo terms are W, X, Y per side.
    const tapNodes = splitterMap(context.splitters[0]).map(
      ([, node]) => node as FakeGain,
    );
    const terms = (axisIndex: number) =>
      tapNodes[axisIndex].connections.map(
        (c) => (c.target as FakeGain).gain.value,
      );
    expect(terms(0)).toEqual([0.5, 0.5]);
    expect(terms(3)).toEqual([0.25, 0.25]);
    expect(terms(1)).toEqual([0.25, -0.25]);
    expect(terms(2)).toEqual([]);
    graph.dispose();
  });
});

describe("FoaMonitorGraph — stereo never allocates Omnitone", () => {
  test("a stereo graph calls no factory and builds no 4-channel merger", () => {
    const context = new FakeAudioContext();
    const createOmnitone = jest.fn();
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "stereo",
      createOmnitone,
    });
    expect(createOmnitone).not.toHaveBeenCalled();
    expect(context.mergers).toHaveLength(0);
    expect(graph.hasBinauralRenderer).toBe(false);
    expect(graph.stage).toBe("stereo");
    graph.dispose();
    expect(createOmnitone).not.toHaveBeenCalled();
  });

  test("selecting stereo never creates a renderer, even lazily", () => {
    const context = new FakeAudioContext();
    const createOmnitone = jest.fn();
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "off",
      createOmnitone,
    });
    graph.setMode("stereo");
    expect(createOmnitone).not.toHaveBeenCalled();
    expect(context.mergers).toHaveLength(0);
    graph.dispose();
  });

  test("an off graph is silent on both sides", () => {
    const context = new FakeAudioContext();
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "off",
    });
    expect(graph.stage).toBe("source");
    const left = graph.left as unknown as FakeNode;
    const right = graph.right as unknown as FakeNode;
    const feeders = context.gains.filter(
      (gain) =>
        gain.connections.length > 0 &&
        (gain.connections[0].target === left ||
          gain.connections[0].target === right),
    );
    expect(feeders.map((gain) => gain.gain.value)).toEqual([0, 0]);
    graph.dispose();
  });
});

describe("FoaMonitorGraph — binaural branch", () => {
  test("prepareBinaural builds the Omnitone chain once and applies the pose", async () => {
    const context = new FakeAudioContext();
    const renderer = makeRenderer(context);
    const createOmnitone = jest.fn(factoryOf(renderer));
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "binaural",
      yawDeg: 30,
      pitchDeg: -10,
      createOmnitone,
    });
    await expect(graph.prepareBinaural()).resolves.toBe(true);
    await graph.prepareBinaural();
    expect(createOmnitone).toHaveBeenCalledTimes(1);
    expect(renderer.initialize).toHaveBeenCalledTimes(1);
    expect(context.mergers).toHaveLength(1);
    expect(context.mergers[0].inputs).toBe(4);

    // Canonical taps are already WYZX, so they feed merger inputs 0..3.
    const mergerInputs = splitterMap(context.splitters[0]).map(
      ([, node]) =>
        (node as FakeGain).connections.find(
          (c) => c.target === context.mergers[0],
        )!.input,
    );
    expect(mergerInputs).toEqual([0, 1, 2, 3]);
    expect(context.mergers[0].connections[0].target).toBe(renderer.input);

    // The stereo render is split explicitly, one gain per side.
    const binauralSplitter = context.splitters.find((s) => s.outputs === 2);
    expect(binauralSplitter?.connections.map((c) => c.output)).toEqual([0, 1]);

    expect(renderer.setRotationMatrixFromCamera).toHaveBeenCalledTimes(1);
    const elements = renderer.rotations[0];
    expect(elements).toHaveLength(16);
    // Column 0 is the yawed forward basis: unit length, heading 30°.
    expect(Number(elements[0])).toBeCloseTo(Math.cos((30 * Math.PI) / 180), 5);
    expect(Number(elements[2])).toBeCloseTo(-Math.sin((30 * Math.PI) / 180), 5);
    expect(graph.stage).toBe("binaural");
    expect(graph.hasBinauralRenderer).toBe(true);
    graph.dispose();
  });

  test("a failed renderer keeps stereo audible and reports unavailable", async () => {
    const context = new FakeAudioContext();
    const renderer = makeRenderer(context);
    renderer.initialize.mockRejectedValueOnce(new Error("HRIR failed"));
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "stereo",
      createOmnitone: factoryOf(renderer),
    });
    graph.setMode("binaural");
    await expect(graph.prepareBinaural()).resolves.toBe(false);
    expect(graph.stage).toBe("unavailable");
    expect(renderer.dispose).toHaveBeenCalled();
    // Stereo stays at unity, so playback never goes silent on a failure.
    const left = graph.left as unknown as FakeNode;
    const stereoFeeder = context.gains.find(
      (gain) => gain.connections[0]?.target === left,
    );
    expect(stereoFeeder?.gain.value).toBe(1);
    graph.dispose();
  });

  test("no factory means binaural is unavailable, not silent", async () => {
    const context = new FakeAudioContext();
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "binaural",
    });
    await expect(graph.prepareBinaural()).resolves.toBe(false);
    expect(graph.stage).toBe("unavailable");
    graph.dispose();
  });

  test("dispose disconnects every owned node and releases the renderer", async () => {
    const context = new FakeAudioContext();
    const renderer = makeRenderer(context);
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "binaural",
      createOmnitone: factoryOf(renderer),
    });
    await graph.prepareBinaural();
    graph.dispose();
    expect(renderer.dispose).toHaveBeenCalledTimes(1);
    expect(graph.stage).toBe("unavailable");
    // Renderer-owned nodes are the renderer's to release.
    const rendererNodes = new Set<FakeNode>([renderer.input, renderer.output]);
    for (const node of context.nodes) {
      if (rendererNodes.has(node)) {
        continue;
      }
      expect(node.connections).toHaveLength(0);
    }
    graph.dispose();
    expect(renderer.dispose).toHaveBeenCalledTimes(1);
  });

  test("setPose wraps yaw, clamps pitch and pushes the pose to the renderer", async () => {
    const context = new FakeAudioContext();
    const renderer = makeRenderer(context);
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "binaural",
      createOmnitone: factoryOf(renderer),
    });
    await graph.prepareBinaural();
    graph.setPose(190, -120);
    expect(graph.pose).toEqual({ yawDeg: -170, pitchDeg: -87 });
    expect(renderer.setRotationMatrixFromCamera).toHaveBeenCalledTimes(2);
    graph.dispose();
  });

  test("a pose set before the renderer exists is applied on ready", async () => {
    const context = new FakeAudioContext();
    const renderer = makeRenderer(context);
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "off",
      createOmnitone: factoryOf(renderer),
    });
    graph.setPose(45, 20);
    expect(renderer.setRotationMatrixFromCamera).not.toHaveBeenCalled();
    graph.setMode("binaural");
    await graph.prepareBinaural();
    expect(renderer.setRotationMatrixFromCamera).toHaveBeenCalledTimes(1);
    const elements = renderer.rotations[0];
    expect(Number(elements[0])).toBeCloseTo(Math.SQRT1_2, 6);
    expect(Number(elements[2])).toBeCloseTo(-Math.SQRT1_2, 6);
    graph.dispose();
  });

  test("a renderer that never becomes ready cannot be left half-wired", async () => {
    const context = new FakeAudioContext();
    const renderer = makeRenderer(context);
    renderer.initialize.mockReturnValueOnce(new Promise<void>(() => undefined));
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "binaural",
      createOmnitone: factoryOf(renderer),
    });
    expect(graph.stage).toBe("loading");
    // Disposing during initialization must not throw and must settle the waiter.
    graph.dispose();
    expect(graph.stage).toBe("unavailable");
  });
});

describe("FoaMonitorGraph — realtime crossfade", () => {
  /**
   * The fade gains are the ones feeding the audible buses: each bus has two
   * feeders, the stereo side (created first) and the binaural side.
   */
  function fadeGains(graph: FoaMonitorGraph) {
    const feeders = (bus: FakeNode) =>
      contextOf(graph)
        .gains.filter((gain) => gain.connections.some((c) => c.target === bus))
        .sort((a, b) => a.index - b.index);
    const left = feeders(graph.left as unknown as FakeNode);
    const right = feeders(graph.right as unknown as FakeNode);
    expect(left).toHaveLength(2);
    expect(right).toHaveLength(2);
    return {
      stereoLeft: left[0],
      binauralLeft: left[1],
      stereoRight: right[0],
      binauralRight: right[1],
    };
  }

  // The context is stored on the graph's nodes by the fake itself.
  const contexts = new WeakMap<FoaMonitorGraph, FakeAudioContext>();
  function contextOf(graph: FoaMonitorGraph): FakeAudioContext {
    return contexts.get(graph)!;
  }

  async function prepared() {
    const context = new FakeAudioContext();
    const renderer = makeRenderer(context);
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "stereo",
      createOmnitone: factoryOf(renderer),
    });
    contexts.set(graph, context);
    await graph.prepareBinaural();
    return { context, renderer, graph };
  }

  test("mode retarget ramps both sides over 10 ms, complementarily", async () => {
    const { context, graph } = await prepared();
    context.currentTime = 5;
    const mark = context.log.length;
    graph.setMode("binaural");
    const events = context.log.slice(mark);
    expect(events.filter((e) => e.type === "set").map((e) => e.value)).toEqual([
      1, 1, 0, 0,
    ]);
    const ramps = events.filter((e) => e.type === "ramp");
    expect(ramps.map((e) => e.value)).toEqual([0, 0, 1, 1]);
    for (const ramp of ramps) {
      expect(ramp.time).toBeCloseTo(5.01, 9);
    }
    expect(graph.stage).toBe("binaural");
    graph.dispose();
  });

  test("the two sides sum to unity at every point of the ramp", async () => {
    const { context, graph } = await prepared();
    const fade = fadeGains(graph);
    context.currentTime = 1;
    graph.setMode("binaural");
    for (const t of [1, 1.002, 1.005, 1.008, 1.01, 1.02]) {
      const stereo = paramValueAt(fade.stereoLeft.gain.events, t);
      const binaural = paramValueAt(fade.binauralLeft.gain.events, t);
      expect(stereo + binaural).toBeCloseTo(1, 9);
    }
    expect(paramValueAt(fade.stereoLeft.gain.events, 1.005)).toBeCloseTo(
      0.5,
      9,
    );
    expect(paramValueAt(fade.stereoLeft.gain.events, 1.01)).toBe(0);
    expect(paramValueAt(fade.binauralLeft.gain.events, 1.01)).toBe(1);
    // Both sides of the same program move together.
    expect(paramValueAt(fade.stereoRight.gain.events, 1.005)).toBeCloseTo(
      0.5,
      9,
    );
    expect(paramValueAt(fade.binauralRight.gain.events, 1.005)).toBeCloseTo(
      0.5,
      9,
    );
    graph.dispose();
  });

  test("a retarget mid-fade reseeds from the reached value (continuity)", async () => {
    const { context, graph } = await prepared();
    const fade = fadeGains(graph);
    context.currentTime = 10;
    graph.setMode("binaural");
    // Half-way through the 10 ms ramp: stereo 0.5, binaural 0.5.
    context.currentTime = 10.005;
    const mark = context.log.length;
    graph.setMode("stereo");
    const events = context.log.slice(mark);
    const sets = events.filter((e) => e.type === "set").map((e) => e.value);
    expect(sets).toHaveLength(4);
    for (const value of sets) {
      expect(value).toBeCloseTo(0.5, 6);
    }
    // The ramp aims back at unity on stereo, zero on binaural.
    expect(events.filter((e) => e.type === "ramp").map((e) => e.value)).toEqual(
      [1, 1, 0, 0],
    );
    // Continuous across the retarget, evaluated from the whole schedule.
    expect(paramValueAt(fade.stereoLeft.gain.events, 10.005)).toBeCloseTo(
      0.5,
      6,
    );
    expect(paramValueAt(fade.stereoLeft.gain.events, 10.01)).toBeCloseTo(
      0.75,
      6,
    );
    graph.dispose();
  });

  test("rapid stereo/binaural flips keep the pair complementary", async () => {
    const { context, graph } = await prepared();
    const fade = fadeGains(graph);
    context.currentTime = 3;
    graph.setMode("binaural");
    context.currentTime = 3.004;
    graph.setMode("stereo");
    context.currentTime = 3.007;
    graph.setMode("binaural");
    for (const t of [3, 3.004, 3.007, 3.01, 3.014, 3.02, 4]) {
      expect(
        paramValueAt(fade.stereoLeft.gain.events, t) +
          paramValueAt(fade.binauralLeft.gain.events, t),
      ).toBeCloseTo(1, 9);
    }
    graph.dispose();
  });

  test("every retarget reseeds from the value actually reached (no step)", async () => {
    const { context, graph } = await prepared();
    const fade = fadeGains(graph);
    context.currentTime = 3;
    graph.setMode("binaural");
    // Includes a fade-to-silence in the middle: `off` scales both sides down,
    // so the pair sums to less than unity afterwards but must still be
    // continuous — no click, no jump.
    context.currentTime = 3.004;
    graph.setMode("off");
    context.currentTime = 3.007;
    graph.setMode("stereo");

    for (const gain of [fade.stereoLeft, fade.binauralLeft]) {
      const events = gain.gain.events;
      events.forEach((event, index) => {
        // The very first event is the graph's initial state (a brand-new node
        // has nothing to be continuous with); every later reseed must match.
        if (event.type !== "set" || event.time === 0) {
          return;
        }
        // Value in force immediately *before* this reseed. A cancel at the same
        // instant must not be applied: the ramp it interrupts was still live,
        // and its interpolated value is exactly what the reseed must match.
        const prior = events
          .slice(0, index)
          .filter((e) => !(e.type === "cancel" && e.time === event.time));
        expect(event.value).toBeCloseTo(paramValueAt(prior, event.time), 9);
      });
    }
    // And both sides stay inside the audible range throughout.
    for (const t of [3, 3.004, 3.007, 3.01, 3.014, 3.02, 4]) {
      for (const gain of [fade.stereoLeft, fade.binauralLeft]) {
        const value = paramValueAt(gain.gain.events, t);
        expect(value).toBeGreaterThanOrEqual(-1e-9);
        expect(value).toBeLessThanOrEqual(1 + 1e-9);
      }
    }
    graph.dispose();
  });

  test("switching to off fades both sides to silence instead of cutting", async () => {
    const context = new FakeAudioContext();
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "stereo",
    });
    context.currentTime = 2;
    graph.setMode("off");
    const ramps = context.log.filter((e) => e.type === "ramp" && e.time >= 2);
    expect(ramps.map((e) => e.value)).toEqual([0, 0]);
    expect(graph.stage).toBe("source");
    graph.dispose();
  });

  test("an unchanged mode schedules no automation", () => {
    const context = new FakeAudioContext();
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "stereo",
    });
    const before = context.log.length;
    graph.setMode("stereo");
    expect(context.log.length).toBe(before);
    graph.dispose();
  });

  test("a custom fade length is honoured", async () => {
    const context = new FakeAudioContext();
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "stereo",
      fadeSeconds: 0.05,
    });
    context.currentTime = 4;
    graph.setMode("off");
    for (const ramp of context.log.filter((e) => e.type === "ramp")) {
      expect(ramp.time).toBeCloseTo(4.05, 9);
    }
    graph.dispose();
  });
});

describe("FoaMonitorGraph — offline contract", () => {
  test("offline stereo renders one program with fixed gains and no ramps", () => {
    const context = new FakeAudioContext();
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "stereo",
      realtime: false,
    });
    expect(context.mergers).toHaveLength(0);
    expect(context.log.filter((e) => e.type === "ramp")).toHaveLength(0);
    expect(graph.stage).toBe("stereo");
    graph.dispose();
  });

  test("offline binaural builds only the binaural path", async () => {
    const context = new FakeAudioContext();
    const renderer = makeRenderer(context);
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "binaural",
      realtime: false,
      createOmnitone: factoryOf(renderer),
    });
    await expect(graph.prepareBinaural()).resolves.toBe(true);
    // No stereo sums: canonical taps go to the merger only.
    for (const [, node] of splitterMap(context.splitters[0])) {
      const tap = node as FakeGain;
      expect(tap.connections).toHaveLength(1);
      expect(tap.connections[0].target).toBe(context.mergers[0]);
    }
    expect(context.log.filter((e) => e.type === "ramp")).toHaveLength(0);
    expect(graph.stage).toBe("binaural");
    graph.dispose();
  });

  test("offline binaural without a renderer never fades and stays unavailable", async () => {
    const context = new FakeAudioContext();
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "binaural",
      realtime: false,
    });
    await expect(graph.prepareBinaural()).resolves.toBe(false);
    expect(graph.stage).toBe("unavailable");
    expect(context.log.filter((e) => e.type === "ramp")).toHaveLength(0);
    graph.dispose();
  });

  test("offline layout change keeps the single rendered path", () => {
    const context = new FakeAudioContext();
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "stereo",
      realtime: false,
    });
    graph.setLayout("WXYZ", "N3D");
    expect(splitterMap(context.splitters[0]).map(([o]) => o)).toEqual([
      0, 2, 3, 1,
    ]);
    graph.dispose();
  });

  test("offline ignores pose pushes until a renderer exists, then applies them", async () => {
    const context = new FakeAudioContext();
    const renderer = makeRenderer(context);
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "binaural",
      realtime: false,
      yawDeg: 12,
      createOmnitone: factoryOf(renderer),
    });
    await graph.prepareBinaural();
    expect(renderer.setRotationMatrixFromCamera).toHaveBeenCalledTimes(1);
    expect(Number(renderer.rotations[0][0])).toBeCloseTo(
      Math.cos((12 * Math.PI) / 180),
      5,
    );
    graph.dispose();
  });
});

describe("FoaMonitorGraph — explicit stereo routing", () => {
  test("connectFoaStereoOutput merges L/R at fixed discrete positions", () => {
    const context = new FakeAudioContext();
    const graph = new FoaMonitorGraph({
      context: asContext(context),
      mode: "stereo",
    });
    const merger = connectFoaStereoOutput(graph) as unknown as FakeMerger;
    expect(merger.inputs).toBe(2);
    expect(merger.channelInterpretation).toBe("discrete");
    // Left feeds merger input 0, right feeds input 1, and nothing else lands there.
    const inputs = (node: GainNode) =>
      (node as unknown as FakeNode).connections
        .filter((c) => c.target === merger)
        .map((c) => [c.output, c.input]);
    expect(inputs(graph.left)).toEqual([[0, 0]]);
    expect(inputs(graph.right)).toEqual([[0, 1]]);
    expect(graph.context).toBe(asContext(context));
    graph.dispose();
  });
});

describe("FoaMonitorGraph.fromPackagedScript", () => {
  afterEach(() => {
    resetOmnitoneLoaderForTests();
    delete (window as unknown as Record<string, unknown>).Omnitone;
  });

  test("rejects when no packaged URI was configured", async () => {
    const context = new FakeAudioContext();
    await expect(
      FoaMonitorGraph.fromPackagedScript(asContext(context)),
    ).rejects.toThrow(/No Omnitone script URI/);
  });

  test("passes canonical channelMap [0,1,2,3] and no HRIR URLs", async () => {
    const context = new FakeAudioContext();
    const renderer = {
      input: {},
      output: {},
      initialize: jest.fn(),
      setRotationMatrixFromCamera: jest.fn(),
    };
    const createFOARenderer = jest.fn(() => renderer);
    (window as unknown as Record<string, unknown>).Omnitone = {
      version: "1.3.0",
      createFOARenderer,
    };
    // Prime the per-URI cache with a settled script so no element is injected
    // here: jsdom never fires `load` for a `vscode-webview-resource` src.
    const uri = "vscode-webview://third-party/omnitone.min.js";
    setOmnitoneScriptUri(uri);
    const scripts: HTMLScriptElement[] = [];
    const pending = loadOmnitone(uri, {
      nonce: "n",
      appendScript: (script) => scripts.push(script),
    });
    scripts[0].onload?.(new Event("load"));
    await pending;

    const created = await FoaMonitorGraph.fromPackagedScript(
      asContext(context),
    );
    expect(createFOARenderer).toHaveBeenCalledTimes(1);
    const call = createFOARenderer.mock.calls[0] as unknown as [
      unknown,
      Record<string, unknown>,
    ];
    const [passedContext, options] = call;
    expect(passedContext).toBe(asContext(context));
    expect(options).toEqual({ channelMap: [0, 1, 2, 3] });
    expect(options).not.toHaveProperty("hrirPathList");
    expect(created).toBe(renderer as unknown as FoaOmnitoneRenderer);
  });
});
