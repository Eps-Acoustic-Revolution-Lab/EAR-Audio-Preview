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

  test("Off is raw passthrough and never claims an ambisonic layout", () => {
    const model = describeFoaRoute(route("source", { mode: "off" }), "source");
    expect(model.visible).toBe(true);
    expect(model.label).toBe("Raw 4ch");
    expect(model.detail).toContain("as-is");
    // No W/Y/Z/X axes: nothing has declared this file ambisonic.
    expect(model.detail).not.toMatch(/[WYZX]\s/);
    expect(model.title).toMatch(/not assumed to be ambisonic/i);
    expect(model.tone).toBe("source");
    expect(model.retryable).toBe(false);
  });

  test("an armed program on a stopped monitor reports it is armed", () => {
    const model = describeFoaRoute(
      route("source", { mode: "stereo" }),
      "source",
    );
    expect(model.label).toBe("Raw 4ch");
    expect(model.detail).toContain("not decoded");
    expect(model.detail).toContain("FOA Stereo armed");
    expect(model.title).toMatch(/starts with playback/i);
  });

  test("stereo decode reports the fixed decode and the axes in use", () => {
    const model = describeFoaRoute(route("stereo"), "stereo");
    expect(model.label).toBe("FOA Stereo");
    expect(model.detail).toContain("W Y Z X");
    expect(model.detail).toContain("SN3D");
    expect(model.title).toContain(".5W + .25X");
    expect(model.tone).toBe("stereo");
    expect(model.retryable).toBe(false);
  });

  test("binaural reports the HRIR render", () => {
    const model = describeFoaRoute(
      route("binaural", { mode: "binaural" }),
      "binaural",
    );
    expect(model.label).toBe("FOA Binaural");
    expect(model.tone).toBe("binaural");
    expect(model.title).toMatch(/head pose/i);
  });

  test("loading from Stereo keeps reporting Stereo as the audible program", () => {
    const model = describeFoaRoute(
      route("loading", { mode: "binaural" }),
      "stereo",
    );
    expect(model.label).toBe("FOA Stereo");
    expect(model.detail).toMatch(/loading FOA Binaural/i);
    expect(model.tone).toBe("stereo");
  });

  test("loading from Off keeps reporting the raw passthrough", () => {
    const model = describeFoaRoute(
      route("loading", { mode: "binaural" }),
      "source",
    );
    expect(model.label).toBe("Raw 4ch");
    expect(model.detail).toMatch(/Channels as-is · loading FOA Binaural/i);
    expect(model.tone).toBe("source");
    // Still not calling it FOA, and not naming ambisonic axes.
    expect(model.detail).not.toMatch(/W Y Z X/);
  });

  test("loading without an explicit program does not assume Stereo", () => {
    const model = describeFoaRoute(route("loading", { mode: "binaural" }));
    expect(model.label).toBe("Raw 4ch");
    expect(model.tone).toBe("source");
  });

  test("unavailable is the raw passthrough with a retry", () => {
    const model = describeFoaRoute(
      route("unavailable", { mode: "binaural" }, 4, "HRIR init failed"),
      "source",
    );
    expect(model.label).toBe("Raw 4ch");
    expect(model.detail).toBe("HRIR init failed");
    expect(model.tone).toBe("unavailable");
    expect(model.retryable).toBe(true);
    expect(model.title).toMatch(/click to retry/i);
    expect(model.title).toMatch(/unchanged/i);
  });

  test("unavailable is raw even when it came from Stereo", () => {
    // The player reports `source` after a failed init regardless of origin.
    const model = describeFoaRoute(
      route("unavailable", { mode: "binaural" }),
      "source",
    );
    expect(model.label).toBe("Raw 4ch");
    expect(model.tone).toBe("unavailable");
  });

  test("a WXYZ/N3D stereo source names the axes it actually carries", () => {
    const model = describeFoaRoute(
      route("stereo", { order: "WXYZ", normalization: "N3D" }),
      "stereo",
    );
    expect(model.detail).toContain("W X Y Z");
    expect(model.detail).toContain("N3D");
  });

  test("requested and effective are both surfaced when they disagree", () => {
    // Binaural requested while Stereo is still what plays: the difference is
    // stated, and during loading the note already explains the pending request.
    const model = describeFoaRoute(
      route("stereo", { mode: "binaural" }),
      "stereo",
    );
    expect(model.label).toBe("FOA Stereo");
    expect(model.detail).toBe("requested FOA Binaural");
  });

  test("a settled stage overrides the previous program", () => {
    // `stereo` and `binaural` are settled programs: the previous program is
    // irrelevant once the graph reports one of them.
    expect(describeFoaRoute(route("stereo"), "source").label).toBe(
      "FOA Stereo",
    );
    expect(describeFoaRoute(route("binaural"), "source").label).toBe(
      "FOA Binaural",
    );
    expect(
      describeFoaRoute(route("source", { mode: "off" }), "stereo").label,
    ).toBe("Raw 4ch");
  });
});
