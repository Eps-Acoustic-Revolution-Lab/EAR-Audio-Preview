import { EventType } from "../events";
import { createAudioContext } from "../../__mocks__/helper";
import PlayerService, {
  type FoaMonitorGraphFactory,
  type PlayerServiceOptions,
} from "./playerService";
import PlayerSettingsService from "./playerSettingsService";
import AnalyzeSettingsService from "./analyzeSettingsService";
import { AnalyzeDefault, PlayerDefault } from "../../config";
import type { FoaRenderGraphOptions } from "../utils/foaRenderGraph";
import type { FoaMonitorMode, FoaPlaybackRoute } from "../types/foaMonitor";
import {
  getOmnitoneScriptUri,
  resetOmnitoneLoaderForTests,
} from "../utils/omnitoneLoader";
import * as loudnessWorkletLoader from "../utils/loudnessWorkletLoader";

/**
 * Fake monitor graph.
 *
 * The real graph is covered by `foaRenderGraph.test.ts`; these tests only assert
 * the *player* decisions — when the graph is built, which connections move, and
 * that no change restarts the source or seeks. The fake therefore records calls
 * and lets each test drive the async binaural outcome.
 */
class FakeFoaGraph {
  readonly left = { connect: jest.fn(), disconnect: jest.fn() };
  readonly right = { connect: jest.fn(), disconnect: jest.fn() };
  readonly input = { connect: jest.fn(), disconnect: jest.fn() };
  readonly setMode = jest.fn((mode: FoaMonitorMode) => {
    this.mode = mode;
  });
  readonly setLayout = jest.fn();
  readonly setPose = jest.fn();
  readonly dispose = jest.fn();
  /** Deferred by default: tests decide when (and whether) HRIRs settle. */
  readonly prepareBinaural = jest.fn<Promise<boolean>, []>(() =>
    this._newAttempt(),
  );

  mode: FoaMonitorMode;
  /**
   * Renderer state, mirroring the core's `_binauralState`.
   *
   * `stage` is *derived* from mode + state, exactly like `FoaMonitorGraph.stage`:
   * a load that completes after the user switched away reports the new program,
   * not Binaural. Modelling this is what makes the "late HRIR completion against
   * current Stereo settings" regression meaningful.
   */
  private _binaural: "idle" | "loading" | "ready" | "failed" = "idle";
  private _pending: ((ok: boolean) => void) | null = null;

  constructor(readonly options: FoaRenderGraphOptions) {
    this.mode = options.mode ?? "stereo";
    if (this.mode === "binaural") {
      this._binaural = "loading";
    }
  }

  get stage(): "source" | "loading" | "stereo" | "binaural" | "unavailable" {
    if (this.mode === "off") {
      return "source";
    }
    if (this.mode !== "binaural") {
      // Stereo is audible regardless of what the HRIR branch is doing.
      return "stereo";
    }
    if (this._binaural === "failed") {
      return "unavailable";
    }
    return this._binaural === "ready" ? "binaural" : "loading";
  }

  /** Whether an HRIR attempt is currently outstanding. */
  get loading(): boolean {
    return this._binaural === "loading";
  }

  /** The real graph exposes its context; the output helper needs it. */
  get context(): BaseAudioContext {
    return this.options.context;
  }

  /** The core graph's `prepareBinaural()` promise: resolves on demand. */
  private _newAttempt(): Promise<boolean> {
    this._binaural = "loading";
    return new Promise<boolean>((resolve) => {
      this._pending = (ok: boolean) => {
        this._binaural = ok ? "ready" : "failed";
        resolve(ok);
      };
    });
  }

  /**
   * Finish the in-flight HRIR load (success or failure).
   *
   * Mirrors the core: the renderer state settles even if the player has already
   * moved the graph to another mode, and `stage` reflects the current mode.
   */
  settleBinaural(ok: boolean): void {
    const pending = this._pending;
    this._pending = null;
    if (pending) {
      pending(ok);
    } else {
      this._binaural = ok ? "ready" : "failed";
    }
  }
}

interface Rig {
  context: AudioContext;
  player: PlayerService;
  playerSettings: PlayerSettingsService;
  analyzeSettings: AnalyzeSettingsService;
  graphs: FakeFoaGraph[];
  sources: AudioBufferSourceNode[];
  /** Every node the fake graphs were connected to, for routing assertions. */
  mergerTargets: AudioNode[];
  /** Each monitor output merger, in creation order. */
  mergers: unknown[];
  /**
   * Live connection ledger: `from → to`. Each entry is the set of nodes a node
   * is currently connected to, so tests can assert what the chain head actually
   * receives instead of trusting a flag.
   */
  edges(): Array<{ from: unknown; to: unknown }>;
  /** What the chain head (the session gain node) is connected from. */
  headInputs(): unknown[];
}

