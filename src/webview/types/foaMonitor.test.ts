import {
  FOA_MONITOR_CHANNEL_COUNT,
  FOA_MONITOR_DEFAULT_SETTINGS,
  clampPitchDeg,
  foaMonitorSettingsEqual,
  foaRoute,
  isFoaChannelOrder,
  isFoaMonitorMode,
  isFoaNormalization,
  normalizeYawDeg,
  rawChannelLabel,
  readonlyFoaMonitorSettings,
  sanitizeFoaMonitorSettings,
  type FoaMonitorSettings,
} from "./foaMonitor";

describe("FOA monitor contract", () => {
  test("defaults are off / WYZX / SN3D / 0 / 0 and frozen", () => {
    expect(FOA_MONITOR_DEFAULT_SETTINGS).toEqual({
      mode: "off",
      order: "WYZX",
      normalization: "SN3D",
      yawDeg: 0,
      pitchDeg: 0,
    });
    expect(Object.isFrozen(FOA_MONITOR_DEFAULT_SETTINGS)).toBe(true);
    expect(FOA_MONITOR_CHANNEL_COUNT).toBe(4);
  });

  test("sanitize falls back per field instead of leaking NaN", () => {
    expect(sanitizeFoaMonitorSettings(undefined)).toEqual(
      FOA_MONITOR_DEFAULT_SETTINGS,
    );
    const cleaned = sanitizeFoaMonitorSettings({
      mode: "surround" as never,
      order: "ACN" as never,
      normalization: "FuMa" as never,
      yawDeg: Number.NaN,
      pitchDeg: Number.POSITIVE_INFINITY,
    });
    expect(cleaned).toEqual(FOA_MONITOR_DEFAULT_SETTINGS);
  });

  test("sanitize keeps valid values and normalizes the pose", () => {
    const cleaned = sanitizeFoaMonitorSettings({
      mode: "binaural",
      order: "WXYZ",
      normalization: "N3D",
      yawDeg: 450,
      pitchDeg: -180,
    });
    expect(cleaned.mode).toBe("binaural");
    expect(cleaned.order).toBe("WXYZ");
    expect(cleaned.normalization).toBe("N3D");
    expect(cleaned.yawDeg).toBe(90);
    expect(cleaned.pitchDeg).toBe(-87);
  });

  test("a layout other than 4 channels forces the monitor off", () => {
    const cleaned = sanitizeFoaMonitorSettings(
      { mode: "binaural", order: "WXYZ" },
      { canUseMonitor: false },
    );
    expect(cleaned.mode).toBe("off");
    // Non-mode fields survive, so the next 4-channel document keeps them.
    expect(cleaned.order).toBe("WXYZ");
  });

  test("yaw wraps into (-180, 180] and never returns -180", () => {
    expect(normalizeYawDeg(0)).toBe(0);
    expect(normalizeYawDeg(180)).toBe(180);
    expect(normalizeYawDeg(-180)).toBe(180);
    expect(normalizeYawDeg(181)).toBe(-179);
    expect(normalizeYawDeg(-181)).toBe(179);
    expect(normalizeYawDeg(360)).toBe(0);
    expect(normalizeYawDeg(720.5)).toBeCloseTo(0.5, 10);
    expect(normalizeYawDeg(Number.NaN)).toBe(0);
    expect(normalizeYawDeg(Number.NEGATIVE_INFINITY)).toBe(0);
  });

  test("pitch clamps to ±87 and falls back to zero for non-finite input", () => {
    expect(clampPitchDeg(0)).toBe(0);
    expect(clampPitchDeg(89)).toBe(87);
    expect(clampPitchDeg(-89)).toBe(-87);
    expect(clampPitchDeg(Number.NaN)).toBe(0);
  });

  test("read-only snapshots are copies, not live references", () => {
    const settings = {
      ...FOA_MONITOR_DEFAULT_SETTINGS,
      mode: "stereo",
    } as FoaMonitorSettings;
    const snapshot = readonlyFoaMonitorSettings(settings);
    expect(Object.isFrozen(snapshot)).toBe(true);
    settings.mode = "binaural";
    expect(snapshot.mode).toBe("stereo");
    expect(() => {
      (snapshot as { mode: string }).mode = "off";
    }).toThrow();
  });

  test("equality compares every field", () => {
    const base = sanitizeFoaMonitorSettings({ mode: "stereo" });
    expect(foaMonitorSettingsEqual(base, { ...base })).toBe(true);
    expect(foaMonitorSettingsEqual(base, { ...base, yawDeg: 1 })).toBe(false);
    expect(foaMonitorSettingsEqual(base, { ...base, order: "WXYZ" })).toBe(
      false,
    );
    expect(
      foaMonitorSettingsEqual(base, { ...base, normalization: "N3D" }),
    ).toBe(false);
    expect(foaMonitorSettingsEqual(base, { ...base, mode: "off" })).toBe(false);
    expect(foaMonitorSettingsEqual(base, { ...base, pitchDeg: 2 })).toBe(false);
  });

  test("route snapshots are frozen and carry an optional detail", () => {
    const settings = readonlyFoaMonitorSettings(
      sanitizeFoaMonitorSettings({ mode: "binaural" }),
    );
    const ready = foaRoute("binaural", settings, 4);
    expect(Object.isFrozen(ready)).toBe(true);
    expect(Object.isFrozen(ready.settings)).toBe(true);
    expect(ready).toEqual({ stage: "binaural", settings, channelCount: 4 });
    const failed = foaRoute("unavailable", settings, 4, "HRIR load failed");
    expect(failed.detail).toBe("HRIR load failed");
  });

  test("guards reject unknown literals", () => {
    expect(isFoaMonitorMode("off")).toBe(true);
    expect(isFoaMonitorMode("stereo")).toBe(true);
    expect(isFoaMonitorMode("binaural")).toBe(true);
    expect(isFoaMonitorMode("Off")).toBe(false);
    expect(isFoaMonitorMode(undefined)).toBe(false);
    expect(isFoaChannelOrder("WYZX")).toBe(true);
    expect(isFoaChannelOrder("WXYZ")).toBe(true);
    expect(isFoaChannelOrder("ZYXW")).toBe(false);
    expect(isFoaNormalization("SN3D")).toBe(true);
    expect(isFoaNormalization("N3D")).toBe(true);
    expect(isFoaNormalization(null)).toBe(false);
  });
});

