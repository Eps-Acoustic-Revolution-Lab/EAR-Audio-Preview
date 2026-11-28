import {
  foaEffectiveProgramFor,
  isFoaEffectiveProgram,
  settledFoaProgram,
} from "./foaLiveProgram";

describe("foaLiveProgram", () => {
  test("settled stages map to themselves", () => {
    expect(settledFoaProgram("source")).toBe("source");
    expect(settledFoaProgram("stereo")).toBe("stereo");
    expect(settledFoaProgram("binaural")).toBe("binaural");
  });

  test("loading and unavailable are states, not programs", () => {
    expect(settledFoaProgram("loading")).toBeNull();
    expect(settledFoaProgram("unavailable")).toBeNull();
  });

  test("loading keeps whatever was audible before", () => {
    for (const previous of ["source", "stereo", "binaural"] as const) {
      expect(foaEffectiveProgramFor("loading", previous)).toBe(previous);
    }
  });

  test("unavailable is always the original passthrough, even from Stereo", () => {
    for (const previous of ["source", "stereo", "binaural"] as const) {
      expect(foaEffectiveProgramFor("unavailable", previous)).toBe("source");
    }
  });

  test("a settled stage ignores the previous program", () => {
    expect(foaEffectiveProgramFor("stereo", "source")).toBe("stereo");
    expect(foaEffectiveProgramFor("binaural", "source")).toBe("binaural");
    expect(foaEffectiveProgramFor("source", "binaural")).toBe("source");
  });

  test("isFoaEffectiveProgram accepts only the three programs", () => {
    for (const value of ["source", "stereo", "binaural"]) {
      expect(isFoaEffectiveProgram(value)).toBe(true);
    }
    for (const value of [
      "loading",
      "unavailable",
      "off",
      "",
      null,
      undefined,
      0,
    ]) {
      expect(isFoaEffectiveProgram(value)).toBe(false);
    }
  });
});
