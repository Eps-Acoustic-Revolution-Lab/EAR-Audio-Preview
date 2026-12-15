import { PageRpcClient } from "./pageRpcClient";
import EssentiaHostClient from "./essentiaHostClient";
import type { StftWorkerClient } from "./stftWorkerClient";
import {
  ExtMessageType,
  WebviewMessageType,
  WebviewAnalyzeStftMessageData,
} from "../../message";

const settings = {
  windowSize: 8,
  windowType: "hann",
  hopSize: 4,
  minTime: 0,
  maxTime: 1,
  minFrequency: 0,
  maxFrequency: 4,
};
function respond(
  rpc: PageRpcClient,
  data: WebviewAnalyzeStftMessageData,
  value: number,
) {
  rpc.handleResponse({
    type: ExtMessageType.STFT_RESULT,
    data: {
      requestId: data.requestId,
      payload: {
        frameCount: 1,
        binCount: 1,
        dbValues: new Float32Array([value]).buffer,
      },
    },
  });
}

test("new audio client cannot reuse another audio's same-size cached spectrum", async () => {
  const post = jest.fn();
  const rpc = new PageRpcClient(post);
  const first = new EssentiaHostClient(rpc);
  const pending = first.requestStft(0, new Float32Array(8), 8, settings);
  respond(rpc, post.mock.calls[0][0].data, -10);
  await pending;
  const next = new EssentiaHostClient(rpc);
  expect(next.getCached(0, 8, 8, settings)).toBeUndefined();
  const updated = next.requestStft(0, new Float32Array(8).fill(1), 8, settings);
  expect(post).toHaveBeenCalledTimes(2);
  respond(rpc, post.mock.calls[1][0].data, -20);
  expect(await updated).toEqual([[-20]]);
});

test("disposing settles pending work and ignores late replies without poisoning new audio", async () => {
  const post = jest.fn();
  const rpc = new PageRpcClient(post);
  const first = new EssentiaHostClient(rpc);
  const pending = first.requestStft(0, new Float32Array(8), 8, settings);
  const oldRequest = post.mock.calls[0][0].data;
  first.dispose();
  expect(await pending).toBeNull();
  const next = new EssentiaHostClient(rpc);
  respond(rpc, oldRequest, -99);
  expect(next.getCached(0, 8, 8, settings)).toBeUndefined();
  expect(first.getCached(0, 8, 8, settings)).toBeUndefined();
  expect(
    await first.requestStft(0, new Float32Array(8), 8, settings),
  ).toBeNull();
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[1][0]).toEqual({
    type: WebviewMessageType.CANCEL_ANALYSIS,
    data: { requestId: oldRequest.requestId },
  });
});

test("derived M/S audio does not share the L/R spectrum cache", async () => {
  const post = jest.fn();
  const rpc = new PageRpcClient(post);
  const client = new EssentiaHostClient(rpc);
  const pending = client.requestStft(0, new Float32Array(8), 8, settings, 1);
  respond(rpc, post.mock.calls[0][0].data, -10);
  await pending;
  expect(client.getCached(0, 8, 8, settings, 1)).toEqual([[-10]]);
  expect(client.getCached(0, 8, 8, settings, 2)).toBeUndefined();
  client.dispose();
});

