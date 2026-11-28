/**
 * Live FOA route badge model.
 *
 * The badge answers one question in one glance: *what am I hearing right now?*
 * The user's **requested** program lives in `FoaMonitorSettings.mode`, while the
 * **effective** program is what the graph is actually auditioning. Binaural
 * loads asynchronously and can fail, so those two can legitimately differ; the
 * badge shows the effective program first and spells out the divergence.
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
  type FoaPlaybackRouteStage,
  type FoaMonitorSettings,
} from "../../types/foaMonitor";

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

/** Effective program as the listener experiences it. */
function effectiveLabel(stage: FoaPlaybackRouteStage): string {
  switch (stage) {
    case "binaural":
      return "FOA Binaural";
    case "stereo":
      return "FOA Stereo";
    case "loading":
      // Loading is not a program: stereo keeps playing until HRIRs are ready.
      return "FOA Binaural → Stereo";
    case "unavailable":
      return "FOA Binaural → Stereo";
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
 * `undefined`/`null` means the host has no route (comparison view, SDK,
 * mono/stereo document) and hides the badge.
 */
export function describeFoaRoute(
  route: FoaPlaybackRoute | null | undefined,
): FoaRouteBadgeModel {
  if (!route) {
    return HIDDEN;
  }
  const { stage, settings } = route;
  const requested = requestedLabel(settings);
  const effective = effectiveLabel(stage);

  if (route.channelCount !== FOA_MONITOR_CHANNEL_COUNT) {
    return HIDDEN;
  }

  const mismatch = stage === "source" || requested !== effective;

  if (stage === "unavailable") {
    return {
      visible: true,
      label: effective,
      detail: route.detail ?? "Binaural renderer unavailable",
      title:
        "Binaural rendering could not start. Stereo decode keeps playing; " +
        "click to retry.",
      tone: "unavailable",
      retryable: true,
    };
  }

  if (stage === "loading") {
    return {
      visible: true,
      label: effective,
      detail: "Loading HRIRs — stereo decode audible",
      title:
        "The binaural renderer is loading. The stereo decode stays audible " +
        "until it is ready, so playback never drops out.",
      tone: "stereo",
      retryable: false,
    };
  }

  if (stage === "source") {
    return {
      visible: true,
      label: effective,
      detail:
        settings.mode === "off"
          ? rawDetail(settings)
          : `${rawDetail(settings)} · armed ${requested}`,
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

  return {
    visible: true,
    label: effective,
    detail: mismatch ? `requested ${requested}` : "",
    title:
      stage === "binaural"
        ? "Omnitone binaural render of the decoded first-order ambisonic " +
          "program, following the head pose."
        : "Fixed FOA stereo decode L/R = .5W + .25X ± .25Y (Z unused).",
    tone: stage === "binaural" ? "binaural" : "stereo",
    retryable: false,
  };
}
