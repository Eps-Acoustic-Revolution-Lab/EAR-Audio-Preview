import { EventType } from "../events";
import PlayerService, { type PlayerServiceOptions } from "./playerService";
import PlayerSettingsService from "./playerSettingsService";
import AnalyzeSettingsService from "./analyzeSettingsService";
import { AnalyzeDefault, PlayerDefault } from "../../config";
import {
  FoaMonitorGraph,
  type FoaOmnitoneRenderer,
  type FoaRenderGraphOptions,
} from "../utils/foaRenderGraph";

/**
 * Crossfade contract at the player boundary.
 *
 * `foaRenderGraph.test.ts` proves the graph schedules a complementary 10 ms
 * ramp. This file proves the *player* actually asks the real graph for it when
 * the program changes, i.e. that wiring the monitor into the playback path did
 * not accidentally bypass the fade (a hard switch would click).
 *
 * The context here is a small instrumented fake: it records every AudioParam
 * automation call so the ramp length and the complementary pair can be read
 * back, which a plain jest mock of `AudioContext` cannot express.
 */

type Automation =
  | { kind: "cancel"; time: number }
  | { kind: "set"; value: number; time: number }
  | { kind: "ramp"; value: number; time: number };

class Param {
  value = 1;
  readonly events: Automation[] = [];

  cancelScheduledValues(time: number): void {
    this.events.push({ kind: "cancel", time });
  }
  setValueAtTime(value: number, time: number): void {
    this.value = value;
    this.events.push({ kind: "set", value, time });
  }
  linearRampToValueAtTime(value: number, time: number): void {
    this.events.push({ kind: "ramp", value, time });
    this.value = value;
  }
}

class Node {
  channelCount = 2;
  channelCountMode: ChannelCountMode = "max";
  channelInterpretation: ChannelInterpretation = "speakers";
  readonly connections: Array<{
    target: Node;
    output: number;
    input: number;
  }> = [];
  disconnected = 0;

  connect(target: Node, output = 0, input = 0): void {
    this.connections.push({ target, output, input });
  }
  disconnect(): void {
    this.connections.length = 0;
    this.disconnected++;
  }
}

class Gain extends Node {
  readonly gain = new Param();
}

class Splitter extends Node {}
class Merger extends Node {}

class Biquad extends Node {
  type: BiquadFilterType = "peaking";
  readonly frequency = new Param();
  // Web Audio spells this `Q`; the fake mirrors the real node's shape.
  readonly Q = new Param(); // eslint-disable-line @typescript-eslint/naming-convention
  readonly gain = new Param();
}

class Source extends Node {
  buffer: AudioBuffer | null = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  start(): void {}
  stop(): void {}
}

class FakeGraphContext {
  currentTime = 0;
  readonly destination = new Node();
  readonly gains: Gain[] = [];
  readonly mergers: Merger[] = [];

  get sampleRate(): number {
    return 48000;
  }

  createGain(): Gain {
    const gain = new Gain();
    this.gains.push(gain);
    return gain;
  }
  createChannelSplitter(): Splitter {
    return new Splitter();
  }
  createChannelMerger(): Merger {
    const merger = new Merger();
    this.mergers.push(merger);
    return merger;
  }
  createBiquadFilter(): Biquad {
    return new Biquad();
  }
  createBufferSource(): Source {
    return new Source();
  }
  createAnalyser(): Node {
    return new Node();
  }
}

function makeRenderer(context: FakeGraphContext): FoaOmnitoneRenderer {
  return {
    input: context.createGain() as unknown as AudioNode,
    output: context.createGain() as unknown as AudioNode,
    initialize: () => Promise.resolve(),
    setRotationMatrixFromCamera: () => undefined,
    dispose: () => undefined,
  };
}

function rig() {
  const graphContext = new FakeGraphContext();
  const context = graphContext as unknown as AudioContext;
  const audio = {
    numberOfChannels: 4,
    length: 96000,
    duration: 2,
    sampleRate: 48000,
    getChannelData: () => new Float32Array(96000),
  } as unknown as AudioBuffer;

  const playerSettings = PlayerSettingsService.fromDefaultSetting(
    {} as PlayerDefault,
    audio,
  );
  const analyzeSettings = AnalyzeSettingsService.fromDefaultSetting(
    { hearingProtectionEnabled: false } as AnalyzeDefault,
    audio,
  );

  const options: PlayerServiceOptions = {
    // Build the real monitor graph, but with a synchronous fake HRIR renderer
    // so `prepareBinaural()` resolves in one microtask.
    foaGraphFactory: (opts: FoaRenderGraphOptions) =>
      new FoaMonitorGraph({
        ...opts,
        createOmnitone: () => makeRenderer(graphContext),
      }),
  };

  const player = new PlayerService(
    context,
    audio,
    playerSettings,
    analyzeSettings,
    undefined,
    options,
  );
  return { player, playerSettings, analyzeSettings, graphContext };
}

