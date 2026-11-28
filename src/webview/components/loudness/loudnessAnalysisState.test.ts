import LoudnessAnalysisState, {
  LOUDNESS_ANALYSIS_STATE_CHANGED,
  LOUDNESS_PROFILES_CHANGED,
  MONITOR_UNAVAILABLE_MESSAGE,
  SEQUENCE_UNAVAILABLE_MESSAGE,
  type LoudnessAnalysisSnapshot,
  type LoudnessProfilesSnapshot,
} from "./loudnessAnalysisState";
import { EventType } from "../../events";
import {
  OfflineMonitorCancelledError,
  OfflineMonitorUnavailableError,
} from "../../services/offlineMonitorProgramService";
import type { LoudnessProfile } from "../../services/loudnessService";

type SettingsSource = EventTarget & {
  foaMonitorSettings: Readonly<{
    mode: "off" | "stereo" | "binaural";
    order: "WYZX" | "WXYZ";
    normalization: "SN3D" | "N3D";
    yawDeg: number;
    pitchDeg: number;
  }>;
};

function settings(
  initial: Partial<SettingsSource["foaMonitorSettings"]> = {},
): SettingsSource {
  const source = new EventTarget() as SettingsSource;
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

const profile: LoudnessProfile = {
  timeSec: Float32Array.from([0, 1]),
  momentaryLufs: Float32Array.from([Number.NaN, -18]),
  shortTermLufs: Float32Array.from([Number.NaN, -16]),
  truePeakDbTp: Float32Array.from([Number.NaN, -1]),
  integratedLufs: -15,
  loudnessRangeLu: 3,
  maxTruePeakDbTp: -1,
  plrLu: 14,
};

function services(
  overrides: {
    loudness?: () => Promise<LoudnessProfile>;
    sequence?: () => Promise<never>;
  } = {},
) {
  return {
    loudness: {
      analysisLabel: "Source",
      analyzeFileProfile:
        overrides.loudness ?? (() => Promise.resolve(profile)),
    },
    sequence: overrides.sequence
      ? { analyzeProfile: overrides.sequence }
      : undefined,
  };
}

function subscribe(state: LoudnessAnalysisState) {
  const seen: LoudnessAnalysisSnapshot[] = [];
  const profiles: LoudnessProfilesSnapshot[] = [];
  state.addEventListener(LOUDNESS_ANALYSIS_STATE_CHANGED, ((
    event: CustomEvent<LoudnessAnalysisSnapshot>,
  ) => {
    seen.push(event.detail);
  }) as EventListener);
  state.addEventListener(LOUDNESS_PROFILES_CHANGED, ((
    event: CustomEvent<LoudnessProfilesSnapshot>,
  ) => {
    profiles.push(event.detail);
  }) as EventListener);
  return { seen, profiles };
}

describe("LoudnessAnalysisState", () => {
  test("defaults to the decoded source with both lanes idle", () => {
    const state = new LoudnessAnalysisState({
      settings: settings(),
      services: services(),
    });
    expect(state.label).toBe("Source");
    expect(state.snapshot).toEqual({
      revision: 0,
      label: "Source",
      loudnessStatus: "idle",
      loudnessMessage: null,
      sequenceStatus: "idle",
      sequenceMessage: null,
      busy: false,
    });
    state.dispose();
  });

  test("tracks the FOA label from the settings source", () => {
    const state = new LoudnessAnalysisState({
      settings: settings({ mode: "binaural", yawDeg: 12, pitchDeg: 3 }),
      services: services(),
    });
    expect(state.label).toBe(
      "FOA binaural render · WYZX · SN3D · yaw 12° · pitch 3°",
    );
    state.dispose();
  });

  test("falls back to the service label when no settings source is passed", () => {
    const local = services();
    local.loudness.analysisLabel = "FOA stereo render · WXYZ · SN3D";
    const state = new LoudnessAnalysisState({ services: local });
    expect(state.label).toBe("FOA stereo render · WXYZ · SN3D");
    state.dispose();
  });

  test("keeps the two lane errors apart", () => {
    const state = new LoudnessAnalysisState({
      settings: settings(),
      services: services(),
    });
    const { seen } = subscribe(state);
    state.setLane("loudness", "error", MONITOR_UNAVAILABLE_MESSAGE);
    state.setLane("sequence", "ready");
    const latest = seen[seen.length - 1];
    // A loudness failure leaves the sequence lane alone, and vice versa.
    expect(latest.loudnessStatus).toBe("error");
    expect(latest.loudnessMessage).toBe(MONITOR_UNAVAILABLE_MESSAGE);
    expect(latest.sequenceStatus).toBe("ready");
    expect(latest.sequenceMessage).toBeNull();
    expect(latest.busy).toBe(false);
    state.dispose();
  });

  test("setting the same lane state twice emits nothing new", () => {
    const state = new LoudnessAnalysisState({
      settings: settings(),
      services: services(),
    });
    const { seen } = subscribe(state);
    state.setLane("loudness", "analyzing");
    state.setLane("loudness", "analyzing");
    expect(seen).toHaveLength(1);
    state.dispose();
  });

  test("progress text is part of the sequence lane, not a separate status", () => {
    const state = new LoudnessAnalysisState({
      settings: settings(),
      services: services(),
    });
    const { seen } = subscribe(state);
    state.setSequenceProgress(41.6);
    expect(seen[0].sequenceMessage).toBe("Analyzing features… 42%");
    expect(seen[0].sequenceStatus).toBe("analyzing");
    expect(seen[0].busy).toBe(true);
    state.dispose();
  });

  test("a monitor parameter change voids both lanes immediately", () => {
    const source = settings({ mode: "stereo" });
    const state = new LoudnessAnalysisState({
      settings: source,
      services: services({ sequence: () => Promise.reject(new Error("x")) }),
    });
    state.setLane("loudness", "ready");
    state.setLane("sequence", "error", "Essentia unavailable");
    const { seen, profiles } = subscribe(state);

    source.foaMonitorSettings = Object.freeze({
      ...source.foaMonitorSettings,
      order: "WXYZ",
    });
    source.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      label: "FOA stereo render · WXYZ · SN3D",
      loudnessStatus: "analyzing",
      loudnessMessage: null,
      sequenceStatus: "analyzing",
      sequenceMessage: null,
      busy: true,
    });
    // Profiles are cleared in the same tick, before any new render exists.
    expect(profiles).toHaveLength(1);
    expect(profiles[0].loudness).toBeNull();
    expect(profiles[0].sequence).toBeNull();
    expect(state.revision).toBe(1);
    state.dispose();
  });

  test("dispose stops following the settings source", () => {
    const source = settings({ mode: "stereo" });
    const state = new LoudnessAnalysisState({
      settings: source,
      services: services(),
    });
    const { seen } = subscribe(state);
    state.dispose();
    source.foaMonitorSettings = Object.freeze({
      ...source.foaMonitorSettings,
      order: "WXYZ",
    });
    source.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
    expect(seen).toHaveLength(0);
  });
});

