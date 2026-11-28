import LevelMeterComponent from "./levelMeterComponent";
import { EventType } from "../../events";
import type { FoaPlaybackRoute } from "../../types/foaMonitor";
import {
  foaEffectiveProgramFor,
  type FoaEffectiveProgram,
} from "../../utils/foaLiveProgram";

interface FakeChannelState {
  smoothedRms: number;
  smoothedPeak: number;
  peakDb: number;
  peakHold: number;
  peakHoldDeadlineMs: number;
  clipped: boolean;
  sessionMaxSamplePeakDbFs: number;
}

function fakeRoute(
  stage: FoaPlaybackRoute["stage"],
  mode: "off" | "stereo" | "binaural" = "binaural",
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

/**
 * The meter's program identity must follow the *effective* program, so a
 * binaural load (which keeps stereo audible) is not treated as a transition,
 * while a pose drag never wipes the held peaks.
 */
describe("level meter FOA program reset", () => {
  function setup(initial: FoaPlaybackRoute) {
    const container = document.createElement("div");
    document.body.append(container);
    const samples = Float32Array.from(
      { length: 2048 },
      (_, i) => 0.2 * Math.sin((2 * Math.PI * 440 * i) / 48000),
    );
    const analyser = {
      fftSize: 2048,
      context: { sampleRate: 48000 },
      getFloatTimeDomainData: (out: Float32Array) => out.set(samples),
      getFloatFrequencyData: () => undefined,
    };
    const host = Object.assign(new EventTarget(), {
      isPlaying: false,
      getAnalysers: () => ({ left: analyser, right: analyser }),
      foaRoute: initial,
    }) as unknown as EventTarget & {
      foaRoute: FoaPlaybackRoute;
      readonly effectiveFoaProgram: FoaEffectiveProgram;
    };
    // Mirrors PlayerService: the program actually audible. `loading` keeps
    // whatever was playing, `unavailable` drops to the raw passthrough, and a
    // settled stage replaces it — the same rule the player applies.
    let audible = foaEffectiveProgramFor(initial.stage, "source");
    Object.defineProperty(host, "effectiveFoaProgram", {
      get: (): FoaEffectiveProgram => audible,
    });
    const setRoute = (next: FoaPlaybackRoute): void => {
      audible = foaEffectiveProgramFor(next.stage, audible);
      host.foaRoute = next;
      host.dispatchEvent(new CustomEvent(EventType.PLAYER_FOA_ROUTE_CHANGED));
    };
    const settings = Object.assign(new EventTarget(), {
      liveMonitoringMode: "lr",
      liveLevelMeterReleaseDbPerSec: 20,
      hearingProtectionEnabled: false,
    });
    const meter = new LevelMeterComponent(
      container,
      host as never,
      settings as never,
    );
    const tick = (time: number) =>
      (meter as unknown as { _tick: (t: number) => void })._tick(time);
    const state = (channel: "L" | "R"): FakeChannelState =>
      (meter as unknown as Record<string, FakeChannelState>)[
        `_state${channel}`
      ];
    return { container, host, meter, tick, state, setRoute };
  }

  test("an effective program change clears peaks, clip and session maxima", () => {
    const { container, meter, tick, state, setRoute } = setup(
      fakeRoute("binaural"),
    );
    tick(100);
    tick(200);
    state("L").sessionMaxSamplePeakDbFs = 1.5;
    expect(state("L").smoothedRms).toBeGreaterThan(-60);

    setRoute(fakeRoute("stereo"));

    expect(state("L").smoothedRms).toBe(-60);
    expect(state("L").peakHold).toBe(-60);
    expect(state("L").sessionMaxSamplePeakDbFs).toBe(Number.NEGATIVE_INFINITY);
    meter.dispose();
    container.remove();
  });

  test("loading binaural from Stereo does not reset: Stereo is still audible", () => {
    const { container, meter, tick, state, setRoute } = setup(
      fakeRoute("stereo"),
    );
    tick(100);
    tick(200);
    const held = state("L").smoothedRms;

    setRoute(fakeRoute("loading"));

    expect(state("L").smoothedRms).toBe(held);
    meter.dispose();
    container.remove();
  });

  test("loading binaural from Off does not reset: raw is still audible", () => {
    const { container, meter, tick, state, setRoute } = setup(
      fakeRoute("source", "off"),
    );
    tick(100);
    tick(200);
    const held = state("L").smoothedRms;

    setRoute(fakeRoute("loading", "binaural"));

    expect(state("L").smoothedRms).toBe(held);
    meter.dispose();
    container.remove();
  });

  test("a failed binaural init resets because the program becomes raw", () => {
    const { container, meter, tick, state, setRoute } = setup(
      fakeRoute("stereo"),
    );
    tick(100);
    tick(200);
    const held = state("L").smoothedRms;
    expect(held).toBeGreaterThan(-60);

    setRoute(fakeRoute("unavailable", "binaural"));

    // `unavailable` means the raw passthrough is audible, not Stereo.
    expect(state("L").smoothedRms).toBe(-60);
    meter.dispose();
    container.remove();
  });

  test("a new pose keeps the meter history", () => {
    const { container, meter, tick, state, setRoute } = setup(
      fakeRoute("binaural"),
    );
    tick(100);
    tick(200);
    const held = state("R").peakHold;

    setRoute(
      Object.freeze({
        ...fakeRoute("binaural"),
        settings: Object.freeze({
          ...fakeRoute("binaural").settings,
          yawDeg: 40,
        }),
      }),
    );

    expect(state("R").peakHold).toBe(held);
    meter.dispose();
    container.remove();
  });

  test("public resetLiveState clears every accumulated value", () => {
    const { container, meter, tick, state } = setup(fakeRoute("stereo"));
    tick(100);
    tick(200);
    meter.resetLiveState();
    expect(state("L").smoothedPeak).toBe(-60);
    expect(state("R").clipped).toBe(false);
    meter.dispose();
    container.remove();
  });
});
