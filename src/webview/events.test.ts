import { EventType, type FoaMonitorEventDetail } from "./events";
import {
  foaRoute,
  readonlyFoaMonitorSettings,
  sanitizeFoaMonitorSettings,
} from "./types/foaMonitor";

/**
 * The three FOA event names are a cross-module contract: playback, the offline
 * renderer and the player UI subscribe by string, so they are pinned here.
 */
describe("FOA monitor event types", () => {
  test("event names are stable strings", () => {
    expect(EventType.PS_UPDATE_FOA_MONITOR).toBe("update-foa-monitor");
    expect(EventType.PLAYER_FOA_ROUTE_CHANGED).toBe("player-foa-route-changed");
    expect(EventType.OFFLINE_MONITOR_PROGRAM_CHANGED).toBe(
      "offline-monitor-program-changed",
    );
  });

  test("FOA names are unique and no existing event was renamed", () => {
    const values = Object.getOwnPropertyNames(EventType)
      .filter((key) => typeof (EventType as never)[key] === "string")
      .map((key) => (EventType as unknown as Record<string, string>)[key]);
    expect(values.filter((value) => value.includes("foa"))).toEqual([
      "update-foa-monitor",
      "player-foa-route-changed",
    ]);
    expect(values.filter((value) => value.includes("offline"))).toEqual([
      "offline-monitor-program-changed",
    ]);
    expect(new Set(values).size).toBe(values.length);
    // Pre-existing names the rest of the app subscribes to.
    expect(values).toEqual(
      expect.arrayContaining([
        "update-enable-hpf",
        "as-update-show-level-meter",
        "update-playback-position",
        "he-update-profile",
      ]),
    );
  });

  test("a settings event carries the frozen snapshot as detail.value", () => {
    const settings = readonlyFoaMonitorSettings(
      sanitizeFoaMonitorSettings({ mode: "stereo" }),
    );
    const detail: FoaMonitorEventDetail = { value: settings };
    const event = new CustomEvent<FoaMonitorEventDetail>(
      EventType.PS_UPDATE_FOA_MONITOR,
      { detail },
    );
    expect(event.type).toBe(EventType.PS_UPDATE_FOA_MONITOR);
    expect(event.detail.value).toBe(settings);
    expect(event.detail.value.mode).toBe("stereo");
  });

  test("a route event carries the typed snapshot", () => {
    const settings = readonlyFoaMonitorSettings(sanitizeFoaMonitorSettings());
    const route = foaRoute("loading", settings, 4);
    const event = new CustomEvent<{ route: typeof route }>(
      EventType.PLAYER_FOA_ROUTE_CHANGED,
      { detail: { route } },
    );
    expect(event.detail.route.stage).toBe("loading");
    expect(event.detail.route.channelCount).toBe(4);
  });

  test("the offline program event names the requested program", () => {
    const settings = readonlyFoaMonitorSettings(sanitizeFoaMonitorSettings());
    const event = new CustomEvent<{ value: string; settings: unknown }>(
      EventType.OFFLINE_MONITOR_PROGRAM_CHANGED,
      { detail: { value: "binaural", settings } },
    );
    expect(event.detail.value).toBe("binaural");
    expect(event.detail.settings).toBe(settings);
  });
});
