import { AnalyzeDefault, PlayerDefault } from "../../../config";
import { createAudioContext, MockAudioBuffer } from "../../../__mocks__/helper";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import EditExportSettingsService from "../../services/editExportSettingsService";
import EditListenService from "../../services/editListenService";
import PlayerService from "../../services/playerService";
import PlayerSettingsService from "../../services/playerSettingsService";
import EditExportComponent from "./editExportComponent";
import type WavWriterClient from "../../services/wavWriterClient";
import type { WavWriteRequest } from "../../services/wavWriterClient";
import type { WavWriteResultPayload } from "../../../message";

function makeBuffer(channels: number): AudioBuffer {
  const buffer = new MockAudioBuffer(
    channels,
    4800,
    48000,
  ) as unknown as AudioBuffer;
  for (let ch = 0; ch < channels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      data[i] = 0.05 * (ch + 1);
    }
  }
  return buffer;
}

/**
 * Stand-in for the page RPC writer: records requests and settles each one on
 * demand, so tests control exactly when the host acknowledgement arrives.
 */
class FakeWriter {
  public readonly requests: WavWriteRequest[] = [];
  private readonly _pending: Array<{
    resolve: (value: WavWriteResultPayload) => void;
    reject: (error: Error) => void;
  }> = [];

  public readonly write = jest.fn(
    (request: WavWriteRequest): Promise<WavWriteResultPayload> => {
      this.requests.push(request);
      return new Promise((resolve, reject) => {
        this._pending.push({ resolve, reject });
      });
    },
  );

  /** Settle the oldest outstanding request with a written path. */
  public acknowledge(path = "/tmp/export.wav") {
    this._pending.shift()?.resolve({ path });
  }

  /** Settle the oldest outstanding request with a host failure. */
  public fail(message = "Export failed") {
    this._pending.shift()?.reject(new Error(message));
  }

  public get pendingCount() {
    return this._pending.length;
  }
}
function mountComponent(
  channels: number,
  labels?: string[],
  writer = new FakeWriter(),
) {
  document.body.innerHTML = '<div id="editHost"></div>';
  const audioContext = createAudioContext(48000);
  const audioBuffer = makeBuffer(channels);
  const playerSettings = PlayerSettingsService.fromDefaultSetting(
    { initialVolume: 100 } as PlayerDefault,
    audioBuffer,
  );
  const analyzeSettings = AnalyzeSettingsService.fromDefaultSetting(
    {} as AnalyzeDefault,
    audioBuffer,
  );
  const playerService = new PlayerService(
    audioContext,
    audioBuffer,
    playerSettings,
    analyzeSettings,
  );
  const editExportSettings = EditExportSettingsService.create(audioBuffer);
  const editListenService = new EditListenService(
    audioBuffer,
    editExportSettings,
    playerSettings,
    analyzeSettings,
    playerService,
  );
  const component = new EditExportComponent(
    "#editHost",
    audioBuffer,
    editExportSettings,
    editListenService,
    playerSettings,
    analyzeSettings,
    playerService,
    writer as unknown as WavWriterClient,
    null,
    undefined,
    labels,
  );
  return {
    component,
    editExportSettings,
    writer,
    dispose: () => {
      component.dispose();
      editListenService.dispose();
      playerService.dispose();
      analyzeSettings.dispose();
      playerSettings.dispose();
    },
  };
}

const channelModeLabels = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>(
      ".js-editExport-channelModes .earEqSegment__option",
    ),
  ).map((el) => el.textContent);

const laneLabels = () =>
  Array.from(document.querySelectorAll(".editExport__laneLabel")).map(
    (el) => el.textContent,
  );

