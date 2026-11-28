import { describeFoaRoute } from "./foaRouteBadge";
import type {
  FoaMonitorSettings,
  FoaPlaybackRoute,
} from "../../types/foaMonitor";

const fourSettings: Readonly<FoaMonitorSettings> = Object.freeze({
  mode: "stereo",
  order: "WYZX",
  normalization: "SN3D",
  yawDeg: 0,
  pitchDeg: 0,
});

function route(
  stage: FoaPlaybackRoute["stage"],
  overrides: Partial<FoaMonitorSettings> = {},
  channelCount = 4,
  detail?: string,
): FoaPlaybackRoute {
  return Object.freeze({
    stage,
    settings: Object.freeze({ ...fourSettings, ...overrides }),
    channelCount,
    ...(detail === undefined ? {} : { detail }),
  });
}

describe("describeFoaRoute", () => {
  test.each([1, 2, 6])("no badge for a %i-channel route", (channels) => {
    expect(
      describeFoaRoute(route("source", { mode: "off" }, channels)).visible,
    ).toBe(false);
  });

  test("no badge when the host exposes no route", () => {
    expect(describeFoaRoute(null).visible).toBe(false);
    expect(describeFoaRoute(undefined).visible).toBe(false);
  });

  test("raw four-channel playback says the channels are not auto-decoded", () => {
    const model = describeFoaRoute(route("source", { mode: "off" }));
    expect(model.visible).toBe(true);
    expect(model.label).toBe("Raw 4ch");
    expect(model.detail).toContain("W Y Z X");
    expect(model.detail).toContain("SN3D");
    expect(model.title).toMatch(/not assumed to be ambisonic/i);
    expect(model.tone).toBe("source");
  });

  test("an armed program on a stopped monitor reports it is armed", () => {
    const model = describeFoaRoute(route("source", { mode: "stereo" }));
    expect(model.detail).toContain("armed FOA Stereo");
    expect(model.title).toMatch(/starts with playback/i);
  });

  test("stereo decode reports the fixed decode", () => {
    const model = describeFoaRoute(route("stereo"));
    expect(model.label).toBe("FOA Stereo");
    expect(model.detail).toBe("");
    expect(model.title).toContain(".5W + .25X");
    expect(model.retryable).toBe(false);
  });

  test("binaural reports the HRIR render", () => {
    const model = describeFoaRoute(route("binaural", { mode: "binaural" }));
    expect(model.label).toBe("FOA Binaural");
    expect(model.tone).toBe("binaural");
    expect(model.title).toMatch(/head pose/i);
  });

  test("loading folds onto the audible stereo decode", () => {
    const model = describeFoaRoute(route("loading", { mode: "binaural" }));
    expect(model.label).toBe("FOA Binaural → Stereo");
    expect(model.detail).toMatch(/stereo decode audible/i);
    expect(model.tone).toBe("stereo");
  });

  test("unavailable explains the fallback and offers a retry", () => {
    const model = describeFoaRoute(
      route("unavailable", { mode: "binaural" }, 4, "HRIR init failed"),
    );
    expect(model.label).toBe("FOA Binaural → Stereo");
    expect(model.detail).toBe("HRIR init failed");
    expect(model.tone).toBe("unavailable");
    expect(model.retryable).toBe(true);
    expect(model.title).toMatch(/click to retry/i);
  });

  test("a WXYZ/N3D source names the axes it actually carries", () => {
    const model = describeFoaRoute(
      route("source", { mode: "off", order: "WXYZ", normalization: "N3D" }),
    );
    expect(model.detail).toContain("W X Y Z");
    expect(model.detail).toContain("N3D");
  });

  test("requested and effective are both surfaced when they disagree", () => {
    const model = describeFoaRoute(route("stereo", { mode: "binaural" }));
    expect(model.label).toBe("FOA Stereo");
    expect(model.detail).toBe("requested FOA Binaural");
  });
});