function makeRig(channels: number, options?: PlayerServiceOptions): Rig {
  const context = createAudioContext(48000);
  const audio = context.createBuffer(channels, 48000 * 2, 48000);
  const playerSettings = PlayerSettingsService.fromDefaultSetting(
    {} as PlayerDefault,
    audio,
  );
  const analyzeSettings = AnalyzeSettingsService.fromDefaultSetting(
    { hearingProtectionEnabled: false } as AnalyzeDefault,
    audio,
  );
  const graphs: FakeFoaGraph[] = [];
  const mergerTargets: AudioNode[] = [];
  const mergers: unknown[] = [];
  const sources: AudioBufferSourceNode[] = [];
  const ledger = new Map<unknown, Set<unknown>>();
  const record = (from: unknown, to: unknown) => {
    const set = ledger.get(from) ?? new Set();
    set.add(to);
    ledger.set(from, set);
  };
  const forget = (from: unknown, to?: unknown) => {
    if (to === undefined) {
      ledger.delete(from);
      return;
    }
    ledger.get(from)?.delete(to);
  };

  /** Every node the mock context creates gets a tracked connect/disconnect. */
  const track = <T extends object>(node: T): T => {
    const target = node as unknown as {
      connect(destination: unknown, output?: number, input?: number): unknown;
      disconnect(destination?: unknown): void;
    };
    const connect = target.connect.bind(node);
    target.connect = (
      destination: unknown,
      output?: number,
      input?: number,
    ) => {
      record(node, destination);
      return connect(destination, output, input);
    };
    const disconnect = target.disconnect.bind(node);
    target.disconnect = (destination?: unknown) => {
      forget(node, destination);
      disconnect(destination);
    };
    return node;
  };

  const factory: FoaMonitorGraphFactory = (opts) => {
    const graph = new FakeFoaGraph(opts);
    graphs.push(graph);
    return graph as never;
  };

  const createSource = context.createBufferSource.bind(context);
  jest.spyOn(context, "createBufferSource").mockImplementation(() => {
    const source = track(createSource());
    jest.spyOn(source, "start");
    jest.spyOn(source, "stop");
    sources.push(source);
    return source;
  });

  const createMerger = context.createChannelMerger.bind(context);
  jest.spyOn(context, "createChannelMerger").mockImplementation((n) => {
    const merger = track(createMerger(n));
    mergers.push(merger);
    const connect = merger.connect.bind(merger) as (
      target: AudioNode,
    ) => AudioNode;
    merger.connect = ((target: AudioNode) => {
      mergerTargets.push(target);
      return connect(target);
    }) as typeof merger.connect;
    return merger;
  });

  const createGain = context.createGain.bind(context);
  jest
    .spyOn(context, "createGain")
    .mockImplementation(() => track(createGain()));

  const player = new PlayerService(
    context,
    audio,
    playerSettings,
    analyzeSettings,
    undefined,
    options ?? { foaGraphFactory: factory },
  );
  return {
    context,
    player,
    playerSettings,
    analyzeSettings,
    graphs,
    sources,
    mergerTargets,
    mergers,
    edges: () =>
      [...ledger.entries()].flatMap(([from, set]) =>
        [...set].map((to) => ({ from, to })),
      ),
    headInputs: () =>
      [...ledger.entries()]
        .filter(([, set]) => set.has(player["_programHeadNode"] ?? null))
        .map(([from]) => from),
  };
}

/** The 4-channel monitor program is manual: opt in explicitly. */
function enableFoa(rig: Rig, mode: FoaMonitorMode = "stereo"): void {
  rig.playerSettings.updateFoaMonitorSettings({ mode });
}

function routes(player: PlayerService): FoaPlaybackRoute[] {
  const seen: FoaPlaybackRoute[] = [];
  player.addEventListener(EventType.PLAYER_FOA_ROUTE_CHANGED, (event) => {
    seen.push((event as CustomEvent<{ route: FoaPlaybackRoute }>).detail.route);
  });
  return seen;
}

