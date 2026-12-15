export interface PrecomputedMinMax {
  readonly min: number;
  readonly max: number;
}

export interface PrecomputedPeaks {
  readonly blockSize: number;
  readonly mins: Float32Array[];
  readonly maxs: Float32Array[];
}

export interface IAudioDecoder {
  readonly numChannels: number;
  readonly sampleRate: number;
  readonly sourceSampleRate?: number | null;
  readonly duration: number;
  readonly length: number;
  readonly format: string;
  readonly encoding: string;
  readonly bitDepth: number | null;
  readonly fileSize: number;
  readonly samples: Float32Array[];
  readonly precomputedMinMax?: PrecomputedMinMax;
  readonly precomputedPeaks?: PrecomputedPeaks;
  readAudioInfo(): void;
  decode(): void;
  dispose(): void;
}

export type DecodedAudio = IAudioDecoder;
