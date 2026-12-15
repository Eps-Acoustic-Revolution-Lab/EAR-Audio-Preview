/** @jest-environment node */
/* eslint-disable @typescript-eslint/naming-convention -- Mock properties match the VS Code API. */
import * as vscode from "vscode";
import { AudioPreviewEditorProvider } from "./audioPreviewEditor";
import { fetchAutoEqEntriesInHost } from "./extensionHost/autoEqHost";
import { analyzeStftInHost } from "./extensionHost/stftHost";
import { analyzeSequenceFeaturesInHost } from "./extensionHost/sequenceFeatureHost";
import { pickEqPresetFileInHost } from "./extensionHost/eqPresetHost";
import {
  ExtMessage,
  WebviewMessage,
  WebviewMessageType,
  ExtMessageType,
} from "./message";
jest.mock(
  "vscode",
  () => ({
    EventEmitter: class {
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
    Uri: {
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
      getConfiguration: () => ({ get: () => undefined }),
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
jest.mock("./extensionHost/autoEqHost", () => ({
  fetchAutoEqEntriesInHost: jest.fn(),
}));
jest.mock("./extensionHost/sequenceFeatureHost", () => ({
  analyzeSequenceFeaturesInHost: jest.fn(),
}));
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
jest.mock("./extensionHost/eqPresetHost", () => ({
  pickEqPresetFileInHost: jest.fn(),
}));

function deferred<T>() {
  let resolve: (value: T) => void;
  let reject: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function harness(resource?: vscode.Uri) {
  const uri =
    resource ??
    ({
      scheme: "file",
      authority: "",
      path: "/workspace/test.wav",
      fsPath: "/workspace/test.wav",
      toString: () => "file:///workspace/test.wav",
    } as vscode.Uri);
  const provider = new AudioPreviewEditorProvider({
    extensionUri: uri,
    globalState: { get: () => undefined },
  } as unknown as vscode.ExtensionContext);
  let closed = false;
  let receive: (message: WebviewMessage) => Promise<void>;
  const closedHandlers: Array<() => void> = [];
  const cancelHandlers: Array<() => void> = [];
  const listener = { dispose: jest.fn() };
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
    .mockResolvedValue(new Uint8Array([1]));
  const webview = {
    options: {},
    html: "",
    cspSource: "test:",
    postMessage: jest.fn(() => Promise.resolve(true)),
    asWebviewUri: jest.fn((value) => {
      if (closed) {
        throw new Error("Webview is disposed");
      }
      return value;
    }),
    onDidReceiveMessage: jest.fn((callback) => {
      receive = callback;
      return listener;
    }),
  };
  const panel = {
    get webview() {
      if (closed) {
        throw new Error("Webview is disposed");
      }
      return webview;
    },
    onDidDispose: (handler: () => void) => {
      closedHandlers.push(handler);
      return { dispose: jest.fn() };
    },
  } as unknown as vscode.WebviewPanel;
  const token = {
    isCancellationRequested: false,
    onCancellationRequested: (handler: () => void) => {
      cancelHandlers.push(handler);
      return { dispose: jest.fn() };
    },
  } as unknown as vscode.CancellationToken;
  return {
    provider,
    uri,
    panel,
    token,
    webview,
    listener,
    watcher,
    change: () => watcher.onDidChange.mock.calls[0][0](),
    receive: (message: WebviewMessage) => receive(message),
    close: () => {
      closed = true;
      closedHandlers.slice().forEach((h) => h());
    },
    cancel: () => cancelHandlers.slice().forEach((h) => h()),
    async open() {
      const document = await provider.openCustomDocument(uri, {}, token);
      await provider.resolveCustomEditor(document, panel, token);
      return document;
    },
  };
}
const request: WebviewMessage = {
  type: WebviewMessageType.AUTOEQ_REQUEST,
  data: { requestId: "old", endpoint: "entries" },
};
beforeEach(() => jest.resetAllMocks());

test.each(["stft", "sequence", "preset"])(
  "late %s analysis/picker completion is dropped after close",
  async (kind) => {
    const h = harness();
    await h.open();
    const pending = deferred<never>();
    let message: WebviewMessage;
    if (kind === "stft") {
      jest.mocked(analyzeStftInHost).mockReturnValueOnce(pending.promise);
      message = {
        type: WebviewMessageType.ANALYZE_STFT,
        data: {
          requestId: "old",
          cacheKey: "old",
          channel: 0,
          samples: new Float32Array(8).buffer,
          sampleRate: 48000,
          settings: {
            windowSize: 8,
            windowType: "hann",
            hopSize: 4,
            minTime: 0,
            maxTime: 1,
            minFrequency: 0,
            maxFrequency: 24000,
          },
        },
      };
    } else if (kind === "sequence") {
      jest
        .mocked(analyzeSequenceFeaturesInHost)
        .mockReturnValueOnce(pending.promise);
      message = {
        type: WebviewMessageType.ANALYZE_SEQUENCE_FEATURES,
        data: {
          requestId: "old",
          samples: new Float32Array(8).buffer,
          sampleRate: 48000,
          hopSec: 0.02,
        },
      };
    } else {
      jest.mocked(pickEqPresetFileInHost).mockReturnValueOnce(pending.promise);
      message = {
        type: WebviewMessageType.EQ_PRESET_OP,
        data: { requestId: "old", op: "import" },
      };
    }
    const receiving = h.receive(message);
    await Promise.resolve();
    h.close();
    pending.reject(new Error("late failure"));
    await receiving;
    expect(h.webview.postMessage).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  },
);

test("already cancelled editors do not initialize a webview or receive messages", async () => {
  const h = harness();
  Object.assign(h.token, { isCancellationRequested: true });
  await h.open();
  expect(h.webview.html).toBe("");
  expect(h.webview.onDidReceiveMessage).not.toHaveBeenCalled();
});

test("active synchronous transport failures are reported", async () => {
  const h = harness();
  await h.open();
  h.webview.postMessage.mockImplementationOnce(() => {
    throw new Error("transport failed");
  });
  await h.receive({
    type: WebviewMessageType.DATA,
    data: { start: 0, end: 1 },
  });
  expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
    "transport failed",
  );
});

test.each([
  ["Uint8Array", () => new Uint8Array([10, 20, 30, 40, 50])],
  ["Node Buffer", () => Buffer.from([10, 20, 30, 40, 50])],
])(
  "DATA slices %s into an exact-length standalone ArrayBuffer",
  async (_kind, makeBytes) => {
    const h = harness();
    jest
      .mocked(vscode.workspace.fs.readFile)
      .mockResolvedValueOnce(makeBytes());
    await h.open();
    await h.receive({
      type: WebviewMessageType.DATA,
      data: { start: 1, end: 4 },
    });
    const sent = (h.webview.postMessage.mock.calls[0] as unknown[])[0] as {
      type: ExtMessageType;
      data: {
        samples: ArrayBuffer;
        start: number;
        end: number;
        wholeLength: number;
      };
    };
    expect(sent.type).toBe(ExtMessageType.DATA);
    expect(sent.data.samples).toBeInstanceOf(ArrayBuffer);
    expect(sent.data.samples.byteLength).toBe(3);
    expect(Array.from(new Uint8Array(sent.data.samples))).toEqual([20, 30, 40]);
    expect(sent.data.wholeLength).toBe(5);
  },
);

test.each(["success", "failure"])(
  "late AutoEq %s after close is dropped and cannot reach a reopened panel",
  async (result) => {
    const h = harness();
    await h.open();
    const pending = deferred<unknown>();
    jest.mocked(fetchAutoEqEntriesInHost).mockReturnValueOnce(pending.promise);
    const receiving = h.receive(request);
    h.close();
    const next = harness();
    await next.open();
    if (result === "success") {
      pending.resolve({ entries: [] });
    } else {
      pending.reject(new Error("network timeout"));
    }
    await receiving;
    expect(h.webview.postMessage).not.toHaveBeenCalled();
    expect(next.webview.postMessage).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    expect(h.listener.dispose).toHaveBeenCalledTimes(1);
  },
);

test("closing during CONFIG loading avoids disposed URI access", async () => {
  const h = harness();
  await h.open();
  jest
    .mocked(vscode.workspace.getWorkspaceFolder)
    .mockReturnValue({ uri: h.uri } as vscode.WorkspaceFolder);
  const read = deferred<Uint8Array>();
  jest.mocked(vscode.workspace.fs.readFile).mockReturnValueOnce(read.promise);
  const receiving = h.receive({ type: WebviewMessageType.CONFIG });
  h.close();
  read.resolve(new Uint8Array());
  await receiving;
  expect(h.webview.postMessage).not.toHaveBeenCalled();
  expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
});

test("CONFIG publishes the packaged local Omnitone URI and no network fallback", async () => {
  const h = harness();
  await h.open();
  await h.receive({ type: WebviewMessageType.CONFIG });
  const message = jest
    .mocked(h.webview.postMessage)
    .mock.calls.map((call) => (call as unknown[])[0] as { type?: string })
    .find((arg) => arg?.type === "CONFIG");
  expect(message).toBeDefined();
  const config = (message as { data: Record<string, unknown> }).data;
  // The URI is the asWebviewUri of the vendored file inside the extension root.
  expect(config.omnitoneUri).toBe(
    "file:///workspace/test.wav/third-party/omnitone/omnitone.min.js",
  );
  // Same packaging roots as the other runtime assets that ship beside it.
  expect(config.loudnessWorkletUri).toBe(
    "file:///workspace/test.wav/dist/loudness.worklet.js",
  );
  expect(config.stftWorkerUri).toBe(
    "file:///workspace/test.wav/dist/stftWorker.js",
  );
  expect(config.stftHostAvailable).toBe(true);
  expect(String(config.omnitoneUri)).not.toMatch(/^https?:/);
  // It rides the existing CONFIG payload: no new host message type exists.
  expect(Object.keys(WebviewMessageType)).not.toContain("OMNITONE");
  expect(Object.keys(ExtMessageType)).not.toContain("OMNITONE");
});

test("CONFIG marks stftHostAvailable false when process.versions.node is absent", async () => {
  const originalVersions = process.versions;
  Object.defineProperty(process, "versions", {
    value: undefined,
    configurable: true,
  });
  try {
    const h = harness();
    await h.open();
    await h.receive({ type: WebviewMessageType.CONFIG });
    const message = jest
      .mocked(h.webview.postMessage)
      .mock.calls.map((call) => (call as unknown[])[0] as { type?: string })
      .find((arg) => arg?.type === "CONFIG");
    const config = (message as { data: Record<string, unknown> }).data;
    expect(config.stftWorkerUri).toBe(
      "file:///workspace/test.wav/dist/stftWorker.js",
    );
    expect(config.stftHostAvailable).toBe(false);
  } finally {
    Object.defineProperty(process, "versions", {
      value: originalVersions,
      configurable: true,
    });
  }
});

test("cancellation drops pending replies and disposes listeners", async () => {
  const h = harness();
  await h.open();
  const pending = deferred<unknown>();
  jest.mocked(fetchAutoEqEntriesInHost).mockReturnValueOnce(pending.promise);
  const receiving = h.receive(request);
  h.cancel();
  pending.resolve({ entries: [] });
  await receiving;
  expect(h.webview.postMessage).not.toHaveBeenCalled();
  expect(h.listener.dispose).toHaveBeenCalledTimes(1);
});

test("active request failures still return a structured error", async () => {
  const h = harness();
  await h.open();
  jest
    .mocked(fetchAutoEqEntriesInHost)
    .mockRejectedValueOnce(new Error("network timeout"));
  await h.receive(request);
  expect(h.webview.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      data: { requestId: "old", endpoint: "entries", error: "network timeout" },
    }),
  );
});

test.each([false, true])(
  "postMessage rejection respects panel lifetime (closed=%s)",
  async (close) => {
    const h = harness();
    await h.open();
    const send = deferred<boolean>();
    h.webview.postMessage.mockReturnValueOnce(send.promise);
    await h.receive({
      type: WebviewMessageType.DATA,
      data: { start: 0, end: 1 },
    });
    if (close) {
      h.close();
    }
    send.reject(new Error("transport failed"));
    await new Promise((resolve) => setImmediate(resolve));
    if (close) {
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    } else {
      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        "transport failed",
      );
    }
  },
);

test("document disposal releases its file watcher once", async () => {
  const h = harness();
  const document = await h.open();
  document.dispose();
  document.dispose();
  expect(h.watcher.dispose).toHaveBeenCalledTimes(1);
});

test("out-of-order file changes publish only the newest document snapshot", async () => {
  const h = harness({
    scheme: "memfs",
    authority: "workspace",
    path: "/workspace/test.wav",
    fsPath: "/workspace/test.wav",
    toString: () => "memfs://workspace/test.wav",
  } as vscode.Uri);
  const document = await h.open();
  const older = deferred<Uint8Array>();
  const newer = deferred<Uint8Array>();
  jest
    .mocked(vscode.workspace.fs.readFile)
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(newer.promise);
  const first = h.change();
  const second = h.change();
  newer.resolve(new Uint8Array([3]));
  await second;
  expect(document.documentData).toEqual(new Uint8Array([3]));
  older.resolve(new Uint8Array([2]));
  await first;
  expect(document.documentData).toEqual(new Uint8Array([3]));
  expect(h.webview.postMessage).toHaveBeenCalledTimes(1);
  expect(h.webview.postMessage).toHaveBeenCalledWith({ type: "RELOAD" });
});

test("a failed latest reload retains the committed snapshot and settles watcher callbacks", async () => {
  const h = harness({
    scheme: "memfs",
    authority: "workspace",
    path: "/workspace/test.wav",
    fsPath: "/workspace/test.wav",
    toString: () => "memfs://workspace/test.wav",
  } as vscode.Uri);
  const document = await h.open();
  const older = deferred<Uint8Array>();
  const newer = deferred<Uint8Array>();
  jest
    .mocked(vscode.workspace.fs.readFile)
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(newer.promise);
  const first = h.change();
  const second = h.change();
  newer.reject(new Error("Latest file read failed"));
  await expect(second).resolves.toBeUndefined();
  older.resolve(new Uint8Array([2]));
  await first;
  expect(document.documentData).toEqual(new Uint8Array([1]));
  expect(h.webview.postMessage).not.toHaveBeenCalled();
  expect(vscode.window.showErrorMessage).toHaveBeenCalledTimes(1);
  expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
    "Latest file read failed",
  );
  jest
    .mocked(vscode.workspace.fs.readFile)
    .mockResolvedValueOnce(new Uint8Array([4]));
  await h.change();
  expect(document.documentData).toEqual(new Uint8Array([4]));
  expect(h.webview.postMessage).toHaveBeenCalledTimes(1);
  expect(vscode.window.showErrorMessage).toHaveBeenCalledTimes(1);
});

test("a superseded reload failure cannot report an error after the latest commit", async () => {
  const h = harness({
    scheme: "memfs",
    authority: "workspace",
    path: "/workspace/test.wav",
    fsPath: "/workspace/test.wav",
    toString: () => "memfs://workspace/test.wav",
  } as vscode.Uri);
  const document = await h.open();
  const older = deferred<Uint8Array>();
  const newer = deferred<Uint8Array>();
  jest
    .mocked(vscode.workspace.fs.readFile)
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(newer.promise);
  const first = h.change();
  const second = h.change();
  newer.resolve(new Uint8Array([3]));
  await second;
  older.reject(new Error("Superseded file read failed"));
  await expect(first).resolves.toBeUndefined();
  expect(document.documentData).toEqual(new Uint8Array([3]));
  expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  expect(h.webview.postMessage).toHaveBeenCalledTimes(1);
});

test.each(["success", "failure"])(
  "a reload %s after document disposal cannot commit or notify",
  async (result) => {
    const h = harness({
      scheme: "memfs",
      authority: "workspace",
      path: "/workspace/test.wav",
      fsPath: "/workspace/test.wav",
      toString: () => "memfs://workspace/test.wav",
    } as vscode.Uri);
    const document = await h.open();
    const pending = deferred<Uint8Array>();
    jest
      .mocked(vscode.workspace.fs.readFile)
      .mockReturnValueOnce(pending.promise);
    const changing = h.change();
    document.dispose();
    if (result === "success") {
      pending.resolve(new Uint8Array([2]));
    } else {
      pending.reject(new Error("Disposed file read failed"));
    }
    await expect(changing).resolves.toBeUndefined();
    expect(document.documentData).toEqual(new Uint8Array([1]));
    expect(h.webview.postMessage).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    const readCount = jest.mocked(vscode.workspace.fs.readFile).mock.calls
      .length;
    await expect(document.reload()).resolves.toBe(false);
    expect(vscode.workspace.fs.readFile).toHaveBeenCalledTimes(readCount);
  },
);

test("reload reports whether its snapshot was committed", async () => {
  const h = harness({
    scheme: "memfs",
    authority: "workspace",
    path: "/workspace/test.wav",
    fsPath: "/workspace/test.wav",
    toString: () => "memfs://workspace/test.wav",
  } as vscode.Uri);
  const document = await h.open();
  const older = deferred<Uint8Array>();
  const newer = deferred<Uint8Array>();
  jest
    .mocked(vscode.workspace.fs.readFile)
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(newer.promise);
  const first = document.reload();
  const second = document.reload();
  newer.resolve(new Uint8Array([3]));
  await expect(second).resolves.toBe(true);
  older.resolve(new Uint8Array([2]));
  await expect(first).resolves.toBe(false);
});

test.each([
  ["file", ""],
  ["memfs", "workspace"],
])(
  "source-directory export preserves %s URI identity",
  async (scheme, authority) => {
    const pathname = "/audio/source.wav";
    const resource = {
      scheme,
      authority,
      path: pathname,
      fsPath: pathname,
      toString: () => `${scheme}://${authority}${pathname}`,
    } as vscode.Uri;
    const h = harness(resource);
    await h.open();
    await h.receive({
      type: WebviewMessageType.WRITE_WAV,
      data: {
        requestId: "src-export",
        samples: new Uint8Array([1, 2]).buffer,
        filename: "export.wav",
        destination: "source_dir",
      },
    });
    const [target, bytes] = jest.mocked(vscode.workspace.fs.writeFile).mock
      .calls[0];
    expect(target.scheme).toBe(scheme);
    expect(target.authority).toBe(authority);
    expect(target.path).toBe("/audio/export.wav");
    expect(bytes).toEqual(new Uint8Array([1, 2]));
  },
);

describe("WRITE_WAV result contract", () => {
  const request = (requestId: string): WebviewMessage => ({
    type: WebviewMessageType.WRITE_WAV,
    data: {
      requestId,
      samples: new Uint8Array([1, 2, 3, 4]).buffer,
      filename: "export.wav",
      destination: "source_dir",
    },
  });

  const results = (h: ReturnType<typeof harness>) =>
    jest
      .mocked(h.webview.postMessage)
      .mock.calls.map((call) => (call as unknown[])[0] as ExtMessage)
      .filter((message) => message.type === ExtMessageType.WRITE_WAV_RESULT);

  test("a written file replies with its path and the request id", async () => {
    const h = harness();
    await h.open();

    await h.receive(request("export-1"));

    expect(results(h)).toEqual([
      {
        type: ExtMessageType.WRITE_WAV_RESULT,
        data: {
          requestId: "export-1",
          payload: { path: "/workspace/export.wav" },
        },
      },
    ]);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      "Success! Wav file written to: /workspace/export.wav",
    );
  });

  test("a missing workspace folder replies with an error and writes nothing", async () => {
    const h = harness();
    await h.open();
    jest.mocked(vscode.workspace.getWorkspaceFolder).mockReturnValue(undefined);

    await h.receive({
      type: WebviewMessageType.WRITE_WAV,
      data: {
        requestId: "export-2",
        samples: new Uint8Array([1, 2, 3, 4]).buffer,
        filename: "export.wav",
        destination: "workspace_root",
      },
    });

    expect(vscode.workspace.fs.writeFile).not.toHaveBeenCalled();
    expect(results(h)).toEqual([
      {
        type: ExtMessageType.WRITE_WAV_RESULT,
        data: {
          requestId: "export-2",
          payload: undefined,
          error: "No workspace folder available for export.",
        },
      },
    ]);
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
  });

  test("a failed host write replies with the failure instead of success", async () => {
    const h = harness();
    await h.open();
    jest
      .mocked(vscode.workspace.fs.writeFile)
      .mockRejectedValueOnce(new Error("EACCES: permission denied"));

    await h.receive(request("export-3"));

    expect(results(h)).toEqual([
      {
        type: ExtMessageType.WRITE_WAV_RESULT,
        data: {
          requestId: "export-3",
          payload: undefined,
          error: "EACCES: permission denied",
        },
      },
    ]);
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      "Export failed: EACCES: permission denied",
    );
  });

  test("each request id is answered once and replies stay correlated", async () => {
    const h = harness();
    await h.open();
    jest
      .mocked(vscode.workspace.fs.writeFile)
      .mockRejectedValueOnce(new Error("disk full"));

    await h.receive(request("export-a"));
    await h.receive(request("export-b"));

    expect(
      results(h).map(
        (message) => (message as { data: { requestId: string } }).data,
      ),
    ).toEqual([
      {
        requestId: "export-a",
        payload: undefined,
        error: "disk full",
      },
      {
        requestId: "export-b",
        payload: { path: "/workspace/export.wav" },
        error: undefined,
      },
    ]);
  });

  test("a reply after close is dropped", async () => {
    const h = harness();
    await h.open();
    const pending = deferred<void>();
    jest
      .mocked(vscode.workspace.fs.writeFile)
      .mockReturnValueOnce(pending.promise as Promise<void>);
    const receiving = h.receive(request("export-late"));
    h.close();
    pending.resolve();
    await receiving;

    expect(results(h)).toEqual([]);
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
  });

  test("a destination resolution failure is one authoritative error result", async () => {
    const h = harness();
    await h.open();
    jest
      .mocked(vscode.workspace.getWorkspaceFolder)
      .mockImplementationOnce(() => {
        throw new Error("workspace index unavailable");
      });

    await h.receive({
      type: WebviewMessageType.WRITE_WAV,
      data: {
        requestId: "export-uri",
        samples: new Uint8Array([1]).buffer,
        filename: "export.wav",
        destination: "workspace_root",
      },
    });

    expect(vscode.workspace.fs.writeFile).not.toHaveBeenCalled();
    expect(results(h)).toEqual([
      {
        type: ExtMessageType.WRITE_WAV_RESULT,
        data: {
          requestId: "export-uri",
          payload: undefined,
          error: "workspace index unavailable",
        },
      },
    ]);
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
  });

  test("a write failure after close replies to nobody and notifies nobody", async () => {
    const h = harness();
    await h.open();
    const pending = deferred<void>();
    jest
      .mocked(vscode.workspace.fs.writeFile)
      .mockReturnValueOnce(pending.promise as Promise<void>);
    const receiving = h.receive(request("export-doomed"));
    h.close();
    pending.reject(new Error("EIO: i/o error"));
    await receiving;

    expect(results(h)).toEqual([]);
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
  });
});