describe("FOA program routing", () => {
  let rig: Rig;

  afterEach(() => {
    rig?.player.dispose();
    rig?.analyzeSettings.dispose();
    jest.restoreAllMocks();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test.each([1, 2, 6])(
    "%i-channel audio never builds a monitor graph, even with FOA settings",
    (channels) => {
      rig = makeRig(channels);
      rig.playerSettings.updateFoaMonitorSettings({ mode: "binaural" });
      rig.player.play();
      expect(rig.graphs).toHaveLength(0);
      expect(rig.player.foaRoute?.stage ?? "source").toBe("source");
    },
  );

  test("a 4-channel file stays on the raw path until a program is chosen", () => {
    rig = makeRig(4);
    rig.player.play();
    expect(rig.graphs).toHaveLength(0);
    expect(rig.player.foaRoute).toMatchObject({
      stage: "source",
      channelCount: 4,
      settings: { mode: "off" },
    });
    expect(rig.playerSettings.canUseFoaMonitor).toBe(true);
  });

  test("choosing Stereo inserts the monitor without restarting or seeking", () => {
    rig = makeRig(4);
    rig.player.setPlaybackPosition(2);
    rig.player.play();
    const [source] = rig.sources;
    const startsAfterPlay = (source.start as jest.Mock).mock.calls.length;

    enableFoa(rig, "stereo");

    expect(rig.graphs).toHaveLength(1);
    expect(rig.graphs[0].options.mode).toBe("stereo");
    // Same source node: routing moved, playback did not restart at the cue.
    expect(rig.sources).toHaveLength(1);
    expect((source.start as jest.Mock).mock.calls).toHaveLength(
      startsAfterPlay,
    );
    expect((source.stop as jest.Mock).mock.calls).toHaveLength(0);
    expect(rig.player.playbackPosition).toBe(2);
    expect(rig.player.foaRoute?.stage).toBe("stereo");
    // The stereo pair reaches the downstream chain through the merger.
    expect(rig.mergerTargets.length).toBeGreaterThan(0);
  });

  test("mode, order, normalization and pose never rebuild the source", () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "stereo");
    const [source] = rig.sources;
    const graph = rig.graphs[0];

    rig.playerSettings.updateFoaMonitorSettings({ order: "WXYZ" });
    rig.playerSettings.updateFoaMonitorSettings({ normalization: "N3D" });
    rig.playerSettings.updateFoaMonitorSettings({ yawDeg: 45, pitchDeg: 12 });

    expect(graph.setLayout).toHaveBeenCalledWith("WXYZ", "N3D");
    expect(graph.setPose).toHaveBeenLastCalledWith(45, 12);
    expect(rig.sources).toHaveLength(1);
    expect((source.start as jest.Mock).mock.calls).toHaveLength(1);
    expect(rig.player.playbackPosition).toBe(0);
  });

  test("stereo → binaural retargets the existing graph in place", () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "stereo");
    const graph = rig.graphs[0];

    enableFoa(rig, "binaural");

    expect(rig.graphs).toHaveLength(1);
    expect(graph.setMode).toHaveBeenCalledWith("binaural");
    expect(graph.prepareBinaural).toHaveBeenCalled();
    expect(rig.sources).toHaveLength(1);
  });

  test("turning the monitor off returns to the raw path and disposes the graph", () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "stereo");
    const graph = rig.graphs[0];

    rig.playerSettings.updateFoaMonitorSettings({ mode: "off" });

    expect(graph.dispose).toHaveBeenCalledTimes(1);
    expect(rig.player.foaRoute?.stage).toBe("source");
    expect(rig.sources).toHaveLength(1);
  });

  test("a 4-channel processed preview is monitored in realtime, buffer untouched", () => {
    rig = makeRig(4);
    // A 4-channel processed render is eligible: the monitor applies to its
    // realtime output exactly like Dry audition.
    const processed = rig.context.createBuffer(4, 4 * 480, 48000);
    for (let ch = 0; ch < 4; ch++) {
      processed.getChannelData(ch).fill(0.123 + ch * 0.01);
    }
    const before = [0, 1, 2, 3].map((ch) =>
      Array.from(processed.getChannelData(ch)),
    );

    enableFoa(rig, "stereo");
    rig.player.setEditListenState({
      active: true,
      mode: "processed",
      regionStart: 0,
      regionEnd: 0.01,
      processedBuffer: processed,
    });

    rig.player.play();

    expect(rig.graphs).toHaveLength(1);
    expect(rig.player.foaRoute?.stage).toBe("stereo");
    expect(rig.player.foaRoute?.channelCount).toBe(4);
    expect(rig.player.effectiveFoaProgram).toBe("stereo");

    // The monitor's decoded pair feeds the session gain, so LO/HP/mute and
    // hearing protection still act downstream of the listening program.
    expect(rig.mergerTargets).toHaveLength(1);
    const gainNode = rig.mergerTargets[0] as unknown as {
      gain: { value: number };
    };
    expect(typeof gainNode.gain.value).toBe("number");
    rig.player.volume = 0.5;
    expect(gainNode.gain.value).toBeCloseTo(0.5, 5);

    // The processed buffer is a render product: FOA is realtime-only, so its
    // samples must be byte-identical after audition, and the export path never
    // sees the monitor.
    for (let ch = 0; ch < 4; ch++) {
      expect(Array.from(processed.getChannelData(ch))).toEqual(before[ch]);
    }
  });

  test("an ineligible processed preview shows source only", () => {
    rig = makeRig(4);
    // A mono processed render cannot be decoded as FOA even with the monitor on.
    const processed = rig.context.createBuffer(1, 480, 48000);
    enableFoa(rig, "stereo");
    rig.player.setEditListenState({
      active: true,
      mode: "processed",
      regionStart: 0,
      regionEnd: 0.01,
      processedBuffer: processed,
    });

    rig.player.play();

    expect(rig.graphs).toHaveLength(0);
    expect(rig.player.foaRoute?.stage).toBe("source");
    expect(rig.player.effectiveFoaProgram).toBe("source");
  });

  test("dry region monitoring does follow the monitor", () => {
    rig = makeRig(4);
    enableFoa(rig, "stereo");
    rig.player.setEditListenState({
      active: true,
      mode: "dry",
      regionStart: 0,
      regionEnd: 0.5,
    });

    rig.player.play();

    expect(rig.graphs).toHaveLength(1);
    expect(rig.player.foaRoute?.stage).toBe("stereo");
  });

  test("the raw path keeps all four channels and never builds a 2ch sum", () => {
    rig = makeRig(4);
    rig.player.play();

    // No monitor and no merger: the source connects straight to the chain head,
    // so the untouched 4-channel program is never folded to stereo.
    expect(rig.graphs).toHaveLength(0);
    expect(rig.mergerTargets).toHaveLength(0);

    // Turning the monitor on and off again must not leave a stereo sum behind
    // the raw path.
    enableFoa(rig, "stereo");
    expect(rig.mergerTargets).toHaveLength(1);
    rig.playerSettings.updateFoaMonitorSettings({ mode: "off" });
    expect(rig.player.foaRoute?.stage).toBe("source");

    // A fresh monitor (next enable) builds a new graph and one new merger; the
    // disposed graph's merger was detached, not reused.
    enableFoa(rig, "stereo");
    expect(rig.mergerTargets).toHaveLength(2);
    expect(rig.mergers).toHaveLength(2);
    expect(rig.mergers[0]).not.toBe(rig.mergers[1]);
    // Both merges feed the same downstream chain head.
    expect(rig.mergerTargets[0]).toBe(rig.mergerTargets[1]);
    expect(rig.graphs).toHaveLength(2);
  });

  test("the monitor feeds the gain node, so analysers tap the listening L/R", () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "stereo");

    // With no EQ/HPF/LPF the chain head is the session gain node: the monitor's
    // stereo pair lands there, and only there.
    expect(rig.mergerTargets).toHaveLength(1);
    const gainNode = rig.mergerTargets[0] as unknown as {
      gain: { value: number };
    };
    expect(gainNode).toBeDefined();
    expect(typeof gainNode.gain.value).toBe("number");

    // Enabling the meters taps that same node, so both analysers and the
    // loudness worklet see the post-monitor, post-gain signal.
    rig.analyzeSettings.showLevelMeter = true;
    expect(rig.player.getAnalysers()).not.toBeNull();
    // The LR monitoring matrix is identity for a multichannel source, so the
    // decoded L/R reaches the analysers untouched.
    expect(rig.analyzeSettings.liveMonitoringMode).toBe("lr");
    expect(rig.analyzeSettings.canUseSoloMonitoringModes).toBe(false);
    // Routing stayed put: the monitor was not rebuilt by enabling the meters.
    expect(rig.graphs).toHaveLength(1);
    expect(rig.player.foaRoute?.stage).toBe("stereo");
  });

  test("crossover edits leave the decoded FOA stereo path connected", () => {
    rig = makeRig(4);
    enableFoa(rig, "stereo");
    rig.analyzeSettings.monitorBandSoloMask = 1 << 2;
    rig.player.play();
    const edges = rig.edges();
    const createFilter = jest.spyOn(rig.context, "createBiquadFilter");
    const route = rig.player.foaRoute;

    rig.analyzeSettings.monitorBandEdgesHz = [20, 60, 400, 1000, 5000, 23808];

    expect(createFilter).not.toHaveBeenCalled();
    expect(rig.edges()).toEqual(edges);
    expect(rig.player.foaRoute).toBe(route);
    expect(rig.graphs).toHaveLength(1);
    expect(rig.sources).toHaveLength(1);
    expect(rig.sources[0].stop).not.toHaveBeenCalled();
  });

  test("an EQ chain head stays ahead of the monitor's output, not behind it", () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "stereo");
    const firstTarget = rig.mergerTargets[0];

    enableFoa(rig, "off");
    expect(rig.player.foaRoute?.stage).toBe("source");

    enableFoa(rig, "stereo");
    // Same chain head both times: entering the monitor never re-parents the
    // downstream EQ/HPF/LPF/gain graph.
    expect(rig.mergerTargets.at(-1)).toBe(firstTarget);
  });
});

