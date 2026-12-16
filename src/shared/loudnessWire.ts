export interface LoudnessProfileWire {
  timeSec: ArrayBufferLike;
  momentaryLufs: ArrayBufferLike;
  shortTermLufs: ArrayBufferLike;
  truePeakDbTp: ArrayBufferLike;
  integratedLufs: number;
  loudnessRangeLu: number;
  maxTruePeakDbTp: number;
  plrLu: number;
}

export interface DecodedLoudnessProfile {
  timeSec: Float32Array;
  momentaryLufs: Float32Array;
  shortTermLufs: Float32Array;
  truePeakDbTp: Float32Array;
  integratedLufs: number;
  loudnessRangeLu: number;
  maxTruePeakDbTp: number;
  plrLu: number;
}

export function loudnessProfileFromWire(
  wire: LoudnessProfileWire,
): DecodedLoudnessProfile {
  return {
    timeSec: new Float32Array(wire.timeSec),
    momentaryLufs: new Float32Array(wire.momentaryLufs),
    shortTermLufs: new Float32Array(wire.shortTermLufs),
    truePeakDbTp: new Float32Array(wire.truePeakDbTp),
    integratedLufs: wire.integratedLufs,
    loudnessRangeLu: wire.loudnessRangeLu,
    maxTruePeakDbTp: wire.maxTruePeakDbTp,
    plrLu: wire.plrLu,
  };
}
