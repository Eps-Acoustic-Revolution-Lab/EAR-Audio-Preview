/**
 * First-order ambisonics (FOA) monitor contract for the v0.7.0 playback path.
 *
 * The decoded 4-channel source is never rewritten. The monitor only chooses how
 * those four channels are auditioned:
 *
 * - `off`      — the plain stereo playback chain is used unchanged.
 * - `stereo`   — fixed FOA → L/R decode (`L/R = .5W + .25X ± .25Y`).
 * - `binaural` — Omnitone HRIR rendering for the current head pose.
 *
 * Selection is manual and per-document. Nothing here is persisted: the default
 * is always `off`, so opening a 4-channel file never changes what the user
 * hears until they ask for a monitor program.
 */

/** Monitor program for a decoded 4-channel FOA source. */
export type FoaMonitorMode = "off" | "stereo" | "binaural";

/** Channel order carried by the decoded source, before the canonical remap. */
export type FoaChannelOrder = "WYZX" | "WXYZ";

/** First-order ambisonic normalization of the decoded source. */
export type FoaNormalization = "SN3D" | "N3D";

/** Canonical channel order used internally: W, Y, Z, X. */
export type FoaCanonicalAxis = "W" | "Y" | "Z" | "X";

/** Immutable FOA monitor state; every field is validated before it lands. */
export interface FoaMonitorSettings {
  mode: FoaMonitorMode;
  order: FoaChannelOrder;
  normalization: FoaNormalization;
  /** Head yaw in degrees, wrapped into (−180, 180]. */
  yawDeg: number;
  /** Head pitch in degrees, clamped to ±87 so the pose never hits the poles. */
  pitchDeg: number;
}

/** Decoded channel count that enables the FOA monitor. */
export const FOA_MONITOR_CHANNEL_COUNT = 4;

/** Yaw is wrapped, not clamped, to keep continuous rotation seamless. */
export const FOA_YAW_LIMIT_DEG = 180;

/** Pitch stays off the poles; ±90 would make the head basis degenerate. */
export const FOA_PITCH_LIMIT_DEG = 87;

/** Manual selection only: a 4-channel file still opens with the monitor off. */
export const FOA_MONITOR_DEFAULT_SETTINGS: Readonly<FoaMonitorSettings> =
  Object.freeze({
    mode: "off" as FoaMonitorMode,
    order: "WYZX" as FoaChannelOrder,
    normalization: "SN3D" as FoaNormalization,
    yawDeg: 0,
    pitchDeg: 0,
  });

/**
 * Axis carried by each **decoded** channel for a given input order.
 *
 * This is the physical-channel view used for source labels; the DSP plan maps
 * the other way around (canonical ← input).
 */
export function foaSourceAxes(
  order: FoaChannelOrder,
): readonly FoaCanonicalAxis[] {
  return order === "WXYZ"
    ? Object.freeze(["W", "X", "Y", "Z"] as FoaCanonicalAxis[])
    : Object.freeze(["W", "Y", "Z", "X"] as FoaCanonicalAxis[]);
}

/** Stage reported for the live FOA route; consumed by the player UI. */
export type FoaPlaybackRouteStage =
  | "source"
  | "loading"
  | "stereo"
  | "binaural"
  | "unavailable";

/** Snapshot of what the FOA monitor is currently auditioning. */
export interface FoaPlaybackRoute {
  readonly stage: FoaPlaybackRouteStage;
  readonly settings: Readonly<FoaMonitorSettings>;
  readonly channelCount: number;
  /** Human-readable reason for `unavailable`; absent otherwise. */
  readonly detail?: string;
}

/** Offline render program: only the requested L/R path is rendered. */
export type OfflineMonitorProgram = "stereo" | "binaural";

/** `EventType.OFFLINE_MONITOR_PROGRAM_CHANGED` payload. */
export interface OfflineMonitorProgramPayload {
  readonly value: OfflineMonitorProgram;
  readonly settings: Readonly<FoaMonitorSettings>;
}

export function isFoaMonitorMode(value: unknown): value is FoaMonitorMode {
  return value === "off" || value === "stereo" || value === "binaural";
}

export function isFoaChannelOrder(value: unknown): value is FoaChannelOrder {
  return value === "WYZX" || value === "WXYZ";
}

export function isFoaNormalization(value: unknown): value is FoaNormalization {
  return value === "SN3D" || value === "N3D";
}