describe("FOA Omnitone URI seam", () => {
  test("an explicit URI is published to the shared loader", () => {
    resetOmnitoneLoaderForTests();
    expect(getOmnitoneScriptUri()).toBeNull();
    const rigged = makeRig(4, {
      omnitoneScriptUri: "vscode-resource://omnitone.min.js",
    });
    try {
      expect(getOmnitoneScriptUri()).toBe("vscode-resource://omnitone.min.js");
    } finally {
      rigged.player.dispose();
      rigged.analyzeSettings.dispose();
      resetOmnitoneLoaderForTests();
    }
  });

  test("an absent URI leaves the loader untouched and never breaks playback", () => {
    resetOmnitoneLoaderForTests();
    const rigged = makeRig(4);
    try {
      expect(getOmnitoneScriptUri()).toBeNull();
      rigged.player.play();
      rigged.playerSettings.updateFoaMonitorSettings({ mode: "stereo" });
      expect(rigged.player.foaRoute?.stage).toBe("stereo");
    } finally {
      rigged.player.dispose();
      rigged.analyzeSettings.dispose();
      resetOmnitoneLoaderForTests();
    }
  });
});

describe("FOA binaural fallback and async guards", () => {
  let rig: Rig;

  afterEach(() => {
    rig?.player.dispose();
    rig?.analyzeSettings.dispose();
    jest.restoreAllMocks();
  });

  test("Stereo → loading → failure returns to raw passthrough with retry", async () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "stereo");
    const graph = rig.graphs[0];
    const head = rig.player["_programHeadNode"];
    // Stereo is audible: the chain head is fed by the monitor merger only.
    expect(rig.headInputs()).toEqual([rig.mergers[0]]);

    const seen = routes(rig.player);
    enableFoa(rig, "binaural");
    // Still Stereo while HRIRs load — the previous program is not discarded.
    expect(rig.player.foaRoute?.stage).toBe("loading");
    expect(rig.player.effectiveFoaProgram).toBe("stereo");
    expect(rig.headInputs()).toEqual([rig.mergers[0]]);

    graph.settleBinaural(false);
    await Promise.resolve();
    await Promise.resolve();

    // Failure always returns to the original source passthrough, even from
    // Stereo, and the route says Source/unavailable with a retry.
    expect(rig.player.foaRoute?.stage).toBe("unavailable");
    expect(rig.player.effectiveFoaProgram).toBe("source");
    expect(rig.player.foaRoute?.detail).toMatch(/unavailable/i);
    expect(seen.at(-1)?.stage).toBe("unavailable");
    expect(head).toBeDefined();
    // The source itself feeds the head again: no merger, no double bus.
    expect(rig.headInputs()).toEqual([rig.sources[0]]);
    expect(graph.dispose).toHaveBeenCalledTimes(1);
    expect(rig.sources).toHaveLength(1);
    expect((rig.sources[0].start as jest.Mock).mock.calls).toHaveLength(1);
    expect((rig.sources[0].stop as jest.Mock).mock.calls).toHaveLength(0);
  });

  test("Off → single click to Binaural keeps raw audible while loading", async () => {
    rig = makeRig(4);
    rig.player.play();
    expect(rig.graphs).toHaveLength(0);
    expect(rig.headInputs()).toEqual([rig.sources[0]]);

    enableFoa(rig, "binaural");

    // Raw four channels stay on the head; the monitor is prepared but unfed.
    expect(rig.player.foaRoute?.stage).toBe("loading");
    expect(rig.player.effectiveFoaProgram).toBe("source");
    expect(rig.headInputs()).toEqual([rig.sources[0]]);
    const graph = rig.graphs[0];
    expect(graph.input.connect).not.toHaveBeenCalledWith(
      expect.objectContaining({}),
    );
    expect(rig.mergerTargets).toHaveLength(0);

    graph.settleBinaural(true);
    await Promise.resolve();
    await Promise.resolve();

    // Once ready the single source moves onto the monitor, exactly once.
    expect(rig.player.foaRoute?.stage).toBe("binaural");
    expect(rig.player.effectiveFoaProgram).toBe("binaural");
    expect(rig.headInputs()).toEqual([rig.mergers[0]]);
    expect(rig.sources).toHaveLength(1);
    expect((rig.sources[0].start as jest.Mock).mock.calls).toHaveLength(1);
    expect((rig.sources[0].stop as jest.Mock).mock.calls).toHaveLength(0);
  });

  test("a successful load switches the reported stage to binaural", async () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "stereo");
    const graph = rig.graphs[0];

    enableFoa(rig, "binaural");
    expect(rig.player.foaRoute?.stage).toBe("loading");
    expect(rig.player.effectiveFoaProgram).toBe("stereo");
    graph.settleBinaural(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(rig.player.foaRoute?.stage).toBe("binaural");
    expect(rig.player.effectiveFoaProgram).toBe("binaural");
  });

  test("failed retry: raw stays on the head and a later retry can succeed", async () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "stereo");
    const first = rig.graphs[0];
    enableFoa(rig, "binaural");
    first.settleBinaural(false);
    await Promise.resolve();
    await Promise.resolve();
    expect(rig.player.foaRoute?.stage).toBe("unavailable");
    expect(rig.headInputs()).toEqual([rig.sources[0]]);

    // The failed graph was released, so the retry builds a fresh one and keeps
    // the raw passthrough audible until it resolves.
    rig.player.retryFoaBinaural();
    expect(rig.graphs).toHaveLength(2);
    expect(rig.player.foaRoute?.stage).toBe("loading");
    expect(rig.player.effectiveFoaProgram).toBe("source");
    expect(rig.headInputs()).toEqual([rig.sources[0]]);

    const second = rig.graphs[1];
    second.settleBinaural(false);
    await Promise.resolve();
    await Promise.resolve();

    // A failed retry is still raw passthrough, still retryable, one clock.
    expect(rig.player.foaRoute?.stage).toBe("unavailable");
    expect(rig.player.effectiveFoaProgram).toBe("source");
    expect(rig.headInputs()).toEqual([rig.sources[0]]);
    expect(rig.sources).toHaveLength(1);
    expect((rig.sources[0].start as jest.Mock).mock.calls).toHaveLength(1);

    // A third attempt can still succeed.
    rig.player.retryFoaBinaural();
    const third = rig.graphs[2];
    third.settleBinaural(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(rig.player.foaRoute?.stage).toBe("binaural");
    expect(rig.player.effectiveFoaProgram).toBe("binaural");
    expect(rig.headInputs()).toEqual([rig.mergers.at(-1)]);
  });

  test("a failed binaural load from Off returns to the raw path", async () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "binaural");
    const graph = rig.graphs[0];

    graph.settleBinaural(false);
    await Promise.resolve();
    await Promise.resolve();

    // The source is back on the untouched four channels, and the route keeps
    // reporting the error plus the retry affordance.
    expect(rig.player.foaRoute?.stage).toBe("unavailable");
    expect(rig.player.effectiveFoaProgram).toBe("source");
    expect(rig.player.foaRoute?.detail).toMatch(/playing the four channels/i);
    expect(graph.dispose).toHaveBeenCalled();
    expect(rig.headInputs()).toEqual([rig.sources[0]]);
    expect(rig.sources).toHaveLength(1);
    expect((rig.sources[0].stop as jest.Mock).mock.calls).toHaveLength(0);
  });

  test("never mixes raw and decoded buses into the chain head", async () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "binaural");
    const graph = rig.graphs[0];
    graph.settleBinaural(true);
    await Promise.resolve();
    await Promise.resolve();

    // Exactly one bus at the head at each step.
    expect(rig.headInputs()).toHaveLength(1);
    enableFoa(rig, "off");
    expect(rig.headInputs()).toEqual([rig.sources[0]]);
    enableFoa(rig, "stereo");
    expect(rig.headInputs()).toHaveLength(1);
    expect(rig.headInputs()).toEqual([rig.mergers.at(-1)]);
    // The raw source no longer feeds the head directly.
    expect(rig.headInputs()).not.toContain(rig.sources[0]);
  });

  test("switching to Off after a failed binaural stops reporting unavailable", async () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "binaural");
    rig.graphs[0].settleBinaural(false);
    await Promise.resolve();
    await Promise.resolve();
    expect(rig.player.foaRoute?.stage).toBe("unavailable");

    enableFoa(rig, "off");

    // Off is a clean raw route, not a stale failure state.
    expect(rig.player.foaRoute?.stage).toBe("source");
    expect(rig.player.foaRoute?.detail).toBeUndefined();
    expect(rig.player.effectiveFoaProgram).toBe("source");
    expect(rig.headInputs()).toEqual([rig.sources[0]]);
  });

  test("a load that settles after stop is discarded", async () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "stereo");
    const graph = rig.graphs[0];

    enableFoa(rig, "binaural");
    rig.player.pause();
    graph.settleBinaural(true);
    await Promise.resolve();
    await Promise.resolve();

    // Pause disposed the graph; the stale resolution must not resurrect it.
    expect(graph.dispose).toHaveBeenCalled();
    expect(rig.player.foaRoute?.stage).toBe("source");
    expect(rig.player.effectiveFoaProgram).toBe("source");
  });

  test("a load that settles after the mode changed back is discarded", async () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "stereo");
    const graph = rig.graphs[0];

    enableFoa(rig, "binaural");
    enableFoa(rig, "stereo");
    graph.settleBinaural(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(rig.player.foaRoute?.stage).toBe("stereo");
    expect(rig.player.effectiveFoaProgram).toBe("stereo");
  });
});

