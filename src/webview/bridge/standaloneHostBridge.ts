import type { AnalyzeDefault, Config, PlayerDefault } from "../../config";
import { Disposable, type DisposableLike } from "../../dispose";
import {
  ExtMessageType,
  WebviewMessageType,
  type AutoEqRequestEndpoint,
  type ExtMessage,
  type WebviewMessage,
  type WriteWavDestination,
} from "../../message";
import { buildAutoEqEqualizePayload } from "../../shared/autoEqEqualizePayload";
import type {
  HeadphoneEqPersistedState,
  HeadphoneEqProfile,
} from "../../shared/headphoneEq";
import { sanitizePresetFileName } from "../../shared/parseEqPreset";
import type { HostBridge } from "./hostBridge";

export type StandaloneAudioSource =
  | { kind: "blob"; blob: Blob; fileName: string; fileExt?: string }
  | { kind: "bytes"; bytes: Uint8Array; fileName: string; fileExt?: string }
  | { kind: "url"; url: string; fileName?: string; fileExt?: string };

export interface StandaloneAssetUris {
  loudnessWorkletUri?: string;
  omnitoneUri?: string;
  sequenceWorkerUri?: string;
  stftWorkerUri?: string;
  essentiaWasmUri?: string;
}

export interface StandaloneHostBridgeOptions {
  source?: StandaloneAudioSource;
  assets?: StandaloneAssetUris;
  autoEqBaseUrl?: string;
  autoEqFetch?: typeof fetch;
  storage?: Storage;
  onWriteWav?: (req: {
    filename: string;
    samples: Uint8Array;
    destination: WriteWavDestination;
  }) => Promise<{ path: string } | void> | { path: string } | void;
  onPickPresetFile?: () => Promise<
    { content: string; fileName: string } | undefined
  >;
  onError?: (message: string) => void;
  onStatus?: (message: string) => void;
  autoAnalyze?: boolean;
  playerDefault?: Partial<PlayerDefault>;
  analyzeDefault?: Partial<AnalyzeDefault>;
}

interface StoredPresetRecord {
  fileName: string;
  displayName: string;
  profile: HeadphoneEqProfile;
}

interface UrlBufferCache {
  epoch: number;
  bytes: Uint8Array;
}

const ANALYZE_UI_CACHE_KEY = "earAudioPreview.standalone.analyzeUiCache.v1";
const ONBOARDING_SEEN_KEY = "earAudioPreview.standalone.onboardingSeen.v1";
const HEADPHONE_EQ_KEY = "earAudioPreview.standalone.headphoneEq.v1";
const EQ_PRESETS_FALLBACK_KEY = "earAudioPreview.standalone.eqPresets.v1";

const PRESET_DB_NAME = "earAudioPreviewStandalone";
const PRESET_DB_VERSION = 1;
const PRESET_STORE_NAME = "eqPresets";

const DEFAULT_AUTOEQ_BASE_URL = "https://autoeq.app";
const AUTOEQ_TIMEOUT_MS = 20_000;
const AUTOEQ_MAX_ERROR_BODY_CHARS = 300;
const AUTOEQ_MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const DEFAULT_FETCH_TIMEOUT_MS = 120_000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function normalizeBaseUrl(raw?: string): string {
  const trimmed = (raw ?? "").trim().replace(/\/+$/, "");
  return trimmed || DEFAULT_AUTOEQ_BASE_URL;
}

