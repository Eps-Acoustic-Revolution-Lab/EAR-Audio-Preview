import * as path from "path";
import { pathToFileURL } from "url";
import type { EssentiaInstance } from "../../src/shared/essentiaTypes";

export interface RealEbur128 {
  truePeakMono(sampleRate: number, samples: Float32Array): number;
  truePeakStereo(sampleRate: number, left: Float32Array, right: Float32Array): number;
}

let cachedEssentia: EssentiaInstance | null = null;
let cachedEbur128: RealEbur128 | null = null;

export async function getRealEssentia(): Promise<EssentiaInstance> {
  if (cachedEssentia) {
    return cachedEssentia;
  }
  const pkg = (await import("essentia.js")) as {
    Essentia: new (wasm: unknown) => EssentiaInstance;
    EssentiaWASM: unknown;
  };
  cachedEssentia = new pkg.Essentia(pkg.EssentiaWASM);
  return cachedEssentia;
}

export async function getRealEbur128(): Promise<RealEbur128> {
  if (cachedEbur128) {
    return cachedEbur128;
  }
  const wasmJsPath = path.resolve(
    __dirname,
    "..",
    "..",
    "..",
    "node_modules",
    "ebur128-wasm",
    "ebur128_wasm.js",
  );
  const dynamicImport = new Function("spec", "return import(spec)") as (
    spec: string,
  ) => Promise<{
    ebur128_true_peak_mono: (sr: number, s: Float32Array) => number;
    ebur128_true_peak_stereo: (sr: number, l: Float32Array, r: Float32Array) => number;
  }>;
  const mod = await dynamicImport(pathToFileURL(wasmJsPath).href);
  cachedEbur128 = {
    truePeakMono: mod.ebur128_true_peak_mono,
    truePeakStereo: mod.ebur128_true_peak_stereo,
  };
  return cachedEbur128;
}
