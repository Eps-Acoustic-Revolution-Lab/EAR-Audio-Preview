/** @jest-environment node */
/* eslint-disable @typescript-eslint/naming-convention -- Essentia API names. */
import { ComparisonAnalysisHost } from "./comparisonAnalysisHost";
import { loadEssentiaInNode } from "./essentiaHost";
import {
  FRAME_KIND_COMPARISON_RESULT,
  FLAG_BINARY_ENVELOPE,
  FLAG_FINAL_CHUNK,
  FLAG_LITTLE_ENDIAN_F32,
  RustEngineClient,
  buildWireRecord,
  float32ToLeBytes,
  makeBinarySliceWire,
} from "./rustEngineClient";
import { NativeSpectrum } from "../shared/comparisonDsp";
import { essentiaSpectrum } from "../shared/essentiaSpectrum";
import { computeAnalysisJob } from "../shared/computeAnalysisJob";
import type { AnalysisJob } from "../shared/analysisProtocol";
import type { EssentiaInstance } from "../shared/essentiaTypes";

jest.mock("./essentiaHost", () => ({ loadEssentiaInNode: jest.fn() }));

const originalDisable = process.env.EAR_ENGINE_DISABLE;
afterEach(() => {
  jest.restoreAllMocks();
  if (originalDisable === undefined) {
    delete process.env.EAR_ENGINE_DISABLE;
  } else {
    process.env.EAR_ENGINE_DISABLE = originalDisable;
  }
});

const job: AnalysisJob = {
  id: 1,
  trackId: "track",
  audioRevision: 2,
  settingsRevision: 3,
  kind: "stft",
  audio: {
    left: Float32Array.from({ length: 800 }, (_, n) => Math.sin(n * 0.2)),
    sampleRate: 8000,
    origin: 0,
  },
  options: {
    windowMs: 10,
    fftBackend: "essentia",
    minHz: 20,
    maxHz: 4000,
    bins: 16,
    weighting: "none",
    tiltDbPerOct: 0,
  },
  time: 0,
  end: 0.08,
  columns: 4,
  hopMs: 10,
};

function mockEssentia(): EssentiaInstance {
  return {
    arrayToVector: (value: Float32Array) => value,
    vectorToArray: (value: unknown) => value as Float32Array,
    Spectrum: (value: unknown) => ({
      spectrum: Float32Array.from(value as Float32Array)
        .map(Math.abs)
        .slice(0, (value as Float32Array).length / 2 + 1),
    }),
  } as EssentiaInstance;
}

test("host Essentia fallback preserves the same job windowing and peak pooling when Rust is disabled", async () => {
  process.env.EAR_ENGINE_DISABLE = "1";
  const essentia = mockEssentia();
  jest.mocked(loadEssentiaInNode).mockResolvedValue(essentia);
  const expected = await computeAnalysisJob(
    job,
    new NativeSpectrum(essentiaSpectrum(essentia)),
    () => false,
  );
  const host = new ComparisonAnalysisHost();
  const actual = await host.analyze(job, () => false);
  expect(actual).toEqual(expected);
  expect(actual.tile.values.some(Number.isFinite)).toBe(true);
  host.dispose();
});

test("host skips cancelled work and reports a missing runtime when Rust is disabled", async () => {
  process.env.EAR_ENGINE_DISABLE = "1";
  jest.mocked(loadEssentiaInNode).mockResolvedValue(null);
  const host = new ComparisonAnalysisHost();
  await expect(host.analyze(job, () => true)).resolves.toBeNull();
  await expect(host.analyze(job, () => false)).rejects.toThrow(
    "Essentia is unavailable",
  );
});

test("host prefers Rust engine primary for comparison STFT jobs before falling back", async () => {
  delete process.env.EAR_ENGINE_DISABLE;
  const tileValues = new Float32Array(64).fill(-24);
  const payload = float32ToLeBytes(tileValues);
  const requestSpy = jest
    .spyOn(RustEngineClient.prototype, "request")
    .mockResolvedValueOnce({
      header: {
        version: 1,
        kind: FRAME_KIND_COMPARISON_RESULT,
        flags: FLAG_FINAL_CHUNK | FLAG_LITTLE_ENDIAN_F32 | FLAG_BINARY_ENVELOPE,
        jobId: 1,
        payloadLen: payload.byteLength,
      },
      meta: buildWireRecord([
        ["status", "comparison_stft_ready"],
        ["columns", 4],
        ["bins", 16],
        ["start", 0],
        ["end", 0.08],
        ["values", makeBinarySliceWire(0, payload.byteLength)],
      ]),
      binaryPayload: payload,
    });
  const host = new ComparisonAnalysisHost();
  const reply = await host.analyze(job, () => false);
  expect(requestSpy).toHaveBeenCalledTimes(1);
  expect(reply?.tile?.columns).toBe(4);
  expect(reply?.tile?.bins).toBe(16);
  expect(reply?.tile?.values[0]).toBeCloseTo(-24);
  host.dispose();
});

