import {
  ExtMessage,
  ExtMessageType,
  WebviewMessage,
  WebviewMessageType,
  WebviewWriteWavMessage,
} from "../../../message";
import { IAudioDecoder } from "../../decoders/audioDecoderInterface";
import StandaloneHostBridge from "../../bridge/standaloneHostBridge";
import Webview from "./webview";
import {
  waitVSCodeMessageForAction,
  postMessageFromWebview,
  postMessageFromExt,
  createAudioContext,
  wait,
} from "../../../__mocks__/helper";
import PlayerSettingsService from "../../services/playerSettingsService";
import OfflineMonitorProgramService from "../../services/offlineMonitorProgramService";
import { getOmnitoneScriptUri } from "../../utils/omnitoneLoader";
import type { Config } from "../../../config";

describe("webview", () => {
  let webview: Webview;

  beforeAll(() => {
    document.body.innerHTML = '<div id="root"></div>';
  });

  afterAll(() => {
    webview.dispose();
  });

  test("request config after init", async () => {
    const createDecoder = async () => {
      return new Promise<IAudioDecoder>((resolve) => {
        resolve({
          numChannels: 1,
          sampleRate: 44100,
          fileSize: 500001,
          format: "s16",
          encoding: "pcm_s16le",
          bitDepth: 16,
          duration: 1,
          samples: [new Float32Array(44100)],
          length: 44100,
          readAudioInfo: () => {},
          decode: () => {},
          dispose: () => {},
        } as IAudioDecoder);
      });
    };

    const msg = await waitVSCodeMessageForAction(() => {
      webview = new Webview(
        postMessageFromWebview,
        createAudioContext,
        createDecoder,
      );
    });
    expect(msg.type).toBe(WebviewMessageType.CONFIG);
  });

  test("root layout includes workspace strip, wave band, settings overlay, and FAB", () => {
    expect(document.getElementById("stickyHeaderChrome")).not.toBeNull();
    expect(document.getElementById("transportDock")).not.toBeNull();
    expect(document.getElementById("transportChrome")).toBeNull();
    expect(document.getElementById("liveMonitoringBar")).toBeNull();
    expect(document.getElementById("infoTable")).toBeNull();
    expect(document.getElementById("workspaceStrip")).not.toBeNull();
    expect(document.getElementById("graphDeck")).not.toBeNull();
    expect(document.getElementById("waveBand")).not.toBeNull();
    expect(document.getElementById("settingsDock")).not.toBeNull();
    expect(document.getElementById("metaPopoverMount")).not.toBeNull();
    expect(document.getElementById("settingsOverlayMount")).not.toBeNull();
    expect(document.getElementById("settingsFab")).not.toBeNull();
    expect(document.querySelector(".settingsDock__fabRingBar")).not.toBeNull();
    expect(document.querySelector(".js-settingsFabPercent")).not.toBeNull();
    expect(document.querySelector(".js-openSettings")).not.toBeNull();
    expect(document.getElementById("settingsSheet")).toBeNull();
  });

  test("request data after getting config", async () => {
    const msg = await waitVSCodeMessageForAction(() => {
      postMessageFromExt({
        type: ExtMessageType.CONFIG,
        data: {
          autoAnalyze: false,
          playerDefault: {
            volumeUnitDb: undefined,
            initialVolumeDb: 0.0,
            initialVolume: 1.0,
            enableSpacekeyPlay: true,
            enableSeekToPlay: true,
            enableHpf: false,
            hpfFrequency: PlayerSettingsService.FILTER_FREQUENCY_HPF_DEFAULT,
            enableLpf: false,
            lpfFrequency: PlayerSettingsService.FILTER_FREQUENCY_LPF_DEFAULT,
            matchFilterFrequencyToSpectrogram: false,
          },
          analyzeDefault: {
            waveformVisible: undefined,
            waveformVerticalScale: undefined,
            spectrogramVisible: undefined,
            spectrogramVerticalScale: undefined,
            windowSizeIndex: undefined,
            minAmplitude: undefined,
            maxAmplitude: undefined,
            minFrequency: undefined,
            maxFrequency: undefined,
            spectrogramAmplitudeRange: undefined,
            frequencyScale: undefined,
            melFilterNum: undefined,
          },
        },
      });
    });
    expect(msg).toEqual({
      type: WebviewMessageType.DATA,
      data: { start: 0, end: 500000 },
    });
  });

  test("request next data after getting data", async () => {
    const msg = await waitVSCodeMessageForAction(() => {
      postMessageFromExt({
        type: ExtMessageType.DATA,
        data: {
          start: 0,
          end: 500000,
          wholeLength: 500001,
          samples: new Uint8Array(500000),
        },
      });
    });
    expect(msg).toEqual({
      type: WebviewMessageType.DATA,
      data: { start: 500000, end: 3500000 },
    });
  });

  test("init audio meta popover after finish receiving data", async () => {
    postMessageFromExt({
      type: ExtMessageType.DATA,
      data: {
        start: 500000,
        end: 3500000,
        wholeLength: 500001,
        samples: new Uint8Array(1),
      },
    });
    await wait(100);
    expect(document.getElementById("audioMeta")?.innerHTML).not.toBe("");
    expect(
      document.querySelector(".js-audioMeta-encoding .audioMeta__value")
        ?.textContent,
    ).toBe("pcm_s16le");
    const fab = document.getElementById("settingsFab") as HTMLButtonElement;
    expect(fab.disabled).toBe(false);
    expect(fab.getAttribute("aria-busy")).toBe("false");
    expect(fab.getAttribute("title")).toBe("Audio file info");
  });

  test("init player after finish receiving data", async () => {
    expect(document.getElementById("player")?.innerHTML).not.toBe("");
  });

  test("init wave band after finish receiving data", async () => {
    const waveBand = document.getElementById("waveBand");
    expect(
      waveBand?.querySelectorAll(".waveBand__channel").length,
    ).toBeGreaterThan(0);
  });

  test("reload webview", async () => {
    const msg = await waitVSCodeMessageForAction(() => {
      postMessageFromExt({ type: ExtMessageType.RELOAD });
    });
    expect(msg).toEqual({ type: WebviewMessageType.CONFIG });
  });

  test("audio meta is empty after reload", async () => {
    expect(document.getElementById("audioMeta")?.innerHTML).toBe("");
  });

  test("transport dock mount is present after reload", async () => {
    expect(document.getElementById("transportDock")).not.toBeNull();
  });

  test("wave band channels cleared after reload", async () => {
    expect(
      document.querySelector("#waveBand .waveBand__channels")?.innerHTML,
    ).toBe("");
  });
});

