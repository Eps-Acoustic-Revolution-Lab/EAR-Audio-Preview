/* eslint-disable @typescript-eslint/naming-convention, @typescript-eslint/no-var-requires */
import {
  computeEssentiaStftSpectrogram,
  type StftSettingsWire,
} from "../../shared/stftEssentiaCompute";
import type { EssentiaInstance } from "../../shared/essentiaTypes";

export interface StftWorkerRequest {
  samples: ArrayBuffer;
  sampleRate: number;
  settings: StftSettingsWire;
  wasmBinary: ArrayBuffer;
}

// Use the asynchronous browser build, never the synchronous Node/asm.js runtime.
const createWasm =
  require("essentia.js/dist/essentia-wasm.web.js") as (options: {
    wasmBinary: ArrayBuffer;
  }) => Promise<unknown>;
const Essentia = require("essentia.js/dist/essentia.js-core.umd.js") as new (
  wasm: unknown,
) => EssentiaInstance;

const scope = self as unknown as {
  onmessage: (event: MessageEvent<StftWorkerRequest>) => void;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

scope.onmessage = async (event) => {
  try {
    const { samples, sampleRate, settings, wasmBinary } = event.data;
    const wasm = await createWasm({ wasmBinary });
    const essentia = new Essentia(wasm);
    const wire = await computeEssentiaStftSpectrogram(
      essentia,
      new Float32Array(samples),
      sampleRate,
      settings,
      (percent) => scope.postMessage({ kind: "progress", percent }),
    );
    scope.postMessage({ kind: "result", wire }, [wire.dbValues]);
  } catch (error) {
    scope.postMessage({
      kind: "error",
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