function extFromFileName(name: string): string {
  const clean = name.split(/[?#]/)[0] ?? name;
  const base = clean.split(/[/\\]/).pop() ?? clean;
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) {
    return "";
  }
  return base.slice(dot + 1).toLowerCase();
}

function fileNameFromUrl(url: string): string | undefined {
  try {
    const parsed = new URL(
      url,
      typeof window !== "undefined" ? window.location.href : "http://localhost",
    );
    const segment = parsed.pathname.split("/").filter(Boolean).pop();
    return segment ? decodeURIComponent(segment) : undefined;
  } catch {
    const clean = url.split(/[?#]/)[0] ?? url;
    const segment = clean.split("/").filter(Boolean).pop();
    return segment || undefined;
  }
}

function resolveSourceMeta(source?: StandaloneAudioSource): {
  fileName?: string;
  fileExt?: string;
} {
  if (!source) {
    return {};
  }
  if (source.kind === "url") {
    const fileName = source.fileName ?? fileNameFromUrl(source.url);
    const fileExt =
      source.fileExt ?? (fileName ? extFromFileName(fileName) : "");
    return { fileName, fileExt };
  }
  const fileName = source.fileName;
  const fileExt = source.fileExt ?? extFromFileName(fileName);
  return { fileName, fileExt };
}

function resolveBundledAssetUris(): StandaloneAssetUris {
  if (typeof document === "undefined" || !document.scripts) {
    return {};
  }
  const baseHref =
    typeof window !== "undefined" && window.location?.href
      ? window.location.href
      : undefined;
  for (const script of Array.from(document.scripts)) {
    const rawSrc = script.src || script.getAttribute("src") || "";
    if (!rawSrc) {
      continue;
    }
    try {
      const resolved = baseHref ? new URL(rawSrc, baseHref) : new URL(rawSrc);
      if (!/\/(audioPreview|comparison)\.js$/.test(resolved.pathname)) {
        continue;
      }
      return {
        loudnessWorkletUri: new URL("loudness.worklet.js", resolved).href,
        sequenceWorkerUri: new URL("sequenceWorker.js", resolved).href,
        stftWorkerUri: new URL("stftWorker.js", resolved).href,
        essentiaWasmUri: new URL("essentia-wasm.web.wasm", resolved).href,
        omnitoneUri: new URL(
          "../third-party/omnitone/omnitone.min.js",
          resolved,
        ).href,
      };
    } catch {
      // Ignore malformed script URLs and continue scanning.
    }
  }
  return {};
}

function safeGetLocalStorage(): Storage | undefined {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // SecurityError in restricted contexts.
  }
  return undefined;
}

async function readBlobArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") {
    return blob.arrayBuffer();
  }
  if (typeof Response !== "undefined") {
    return new Response(blob).arrayBuffer();
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error("Failed to read Blob slice as ArrayBuffer"));
      }
    };
    reader.onerror = () =>
      reject(reader.error ?? new Error("Failed to read Blob slice"));
    reader.readAsArrayBuffer(blob);
  });
}

function parseContentRangeTotal(header: string | null): number | null {
  if (!header) {
    return null;
  }
  const match = header.match(/bytes\s+\d+-\d+\/(\d+)/i);
  if (!match) {
    return null;
  }
  const total = Number(match[1]);
  return Number.isFinite(total) ? total : null;
}

async function readResponseTextCapped(
  res: Response,
  label: string,
): Promise<string> {
  if (!res.body || typeof res.body.getReader !== "function") {
    const text = await res.text();
    const byteLength =
      typeof TextEncoder !== "undefined"
        ? new TextEncoder().encode(text).byteLength
        : text.length * 2;
    if (byteLength > AUTOEQ_MAX_RESPONSE_BYTES) {
      throw new Error(
        `AutoEq ${label} response exceeded ${AUTOEQ_MAX_RESPONSE_BYTES} bytes`,
      );
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        received += value.byteLength;
        if (received > AUTOEQ_MAX_RESPONSE_BYTES) {
          void reader.cancel().catch(() => undefined);
          throw new Error(
            `AutoEq ${label} response exceeded ${AUTOEQ_MAX_RESPONSE_BYTES} bytes`,
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (typeof TextDecoder !== "undefined") {
    return new TextDecoder("utf-8").decode(merged);
  }
  let out = "";
  for (let i = 0; i < merged.length; i += 8192) {
    out += String.fromCharCode(...merged.subarray(i, i + 8192));
  }
  return out;
}

function pickPresetFileViaDom(): Promise<
  { content: string; fileName: string } | undefined
> {
  if (typeof document === "undefined" || !document.body) {
    return Promise.resolve(undefined);
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,.txt";
    input.style.display = "none";
    let settled = false;
    const finish = (value?: { content: string; fileName: string }) => {
      if (settled) {
        return;
      }
      settled = true;
      input.remove();
      resolve(value);
    };
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) {
        finish(undefined);
        return;
      }
      void file.text().then(
        (content) => finish({ content, fileName: file.name }),
        () => finish(undefined),
      );
    });
    input.addEventListener("cancel", () => finish(undefined));
    document.body.appendChild(input);
    input.click();
  });
}