describe("FOA pending-route corner cases", () => {
  let rig: Rig;

  afterEach(() => {
    rig?.player.dispose();
    rig?.analyzeSettings.dispose();
    jest.restoreAllMocks();
  });

  test("Off → pending Binaural → Stereo: late HRIR success never attaches Binaural", async () => {
    rig = makeRig(4);
    rig.player.play();
    expect(rig.headInputs()).toEqual([rig.sources[0]]);

    // Start the pending load from the raw passthrough.
    enableFoa(rig, "binaural");
    const graph = rig.graphs[0];
    expect(graph.mode).toBe("binaural");
    expect(graph.loading).toBe(true);
    expect(rig.player.foaRoute?.stage).toBe("loading");
    expect(rig.player.effectiveFoaProgram).toBe("source");

    // Switch to Stereo while the renderer is still loading. The existing graph
    // must be synchronized; `_ensureFoaGraph` would otherwise hand it back with
    // mode=binaural and its completion could attach Binaural.
    enableFoa(rig, "stereo");
    expect(graph.setMode).toHaveBeenCalledWith("stereo");
    expect(graph.mode).toBe("stereo");
    expect(rig.player.foaRoute?.stage).toBe("stereo");
    expect(rig.player.effectiveFoaProgram).toBe("stereo");
    expect(rig.headInputs()).toEqual([rig.mergers.at(-1)]);

    // The late HRIR success must be ignored: the user is on Stereo.
    graph.settleBinaural(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(rig.player.foaRoute?.stage).toBe("stereo");
    expect(rig.player.effectiveFoaProgram).toBe("stereo");
    expect(rig.headInputs()).toEqual([rig.mergers.at(-1)]);
    expect(rig.headInputs()).not.toContain(rig.sources[0]);
  });

  test("Off → pending Binaural → Stereo: late HRIR failure does not drop to raw", async () => {
    rig = makeRig(4);
    rig.player.play();

    enableFoa(rig, "binaural");
    const graph = rig.graphs[0];
    enableFoa(rig, "stereo");
    expect(rig.player.foaRoute?.stage).toBe("stereo");

    graph.settleBinaural(false);
    await Promise.resolve();
    await Promise.resolve();

    // A stale failure must not abandon the program the user chose afterwards.
    expect(rig.player.foaRoute?.stage).toBe("stereo");
    expect(rig.player.effectiveFoaProgram).toBe("stereo");
    expect(rig.headInputs()).toEqual([rig.mergers.at(-1)]);
  });

  test("layout and pose edits while raw is pending reach the existing graph", async () => {
    rig = makeRig(4);
    rig.player.play();

    // Pending from Off: the source stays on the raw passthrough, but the graph
    // already exists and must still receive the edits.
    enableFoa(rig, "binaural");
    const graph = rig.graphs[0];
    expect(graph.loading).toBe(true);

    rig.playerSettings.updateFoaMonitorSettings({ order: "WXYZ" });
    rig.playerSettings.updateFoaMonitorSettings({ normalization: "N3D" });
    rig.playerSettings.updateFoaMonitorSettings({ yawDeg: 40, pitchDeg: -12 });

    expect(graph.setLayout).toHaveBeenLastCalledWith("WXYZ", "N3D");
    expect(graph.setPose).toHaveBeenLastCalledWith(40, -12);

    // And the edits survive to the handoff: the load is not restarted.
    graph.settleBinaural(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(rig.player.foaRoute?.stage).toBe("binaural");
    expect(rig.player.foaRoute?.settings.order).toBe("WXYZ");
    expect(rig.player.foaRoute?.settings.yawDeg).toBe(40);
    expect(rig.player.effectiveFoaProgram).toBe("binaural");
    expect(rig.headInputs()).toEqual([rig.mergers.at(-1)]);
  });

  test("repeated edits while pending start only one HRIR attempt", () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "binaural");
    const graph = rig.graphs[0];
    const callsAfterStart = graph.prepareBinaural.mock.calls.length;

    rig.playerSettings.updateFoaMonitorSettings({ yawDeg: 10 });
    rig.playerSettings.updateFoaMonitorSettings({ yawDeg: 20 });
    rig.playerSettings.updateFoaMonitorSettings({ order: "WXYZ" });

    expect(graph.prepareBinaural.mock.calls).toHaveLength(callsAfterStart);
  });

  test("warmed Binaural → Stereo → Binaural reports Binaural again", async () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "binaural");
    const graph = rig.graphs[0];
    graph.settleBinaural(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(rig.player.foaRoute?.stage).toBe("binaural");

    enableFoa(rig, "stereo");
    expect(rig.player.effectiveFoaProgram).toBe("stereo");

    // The renderer is still ready, so `prepareBinaural()` is skipped — but the
    // tracked program must follow the now-audible Binaural branch.
    const callsBefore = graph.prepareBinaural.mock.calls.length;
    enableFoa(rig, "binaural");

    expect(graph.prepareBinaural.mock.calls).toHaveLength(callsBefore);
    expect(rig.player.foaRoute?.stage).toBe("binaural");
    expect(rig.player.effectiveFoaProgram).toBe("binaural");
    expect(rig.headInputs()).toEqual([rig.mergers.at(-1)]);
  });
});

