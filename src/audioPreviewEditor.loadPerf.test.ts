import * as vscode from "vscode";
import { AudioPreviewEditorProvider } from "./audioPreviewEditor";
import {
  analyzeFileChannelStftInHost,
  analyzeStftInHost,
  isRustStftAvailable,
  precomputeFileStftInHost,
  type FileStftPrecomputeResult,
} from "./extensionHost/stftHost";
import { ExtMessageType, WebviewMessage, WebviewMessageType } from "./message";

jest.mock(
  "vscode",
  () => ({
    ["EventEmitter"]: class {
      handlers: Array<() => void> = [];
      event = (handler: () => void) => {
        this.handlers.push(handler);
        return {
          dispose: () => {
            this.handlers = this.handlers.filter((h) => h !== handler);
          },
        };
      };
      fire() {
        this.handlers.slice().forEach((handler) => handler());
      }
      dispose() {
        this.handlers = [];
      }
    },
    ["Uri"]: {
      joinPath: (base: vscode.Uri, ...parts: string[]) => {
        const pathname = jest
          .requireActual<typeof import("path")>("path")
          .posix.join(base.path, ...parts);
        return {
          ...base,
          path: pathname,
          fsPath: pathname,
          toString: () => `${base.scheme}://${base.authority}${pathname}`,
        };
      },
      file: (pathname: string) => ({
        scheme: "file",
        authority: "",
        path: pathname,
        fsPath: pathname,
        toString: () => `file://${pathname}`,
      }),
    },
    workspace: {
      isTrusted: true,
      getConfiguration: jest.fn(() => ({ get: () => undefined })),
      getWorkspaceFolder: jest.fn(),
      createFileSystemWatcher: jest.fn(),
      fs: { readFile: jest.fn(), writeFile: jest.fn() },
    },
    window: {
      showErrorMessage: jest.fn(),
      showInformationMessage: jest.fn(),
    },
  }),
  { virtual: true },
);

jest.mock("./extensionHost/stftHost", () => {
  const actual = jest.requireActual<typeof import("./extensionHost/stftHost")>(
    "./extensionHost/stftHost",
  );
  return {
    ...actual,
    analyzeStftInHost: jest.fn(),
    isRustStftAvailable: jest.fn(() => false),
    precomputeFileStftInHost: jest.fn(() => Promise.resolve(null)),
    analyzeFileChannelStftInHost: jest.fn(() => Promise.resolve(null)),
  };
});

function createHarness(
  resource?: vscode.Uri,
  configOverrides: Record<string, unknown> = {},
) {
  const uri =
    resource ??
    ({
      scheme: "file",
      authority: "",
      path: "/audio/dir/clip.wav",
      fsPath: "/audio/dir/clip.wav",
      toString: () => "file:///audio/dir/clip.wav",
    } as vscode.Uri);
  jest.mocked(vscode.workspace.getConfiguration).mockReturnValue({
    get: (key: string) => configOverrides[key],
  } as unknown as vscode.WorkspaceConfiguration);
  const watcher = {
    onDidChange: jest.fn<{ dispose: jest.Mock }, [() => Promise<void>]>(() => ({
      dispose: jest.fn(),
    })),
    dispose: jest.fn(),
  };
  jest
    .mocked(vscode.workspace.createFileSystemWatcher)
    .mockReturnValue(watcher as unknown as vscode.FileSystemWatcher);
  jest
    .mocked(vscode.workspace.fs.readFile)
    .mockResolvedValue(new Uint8Array([9, 8, 7, 6]));

  const provider = new AudioPreviewEditorProvider({
    extensionUri: {
      scheme: "file",
      authority: "",
      path: "/ext",
      fsPath: "/ext",
      toString: () => "file:///ext",
    } as vscode.Uri,
    globalState: { get: () => undefined },
  } as unknown as vscode.ExtensionContext);

  let receive!: (message: WebviewMessage) => Promise<void>;
  const closedHandlers: Array<() => void> = [];
  const webview = {
    options: {} as vscode.WebviewOptions,
    html: "",
    cspSource: "vscode-webview://test",
    postMessage: jest.fn(() => Promise.resolve(true)),
    asWebviewUri: jest.fn((value: vscode.Uri) => value),
    onDidReceiveMessage: jest.fn((callback) => {
      receive = callback;
      return { dispose: jest.fn() };
    }),
  };
  const panel = {
    webview,
    onDidDispose: (handler: () => void) => {
      closedHandlers.push(handler);
      return { dispose: jest.fn() };
    },
  } as unknown as vscode.WebviewPanel;
  const token = {
    isCancellationRequested: false,
    onCancellationRequested: () => ({ dispose: jest.fn() }),
  } as unknown as vscode.CancellationToken;

  return {
    uri,
    webview,
    open: async () => {
      const doc = await provider.openCustomDocument(uri, {}, token);
      await provider.resolveCustomEditor(doc, panel, token);
      return doc;
    },
    change: () => watcher.onDidChange.mock.calls[0][0](),
    receive: (msg: WebviewMessage) => receive(msg),
    close: () => closedHandlers.slice().forEach((h) => h()),
  };
}

