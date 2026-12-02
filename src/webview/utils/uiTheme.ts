/**
 * Curated low-saturation, high-legibility studio color themes for EAR Audio Preview.
 * Every palette stays anchored to a matte obsidian-black body (#070808 / #0b0c0c)
 * and uses restrained accent luminance for focal rings, curves, and pixel matrices.
 */

export type UiColorTheme = "mono" | "emerald" | "amber" | "slate" | "clay";

export const DEFAULT_UI_COLOR_THEME: UiColorTheme = "mono";
export const UI_THEME_CHANGE_EVENT = "ear:theme-change";

export interface UiThemeSpec {
  readonly id: UiColorTheme;
  readonly label: string;
  readonly subtitle: string;
  /** Primary accent hex (active ring, slider fill, primary trace). */
  readonly accent: string;
  /** Bare RGB tuple ("r, g, b") for CSS rgba(var(--accent-rgb), a). */
  readonly accentRgb: string;
  /** Bright crest / highlight hex for luminous pixel peaks & labels. */
  readonly accentBright: string;
  /** Bare RGB tuple for bright crest / ripple glow. */
  readonly accentGlowRgb: string;
  /** Mid-tone body fill for active dot-matrix cells & curves. */
  readonly accentMid: string;
  /** Deep shadowed fill for gradient bottoms & subtle spectrum areas. */
  readonly accentDeep: string;
  /** Bare RGB tuple for subtle dot-matrix & grid tinting. */
  readonly dotTintRgb: string;
  /** Restrained secondary harmonic trace color (e.g. LPF or secondary curve). */
  readonly secondary: string;
  /** Swatch preview dots [deep, mid, bright] for the Settings theme picker. */
  readonly swatches: readonly [string, string, string];
  /** Pre-composed canvas RGBA/hex tokens. */
  readonly canvas: {
    readonly bg: string;
    readonly bgTop: string;
    readonly bgBottom: string;
    readonly dotGrid: string;
    readonly gridLine: string;
    readonly gridMajor: string;
    readonly zeroLine: string;
    readonly trace: string;
    readonly traceBright: string;
    readonly hatch: string;
    readonly fillTop: string;
    readonly fillBottom: string;
    readonly labelPlateBg: string;
    readonly labelPlateBorder: string;
    readonly labelPlateActiveBorder: string;
    readonly textBright: string;
    readonly textMuted: string;
  };
}

function buildTheme(spec: {
  id: UiColorTheme;
  label: string;
  subtitle: string;
  accent: string;
  accentRgb: string;
  accentBright: string;
  accentGlowRgb: string;
  accentMid: string;
  accentDeep: string;
  dotTintRgb: string;
  secondary: string;
  swatches: readonly [string, string, string];
}): UiThemeSpec {
  return {
    ...spec,
    canvas: {
      bg: "#070808",
      bgTop: "#090a0a",
      bgBottom: "#060707",
      dotGrid: `rgba(${spec.dotTintRgb}, 0.085)`,
      gridLine: `rgba(${spec.dotTintRgb}, 0.095)`,
      gridMajor: `rgba(${spec.dotTintRgb}, 0.18)`,
      zeroLine: `rgba(${spec.dotTintRgb}, 0.30)`,
      trace: spec.accent,
      traceBright: spec.accentBright,
      hatch: `rgba(${spec.accentRgb}, 0.28)`,
      fillTop: `rgba(${spec.accentRgb}, 0.32)`,
      fillBottom: `rgba(${spec.accentRgb}, 0.06)`,
      labelPlateBg: "rgba(7, 8, 8, 0.95)",
      labelPlateBorder: `rgba(${spec.dotTintRgb}, 0.22)`,
      labelPlateActiveBorder: `rgba(${spec.accentRgb}, 0.78)`,
      textBright: "#f1f4f3",
      textMuted: "#9ea7a3",
    },
  };
}

