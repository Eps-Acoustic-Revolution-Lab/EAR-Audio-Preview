/**
 * The program a listener is *actually* hearing, as opposed to the one they
 * requested.
 *
 * `FoaMonitorSettings.mode` is a request. The audible program can differ from it
 * for two reasons that the UI must never paper over:
 *
 * - **loading** — the binaural renderer builds asynchronously. Whatever was
 *   already audible (the untouched source when entering from Off, or the fixed
 *   stereo decode when the monitor is already running) keeps playing, so the
 *   route during this window is that previous program, not an assumed one.
 * - **unavailable** — a failed binaural initialisation always falls back to the
 *   original source passthrough, even when the user came from Stereo, so the
 *   monitor never leaves them on a decode they did not ask for.
 *
 * This module is pure (no Web Audio, no DOM) so the player, the meters and the
 * badges all derive the same answer from it.
 */
import type { FoaPlaybackRouteStage } from "../types/foaMonitor";

/** What the listener hears right now. */
export type FoaEffectiveProgram = "source" | "stereo" | "binaural";

export function isFoaEffectiveProgram(
  value: unknown,
): value is FoaEffectiveProgram {
  return value === "source" || value === "stereo" || value === "binaural";
}

/**
 * Effective program for a settled route stage.
 *
 * `loading` and `unavailable` are *states*: callers that track the audible
 * program pass it explicitly (see {@link foaEffectiveProgramFor}); without that
 * context this returns `null` rather than guessing Stereo.
 */
export function settledFoaProgram(
  stage: FoaPlaybackRouteStage,
): FoaEffectiveProgram | null {
  switch (stage) {
    case "binaural":
      return "binaural";
    case "stereo":
      return "stereo";
    case "source":
      return "source";
    default:
      return null;
  }
}

/**
 * Resolve the effective program from a stage plus the program that was audible
 * before the stage was entered.
 *
 * - `loading` keeps the previous program (never assumed Stereo).
 * - `unavailable` is always the original source passthrough.
 */
export function foaEffectiveProgramFor(
  stage: FoaPlaybackRouteStage,
  previous: FoaEffectiveProgram,
): FoaEffectiveProgram {
  const settled = settledFoaProgram(stage);
  if (settled) {
    return settled;
  }
  return stage === "unavailable" ? "source" : previous;
}
