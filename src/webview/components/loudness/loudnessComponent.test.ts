import LoudnessComponent from "./loudnessComponent";
import LoudnessAnalysisState from "./loudnessAnalysisState";
import type LoudnessService from "../../services/loudnessService";
import type SequenceFeatureService from "../../services/sequenceFeatureService";
import type PlayerService from "../../services/playerService";
import type AnalyzeSettingsService from "../../services/analyzeSettingsService";
import { OfflineMonitorUnavailableError } from "../../services/offlineMonitorProgramService";
import { EventType } from "../../events";
import { MockAudioBuffer } from "../../../__mocks__/helper";

type SettingsSource = EventTarget & {
  foaMonitorSettings: Readonly<{
    mode: "off" | "stereo" | "binaural";
    order: "WYZX" | "WXYZ";
    normalization: "SN3D" | "N3D";
    yawDeg: number;
    pitchDeg: number;
  }>;
};

function settingsSource(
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

function audioBuffer(seconds = 1): AudioBuffer {
  const length = Math.round(48000 * seconds);
  return new MockAudioBuffer(4, length, 48000) as unknown as AudioBuffer;
}

interface Fixture {
  mount: HTMLElement;
  component: LoudnessComponent;
  state: LoudnessAnalysisState;
  loudnessService: LoudnessService;
  analyzeSettings: AnalyzeSettingsService;
  profile: jest.Mock;
  sequence: jest.Mock;
  settings: SettingsSource;
}

const defaultProfile = {
  timeSec: Float32Array.from([0, 0.5, 1]),
  momentaryLufs: Float32Array.from([Number.NaN, -18, -17]),
  shortTermLufs: Float32Array.from([Number.NaN, -16, -15]),
  truePeakDbTp: Float32Array.from([Number.NaN, -1, Number.NaN]),
  integratedLufs: -15,
  loudnessRangeLu: 3,
  maxTruePeakDbTp: -1,
  plrLu: 14,
};

function fixture(
  options: {
    monitorMode?: "off" | "stereo" | "binaural";
    withSequence?: boolean;
    analysisLabel?: string;
    analyze?: () => Promise<typeof defaultProfile>;
    analyzeSequence?: () => Promise<unknown>;
  } = {},
): Fixture {
  const mount = document.createElement("div");
  document.body.append(mount);
  const settings = settingsSource({ mode: options.monitorMode ?? "off" });
  const profile = jest.fn(
    options.analyze ?? (() => Promise.resolve(defaultProfile)),
  );
  const sequence = jest.fn(
    options.analyzeSequence ?? (() => Promise.resolve(null)),
  );
  const loudnessService = {
    analyzeFileProfile: profile,
    analysisLabel: options.analysisLabel ?? "Source",
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as LoudnessService;
  const sequenceFeatureService =
    options.withSequence === false
      ? null
      : ({
          analyzeProfile: sequence,
          analyzeHarmonics: jest.fn().mockResolvedValue(null),
          addEventListener: () => {},
          removeEventListener: () => {},
        } as unknown as SequenceFeatureService);

  const state = new LoudnessAnalysisState({
    settings,
    services: {
      loudness: loudnessService,
      sequence: sequenceFeatureService,
    },
  });
  const playerService = Object.assign(new EventTarget(), {
    setPlaybackPosition: jest.fn(),
  }) as unknown as PlayerService;
  const analyzeSettings = Object.assign(new EventTarget(), {
    minTime: 0,
    maxTime: 1,
    resetToDefaultTimeRange: jest.fn(),
  }) as unknown as AnalyzeSettingsService;

  const component = new LoudnessComponent(
    mount,
    loudnessService,
    playerService,
    analyzeSettings,
    audioBuffer(),
    sequenceFeatureService,
    state,
  );
  return {
    mount,
    component,
    state,
    loudnessService,
    analyzeSettings,
    profile,
    sequence,
    settings,
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
  }
}

function texts(root: HTMLElement, selector: string): string[] {
  return Array.from(root.querySelectorAll(selector)).map(
    (el) => el.textContent ?? "",
  );
}

describe("LoudnessComponent — inline and fullscreen share state", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("both panes carry the same render label, including the binaural pose", async () => {
    const f = fixture({
      monitorMode: "binaural",
      withSequence: false,
      analysisLabel: "FOA binaural render · WYZX · SN3D · yaw 0° · pitch 0°",
    });
    await settle();
    const labels = texts(f.mount, ".js-loudnessSource");
    expect(labels).toHaveLength(2);
    for (const label of labels) {
      expect(label).toBe(
        "FOA binaural render · WYZX · SN3D · yaw 0° · pitch 0°",
      );
    }
    f.component.dispose();
    f.state.dispose();
  });

  test("one analysis pass feeds both panes", async () => {
    const f = fixture({ withSequence: false });
    await settle();
    // Two panes mounted, one analysis: opening fullscreen shares the profiles.
    expect(f.profile).toHaveBeenCalledTimes(1);
    expect(texts(f.mount, ".js-lufsI")).toEqual(["-15.0 LUFS", "-15.0 LUFS"]);
    f.component.dispose();
    f.state.dispose();
  });

  test("a parameter change clears both panes before new data lands", async () => {
    const f = fixture({ withSequence: false });
    await settle();
    let resolveNext: (value: typeof defaultProfile) => void = () => {};
    f.profile.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveNext = resolve;
        }),
    );
    f.settings.foaMonitorSettings = Object.freeze({
      ...f.settings.foaMonitorSettings,
      mode: "stereo",
    });
    f.settings.dispatchEvent(new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR));
    await settle();
    // Both panes are cleared before the new profile exists.
    expect(texts(f.mount, ".js-lufsI")).toEqual(["—", "—"]);
    resolveNext(defaultProfile);
    await settle();
    expect(texts(f.mount, ".js-lufsI")).toEqual(["-15.0 LUFS", "-15.0 LUFS"]);
    f.component.dispose();
    f.state.dispose();
  });

  test("a sequence failure marks the F0/onset strips in both panes", async () => {
    const f = fixture({ withSequence: true });
    await settle();
    const placeholders = Array.from(
      f.mount.querySelectorAll(".js-f0Placeholder"),
    );
    expect(placeholders).toHaveLength(2);
    for (const el of placeholders) {
      expect(el.classList.contains("hidden")).toBe(false);
    }
    f.component.dispose();
    f.state.dispose();
  });

  test("a binaural render failure surfaces as unavailable in both panes", async () => {
    const f = fixture({
      monitorMode: "binaural",
      withSequence: false,
      analysisLabel: "FOA binaural render · WYZX · SN3D · yaw 0° · pitch 0°",
      analyze: () =>
        Promise.reject(
          new OfflineMonitorUnavailableError(
            "Binaural FOA renderer unavailable",
          ),
        ),
    });
    await settle();
    const statuses = texts(f.mount, ".js-loudnessStatus");
    expect(statuses).toHaveLength(2);
    for (const status of statuses) {
      expect(status).toContain("FOA monitor analysis unavailable");
    }
    // No legacy numbers survive under the FOA label.
    expect(texts(f.mount, ".js-lufsI")).toEqual(["—", "—"]);
    // The label still identifies the program that failed.
    for (const label of texts(f.mount, ".js-loudnessSource")) {
      expect(label).toContain("FOA binaural render");
    }
    f.component.dispose();
    f.state.dispose();
  });

  test("shared lane status repaints both panes", () => {
    const f = fixture({ withSequence: false });
    f.state.setLane("loudness", "analyzing");
    const statuses = texts(f.mount, ".js-loudnessStatus");
    expect(statuses).toHaveLength(2);
    for (const status of statuses) {
      expect(status).toContain("Analyzing loudness");
    }
    f.component.dispose();
    f.state.dispose();
  });

  test("drag-zoom selection shade and hover line render even when loudness profile is null and only sequence profile exists", async () => {
    const f = fixture({
      withSequence: true,
      analyze: () => Promise.reject(new Error("loudness unavailable")),
      analyzeSequence: () =>
        Promise.resolve({
          timeSec: Float32Array.from([0, 0.5, 1]),
          f0Hz: Float32Array.from([220, 440, 330]),
          f0Confidence: Float32Array.from([0.9, 0.9, 0.9]),
          onsetFlux: Float32Array.from([0, 0.4, 0.2]),
          sampleRate: 48000,
          hopSec: 0.5,
        }),
    });
    await settle();

    const strips = f.mount.querySelector(".js-loudnessStrips") as HTMLElement;
    const hoverLine = f.mount.querySelector(
      ".js-loudnessHoverLine",
    ) as HTMLElement;
    const hoverReadout = f.mount.querySelector(
      ".js-loudnessHoverReadout",
    ) as HTMLElement;
    const selection = f.mount.querySelector(
      ".js-loudnessSelection",
    ) as HTMLElement;
    strips.getBoundingClientRect = () =>
      ({
        left: 0,
        right: 400,
        top: 0,
        bottom: 240,
        width: 400,
        height: 240,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;

    strips.dispatchEvent(
      new MouseEvent("mousedown", { button: 0, clientX: 100, clientY: 80 }),
    );
    strips.dispatchEvent(
      new MouseEvent("mousemove", { clientX: 200, clientY: 80 }),
    );
    expect(hoverLine.style.display).toBe("block");
    expect(hoverReadout.style.visibility).toBe("visible");
    expect(hoverReadout.textContent).toContain("F0");
    expect(hoverReadout.textContent).toContain("Onset");
    expect(selection.style.display).toBe("block");
    expect(parseFloat(selection.style.width)).toBeCloseTo(100, 0);

    window.dispatchEvent(
      new MouseEvent("mouseup", { button: 0, clientX: 200, clientY: 80 }),
    );
    expect(selection.style.display).toBe("none");
    expect(f.analyzeSettings.minTime).toBeCloseTo(0.25, 2);
    expect(f.analyzeSettings.maxTime).toBeCloseTo(0.5, 2);

    f.component.dispose();
    f.state.dispose();
  });

  test("hover line, readout, and subsequent drag selection continue working after zooming into a sub-range", async () => {
    const f = fixture({ withSequence: false });
    await settle();

    const strips = f.mount.querySelector(".js-loudnessStrips") as HTMLElement;
    const hoverLine = f.mount.querySelector(
      ".js-loudnessHoverLine",
    ) as HTMLElement;
    const hoverReadout = f.mount.querySelector(
      ".js-loudnessHoverReadout",
    ) as HTMLElement;
    const selection = f.mount.querySelector(
      ".js-loudnessSelection",
    ) as HTMLElement;
    strips.getBoundingClientRect = () =>
      ({
        left: 0,
        right: 400,
        top: 0,
        bottom: 240,
        width: 400,
        height: 240,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;

    strips.dispatchEvent(
      new MouseEvent("mousedown", { button: 0, clientX: 100, clientY: 60 }),
    );
    strips.dispatchEvent(
      new MouseEvent("mousemove", { clientX: 300, clientY: 60 }),
    );
    strips.dispatchEvent(
      new MouseEvent("mouseup", { button: 0, clientX: 300, clientY: 60 }),
    );

    expect(f.analyzeSettings.minTime).toBeCloseTo(0.25, 2);
    expect(f.analyzeSettings.maxTime).toBeCloseTo(0.75, 2);

    strips.dispatchEvent(
      new MouseEvent("mousemove", { clientX: 200, clientY: 60 }),
    );
    expect(hoverLine.style.display).toBe("block");
    expect(hoverReadout.style.visibility).toBe("visible");
    expect(hoverReadout.textContent).toContain("0.50 s");

    strips.dispatchEvent(
      new MouseEvent("mousedown", { button: 0, clientX: 150, clientY: 60 }),
    );
    strips.dispatchEvent(
      new MouseEvent("mousemove", { clientX: 250, clientY: 60 }),
    );
    expect(selection.style.display).toBe("block");
    expect(parseFloat(selection.style.width)).toBeCloseTo(100, 0);
    window.dispatchEvent(
      new MouseEvent("mouseup", { button: 0, clientX: 250, clientY: 60 }),
    );
    expect(selection.style.display).toBe("none");

    f.component.dispose();
    f.state.dispose();
  });
});
