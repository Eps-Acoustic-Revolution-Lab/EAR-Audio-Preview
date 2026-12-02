import {
  applyUiColorTheme,
  DEFAULT_UI_COLOR_THEME,
  getActiveUiTheme,
  normalizeUiColorTheme,
  UI_THEMES,
  UI_THEME_CHANGE_EVENT,
} from "./uiTheme";

describe("uiTheme", () => {
  afterEach(() => {
    applyUiColorTheme(DEFAULT_UI_COLOR_THEME);
  });

  test("normalizes unknown values to obsidian monochrome default", () => {
    expect(normalizeUiColorTheme("unknown")).toBe("mono");
    expect(normalizeUiColorTheme(null)).toBe("mono");
    expect(normalizeUiColorTheme("emerald")).toBe("emerald");
    expect(normalizeUiColorTheme("amber")).toBe("amber");
    expect(normalizeUiColorTheme("slate")).toBe("slate");
    expect(normalizeUiColorTheme("clay")).toBe("clay");
  });

  test("exposes 5 curated studio themes with unique ids and swatches", () => {
    expect(UI_THEMES.length).toBe(5);
    const ids = new Set(UI_THEMES.map((t) => t.id));
    expect(ids.size).toBe(5);
    for (const t of UI_THEMES) {
      expect(t.swatches.length).toBe(3);
      expect(t.accentRgb).toMatch(/^\d+,\s*\d+,\s*\d+$/);
    }
  });

  test("applyUiColorTheme updates document attribute, CSS custom properties, and fires event", () => {
    const events: string[] = [];
    const listener = (e: Event) => {
      events.push((e as CustomEvent<{ theme: string }>).detail.theme);
    };
    window.addEventListener(UI_THEME_CHANGE_EVENT, listener);
    try {
      const spec = applyUiColorTheme("amber");
      expect(document.documentElement.dataset.earTheme).toBe("amber");
      expect(document.documentElement.style.getPropertyValue("--accent")).toBe(
        spec.accent,
      );
      expect(getActiveUiTheme().id).toBe("amber");
      expect(events).toEqual(["amber"]);
    } finally {
      window.removeEventListener(UI_THEME_CHANGE_EVENT, listener);
    }
  });
});
