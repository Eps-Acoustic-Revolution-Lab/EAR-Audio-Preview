import {
  FOA_CANONICAL_AXES,
  FOA_MONITOR_FADE_SECONDS,
  FOA_N3D_DIRECTION_SCALE,
  applyFoaOrientation,
  canonicalInputMap,
  foaCanonicalTaps,
  foaOrientationElements,
  foaOrientationMatrix,
  foaStereoMatrix,
  foaStereoTaps,
  normalizationGains,
} from "./foaMath";

const SQRT3 = Math.sqrt(3);

describe("canonical channel mapping", () => {
  test("WYZX is the identity and WXYZ maps [0,2,3,1]", () => {
    expect(canonicalInputMap("WYZX")).toEqual([0, 1, 2, 3]);
    expect(canonicalInputMap("WXYZ")).toEqual([0, 2, 3, 1]);
  });

  test("WXYZ taps read W,X,Y,Z from input channels 0,1,2,3", () => {
    const taps = foaCanonicalTaps("WXYZ", "SN3D");
    expect(taps.map((t) => [t.axis, t.inputIndex, t.gain])).toEqual([
      ["W", 0, 1],
      ["Y", 2, 1],
      ["Z", 3, 1],
      ["X", 1, 1],
    ]);
  });

  test("canonical order is WYZX for both source orders", () => {
    expect(FOA_CANONICAL_AXES).toEqual(["W", "Y", "Z", "X"]);
    expect(foaCanonicalTaps("WYZX", "SN3D").map((t) => t.axis)).toEqual([
      ...FOA_CANONICAL_AXES,
    ]);
    expect(foaCanonicalTaps("WXYZ", "SN3D").map((t) => t.axis)).toEqual([
      ...FOA_CANONICAL_AXES,
    ]);
  });

  test("every mapping is a permutation of the four decoded channels", () => {
    for (const order of ["WYZX", "WXYZ"] as const) {
      const inputs = foaCanonicalTaps(order, "SN3D").map((t) => t.inputIndex);
      expect([...inputs].sort()).toEqual([0, 1, 2, 3]);
    }
  });
});

describe("normalization", () => {
  test("SN3D applies no gain", () => {
    expect(normalizationGains("SN3D")).toEqual([1, 1, 1, 1]);
  });

  test("N3D leaves W alone and divides direction channels by sqrt(3)", () => {
    expect(FOA_N3D_DIRECTION_SCALE).toBeCloseTo(1 / SQRT3, 15);
    expect(normalizationGains("N3D")).toEqual([
      1,
      1 / SQRT3,
      1 / SQRT3,
      1 / SQRT3,
    ]);
  });

  test("N3D taps keep W at unity for both source orders", () => {
    for (const order of ["WYZX", "WXYZ"] as const) {
      const taps = foaCanonicalTaps(order, "N3D");
      const w = taps.find((t) => t.axis === "W");
      expect(w?.gain).toBe(1);
      for (const tap of taps.filter((t) => t.axis !== "W")) {
        expect(tap.gain).toBeCloseTo(1 / SQRT3, 15);
      }
    }
  });
});

describe("fixed stereo decode", () => {
  const matrix = foaStereoMatrix();

  test("L/R = .5W + .25X +/- .25Y with Z unused", () => {
    const [w, y, z, x] = [0, 1, 2, 3].map((index) =>
      matrix.map((r) => r[index]),
    );
    expect(w).toEqual([0.5, 0.5]);
    expect(x).toEqual([0.25, 0.25]);
    expect(y).toEqual([0.25, -0.25]);
    expect(z).toEqual([0, 0]);
  });

  test("the taps describe the same matrix as explicit terms", () => {
    const terms = foaStereoTaps();
    const gainOf = (
      side: readonly { axis: string; gain: number }[],
      axis: string,
    ) => side.find((term) => term.axis === axis)?.gain ?? 0;
    // Every canonical axis except Z contributes at its documented weight.
    for (const side of [terms.left, terms.right]) {
      expect(gainOf(side, "W")).toBe(0.5);
      expect(Math.abs(gainOf(side, "X"))).toBe(0.25);
      expect(Math.abs(gainOf(side, "Y"))).toBe(0.25);
    }
    // Y is the only axis whose sign differs between the sides.
    expect(gainOf(terms.left, "Y")).toBe(0.25);
    expect(gainOf(terms.right, "Y")).toBe(-0.25);
    expect(terms.left.map((t) => t.axis)).toEqual(["W", "X", "Y"]);
    expect(terms.right.map((t) => t.axis)).toEqual(["W", "X", "Y"]);
  });

  test("a hard-left Y source lands entirely on L", () => {
    // Y = +1 (SN3D) is the left direction: L gets +.25, R gets -.25.
    const [leftRow, rightRow] = matrix;
    expect(leftRow[1] - rightRow[1]).toBe(0.5);
    expect(leftRow[1] + rightRow[1]).toBe(0);
  });

  test("the same physical source decodes identically in both channel orders", () => {
    // One physical FOA frame: W=1, X=2, Y=3, Z=4.
    const wxyzSource = [1, 2, 3, 4]; // decoded as W, X, Y, Z
    const wyzxSource = [1, 3, 4, 2]; // the same frame, decoded as W, Y, Z, X

    const canonicalFrom = (
      source: number[],
      order: "WYZX" | "WXYZ",
    ): number[] => {
      const canonical = [0, 0, 0, 0];
      foaCanonicalTaps(order, "SN3D").forEach((tap, index) => {
        canonical[index] = source[tap.inputIndex] * tap.gain;
      });
      return canonical;
    };
    expect(canonicalFrom(wxyzSource, "WXYZ")).toEqual([1, 3, 4, 2]);
    expect(canonicalFrom(wyzxSource, "WYZX")).toEqual([1, 3, 4, 2]);

    const project = (channels: number[]) =>
      matrix.map((row) =>
        row.reduce((sum, gain, index) => sum + gain * channels[index], 0),
      );
    expect(project(canonicalFrom(wxyzSource, "WXYZ"))).toEqual(
      project(canonicalFrom(wyzxSource, "WYZX")),
    );
    // L = .5·1 + .25·2 + .25·3 = 1.75; R = .5·1 + .25·2 − .25·3 = 0.25.
    expect(project(canonicalFrom(wyzxSource, "WYZX"))).toEqual([1.75, 0.25]);
  });

  test("fade default is 10 ms", () => {
    expect(FOA_MONITOR_FADE_SECONDS).toBeCloseTo(0.01, 12);
  });
});