test("analysis cancellation reaches running computation and skips queued requests", async () => {
  const h = harness();
  await h.open();
  const pending = deferred<null>();
  jest
    .mocked(analyzeSequenceFeaturesInHost)
    .mockReturnValueOnce(pending.promise);
  const message = (requestId: string): WebviewMessage => ({
    type: WebviewMessageType.ANALYZE_SEQUENCE_FEATURES,
    data: {
      requestId,
      samples: new Float32Array(8).buffer,
      sampleRate: 48000,
      hopSec: 0.02,
    },
  });
  const first = h.receive(message("running"));
  const second = h.receive(message("queued"));
  await Promise.resolve();
  const shouldCancel = jest.mocked(analyzeSequenceFeaturesInHost).mock
    .calls[0][4]!;
  expect(shouldCancel()).toBe(false);
  await h.receive({
    type: WebviewMessageType.CANCEL_ANALYSIS,
    data: { requestId: "queued" },
  });
  await second;
  expect(analyzeSequenceFeaturesInHost).toHaveBeenCalledTimes(1);
  await h.receive({
    type: WebviewMessageType.CANCEL_ANALYSIS,
    data: { requestId: "running" },
  });
  expect(shouldCancel()).toBe(true);
  pending.resolve(null);
  await first;
  expect(h.webview.postMessage).not.toHaveBeenCalled();
  h.close();
});

test.each(["reload", "document disposal"])(
  "%s cancels in-flight analysis",
  async (reason) => {
    const h = harness();
    const document = await h.open();
    const gate = deferred<null>();
    jest
      .mocked(analyzeSequenceFeaturesInHost)
      .mockReturnValueOnce(gate.promise);
    const receiving = h.receive({
      type: WebviewMessageType.ANALYZE_SEQUENCE_FEATURES,
      data: {
        requestId: "old",
        samples: new Float32Array(8).buffer,
        sampleRate: 48000,
        hopSec: 0.02,
      },
    });
    await Promise.resolve();
    const shouldCancel = jest.mocked(analyzeSequenceFeaturesInHost).mock
      .calls[0][4]!;
    if (reason === "reload") {
      jest
        .mocked(vscode.workspace.fs.readFile)
        .mockResolvedValueOnce(new Uint8Array([1]));
      await h.change();
    } else {
      document.dispose();
    }
    expect(shouldCancel()).toBe(true);
    h.webview.postMessage.mockClear();
    gate.resolve(null);
    await receiving;
    expect(h.webview.postMessage).not.toHaveBeenCalled();
    h.close();
  },
);
