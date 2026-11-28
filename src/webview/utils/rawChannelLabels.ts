import {
  FOA_MONITOR_CHANNEL_COUNT,
  foaSourceAxes,
  isFoaChannelOrder,
  type FoaChannelOrder,
} from "../types/foaMonitor";

/**
 * Raw source rendering inputs supplied by integration.
 *
 * Raw views always plot the decoded channels in their original order; these
 * options only change the tag shown next to each lane. Nothing here reorders,
 * mixes or normalizes samples.
 */
export interface RawSourceViewOptions {
  /**
   * Declared FOA input order for a four-channel source. `null` / omitted means
   * "not declared", which keeps the neutral `ch1…chN` labels.
   */
  readonly foaOrder?: FoaChannelOrder | null;
  /** Explicit per-index labels from integration; wins over derived labels. */
  readonly labels?: readonly string[] | null;
}

/** Legacy monitor modes only describe two-channel program; raw views take every channel. */
export function isRawMultichannelCount(channelCount: number): boolean {
  return Number.isFinite(channelCount) && Math.trunc(channelCount) > 2;
}

function sanitizeCount(channelCount: number): number {
  return Number.isFinite(channelCount)
    ? Math.max(0, Math.trunc(channelCount))
    : 0;
}

/**
 * Original-order FOA axes (`W Y Z X` for `WYZX`, `W X Y Z` for `WXYZ`), or
 * `null` when the source is not a declared four-channel FOA file.
 */
export function foaChannelAxes(
  channelCount: number,
  foaOrder: FoaChannelOrder | null | undefined,
): readonly string[] | null {
  if (sanitizeCount(channelCount) !== FOA_MONITOR_CHANNEL_COUNT) {
    return null;
  }
  if (!isFoaChannelOrder(foaOrder)) {
    return null;
  }
  return foaSourceAxes(foaOrder);
}

/**
 * Per-index labels for a raw source view.
 *
 * Formula: declared FOA uses the original-order axis of each decoded channel
 * (`W/Y/Z/X` or `W/X/Y/Z`); every other layout uses `ch1…chN`.
 */
export function rawChannelLabels(
  channelCount: number,
  options: RawSourceViewOptions = {},
): string[] {
  const count = sanitizeCount(channelCount);
  const axes = foaChannelAxes(count, options.foaOrder);
  const labels: string[] = [];
  for (let index = 0; index < count; index++) {
    const supplied = options.labels?.[index];
    if (typeof supplied === "string" && supplied.trim()) {
      labels.push(supplied.trim());
      continue;
    }
    labels.push(axes ? axes[index] : `ch${index + 1}`);
  }
  return labels;
}

/** Label for one lane, falling back to `ch<n>` when the list is short. */
export function channelLabelAt(
  labels: readonly string[] | null | undefined,
  index: number,
): string {
  const supplied = labels?.[index];
  return typeof supplied === "string" && supplied.trim()
    ? supplied.trim()
    : `ch${index + 1}`;
}

/** Defensive copy so later caller mutation cannot rewrite a mounted view. */
export function normalizeRawSourceViewOptions(
  options?: RawSourceViewOptions | null,
): RawSourceViewOptions {
  const foaOrder = isFoaChannelOrder(options?.foaOrder)
    ? options?.foaOrder
    : null;
  const labels = options?.labels ? [...options.labels] : null;
  return { foaOrder, labels };
}