describe("LoudnessAnalysisState — single shared load", () => {
  test("ensureLoaded runs each service once no matter how often panes ask", async () => {
    const loudness = jest.fn(() => Promise.resolve(profile));
    const sequence = jest.fn(() => Promise.resolve(null as never));
    const state = new LoudnessAnalysisState({
      settings: settings(),
      services: {
        loudness: { analysisLabel: "Source", analyzeFileProfile: loudness },
        sequence: { analyzeProfile: sequence },
      },
    });
    // Inline mount, then fullscreen mount: the second joins the same promise.
    await Promise.all([state.ensureLoaded(), state.ensureLoaded()]);
    await state.ensureLoaded();
    expect(loudness).toHaveBeenCalledTimes(1);
    expect(sequence).toHaveBeenCalledTimes(1);
    expect(state.loudnessProfile).toBe(profile);
    state.dispose();
  });

  test("publishes ready profiles to the pane subscribers", async () => {
    const state = new LoudnessAnalysisState({
      settings: settings(),
      services: services(),
    });
    const { profiles } = subscribe(state);
    await state.ensureLoaded();
    const latest = profiles[profiles.length - 1];
    expect(latest.loudness).toBe(profile);
    expect(state.snapshot.loudnessStatus).toBe("ready");
    state.dispose();
  });

  test("a typed binaural failure reports the FOA message, not numbers", async () => {
    const state = new LoudnessAnalysisState({
      settings: settings({ mode: "binaural" }),
      services: {
        loudness: {
          analysisLabel:
            "FOA binaural render · WYZX · SN3D · yaw 0° · pitch 0°",
          analyzeFileProfile: () =>
            Promise.reject(
              new OfflineMonitorUnavailableError(
                "Binaural FOA renderer unavailable",
              ),
            ),
        },
      },
    });
    await state.ensureLoaded();
    expect(state.loudnessProfile).toBeNull();
    expect(state.snapshot.loudnessStatus).toBe("error");
    expect(state.snapshot.loudnessMessage).toBe(MONITOR_UNAVAILABLE_MESSAGE);
    state.dispose();
  });

  test("an untyped failure still clears numbers instead of keeping legacy values", async () => {
    const state = new LoudnessAnalysisState({
      settings: settings({ mode: "binaural" }),
      services: {
        loudness: {
          analysisLabel: "Source",
          analyzeFileProfile: () =>
            Promise.reject(new Error("worklet exploded")),
        },
      },
    });
    await state.ensureLoaded();
    expect(state.loudnessProfile).toBeNull();
    expect(state.snapshot.loudnessStatus).toBe("error");
    expect(state.snapshot.loudnessMessage).toBe("Could not analyze loudness.");
    state.dispose();
  });

  test("a superseded load leaves the newer revision in charge", async () => {
    let rejectFirst: (error: Error) => void = () => {};
    const loudness = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<LoudnessProfile>((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockResolvedValue(profile);
    const source = settings({ mode: "stereo" });
    const state = new LoudnessAnalysisState({
      settings: source,
      services: {
        loudness: { analysisLabel: "Source", analyzeFileProfile: loudness },
      },
    });
    const first = state.ensureLoaded();
    source.foaMonitorSettings = Object.freeze({
      ...source.foaMonitorSettings,
      order: "WXYZ",
    });
    source.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
    rejectFirst(new OfflineMonitorCancelledError());
    await first;
    // The cancelled pass did not surface an error over the new revision; the
    // parameter change already restarted the analysis for the new key.
    await state.ensureLoaded();
    expect(state.snapshot.loudnessStatus).toBe("ready");
    expect(state.snapshot.loudnessMessage).toBeNull();
    expect(loudness).toHaveBeenCalledTimes(2);
    state.dispose();
  });

  test("a sequence failure reports its own message and keeps loudness", async () => {
    const state = new LoudnessAnalysisState({
      settings: settings(),
      services: {
        loudness: {
          analysisLabel: "Source",
          analyzeFileProfile: () => Promise.resolve(profile),
        },
        sequence: {
          analyzeProfile: () => Promise.resolve(null as never),
        },
      },
    });
    await state.ensureLoaded();
    expect(state.loudnessProfile).toBe(profile);
    expect(state.snapshot.loudnessStatus).toBe("ready");
    expect(state.snapshot.sequenceStatus).toBe("error");
    expect(state.snapshot.sequenceMessage).toBe(SEQUENCE_UNAVAILABLE_MESSAGE);
    state.dispose();
  });

  test("disposing mid-load drops the in-flight profiles", async () => {
    let resolve: (value: LoudnessProfile) => void = () => {};
    const state = new LoudnessAnalysisState({
      settings: settings(),
      services: {
        loudness: {
          analysisLabel: "Source",
          analyzeFileProfile: () =>
            new Promise<LoudnessProfile>((r) => {
              resolve = r;
            }),
        },
      },
    });
    const pending = state.ensureLoaded();
    state.dispose();
    resolve(profile);
    await pending;
    expect(state.loudnessProfile).toBeNull();
    expect(state.snapshot.loudnessStatus).toBe("analyzing");
  });
});

describe("LoudnessAnalysisState — invalidation coalescing", () => {
  test("both services announcing one change restart analysis only once", async () => {
    const source = settings({ mode: "off" });
    const loudnessEvents = new EventTarget();
    const sequenceEvents = new EventTarget();
    const loudness = jest.fn(() => Promise.resolve(profile));
    const sequence = jest.fn(() => Promise.resolve(null as never));
    const state = new LoudnessAnalysisState({
      settings: source,
      services: {
        loudness: Object.assign(loudnessEvents, {
          analysisLabel: "Source",
          analyzeFileProfile: loudness,
        }),
        sequence: Object.assign(sequenceEvents, {
          analyzeProfile: sequence,
        }),
      },
    });
    await state.ensureLoaded();
    expect(loudness).toHaveBeenCalledTimes(1);
    expect(sequence).toHaveBeenCalledTimes(1);

    source.foaMonitorSettings = Object.freeze({
      ...source.foaMonitorSettings,
      mode: "stereo",
    });
    source.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
    // The services notify their own invalidation for the same change.
    loudnessEvents.dispatchEvent(new Event("loudness-analysis-invalidated"));
    sequenceEvents.dispatchEvent(new Event("sequence-analysis-invalidated"));
    await state.ensureLoaded();
    expect(loudness).toHaveBeenCalledTimes(2);
    expect(sequence).toHaveBeenCalledTimes(2);
    state.dispose();
  });

  test("analysis stays lazy until a pane asks", async () => {
    const source = settings({ mode: "stereo" });
    const loudness = jest.fn(() => Promise.resolve(profile));
    const state = new LoudnessAnalysisState({
      settings: source,
      services: {
        loudness: { analysisLabel: "Source", analyzeFileProfile: loudness },
      },
    });
    // Constructing the state (and mounting nothing) renders nothing.
    source.foaMonitorSettings = Object.freeze({
      ...source.foaMonitorSettings,
      yawDeg: 10,
    });
    source.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
    expect(loudness).not.toHaveBeenCalled();
    await state.ensureLoaded();
    expect(loudness).toHaveBeenCalledTimes(1);
    state.dispose();
  });
});
