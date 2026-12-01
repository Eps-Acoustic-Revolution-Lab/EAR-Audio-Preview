import {
  clearStftWorkerCache,
  StftWorkerClient,
  type StftWorkerResources,
} from "./stftWorkerClient";
import type { StftSettingsWire } from "../../shared/stftEssentiaCompute";

const resources: StftWorkerResources = {
  stftWorkerUri: "stft-worker.js",
  essentiaWasmUri: "essentia-runtime.wasm",
};

const settings: StftSettingsWire = {
  windowSize: 8,
  windowType: "hann",
  hopSize: 4,
  minTime: 0,
  maxTime: 1,
  minFrequency: 0,
  maxFrequency: 4,
};

interface MockWorkerInstance {
  terminate: jest.Mock;
  postMessage: jest.Mock;
  onmessage?: (event: { data: unknown }) => void;
  onerror?: () => void;
  onmessageerror?: () => void;
}

describe("StftWorkerClient", () => {
  let wasmBytes: ArrayBuffer;
  let workers: MockWorkerInstance[];

  beforeEach(() => {
    clearStftWorkerCache();
    workers = [];
    wasmBytes = new Uint8Array([1, 2, 3, 4]).buffer;

    global.Worker = jest.fn(() => {
      const instance: MockWorkerInstance = {
        terminate: jest.fn(),
        postMessage: jest.fn(),
      };
      workers.push(instance);
      return instance;
    }) as unknown as typeof Worker;

    global.fetch = jest.fn(async (uri: string) =>
      uri === resources.stftWorkerUri
        ? { ok: true, text: async () => "worker source" }
        : { ok: true, arrayBuffer: async () => wasmBytes },
    ) as unknown as typeof fetch;

    URL.createObjectURL = jest.fn(() => "blob:stft-worker");
    URL.revokeObjectURL = jest.fn();
  });

  afterEach(() => {
    jest.useRealTimers();
    clearStftWorkerCache();
  });

  async function flushMicrotasks(): Promise<void> {
    for (let i = 0; i < 12; i++) {
      await Promise.resolve();
    }
  }

  it("transfers non-detaching buffer copies, caches resources, and forwards progress", async () => {
    const backing = new Float32Array([0, 0.25, 0.5, 0.75, 1]);
    const channelView = backing.subarray(1, 5);
    const progress = jest.fn();
    const client = new StftWorkerClient();

    const first = client.analyze(channelView, 48000, settings, resources, {
      onProgress: progress,
    });
    await flushMicrotasks();

    expect(workers).toHaveLength(1);
    const [payload, transfer] = workers[0].postMessage.mock.calls[0] as [
      {
        samples: ArrayBuffer;
        wasmBinary: ArrayBuffer;
        sampleRate: number;
        settings: StftSettingsWire;
      },
      ArrayBuffer[],
    ];

    expect(payload.samples).not.toBe(channelView.buffer);
    expect(Array.from(new Float32Array(payload.samples))).toEqual([
      0.25, 0.5, 0.75, 1,
    ]);
    expect(payload.wasmBinary).not.toBe(wasmBytes);
    expect(Array.from(new Uint8Array(payload.wasmBinary))).toEqual([
      1, 2, 3, 4,
    ]);
    expect(transfer).toEqual([payload.samples, payload.wasmBinary]);

    workers[0].onmessage?.({ data: { kind: "progress", percent: 50 } });
    expect(progress).toHaveBeenCalledWith(50);

    const dbValues = new Float32Array([-12]).buffer;
    workers[0].onmessage?.({
      data: {
        kind: "result",
        wire: { frameCount: 1, binCount: 1, dbValues },
      },
    });

    await expect(first).resolves.toEqual({
      frameCount: 1,
      binCount: 1,
      dbValues,
    });
    expect(workers[0].terminate).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:stft-worker");
    // Original audio view and cached WASM binary remain uncorrupted.
    expect(Array.from(channelView)).toEqual([0.25, 0.5, 0.75, 1]);
    expect(new Uint8Array(wasmBytes)).toEqual(new Uint8Array([1, 2, 3, 4]));

    // Second analyze call reuses cached worker source & WASM binary without new fetches.
    const secondClient = new StftWorkerClient();
    const second = secondClient.analyze(
      channelView,
      48000,
      settings,
      resources,
    );
    await flushMicrotasks();
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(workers).toHaveLength(2);
    workers[1].onmessage?.({
      data: {
        kind: "result",
        wire: {
          frameCount: 1,
          binCount: 1,
          dbValues: new Float32Array([-6]).buffer,
        },
      },
    });
    await expect(second).resolves.toMatchObject({ frameCount: 1, binCount: 1 });
  });

  it("evicts cached fetch promises on rejection so later calls retry", async () => {
    (global.fetch as jest.Mock).mockImplementationOnce(async () => ({
      ok: false,
      status: 503,
    }));

    const client = new StftWorkerClient();
    await expect(
      client.analyze(new Float32Array(4), 48000, settings, resources),
    ).rejects.toThrow("Cannot load STFT worker: 503");
    expect(global.Worker).not.toHaveBeenCalled();

    const retry = client.analyze(
      new Float32Array(4),
      48000,
      settings,
      resources,
    );
    await flushMicrotasks();
    expect(workers).toHaveLength(1);
    workers[0].onmessage?.({
      data: {
        kind: "result",
        wire: {
          frameCount: 1,
          binCount: 1,
          dbValues: new Float32Array([-3]).buffer,
        },
      },
    });
    await expect(retry).resolves.toMatchObject({ frameCount: 1, binCount: 1 });
  });

  it("isolates shared fetches when one channel aborts before fetch resolves", async () => {
    let resolveWasm!: (value: ArrayBuffer) => void;
    (global.fetch as jest.Mock).mockImplementation(async (uri: string) =>
      uri === resources.stftWorkerUri
        ? { ok: true, text: async () => "worker source" }
        : {
            ok: true,
            arrayBuffer: () =>
              new Promise<ArrayBuffer>((resolve) => {
                resolveWasm = resolve;
              }),
          },
    );

    const ch0Abort = new AbortController();
    const ch1Abort = new AbortController();
    const client = new StftWorkerClient();

    const ch0 = client.analyze(
      new Float32Array(4),
      48000,
      settings,
      resources,
      {
        signal: ch0Abort.signal,
      },
    );
    const ch1 = client.analyze(
      new Float32Array(4),
      48000,
      settings,
      resources,
      {
        signal: ch1Abort.signal,
      },
    );
    await flushMicrotasks();

    ch0Abort.abort();
    await expect(ch0).rejects.toThrow("cancelled");
    // Shared fetch must not have received per-caller AbortSignal.
    for (const call of (global.fetch as jest.Mock).mock.calls) {
      const init = call[1] as { signal?: AbortSignal } | undefined;
      expect(init?.signal).not.toBe(ch0Abort.signal);
      expect(init?.signal?.aborted).toBe(false);
    }

    resolveWasm(wasmBytes);
    await flushMicrotasks();
    expect(workers).toHaveLength(1);
    const dbValues = new Float32Array([-9]).buffer;
    workers[0].onmessage?.({
      data: { kind: "result", wire: { frameCount: 1, binCount: 1, dbValues } },
    });
    await expect(ch1).resolves.toEqual({
      frameCount: 1,
      binCount: 1,
      dbValues,
    });
  });

  it("rejects immediately when signal is already aborted without fetching or spawning", async () => {
    const controller = new AbortController();
    controller.abort();
    const client = new StftWorkerClient();
    await expect(
      client.analyze(new Float32Array(4), 48000, settings, resources, {
        signal: controller.signal,
      }),
    ).rejects.toThrow("cancelled");
    expect(global.fetch).not.toHaveBeenCalled();
    expect(global.Worker).not.toHaveBeenCalled();
  });

  it("terminates worker and revokes blob URL on AbortSignal, timeout, and dispose", async () => {
    const controller = new AbortController();
    const clientA = new StftWorkerClient();
    const abortedRun = clientA.analyze(
      new Float32Array(4),
      48000,
      settings,
      resources,
      { signal: controller.signal },
    );
    await flushMicrotasks();
    controller.abort();
    await expect(abortedRun).rejects.toThrow("cancelled");
    expect(workers[0].terminate).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);

    const clientB = new StftWorkerClient();
    const disposedRun = clientB.analyze(
      new Float32Array(4),
      48000,
      settings,
      resources,
    );
    await flushMicrotasks();
    clientB.dispose();
    await expect(disposedRun).rejects.toThrow("cancelled");
    expect(workers[1].terminate).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);

    jest.useFakeTimers();
    const clientC = new StftWorkerClient();
    const timedOutRun = clientC.analyze(
      new Float32Array(4),
      48000,
      settings,
      resources,
      { timeoutMs: 250 },
    );
    await flushMicrotasks();
    jest.advanceTimersByTime(250);
    await expect(timedOutRun).rejects.toThrow("timed out");
    expect(workers[2].terminate).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(3);
  });

  it("cleans up on worker errors and message errors", async () => {
    const client = new StftWorkerClient();
    const first = client.analyze(
      new Float32Array(4),
      48000,
      settings,
      resources,
    );
    await flushMicrotasks();
    workers[0].onerror?.();
    await expect(first).rejects.toThrow("worker failed");
    expect(workers[0].terminate).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);

    const second = client.analyze(
      new Float32Array(4),
      48000,
      settings,
      resources,
    );
    await flushMicrotasks();
    workers[1].onmessageerror?.();
    await expect(second).rejects.toThrow("Invalid STFT worker reply");
    expect(workers[1].terminate).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  });
});