describe("EditExportComponent raw multichannel preview", () => {
  test("renders one stacked lane per raw channel with in-order chN defaults", () => {
    const { dispose } = mountComponent(4);
    const lanes = Array.from(document.querySelectorAll(".editExport__lane"));
    expect(lanes).toHaveLength(4);
    expect(
      lanes.map((lane) => (lane as HTMLElement).dataset.channelIndex),
    ).toEqual(["0", "1", "2", "3"]);
    expect(document.querySelectorAll(".editExport__dragLayer")).toHaveLength(1);
    expect(
      document.querySelector(".editExport__lanes .editExport__dragLayer"),
    ).not.toBeNull();
    expect(laneLabels()).toEqual(["ch1", "ch2", "ch3", "ch4"]);
    dispose();
  });

  test("channel UI exposes only As-is for >2 channels", () => {
    const { dispose } = mountComponent(4);
    expect(channelModeLabels()).toEqual(["As-is"]);
    expect(
      document.querySelector(".js-editExport-multichannelHint")?.textContent,
    ).toContain("4 raw channels");
    dispose();
  });

  test("mono and stereo keep every channel mode", () => {
    for (const channels of [1, 2]) {
      const { dispose } = mountComponent(channels);
      expect(channelModeLabels()).toEqual([
        "As-is",
        "Mono mix",
        "L only",
        "R only",
        "Fake stereo",
      ]);
      expect(document.querySelector(".editExport__lanes")).toBeNull();
      expect(
        document.querySelector(".js-editExport-multichannelHint"),
      ).toBeNull();
      dispose();
    }
  });

  test("optional raw labels replace default tags without changing order", () => {
    const labels = ["W", "Y", "Z", "X"];
    const { dispose, component } = mountComponent(4, labels);
    expect(labels.map((_, index) => component.channelLabel(index))).toEqual(
      labels,
    );
    expect(laneLabels()).toEqual(labels);
    dispose();
  });

  test("missing or blank dynamic labels fall back to chN", () => {
    const { dispose } = mountComponent(4, ["W", "  ", ""]);
    expect(laneLabels()).toEqual(["W", "ch2", "ch3", "ch4"]);
    expect(
      Array.from(
        document.querySelectorAll<HTMLElement>(".editExport__lane"),
      ).map((lane) => lane.dataset.channelIndex),
    ).toEqual(["0", "1", "2", "3"]);
    dispose();
  });

  test("setRawChannelLabels retags existing lanes without rebuilding the preview", () => {
    const { dispose, component, editExportSettings } = mountComponent(4, [
      "W",
      "Y",
      "Z",
      "X",
    ]);
    editExportSettings.setRegion(0.02, 0.06);
    const lanes = Array.from(
      document.querySelectorAll<HTMLElement>(".editExport__lane"),
    );
    const canvases = lanes.map((lane) =>
      lane.querySelector<HTMLCanvasElement>(".mainCanvas"),
    );
    const axes = lanes.map((lane) =>
      lane.querySelector<HTMLCanvasElement>(".axisCanvas"),
    );
    const band = document.querySelector<HTMLElement>(
      ".editExport__lanes .figureSelection__band",
    );
    const bandStyle = band.getAttribute("style");
    const scrollTop = (() => {
      const mount = document.querySelector<HTMLElement>(
        ".editExport__waveMount",
      );
      mount.scrollTop = 48;
      return mount.scrollTop;
    })();
    expect(laneLabels()).toEqual(["W", "Y", "Z", "X"]);

    component.setRawChannelLabels(["W", "X", "Y", "Z"]);

    expect(laneLabels()).toEqual(["W", "X", "Y", "Z"]);
    expect(lanes.map((lane) => lane.dataset.channelLabel)).toEqual([
      "W",
      "X",
      "Y",
      "Z",
    ]);
    // Scrollable mount class (and thus its scroll state) is untouched.
    expect(
      document
        .querySelector(".editExport__waveMount")
        .classList.contains("editExport__waveMount--multichannel"),
    ).toBe(true);
    // Same DOM nodes: no waveform/overlay rebuild, region band and scroll kept.
    expect(
      Array.from(document.querySelectorAll<HTMLElement>(".editExport__lane")),
    ).toEqual(lanes);
    lanes.forEach((lane, index) => {
      expect(lane.querySelector<HTMLCanvasElement>(".mainCanvas")).toBe(
        canvases[index],
      );
      expect(lane.querySelector<HTMLCanvasElement>(".axisCanvas")).toBe(
        axes[index],
      );
    });
    expect(
      document.querySelector(".editExport__lanes .figureSelection__band"),
    ).toBe(band);
    expect(band.getAttribute("style")).toBe(bandStyle);
    expect(
      document.querySelector<HTMLElement>(".editExport__waveMount").scrollTop,
    ).toBe(scrollTop);
    expect(editExportSettings.regionStartSec).toBeCloseTo(0.02, 6);
    expect(editExportSettings.regionEndSec).toBeCloseTo(0.06, 6);

    component.setRawChannelLabels(null);

    expect(laneLabels()).toEqual(["ch1", "ch2", "ch3", "ch4"]);
    expect(
      Array.from(document.querySelectorAll<HTMLElement>(".editExport__lane")),
    ).toEqual(lanes);
    expect(
      document.querySelector<HTMLElement>(".editExport__waveMount").scrollTop,
    ).toBe(scrollTop);
    dispose();
  });

  test("blank labels fall back per lane when updating after mount", () => {
    const { dispose, component } = mountComponent(4, ["W", "Y", "Z", "X"]);
    component.setRawChannelLabels(["W", "", "  ", "Q"]);
    expect(laneLabels()).toEqual(["W", "ch2", "ch3", "Q"]);
    dispose();
  });
});

