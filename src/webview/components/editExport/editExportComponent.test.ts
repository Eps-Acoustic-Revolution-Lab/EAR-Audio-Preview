import { AnalyzeDefault, PlayerDefault } from "../../../config";
import { createAudioContext, MockAudioBuffer } from "../../../__mocks__/helper";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import EditExportSettingsService from "../../services/editExportSettingsService";
import EditListenService from "../../services/editListenService";
import PlayerService from "../../services/playerService";
import PlayerSettingsService from "../../services/playerSettingsService";
import EditExportComponent from "./editExportComponent";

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

function mountComponent(channels: number, labels?: string[]) {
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
  const postMessage = jest.fn();
  const component = new EditExportComponent(
    "#editHost",
    audioBuffer,
    editExportSettings,
    editListenService,
    playerSettings,
    analyzeSettings,
    playerService,
    postMessage,
    null,
    undefined,
    labels,
  );
  return {
    component,
    editExportSettings,
    postMessage,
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
  const writeMessages = (post: jest.Mock) =>
    post.mock.calls
      .map(([message]) => message)
      .filter((message) => message?.type === "WRITE_WAV");

  /** Let queued export continuations run; export awaits several promises. */
  async function flush() {
    for (let i = 0; i < 5; i++) {
      await Promise.resolve();
    }
  }

  /** Click Export and wait for the WRITE_WAV request to reach the host. */
  async function clickExport(post: jest.Mock) {
    exportBtn().click();
    for (let i = 0; i < 20 && !writeMessages(post).length; i++) {
      await Promise.resolve();
    }
    const message = writeMessages(post).pop();
    expect(message).toBeDefined();
    return message;
  }

  test("success text appears only after the host acknowledges the write", async () => {
    const { component, postMessage, dispose } = mountComponent(2);
    const message = await clickExport(postMessage);

    expect(typeof message.data.requestId).toBe("string");
    expect(message.data.requestId.length).toBeGreaterThan(0);
    expect(statusEl()?.textContent).toBe("Rendering export…");

    expect(
      component.handleWriteWavResult({
        requestId: message.data.requestId,
        path: "/tmp/export.wav",
      }),
    ).toBe(true);
    await Promise.resolve();
    expect(statusEl()?.textContent).toBe("Exported /tmp/export.wav");
    expect(exportBtn()?.disabled).toBe(false);
    dispose();
  });

  test("a host error is reported instead of a success message", async () => {
    const { component, postMessage, dispose } = mountComponent(2);
    const message = await clickExport(postMessage);

    component.handleWriteWavResult({
      requestId: message.data.requestId,
      error: "No workspace folder available for export.",
    });
    await Promise.resolve();
    expect(statusEl()?.textContent).toBe(
      "Export failed: No workspace folder available for export.",
    );
    expect(statusEl()?.textContent).not.toMatch(/^Exported/);
    expect(exportBtn()?.disabled).toBe(false);
    dispose();
  });

  test("a reply without a path is treated as cancelled", async () => {
    const { component, postMessage, dispose } = mountComponent(2);
    const message = await clickExport(postMessage);

    component.handleWriteWavResult({ requestId: message.data.requestId });
    await Promise.resolve();
    expect(statusEl()?.textContent).toBe("Export cancelled");
    expect(exportBtn()?.disabled).toBe(false);
    dispose();
  });

  test("stale, duplicate and foreign request ids cannot settle another export", async () => {
    const { component, postMessage, dispose } = mountComponent(2);
    const message = await clickExport(postMessage);
    const requestId = message.data.requestId;

    expect(component.handleWriteWavResult({ requestId: "other" })).toBe(false);
    expect(statusEl()?.textContent).toBe("Rendering export…");
    expect(component.handleWriteWavResult({ requestId, path: "/a.wav" })).toBe(
      true,
    );
    // A duplicate reply for the settled request must not be applied again.
    expect(
      component.handleWriteWavResult({ requestId, error: "late failure" }),
    ).toBe(false);
    await Promise.resolve();
    expect(statusEl()?.textContent).toBe("Exported /a.wav");
    dispose();
  });

  test("disposal settles a pending export without reporting success", async () => {
    const { component, postMessage, dispose } = mountComponent(2);
    const message = await clickExport(postMessage);
    const status = statusEl();
    expect(status?.textContent).toBe("Rendering export…");

    component.dispose();
    await flush();
    // The waiter is released and the disposed view never claims a write.
    expect(status?.textContent).not.toMatch(/^Exported/);
    expect(postMessage.mock.calls).toHaveLength(1);
    expect(
      component.handleWriteWavResult({
        requestId: message.data.requestId,
        path: "/late.wav",
      }),
    ).toBe(false);
    expect(status?.textContent).not.toMatch(/^Exported/);
    dispose();
  });

  test("back-to-back exports correlate separate request ids", async () => {
    const { component, postMessage, dispose } = mountComponent(2);
    const first = await clickExport(postMessage);
    component.handleWriteWavResult({
      requestId: first.data.requestId,
      path: "/first.wav",
    });
    await flush();
    expect(statusEl()?.textContent).toBe("Exported /first.wav");
    expect(exportBtn()?.disabled).toBe(false);

    // The second attempt starts after the first settled; both must be told
    // apart by requestId even though the file content is identical.
    exportBtn().click();
    for (let i = 0; i < 20 && writeMessages(postMessage).length < 2; i++) {
      await Promise.resolve();
    }
    const writes = writeMessages(postMessage);
    expect(writes).toHaveLength(2);
    const second = writes[1];
    expect(second.data.requestId).not.toBe(first.data.requestId);
    // The older id can no longer settle the new attempt.
    expect(
      component.handleWriteWavResult({
        requestId: first.data.requestId,
        path: "/stale.wav",
      }),
    ).toBe(false);
    expect(statusEl()?.textContent).toBe("Rendering export…");
    component.handleWriteWavResult({
      requestId: second.data.requestId,
      path: "/second.wav",
    });
    await flush();
    expect(statusEl()?.textContent).toBe("Exported /second.wav");
    dispose();
  });

  test("WRITE_WAV keeps the selected destination and filename in the request", async () => {
    const { postMessage, dispose } = mountComponent(4);
    document
      .querySelector<HTMLButtonElement>(
        '.js-editExport-destinations [data-value="workspace_root"]',
      )
      .click();
    const message = await clickExport(postMessage);
    expect(message.data.destination).toBe("workspace_root");
    expect(message.data.filename).toMatch(/\.wav$/);
    expect(message.data.samples).toBeInstanceOf(Uint8Array);
    dispose();
  });
});