function parseInlineConfig(html: string): Record<string, unknown> {
  const match = html.match(
    /<script id="ear-initial-config" type="application\/json">([\s\S]*?)<\/script>/,
  );
  expect(match).not.toBeNull();
  return JSON.parse(match?.[1] ?? "{}") as Record<string, unknown>;
}

beforeEach(() => {
  jest.resetAllMocks();
  Object.defineProperty(vscode.workspace, "isTrusted", {
    value: true,
    configurable: true,
  });
});

test("local file URI skips eager readFile, sets localResourceRoots, and embeds CSP-safe inline CONFIG", async () => {
  const h = createHarness(
    {
      scheme: "file",
      authority: "",
      path: "/audio/dir/<img onerror=1>.wav",
      fsPath: "/audio/dir/<img onerror=1>.wav",
      toString: () => "file:///audio/dir/%3Cimg%20onerror=1%3E.wav",
    } as vscode.Uri,
    {
      playerDefault: {
        label: "</script><script>alert(1)</script>",
      },
    },
  );

  await h.open();

  expect(vscode.workspace.fs.readFile).not.toHaveBeenCalled();
  expect(h.webview.options.localResourceRoots?.map((u) => u.fsPath)).toEqual([
    "/ext",
    "/audio/dir",
  ]);
  expect(h.webview.html).not.toContain("</script><script>");

  const inlineCfg = parseInlineConfig(h.webview.html);
  expect(inlineCfg["fileName"]).toBe("<img onerror=1>.wav");
  expect(inlineCfg["audioFileUri"]).toBe(
    "file:///audio/dir/%3Cimg%20onerror=1%3E.wav?v=0",
  );
  expect(inlineCfg["precomputedStftAvailable"]).toBe(false);

  await h.receive({
    type: WebviewMessageType.DATA,
    data: { start: 1, end: 3 },
  });
  expect(vscode.workspace.fs.readFile).toHaveBeenCalledTimes(1);
});

test("untrusted workspace hides audioFileUri and skips localResourceRoots audio dir", async () => {
  Object.defineProperty(vscode.workspace, "isTrusted", {
    value: false,
    configurable: true,
  });
  jest.mocked(isRustStftAvailable).mockReturnValue(true);
  const h = createHarness(undefined, { analyzeDefault: { fftBackend: 1 } });

  await h.open();

  expect(h.webview.options.localResourceRoots?.map((u) => u.fsPath)).toEqual([
    "/ext",
  ]);
  expect(precomputeFileStftInHost).not.toHaveBeenCalled();
  const inlineCfg = parseInlineConfig(h.webview.html);
  expect(inlineCfg["audioFileUri"]).toBeUndefined();
  expect(inlineCfg["precomputedStftAvailable"]).toBe(false);
});

test("RELOAD increments audioFileUri cache-bust token and cancels prior precomputation", async () => {
  jest.mocked(isRustStftAvailable).mockReturnValue(true);
  const cancelChecks: Array<() => boolean> = [];
  jest
    .mocked(precomputeFileStftInHost)
    .mockImplementation((_p, _o, shouldCancel) => {
      if (shouldCancel) {
        cancelChecks.push(shouldCancel);
      }
      return Promise.resolve(null);
    });

  const h = createHarness(undefined, { analyzeDefault: { fftBackend: 1 } });
  await h.open();
  expect(cancelChecks).toHaveLength(1);
  expect(cancelChecks[0]()).toBe(false);

  await h.change();
  expect(cancelChecks[0]()).toBe(true);
  expect(cancelChecks).toHaveLength(2);
  expect(h.webview.postMessage).toHaveBeenCalledWith({
    type: ExtMessageType.RELOAD,
  });

  await h.receive({ type: WebviewMessageType.CONFIG });
  const cfgMsg = jest
    .mocked(h.webview.postMessage)
    .mock.calls.map(
      (c) =>
        (c as unknown[])[0] as {
          type?: string;
          data?: Record<string, unknown>;
        },
    )
    .find((m) => m?.type === ExtMessageType.CONFIG);
  expect(cfgMsg?.data?.["audioFileUri"]).toBe("file:///audio/dir/clip.wav?v=1");
  expect(cfgMsg?.data?.["precomputedStftAvailable"]).toBe(true);
});

