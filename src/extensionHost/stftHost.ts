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
} from "./rustEngineClient";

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
