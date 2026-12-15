import {
  ExtMessageType,
  WebviewMessage,
  WebviewMessageType,
} from "../../../message";
import { IAudioDecoder } from "../../decoders/audioDecoderInterface";
import Webview from "./webview";
import {
  postMessageFromExt,
  createAudioContext,
  wait,
} from "../../../__mocks__/helper";

describe("webview load optimization wiring", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    document.body.innerHTML = "";
    jest.restoreAllMocks();
  });

  function makeMockDecoder(length = 2048): IAudioDecoder {
    return {
      numChannels: 2,
      sampleRate: 48000,
      fileSize: 4096,
      format: "WAV",
      encoding: "PCM 16-bit",
      bitDepth: 16,
      duration: length / 48000,
      samples: [new Float32Array(length), new Float32Array(length)],
      length,
      precomputedMinMax: { min: -0.5, max: 0.5 },
      precomputedPeaks: {
        blockSize: 256,
        mins: [new Float32Array(8), new Float32Array(8)],
        maxs: [new Float32Array(8), new Float32Array(8)],
      },
      readAudioInfo: () => {},
      decode: () => {},
      dispose: () => {},
    };
  }

  test("parses inline config, fetches audioFileUri directly, mounts STFT on autoAnalyze, and skips eager EQ_PRESET_OP", async () => {
    const inlinePayload = {
      autoAnalyze: true,
      playerDefault: {},
      analyzeDefault: { fftBackend: 0 },
      onboardingSeen: true,
      fileExt: "wav",
      audioFileUri: "https://file+.vscode-resource.test/sample.wav?v=0",
      precomputedStftAvailable: false,
    };
    document.body.innerHTML = `<div id="root"></div><script id="ear-initial-config" type="application/json">${JSON.stringify(inlinePayload)}</script>`;

    const fetchedBytes = new Uint8Array([82, 73, 70, 70]).buffer;
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => fetchedBytes,
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const sent: WebviewMessage[] = [];
    const post = jest.fn((m: WebviewMessage) => sent.push(m));
    const createDecoder = jest.fn(async () => makeMockDecoder());
    const webview = new Webview(post, createAudioContext, createDecoder);
    try {
      await wait(30);
      expect(fetchMock).toHaveBeenCalledWith(
        "https://file+.vscode-resource.test/sample.wav?v=0",
      );
      expect(sent.some((m) => m.type === WebviewMessageType.CONFIG)).toBe(
        false,
      );
      expect(sent.some((m) => m.type === WebviewMessageType.DATA)).toBe(false);
      expect(sent.some((m) => m.type === WebviewMessageType.EQ_PRESET_OP)).toBe(
        false,
      );
      expect(
        sent.some((m) => m.type === WebviewMessageType.AUTOEQ_REQUEST),
      ).toBe(false);
      expect(document.getElementById("stftGraphMount")?.hidden).toBe(false);
      expect(
        document.querySelector("#stftGraphMount .analyzerComponent"),
      ).not.toBeNull();
      expect(document.querySelector(".curveCorrectionOverlay")).toBeNull();
      expect(document.getElementById("settingsOverlay")).toBeNull();

      document.dispatchEvent(new KeyboardEvent("keydown", { key: "?" }));
      await wait(10);
      expect(
        document.querySelector(".keyboardShortcutsOverlay"),
      ).not.toBeNull();

      document.dispatchEvent(new KeyboardEvent("keydown", { key: "e" }));
      await wait(10);
      expect(document.querySelector(".curveCorrectionOverlay")).not.toBeNull();

      postMessageFromExt({ type: ExtMessageType.RELOAD });
      await wait(10);
      expect(sent.some((m) => m.type === WebviewMessageType.CONFIG)).toBe(true);
    } finally {
      webview.dispose();
    }
  });

  test("falls back to chunked DATA IPC when direct audioFileUri fetch fails", async () => {
    const inlinePayload = {
      autoAnalyze: false,
      playerDefault: {},
      analyzeDefault: {},
      onboardingSeen: true,
      fileExt: "wav",
      audioFileUri: "https://file+.vscode-resource.test/broken.wav?v=0",
    };
    document.body.innerHTML = `<div id="root"></div><script id="ear-initial-config" type="application/json">${JSON.stringify(inlinePayload)}</script>`;

    globalThis.fetch = jest
      .fn()
      .mockRejectedValue(
        new Error("network blocked"),
      ) as unknown as typeof fetch;

    const sent: WebviewMessage[] = [];
    const post = jest.fn((m: WebviewMessage) => sent.push(m));
    const webview = new Webview(
      post,
      createAudioContext,
      jest.fn(async () => makeMockDecoder()),
    );
    try {
      await wait(20);
      expect(sent).toContainEqual({
        type: WebviewMessageType.DATA,
        data: { start: 0, end: 500000 },
      });
    } finally {
      webview.dispose();
    }
  });
});
