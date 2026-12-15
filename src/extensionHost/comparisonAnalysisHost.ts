import { loadEssentiaInNode } from "./essentiaHost";
import { NativeSpectrum } from "../shared/comparisonDsp";
import { essentiaSpectrum } from "../shared/essentiaSpectrum";
import { computeAnalysisJob } from "../shared/computeAnalysisJob";
import type { AnalysisJob, AnalysisReply } from "../shared/analysisProtocol";
import {
  RustEngineCancelledError,
  RustEngineUnavailableError,
  buildWireRecord,
  extractSliceFloat32,
  float32ToLeBytes,
  getDefaultRustEngineClient,
  makeBinarySliceWire,
  parseBinarySlice,
  toNonNegativeInt,
} from "./rustEngineClient";

const LIVE_WINDOW_MARGIN_SAMPLES = 4;

interface BoundedAudioPayload {
  left: Float32Array;
  right?: Float32Array;
  origin: number;
}

function boundAudioPayloadForJob(job: AnalysisJob): BoundedAudioPayload {
  const { left, right, sampleRate, origin } = job.audio;
  if (
    job.kind !== "live" ||
    !Number.isFinite(sampleRate) ||
    sampleRate <= 0 ||
    !Number.isFinite(job.time) ||
    !Number.isFinite(origin) ||
    !Number.isFinite(job.options.windowMs)
  ) {
    return { left, right, origin };
  }
  const count = Math.max(
    8,
    Math.min(65536, Math.round((job.options.windowMs * sampleRate) / 1000)),
  );
  const endIndex = Math.round((job.time - origin) * sampleRate);
  const first = endIndex - count;
  const maxLen = right ? Math.max(left.length, right.length) : left.length;
  const sliceStart = Math.max(
    0,
    Math.min(maxLen, first - LIVE_WINDOW_MARGIN_SAMPLES),
  );
  const sliceEnd = Math.max(
    sliceStart,
    Math.min(maxLen, endIndex + LIVE_WINDOW_MARGIN_SAMPLES),
  );
  if (sliceStart === 0 && sliceEnd >= maxLen) {
    return { left, right, origin };
  }
  const boundedLeft = left.subarray(
    Math.min(sliceStart, left.length),
    Math.min(sliceEnd, left.length),
  );
  const boundedRight = right
    ? right.subarray(
        Math.min(sliceStart, right.length),
        Math.min(sliceEnd, right.length),
      )
    : undefined;
  const shiftedOrigin = job.time - (endIndex - sliceStart) / sampleRate;
  return {
    left: boundedLeft,
    right: boundedRight,
    origin: shiftedOrigin,
  };
}

async function analyzeComparisonViaRust(
  job: AnalysisJob,
  shouldCancel: () => boolean,
): Promise<AnalysisReply | null> {
  const bounded = boundAudioPayloadForJob(job);
  const leftBytes = float32ToLeBytes(bounded.left);
  const rightBytes = bounded.right ? float32ToLeBytes(bounded.right) : null;
  const binaryChunks = rightBytes ? [leftBytes, rightBytes] : [leftBytes];
  const meta = buildWireRecord([
    ["op", "compute_comparison_job"],
    ["kind", job.kind],
    ["left", makeBinarySliceWire(0, leftBytes.byteLength)],
    [
      "right",
      rightBytes
        ? makeBinarySliceWire(leftBytes.byteLength, rightBytes.byteLength)
        : null,
    ],
    ["sample_rate", toNonNegativeInt(job.audio.sampleRate)],
    ["origin", bounded.origin],
    ["duration", job.audio.duration ?? null],
    ["time", job.time],
    ["end", job.end ?? null],
    ["columns", job.columns ?? null],
    ["hop_ms", job.hopMs ?? null],
    ["window_ms", job.options.windowMs],
    ["window_type", job.options.windowType ?? "hann"],
    ["frequency_scale", job.options.frequencyScale ?? "linear"],
    ["hybrid_ratio", job.options.hybridRatio ?? null],
    ["min_hz", job.options.minHz],
    ["max_hz", job.options.maxHz],
    ["bins", job.options.bins],
    ["tilt_db_per_oct", job.options.tiltDbPerOct],
    ["weighting", job.options.weighting],
  ]);
  const frame = await getDefaultRustEngineClient().request(
    meta,
    binaryChunks,
    shouldCancel,
  );
  if (shouldCancel()) {
    return null;
  }
  const reply: AnalysisReply = {
    id: job.id,
    trackId: job.trackId,
    audioRevision: job.audioRevision,
    settingsRevision: job.settingsRevision,
    time: job.time,
  };
  const status = frame.meta["status"];
  if (status === "comparison_live_ready") {
    reply.frame = {
      broadbandRho: Number(frame.meta["broadband_rho"]),
      timeL: job.audio.left,
      timeR: job.audio.right,
      db: extractSliceFloat32(
        frame.binaryPayload,
        parseBinarySlice(frame.meta["db"], "db"),
      ),
      rho: extractSliceFloat32(
        frame.binaryPayload,
        parseBinarySlice(frame.meta["rho"], "rho"),
      ),
      polarL: extractSliceFloat32(
        frame.binaryPayload,
        parseBinarySlice(frame.meta["polar_l"], "polar_l"),
      ),
      polarR: extractSliceFloat32(
        frame.binaryPayload,
        parseBinarySlice(frame.meta["polar_r"], "polar_r"),
      ),
    };
    return reply;
  }
  if (status === "comparison_stft_ready") {
    reply.tile = {
      values: extractSliceFloat32(
        frame.binaryPayload,
        parseBinarySlice(frame.meta["values"], "values"),
      ),
      columns: Number(frame.meta["columns"]),
      bins: Number(frame.meta["bins"]),
      start: Number(frame.meta["start"]),
      end: Number(frame.meta["end"]),
    };
    return reply;
  }
  throw new Error(`Unexpected Rust comparison status: ${String(status)}`);
}

export class ComparisonAnalysisHost {
  private _engines = new Map<string, NativeSpectrum>();
  public async analyze(
    job: AnalysisJob,
    shouldCancel: () => boolean,
  ): Promise<AnalysisReply | null> {
    if (shouldCancel()) {
      return null;
    }
    try {
      return await analyzeComparisonViaRust(job, shouldCancel);
    } catch (err) {
      if (err instanceof RustEngineCancelledError || shouldCancel()) {
        return null;
      }
      if (!(err instanceof RustEngineUnavailableError)) {
        throw err;
      }
    }
    const essentia = await loadEssentiaInNode();
    if (shouldCancel()) {
      return null;
    }
    if (!essentia) {
      throw new Error("Essentia is unavailable in the extension host");
    }
    const key = `${job.kind}-${job.trackId}`;
    let engine = this._engines.get(key);
    if (!engine) {
      engine = new NativeSpectrum(essentiaSpectrum(essentia));
      this._engines.set(key, engine);
      if (this._engines.size > 8) {
        this._engines.delete(this._engines.keys().next().value);
      }
    }
    return computeAnalysisJob(job, engine, shouldCancel);
  }
  public dispose(): void {
    this._engines.clear();
  }
}