test("ANALYZE_STFT serves precomputed multi-channel STFT without PCM boomerang and falls back to file-path STFT on cache miss", async () => {
  jest.mocked(isRustStftAvailable).mockReturnValue(true);
  const ch0Buf = new Float32Array([-1, -2]).buffer;
  const ch1Buf = new Float32Array([-3, -4]).buffer;
  const precomputed: FileStftPrecomputeResult = {
    sampleRate: 48000,
    totalSamples: 240000,
    channelCount: 2,
    windowSize: 1024,
    hopSize: 133,
    windowType: "hann",
    frameCount: Math.ceil(240000 / 133),
    binCount: 512,
    channels: [ch0Buf, ch1Buf],
  };
  jest.mocked(precomputeFileStftInHost).mockResolvedValueOnce(precomputed);
  const missBuf = new Float32Array([-9, -8]).buffer;
  jest.mocked(analyzeFileChannelStftInHost).mockResolvedValueOnce({
    frameCount: 10,
    binCount: 1024,
    dbValues: missBuf,
  });

  const h = createHarness(undefined, { analyzeDefault: { fftBackend: 1 } });
  await h.open();
  const inlineCfg = parseInlineConfig(h.webview.html);
  expect(inlineCfg["precomputedStftAvailable"]).toBe(true);
  expect(inlineCfg["rustEngineAvailable"]).toBe(true);

  await Promise.all([
    h.receive({
      type: WebviewMessageType.ANALYZE_STFT,
      data: {
        requestId: "req-ch0",
        cacheKey: "k0",
        channel: 0,
        sampleRate: 48000,
        usePrecomputed: true,
        settings: {
          windowSize: 1024,
          windowType: "hann",
          hopSize: 133,
          minTime: 0,
          maxTime: 5,
          minFrequency: 0,
          maxFrequency: 24000,
        },
      },
    }),
    h.receive({
      type: WebviewMessageType.ANALYZE_STFT,
      data: {
        requestId: "req-ch1",
        cacheKey: "k1",
        channel: 1,
        sampleRate: 48000,
        usePrecomputed: true,
        settings: {
          windowSize: 1024,
          windowType: "hann",
          hopSize: 133,
          minTime: 0,
          maxTime: 5,
          minFrequency: 0,
          maxFrequency: 24000,
        },
      },
    }),
  ]);

  expect(analyzeStftInHost).not.toHaveBeenCalled();
  const stftMsgs = jest
    .mocked(h.webview.postMessage)
    .mock.calls.map(
      (c) =>
        (c as unknown[])[0] as {
          type?: string;
          data?: Record<string, unknown>;
        },
    )
    .filter((m) => m?.type === ExtMessageType.STFT_RESULT);
  expect(stftMsgs).toHaveLength(2);
  expect(
    (
      stftMsgs.find((m) => m.data?.["requestId"] === "req-ch0")?.data?.[
        "wire"
      ] as { dbValues: ArrayBuffer }
    ).dbValues,
  ).toBe(ch0Buf);
  expect(
    (
      stftMsgs.find((m) => m.data?.["requestId"] === "req-ch1")?.data?.[
        "wire"
      ] as { dbValues: ArrayBuffer }
    ).dbValues,
  ).toBe(ch1Buf);

  await h.receive({
    type: WebviewMessageType.ANALYZE_STFT,
    data: {
      requestId: "req-zoom",
      cacheKey: "kzoom",
      channel: 1,
      sampleRate: 48000,
      usePrecomputed: true,
      settings: {
        windowSize: 2048,
        windowType: "hann",
        hopSize: 64,
        minTime: 1,
        maxTime: 2,
        minFrequency: 0,
        maxFrequency: 24000,
      },
    },
  });

  expect(analyzeFileChannelStftInHost).toHaveBeenCalledTimes(1);
  expect(analyzeStftInHost).not.toHaveBeenCalled();
  const zoomMsg = jest
    .mocked(h.webview.postMessage)
    .mock.calls.map(
      (c) =>
        (c as unknown[])[0] as {
          type?: string;
          data?: Record<string, unknown>;
        },
    )
    .find((m) => m?.data?.["requestId"] === "req-zoom");
  expect((zoomMsg?.data?.["wire"] as { dbValues: ArrayBuffer }).dbValues).toBe(
    missBuf,
  );
});

test("starts parallel Rust file STFT precompute even when stale globalState carries fftBackend 0", async () => {
  jest.mocked(isRustStftAvailable).mockReturnValue(true);
  jest.mocked(precomputeFileStftInHost).mockResolvedValueOnce(null);
  const h = createHarness(undefined, { analyzeDefault: { fftBackend: 0 } });
  await h.open();
  expect(precomputeFileStftInHost).toHaveBeenCalledTimes(1);
  const inlineCfg = parseInlineConfig(h.webview.html);
  expect(inlineCfg["precomputedStftAvailable"]).toBe(true);
  expect(inlineCfg["rustEngineAvailable"]).toBe(true);
});
