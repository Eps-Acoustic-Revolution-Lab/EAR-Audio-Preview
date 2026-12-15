import {
  computeEssentiaStftSpectrogram,
  type StftSettingsWire,
  type StftSpectrogramWire,
} from "../shared/stftEssentiaCompute";
import { loadEssentiaInNode } from "./essentiaHost";
import {
  RustEngineCancelledError,
  RustEngineUnavailableError,
  buildWireRecord,
  extractSliceArrayBuffer,
  float32ToLeBytes,
  getDefaultRustEngineClient,
  makeBinarySliceWire,
  parseBinarySlice,
  toNonNegativeInt,
  type DecodedEarbFrame,
} from "./rustEngineClient";

const RUST_PRECOMPUTE_EXTENSIONS = new Set([
  "wav",
  "flac",
  "mp3",
  "ogg",
  "aac",
  "m4a",
  "sph",
]);

const ESSENTIA_WINDOW_NAMES = [
  "hann",
  "hamming",
  "blackmanharris62",
  "triangular",
] as const;

export interface FileStftPrecomputeOptions {
  windowType: string;
  windowSizeIndex: number;
  fftWindowAuto: boolean;
  highResolutionSpectrogram: boolean;
}

export interface FileStftPrecomputeResult {
  sampleRate: number;
  totalSamples: number;
  channelCount: number;
  windowSize: number;
  hopSize: number;
  windowType: string;
  frameCount: number;
  binCount: number;
  channels: ArrayBuffer[];
}

export function isRustStftAvailable(): boolean {
  return getDefaultRustEngineClient().isAvailable();
}

export function isPrecomputableAudioExtension(fileExt: string): boolean {
  return RUST_PRECOMPUTE_EXTENSIONS.has(fileExt.toLowerCase());
}

export function buildPrecomputeOptionsFromAnalyzeDefault(analyzeDefault: {
  windowType?: number;
  windowSizeIndex?: number;
  fftWindowAuto?: boolean;
  highResolutionSpectrogram?: boolean;
}): FileStftPrecomputeOptions {
  const rawWin = analyzeDefault.windowType;
  const windowType =
    typeof rawWin === "number" &&
    Number.isInteger(rawWin) &&
    rawWin >= 0 &&
    rawWin < ESSENTIA_WINDOW_NAMES.length
      ? ESSENTIA_WINDOW_NAMES[rawWin]
      : "hann";
  const rawIdx = analyzeDefault.windowSizeIndex;
  const windowSizeIndex =
    typeof rawIdx === "number" &&
    Number.isInteger(rawIdx) &&
    rawIdx >= 0 &&
    rawIdx <= 7
      ? rawIdx
      : 2;
  return {
    windowType,
    windowSizeIndex,
    fftWindowAuto: analyzeDefault.fftWindowAuto === true,
    highResolutionSpectrogram:
      analyzeDefault.highResolutionSpectrogram === true,
  };
}

export function matchesPrecomputedStft(
  precomputed: FileStftPrecomputeResult,
  channel: number,
  sampleRate: number,
  settings: StftSettingsWire,
): boolean {
  if (channel < 0 || channel >= precomputed.channels.length) {
    return false;
  }
  if (
    precomputed.windowSize !== settings.windowSize ||
    precomputed.hopSize !== settings.hopSize ||
    precomputed.windowType.toLowerCase() !== settings.windowType.toLowerCase()
  ) {
    return false;
  }
  if (
    Number.isFinite(sampleRate) &&
    sampleRate > 0 &&
    Math.abs(precomputed.sampleRate - sampleRate) >= 1
  ) {
    return false;
  }
  const effectiveSr =
    Number.isFinite(sampleRate) && sampleRate > 0
      ? sampleRate
      : precomputed.sampleRate;
  const reqStart = Math.floor(settings.minTime * effectiveSr);
  const reqEnd = Math.floor(settings.maxTime * effectiveSr);
  const reqFrames =
    reqEnd > reqStart ? Math.ceil((reqEnd - reqStart) / settings.hopSize) : 0;
  return (
    reqStart === 0 &&
    Math.abs(reqEnd - precomputed.totalSamples) <= 1 &&
    reqFrames === precomputed.frameCount
  );
}

export function extractPrecomputedChannelWire(
  precomputed: FileStftPrecomputeResult | null,
  channel: number,
  sampleRate: number,
  settings: StftSettingsWire,
): StftSpectrogramWire | null {
  if (
    !precomputed ||
    !matchesPrecomputedStft(precomputed, channel, sampleRate, settings)
  ) {
    return null;
  }
  return {
    frameCount: precomputed.frameCount,
    binCount: precomputed.binCount,
    dbValues: precomputed.channels[channel],
  };
}

function parseFileStftFrame(
  frame: DecodedEarbFrame,
  windowType: string,
): FileStftPrecomputeResult {
  if (frame.meta["status"] !== "file_stft_ready") {
    throw new Error(
      `Unexpected Rust file STFT response status: ${String(frame.meta["status"])}`,
    );
  }
  const rawChannels = frame.meta["channels"];
  if (!Array.isArray(rawChannels)) {
    throw new Error("Rust file STFT response missing channels array");
  }
  const channels: ArrayBuffer[] = new Array(rawChannels.length);
  for (let i = 0; i < rawChannels.length; i++) {
    const slice = parseBinarySlice(rawChannels[i], `channels[${i}]`);
    channels[i] = extractSliceArrayBuffer(frame.binaryPayload, slice);
  }
  return {
    sampleRate: Number(frame.meta["sample_rate"]),
    totalSamples: Number(frame.meta["total_samples"]),
    channelCount: Number(frame.meta["channel_count"]),
    windowSize: Number(frame.meta["window_size"]),
    hopSize: Number(frame.meta["hop_size"]),
    windowType,
    frameCount: Number(frame.meta["frame_count"]),
    binCount: Number(frame.meta["bin_count"]),
    channels,
  };
}

