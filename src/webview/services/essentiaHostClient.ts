import { isPageRpcAbortError, PageRpcClient } from "./pageRpcClient";
import { StftWorkerClient } from "./stftWorkerClient";
import {
  WebviewMessageType,
  ExtMessageType,
  type StftSettingsWireMessage,
} from "../../message";
import {
  stftWireToSpectrogram,
  type StftSettingsWire,
  type StftSpectrogramWire,
} from "../../shared/stftEssentiaCompute";

export interface EssentiaHostClientOptions {
  stftWorkerUri?: string;
  essentiaWasmUri?: string;
  hostAvailable?: boolean;
  timeoutMs?: number;
  createWorkerClient?: () => StftWorkerClient;
}

function stftCacheKey(
  ch: number,
  sampleRate: number,
  dataLength: number,
  settings: StftSettingsWire,
  sourceId: number,
): string {
  return JSON.stringify({
    ch,
    sourceId,
    sampleRate,
    dataLength,
    windowSize: settings.windowSize,
    windowType: settings.windowType,
    hopSize: settings.hopSize,
    minTime: settings.minTime,
    maxTime: settings.maxTime,
  });
}

/**
 * Webview client for Essentia STFT with dual-mode scheduling:
 * Extension Host first (when available), with automatic CSP-safe browser worker
 * fallback on host unavailability/failure, or direct browser worker execution
 * when no Node host exists (e.g., VS Code Web or standalone browser).
 */
export default class EssentiaHostClient {
  private _requestIds = new Set<string>();
  private _workers = new Set<StftWorkerClient>();
  private _cache = new Map<string, number[][]>();
  private _disposed = false;

  constructor(
    private _rpc: PageRpcClient | null,
    private _options: EssentiaHostClientOptions = {},
  ) {}

  public dispose(): void {
    this._disposed = true;
    this._cache.clear();
    for (const id of this._requestIds) {
      this._rpc?.cancel(id);
    }
    this._requestIds.clear();
    for (const worker of this._workers) {
      worker.dispose();
    }
    this._workers.clear();
  }

  public getCached(
    ch: number,
    sampleRate: number,
    dataLength: number,
    settings: StftSettingsWire,
    sourceId = 0,
  ): number[][] | undefined {
    return this._cache.get(
      stftCacheKey(ch, sampleRate, dataLength, settings, sourceId),
    );
  }

  private _isInactive(signal?: AbortSignal): boolean {
    return (
      this._disposed ||
      Boolean(this._rpc?.isDisposed) ||
      Boolean(signal?.aborted)
    );
  }

  private _cacheSpectrogram(
    cacheKey: string,
    wire: StftSpectrogramWire,
  ): number[][] {
    const spectrogram = stftWireToSpectrogram(wire);
    this._cache.set(cacheKey, spectrogram);
    if (this._cache.size > 4) {
      this._cache.delete(this._cache.keys().next().value);
    }
    return spectrogram;
  }

  private async _runWorker(
    channelData: Float32Array,
    sampleRate: number,
    settings: StftSettingsWire,
    cacheKey: string,
    signal?: AbortSignal,
  ): Promise<number[][] | null> {
    if (this._isInactive(signal)) {
      return null;
    }
    const worker = this._options.createWorkerClient
      ? this._options.createWorkerClient()
      : new StftWorkerClient();
    this._workers.add(worker);
    try {
      const wire = await worker.analyze(
        channelData,
        sampleRate,
        settings,
        {
          stftWorkerUri: this._options.stftWorkerUri,
          essentiaWasmUri: this._options.essentiaWasmUri,
        },
        {
          signal,
          timeoutMs: this._options.timeoutMs,
        },
      );
      if (this._isInactive(signal)) {
        return null;
      }
      return this._cacheSpectrogram(cacheKey, wire);
    } catch (error) {
      if (this._isInactive(signal)) {
        return null;
      }
      throw error;
    } finally {
      worker.dispose();
      this._workers.delete(worker);
    }
  }

  public async requestStft(
    ch: number,
    channelData: Float32Array,
    sampleRate: number,
    settings: StftSettingsWire,
    sourceId = 0,
    signal?: AbortSignal,
  ): Promise<number[][] | null> {
    if (this._isInactive(signal)) {
      return null;
    }
    const cacheKey = stftCacheKey(
      ch,
      sampleRate,
      channelData.length,
      settings,
      sourceId,
    );
    const cached = this._cache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const canUseHost =
      this._rpc !== null && this._options.hostAvailable !== false;
    const hasWorkerResources = Boolean(
      this._options.stftWorkerUri && this._options.essentiaWasmUri,
    );

    if (!canUseHost) {
      if (!hasWorkerResources) {
        return null;
      }
      return this._runWorker(
        channelData,
        sampleRate,
        settings,
        cacheKey,
        signal,
      );
    }

    const samples = channelData.buffer.slice(
      channelData.byteOffset,
      channelData.byteOffset + channelData.byteLength,
    );
    const rpc = this._rpc;
    let requestId = "";
    const onSignalAbort = () => {
      if (requestId) {
        rpc.cancel(requestId);
      }
    };
    signal?.addEventListener("abort", onSignalAbort, { once: true });

    try {
      const value = await rpc.request(
        ExtMessageType.STFT_RESULT,
        (id) => {
          requestId = id;
          this._requestIds.add(id);
          return {
            type: WebviewMessageType.ANALYZE_STFT,
            data: {
              requestId: id,
              cacheKey,
              channel: ch,
              samples,
              sampleRate,
              settings: settings as StftSettingsWireMessage,
            },
          };
        },
        this._options.timeoutMs ?? 10 * 60 * 1000,
        () => rpc.postCancellation(requestId),
      );
      if (this._isInactive(signal)) {
        return null;
      }
      if (value) {
        return this._cacheSpectrogram(cacheKey, value as StftSpectrogramWire);
      }
      if (hasWorkerResources) {
        console.warn(
          "[essentiaHostClient] Host STFT unavailable; falling back to browser worker",
        );
        return this._runWorker(
          channelData,
          sampleRate,
          settings,
          cacheKey,
          signal,
        );
      }
      return null;
    } catch (error) {
      if (this._isInactive(signal)) {
        return null;
      }
      if (isPageRpcAbortError(error)) {
        throw error;
      }
      if (hasWorkerResources) {
        console.warn(
          "[essentiaHostClient] Host STFT unavailable; falling back to browser worker",
          error,
        );
        return this._runWorker(
          channelData,
          sampleRate,
          settings,
          cacheKey,
          signal,
        );
      }
      throw error;
    } finally {
      signal?.removeEventListener("abort", onSignalAbort);
      if (requestId) {
        this._requestIds.delete(requestId);
      }
    }
  }
}

export type { StftSettingsWire };
