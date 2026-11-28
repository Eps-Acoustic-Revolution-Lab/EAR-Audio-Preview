import { EventType } from "../../events";
import { FoaRouteBadgeComponent } from "./foaRouteBadgeComponent";
import type { FoaPlaybackRoute } from "../../types/foaMonitor";
import type { FoaEffectiveProgram } from "../../utils/foaLiveProgram";

function makeRoute(
  stage: FoaPlaybackRoute["stage"],
  mode: "off" | "stereo" | "binaural",
  detail?: string,
): FoaPlaybackRoute {
  return Object.freeze({
    stage,
    settings: Object.freeze({
      mode,
      order: "WYZX" as const,
      normalization: "SN3D" as const,
      yawDeg: 0,
      pitchDeg: 0,
    }),
    channelCount: 4,
    ...(detail === undefined ? {} : { detail }),
  });
}

/** Minimal host that behaves like PlayerService for the badge contract. */
function makeHost(withRoute: boolean) {
  const host = new EventTarget() as EventTarget & {
    foaRoute?: FoaPlaybackRoute | null;
    readonly effectiveFoaProgram?: FoaEffectiveProgram;
    retryFoaBinaural?: jest.Mock;
  };
  if (withRoute) {
    host.foaRoute = makeRoute("stereo", "stereo");
    host.retryFoaBinaural = jest.fn();
    // Mirrors PlayerService: `unavailable` is raw passthrough, not Stereo.
    Object.defineProperty(host, "effectiveFoaProgram", {
      get: (): FoaEffectiveProgram => {
        const stage = host.foaRoute?.stage;
        if (stage === "binaural") {
          return "binaural";
        }
        if (stage === "stereo") {
          return "stereo";
        }
        return "source";
      },
    });
  }
  return host;
}

describe("FoaRouteBadgeComponent", () => {
  test("renders nothing for a host that does not expose a route", () => {
    const mount = document.createElement("div");
    document.body.append(mount);
    const badge = new FoaRouteBadgeComponent(mount, makeHost(false));

    const el = mount.querySelector(".foaRouteBadge") as HTMLElement;
    expect(el.classList.contains("hidden")).toBe(true);
    expect(badge.model?.visible).toBe(false);
    badge.dispose();
    expect(mount.querySelector(".foaRouteBadge")).toBeNull();
    mount.remove();
  });

  test("renders the effective program and follows route events", () => {
    const mount = document.createElement("div");
    document.body.append(mount);
    const host = makeHost(true);
    const badge = new FoaRouteBadgeComponent(mount, host);
    const el = mount.querySelector(".foaRouteBadge") as HTMLElement;
    expect(el.classList.contains("hidden")).toBe(false);
    expect(el.querySelector(".foaRouteBadge__label")?.textContent).toBe(
      "FOA Stereo",
    );

    host.foaRoute = makeRoute("binaural", "binaural");
    host.dispatchEvent(new CustomEvent(EventType.PLAYER_FOA_ROUTE_CHANGED));

    expect(el.querySelector(".foaRouteBadge__label")?.textContent).toBe(
      "FOA Binaural",
    );
    expect(el.dataset.tone).toBe("binaural");
    badge.dispose();
    mount.remove();
  });

  test("a failed binaural route is retryable from the badge", () => {
    const mount = document.createElement("div");
    document.body.append(mount);
    const host = makeHost(true);
    host.foaRoute = makeRoute("unavailable", "binaural", "HRIR init failed");
    const badge = new FoaRouteBadgeComponent(mount, host);
    const el = mount.querySelector(".foaRouteBadge") as HTMLButtonElement;

    expect(el.disabled).toBe(false);
    expect(el.classList.contains("foaRouteBadge--retryable")).toBe(true);
    el.click();
    expect(host.retryFoaBinaural).toHaveBeenCalledTimes(1);

    badge.dispose();
    mount.remove();
  });

  test("dispose detaches the route listener", () => {
    const mount = document.createElement("div");
    document.body.append(mount);
    const host = makeHost(true);
    const badge = new FoaRouteBadgeComponent(mount, host);
    badge.dispose();

    // A late event after teardown must not throw or re-render.
    expect(() =>
      host.dispatchEvent(new CustomEvent(EventType.PLAYER_FOA_ROUTE_CHANGED)),
    ).not.toThrow();
    mount.remove();
  });
});

describe("FoaRouteBadgeComponent compact mode", () => {
  test("the level-meter form is single-line and keeps the title", () => {
    const mount = document.createElement("div");
    document.body.append(mount);
    const host = makeHost(true);
    const badge = new FoaRouteBadgeComponent(mount, host, { compact: true });
    const el = mount.querySelector(".foaRouteBadge") as HTMLElement;

    expect(el.classList.contains("foaRouteBadge--compact")).toBe(true);
    expect(el.title.length).toBeGreaterThan(0);
    // The detail text is still rendered (hidden by CSS), so switching hosts
    // never needs a different component.
    expect(el.querySelector(".foaRouteBadge__detail")?.textContent).toContain(
      "W Y Z X",
    );

    badge.dispose();
    mount.remove();
  });
});