describe("dual-mode STFT scheduling", () => {
  const resources = {
    stftWorkerUri: "stft-worker.js",
    essentiaWasmUri: "essentia.wasm",
  };

  function mockWorkerFactory(
    impl?: (
      channelData: Float32Array,
      sampleRate: number,
      wireSettings: typeof settings,
      workerResources: unknown,
      options: { signal?: AbortSignal },
    ) => Promise<{
      frameCount: number;
      binCount: number;
      dbValues: ArrayBuffer;
    }>,
  ) {
    const analyze = jest.fn(
      impl ??
        (async () => ({
          frameCount: 1,
          binCount: 1,
          dbValues: new Float32Array([-33]).buffer,
        })),
    );
    const dispose = jest.fn();
    const createWorkerClient = jest.fn(
      () =>
        ({
          analyze,
          dispose,
        }) as unknown as StftWorkerClient,
    );
    return { analyze, dispose, createWorkerClient };
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("host-first success does not invoke the browser worker", async () => {
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const worker = mockWorkerFactory();
    const client = new EssentiaHostClient(rpc, {
      ...resources,
      hostAvailable: true,
      createWorkerClient: worker.createWorkerClient,
    });

    const pending = client.requestStft(0, new Float32Array(8), 8, settings);
    respond(rpc, post.mock.calls[0][0].data, -12);
    await expect(pending).resolves.toEqual([[-12]]);
    expect(worker.createWorkerClient).not.toHaveBeenCalled();
    client.dispose();
  });

  test("falls back to browser worker when host returns null wire", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const worker = mockWorkerFactory();
    const client = new EssentiaHostClient(rpc, {
      ...resources,
      hostAvailable: true,
      createWorkerClient: worker.createWorkerClient,
    });

    const pending = client.requestStft(0, new Float32Array(8), 8, settings);
    const request = post.mock.calls[0][0].data as WebviewAnalyzeStftMessageData;
    rpc.handleResponse({
      type: ExtMessageType.STFT_RESULT,
      data: { requestId: request.requestId, payload: undefined },
    });

    await expect(pending).resolves.toEqual([[-33]]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(worker.analyze).toHaveBeenCalledTimes(1);
    expect(client.getCached(0, 8, 8, settings)).toEqual([[-33]]);
    client.dispose();
  });

  test("falls back to browser worker when host rejects with a non-cancellation error", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const worker = mockWorkerFactory();
    const client = new EssentiaHostClient(rpc, {
      ...resources,
      hostAvailable: true,
      createWorkerClient: worker.createWorkerClient,
    });

    const pending = client.requestStft(0, new Float32Array(8), 8, settings);
    const request = post.mock.calls[0][0].data as WebviewAnalyzeStftMessageData;
    rpc.handleResponse({
      type: ExtMessageType.STFT_RESULT,
      data: { requestId: request.requestId, error: "node essentia failed" },
    });

    await expect(pending).resolves.toEqual([[-33]]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(worker.analyze).toHaveBeenCalledTimes(1);
    client.dispose();
  });

  test("rethrows host error when worker resources are absent", async () => {
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const client = new EssentiaHostClient(rpc, { hostAvailable: true });

    const pending = client.requestStft(0, new Float32Array(8), 8, settings);
    const request = post.mock.calls[0][0].data as WebviewAnalyzeStftMessageData;
    rpc.handleResponse({
      type: ExtMessageType.STFT_RESULT,
      data: { requestId: request.requestId, error: "host failed" },
    });

    await expect(pending).rejects.toThrow("host failed");
    client.dispose();
  });

  test("direct worker mode skips host RPC when hostAvailable is false or rpc is null", async () => {
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const worker = mockWorkerFactory();
    const webClient = new EssentiaHostClient(rpc, {
      ...resources,
      hostAvailable: false,
      createWorkerClient: worker.createWorkerClient,
    });

    await expect(
      webClient.requestStft(0, new Float32Array(8), 8, settings),
    ).resolves.toEqual([[-33]]);
    expect(post).not.toHaveBeenCalled();
    expect(worker.analyze).toHaveBeenCalledTimes(1);
    // Subsequent call uses cache without spawning another worker.
    await expect(
      webClient.requestStft(0, new Float32Array(8), 8, settings),
    ).resolves.toEqual([[-33]]);
    expect(worker.analyze).toHaveBeenCalledTimes(1);
    webClient.dispose();

    const standaloneClient = new EssentiaHostClient(null, {
      ...resources,
      createWorkerClient: worker.createWorkerClient,
    });
    await expect(
      standaloneClient.requestStft(0, new Float32Array(8), 8, settings),
    ).resolves.toEqual([[-33]]);
    standaloneClient.dispose();

    const unconfiguredClient = new EssentiaHostClient(null, {});
    await expect(
      unconfiguredClient.requestStft(0, new Float32Array(8), 8, settings),
    ).resolves.toBeNull();
    unconfiguredClient.dispose();
  });

  test("never falls back to worker on signal abort, PageRpcClient dispose, or explicit RPC cancellation", async () => {
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const worker = mockWorkerFactory();
    const client = new EssentiaHostClient(rpc, {
      ...resources,
      hostAvailable: true,
      createWorkerClient: worker.createWorkerClient,
    });

    // Mid-flight AbortSignal cancels host RPC and returns null without worker fallback.
    const abortController = new AbortController();
    const abortedCall = client.requestStft(
      0,
      new Float32Array(8),
      8,
      settings,
      0,
      abortController.signal,
    );
    abortController.abort();
    await expect(abortedCall).resolves.toBeNull();
    expect(worker.createWorkerClient).not.toHaveBeenCalled();

    // Pre-aborted signal returns null immediately.
    await expect(
      client.requestStft(
        0,
        new Float32Array(8),
        8,
        settings,
        0,
        abortController.signal,
      ),
    ).resolves.toBeNull();
    expect(post).toHaveBeenCalledTimes(2); // 1 ANALYZE_STFT + 1 CANCEL_ANALYSIS

    // Explicit external rpc.cancel() rethrows cancellation without worker fallback.
    const externalCancelCall = client.requestStft(
      0,
      new Float32Array(8),
      8,
      settings,
    );
    const reqId = (post.mock.calls[2][0].data as WebviewAnalyzeStftMessageData)
      .requestId;
    rpc.cancel(reqId);
    await expect(externalCancelCall).rejects.toThrow(/cancelled/);
    expect(worker.createWorkerClient).not.toHaveBeenCalled();

    // Disposing PageRpcClient BEFORE EssentiaHostClient returns null without worker fallback.
    const rpcDisposedCall = client.requestStft(
      0,
      new Float32Array(8),
      8,
      settings,
    );
    rpc.dispose();
    await expect(rpcDisposedCall).resolves.toBeNull();
    expect(worker.createWorkerClient).not.toHaveBeenCalled();
    client.dispose();
  });

  test("disposing EssentiaHostClient during fallback worker execution disposes active workers", async () => {
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    let rejectWorker!: (err: Error) => void;
    const worker = mockWorkerFactory(
      () =>
        new Promise((_, reject) => {
          rejectWorker = reject;
        }),
    );
    const client = new EssentiaHostClient(rpc, {
      ...resources,
      hostAvailable: false,
      createWorkerClient: worker.createWorkerClient,
    });

    const pending = client.requestStft(0, new Float32Array(8), 8, settings);
    await Promise.resolve();
    client.dispose();
    expect(worker.dispose).toHaveBeenCalledTimes(1);
    rejectWorker(new Error("STFT analysis cancelled or timed out"));
    await expect(pending).resolves.toBeNull();
  });

  test("requestStftFlat and getCachedFlat preserve the Float32Array buffer without number[][] conversion", async () => {
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const client = new EssentiaHostClient(rpc);
    const pending = client.requestStftFlat(0, new Float32Array(8), 8, settings);
    const req = post.mock.calls[0][0].data as WebviewAnalyzeStftMessageData;
    const dbValues = new Float32Array([-12, -24, -36, -48]).buffer;
    rpc.handleResponse({
      type: ExtMessageType.STFT_RESULT,
      data: {
        requestId: req.requestId,
        payload: { frameCount: 2, binCount: 2, dbValues },
      },
    });
    const flat = await pending;
    expect(flat).not.toBeNull();
    expect(flat.frameCount).toBe(2);
    expect(flat.binCount).toBe(2);
    expect(flat.data.buffer).toBe(dbValues);
    expect(client.getCachedFlat(0, 8, 8, settings)).toBe(flat);
    expect(client.getCached(0, 8, 8, settings)).toEqual([
      [-12, -24],
      [-36, -48],
    ]);
    client.dispose();
  });

  test("omits PCM samples when precomputedStftAvailable is true and falls back to PCM on miss or derived source", async () => {
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const client = new EssentiaHostClient(rpc, {
      hostAvailable: true,
      precomputedStftAvailable: true,
    });

    const p1 = client.requestStftFlat(
      0,
      new Float32Array(8),
      48000,
      settings,
      1,
    );
    const req1 = post.mock.calls[0][0].data as WebviewAnalyzeStftMessageData;
    expect(req1.usePrecomputed).toBe(true);
    expect(req1.samples).toBeUndefined();
    const dbValues = new Float32Array([-10, -20]).buffer;
    rpc.handleResponse({
      type: ExtMessageType.STFT_RESULT,
      data: {
        requestId: req1.requestId,
        payload: { frameCount: 1, binCount: 2, dbValues },
      },
    });
    const flat1 = await p1;
    expect(flat1?.data.buffer).toBe(dbValues);

    const p2 = client.requestStftFlat(
      1,
      new Float32Array(8),
      48000,
      settings,
      2,
    );
    const req2a = post.mock.calls[1][0].data as WebviewAnalyzeStftMessageData;
    expect(req2a.samples).toBeUndefined();
    rpc.handleResponse({
      type: ExtMessageType.STFT_RESULT,
      data: { requestId: req2a.requestId, payload: undefined },
    });
    await Promise.resolve();
    await Promise.resolve();
    const req2b = post.mock.calls[2][0].data as WebviewAnalyzeStftMessageData;
    expect(req2b.samples).toBeDefined();
    expect(req2b.samples?.byteLength).toBe(32);
    rpc.handleResponse({
      type: ExtMessageType.STFT_RESULT,
      data: {
        requestId: req2b.requestId,
        payload: { frameCount: 1, binCount: 2, dbValues },
      },
    });
    expect((await p2)?.data.buffer).toBe(dbValues);

    const p3 = client.requestStftFlat(
      0,
      new Float32Array(8),
      48000,
      settings,
      3,
      undefined,
      { isDerived: true },
    );
    const req3 = post.mock.calls[3][0].data as WebviewAnalyzeStftMessageData;
    expect(req3.usePrecomputed).toBe(false);
    expect(req3.samples?.byteLength).toBe(32);
    rpc.handleResponse({
      type: ExtMessageType.STFT_RESULT,
      data: {
        requestId: req3.requestId,
        payload: { frameCount: 1, binCount: 2, dbValues },
      },
    });
    expect((await p3)?.data.buffer).toBe(dbValues);
    client.dispose();
  });
});
