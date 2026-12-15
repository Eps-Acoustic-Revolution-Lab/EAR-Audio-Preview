import type { BenchCase } from "../types";
import { buildIpcChunkingSuite } from "./ipcChunkingSuite";
import { buildDecodersSuite } from "./decodersSuite";
import { buildStftSuite } from "./stftSuite";
import { buildSequenceHarmonicSuite } from "./sequenceHarmonicSuite";
import { buildLoudnessTruePeakSuite } from "./loudnessTruePeakSuite";
import { buildComparisonAlignmentSuite } from "./comparisonAlignmentSuite";
import { buildFoaExportSuite } from "./foaExportSuite";
import { buildDspMathRenderSuite } from "./dspMathRenderSuite";

export const suiteBuilders: Record<string, () => BenchCase[]> = {
  ipc: buildIpcChunkingSuite,
  decoders: buildDecodersSuite,
  stft: buildStftSuite,
  sequence: buildSequenceHarmonicSuite,
  loudness: buildLoudnessTruePeakSuite,
  comparison: buildComparisonAlignmentSuite,
  foaExport: buildFoaExportSuite,
  dspMath: buildDspMathRenderSuite,
};

export function collectCases(selectedSuite?: string, selectedCase?: string): BenchCase[] {
  const keys = selectedSuite ? [selectedSuite] : Object.keys(suiteBuilders);
  const all: BenchCase[] = [];
  for (const key of keys) {
    const builder = suiteBuilders[key];
    if (!builder) {
      throw new Error(`Unknown suite: ${key}`);
    }
    all.push(...builder());
  }
  if (!selectedCase) {
    return all;
  }
  return all.filter((c) => c.id === selectedCase || c.id.includes(selectedCase));
}