/**
 * Meter resets must follow the real audible-program handoff.
 *
 * `_publishFoaRoute` is the only place that decides this, and the bug it had was
 * comparing a previous `loading` stage against the *already updated* program.
 * These tests observe the reset counter directly rather than going through the
 * level meter, so they isolate the publisher's logic.
 */
describe("FOA effective-program reset accounting", () => {
  let rig: Rig;

  /** Wrap the private reset so its calls can be counted. */
  function watchResets(player: PlayerService): jest.SpyInstance {
    return jest.spyOn(
      player as unknown as { _resetLiveMeteringState(): void },
      "_resetLiveMeteringState",
    );
  }

  afterEach(() => {
    rig?.player.dispose();
    rig?.analyzeSettings.dispose();
    jest.restoreAllMocks();
  });

  test("resets exactly once on the initial raw → Binaural handoff", async () => {
    rig = makeRig(4);
    rig.player.play();
    const spy = watchResets(rig.player);
    spy.mockClear();
    expect(spy).not.toHaveBeenCalled();

    enableFoa(rig, "binaural");
    // Loading does not change the audible program (raw keeps playing).
    expect(spy).not.toHaveBeenCalled();

    rig.graphs[0].settleBinaural(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(rig.player.effectiveFoaProgram).toBe("binaural");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test("resets once on the Stereo → Binaural handoff", async () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "stereo");
    const spy = watchResets(rig.player);
    spy.mockClear();

    enableFoa(rig, "binaural");
    expect(spy).not.toHaveBeenCalled();

    rig.graphs[0].settleBinaural(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(spy).toHaveBeenCalledTimes(1);
  });

  test("does not reset for a harmless pose drag or repeated loading publishes", () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "stereo");
    const spy = watchResets(rig.player);
    spy.mockClear();

    // Pose and layout edits republish but keep the same audible program.
    rig.playerSettings.updateFoaMonitorSettings({ yawDeg: 15 });
    rig.playerSettings.updateFoaMonitorSettings({ pitchDeg: 5 });
    rig.playerSettings.updateFoaMonitorSettings({ order: "WXYZ" });
    // Re-entering the same requested mode must not reset either.
    enableFoa(rig, "stereo");

    expect(spy).not.toHaveBeenCalled();
    expect(rig.player.effectiveFoaProgram).toBe("stereo");
  });

  test("a failed init resets once when Stereo drops to raw", async () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "stereo");
    const spy = watchResets(rig.player);
    spy.mockClear();

    enableFoa(rig, "binaural");
    rig.graphs[0].settleBinaural(false);
    await Promise.resolve();
    await Promise.resolve();

    expect(rig.player.effectiveFoaProgram).toBe("source");
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe("FOA route publication", () => {
  let rig: Rig;

  afterEach(() => {
    rig?.player.dispose();
    rig?.analyzeSettings.dispose();
    jest.restoreAllMocks();
  });

  test("pose drags update the snapshot without re-emitting or resetting meters", () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "binaural");
    const seen = routes(rig.player);

    rig.playerSettings.updateFoaMonitorSettings({ yawDeg: 10 });
    rig.playerSettings.updateFoaMonitorSettings({ yawDeg: 20 });
    rig.playerSettings.updateFoaMonitorSettings({ yawDeg: 30 });

    expect(rig.player.foaRoute?.settings.yawDeg).toBe(30);
    expect(seen).toHaveLength(0);
  });

  test("an effective program change emits exactly one route event", () => {
    rig = makeRig(4);
    rig.player.play();
    const seen = routes(rig.player);

    enableFoa(rig, "stereo");

    expect(seen).toHaveLength(1);
    expect(seen[0].stage).toBe("stereo");
    expect(Object.isFrozen(seen[0])).toBe(true);
  });

  test("loading does not emit a program change when the program stays put", () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "stereo");
    const seen = routes(rig.player);

    // Stereo → Binaural loading: the audible program is still Stereo, so the
    // event fires for the stage change but the meter program does not reset.
    enableFoa(rig, "binaural");
    expect(seen.map((r) => r.stage)).toEqual(["loading"]);
    expect(rig.player.effectiveFoaProgram).toBe("stereo");
  });

  test("pausing returns the route to source and tears the monitor down", () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "stereo");
    const graph = rig.graphs[0];

    rig.player.pause();

    expect(graph.dispose).toHaveBeenCalledTimes(1);
    expect(rig.player.foaRoute?.stage).toBe("source");
  });

  test("seeking restarts from the cue with the monitor re-attached", () => {
    rig = makeRig(4);
    rig.player.play();
    enableFoa(rig, "stereo");

    rig.player.onSeekbarInput(50);

    expect(rig.player.playbackPosition).toBeCloseTo(1, 5);
    expect(rig.player.foaRoute?.stage).toBe("stereo");
    expect(rig.graphs).toHaveLength(2);
  });

  test("a 4-channel settings update while idle builds no graph until play", () => {
    rig = makeRig(4);
    enableFoa(rig, "binaural");
    expect(rig.graphs).toHaveLength(0);

    rig.player.play();

    expect(rig.graphs).toHaveLength(1);
    expect(rig.player.foaRoute?.stage).not.toBe("source");
  });
});

