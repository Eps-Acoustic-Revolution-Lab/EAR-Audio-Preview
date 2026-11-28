/**
 * Pure FOA math for the v0.7.0 monitor paths.
 *
 * Everything here is dimensionless arithmetic: no Web Audio nodes, no DOM, no
 * timers. The audio graph builder consumes these tables, and the tests pin them
 * without mocks.
 *
 * Conventions (documented once, used everywhere below):
 *
 * - **Canonical order is WYZX**, first-order ACN, SN3D normalized.
 * - Source order `WYZX` is identity; `WXYZ` is remapped with
 *   `canonicalInputMap = [0, 2, 3, 1]` — canonical channel *i* reads input
 *   channel `map[i]`.
 * - **N3D → SN3D** leaves W alone and divides the three direction channels by
 *   `sqrt(3)`. W is never scaled: SN3D and N3D agree on the pressure channel.
 * - **Fixed stereo** decode is `L/R = .5W + .25X ± .25Y`; Z is unused.
 * - **Head pose** is column-major `Ry(yaw) · Rx(pitch)` (Three.js `"YXZ"`
 *   camera order). Omnitone's `setRotationMatrixFromCamera` inverts its argument
 *   once, so callers pass these elements unchanged.
 */
import {
  FOA_MONITOR_DEFAULT_SETTINGS,
  clampPitchDeg,
  normalizeYawDeg,
  type FoaCanonicalAxis,
  type FoaChannelOrder,
  type FoaNormalization,
} from "../types/foaMonitor";

/** Internal, always-SN3D channel order. */
export const FOA_CANONICAL_AXES = ["W", "Y", "Z", "X"] as const;

/** N3D direction-channel divisor: `1/sqrt(3)` for first-order components. */
export const FOA_N3D_DIRECTION_SCALE = 1 / Math.sqrt(3);

/** Fixed-stereo decode matrix in canonical SN3D terms (Z is unused). */
export const FOA_STEREO_FLOOR_GAIN = 0.5;
export const FOA_STEREO_DIRECTION_GAIN = 0.25;

/** Default realtime Stereo↔Binaural crossfade. */
export const FOA_MONITOR_FADE_SECONDS = 0.01;

/**
 * Input-channel index for each canonical channel.
 *
 * `WYZX` is the identity; `WXYZ` reads `[W, X, Y, Z]` as `[0, 2, 3, 1]`.
 */
export function canonicalInputMap(
  order: FoaChannelOrder,
): readonly [number, number, number, number] {
  return order === "WXYZ" ? [0, 2, 3, 1] : [0, 1, 2, 3];
}

/**
 * Per-canonical-channel gain that converts the declared normalization to SN3D.
 *
 * Index order matches {@link FOA_CANONICAL_AXES}: W, Y, Z, X. N3D only scales
 * the direction channels, by `1/sqrt(3)`.
 */
export function normalizationGains(
  normalization: FoaNormalization,
): readonly [number, number, number, number] {
  if (normalization === "N3D") {
    const directional = 1 / Math.sqrt(3);
    return [1, directional, directional, directional];
  }
  return [1, 1, 1, 1];
}

/** One canonical tap: which decoded channel feeds it, and at what gain. */
export interface FoaCanonicalTap {
  readonly axis: FoaCanonicalAxis;
  /** Index into the decoded 4-channel source. */
  readonly inputIndex: number;
  /** Gain applied while converting the source normalization to SN3D. */
  readonly gain: number;
}

/**
 * Resolve the four canonical taps for a decoded source.
 *
 * This is the single mapping table the graph builder connects from, so channel
 * order and normalization can never drift between the stereo and binaural
 * branches.
 */
export function foaCanonicalTaps(
  order: FoaChannelOrder,
  normalization: FoaNormalization,
): readonly FoaCanonicalTap[] {
  const map = canonicalInputMap(order);
  const gains = normalizationGains(normalization);
  return FOA_CANONICAL_AXES.map((axis, canonicalIndex) => ({
    axis,
    inputIndex: map[canonicalIndex],
    gain: gains[canonicalIndex],
  }));
}

/** One term of the fixed stereo decode. */
export interface FoaStereoTerm {
  readonly axis: Exclude<FoaCanonicalAxis, "Z">;
  readonly gain: number;
}