describe("webview error handling", () => {
  let webview: Webview;

  beforeAll(() => {
    document.body.innerHTML = '<div id="root"></div>';
  });

  afterAll(() => {
    webview.dispose();
  });

  test("send error message", async () => {
    const readAudioInfo: () => void = () => {
      throw new Error("error in webview");
    };
    const createDecoder = async () => {
      return new Promise<IAudioDecoder>((resolve) => {
        resolve({
          numChannels: 1,
          sampleRate: 44100,
          fileSize: 500001,
          format: "s16",
          encoding: "pcm_s16le",
          bitDepth: 16,
          duration: 1,
          samples: [new Float32Array(44100)],
          length: 44100,
          readAudioInfo: readAudioInfo,
          decode: () => {},
          dispose: () => {},
        } as IAudioDecoder);
      });
    };

    // init webview
    await waitVSCodeMessageForAction(() => {
      webview = new Webview(
        postMessageFromWebview,
        createAudioContext,
        createDecoder,
      );
    });
    // get config
    await waitVSCodeMessageForAction(() => {
      postMessageFromExt({
        type: ExtMessageType.CONFIG,
        data: {
          autoAnalyze: false,
          playerDefault: {
            volumeUnitDb: undefined,
            initialVolumeDb: 0.0,
            initialVolume: 1.0,
            enableSpacekeyPlay: true,
            enableSeekToPlay: true,
            enableHpf: false,
            hpfFrequency: PlayerSettingsService.FILTER_FREQUENCY_HPF_DEFAULT,
            enableLpf: false,
            lpfFrequency: PlayerSettingsService.FILTER_FREQUENCY_LPF_DEFAULT,
            matchFilterFrequencyToSpectrogram: false,
          },
          analyzeDefault: {
            waveformVisible: undefined,
            waveformVerticalScale: undefined,
            spectrogramVisible: undefined,
            spectrogramVerticalScale: undefined,
            windowSizeIndex: undefined,
            minAmplitude: undefined,
            maxAmplitude: undefined,
            minFrequency: undefined,
            maxFrequency: undefined,
            spectrogramAmplitudeRange: undefined,
            frequencyScale: undefined,
            melFilterNum: undefined,
          },
        },
      });
    });
    // get data
    await waitVSCodeMessageForAction(() => {
      postMessageFromExt({
        type: ExtMessageType.DATA,
        data: {
          start: 0,
          end: 500000,
          wholeLength: 500001,
          samples: new Uint8Array(500000),
        },
      });
    });
    // decode after receiving data
    const msg = await waitVSCodeMessageForAction(() => {
      postMessageFromExt({
        type: ExtMessageType.DATA,
        data: {
          start: 500000,
          end: 3500000,
          wholeLength: 500001,
          samples: new Uint8Array(1),
        },
      });
    });

    expect(msg).toEqual({
      type: WebviewMessageType.ERROR,
      data: { message: "error in webview" },
    });
  });
});

