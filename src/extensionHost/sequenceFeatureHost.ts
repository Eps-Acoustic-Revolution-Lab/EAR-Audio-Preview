import {
  computeHarmonicFeatures,
  type HarmonicProfileWire,
} from "../shared/harmonicFeatureCompute";
import {
  computeSequenceFeatures,
  profileToWire,
  type SequenceFeatureProfileWire,
  type SequenceAnalysisProgress,
} from "../shared/sequenceFeatureCompute";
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

function parseHarmonicWire(
  rawHarmonic: unknown,
  binaryPayload: Uint8Array,
): HarmonicProfileWire | undefined {
  if (!rawHarmonic || typeof rawHarmonic !== "object") {
    return undefined;
  }
  const harmonic = rawHarmonic as Record<string, unknown>;
  return {
    chroma: extractSliceArrayBuffer(
      binaryPayload,
      parseBinarySlice(harmonic["chroma"], "harmonic.chroma"),
    ),
    chromaTimeSec: extractSliceArrayBuffer(
      binaryPayload,
      parseBinarySlice(harmonic["chroma_time_sec"], "harmonic.chroma_time_sec"),
    ),
    melodyHz: extractSliceArrayBuffer(
      binaryPayload,
      parseBinarySlice(harmonic["melody_hz"], "harmonic.melody_hz"),
    ),
    melodyConfidence: extractSliceArrayBuffer(
      binaryPayload,
      parseBinarySlice(
        harmonic["melody_confidence"],
        "harmonic.melody_confidence",
      ),
    ),
    melodyHopSec: Number(harmonic["melody_hop_sec"]),
  };
}

async function analyzeSequenceViaRust(
  monoSamples: Float32Array,
  sampleRate: number,
  hopSec: number,
  onProgress?: SequenceAnalysisProgress,
  shouldCancel?: () => boolean,
  harmonic = false,
): Promise<SequenceFeatureProfileWire | null> {
  const pcmBytes = float32ToLeBytes(monoSamples);
  const meta = buildWireRecord([
    ["op", "compute_sequence"],
    ["pcm", makeBinarySliceWire(0, pcmBytes.byteLength)],
    ["sample_rate", toNonNegativeInt(sampleRate)],
    ["hop_sec", Number.isFinite(hopSec) ? hopSec : 0],
    ["include_harmonic", Boolean(harmonic)],
  ]);
  const frame = await getDefaultRustEngineClient().request(
    meta,
    [pcmBytes],
    shouldCancel,
  );
  if (shouldCancel?.()) {
    return null;
  }
  if (frame.meta["status"] !== "sequence_ready") {
    throw new Error(
      `Unexpected Rust sequence response status: ${String(frame.meta["status"])}`,
    );
  }
  const parsedHarmonic = harmonic
    ? parseHarmonicWire(frame.meta["harmonic"], frame.binaryPayload)
    : undefined;
  const wire: SequenceFeatureProfileWire = {
    ...(parsedHarmonic ? { harmonic: parsedHarmonic } : {}),
    timeSec: extractSliceArrayBuffer(
      frame.binaryPayload,
      parseBinarySlice(frame.meta["time_sec"], "time_sec"),
    ),
    f0Hz: extractSliceArrayBuffer(
      frame.binaryPayload,
      parseBinarySlice(frame.meta["f0_hz"], "f0_hz"),
    ),
    f0Confidence: extractSliceArrayBuffer(
      frame.binaryPayload,
      parseBinarySlice(frame.meta["f0_confidence"], "f0_confidence"),
    ),
    onsetFlux: extractSliceArrayBuffer(
      frame.binaryPayload,
      parseBinarySlice(frame.meta["onset_strength"], "onset_strength"),
    ),
    sampleRate: Number(frame.meta["sample_rate"]),
    hopSec: Number(frame.meta["hop_sec"]),
  };
  onProgress?.(100);
  return wire;
}

export async function analyzeSequenceFeaturesInHost(
  monoSamples: Float32Array,
  sampleRate: number,
  hopSec: number,
  onProgress?: SequenceAnalysisProgress,
  shouldCancel?: () => boolean,
  harmonic = false,
): Promise<SequenceFeatureProfileWire | null> {
  if (shouldCancel?.()) {
    return null;
  }
  try {
    return await analyzeSequenceViaRust(
      monoSamples,
      sampleRate,
      hopSec,
      onProgress,
      shouldCancel,
      harmonic,
    );
  } catch (err) {
    if (err instanceof RustEngineCancelledError || shouldCancel?.()) {
      return null;
    }
    if (!(err instanceof RustEngineUnavailableError)) {
      console.warn(
        "[sequenceFeatureHost] Rust analysis failed:",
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
    const profile = await computeSequenceFeatures(
      essentia,
      monoSamples,
      sampleRate,
      hopSec,
      onProgress,
      shouldCancel,
    );
    if (harmonic) {
      profile.harmonic = await computeHarmonicFeatures(
        essentia,
        monoSamples,
        sampleRate,
        shouldCancel,
      );
    }
    return profileToWire(profile);
  } catch (err) {
    if (shouldCancel?.()) {
      return null;
    }
    console.warn(
      "[sequenceFeatureHost] Analysis failed:",
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}
