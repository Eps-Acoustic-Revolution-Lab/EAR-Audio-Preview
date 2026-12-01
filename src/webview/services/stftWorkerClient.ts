import type {
  StftAnalysisProgress,
  StftSettingsWire,
  StftSpectrogramWire,
} from "../../shared/stftEssentiaCompute";

export interface StftWorkerResources {
  stftWorkerUri?: string;
  essentiaWasmUri?: string;
}

export interface StftWorkerAnalyzeOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: StftAnalysisProgress;
}

const defaultTimeoutMs = 10 * 60 * 1000;
const fetchTimeoutMs = 120 * 1000;

const workerSourceCache = new Map<string, Promise<string>>();
const wasmBinaryCache = new Map<string, Promise<ArrayBuffer>>();

export function clearStftWorkerCache(): void {
  workerSourceCache.clear();
  wasmBinaryCache.clear();
}

function fetchWorkerSource(uri: string): Promise<string> {
  const cached = workerSourceCache.get(uri);
  if (cached) {
    return cached;
  }
  const controller =
    typeof AbortController !== "undefined" ? new AbortController() : undefined;
  const fetchTimer = controller
    ? setTimeout(() => controller.abort(), fetchTimeoutMs)
    : undefined;
  const promise = fetch(
    uri,
    controller ? { signal: controller.signal } : undefined,
  )
    .then(async (response) => {
      if (!response.ok) {
        throw new Error(`Cannot load STFT worker: ${response.status}`);
      }
      return response.text();
    })
    .catch((error) => {
      if (workerSourceCache.get(uri) === promise) {
        workerSourceCache.delete(uri);
      }
      throw error;
    })
    .finally(() => {
      if (fetchTimer !== undefined) {
        clearTimeout(fetchTimer);
      }
    });
  workerSourceCache.set(uri, promise);
  return promise;
}

function fetchWasmBinary(uri: string): Promise<ArrayBuffer> {
  const cached = wasmBinaryCache.get(uri);
  if (cached) {
    return cached;
  }
  const controller =
    typeof AbortController !== "undefined" ? new AbortController() : undefined;
  const fetchTimer = controller
    ? setTimeout(() => controller.abort(), fetchTimeoutMs)
    : undefined;
  const promise = fetch(
    uri,
    controller ? { signal: controller.signal } : undefined,
  )
    .then(async (response) => {
      if (!response.ok) {
        throw new Error(`Cannot load analysis WASM: ${response.status}`);
      }
      return response.arrayBuffer();
    })
    .catch((error) => {
      if (wasmBinaryCache.get(uri) === promise) {
        wasmBinaryCache.delete(uri);
      }
      throw error;
    })
    .finally(() => {
      if (fetchTimer !== undefined) {
        clearTimeout(fetchTimer);
      }
    });
  wasmBinaryCache.set(uri, promise);
  return promise;
}

function raceWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new Error("STFT analysis cancelled or timed out"));
  }
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(new Error("STFT analysis cancelled or timed out"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
}

/**
 * Browser Web Worker client for CSP-safe Essentia STFT computation.
 * Caches worker source and WASM binary per URI without leaking per-request abort
 * signals into shared fetches, and copies buffers before transferring ownership.
 */
export class StftWorkerClient {
  private _disposed = false;
  private _abort = new AbortController();
  private _cancels = new Set<() => void>();

  public dispose(): void {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    this._abort.abort();
    for (const cancel of [...this._cancels]) {
      cancel();
    }
    this._cancels.clear();
  }

  public async analyze(
    channelData: Float32Array,
    sampleRate: number,
    settings: StftSettingsWire,
    resources: StftWorkerResources,
    options: StftWorkerAnalyzeOptions = {},
  ): Promise<StftSpectrogramWire> {
    if (this._disposed || options.signal?.aborted) {
      throw new Error("STFT analysis cancelled or timed out");
    }
    const { stftWorkerUri, essentiaWasmUri } = resources;
    if (!stftWorkerUri || !essentiaWasmUri) {
      throw new Error("Missing STFT worker or WASM resource URI");
    }

    const localAbort = new AbortController();
    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
    const onClientAbort = () => localAbort.abort();
    const onExternalAbort = () => localAbort.abort();
    this._abort.signal.addEventListener("abort", onClientAbort, { once: true });
    options.signal?.addEventListener("abort", onExternalAbort, { once: true });

    const cancelDuringFetch = () => localAbort.abort();
    this._cancels.add(cancelDuringFetch);
    const timer = setTimeout(() => localAbort.abort(), timeoutMs);

    try {
      const [source, wasmBinary] = await raceWithSignal(
        Promise.all([
          fetchWorkerSource(stftWorkerUri),
          fetchWasmBinary(essentiaWasmUri),
        ]),
        localAbort.signal,
      );

      if (this._disposed || localAbort.signal.aborted) {
        throw new Error("STFT analysis cancelled or timed out");
      }

      const url = URL.createObjectURL(
        new Blob([source], { type: "text/javascript" }),
      );
      let worker: Worker;
      try {
        worker = new Worker(url);
      } catch (error) {
        URL.revokeObjectURL(url);
        throw error;
      }

      return await new Promise<StftSpectrogramWire>((resolve, reject) => {
        let settled = false;
        let onWorkerAbort = () => {};
        const finish = (wire?: StftSpectrogramWire, error?: Error) => {
          if (settled) {
            return;
          }
          settled = true;
          localAbort.signal.removeEventListener("abort", onWorkerAbort);
          this._cancels.delete(onWorkerAbort);
          worker.terminate();
          URL.revokeObjectURL(url);
          if (error) {
            reject(error);
          } else if (wire) {
            resolve(wire);
          } else {
            reject(new Error("Invalid STFT worker reply"));
          }
        };

        onWorkerAbort = () => {
          finish(undefined, new Error("STFT analysis cancelled or timed out"));
        };

        if (this._disposed || localAbort.signal.aborted) {
          onWorkerAbort();
          return;
        }

        localAbort.signal.addEventListener("abort", onWorkerAbort, {
          once: true,
        });
        this._cancels.add(onWorkerAbort);

        worker.onerror = () => {
          finish(undefined, new Error("STFT analysis worker failed"));
        };
        worker.onmessageerror = () => {
          finish(undefined, new Error("Invalid STFT worker reply"));
        };
        worker.onmessage = (event: MessageEvent) => {
          const reply = event.data as {
            kind?: string;
            percent?: number;
            wire?: StftSpectrogramWire;
            error?: string;
          };
          if (reply?.kind === "progress") {
            if (typeof reply.percent === "number") {
              options.onProgress?.(reply.percent);
            }
          } else if (reply?.kind === "result" && reply.wire) {
            finish(reply.wire);
          } else {
            finish(
              undefined,
              new Error(reply?.error || "Invalid STFT worker reply"),
            );
          }
        };

        try {
          const samplesCopy = channelData.slice();
          const wasmCopy = wasmBinary.slice(0);
          worker.postMessage(
            {
              samples: samplesCopy.buffer,
              sampleRate,
              settings,
              wasmBinary: wasmCopy,
            },
            [samplesCopy.buffer, wasmCopy],
          );
        } catch (error) {
          finish(
            undefined,
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      });
    } finally {
      clearTimeout(timer);
      this._cancels.delete(cancelDuringFetch);
      this._abort.signal.removeEventListener("abort", onClientAbort);
      options.signal?.removeEventListener("abort", onExternalAbort);
    }
  }
}