export async function precomputeFileStftInHost(
  filePath: string,
  options: FileStftPrecomputeOptions,
  shouldCancel?: () => boolean,
): Promise<FileStftPrecomputeResult | null> {
  if (!filePath || shouldCancel?.()) {
    return null;
  }
  const meta = buildWireRecord([
    ["op", "compute_file_stft"],
    ["path", filePath],
    ["window_type", options.windowType],
    ["window_size_index", toNonNegativeInt(options.windowSizeIndex)],
    ["fft_window_auto", options.fftWindowAuto],
    ["high_resolution_spectrogram", options.highResolutionSpectrogram],
  ]);
  try {
    const frame = await getDefaultRustEngineClient().request(
      meta,
      [],
      shouldCancel,
    );
    if (shouldCancel?.()) {
      return null;
    }
    return parseFileStftFrame(frame, options.windowType);
  } catch (err) {
    if (
      err instanceof RustEngineCancelledError ||
      err instanceof RustEngineUnavailableError ||
      shouldCancel?.()
    ) {
      return null;
    }
    console.warn(
      "[stftHost] Rust file STFT precompute failed:",
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

export async function analyzeFileChannelStftInHost(
  filePath: string,
  channel: number,
  settings: StftSettingsWire,
  shouldCancel?: () => boolean,
): Promise<StftSpectrogramWire | null> {
  if (!filePath || shouldCancel?.()) {
    return null;
  }
  const meta = buildWireRecord([
    ["op", "compute_file_stft"],
    ["path", filePath],
    ["window_type", settings.windowType],
    ["window_size", toNonNegativeInt(settings.windowSize)],
    ["hop_size", toNonNegativeInt(settings.hopSize)],
    ["channel", toNonNegativeInt(channel)],
    [
      "min_time",
      Number.isFinite(settings.minTime) ? settings.minTime : undefined,
    ],
    [
      "max_time",
      Number.isFinite(settings.maxTime) ? settings.maxTime : undefined,
    ],
  ]);
  try {
    const frame = await getDefaultRustEngineClient().request(
      meta,
      [],
      shouldCancel,
    );
    if (shouldCancel?.()) {
      return null;
    }
    const parsed = parseFileStftFrame(frame, settings.windowType);
    const dbValues = parsed.channels[0];
    if (!dbValues) {
      return null;
    }
    return {
      frameCount: parsed.frameCount,
      binCount: parsed.binCount,
      dbValues,
    };
  } catch (err) {
    if (
      err instanceof RustEngineCancelledError ||
      err instanceof RustEngineUnavailableError ||
      shouldCancel?.()
    ) {
      return null;
    }
    console.warn(
      "[stftHost] Rust file channel STFT failed:",
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

async function analyzeStftViaRust(
  channelData: Float32Array,
  sampleRate: number,
  settings: StftSettingsWire,
  shouldCancel?: () => boolean,
): Promise<StftSpectrogramWire | null> {
  const pcmBytes = float32ToLeBytes(channelData);
  const meta = buildWireRecord([
    ["op", "compute_stft"],
    ["pcm", makeBinarySliceWire(0, pcmBytes.byteLength)],
    ["sample_rate", toNonNegativeInt(sampleRate)],
    ["window_size", toNonNegativeInt(settings.windowSize)],
    ["window_type", settings.windowType],
    ["hop_size", toNonNegativeInt(settings.hopSize)],
    [
      "min_time",
      Number.isFinite(settings.minTime) ? settings.minTime : undefined,
    ],
    [
      "max_time",
      Number.isFinite(settings.maxTime) ? settings.maxTime : undefined,
    ],
  ]);
  const frame = await getDefaultRustEngineClient().request(
    meta,
    [pcmBytes],
    shouldCancel,
  );
  if (shouldCancel?.()) {
    return null;
  }
  if (frame.meta["status"] !== "stft_ready") {
    throw new Error(
      `Unexpected Rust STFT response status: ${String(frame.meta["status"])}`,
    );
  }
  const frameCount = Number(frame.meta["frame_count"]);
  const binCount = Number(frame.meta["bin_count"]);
  const dbSlice = parseBinarySlice(frame.meta["db_values"], "db_values");
  const dbValues = extractSliceArrayBuffer(frame.binaryPayload, dbSlice);
  return { frameCount, binCount, dbValues };
}

export async function analyzeStftInHost(
  channelData: Float32Array,
  sampleRate: number,
  settings: StftSettingsWire,
  shouldCancel?: () => boolean,
): Promise<StftSpectrogramWire | null> {
  if (shouldCancel?.()) {
    return null;
  }
  try {
    return await analyzeStftViaRust(
      channelData,
      sampleRate,
      settings,
      shouldCancel,
    );
  } catch (err) {
    if (err instanceof RustEngineCancelledError || shouldCancel?.()) {
      return null;
    }
    if (!(err instanceof RustEngineUnavailableError)) {
      console.warn(
        "[stftHost] Rust STFT failed:",
        err instanceof Error ? err.message : err,
      );
      return null;
    }
  }
  const essentia = await loadEssentiaInNode();
  if (!essentia || shouldCancel?.()) {
    return null;
  }
  try {
    return await computeEssentiaStftSpectrogram(
      essentia,
      channelData,
      sampleRate,
      settings,
      undefined,
      shouldCancel,
    );
  } catch (err) {
    if (shouldCancel?.()) {
      return null;
    }
    console.warn(
      "[stftHost] STFT failed:",
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}