describe("raw channel labels", () => {
  const four = { order: "WYZX" as const, normalization: "SN3D" as const };

  test("4-channel WYZX SN3D labels the decoded component order", () => {
    expect([0, 1, 2, 3].map((i) => rawChannelLabel(i, 4, four))).toEqual([
      "Ch 1 · W (SN3D)",
      "Ch 2 · Y (SN3D)",
      "Ch 3 · Z (SN3D)",
      "Ch 4 · X (SN3D)",
    ]);
  });

  test("4-channel WXYZ N3D relabels without changing the index scheme", () => {
    const wxyz = { order: "WXYZ" as const, normalization: "N3D" as const };
    expect([0, 1, 2, 3].map((i) => rawChannelLabel(i, 4, wxyz))).toEqual([
      "Ch 1 · W (N3D)",
      "Ch 2 · X (N3D)",
      "Ch 3 · Y (N3D)",
      "Ch 4 · Z (N3D)",
    ]);
  });

  test("non-FOA layouts and out-of-range indices keep the neutral label", () => {
    expect(rawChannelLabel(0, 1, four)).toBe("Ch 1");
    expect(rawChannelLabel(1, 2, four)).toBe("Ch 2");
    expect(rawChannelLabel(5, 6, four)).toBe("Ch 6");
    expect(rawChannelLabel(4, 4, four)).toBe("Ch 5");
    expect(rawChannelLabel(-1, 4, four)).toBe("Ch 0");
    expect(rawChannelLabel(0, 4, null)).toBe("Ch 1 · W (SN3D)");
  });
});
