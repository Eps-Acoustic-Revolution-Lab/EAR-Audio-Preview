import {
  ExtMessageType,
  WebviewMessageType,
  type ExtMessage,
} from "../../message";
import type { HeadphoneEqProfile } from "../../shared/headphoneEq";
import StandaloneHostBridge from "./standaloneHostBridge";

function nextTick(ms = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCount(list: unknown[], count: number): Promise<void> {
  for (let i = 0; i < 40 && list.length < count; i++) {
    await nextTick(5);
  }
}

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function collectMessages(bridge: StandaloneHostBridge): ExtMessage[] {
  const list: ExtMessage[] = [];
  bridge.onMessage((msg) => list.push(msg));
  return list;
}

describe("StandaloneHostBridge", () => {
  afterEach(() => {
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    jest.restoreAllMocks();
  });

  test("resolves asset URIs safely when no script tag exists and when audioPreview.js is present", async () => {
    const bridgeNoScript = new StandaloneHostBridge({
      storage: makeMemoryStorage(),
    });
    const noScriptMsgs = collectMessages(bridgeNoScript);
    bridgeNoScript.postMessage({ type: WebviewMessageType.CONFIG });
    await nextTick();
    expect(noScriptMsgs).toHaveLength(1);
    const cfgNoScript = noScriptMsgs[0];
    expect(ExtMessageType.isCONFIG(cfgNoScript)).toBe(true);
    if (ExtMessageType.isCONFIG(cfgNoScript)) {
      expect(cfgNoScript.data.stftHostAvailable).toBe(false);
      expect(cfgNoScript.data.stftWorkerUri).toBeUndefined();
      expect(cfgNoScript.data.essentiaWasmUri).toBeUndefined();
    }
    bridgeNoScript.dispose();

    const script = document.createElement("script");
    script.src = "http://127.0.0.1:8080/dist/audioPreview.js";
    document.head.appendChild(script);

    const bridgeWithScript = new StandaloneHostBridge({
      storage: makeMemoryStorage(),
      assets: {
        stftWorkerUri: "http://127.0.0.1:8080/custom/stftWorker.js",
      },
    });
    const withScriptMsgs = collectMessages(bridgeWithScript);
    bridgeWithScript.postMessage({ type: WebviewMessageType.CONFIG });
    await nextTick();
    const cfg = withScriptMsgs[0];
    if (ExtMessageType.isCONFIG(cfg)) {
      expect(cfg.data.stftWorkerUri).toBe(
        "http://127.0.0.1:8080/custom/stftWorker.js",
      );
      expect(cfg.data.essentiaWasmUri).toBe(
        "http://127.0.0.1:8080/dist/essentia-wasm.web.wasm",
      );
      expect(cfg.data.sequenceWorkerUri).toBe(
        "http://127.0.0.1:8080/dist/sequenceWorker.js",
      );
      expect(cfg.data.loudnessWorkletUri).toBe(
        "http://127.0.0.1:8080/dist/loudness.worklet.js",
      );
      expect(cfg.data.omnitoneUri).toBe(
        "http://127.0.0.1:8080/third-party/omnitone/omnitone.min.js",
      );
    }
    bridgeWithScript.dispose();
  });

  test("streams clamped chunks from bytes and Blob via blob.slice", async () => {
    const raw = new Uint8Array([10, 20, 30, 40, 50, 60]);
    const blob = new Blob([raw], { type: "audio/wav" });
    const sliceSpy = jest.spyOn(blob, "slice");

    const errors: string[] = [];
    const bridge = new StandaloneHostBridge({
      source: { kind: "blob", blob, fileName: "tone.wav" },
      storage: makeMemoryStorage(),
      onError: (err) => errors.push(err),
    });
    const msgs = collectMessages(bridge);

    bridge.postMessage({
      type: WebviewMessageType.DATA,
      data: { start: 0, end: 4 },
    });
    bridge.postMessage({
      type: WebviewMessageType.DATA,
      data: { start: 4, end: 100 },
    });
    await waitForCount(msgs, 2);

    expect(errors).toEqual([]);
    expect(sliceSpy).toHaveBeenNthCalledWith(1, 0, 4);
    expect(sliceSpy).toHaveBeenNthCalledWith(2, 4, 6);
    expect(msgs).toHaveLength(2);
    if (ExtMessageType.isDATA(msgs[0]) && ExtMessageType.isDATA(msgs[1])) {
      expect(Array.from(new Uint8Array(msgs[0].data.samples))).toEqual([
        10, 20, 30, 40,
      ]);
      expect(msgs[0].data.wholeLength).toBe(6);
      expect(Array.from(new Uint8Array(msgs[1].data.samples))).toEqual([
        50, 60,
      ]);
      expect(msgs[1].data.end).toBe(6);
    }
    bridge.dispose();
  });

  test("caches 200 OK URL fetch per epoch and discards stale fetch on loadSource", async () => {
    let resolveSlowFetch: (res: Response) => void = () => {};
    let slowSignal: AbortSignal | undefined;
    const fetchMock = jest.fn(
      (_input: RequestInfo | URL, init?: RequestInit) => {
        slowSignal = init?.signal ?? undefined;
        return new Promise<Response>((resolve) => {
          resolveSlowFetch = resolve;
        });
      },
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    try {
      const bridge = new StandaloneHostBridge({
        source: { kind: "url", url: "http://127.0.0.1/slow.wav" },
        storage: makeMemoryStorage(),
      });
      const msgs = collectMessages(bridge);

      bridge.postMessage({
        type: WebviewMessageType.DATA,
        data: { start: 0, end: 4 },
      });
      await nextTick();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Switching source mid-fetch aborts old fetch, emits RELOAD, and prevents stale DATA.
      const replacement = new Uint8Array([1, 2, 3, 4]);
      bridge.loadSource({
        kind: "bytes",
        bytes: replacement,
        fileName: "fast.wav",
      });
      expect(slowSignal?.aborted).toBe(true);
      expect(msgs.some((m) => m.type === ExtMessageType.RELOAD)).toBe(true);

      // Even if the slow promise resolves manually, stale epoch data is dropped.
      resolveSlowFetch({
        ok: true,
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () => new Uint8Array([9, 9, 9, 9]).buffer,
      } as unknown as Response);
      await nextTick();
      expect(msgs.filter((m) => m.type === ExtMessageType.DATA)).toHaveLength(
        0,
      );

      bridge.postMessage({
        type: WebviewMessageType.DATA,
        data: { start: 0, end: 10 },
      });
      await nextTick();
      const dataMsgs = msgs.filter(ExtMessageType.isDATA);
      expect(dataMsgs).toHaveLength(1);
      expect(Array.from(new Uint8Array(dataMsgs[0].data.samples))).toEqual([
        1, 2, 3, 4,
      ]);
      bridge.dispose();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("never caches a 206 Partial Content response as the whole file", async () => {
    const partialChunk = new Uint8Array([11, 22, 33, 44]);
    const wholeFile = new Uint8Array([11, 22, 33, 44, 55, 66]);
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 206,
        headers: {
          get: (name: string) =>
            name.toLowerCase() === "content-range" ? "bytes 0-3/6" : null,
        },
        arrayBuffer: async () => partialChunk.buffer,
      } as unknown as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () => wholeFile.buffer,
      } as unknown as Response);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    try {
      const bridge = new StandaloneHostBridge({
        source: { kind: "url", url: "http://127.0.0.1/partial.wav" },
        storage: makeMemoryStorage(),
      });
      const msgs = collectMessages(bridge);

      bridge.postMessage({
        type: WebviewMessageType.DATA,
        data: { start: 0, end: 4 },
      });
      await waitForCount(msgs, 1);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      if (ExtMessageType.isDATA(msgs[0])) {
        expect(msgs[0].data.start).toBe(0);
        expect(msgs[0].data.end).toBe(4);
        expect(msgs[0].data.wholeLength).toBe(6);
        expect(Array.from(new Uint8Array(msgs[0].data.samples))).toEqual([
          11, 22, 33, 44,
        ]);
      }

      // Next chunk must NOT read from a poisoned whole-file cache.
      bridge.postMessage({
        type: WebviewMessageType.DATA,
        data: { start: 4, end: 10 },
      });
      await waitForCount(msgs, 2);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      if (ExtMessageType.isDATA(msgs[1])) {
        expect(msgs[1].data.start).toBe(4);
        expect(msgs[1].data.end).toBe(6);
        expect(msgs[1].data.wholeLength).toBe(6);
        expect(Array.from(new Uint8Array(msgs[1].data.samples))).toEqual([
          55, 66,
        ]);
      }

      // Once 200 OK was received, subsequent chunk requests use the epoch cache.
      bridge.postMessage({
        type: WebviewMessageType.DATA,
        data: { start: 2, end: 5 },
      });
      await waitForCount(msgs, 3);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      if (ExtMessageType.isDATA(msgs[2])) {
        expect(Array.from(new Uint8Array(msgs[2].data.samples))).toEqual([
          33, 44, 55,
        ]);
      }

      bridge.dispose();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("loadSource dispatches RELOAD using a listener snapshot so synchronous resubscribe never loops", () => {
    const bridge = new StandaloneHostBridge({
      source: { kind: "bytes", bytes: new Uint8Array([1]), fileName: "a.wav" },
      storage: makeMemoryStorage(),
    });
    let reloadCount = 0;
    let sub = bridge.onMessage((msg) => {
      if (msg.type === ExtMessageType.RELOAD) {
        reloadCount += 1;
        sub.dispose();
        sub = bridge.onMessage((innerMsg) => {
          if (innerMsg.type === ExtMessageType.RELOAD) {
            reloadCount += 1;
          }
        });
      }
    });

    bridge.loadSource({
      kind: "bytes",
      bytes: new Uint8Array([2]),
      fileName: "b.wav",
    });
    expect(reloadCount).toBe(1);
    sub.dispose();
    bridge.dispose();
  });

  test("persists analyze UI, onboarding, and headphone EQ state and handles SecurityError gracefully", async () => {
    const storage = makeMemoryStorage();
    const bridge = new StandaloneHostBridge({ storage });
    const profile: HeadphoneEqProfile = {
      id: "test|autoeq|rig|Harman",
      displayName: "HD 650 · Harman",
      meta: {
        name: "HD 650",
        source: "autoeq",
        rig: "rig",
        form: "over-ear",
        targetLabel: "Harman",
      },
      preampDb: -4,
      filters: [
        { enabled: true, type: "peaking", frequency: 1000, gainDb: 3, q: 1.4 },
      ],
      isCustomized: false,
    };

    bridge.postMessage({
      type: WebviewMessageType.SAVE_ANALYZE_UI,
      data: { fftBackend: 1, showLevelMeter: true },
    });
    bridge.postMessage({ type: WebviewMessageType.SAVE_ONBOARDING_SEEN });
    bridge.postMessage({
      type: WebviewMessageType.SAVE_EQ_SETTINGS,
      data: { bypassed: false, profile },
    });

    const msgs = collectMessages(bridge);
    bridge.postMessage({ type: WebviewMessageType.CONFIG });
    await nextTick();

    const cfg = msgs.find(ExtMessageType.isCONFIG);
    expect(cfg?.data.onboardingSeen).toBe(true);
    expect(cfg?.data.analyzeDefault.fftBackend).toBe(1);
    expect(cfg?.data.headphoneEq?.bypassed).toBe(false);
    expect(cfg?.data.headphoneEq?.profile?.displayName).toBe("HD 650 · Harman");
    bridge.dispose();

    // Throwing storage (SecurityError) never throws out of StandaloneHostBridge.
    const restrictedStorage = {
      get length() {
        return 0;
      },
      clear() {},
      key() {
        return null;
      },
      removeItem() {},
      getItem() {
        throw new DOMException("Blocked", "SecurityError");
      },
      setItem() {
        throw new DOMException("Blocked", "SecurityError");
      },
    } as Storage;

    const restrictedBridge = new StandaloneHostBridge({
      storage: restrictedStorage,
    });
    const restrictedMsgs = collectMessages(restrictedBridge);
    expect(() => {
      restrictedBridge.postMessage({
        type: WebviewMessageType.SAVE_ONBOARDING_SEEN,
      });
      restrictedBridge.postMessage({ type: WebviewMessageType.CONFIG });
    }).not.toThrow();
    await nextTick();
    expect(restrictedMsgs.some(ExtMessageType.isCONFIG)).toBe(true);
    restrictedBridge.dispose();
  });

  test("supports EQ_PRESET_OP list/write_library/read/import with localStorage fallback", async () => {
    const storage = makeMemoryStorage();
    const bridge = new StandaloneHostBridge({
      storage,
      onPickPresetFile: async () => ({
        content: "Preamp: -2.0 dB\nFilter 1: ON PK Fc 100 Hz Gain 2.0 dB Q 1.0",
        fileName: "demo.txt",
      }),
    });
    const msgs = collectMessages(bridge);
    const profile: HeadphoneEqProfile = {
      id: "id-1",
      displayName: "Demo Cans",
      meta: {
        name: "Demo Cans",
        source: "imported",
        rig: "",
        form: "custom",
        targetLabel: "Custom",
      },
      preampDb: -2,
      filters: [
        { enabled: true, type: "peaking", frequency: 100, gainDb: 2, q: 1 },
      ],
      isCustomized: false,
    };

    bridge.postMessage({
      type: WebviewMessageType.EQ_PRESET_OP,
      data: {
        requestId: "w1",
        op: "write_library",
        payload: { profile },
      },
    });
    await nextTick();
    bridge.postMessage({
      type: WebviewMessageType.EQ_PRESET_OP,
      data: {
        requestId: "w2",
        op: "write_library",
        payload: { profile },
      },
    });
    await nextTick();
    bridge.postMessage({
      type: WebviewMessageType.EQ_PRESET_OP,
      data: { requestId: "l1", op: "list" },
    });
    await nextTick();
    bridge.postMessage({
      type: WebviewMessageType.EQ_PRESET_OP,
      data: {
        requestId: "r1",
        op: "read",
        payload: { fileName: "Demo-Cans.json" },
      },
    });
    await nextTick();
    bridge.postMessage({
      type: WebviewMessageType.EQ_PRESET_OP,
      data: { requestId: "i1", op: "import" },
    });
    await nextTick();

    const results = msgs.filter(ExtMessageType.isEqPresetOpResult);
    expect(
      results.find((r) => r.data.requestId === "w1")?.data.payload,
    ).toEqual({
      fileName: "Demo-Cans.json",
    });
    expect(
      results.find((r) => r.data.requestId === "w2")?.data.payload,
    ).toEqual({
      fileName: "Demo-Cans (2).json",
    });
    expect(
      results.find((r) => r.data.requestId === "l1")?.data.payload,
    ).toEqual({
      hasWorkspace: true,
      presets: [
        { fileName: "Demo-Cans.json", displayName: "Demo Cans" },
        { fileName: "Demo-Cans (2).json", displayName: "Demo Cans" },
      ],
    });
    expect(
      (
        results.find((r) => r.data.requestId === "r1")?.data
          .payload as HeadphoneEqProfile
      ).displayName,
    ).toBe("Demo Cans");
    expect(
      results.find((r) => r.data.requestId === "i1")?.data.payload,
    ).toEqual({
      content: "Preamp: -2.0 dB\nFilter 1: ON PK Fc 100 Hz Gain 2.0 dB Q 1.0",
      fileName: "demo.txt",
    });
    bridge.dispose();
  });

  test("handles WRITE_WAV via hook and default browser download", async () => {
    const onWriteWav = jest.fn(async () => ({ path: "custom:/out.wav" }));
    const hookedBridge = new StandaloneHostBridge({
      storage: makeMemoryStorage(),
      onWriteWav,
    });
    const hookedMsgs = collectMessages(hookedBridge);
    hookedBridge.postMessage({
      type: WebviewMessageType.WRITE_WAV,
      data: {
        requestId: "exp-1",
        filename: "out.wav",
        samples: new Uint8Array([1, 2, 3]).buffer,
        destination: "workspace_root",
      },
    });
    await nextTick();
    expect(onWriteWav).toHaveBeenCalledTimes(1);
    const hookedReply = hookedMsgs.find(ExtMessageType.isWriteWavResult);
    expect(hookedReply?.data.payload).toEqual({ path: "custom:/out.wav" });
    hookedBridge.dispose();

    const createObjectUrlSpy = jest.fn(() => "blob:mock-wav");
    const revokeObjectUrlSpy = jest.fn();
    const origCreateObjectUrl = URL.createObjectURL;
    const origRevokeObjectUrl = URL.revokeObjectURL;
    URL.createObjectURL = createObjectUrlSpy;
    URL.revokeObjectURL = revokeObjectUrlSpy;
    const clickSpy = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    try {
      const browserBridge = new StandaloneHostBridge({
        storage: makeMemoryStorage(),
      });
      const browserMsgs = collectMessages(browserBridge);
      browserBridge.postMessage({
        type: WebviewMessageType.WRITE_WAV,
        data: {
          requestId: "exp-2",
          filename: "clip.wav",
          samples: new Uint8Array([4, 5, 6]).buffer,
        },
      });
      await nextTick();
      expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      const reply = browserMsgs.find(ExtMessageType.isWriteWavResult);
      expect(reply?.data.payload).toEqual({ path: "download:clip.wav" });
      browserBridge.dispose();
    } finally {
      URL.createObjectURL = origCreateObjectUrl;
      URL.revokeObjectURL = origRevokeObjectUrl;
    }
  });

  test("routes AutoEq requests through configurable base URL and reports CORS/HTTP errors", async () => {
    const mockEntries = Object.fromEntries([["HD 650", []]]);
    const mockEqualizeResponse = JSON.parse(
      '{"parametric_eq":{"preamp":-3,"filters":[{"type":"PEAKING","fc":1000,"q":1,"gain":3}]}}',
    ) as unknown;

    const autoEqFetch = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "http://127.0.0.1:9999/proxy/entries") {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify(mockEntries),
          } as unknown as Response;
        }
        if (url === "http://127.0.0.1:9999/proxy/equalize") {
          const parsed = JSON.parse(String(init?.body)) as Record<
            string,
            unknown
          >;
          expect(parsed["parametric_eq"]).toBe(true);
          expect(parsed["response"]).toEqual(JSON.parse('{"fr_f_step":1.01}'));
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify(mockEqualizeResponse),
          } as unknown as Response;
        }
        throw new TypeError("Failed to fetch");
      },
    );

    const bridge = new StandaloneHostBridge({
      storage: makeMemoryStorage(),
      autoEqBaseUrl: "http://127.0.0.1:9999/proxy/",
      autoEqFetch: autoEqFetch as unknown as typeof fetch,
    });
    const msgs = collectMessages(bridge);

    bridge.postMessage({
      type: WebviewMessageType.AUTOEQ_REQUEST,
      data: { requestId: "ae-1", endpoint: "entries" },
    });
    bridge.postMessage({
      type: WebviewMessageType.AUTOEQ_REQUEST,
      data: {
        requestId: "ae-2",
        endpoint: "equalize",
        body: {
          name: "HD 650",
          source: "oratory1990",
          rig: "GRAS",
          target: "Harman",
          fs: 48000,
        },
      },
    });
    bridge.postMessage({
      type: WebviewMessageType.AUTOEQ_REQUEST,
      data: { requestId: "ae-3", endpoint: "targets" },
    });
    await nextTick();

    const ae1 = msgs.find(
      (m) => ExtMessageType.isAutoEqResult(m) && m.data.requestId === "ae-1",
    );
    expect(ExtMessageType.isAutoEqResult(ae1!) && ae1.data.payload).toEqual(
      mockEntries,
    );

    const ae2 = msgs.find(
      (m) => ExtMessageType.isAutoEqResult(m) && m.data.requestId === "ae-2",
    );
    expect(
      ExtMessageType.isAutoEqResult(ae2!) && Boolean(ae2.data.payload),
    ).toBe(true);

    const ae3 = msgs.find(
      (m) => ExtMessageType.isAutoEqResult(m) && m.data.requestId === "ae-3",
    );
    if (ae3 && ExtMessageType.isAutoEqResult(ae3)) {
      expect(ae3.data.error).toContain("CORS");
    }
    bridge.dispose();
  });

  test("replies with explicit errors if ANALYZE_STFT or ANALYZE_SEQUENCE_FEATURES arrives", async () => {
    const bridge = new StandaloneHostBridge({
      storage: makeMemoryStorage(),
    });
    const msgs = collectMessages(bridge);

    bridge.postMessage({
      type: WebviewMessageType.ANALYZE_STFT,
      data: {
        requestId: "stft-1",
        cacheKey: "k1",
        channel: 0,
        samples: new Float32Array(8).buffer,
        sampleRate: 44100,
        settings: {
          windowSize: 256,
          windowType: "hann",
          hopSize: 128,
          minTime: 0,
          maxTime: 1,
          minFrequency: 0,
          maxFrequency: 22050,
        },
      },
    });
    bridge.postMessage({
      type: WebviewMessageType.ANALYZE_SEQUENCE_FEATURES,
      data: {
        requestId: "seq-1",
        samples: new Float32Array(8).buffer,
        sampleRate: 44100,
        hopSec: 0.05,
      },
    });
    await nextTick();

    const stft = msgs.find(ExtMessageType.isStftResult);
    expect(stft?.data.requestId).toBe("stft-1");
    expect(stft?.data.error).toContain("standalone browser mode");

    const seq = msgs.find(ExtMessageType.isSequenceFeatures);
    expect(seq?.data.requestId).toBe("seq-1");
    expect(seq?.data.error).toContain("standalone browser mode");
    bridge.dispose();
  });
});