describe("webview load ownership", () => {
  const channelInfo = ".js-audioMeta-number_of_channel .audioMeta__value";

  function decoder(channels: number) {
    const length = 2048;
    return {
      numChannels: channels,
      sampleRate: 44100,
      fileSize: 1,
      format: "s16",
      encoding: "pcm_s16le",
      bitDepth: 16,
      duration: length / 44100,
      samples: Array.from({ length: channels }, () => new Float32Array(length)),
      length,
      readAudioInfo: jest.fn(),
      decode: jest.fn(),
      dispose: jest.fn(),
    };
  }

  function postReady() {
    postMessageFromExt({
      type: ExtMessageType.CONFIG,
      data: {
        autoAnalyze: false,
        playerDefault: {} as Config["playerDefault"],
        analyzeDefault: {} as Config["analyzeDefault"],
        onboardingSeen: true,
      },
    });
    postMessageFromExt({
      type: ExtMessageType.DATA,
      data: { start: 0, end: 1, wholeLength: 1, samples: new Uint8Array(1) },
    });
  }

  const labels = (selector: string) =>
    Array.from(document.querySelectorAll(selector), (node) =>
      node.textContent?.trim(),
    );

  test("a decoder that resolves after RELOAD cannot replace the newer document", async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const stale = decoder(4);
    const current = decoder(2);
    let resolveStale: (value: typeof stale) => void = () => {};
    const pending = new Promise<typeof stale>((resolve) => {
      resolveStale = resolve;
    });
    const createDecoder = jest
      .fn()
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(current);
    const createContext = jest.fn(createAudioContext);
    const post = jest.fn();
    const webview = new Webview(post, createContext, createDecoder);
    try {
      postReady();
      postMessageFromExt({ type: ExtMessageType.RELOAD });
      postReady();
      await wait(0);
      const accepted = {
        channels: labels(channelInfo),
        contexts: createContext.mock.calls.length,
        lanes: document.querySelectorAll(".waveBand__channel").length,
      };
      expect(accepted).toEqual({
        channels: ["2 ch (stereo)"],
        contexts: 1,
        lanes: 2,
      });
      post.mockClear();

      resolveStale(stale);
      await wait(0);

      expect(labels(channelInfo)).toEqual(accepted.channels);
      expect(document.querySelectorAll(".waveBand__channel")).toHaveLength(
        accepted.lanes,
      );
      expect(createContext).toHaveBeenCalledTimes(accepted.contexts);
      expect(stale.dispose).toHaveBeenCalledTimes(1);
      expect(post).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: WebviewMessageType.ERROR }),
      );
    } finally {
      webview.dispose();
    }
  });

  test("a decoder that resolves after close leaves no DOM, context or error", async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const stale = decoder(4);
    let resolveStale: (value: typeof stale) => void = () => {};
    const pending = new Promise<typeof stale>((resolve) => {
      resolveStale = resolve;
    });
    const createContext = jest.fn(createAudioContext);
    const post = jest.fn();
    const webview = new Webview(
      post,
      createContext,
      jest.fn().mockReturnValue(pending),
    );
    postReady();
    await wait(0);
    webview.dispose();
    const afterClose = document.getElementById("root")?.innerHTML;

    resolveStale(stale);
    await wait(0);

    expect(document.getElementById("root")?.innerHTML).toBe(afterClose);
    expect(createContext).not.toHaveBeenCalled();
    expect(stale.dispose).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: WebviewMessageType.ERROR }),
    );
  });

  test("a stale decoder rejection does not report an error for the newer load", async () => {
    document.body.innerHTML = '<div id="root"></div>';
    let rejectStale: (error: Error) => void = () => {};
    const pending = new Promise((_resolve, reject) => {
      rejectStale = reject;
    });
    const createDecoder = jest
      .fn()
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(decoder(2));
    const post = jest.fn();
    const webview = new Webview(
      post,
      jest.fn(createAudioContext),
      createDecoder,
    );
    try {
      postReady();
      postMessageFromExt({ type: ExtMessageType.RELOAD });
      postReady();
      await wait(0);
      post.mockClear();

      rejectStale(new Error("stale decode failed"));
      await wait(0);

      expect(post).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: WebviewMessageType.ERROR }),
      );
      const fab = document.getElementById("settingsFab") as HTMLButtonElement;
      expect(fab.disabled).toBe(false);
      expect(fab.getAttribute("aria-busy")).toBe("false");
    } finally {
      webview.dispose();
    }
  });

  test("the current load still reports its own decode failure", async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const post = jest.fn();
    const webview = new Webview(
      post,
      jest.fn(createAudioContext),
      jest.fn().mockRejectedValue(new Error("current decode failed")),
    );
    try {
      postReady();
      await wait(0);
      expect(post).toHaveBeenCalledWith({
        type: WebviewMessageType.ERROR,
        data: { message: "current decode failed" },
      });
      const fab = document.getElementById("settingsFab") as HTMLButtonElement;
      expect(fab.disabled).toBe(true);
    } finally {
      webview.dispose();
    }
  });

  test("a completed load still resets its own ring after the settle delay", async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const webview = new Webview(
      jest.fn(),
      jest.fn(createAudioContext),
      jest.fn().mockResolvedValue(decoder(2)),
    );
    try {
      postReady();
      await wait(0);
      const fab = document.getElementById("settingsFab") as HTMLButtonElement;
      expect(fab.classList.contains("settingsDock__fab--loading")).toBe(true);

      await wait(260);

      expect(fab.classList.contains("settingsDock__fab--loading")).toBe(false);
      expect(
        document.querySelector(".settingsDock__fabRingSvg--hidden"),
      ).not.toBeNull();
      expect(
        document.querySelector(".js-settingsFabPercent")?.textContent,
      ).toBe("0%");
    } finally {
      webview.dispose();
    }
  });

  test("a finished load's deferred ring reset cannot clear the next load's progress", async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const webview = new Webview(
      jest.fn(),
      jest.fn(createAudioContext),
      jest.fn().mockResolvedValue(decoder(2)),
    );
    try {
      postReady();
      await wait(0);
      const firstPercent = document.querySelector(
        ".js-settingsFabPercent",
      )?.textContent;
      expect(firstPercent).toBe("100%");

      // RELOAD inside the ring's 220 ms settle window, then start receiving
      // the next file so the new page owns its own progress.
      postMessageFromExt({ type: ExtMessageType.RELOAD });
      postMessageFromExt({
        type: ExtMessageType.DATA,
        data: {
          start: 0,
          end: 500000,
          wholeLength: 500001,
          samples: new Uint8Array(500000),
        },
      });
      await wait(0);
      const percent = () =>
        document.querySelector(".js-settingsFabPercent")?.textContent;
      const inFlight = percent();
      expect(inFlight).toBe("38%");

      await wait(260);

      expect(percent()).toBe(inFlight);
      expect(
        document.querySelector(".settingsDock__fabRingSvg--hidden"),
      ).toBeNull();
      // The retired page's deferred class removal must not clear the new one.
      expect(
        document
          .getElementById("settingsFab")
          ?.classList.contains("settingsDock__fab--loading"),
      ).toBe(true);
    } finally {
      webview.dispose();
    }
  });
});