describe("EditExportComponent host write acknowledgement", () => {
  // Region slicing allocates through OfflineAudioContext; the mock keeps the
  // export path real while avoiding a browser audio graph in jsdom.
  const originalOffline = globalThis.OfflineAudioContext;
  beforeAll(() => {
    globalThis.OfflineAudioContext = function offline(
      _channels: number,
      _length: number,
      rate: number,
    ) {
      return createAudioContext(rate);
    } as unknown as typeof OfflineAudioContext;
  });
  afterAll(() => {
    globalThis.OfflineAudioContext = originalOffline;
  });

  const statusEl = () =>
    document.querySelector<HTMLElement>(".js-editExport-status");
  const exportBtn = () =>
    document.querySelector<HTMLButtonElement>(".js-editExport-export");

  /** Let queued export continuations run; export awaits several promises. */
  async function flush() {
    for (let i = 0; i < 5; i++) {
      await Promise.resolve();
    }
  }

  /** Click Export and wait until the writer received one more request. */
  async function clickExport(writer: FakeWriter) {
    const before = writer.requests.length;
    exportBtn().click();
    for (let i = 0; i < 20 && writer.requests.length === before; i++) {
      await Promise.resolve();
    }
    expect(writer.requests.length).toBe(before + 1);
    return writer.requests[writer.requests.length - 1];
  }

  test("success text appears only after the host acknowledges the write", async () => {
    const { writer, dispose } = mountComponent(2);
    const request = await clickExport(writer);

    expect(request.filename).toMatch(/\.wav$/);
    expect(request.destination).toBe("source_dir");
    expect(request.samples).toBeInstanceOf(Uint8Array);
    expect(statusEl()?.textContent).toBe("Rendering export…");
    expect(exportBtn()?.disabled).toBe(true);

    writer.acknowledge("/tmp/export.wav");
    await flush();
    expect(statusEl()?.textContent).toBe("Exported /tmp/export.wav");
    expect(exportBtn()?.disabled).toBe(false);
    dispose();
  });

  test("a host error is reported instead of a success message", async () => {
    const { writer, dispose } = mountComponent(2);
    await clickExport(writer);

    writer.fail("No workspace folder available for export.");
    await flush();
    expect(statusEl()?.textContent).toBe(
      "Export failed: No workspace folder available for export.",
    );
    expect(statusEl()?.textContent).not.toMatch(/^Exported/);
    expect(exportBtn()?.disabled).toBe(false);
    dispose();
  });

  test("a timed-out or disposed write fails instead of staying busy", async () => {
    const { writer, dispose } = mountComponent(2);
    await clickExport(writer);

    writer.fail("WRITE_WAV_RESULT request timed out");
    await flush();
    expect(statusEl()?.textContent).toBe(
      "Export failed: WRITE_WAV_RESULT request timed out",
    );
    expect(exportBtn()?.disabled).toBe(false);
    dispose();
  });

  test("disposal settles a pending export without reporting success", async () => {
    const { writer, dispose } = mountComponent(2);
    await clickExport(writer);
    const status = statusEl();
    expect(status?.textContent).toBe("Rendering export…");

    dispose();
    await flush();
    // The RPC owns the wait; the disposed view never claims a write.
    expect(status?.textContent).not.toMatch(/^Exported/);
    writer.acknowledge("/late.wav");
    await flush();
    expect(statusEl()?.textContent).not.toMatch(/^Exported/);
  });

  test("back-to-back exports are separate writer requests", async () => {
    const { writer, dispose } = mountComponent(2);
    await clickExport(writer);
    writer.acknowledge("/first.wav");
    await flush();
    expect(statusEl()?.textContent).toBe("Exported /first.wav");
    expect(exportBtn()?.disabled).toBe(false);

    await clickExport(writer);
    expect(writer.requests).toHaveLength(2);
    expect(statusEl()?.textContent).toBe("Rendering export…");
    writer.acknowledge("/second.wav");
    await flush();
    expect(statusEl()?.textContent).toBe("Exported /second.wav");
    dispose();
  });

  test("remount does not reuse a stale acknowledgement from a previous view", async () => {
    // Both mounts happen inside the same millisecond, so any per-component
    // Date.now()-based id scheme would collide here.
    const now = jest.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    try {
      const first = mountComponent(2);
      await clickExport(first.writer);
      first.dispose();

      const second = mountComponent(2);
      await clickExport(second.writer);

      // The disposed view's request can never settle the new view.
      first.writer.acknowledge("/stale.wav");
      await flush();
      expect(statusEl()?.textContent).toBe("Rendering export…");
      expect(second.writer.pendingCount).toBe(1);

      second.writer.acknowledge("/fresh.wav");
      await flush();
      expect(statusEl()?.textContent).toBe("Exported /fresh.wav");
      second.dispose();
    } finally {
      now.mockRestore();
    }
  });

  test("WRITE_WAV keeps the selected destination and filename in the request", async () => {
    const { writer, dispose } = mountComponent(4);
    document
      .querySelector<HTMLButtonElement>(
        '.js-editExport-destinations [data-value="workspace_root"]',
      )
      .click();
    const request = await clickExport(writer);
    expect(request.destination).toBe("workspace_root");
    expect(request.filename).toMatch(/\.wav$/);
    expect(request.samples).toBeInstanceOf(Uint8Array);
    dispose();
  });
});