export default class StandaloneHostBridge
  extends Disposable
  implements HostBridge
{
  private readonly _handlers = new Set<(message: ExtMessage) => void>();
  private readonly _storage: Storage | undefined;
  private _source: StandaloneAudioSource | undefined;
  private _sourceEpoch = 0;
  private _fetchAbort: AbortController | null = null;
  private _urlCache: UrlBufferCache | null = null;
  private _urlInFlight: { epoch: number; promise: Promise<Uint8Array> } | null =
    null;
  private _autoEqBaseUrl: string;
  private _state: unknown;

  constructor(private readonly _options: StandaloneHostBridgeOptions = {}) {
    super();
    this._source = _options.source;
    this._storage = _options.storage ?? safeGetLocalStorage();
    this._autoEqBaseUrl = normalizeBaseUrl(_options.autoEqBaseUrl);
  }

  public get autoEqBaseUrl(): string {
    return this._autoEqBaseUrl;
  }

  public setAutoEqBaseUrl(baseUrl: string): void {
    this._autoEqBaseUrl = normalizeBaseUrl(baseUrl);
  }

  public getState<T = unknown>(): T | undefined {
    return this._state as T | undefined;
  }

  public setState<T = unknown>(state: T): void {
    this._state = state;
  }

  public loadSource(source: StandaloneAudioSource): void {
    if (this._isDisposed) {
      return;
    }
    this._abortActiveFetch();
    this._urlCache = null;
    this._urlInFlight = null;
    this._sourceEpoch += 1;
    this._source = source;
    if (this._handlers.size > 0) {
      this._dispatch({ type: ExtMessageType.RELOAD });
    }
  }

  public onMessage(handler: (message: ExtMessage) => void): DisposableLike {
    if (this._isDisposed) {
      return { dispose() {} };
    }
    this._handlers.add(handler);
    let removed = false;
    return {
      dispose: () => {
        if (removed) {
          return;
        }
        removed = true;
        this._handlers.delete(handler);
      },
    };
  }

  public postMessage(message: WebviewMessage): void {
    if (this._isDisposed) {
      return;
    }
    switch (message.type) {
      case WebviewMessageType.CONFIG:
        queueMicrotask(() => {
          if (this._isDisposed) {
            return;
          }
          this._dispatch({
            type: ExtMessageType.CONFIG,
            data: this._buildConfig(),
          });
        });
        break;

      case WebviewMessageType.DATA:
        if (WebviewMessageType.isDATA(message)) {
          void this._handleDataRequest(message.data.start, message.data.end);
        }
        break;

      case WebviewMessageType.SAVE_ANALYZE_UI:
        if (WebviewMessageType.isSaveAnalyzeUi(message)) {
          this._safeStorageSet(
            ANALYZE_UI_CACHE_KEY,
            JSON.stringify(message.data),
          );
        }
        break;

      case WebviewMessageType.SAVE_ONBOARDING_SEEN:
        this._safeStorageSet(ONBOARDING_SEEN_KEY, "true");
        break;

      case WebviewMessageType.SAVE_EQ_SETTINGS:
        if (WebviewMessageType.isSaveEqSettings(message)) {
          this._safeStorageSet(HEADPHONE_EQ_KEY, JSON.stringify(message.data));
        }
        break;

      case WebviewMessageType.WRITE_EQ_PROFILE:
        if (WebviewMessageType.isWriteEqProfile(message)) {
          this._safeStorageSet(HEADPHONE_EQ_KEY, JSON.stringify(message.data));
          this._reportStatus("Headphone EQ profile saved to browser storage.");
        }
        break;

      case WebviewMessageType.WRITE_WAV:
        if (WebviewMessageType.isWriteWav(message)) {
          void this._handleWriteWav(message.data);
        }
        break;

      case WebviewMessageType.AUTOEQ_REQUEST:
        if (WebviewMessageType.isAutoEqRequest(message)) {
          void this._handleAutoEqRequest(message.data);
        }
        break;

      case WebviewMessageType.EQ_PRESET_OP:
        if (WebviewMessageType.isEqPresetOp(message)) {
          void this._handleEqPresetOp(message.data);
        }
        break;

      case WebviewMessageType.ANALYZE_STFT:
        if (WebviewMessageType.isAnalyzeStft(message)) {
          const { requestId, cacheKey } = message.data;
          queueMicrotask(() => {
            if (this._isDisposed) {
              return;
            }
            this._dispatch({
              type: ExtMessageType.STFT_RESULT,
              data: {
                requestId,
                cacheKey,
                error: "Extension host unavailable in standalone browser mode",
              },
            });
          });
        }
        break;

      case WebviewMessageType.ANALYZE_SEQUENCE_FEATURES:
        if (WebviewMessageType.isAnalyzeSequenceFeatures(message)) {
          const { requestId } = message.data;
          queueMicrotask(() => {
            if (this._isDisposed) {
              return;
            }
            this._dispatch({
              type: ExtMessageType.SEQUENCE_FEATURES,
              data: {
                requestId,
                error: "Extension host unavailable in standalone browser mode",
              },
            });
          });
        }
        break;

      case WebviewMessageType.ERROR:
        if (WebviewMessageType.isERROR(message)) {
          this._reportError(message.data.message);
        }
        break;

      case WebviewMessageType.CANCEL_ANALYSIS:
        break;
    }
  }

  public override dispose(): void {
    if (this._isDisposed) {
      return;
    }
    this._sourceEpoch += 1;
    this._abortActiveFetch();
    this._urlCache = null;
    this._urlInFlight = null;
    this._handlers.clear();
    super.dispose();
  }

  private _dispatch(message: ExtMessage): void {
    if (this._isDisposed) {
      return;
    }
    for (const handler of [...this._handlers]) {
      if (this._isDisposed) {
        break;
      }
      if (this._handlers.has(handler)) {
        handler(message);
      }
    }
  }

  private _abortActiveFetch(): void {
    if (this._fetchAbort) {
      this._fetchAbort.abort();
      this._fetchAbort = null;
    }
  }

  private _reportError(message: string): void {
    this._options.onError?.(message);
  }

  private _reportStatus(message: string): void {
    this._options.onStatus?.(message);
  }

  private _safeStorageGet(key: string): string | null {
    try {
      return this._storage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  private _safeStorageSet(key: string, value: string): void {
    try {
      this._storage?.setItem(key, value);
    } catch {
      // Ignore SecurityError / QuotaExceededError in restricted browser modes.
    }
  }

  private _readJsonFromStorage<T>(key: string): T | undefined {
    const raw = this._safeStorageGet(key);
    if (!raw) {
      return undefined;
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object") {
        return parsed as T;
      }
    } catch {
      // Ignore malformed stored JSON.
    }
    return undefined;
  }

  private _buildConfig(): Config {
    const autoAssets = resolveBundledAssetUris();
    const explicitAssets = this._options.assets ?? {};
    const cachedAnalyze =
      this._readJsonFromStorage<Record<string, unknown>>(ANALYZE_UI_CACHE_KEY);
    const analyzeDefault = {
      ...(this._options.analyzeDefault ?? {}),
      ...(cachedAnalyze ?? {}),
    } as AnalyzeDefault;
    const savedEq =
      this._readJsonFromStorage<HeadphoneEqPersistedState>(HEADPHONE_EQ_KEY);
    const headphoneEq: HeadphoneEqPersistedState = savedEq ?? {
      bypassed: true,
      profile: null,
    };
    const onboardingSeen = this._safeStorageGet(ONBOARDING_SEEN_KEY) === "true";
    const meta = resolveSourceMeta(this._source);

    return {
      autoAnalyze: this._options.autoAnalyze ?? false,
      playerDefault: (this._options.playerDefault ?? {}) as PlayerDefault,
      analyzeDefault,
      fileExt: meta.fileExt,
      fileName: meta.fileName,
      loudnessWorkletUri:
        explicitAssets.loudnessWorkletUri ?? autoAssets.loudnessWorkletUri,
      omnitoneUri: explicitAssets.omnitoneUri ?? autoAssets.omnitoneUri,
      sequenceWorkerUri:
        explicitAssets.sequenceWorkerUri ?? autoAssets.sequenceWorkerUri,
      stftWorkerUri: explicitAssets.stftWorkerUri ?? autoAssets.stftWorkerUri,
      stftHostAvailable: false,
      essentiaWasmUri:
        explicitAssets.essentiaWasmUri ?? autoAssets.essentiaWasmUri,
      onboardingSeen,
      headphoneEq,
    };
  }

  private async _handleDataRequest(start: number, end: number): Promise<void> {
    if (this._isDisposed) {
      return;
    }
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end < start
    ) {
      this._reportError(`Invalid audio byte range requested: ${start}..${end}`);
      return;
    }
    const source = this._source;
    const epoch = this._sourceEpoch;
    if (!source) {
      this._reportError("No audio source loaded");
      return;
    }

    try {
      if (source.kind === "blob") {
        const wholeLength = source.blob.size;
        const clampedEnd = Math.min(end, wholeLength);
        const clampedStart = Math.min(start, clampedEnd);
        const samples = await readBlobArrayBuffer(
          source.blob.slice(clampedStart, clampedEnd),
        );
        if (this._isDisposed || this._sourceEpoch !== epoch) {
          return;
        }
        this._dispatch({
          type: ExtMessageType.DATA,
          data: { samples, start: clampedStart, end: clampedEnd, wholeLength },
        });
        return;
      }

      if (source.kind === "bytes") {
        const wholeLength = source.bytes.byteLength;
        const clampedEnd = Math.min(end, wholeLength);
        const clampedStart = Math.min(start, clampedEnd);
        const samples = source.bytes.slice(clampedStart, clampedEnd).buffer;
        await Promise.resolve();
        if (this._isDisposed || this._sourceEpoch !== epoch) {
          return;
        }
        this._dispatch({
          type: ExtMessageType.DATA,
          data: { samples, start: clampedStart, end: clampedEnd, wholeLength },
        });
        return;
      }

      const chunk = await this._readUrlChunk(source.url, start, end, epoch);
      if (!chunk || this._isDisposed || this._sourceEpoch !== epoch) {
        return;
      }
      this._dispatch({
        type: ExtMessageType.DATA,
        data: chunk,
      });
    } catch (error) {
      if (
        this._isDisposed ||
        this._sourceEpoch !== epoch ||
        isAbortError(error)
      ) {
        return;
      }
      this._reportError(`Failed to load audio data: ${errorMessage(error)}`);
    }
  }

  private async _readUrlChunk(
    url: string,
    start: number,
    end: number,
    epoch: number,
  ): Promise<{
    samples: ArrayBuffer;
    start: number;
    end: number;
    wholeLength: number;
  } | null> {
    if (this._urlCache && this._urlCache.epoch === epoch) {
      const wholeLength = this._urlCache.bytes.byteLength;
      const clampedEnd = Math.min(end, wholeLength);
      const clampedStart = Math.min(start, clampedEnd);
      return {
        samples: this._urlCache.bytes.slice(clampedStart, clampedEnd).buffer,
        start: clampedStart,
        end: clampedEnd,
        wholeLength,
      };
    }

    if (this._urlInFlight && this._urlInFlight.epoch === epoch) {
      const bytes = await this._urlInFlight.promise;
      if (this._isDisposed || this._sourceEpoch !== epoch) {
        return null;
      }
      const wholeLength = bytes.byteLength;
      const clampedEnd = Math.min(end, wholeLength);
      const clampedStart = Math.min(start, clampedEnd);
      return {
        samples: bytes.slice(clampedStart, clampedEnd).buffer,
        start: clampedStart,
        end: clampedEnd,
        wholeLength,
      };
    }

    const fetchFn = globalThis.fetch?.bind(globalThis);
    if (typeof fetchFn !== "function") {
      throw new Error("fetch API is unavailable in this environment");
    }

    this._abortActiveFetch();
    const controller = new AbortController();
    this._fetchAbort = controller;
    const timer = setTimeout(
      () => controller.abort(),
      DEFAULT_FETCH_TIMEOUT_MS,
    );

    const loadFullOrPartial = async (): Promise<{
      wholeBytes?: Uint8Array;
      partial?: {
        samples: ArrayBuffer;
        start: number;
        end: number;
        wholeLength: number;
      };
    }> => {
      try {
        const res = await fetchFn(url, { signal: controller.signal });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} loading ${url}`);
        }
        const buf = await res.arrayBuffer();
        const bytes = new Uint8Array(buf);
        if (res.status === 206) {
          // Never cache a 206 partial response as the complete audio file.
          const total =
            parseContentRangeTotal(res.headers.get("content-range")) ??
            start + bytes.byteLength;
          const clampedEnd = Math.min(start + bytes.byteLength, total);
          return {
            partial: {
              samples: bytes.slice(0, Math.max(0, clampedEnd - start)).buffer,
              start,
              end: clampedEnd,
              wholeLength: total,
            },
          };
        }
        return { wholeBytes: bytes };
      } finally {
        clearTimeout(timer);
        if (this._fetchAbort === controller) {
          this._fetchAbort = null;
        }
      }
    };

    const requestPromise = loadFullOrPartial();
    const fullPromise = requestPromise.then((res) => {
      if (res.wholeBytes) {
        if (!this._isDisposed && this._sourceEpoch === epoch) {
          this._urlCache = { epoch, bytes: res.wholeBytes };
        }
        return res.wholeBytes;
      }
      throw new Error("PARTIAL_206_RESPONSE");
    });

    // Attach catch before storing so unhandled rejection never fires if cancelled.
    fullPromise.catch(() => undefined);
    this._urlInFlight = { epoch, promise: fullPromise };

    try {
      const result = await requestPromise;
      if (this._isDisposed || this._sourceEpoch !== epoch) {
        return null;
      }
      if (result.partial) {
        return result.partial;
      }
      const bytes = result.wholeBytes ?? new Uint8Array(0);
      this._urlCache = { epoch, bytes };
      const wholeLength = bytes.byteLength;
      const clampedEnd = Math.min(end, wholeLength);
      const clampedStart = Math.min(start, clampedEnd);
      return {
        samples: bytes.slice(clampedStart, clampedEnd).buffer,
        start: clampedStart,
        end: clampedEnd,
        wholeLength,
      };
    } finally {
      if (this._urlInFlight?.epoch === epoch) {
        this._urlInFlight = null;
      }
    }
  }

  private async _handleWriteWav(data: {
    requestId: string;
    filename: string;
    samples: ArrayBufferLike;
    destination?: WriteWavDestination;
  }): Promise<void> {
    const { requestId, filename, samples, destination } = data;
    const bytes = new Uint8Array(
      samples instanceof Uint8Array
        ? samples
        : new Uint8Array(samples as ArrayBuffer),
    );
    try {
      if (this._options.onWriteWav) {
        const result = await this._options.onWriteWav({
          filename,
          samples: bytes,
          destination: destination ?? "workspace_root",
        });
        if (this._isDisposed) {
          return;
        }
        const resolvedPath =
          (result && typeof result === "object" ? result.path : undefined) ??
          filename;
        this._reportStatus(`Exported ${resolvedPath}`);
        this._dispatch({
          type: ExtMessageType.WRITE_WAV_RESULT,
          data: {
            requestId,
            payload: { path: resolvedPath },
          },
        });
        return;
      }

      const blob = new Blob([bytes], { type: "audio/wav" });
      if (
        typeof URL !== "undefined" &&
        typeof URL.createObjectURL === "function" &&
        typeof document !== "undefined" &&
        document.body
      ) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        link.style.display = "none";
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => {
          if (typeof URL.revokeObjectURL === "function") {
            URL.revokeObjectURL(url);
          }
        }, 1000);
      }

      if (this._isDisposed) {
        return;
      }
      const downloadPath = `download:${filename}`;
      this._reportStatus(`Exported ${filename}`);
      this._dispatch({
        type: ExtMessageType.WRITE_WAV_RESULT,
        data: {
          requestId,
          payload: { path: downloadPath },
        },
      });
    } catch (error) {
      if (this._isDisposed) {
        return;
      }
      this._dispatch({
        type: ExtMessageType.WRITE_WAV_RESULT,
        data: {
          requestId,
          error: errorMessage(error),
        },
      });
    }
  }

  private async _handleAutoEqRequest(data: {
    requestId: string;
    endpoint: AutoEqRequestEndpoint;
    body?: {
      name: string;
      source: string;
      rig: string;
      target: string;
      fs: number;
    };
  }): Promise<void> {
    const { requestId, endpoint, body } = data;
    const baseUrl = this._autoEqBaseUrl;
    const fetchFn =
      this._options.autoEqFetch ?? globalThis.fetch?.bind(globalThis);
    if (typeof fetchFn !== "function") {
      this._dispatch({
        type: ExtMessageType.AUTOEQ_RESULT,
        data: {
          requestId,
          endpoint,
          error: "AutoEq fetch is unavailable in this browser environment",
        },
      });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AUTOEQ_TIMEOUT_MS);
    try {
      let url = `${baseUrl}/${endpoint}`;
      const headers: Record<string, string> = {};
      headers["Accept"] = "application/json";
      let method = "GET";
      let requestBody: string | undefined;

      if (endpoint === "equalize") {
        if (!body) {
          throw new Error("AutoEq equalize request missing body");
        }
        url = `${baseUrl}/equalize`;
        method = "POST";
        headers["Content-Type"] = "application/json";
        requestBody = JSON.stringify(buildAutoEqEqualizePayload(body));
      }

      const res = await fetchFn(url, {
        method,
        headers,
        body: requestBody,
        signal: controller.signal,
      });
      const text = await readResponseTextCapped(res, endpoint);
      if (!res.ok) {
        throw new Error(
          `AutoEq ${endpoint} failed: ${res.status}${
            text ? ` — ${text.slice(0, AUTOEQ_MAX_ERROR_BODY_CHARS)}` : ""
          }`,
        );
      }
      let payload: unknown;
      try {
        payload = JSON.parse(text) as unknown;
      } catch (parseError) {
        throw new Error(
          `AutoEq ${endpoint} returned invalid JSON: ${String(parseError)}`,
        );
      }
      if (this._isDisposed) {
        return;
      }
      this._dispatch({
        type: ExtMessageType.AUTOEQ_RESULT,
        data: { requestId, endpoint, payload },
      });
    } catch (error) {
      if (this._isDisposed) {
        return;
      }
      let message: string;
      if (controller.signal.aborted || isAbortError(error)) {
        message = `AutoEq ${endpoint} request failed: timed out after ${AUTOEQ_TIMEOUT_MS}ms`;
      } else if (error instanceof TypeError) {
        message = `AutoEq ${endpoint} network/CORS error against ${baseUrl}: ${error.message}. Configure an AutoEq proxy URL if CORS is blocked.`;
      } else {
        message = errorMessage(error);
      }
      this._dispatch({
        type: ExtMessageType.AUTOEQ_RESULT,
        data: { requestId, endpoint, error: message },
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private async _handleEqPresetOp(data: {
    requestId: string;
    op: "import" | "list" | "read" | "write_library";
    payload?: unknown;
  }): Promise<void> {
    const { requestId, op, payload } = data;
    try {
      let result: unknown;
      switch (op) {
        case "import":
          result = this._options.onPickPresetFile
            ? await this._options.onPickPresetFile()
            : await pickPresetFileViaDom();
          break;

        case "list": {
          const records = await this._readAllPresetRecords();
          const presets = records
            .map((r) => ({
              fileName: r.fileName,
              displayName: r.displayName,
            }))
            .sort((a, b) =>
              a.displayName.localeCompare(b.displayName, undefined, {
                sensitivity: "base",
              }),
            );
          result = { presets, hasWorkspace: true };
          break;
        }

        case "read": {
          const fileName = (payload as { fileName?: string } | undefined)
            ?.fileName;
          if (!fileName) {
            throw new Error("Missing preset file name");
          }
          const records = await this._readAllPresetRecords();
          const hit = records.find((r) => r.fileName === fileName);
          if (!hit?.profile?.filters) {
            throw new Error(`Preset not found: ${fileName}`);
          }
          result = structuredClone(hit.profile);
          break;
        }

        case "write_library": {
          const profile = (
            payload as { profile?: HeadphoneEqProfile } | undefined
          )?.profile;
          if (!profile?.filters) {
            throw new Error("Missing preset profile");
          }
          const existing = await this._readAllPresetRecords();
          const used = new Set(existing.map((r) => r.fileName));
          const base = sanitizePresetFileName(profile.displayName);
          let fileName = base;
          let n = 2;
          while (used.has(fileName)) {
            const stem = base.replace(/\.json$/i, "");
            fileName = `${stem} (${n}).json`;
            n += 1;
          }
          const record: StoredPresetRecord = {
            fileName,
            displayName:
              profile.displayName || fileName.replace(/\.json$/i, ""),
            profile: structuredClone(profile),
          };
          await this._writePresetRecord(record);
          result = { fileName };
          break;
        }

        default:
          throw new Error(`Unknown EQ preset op: ${String(op)}`);
      }
      if (this._isDisposed) {
        return;
      }
      this._dispatch({
        type: ExtMessageType.EQ_PRESET_OP_RESULT,
        data: { requestId, payload: result },
      });
    } catch (error) {
      if (this._isDisposed) {
        return;
      }
      this._dispatch({
        type: ExtMessageType.EQ_PRESET_OP_RESULT,
        data: { requestId, error: errorMessage(error) },
      });
    }
  }

  private _openPresetDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === "undefined") {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      try {
        const req = indexedDB.open(PRESET_DB_NAME, PRESET_DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(PRESET_STORE_NAME)) {
            db.createObjectStore(PRESET_STORE_NAME, { keyPath: "fileName" });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  private _readFallbackPresetRecords(): StoredPresetRecord[] {
    const parsed = this._readJsonFromStorage<StoredPresetRecord[]>(
      EQ_PRESETS_FALLBACK_KEY,
    );
    return Array.isArray(parsed) ? parsed : [];
  }

  private _writeFallbackPresetRecords(records: StoredPresetRecord[]): void {
    this._safeStorageSet(EQ_PRESETS_FALLBACK_KEY, JSON.stringify(records));
  }

  private async _readAllPresetRecords(): Promise<StoredPresetRecord[]> {
    const db = await this._openPresetDb();
    if (!db) {
      return this._readFallbackPresetRecords();
    }
    try {
      const records = await new Promise<StoredPresetRecord[]>(
        (resolve, reject) => {
          const tx = db.transaction(PRESET_STORE_NAME, "readonly");
          const store = tx.objectStore(PRESET_STORE_NAME);
          const req = store.getAll();
          req.onsuccess = () =>
            resolve(
              Array.isArray(req.result)
                ? (req.result as StoredPresetRecord[])
                : [],
            );
          req.onerror = () =>
            reject(req.error ?? new Error("IndexedDB getAll failed"));
        },
      );
      return records;
    } catch {
      return this._readFallbackPresetRecords();
    } finally {
      db.close();
    }
  }

  private async _writePresetRecord(record: StoredPresetRecord): Promise<void> {
    const db = await this._openPresetDb();
    if (!db) {
      const current = this._readFallbackPresetRecords().filter(
        (r) => r.fileName !== record.fileName,
      );
      current.push(record);
      this._writeFallbackPresetRecords(current);
      return;
    }
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(PRESET_STORE_NAME, "readwrite");
        const store = tx.objectStore(PRESET_STORE_NAME);
        store.put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () =>
          reject(tx.error ?? new Error("IndexedDB write failed"));
        tx.onabort = () =>
          reject(tx.error ?? new Error("IndexedDB write aborted"));
      });
    } catch {
      const current = this._readFallbackPresetRecords().filter(
        (r) => r.fileName !== record.fileName,
      );
      current.push(record);
      this._writeFallbackPresetRecords(current);
    } finally {
      db.close();
    }
  }
}