/** Wrap degrees into (−180, 180]; non-finite input falls back to zero. */
export function normalizeYawDeg(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const wrapped =
    ((((value + FOA_YAW_LIMIT_DEG) % 360) + 360) % 360) - FOA_YAW_LIMIT_DEG;
  return wrapped === -FOA_YAW_LIMIT_DEG ? FOA_YAW_LIMIT_DEG : wrapped;
}

/** Clamp pitch to ±87°; non-finite input falls back to zero. */
export function clampPitchDeg(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(FOA_PITCH_LIMIT_DEG, Math.max(-FOA_PITCH_LIMIT_DEG, value));
}

/**
 * Validate an untrusted partial update against the contract.
 *
 * Invalid fields fall back to the documented defaults instead of leaking NaN
 * into the audio graph. When the decoded file is not exactly four channels the
 * monitor cannot run, so `mode` degrades to `off` while the other fields are
 * still recorded for the next 4-channel document.
 */
export function sanitizeFoaMonitorSettings(
  input?: Partial<FoaMonitorSettings> | null,
  options?: { readonly canUseMonitor?: boolean },
): FoaMonitorSettings {
  const source = input ?? {};
  const mode = isFoaMonitorMode(source.mode)
    ? source.mode
    : FOA_MONITOR_DEFAULT_SETTINGS.mode;
  return {
    mode: options?.canUseMonitor === false ? "off" : mode,
    order: isFoaChannelOrder(source.order)
      ? source.order
      : FOA_MONITOR_DEFAULT_SETTINGS.order,
    normalization: isFoaNormalization(source.normalization)
      ? source.normalization
      : FOA_MONITOR_DEFAULT_SETTINGS.normalization,
    yawDeg: normalizeYawDeg(
      typeof source.yawDeg === "number"
        ? source.yawDeg
        : FOA_MONITOR_DEFAULT_SETTINGS.yawDeg,
    ),
    pitchDeg: clampPitchDeg(
      typeof source.pitchDeg === "number"
        ? source.pitchDeg
        : FOA_MONITOR_DEFAULT_SETTINGS.pitchDeg,
    ),
  };
}

/** Frozen copy, so consumers cannot mutate service state in place. */
export function readonlyFoaMonitorSettings(
  settings: FoaMonitorSettings,
): Readonly<FoaMonitorSettings> {
  return Object.freeze({ ...settings });
}

export function foaMonitorSettingsEqual(
  a: Readonly<FoaMonitorSettings>,
  b: Readonly<FoaMonitorSettings>,
): boolean {
  return (
    a.mode === b.mode &&
    a.order === b.order &&
    a.normalization === b.normalization &&
    a.yawDeg === b.yawDeg &&
    a.pitchDeg === b.pitchDeg
  );
}

/** Build a route snapshot; freezing keeps event payloads immutable. */
export function foaRoute(
  stage: FoaPlaybackRouteStage,
  settings: Readonly<FoaMonitorSettings>,
  channelCount: number,
  detail?: string,
): FoaPlaybackRoute {
  return Object.freeze(
    detail === undefined
      ? {
          stage,
          settings: readonlyFoaMonitorSettings({ ...settings }),
          channelCount,
        }
      : {
          stage,
          settings: readonlyFoaMonitorSettings({ ...settings }),
          channelCount,
          detail,
        },
  );
}

/**
 * Label for one decoded source channel.
 *
 * Four-channel sources show the ambisonic component carried by that channel for
 * the selected input order plus the declared normalization, so a listener can
 * tell `Ch 2 · X (SN3D)` from `Ch 2 · Y (N3D)`. Other layouts keep the neutral
 * `Ch <n>` label used elsewhere in the UI.
 */
export function rawChannelLabel(
  channelIndex: number,
  channelCount: number,
  settings: Readonly<
    Partial<Pick<FoaMonitorSettings, "order" | "normalization">>
  > | null = null,
): string {
  const position = Number.isFinite(channelIndex)
    ? Math.trunc(channelIndex) + 1
    : 1;
  if (channelCount !== FOA_MONITOR_CHANNEL_COUNT) {
    return `Ch ${position}`;
  }
  if (channelIndex < 0 || channelIndex >= FOA_MONITOR_CHANNEL_COUNT) {
    return `Ch ${position}`;
  }
  const order = isFoaChannelOrder(settings?.order)
    ? settings.order
    : FOA_MONITOR_DEFAULT_SETTINGS.order;
  const normalization = isFoaNormalization(settings?.normalization)
    ? settings.normalization
    : FOA_MONITOR_DEFAULT_SETTINGS.normalization;
  return `Ch ${position} · ${foaSourceAxes(order)[channelIndex]} (${normalization})`;
}