describe("webview FOA integration", () => {
  let webview: Webview;
  const neutral = ["ch1", "ch2", "ch3", "ch4"];
  const waveLabels = ".waveBand__channelLabel";
  const stftLabels = ".analyzer__channelLabel";
  const editLabels = ".editExport__laneLabel";
  const channelInfo = ".js-audioMeta-number_of_channel .audioMeta__value";
  const uri = "https://file.vscode-resource.test/omnitone.min.js";

  function click(selector: string) {
    const button = document.querySelector<HTMLButtonElement>(selector);
    expect(button).not.toBeNull();
    button!.click();
  }

  function labels(selector: string) {
    return Array.from(document.querySelectorAll(selector), (node) =>
      node.textContent?.trim(),
    );
  }

  async function open(channels: number) {
    const length = 2048;
    document.body.innerHTML = '<div id="root"></div>';
    const post = jest.fn();
    webview = new Webview(post, createAudioContext, async () => ({
      numChannels: channels,
      sampleRate: 44100,
      fileSize: 1,
      format: "s16",
      encoding: "pcm_s16le",
      bitDepth: 16,
      duration: length / 44100,
      samples: Array.from({ length: channels }, () => new Float32Array(length)),
      length,
      readAudioInfo: () => {},
      decode: () => {},
      dispose: () => {},
    }));
    postMessageFromExt({
      type: ExtMessageType.CONFIG,
      data: {
        autoAnalyze: false,
        // Empty persisted settings use the service defaults.
        playerDefault: {} as Config["playerDefault"],
        analyzeDefault: {} as Config["analyzeDefault"],
        onboardingSeen: true,
        omnitoneUri: uri,
      },
    });
    postMessageFromExt({
      type: ExtMessageType.DATA,
      data: { start: 0, end: 1, wholeLength: 1, samples: new Uint8Array(1) },
    });
    await wait(0);
    expect(post).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: WebviewMessageType.ERROR }),
    );
  }

  afterEach(() => {
    webview.dispose();
    jest.restoreAllMocks();
  });

  test("late-mounted raw panes get the declared order and retag in place", async () => {
    await open(4);
    expect(getOmnitoneScriptUri()).toBe(uri);
    expect(labels(channelInfo)).toEqual(["4 ch"]);
    expect(labels(waveLabels)).toEqual(neutral);
    expect(labels(stftLabels)).toEqual([]);
    expect(labels(editLabels)).toEqual([]);

    click('.js-foaMonitorMode[data-mode="stereo"]');
    expect(labels(channelInfo)).toEqual(["4 ch (FOA)"]);
    expect(labels(waveLabels)).toEqual(["W", "Y", "Z", "X"]);
    click("#tabStft");
    click("#tabEdit");
    const tagNodes = Array.from(
      document.querySelectorAll(`${waveLabels}, ${stftLabels}, ${editLabels}`),
    );
    for (const selector of [stftLabels, editLabels]) {
      expect(labels(selector)).toEqual(["W", "Y", "Z", "X"]);
    }

    click('.js-foaMonitorOrder[data-order="WXYZ"]');
    for (const selector of [waveLabels, stftLabels, editLabels]) {
      expect(labels(selector)).toEqual(["W", "X", "Y", "Z"]);
    }
    click('.js-foaMonitorMode[data-mode="off"]');
    expect(labels(channelInfo)).toEqual(["4 ch"]);
    for (const selector of [waveLabels, stftLabels, editLabels]) {
      expect(labels(selector)).toEqual(neutral);
    }
    document
      .querySelectorAll(`${waveLabels}, ${stftLabels}, ${editLabels}`)
      .forEach((node, index) => expect(node).toBe(tagNodes[index]));
  });

  test("both offline analysis services share one lazily used provider", async () => {
    const providers: OfflineMonitorProgramService[] = [];
    const request = jest
      .spyOn(OfflineMonitorProgramService.prototype, "request")
      .mockImplementation(function (this: OfflineMonitorProgramService) {
        providers.push(this);
        return Promise.resolve({ status: "cancelled", revision: 0 });
      });
    const dispose = jest.spyOn(
      OfflineMonitorProgramService.prototype,
      "dispose",
    );
    await open(4);
    click('.js-foaMonitorMode[data-mode="stereo"]');
    expect(request).not.toHaveBeenCalled();

    click("#tabLoudness");
    expect(request).toHaveBeenCalledTimes(2);
    expect(providers[0]).toBe(providers[1]);
    expect(request).toHaveBeenNthCalledWith(
      1,
      "stereo",
      expect.objectContaining({ order: "WYZX", normalization: "SN3D" }),
    );
    expect(request.mock.calls[1]).toEqual(request.mock.calls[0]);
    webview.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  test("a stereo file does not expose the FOA panel", async () => {
    await open(2);
    expect(document.querySelector(".js-foaMonitorPanel")).toHaveProperty(
      "hidden",
      true,
    );
    expect(labels(channelInfo)).toEqual(["2 ch (stereo)"]);
  });
});