export const UI_THEMES: readonly UiThemeSpec[] = [
  buildTheme({
    id: "mono",
    label: "Obsidian Mono",
    subtitle: "Matte black · cool white glow",
    accent: "#cfd6d3",
    accentRgb: "207, 214, 211",
    accentBright: "#f7faf8",
    accentGlowRgb: "238, 243, 240",
    accentMid: "#9ca5a1",
    accentDeep: "#464d4a",
    dotTintRgb: "220, 226, 223",
    secondary: "#8f9b99",
    swatches: ["#464d4a", "#aeb7b3", "#f7faf8"],
  }),
  buildTheme({
    id: "emerald",
    label: "Mineral Emerald",
    subtitle: "Desaturated studio phosphor",
    accent: "#3ca86e",
    accentRgb: "60, 168, 110",
    accentBright: "#88dfb0",
    accentGlowRgb: "136, 223, 176",
    accentMid: "#48b078",
    accentDeep: "#185434",
    dotTintRgb: "210, 228, 218",
    secondary: "#4ab0a8",
    swatches: ["#185434", "#3ca86e", "#88dfb0"],
  }),
  buildTheme({
    id: "amber",
    label: "Warm Phosphor",
    subtitle: "Low-glare tungsten brass",
    accent: "#c49652",
    accentRgb: "196, 150, 82",
    accentBright: "#e8ca94",
    accentGlowRgb: "232, 202, 148",
    accentMid: "#b5894a",
    accentDeep: "#5a411d",
    dotTintRgb: "228, 216, 196",
    secondary: "#94a694",
    swatches: ["#5a411d", "#c49652", "#e8ca94"],
  }),
  buildTheme({
    id: "slate",
    label: "Glacial Slate",
    subtitle: "Cool Nordic telemetry blue",
    accent: "#6c96b8",
    accentRgb: "108, 150, 184",
    accentBright: "#accbe4",
    accentGlowRgb: "172, 203, 228",
    accentMid: "#5c85a6",
    accentDeep: "#223b50",
    dotTintRgb: "206, 220, 232",
    secondary: "#78a4a0",
    swatches: ["#223b50", "#6c96b8", "#accbe4"],
  }),
  buildTheme({
    id: "clay",
    label: "Warm Clay",
    subtitle: "Muted terracotta & stone",
    accent: "#b67c6e",
    accentRgb: "182, 124, 110",
    accentBright: "#deb2a7",
    accentGlowRgb: "222, 178, 167",
    accentMid: "#a26d60",
    accentDeep: "#523028",
    dotTintRgb: "228, 214, 210",
    secondary: "#98a2a6",
    swatches: ["#523028", "#b67c6e", "#deb2a7"],
  }),
];

const THEME_BY_ID: Record<UiColorTheme, UiThemeSpec> = {
  mono: UI_THEMES[0],
  emerald: UI_THEMES[1],
  amber: UI_THEMES[2],
  slate: UI_THEMES[3],
  clay: UI_THEMES[4],
};

let activeThemeId: UiColorTheme = DEFAULT_UI_COLOR_THEME;

export function normalizeUiColorTheme(value: unknown): UiColorTheme {
  if (typeof value === "string" && value in THEME_BY_ID) {
    return value as UiColorTheme;
  }
  return DEFAULT_UI_COLOR_THEME;
}

export function getUiThemeSpec(theme: UiColorTheme): UiThemeSpec {
  return THEME_BY_ID[theme] ?? THEME_BY_ID[DEFAULT_UI_COLOR_THEME];
}

export function getActiveUiTheme(): UiThemeSpec {
  if (typeof document !== "undefined" && document.documentElement) {
    const attr = document.documentElement.dataset.earTheme;
    if (attr && attr in THEME_BY_ID) {
      return THEME_BY_ID[attr as UiColorTheme];
    }
  }
  return THEME_BY_ID[activeThemeId];
}

export function applyUiColorTheme(theme: UiColorTheme): UiThemeSpec {
  const normalized = normalizeUiColorTheme(theme);
  const spec = THEME_BY_ID[normalized];
  activeThemeId = normalized;

  if (typeof document !== "undefined" && document.documentElement) {
    const root = document.documentElement;
    root.dataset.earTheme = normalized;
    const s = root.style;
    s.setProperty("--accent", spec.accent);
    s.setProperty("--accent-rgb", spec.accentRgb);
    s.setProperty("--accent-strong", spec.accentBright);
    s.setProperty("--accent-dim", `rgba(${spec.accentRgb}, 0.12)`);
    s.setProperty(
      "--accent-ring",
      `0 0 0 1px rgba(${spec.accentRgb}, 0.48), 0 0 9px rgba(${spec.accentRgb}, 0.22)`,
    );
    s.setProperty(
      "--accent-ring-subtle",
      `0 0 0 1px rgba(${spec.accentRgb}, 0.34), 0 0 6px rgba(${spec.accentRgb}, 0.16)`,
    );
    s.setProperty("--signal-green", spec.accent);
    s.setProperty("--meter-green", spec.accent);
    s.setProperty("--gonioMeter-point", spec.accent);
    s.setProperty("--gonioMeter-beam-inphase", `rgba(${spec.accentRgb}, 0.84)`);
    s.setProperty("--gonioMeter-corr-positive", spec.accent);
    s.setProperty("--gonioMeter-grid", `rgba(${spec.dotTintRgb}, 0.1)`);
    s.setProperty("--gonioMeter-axis", `rgba(${spec.dotTintRgb}, 0.28)`);
    s.setProperty("--spectrum-grid", `rgba(${spec.dotTintRgb}, 0.095)`);
    s.setProperty("--spectrum-fill-top", spec.canvas.fillTop);
    s.setProperty("--spectrum-fill-bottom", spec.canvas.fillBottom);
    s.setProperty("--spectrum-line", spec.accentBright);
    s.setProperty("--dot-grid-color", `rgba(${spec.dotTintRgb}, 0.085)`);
    s.setProperty("--dot-grid-fine-color", `rgba(${spec.dotTintRgb}, 0.055)`);
    s.setProperty("--viz-grid", `rgba(${spec.dotTintRgb}, 0.11)`);
  }

  if (typeof window !== "undefined" && typeof CustomEvent === "function") {
    window.dispatchEvent(
      new CustomEvent(UI_THEME_CHANGE_EVENT, { detail: { theme: normalized } }),
    );
  }
  return spec;
}
