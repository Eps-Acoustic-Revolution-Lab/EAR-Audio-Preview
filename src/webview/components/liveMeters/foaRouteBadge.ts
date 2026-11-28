/**
 * Live FOA route badge model.
 *
 * The badge answers one question in one glance: *what am I hearing right now?*
 * The user's **requested** program lives in `FoaMonitorSettings.mode`, while the
 * **effective** program is what the chain head is actually carrying. Two states
 * are not programs at all and must never be presented as one:
 *
 * - `loading` — the binaural renderer is building. Whatever was already audible
 *   keeps playing (raw four channels when entering from Off, the fixed stereo
 *   decode when the monitor was already running).
 * - `unavailable` — a failed binaural init always drops back to the untouched
 *   source passthrough, even from Stereo.
 *
 * Only a four-channel document has an ambiguous route. Mono/stereo playback has
 * a single obvious path, and hosts that never expose a route (the comparison
 * view and the standalone SDK) get no badge at all — this module has no DOM and
 * no side effects, so those consumers can ignore it entirely.
 */
import {
  FOA_MONITOR_CHANNEL_COUNT,
  foaSourceAxes,
  type FoaPlaybackRoute,
  type FoaMonitorSettings,
} from "../../types/foaMonitor";
import {
  foaEffectiveProgramFor,
  type FoaEffectiveProgram,
} from "../../utils/foaLiveProgram";

/** Visual family of the badge; the label alone is ambiguous in the small UI. */
export type FoaRouteBadgeTone =
  | "source"
  | "stereo"
  | "binaural"
  | "unavailable";

export interface FoaRouteBadgeModel {
  /** Whether the host should render a badge at all. */
  readonly visible: boolean;
  /** Compact program label, e.g. `FOA Stereo`. */
  readonly label: string;
  /** Second line: requested → effective, or the reason for a fallback. */
  readonly detail: string;
  /** Hover text with the full explanation. */
  readonly title: string;
  readonly tone: FoaRouteBadgeTone;
  /** `true` when clicking the badge retries the binaural renderer. */
  readonly retryable: boolean;
}

const HIDDEN: FoaRouteBadgeModel = Object.freeze({
  visible: false,
  label: "",
  detail: "",
  title: "",
  tone: "source" as FoaRouteBadgeTone,
  retryable: false,
});

/** Human name of a requested program, used on the right of the arrow. */
function requestedLabel(settings: Readonly<FoaMonitorSettings>): string {
  switch (settings.mode) {
    case "binaural":
      return "FOA Binaural";
    case "stereo":
      return "FOA Stereo";
    default:
      return "FOA Off";
  }
}

/** Label for a program that is genuinely audible. */
function programLabel(program: FoaEffectiveProgram): string {
  switch (program) {
    case "binaural":
      return "FOA Binaural";
    case "stereo":
      return "FOA Stereo";
    default:
      return `Raw ${FOA_MONITOR_CHANNEL_COUNT}ch`;
  }
}

function rawDetail(settings: Readonly<FoaMonitorSettings>): string {
  const axes = foaSourceAxes(settings.order).join(" ");
  return `${axes} · ${settings.normalization} · channels as-is`;
}

/**
 * Describe the live FOA route for a badge.
 *
 * `route` is `undefined`/`null` when the host has no monitor (comparison view,
 * SDK, mono/stereo document) and the badge hides. `effective` is the program
 * the player reports as audible; without it (a caller that only has a stage) the
 * previous program is assumed to be `source`, i.e. the raw passthrough, which is
 * the only honest default for a monitor that is not settled.
 */
export function describeFoaRoute(
  route: FoaPlaybackRoute | null | undefined,
  effective?: FoaEffectiveProgram,
): FoaRouteBadgeModel {
  if (!route) {
    return HIDDEN;
  }
  if (route.channelCount !== FOA_MONITOR_CHANNEL_COUNT) {
    return HIDDEN;
  }

  const { stage, settings } = route;
  const requested = requestedLabel(settings);
  const audible = foaEffectiveProgramFor(stage, effective ?? "source");
  // While a binaural request is unresolved the badge names the program that is
  // actually audible, then says which one is pending/failed.
  const label = programLabel(audible);

  if (stage === "unavailable") {
    return {
      visible: true,
      label,
      detail:
        route.detail ??
        "Binaural renderer unavailable — playing the four channels unchanged",
      title:
        "Binaural rendering could not start, so the original four channels are " +
        "playing unchanged. Click to retry.",
      tone: "unavailable",
      retryable: true,
    };
  }

  if (stage === "loading") {
    return {
      visible: true,
      label,
      detail:
        audible === "stereo"
          ? `Stereo decode audible · loading ${requested}`
          : `Channels as-is · loading ${requested}`,
      title:
        "The binaural renderer is loading. The program that was already " +
        "audible keeps playing until it is ready, so playback never drops out.",
      tone: audible === "stereo" ? "stereo" : "source",
      retryable: false,
    };
  }

  if (audible === "source") {
    // Off, or a document whose program is not eligible: the four channels are
    // untouched. Y/W/Z/X axes are deliberately *not* printed here — nothing has
    // declared this file to be ambisonic yet.
    return {
      visible: true,
      label,
      detail:
        settings.mode === "off"
          ? "not decoded · 4 channels as-is"
          : `not decoded · ${requested} armed`,
      title:
        route.detail ??
        (settings.mode === "off"
          ? "FOA monitor is off. A four-channel file is not assumed to be " +
            "ambisonic, so the channels play through unchanged. Pick Stereo " +
            "or Binaural in the player settings to decode them."
          : `${requested} is armed but no monitor is running yet; it starts ` +
            "with playback."),
      tone: "source",
      retryable: false,
    };
  }

  const mismatch = requested !== programLabel(audible);
  return {
    visible: true,
    label,
    detail: mismatch ? `requested ${requested}` : rawDetail(settings),
    title:
      audible === "binaural"
        ? "Omnitone binaural render of the decoded first-order ambisonic " +
          "program, following the head pose."
        : "Fixed FOA stereo decode L/R = .5W + .25X ± .25Y (Z unused).",
    tone: audible === "binaural" ? "binaural" : "stereo",
    retryable: false,
  };
}