describe("head orientation matrix", () => {
  const near = (a: number, b: number) => expect(a).toBeCloseTo(b, 6);
  /** `+0` also collapses `-0`, which `Float32Array` preserves. */
  const plain = (elements: ArrayLike<number>) =>
    Array.from(elements, (value) => value + 0);

  test("origin pose is identity in column-major layout", () => {
    expect(plain(foaOrientationElements(0, 0))).toEqual([
      1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
    ]);
  });

  test("yaw 90 rotates +X onto -Z and is column-major", () => {
    const elements = foaOrientationElements(90, 0);
    const v = applyFoaOrientation(elements, [1, 0, 0]);
    near(v[0], 0);
    near(v[1], 0);
    near(v[2], -1);
  });

  test("pitch clamps at 87 and tilts +Z down in view space", () => {
    const clamped = applyFoaOrientation(
      foaOrientationElements(0, 90),
      [0, 0, 1],
    );
    const reference = applyFoaOrientation(
      foaOrientationElements(0, 87),
      [0, 0, 1],
    );
    expect(clamped).toEqual(reference);
    // Looking up moves world +Z down: y < 0, z > 0, still a unit vector.
    near(clamped[0], 0);
    expect(clamped[1]).toBeCloseTo(-Math.sin((87 * Math.PI) / 180), 6);
    expect(clamped[2]).toBeCloseTo(Math.cos((87 * Math.PI) / 180), 6);
  });

  test("pitch leaves X alone and keeps the pose a rotation", () => {
    const elements = foaOrientationElements(0, 45);
    expect(applyFoaOrientation(elements, [1, 0, 0])).toEqual([1, 0, 0]);
    const v = applyFoaOrientation(elements, [0, 0, 1]);
    near(v[1], -Math.SQRT1_2);
    near(v[2], Math.SQRT1_2);
    // Orthonormal columns: |R·e_k| == 1 and columns are pairwise orthogonal.
    const columns = [0, 1, 2].map((c) => [
      elements[c * 4],
      elements[c * 4 + 1],
      elements[c * 4 + 2],
    ]);
    for (const column of columns) {
      near(Math.hypot(...column), 1);
    }
    for (let a = 0; a < 3; a++) {
      for (let b = a + 1; b < 3; b++) {
        near(
          columns[a][0] * columns[b][0] +
            columns[a][1] * columns[b][1] +
            columns[a][2] * columns[b][2],
          0,
        );
      }
    }
  });

  test("compound pose is Ry(yaw)·Rx(pitch), applied pitch first", () => {
    const yaw = 35;
    const pitch = -20;
    const combined = foaOrientationElements(yaw, pitch);
    const asPitchThenYaw = applyFoaOrientation(
      foaOrientationElements(yaw, 0),
      applyFoaOrientation(foaOrientationElements(0, pitch), [0, 1, 0]),
    );
    const actual = applyFoaOrientation(combined, [0, 1, 0]);
    actual.forEach((value, index) => near(value, asPitchThenYaw[index]));
  });

  test("yaw wraps, so +181 matches -179", () => {
    expect(plain(foaOrientationElements(181, 0))).toEqual(
      plain(foaOrientationElements(-179, 0)),
    );
  });

  test("the matrix wrapper is exactly { elements } without extra inversion", () => {
    const wrapped = foaOrientationMatrix(12, -7);
    expect(Object.keys(wrapped)).toEqual(["elements"]);
    expect(plain(wrapped.elements)).toEqual(
      plain(foaOrientationElements(12, -7)),
    );
  });
});