const fadeSeconds = 0.01;

/** Let the graph's `initialize()` → `prepareBinaural()` → player chain settle. */
async function flush(count = 8): Promise<void> {
  for (let i = 0; i < count; i++) {
    await Promise.resolve();
  }
}

describe("FOA Stereo ↔ Binaural crossfade", () => {
  test("retargeting the program schedules a complementary 10 ms ramp", async () => {
    const { player, playerSettings, analyzeSettings, graphContext } = rig();
    try {
      player.play();
      playerSettings.updateFoaMonitorSettings({ mode: "binaural" });
      await flush();
      expect(player.foaRoute?.stage).toBe("binaural");

      // Binaural → Stereo keeps the source running and fades the two branches.
      // Real time passes between the two clicks; advance the fake clock so the
      // core's tracked ramp has actually settled at the binaural gains.
      const scheduledAt = 0.05;
      graphContext.currentTime = scheduledAt;
      playerSettings.updateFoaMonitorSettings({ mode: "stereo" });

      // Only the retarget is measured: ramps from the earlier Binaural
      // transition were scheduled at an earlier clock time.
      const ramps = graphContext.gains.flatMap((g) =>
        g.gain.events
          .filter(
            (e): e is Extract<Automation, { kind: "ramp" }> =>
              e.kind === "ramp" && e.time >= scheduledAt,
          )
          .map((e) => e),
      );

      expect(ramps).toHaveLength(4);
      // Every ramp lands exactly one fade after the clock it was scheduled
      // from, which is the core's documented 10 ms transition.
      for (const event of ramps) {
        expect(event.time).toBeCloseTo(scheduledAt + fadeSeconds, 6);
      }
      // And the targets are complementary: each side ramps to 1 on one branch
      // and 0 on the other, so the sum stays unity across the fade.
      const targets = ramps.map((event) => event.value).sort();
      expect(targets).toEqual([0, 0, 1, 1]);
    } finally {
      player.dispose();
      analyzeSettings.dispose();
    }
  });

  test("a pose change schedules no ramp at all", async () => {
    const { player, playerSettings, analyzeSettings, graphContext } = rig();
    try {
      player.play();
      playerSettings.updateFoaMonitorSettings({ mode: "binaural" });
      await Promise.resolve();
      await Promise.resolve();

      const before = graphContext.gains.flatMap((g) =>
        g.gain.events.filter((e) => e.kind === "ramp"),
      ).length;
      playerSettings.updateFoaMonitorSettings({ yawDeg: 60, pitchDeg: 15 });
      const after = graphContext.gains.flatMap((g) =>
        g.gain.events.filter((e) => e.kind === "ramp"),
      ).length;

      expect(after).toBe(before);
    } finally {
      player.dispose();
      analyzeSettings.dispose();
    }
  });

  test("the monitor's stereo pair reaches the downstream chain once", () => {
    const { player, playerSettings, analyzeSettings, graphContext } = rig();
    try {
      player.play();
      playerSettings.updateFoaMonitorSettings({ mode: "stereo" });
      playerSettings.updateFoaMonitorSettings({ mode: "binaural" });
      playerSettings.updateFoaMonitorSettings({ mode: "stereo" });

      // One 2-channel merger per graph: mode changes must not stack mergers.
      expect(graphContext.mergers).toHaveLength(1);
    } finally {
      player.dispose();
      analyzeSettings.dispose();
    }
  });

  test("monitor mode changes never emit a seekbar or restart event", () => {
    const { player, playerSettings, analyzeSettings } = rig();
    try {
      player.setPlaybackPosition(1);
      player.play();
      const seeks: number[] = [];
      player.addEventListener(EventType.UPDATE_SEEKBAR, () => seeks.push(1));

      playerSettings.updateFoaMonitorSettings({ mode: "stereo" });
      playerSettings.updateFoaMonitorSettings({ mode: "binaural" });
      playerSettings.updateFoaMonitorSettings({ yawDeg: 30 });
      playerSettings.updateFoaMonitorSettings({ mode: "off" });

      expect(seeks).toHaveLength(0);
      expect(player.playbackPosition).toBe(1);
    } finally {
      player.dispose();
      analyzeSettings.dispose();
    }
  });
});
