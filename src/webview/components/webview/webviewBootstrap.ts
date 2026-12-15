import type { ExtConfigMessageData } from "../../../message";

export function readInitialInlineConfig(): ExtConfigMessageData | null {
  if (typeof document === "undefined") {
    return null;
  }
  const el = document.getElementById("ear-initial-config");
  if (!el || el.tagName !== "SCRIPT") {
    return null;
  }
  if (el.getAttribute("type") !== "application/json") {
    return null;
  }
  const raw = el.textContent?.trim();
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    return parsed as ExtConfigMessageData;
  } catch {
    return null;
  }
}