/**
 * Realtime loudness ownership across a program handoff.
 *
 * A `MessagePort` queues whatever the processor posted; the queued task runs
 * later and invokes the handler the port holds *at that moment*. Switching the
 * monitor program therefore has to retire the old worklet, not just disconnect
 * it: a snapshot measured on the previous program is still in flight, and it
 * must never be credited to the new one.
 */
describe("FOA realtime loudness ownership", () => {
  /** The mock port's delivery surface (`src/__mocks__/loudness-worklet.ts`). */
  interface LoudnessPort {
    post(event: MessageEvent): void;
  }

  let rig: Rig;

  function snapshot(maximumTruePeakLevel: number): MessageEvent {
    return new MessageEvent("message", {
      data: {
        currentMeasurements: [
          {
            momentaryLoudness: -20,
            shortTermLoudness: -20,
            integratedLoudness: -20,
            loudnessRange: 0,
            maximumTruePeakLevel,
          },
        ],
      },
    });
  }

  /** Deliver a snapshot posted by the processor right now. */
  function deliver(
    node: AudioWorkletNode | null,
    maximumTruePeakLevel: number,
  ) {
    expect(node).not.toBeNull();
    node?.port.onmessage?.(snapshot(maximumTruePeakLevel));
  }

  /**
   * Model a snapshot the processor posted *before* the route switch: the port
   * task is already queued and runs later, so it must go through the port — a
   * retired (closed) port drops it exactly like the browser's message queue.
   */
  function queueSnapshot(
    queued: Array<() => void>,
    node: AudioWorkletNode | null,
    maximumTruePeakLevel: number,
  ): void {
    expect(node).not.toBeNull();
    const port = node?.port as unknown as LoudnessPort;
    queued.push(() => {
      port?.post(snapshot(maximumTruePeakLevel));
    });
  }

  function flush(queued: Array<() => void>): void {
    while (queued.length) {
      queued.shift()?.();
    }
  }

  async function ensureWorklet(): Promise<AudioWorkletNode | null> {
    return rig.player["_ensureLoudnessWorklet"]();
  }

  beforeEach(() => {
    rig = makeRig(4);
  });

  afterEach(() => {
    rig?.player.dispose();
    rig?.analyzeSettings.dispose();
    jest.restoreAllMocks();
  });

  test("a snapshot queued before the program switch cannot reach the new program's peak", async () => {
    rig.analyzeSettings.showLevelMeter = true;
    rig.player.play();

    const oldWorklet = await ensureWorklet();
    deliver(oldWorklet, -2);
    expect(rig.player.sessionMaxTruePeakDbTp).toBe(-2);

    // The processor posted its next snapshot just before the user switched.
    const queued: Array<() => void> = [];
    queueSnapshot(queued, oldWorklet, -2);

    enableFoa(rig, "stereo");
    // The reset is synchronous with the audible program change.
    expect(rig.player.sessionMaxTruePeakDbTp).toBe(Number.NEGATIVE_INFINITY);
    expect(rig.player.getLoudnessMeasurements()).toBeNull();

    const newWorklet = await ensureWorklet();
    expect(newWorklet).not.toBe(oldWorklet);

    deliver(newWorklet, -20);
    // The late task from the previous program runs between the new snapshots.
    flush(queued);
    deliver(newWorklet, -18);

    expect(rig.player.sessionMaxTruePeakDbTp).toBe(-18);
    expect(rig.player.getLoudnessMeasurements()?.maximumTruePeakLevel).toBe(
      -18,
    );
  });

  test("a queued snapshot is dropped even when the port cannot be closed", async () => {
    // Not every embedding exposes `MessagePort.close()`. Clearing the handler
    // alone must keep a retired node out of the new program's numbers, so this
    // guards that fallback rather than the normal close path.
    rig.analyzeSettings.showLevelMeter = true;
    rig.player.play();

    const oldWorklet = await ensureWorklet();
    deliver(oldWorklet, -2);
    const port = oldWorklet?.port as unknown as {
      post(event: MessageEvent): void;
    };
    Object.defineProperty(oldWorklet?.port, "close", { value: undefined });

    const queued: Array<() => void> = [];
    queued.push(() => {
      port.post(snapshot(-2));
    });

    enableFoa(rig, "stereo");
    const newWorklet = await ensureWorklet();
    deliver(newWorklet, -20);
    flush(queued);
    deliver(newWorklet, -18);

    expect(rig.player.sessionMaxTruePeakDbTp).toBe(-18);
  });

  test("pausing retires the parked worklet so the next play starts clean", async () => {
    // Pausing tears the tap down but leaves the graph active. A snapshot the
    // processor posted before the pause can still be delivered afterwards, so
    // the parked node must be retired at pause time — not on the next play,
    // which is too late to keep the old maximum out of the session peak.
    rig.analyzeSettings.showLevelMeter = true;
    enableFoa(rig, "stereo");
    rig.player.play();

    const parked = await ensureWorklet();
    deliver(parked, -2);
    expect(rig.player.sessionMaxTruePeakDbTp).toBe(-2);

    const queued: Array<() => void> = [];
    queueSnapshot(queued, parked, -2);
    rig.player.pause();
    expect(rig.player.sessionMaxTruePeakDbTp).toBe(Number.NEGATIVE_INFINITY);

    // The queued task lands while nothing is playing; it must not resurrect
    // the previous play's maximum.
    flush(queued);
    expect(rig.player.sessionMaxTruePeakDbTp).toBe(Number.NEGATIVE_INFINITY);
    expect(rig.player.getLoudnessMeasurements()).toBeNull();

    rig.player.play();
    expect(await ensureWorklet()).not.toBe(parked);
  });

  test("retiring a worklet closes its port so the processor stops posting", async () => {
    // Release, not just detach: a closed port stops the processor's snapshots
    // instead of letting them queue into a handler that can only drop them.
    rig.analyzeSettings.showLevelMeter = true;
    rig.player.play();
    const worklet = await ensureWorklet();

    enableFoa(rig, "stereo");

    const port = worklet?.port as unknown as { closed?: boolean };
    expect(port.closed).toBe(true);
  });

  test("a retired attempt settling late does not clear the replacement attempt", async () => {
    // Both loads stay outstanding. When the retired attempt settles it must not
    // null the promise the replacement owns, or the next caller would start a
    // third, duplicate module load.
    const releases: Array<() => void> = [];
    let calls = 0;
    jest
      .spyOn(loudnessWorkletLoader, "loadLoudnessWorkletModule")
      .mockImplementation(() => {
        calls += 1;
        return new Promise<void>((resolve) => {
          releases.push(resolve);
        });
      });

    rig.analyzeSettings.showLevelMeter = true;
    rig.player.play();
    const retired = ensureWorklet();

    enableFoa(rig, "stereo");
    const replacement = ensureWorklet();
    expect(calls).toBe(2);

    // The abandoned load settles first; the replacement is still downloading.
    releases[0]();
    await expect(retired).resolves.toBeNull();

    const again = ensureWorklet();
    expect(calls).toBe(2);

    releases[1]();
    const node = await replacement;
    expect(node).not.toBeNull();
    await expect(again).resolves.toBe(node);
    expect(rig.player["_loudnessWorklet"]).toBe(node);
  });

  test("dispose retires a parked worklet so it cannot publish afterwards", async () => {
    // No monitor and no program change here: pausing parks the node without a
    // reset, so disposal is the only thing that ends its life.
    rig = makeRig(2);
    rig.analyzeSettings.showLevelMeter = true;
    rig.player.play();
    const parked = await ensureWorklet();
    deliver(parked, -2);

    rig.player.pause();
    expect(rig.player["_loudnessWorklet"]).toBe(parked);

    rig.player.dispose();
    expect(rig.player["_loudnessWorklet"]).toBeNull();

    // A louder snapshot would raise the session peak if the port were still live.
    deliver(parked, -1);
    expect(rig.player.sessionMaxTruePeakDbTp).toBe(-2);
  });

  test("a pose drag keeps the same worklet, so its session peak is not restarted", async () => {
    rig.analyzeSettings.showLevelMeter = true;
    rig.player.play();
    enableFoa(rig, "stereo");

    const worklet = await ensureWorklet();
    deliver(worklet, -6);

    rig.playerSettings.updateFoaMonitorSettings({ yawDeg: 25 });
    rig.playerSettings.updateFoaMonitorSettings({ pitchDeg: -8 });
    rig.playerSettings.updateFoaMonitorSettings({ order: "WXYZ" });
    await Promise.resolve();

    expect(await ensureWorklet()).toBe(worklet);
    expect(rig.player.sessionMaxTruePeakDbTp).toBe(-6);
  });

  test("clearing the session peak restarts the tap instead of replaying the old maximum", async () => {
    rig.analyzeSettings.showLevelMeter = true;
    rig.player.play();

    const first = await ensureWorklet();
    deliver(first, -3);
    expect(rig.player.sessionMaxTruePeakDbTp).toBe(-3);

    const queued: Array<() => void> = [];
    queueSnapshot(queued, first, -3);
    rig.player.resetLoudnessSessionPeaks();

    const second = await ensureWorklet();
    expect(second).not.toBe(first);
    expect(rig.player.sessionMaxTruePeakDbTp).toBe(Number.NEGATIVE_INFINITY);

    flush(queued);
    expect(rig.player.sessionMaxTruePeakDbTp).toBe(Number.NEGATIVE_INFINITY);
    expect(rig.player.getLoudnessMeasurements()).toBeNull();
  });

  test("a worklet whose module load spans a program switch is discarded", async () => {
    // Hold the first module load open so the switch lands mid-flight, the case
    // a real webview hits when the program changes while the chunk downloads.
    let releaseLoad: () => void = () => {};
    let calls = 0;
    jest
      .spyOn(loudnessWorkletLoader, "loadLoudnessWorkletModule")
      .mockImplementation(() => {
        calls += 1;
        return calls === 1
          ? new Promise<void>((resolve) => {
              releaseLoad = resolve;
            })
          : Promise.resolve();
      });

    rig.analyzeSettings.showLevelMeter = true;
    rig.player.play();
    const stale = ensureWorklet();

    enableFoa(rig, "stereo");
    releaseLoad();
    await expect(stale).resolves.toBeNull();

    // The abandoned attempt must not be what the new program keeps: the tap
    // rebuilds from the retired node, so a fresh node is created for it.
    const current = rig.player["_loudnessWorklet"];
    expect(current).not.toBeNull();
    expect(calls).toBe(2);
  });
});
