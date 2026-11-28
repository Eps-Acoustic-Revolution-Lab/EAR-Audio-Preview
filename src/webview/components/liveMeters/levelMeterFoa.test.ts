import LevelMeterComponent from "./levelMeterComponent";
import { EventType } from "../../events";
import type { FoaPlaybackRoute } from "../../types/foaMonitor";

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
    });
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
    return { container, host, meter, tick, state };
  }

  test("an effective program change clears peaks, clip and session maxima", () => {
    const { container, host, meter, tick, state } = setup(
      fakeRoute("binaural"),
    );
    tick(100);
    tick(200);
    state("L").sessionMaxSamplePeakDbFs = 1.5;
    expect(state("L").smoothedRms).toBeGreaterThan(-60);

    host.foaRoute = fakeRoute("stereo");
    host.dispatchEvent(new CustomEvent(EventType.PLAYER_FOA_ROUTE_CHANGED));

    expect(state("L").smoothedRms).toBe(-60);
    expect(state("L").peakHold).toBe(-60);
    expect(state("L").sessionMaxSamplePeakDbFs).toBe(Number.NEGATIVE_INFINITY);
    meter.dispose();
    container.remove();
  });

  test("loading binaural does not reset: stereo is still the audible program", () => {
    const { container, host, meter, tick, state } = setup(fakeRoute("stereo"));
    tick(100);
    tick(200);
    const held = state("L").smoothedRms;

    host.foaRoute = fakeRoute("loading");
    host.dispatchEvent(new CustomEvent(EventType.PLAYER_FOA_ROUTE_CHANGED));

    expect(state("L").smoothedRms).toBe(held);
    meter.dispose();
    container.remove();
  });

  test("a new pose keeps the meter history", () => {
    const { container, host, meter, tick, state } = setup(
      fakeRoute("binaural"),
    );
    tick(100);
    tick(200);
    const held = state("R").peakHold;

    host.foaRoute = Object.freeze({
      ...fakeRoute("binaural"),
      settings: Object.freeze({
        ...fakeRoute("binaural").settings,
        yawDeg: 40,
      }),
    });
    host.dispatchEvent(new CustomEvent(EventType.PLAYER_FOA_ROUTE_CHANGED));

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