/**
 * Fixed stereo decode terms for each output channel, in canonical SN3D domain.
 *
 * `L = .5W + .25X + .25Y`, `R = .5W + .25X − .25Y`. Z contributes nothing: the
 * height channel cannot be represented by a horizontal pair, and silently
 * folding it in would change the loudness of elevated content.
 */
export function foaStereoTaps(): {
  readonly left: readonly FoaStereoTerm[];
  readonly right: readonly FoaStereoTerm[];
} {
  const floor = { axis: "W" as const, gain: FOA_STEREO_FLOOR_GAIN };
  const front = { axis: "X" as const, gain: FOA_STEREO_DIRECTION_GAIN };
  return {
    left: [
      floor,
      front,
      { axis: "Y" as const, gain: FOA_STEREO_DIRECTION_GAIN },
    ],
    right: [
      floor,
      front,
      { axis: "Y" as const, gain: -FOA_STEREO_DIRECTION_GAIN },
    ],
  };
}

/**
 * Fixed stereo decode as a 2×4 matrix over canonical SN3D channels, row-major:
 * `[ [L·W, L·Y, L·Z, L·X], [R·W, R·Y, R·Z, R·X] ]`.
 */
export function foaStereoMatrix(): readonly [
  readonly [number, number, number, number],
  readonly [number, number, number, number],
] {
  return [
    [
      FOA_STEREO_FLOOR_GAIN,
      FOA_STEREO_DIRECTION_GAIN,
      0,
      FOA_STEREO_DIRECTION_GAIN,
    ],
    [
      FOA_STEREO_FLOOR_GAIN,
      -FOA_STEREO_DIRECTION_GAIN,
      0,
      FOA_STEREO_DIRECTION_GAIN,
    ],
  ];
}

/** Degrees → radians without touching a rounded constant table. */
function degreesToRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/**
 * Column-major 4×4 `Ry(yaw) · Rx(pitch)` for a head pose in degrees.
 *
 * Yaw is wrapped into (−180, 180] and pitch clamped to ±87° first, so callers
 * may stream raw pointer deltas. Pitch is applied first (head tilt), then yaw
 * (head turn), which is the pose convention the player UI exposes.
 *
 * The result is a column-major rotation suitable for
 * `setRotationMatrixFromCamera`, which applies its own single inversion. Do not
 * invert it here: that would apply the pose backwards.
 */
export function foaOrientationElements(
  yawDeg: number,
  pitchDeg: number,
): Float32Array {
  const yaw = degreesToRadians(normalizeYawDeg(yawDeg));
  const pitch = degreesToRadians(clampPitchDeg(pitchDeg));
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  // Row-major Ry·Rx =
  //   [ cy,  sy·sp,  sy·cp ]
  //   [  0,     cp,   −sp   ]
  //   [−sy,  cy·sp,  cy·cp ]
  // Stored column-major, as `Float32Array` for WebGL/Three-style consumers.
  return new Float32Array([
    cy,
    0,
    -sy,
    0,
    sy * sp,
    cp,
    cy * sp,
    0,
    sy * cp,
    -sp,
    cy * cp,
    0,
    0,
    0,
    0,
    1,
  ]);
}

/** `{ elements }` wrapper accepted directly by `setRotationMatrixFromCamera`. */
export function foaOrientationMatrix(
  yawDeg: number,
  pitchDeg: number,
): { elements: Float32Array } {
  return { elements: foaOrientationElements(yawDeg, pitchDeg) };
}

/**
 * Apply the pose matrix to a column vector (test/verification helper).
 *
 * Uses the same column-major layout as {@link foaOrientationElements}, so the
 * returned vector is `Ry(yaw)·Rx(pitch)·v`.
 */
export function applyFoaOrientation(
  elements: ArrayLike<number>,
  vector: readonly [number, number, number],
): [number, number, number] {
  const [x, y, z] = vector;
  return [
    elements[0] * x + elements[4] * y + elements[8] * z,
    elements[1] * x + elements[5] * y + elements[9] * z,
    elements[2] * x + elements[6] * y + elements[10] * z,
  ];
}

/** Default settings re-exported so graph builders need one import. */
export const FOA_MATH_DEFAULTS = FOA_MONITOR_DEFAULT_SETTINGS;