describe("webview single-file export wiring", () => {
  let webview: Webview;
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
  afterEach(() => {
    webview.dispose();
    jest.restoreAllMocks();
  });

  /**
   * Drive the webview with real DOM events. `host` stands in for the
   * extension host: it answers each WRITE_WAV with the reply shape the host
   * produces, so the assertions cover UI event -> message -> status.
   */
  async function openWithHost(
    channels: number,
    host: (message: WebviewWriteWavMessage) => ExtMessage | undefined,
  ) {
    document.body.innerHTML = '<div id="root"></div>';
    const sent: WebviewMessage[] = [];
    const post = jest.fn((message: WebviewMessage) => {
      sent.push(message);
      if (WebviewMessageType.isWriteWav(message)) {
        const reply = host(message);
        if (reply) {
          postMessageFromExt(reply);
        }
      }
    });
    webview = new Webview(post, createAudioContext, async () => ({
      numChannels: channels,
      sampleRate: 44100,
      fileSize: 1,
      format: "s16",
      encoding: "pcm_s16le",
      bitDepth: 16,
      duration: 2048 / 44100,
      samples: Array.from({ length: channels }, () => new Float32Array(2048)),
      length: 2048,
      readAudioInfo: () => {},
      decode: () => {},
      dispose: () => {},
    }));
    postMessageFromExt({
      type: ExtMessageType.CONFIG,
      data: {
        autoAnalyze: false,
        playerDefault: {} as Config["playerDefault"],
        analyzeDefault: {} as Config["analyzeDefault"],
        onboardingSeen: true,
      },
    });
    postMessageFromExt({
      type: ExtMessageType.DATA,
      data: { start: 0, end: 1, wholeLength: 1, samples: new Uint8Array(1) },
    });
    await wait(0);
    document.querySelector<HTMLButtonElement>("#tabEdit").click();
    await wait(0);
    return sent;
  }

  const status = () =>
    document.querySelector<HTMLElement>(".js-editExport-status");
  const writes = (sent: WebviewMessage[]) =>
    sent.filter(
      (message): message is WebviewWriteWavMessage =>
        message.type === WebviewMessageType.WRITE_WAV,
    );

  test("Export stays pending until the host writes, then reports the path", async () => {
    const sent = await openWithHost(2, (message) => ({
      type: ExtMessageType.WRITE_WAV_RESULT,
      data: {
        requestId: message.data.requestId,
        payload: { path: "/w/out.wav" },
      },
    }));

    document.querySelector<HTMLButtonElement>(".js-editExport-export").click();
    await wait(0);

    const [write] = writes(sent);
    expect(write).toBeDefined();
    expect(status()?.textContent).toBe("Exported /w/out.wav");
  });

  test("a host error never surfaces as a successful export", async () => {
    const sent = await openWithHost(2, (message) => ({
      type: ExtMessageType.WRITE_WAV_RESULT,
      data: {
        requestId: message.data.requestId,
        error: "No workspace folder available for export.",
      },
    }));

    document
      .querySelector<HTMLButtonElement>(
        '.js-editExport-destinations [data-value="workspace_root"]',
      )
      .click();
    document.querySelector<HTMLButtonElement>(".js-editExport-export").click();
    await wait(0);

    expect(writes(sent)).toHaveLength(1);
    expect(status()?.textContent).toBe(
      "Export failed: No workspace folder available for export.",
    );
    expect(status()?.textContent).not.toMatch(/^Exported/);
  });

  test("an unanswered export stays busy until the host replies", async () => {
    const sent = await openWithHost(2, () => undefined);

    const button = document.querySelector<HTMLButtonElement>(
      ".js-editExport-export",
    );
    button.click();
    await wait(0);

    const [write] = writes(sent);
    expect(write).toBeDefined();
    expect(status()?.textContent).toBe("Rendering export…");
    expect(button.disabled).toBe(true);

    postMessageFromExt({
      type: ExtMessageType.WRITE_WAV_RESULT,
      data: {
        requestId: write.data.requestId,
        payload: { path: "/w/late.wav" },
      },
    });
    await wait(0);
    expect(status()?.textContent).toBe("Exported /w/late.wav");
    expect(button.disabled).toBe(false);
  });

  test("4ch export is As-is, keeps the full frame count and is acknowledged once", async () => {
    const sent = await openWithHost(4, (message) => ({
      type: ExtMessageType.WRITE_WAV_RESULT,
      data: {
        requestId: message.data.requestId,
        payload: { path: "/w/4ch.wav" },
      },
    }));

    document
      .querySelector<HTMLButtonElement>(".js-editExport-selectAll")
      .click();
    const button = document.querySelector<HTMLButtonElement>(
      ".js-editExport-export",
    );
    button.click();
    await wait(0);

    const [write] = writes(sent);
    const { data } = write;
    expect(data.destination).toBe("source_dir");
    const bytes = new Uint8Array(data.samples);
    const view = new DataView(bytes.buffer);
    expect(bytes.byteLength).toBeGreaterThan(44);
    expect(view.getUint16(22, true)).toBe(4);
    expect(view.getUint32(24, true)).toBe(44100);
    expect(view.getUint32(40, true) / (4 * 2)).toBe(2048);
    expect(status()?.textContent).toBe("Exported /w/4ch.wav");
    // One click produces one request; the reply is consumed, not re-sent.
    expect(writes(sent)).toHaveLength(1);
  });

  test("a reply that arrives after RELOAD cannot revive the old page's export", async () => {
    // A frozen clock makes any wall-clock id scheme collide across the reload;
    // request identity must come from the page RPC's monotonic counter.
    const now = jest.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    const ids: string[] = [];
    try {
      const sent = await openWithHost(2, (message) => {
        ids.push(message.data.requestId);
        return undefined; // Hold the reply, like a slow host write.
      });

      document
        .querySelector<HTMLButtonElement>(".js-editExport-export")
        .click();
      await wait(0);
      expect(ids).toHaveLength(1);
      expect(status()?.textContent).toBe("Rendering export…");

      postMessageFromExt({ type: ExtMessageType.RELOAD });
      await wait(0);
      expect(document.querySelector(".js-editExport-status")).toBeNull();

      postMessageFromExt({
        type: ExtMessageType.WRITE_WAV_RESULT,
        data: { requestId: ids[0], payload: { path: "/w/stale.wav" } },
      });
      await wait(0);

      // The reloaded page has no edit view and must stay free of the reply.
      expect(document.querySelector(".js-editExport-status")).toBeNull();
      expect(writes(sent)).toHaveLength(1);

      // A fresh export on the reloaded page gets its own distinct request id
      // and settles on its own acknowledgement. RELOAD rebuilds the page, so
      // it must be re-activated with CONFIG + DATA before panes are wired.
      postMessageFromExt({
        type: ExtMessageType.CONFIG,
        data: {
          autoAnalyze: false,
          playerDefault: {} as Config["playerDefault"],
          analyzeDefault: {} as Config["analyzeDefault"],
          onboardingSeen: true,
        },
      });
      postMessageFromExt({
        type: ExtMessageType.DATA,
        data: { start: 0, end: 1, wholeLength: 1, samples: new Uint8Array(1) },
      });
      await wait(0);
      document.querySelector<HTMLButtonElement>("#tabEdit").click();
      await wait(0);
      document
        .querySelector<HTMLButtonElement>(".js-editExport-export")
        .click();
      await wait(0);
      expect(writes(sent)).toHaveLength(2);
      expect(ids[1]).not.toBe(ids[0]);

      postMessageFromExt({
        type: ExtMessageType.WRITE_WAV_RESULT,
        data: { requestId: ids[1], payload: { path: "/w/fresh.wav" } },
      });
      await wait(0);
      expect(status()?.textContent).toBe("Exported /w/fresh.wav");
    } finally {
      now.mockRestore();
    }
  });
});