test("host slices live comparison audio to bounded FFT window before EARB transfer", async () => {
  delete process.env.EAR_ENGINE_DISABLE;
  const sampleRate = 48000;
  const totalSamples = sampleRate * 30;
  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);
  const liveJob: AnalysisJob = {
    id: 9,
    trackId: "stereo-30s",
    audioRevision: 1,
    settingsRevision: 1,
    kind: "live",
    audio: {
      left,
      right,
      sampleRate,
      origin: 0,
      duration: 30,
    },
    options: {
      windowMs: 50,
      windowType: "hann",
      frequencyScale: "log",
      minHz: 20,
      maxHz: 20000,
      bins: 16,
      weighting: "a",
      tiltDbPerOct: 0,
    },
    time: 15.25,
  };
  const db = new Float32Array(16).fill(-12);
  const rho = new Float32Array(16).fill(1);
  const polarL = new Float32Array(8);
  const polarR = new Float32Array(8);
  const outBytes = new Uint8Array(
    db.byteLength + rho.byteLength + polarL.byteLength + polarR.byteLength,
  );
  outBytes.set(float32ToLeBytes(db), 0);
  outBytes.set(float32ToLeBytes(rho), db.byteLength);
  outBytes.set(float32ToLeBytes(polarL), db.byteLength + rho.byteLength);
  outBytes.set(
    float32ToLeBytes(polarR),
    db.byteLength + rho.byteLength + polarL.byteLength,
  );
  const requestSpy = jest
    .spyOn(RustEngineClient.prototype, "request")
    .mockResolvedValueOnce({
      header: {
        version: 1,
        kind: FRAME_KIND_COMPARISON_RESULT,
        flags: FLAG_FINAL_CHUNK | FLAG_LITTLE_ENDIAN_F32 | FLAG_BINARY_ENVELOPE,
        jobId: 2,
        payloadLen: outBytes.byteLength,
      },
      meta: buildWireRecord([
        ["status", "comparison_live_ready"],
        ["bins", 16],
        ["polar_points", 8],
        ["broadband_rho", 1],
        ["db", makeBinarySliceWire(0, db.byteLength)],
        ["rho", makeBinarySliceWire(db.byteLength, rho.byteLength)],
        [
          "polar_l",
          makeBinarySliceWire(
            db.byteLength + rho.byteLength,
            polarL.byteLength,
          ),
        ],
        [
          "polar_r",
          makeBinarySliceWire(
            db.byteLength + rho.byteLength + polarL.byteLength,
            polarR.byteLength,
          ),
        ],
      ]),
      binaryPayload: outBytes,
    });
  const host = new ComparisonAnalysisHost();
  const reply = await host.analyze(liveJob, () => false);
  expect(requestSpy).toHaveBeenCalledTimes(1);
  const [sentMeta, sentChunks] = requestSpy.mock.calls[0];
  expect(sentChunks).toHaveLength(2);
  const expectedCount = Math.round((50 * sampleRate) / 1000);
  const expectedSliceSamples = expectedCount + 8;
  expect(sentChunks[0].byteLength).toBe(expectedSliceSamples * 4);
  expect(sentChunks[1].byteLength).toBe(expectedSliceSamples * 4);
  const shiftedOrigin = Number(sentMeta["origin"]);
  const rustFirst =
    Math.round((liveJob.time - shiftedOrigin) * sampleRate) - expectedCount;
  expect(rustFirst).toBe(4);
  expect(reply?.frame?.timeL).toBe(left);
  expect(reply?.frame?.timeR).toBe(right);
  expect(reply?.frame?.db[0]).toBeCloseTo(-12);
  host.dispose();
});
