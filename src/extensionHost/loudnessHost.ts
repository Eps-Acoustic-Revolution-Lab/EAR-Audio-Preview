import type { LoudnessProfileWire } from "../shared/loudnessWire";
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

const SILENCE_SENTINEL_DB = -119.5;

function parseOptionalMetric(raw: unknown, silenceFallback: boolean): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    return NaN;
  }
  if (silenceFallback && value <= SILENCE_SENTINEL_DB) {
    return NaN;
  }
  return value;
}

async function analyzeLoudnessViaRust(
  channels: readonly Float32Array[],
  sampleRate: number,
  hopSec: number,
  shouldCancel?: () => boolean,
): Promise<LoudnessProfileWire | null> {
  if (channels.length === 0) {
    return null;
  }
  const chunks: Uint8Array[] = [];
  const slices: Record<string, number>[] = [];
  let offset = 0;
  for (let i = 0; i < channels.length; i++) {
    const bytes = float32ToLeBytes(channels[i]);
    chunks.push(bytes);
    slices.push(makeBinarySliceWire(offset, bytes.byteLength));
    offset += bytes.byteLength;
  }
  const meta = buildWireRecord([
    ["op", "compute_loudness"],
    ["channels", slices],
    ["sample_rate", toNonNegativeInt(sampleRate)],
    ["hop_sec", Number.isFinite(hopSec) && hopSec > 0 ? hopSec : 0.1],
  ]);
  const frame = await getDefaultRustEngineClient().request(
    meta,
    chunks,
    shouldCancel,
  );
  if (shouldCancel?.()) {
    return null;
  }
  if (frame.meta["status"] !== "loudness_ready") {
    throw new Error(
      `Unexpected Rust loudness response status: ${String(frame.meta["status"])}`,
    );
  }
  const integratedLufs = parseOptionalMetric(
    frame.meta["integrated_lufs"],
    true,
  );
  const loudnessRangeLu = parseOptionalMetric(
    frame.meta["loudness_range_lu"],
    false,
  );
  const maxTruePeakDbTp = parseOptionalMetric(
    frame.meta["max_true_peak_dbtp"],
    true,
  );
  const rawPlr = parseOptionalMetric(frame.meta["plr_lu"], false);
  const plrLu =
    Number.isFinite(integratedLufs) && Number.isFinite(maxTruePeakDbTp)
      ? Number.isFinite(rawPlr)
        ? rawPlr
        : maxTruePeakDbTp - integratedLufs
      : NaN;
  return {
    timeSec: extractSliceArrayBuffer(
      frame.binaryPayload,
      parseBinarySlice(frame.meta["time_sec"], "time_sec"),
    ),
    momentaryLufs: extractSliceArrayBuffer(
      frame.binaryPayload,
      parseBinarySlice(frame.meta["momentary_lufs"], "momentary_lufs"),
    ),
    shortTermLufs: extractSliceArrayBuffer(
      frame.binaryPayload,
      parseBinarySlice(frame.meta["short_term_lufs"], "short_term_lufs"),
    ),
    truePeakDbTp: extractSliceArrayBuffer(
      frame.binaryPayload,
      parseBinarySlice(frame.meta["true_peak_dbtp"], "true_peak_dbtp"),
    ),
    integratedLufs,
    loudnessRangeLu,
    maxTruePeakDbTp,
    plrLu,
  };
}

export async function analyzeLoudnessInHost(
  channels: readonly Float32Array[],
  sampleRate: number,
  hopSec: number,
  shouldCancel?: () => boolean,
): Promise<LoudnessProfileWire | null> {
  if (shouldCancel?.() || channels.length === 0) {
    return null;
  }
  try {
    return await analyzeLoudnessViaRust(
      channels,
      sampleRate,
      hopSec,
      shouldCancel,
    );
  } catch (err) {
    if (err instanceof RustEngineCancelledError || shouldCancel?.()) {
      return null;
    }
    if (!(err instanceof RustEngineUnavailableError)) {
      console.warn(
        "[loudnessHost] Rust loudness analysis failed:",
        err instanceof Error ? err.message : err,
      );
    }
    return null;
  }
}