describe("webview HostBridge & StandaloneHostBridge integration", () => {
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

  test("mounts with StandaloneHostBridge, reloads via loadSource without disposing bridge, and exports WAV", async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const onWriteWav = jest.fn(async (req) => ({
      path: `browser:${req.filename}`,
    }));
    const bridge = new StandaloneHostBridge({
      source: {
        kind: "bytes",
        bytes: new Uint8Array([1, 2, 3, 4]),
        fileName: "first.wav",
      },
      onWriteWav,
    });
    const disposeSpy = jest.spyOn(bridge, "dispose");

    const createDecoder = jest.fn(async (fileData: Uint8Array) => {
      const channels = fileData.length > 4 ? 2 : 1;
      const length = 1024;
      return {
        numChannels: channels,
        sampleRate: 44100,
        fileSize: fileData.byteLength,
        format: "s16",
        encoding: "pcm_s16le",
        bitDepth: 16,
        duration: length / 44100,
        samples: Array.from(
          { length: channels },
          () => new Float32Array(length),
        ),
        length,
        readAudioInfo: () => {},
        decode: () => {},
        dispose: () => {},
      } as IAudioDecoder;
    });

    const webview = new Webview(bridge, createAudioContext, createDecoder);
    try {
      await wait(30);
      expect(
        document.querySelector(
          ".js-audioMeta-number_of_channel .audioMeta__value",
        )?.textContent,
      ).toBe("1 ch (mono)");
      expect(
        (document.getElementById("settingsFab") as HTMLButtonElement).disabled,
      ).toBe(false);

      // Reload with a second file via external StandaloneHostBridge.
      bridge.loadSource({
        kind: "bytes",
        bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
        fileName: "second.wav",
      });
      await wait(30);
      expect(disposeSpy).not.toHaveBeenCalled();
      expect(
        document.querySelector(
          ".js-audioMeta-number_of_channel .audioMeta__value",
        )?.textContent,
      ).toBe("2 ch (stereo)");

      // Exercise Edit & Export through StandaloneHostBridge.
      document.querySelector<HTMLButtonElement>("#tabEdit")?.click();
      await wait(10);
      document
        .querySelector<HTMLButtonElement>(".js-editExport-export")
        ?.click();
      await wait(30);
      expect(onWriteWav).toHaveBeenCalledTimes(1);
      expect(
        document.querySelector(".js-editExport-status")?.textContent,
      ).toMatch(/^Exported browser:/);
    } finally {
      webview.dispose();
      // External bridge must remain owned by caller across WebView.dispose().
      expect(disposeSpy).not.toHaveBeenCalled();
      bridge.dispose();
    }
  });
});
