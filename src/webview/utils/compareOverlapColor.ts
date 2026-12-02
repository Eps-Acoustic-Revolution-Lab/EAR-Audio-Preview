/**
 * Color-wheel harmonic overlap color synthesis for multi-track comparison plots.
 *
 * When two or more comparison traces overlap in shaded areas (Phase Correlation
 * Spectrum, Live Spectral Analyzer, Polar/Goniometer lattice), naive alpha
 * stacking produces muddy tones that are hard to distinguish from either source
 * track. Instead, we compute a studio-restrained color-wheel complement (for
 * analogous pairs) or perpendicular harmonic bisector (for already-opposite
 * pairs) so the intersection zone is immediately legible and visually refined.
 */

const overlapHexCache = new Map<string, string>();
const hexRgbCache = new Map<string, [number, number, number]>();

export function parseHexRgb(hex: string): [number, number, number] {
  const cached = hexRgbCache.get(hex);
  if (cached) {
    return cached;
  }
  const clean = hex.trim().replace(/^#/, "");
  let r = 180;
  let g = 188;
  let b = 184;
  if (clean.length === 6) {
    const pr = Number.parseInt(clean.slice(0, 2), 16);
    const pg = Number.parseInt(clean.slice(2, 4), 16);
    const pb = Number.parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(pr) && Number.isFinite(pg) && Number.isFinite(pb)) {
      r = pr;
      g = pg;
      b = pb;
    }
  } else if (clean.length === 3) {
    const pr = Number.parseInt(clean[0] + clean[0], 16);
    const pg = Number.parseInt(clean[1] + clean[1], 16);
    const pb = Number.parseInt(clean[2] + clean[2], 16);
    if (Number.isFinite(pr) && Number.isFinite(pg) && Number.isFinite(pb)) {
      r = pr;
      g = pg;
      b = pb;
    }
  }
  const tuple: [number, number, number] = [r, g, b];
  hexRgbCache.set(hex, tuple);
  return tuple;
}

export function rgbToHsl(
  r: number,
  g: number,
  b: number,
): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) * 0.5;
  const d = max - min;
  if (d === 0) {
    return [0, 0, l];
  }
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (max === rn) {
    h = ((gn - bn) / d) % 6;
  } else if (max === gn) {
    h = (bn - rn) / d + 2;
  } else {
    h = (rn - gn) / d + 4;
  }
  h = (h * 60 + 360) % 360;
  return [h, s, l];
}

export function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(1, s));
  const lig = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c * 0.5;
  let rn = 0;
  let gn = 0;
  let bn = 0;
  if (hue < 60) {
    [rn, gn, bn] = [c, x, 0];
  } else if (hue < 120) {
    [rn, gn, bn] = [x, c, 0];
  } else if (hue < 180) {
    [rn, gn, bn] = [0, c, x];
  } else if (hue < 240) {
    [rn, gn, bn] = [0, x, c];
  } else if (hue < 300) {
    [rn, gn, bn] = [x, 0, c];
  } else {
    [rn, gn, bn] = [c, 0, x];
  }
  const toHex = (v: number) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(rn)}${toHex(gn)}${toHex(bn)}`;
}

/**
 * Computes a harmonious color-wheel overlap hex color for 2+ overlapping track
 * colors. Cached per unique sorted set of hex inputs for O(1) 60fps lookups.
 */
export function computeOverlapHex(colors: readonly string[]): string {
  if (colors.length === 0) {
    return "#cbb89d";
  }
  if (colors.length === 1) {
    return colors[0];
  }
  const key =
    colors.length === 2
      ? colors[0] <= colors[1]
        ? `${colors[0]}|${colors[1]}`
        : `${colors[1]}|${colors[0]}`
      : [...colors].sort().join("|");
  const cached = overlapHexCache.get(key);
  if (cached) {
    return cached;
  }

  let sumCos = 0;
  let sumSin = 0;
  let minHue = 360;
  for (let i = 0; i < colors.length; i++) {
    const [r, g, b] = parseHexRgb(colors[i]);
    const [h] = rgbToHsl(r, g, b);
    if (h < minHue) {
      minHue = h;
    }
    const rad = (h * Math.PI) / 180;
    sumCos += Math.cos(rad);
    sumSin += Math.sin(rad);
  }

  const n = colors.length;
  const resultant = Math.hypot(sumCos, sumSin) / n;
  const meanHue = ((Math.atan2(sumSin, sumCos) * 180) / Math.PI + 360) % 360;

  let overlapHue: number;
  let overlapSat: number;
  let overlapLit: number;

  if (n === 2) {
    if (resultant > 0.05) {
      // Direct color-wheel complement of the circular mean hue (order-independent
      // and well separated from both tracks up to ~174° separation).
      overlapHue = (meanHue + 180) % 360;
      overlapSat = 0.44;
      overlapLit = 0.64;
    } else {
      // Exact antipodal pair (~180° apart): canonical perpendicular bisector
      // using the smaller hue so result is strictly order-independent.
      overlapHue = (minHue + 90) % 360;
      overlapSat = 0.4;
      overlapLit = 0.66;
    }
  } else if (resultant > 0.3) {
    overlapHue = (meanHue + 180) % 360;
    overlapSat = 0.34;
    overlapLit = 0.68;
  } else {
    // Broad multi-track intersection: warm luminous champagne-pearl
    overlapHue = 42;
    overlapSat = 0.28;
    overlapLit = 0.72;
  }

  const hex = hslToHex(overlapHue, overlapSat, overlapLit);
  overlapHexCache.set(key, hex);
  return hex;
}

/**
 * Convenience helper for the common 2-track overlap lookup with zero array alloc.
 */
export function computePairOverlapHex(colorA: string, colorB: string): string {
  const key = colorA <= colorB ? `${colorA}|${colorB}` : `${colorB}|${colorA}`;
  const cached = overlapHexCache.get(key);
  if (cached) {
    return cached;
  }
  return computeOverlapHex([colorA, colorB]);
}
