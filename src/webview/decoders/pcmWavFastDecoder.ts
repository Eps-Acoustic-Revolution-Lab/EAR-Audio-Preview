import {
  IAudioDecoder,
  PrecomputedMinMax,
  PrecomputedPeaks,
} from "./audioDecoderInterface";

export const WAV_PEAK_BLOCK_SIZE = 256;

const RIFF_FOURCC = 0x46464952;
const WAVE_FOURCC = 0x45564157;
const FMT_FOURCC = 0x20746d66;
const DATA_FOURCC = 0x61746164;

const FORMAT_PCM = 1;
const FORMAT_IEEE_FLOAT = 3;
const FORMAT_EXTENSIBLE = 0xfffe;

const MIN_SUPPORTED_SAMPLE_RATE = 8000;
const MAX_SUPPORTED_SAMPLE_RATE = 192000;
const MAX_SUPPORTED_CHANNELS = 64;

const INV_U8 = 1 / 128;
const INV_I16 = 1 / 32768;
const INV_I24 = 1 / 8388608;
const INV_I32 = 1 / 2147483648;

const EXTENSIBLE_GUID_TAIL = new Uint8Array([
  0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b,
  0x71,
]);

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

export type PcmWavSampleFormat = "u8" | "i16" | "i24" | "i32" | "f32";

export interface PcmWavHeader {
  readonly sampleFormat: PcmWavSampleFormat;
  readonly numChannels: number;
  readonly sampleRate: number;
  readonly bitsPerSample: number;
  readonly blockAlign: number;
  readonly dataOffset: number;
  readonly dataSize: number;
  readonly frameCount: number;
}

interface ParsedFmt {
  readonly sampleFormat: PcmWavSampleFormat;
  readonly numChannels: number;
  readonly sampleRate: number;
  readonly bitsPerSample: number;
  readonly blockAlign: number;
}

interface DecodeResult {
  readonly channels: Float32Array[];
  readonly precomputedMinMax: PrecomputedMinMax;
  readonly precomputedPeaks: PrecomputedPeaks;
}

function matchesExtensibleGuidTail(data: Uint8Array, offset: number): boolean {
  for (let i = 0; i < EXTENSIBLE_GUID_TAIL.length; i++) {
    if (data[offset + i] !== EXTENSIBLE_GUID_TAIL[i]) {
      return false;
    }
  }
  return true;
}

function resolveSampleFormat(
  formatCode: number,
  bitsPerSample: number,
): PcmWavSampleFormat | null {
  if (formatCode === FORMAT_PCM) {
    if (bitsPerSample === 8) {
      return "u8";
    }
    if (bitsPerSample === 16) {
      return "i16";
    }
    if (bitsPerSample === 24) {
      return "i24";
    }
    if (bitsPerSample === 32) {
      return "i32";
    }
    return null;
  }
  if (formatCode === FORMAT_IEEE_FLOAT && bitsPerSample === 32) {
    return "f32";
  }
  return null;
}

function parseFmtChunk(
  data: Uint8Array,
  view: DataView,
  payloadStart: number,
  chunkSize: number,
): ParsedFmt | null {
  if (chunkSize < 16) {
    return null;
  }
  const rawFormat = view.getUint16(payloadStart, true);
  const numChannels = view.getUint16(payloadStart + 2, true);
  const sampleRate = view.getUint32(payloadStart + 4, true);
  const blockAlign = view.getUint16(payloadStart + 12, true);
  const bitsPerSample = view.getUint16(payloadStart + 14, true);

  if (
    numChannels < 1 ||
    numChannels > MAX_SUPPORTED_CHANNELS ||
    sampleRate < MIN_SUPPORTED_SAMPLE_RATE ||
    sampleRate > MAX_SUPPORTED_SAMPLE_RATE
  ) {
    return null;
  }

  let effectiveFormat = rawFormat;
  if (rawFormat === FORMAT_EXTENSIBLE) {
    if (chunkSize < 40) {
      return null;
    }
    const cbSize = view.getUint16(payloadStart + 16, true);
    const validBits = view.getUint16(payloadStart + 18, true);
    if (cbSize < 22 || validBits > bitsPerSample) {
      return null;
    }
    effectiveFormat = view.getUint16(payloadStart + 24, true);
    if (!matchesExtensibleGuidTail(data, payloadStart + 26)) {
      return null;
    }
  }

  const sampleFormat = resolveSampleFormat(effectiveFormat, bitsPerSample);
  if (!sampleFormat) {
    return null;
  }

  const expectedBlockAlign = numChannels * (bitsPerSample / 8);
  if (blockAlign !== expectedBlockAlign || blockAlign <= 0) {
    return null;
  }

  return {
    sampleFormat,
    numChannels,
    sampleRate,
    bitsPerSample,
    blockAlign,
  };
}

export function parsePcmWavHeader(data: Uint8Array): PcmWavHeader | null {
  if (data.byteLength < 12) {
    return null;
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (
    view.getUint32(0, true) !== RIFF_FOURCC ||
    view.getUint32(8, true) !== WAVE_FOURCC
  ) {
    return null;
  }

  let fmt: ParsedFmt | null = null;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= data.byteLength) {
    const chunkId = view.getUint32(offset, true);
    const chunkSize = view.getUint32(offset + 4, true);
    const payloadStart = offset + 8;

    if (
      chunkSize === 0xffffffff ||
      payloadStart + chunkSize > data.byteLength
    ) {
      return null;
    }

    if (chunkId === FMT_FOURCC && fmt === null) {
      fmt = parseFmtChunk(data, view, payloadStart, chunkSize);
      if (!fmt) {
        return null;
      }
    } else if (chunkId === DATA_FOURCC && dataOffset < 0) {
      dataOffset = payloadStart;
      dataSize = chunkSize;
    }

    if (fmt !== null && dataOffset >= 0) {
      break;
    }
    offset = payloadStart + chunkSize + (chunkSize & 1);
  }

  if (!fmt || dataOffset < 0 || dataSize <= 0) {
    return null;
  }
  if (dataSize % fmt.blockAlign !== 0) {
    return null;
  }

  const frameCount = dataSize / fmt.blockAlign;
  return {
    sampleFormat: fmt.sampleFormat,
    numChannels: fmt.numChannels,
    sampleRate: fmt.sampleRate,
    bitsPerSample: fmt.bitsPerSample,
    blockAlign: fmt.blockAlign,
    dataOffset,
    dataSize,
    frameCount,
  };
}

function decodePcm16MonoAligned(
  pcm: Int16Array,
  frameCount: number,
  blockSize: number,
): DecodeResult {
  const ch0 = new Float32Array(frameCount);
  const blockCount = Math.ceil(frameCount / blockSize);
  const min0 = new Float32Array(blockCount);
  const max0 = new Float32Array(blockCount);
  let globalMin = Number.POSITIVE_INFINITY;
  let globalMax = Number.NEGATIVE_INFINITY;

  for (let b = 0; b < blockCount; b++) {
    const start = b * blockSize;
    const end = Math.min(start + blockSize, frameCount);
    let bMin = Number.POSITIVE_INFINITY;
    let bMax = Number.NEGATIVE_INFINITY;
    for (let i = start; i < end; i++) {
      const v = pcm[i] * INV_I16;
      ch0[i] = v;
      if (v < bMin) {
        bMin = v;
      }
      if (v > bMax) {
        bMax = v;
      }
    }
    min0[b] = bMin;
    max0[b] = bMax;
    if (bMin < globalMin) {
      globalMin = bMin;
    }
    if (bMax > globalMax) {
      globalMax = bMax;
    }
  }

  return {
    channels: [ch0],
    precomputedMinMax: { min: globalMin, max: globalMax },
    precomputedPeaks: { blockSize, mins: [min0], maxs: [max0] },
  };
}

function decodePcm16StereoAligned(
  pcm: Int16Array,
  frameCount: number,
  blockSize: number,
): DecodeResult {
  const ch0 = new Float32Array(frameCount);
  const ch1 = new Float32Array(frameCount);
  const blockCount = Math.ceil(frameCount / blockSize);
  const min0 = new Float32Array(blockCount);
  const max0 = new Float32Array(blockCount);
  const min1 = new Float32Array(blockCount);
  const max1 = new Float32Array(blockCount);
  let globalMin = Number.POSITIVE_INFINITY;
  let globalMax = Number.NEGATIVE_INFINITY;

  for (let b = 0; b < blockCount; b++) {
    const start = b * blockSize;
    const end = Math.min(start + blockSize, frameCount);
    let bMin0 = Number.POSITIVE_INFINITY;
    let bMax0 = Number.NEGATIVE_INFINITY;
    let bMin1 = Number.POSITIVE_INFINITY;
    let bMax1 = Number.NEGATIVE_INFINITY;
    let p = start * 2;
    for (let i = start; i < end; i++) {
      const v0 = pcm[p] * INV_I16;
      const v1 = pcm[p + 1] * INV_I16;
      ch0[i] = v0;
      ch1[i] = v1;
      if (v0 < bMin0) {
        bMin0 = v0;
      }
      if (v0 > bMax0) {
        bMax0 = v0;
      }
      if (v1 < bMin1) {
        bMin1 = v1;
      }
      if (v1 > bMax1) {
        bMax1 = v1;
      }
      p += 2;
    }
    min0[b] = bMin0;
    max0[b] = bMax0;
    min1[b] = bMin1;
    max1[b] = bMax1;
    if (bMin0 < globalMin) {
      globalMin = bMin0;
    }
    if (bMax0 > globalMax) {
      globalMax = bMax0;
    }
    if (bMin1 < globalMin) {
      globalMin = bMin1;
    }
    if (bMax1 > globalMax) {
      globalMax = bMax1;
    }
  }

  return {
    channels: [ch0, ch1],
    precomputedMinMax: { min: globalMin, max: globalMax },
    precomputedPeaks: { blockSize, mins: [min0, min1], maxs: [max0, max1] },
  };
}

function decodeChannelStrided(
  readSample: (sampleIndex: number) => number,
  frameCount: number,
  numChannels: number,
  ch: number,
  blockSize: number,
): {
  samples: Float32Array;
  mins: Float32Array;
  maxs: Float32Array;
  min: number;
  max: number;
} {
  const out = new Float32Array(frameCount);
  const blockCount = Math.ceil(frameCount / blockSize);
  const mins = new Float32Array(blockCount);
  const maxs = new Float32Array(blockCount);
  let chMin = Number.POSITIVE_INFINITY;
  let chMax = Number.NEGATIVE_INFINITY;

  for (let b = 0; b < blockCount; b++) {
    const start = b * blockSize;
    const end = Math.min(start + blockSize, frameCount);
    let bMin = Number.POSITIVE_INFINITY;
    let bMax = Number.NEGATIVE_INFINITY;
    let sampleIdx = start * numChannels + ch;
    for (let i = start; i < end; i++) {
      const v = readSample(sampleIdx);
      out[i] = v;
      if (v < bMin) {
        bMin = v;
      }
      if (v > bMax) {
        bMax = v;
      }
      sampleIdx += numChannels;
    }
    mins[b] = bMin;
    maxs[b] = bMax;
    if (bMin < chMin) {
      chMin = bMin;
    }
    if (bMax > chMax) {
      chMax = bMax;
    }
  }

  return { samples: out, mins, maxs, min: chMin, max: chMax };
}

function createSampleReader(
  data: Uint8Array,
  header: PcmWavHeader,
): (sampleIndex: number) => number {
  const { sampleFormat, dataOffset, frameCount, numChannels } = header;
  const totalSamples = frameCount * numChannels;
  const absOffset = data.byteOffset + dataOffset;

  if (sampleFormat === "u8") {
    return (idx) => (data[dataOffset + idx] - 128) * INV_U8;
  }

  if (sampleFormat === "i16") {
    if (IS_LITTLE_ENDIAN && (absOffset & 1) === 0) {
      const pcm = new Int16Array(data.buffer, absOffset, totalSamples);
      return (idx) => pcm[idx] * INV_I16;
    }
    const view = new DataView(data.buffer, absOffset, header.dataSize);
    return (idx) => view.getInt16(idx * 2, true) * INV_I16;
  }

  if (sampleFormat === "i24") {
    return (idx) => {
      const p = dataOffset + idx * 3;
      const raw =
        ((data[p] | (data[p + 1] << 8) | (data[p + 2] << 16)) << 8) >> 8;
      return raw * INV_I24;
    };
  }

  if (sampleFormat === "i32") {
    if (IS_LITTLE_ENDIAN && (absOffset & 3) === 0) {
      const pcm = new Int32Array(data.buffer, absOffset, totalSamples);
      return (idx) => Math.fround(pcm[idx] * INV_I32);
    }
    const view = new DataView(data.buffer, absOffset, header.dataSize);
    return (idx) => Math.fround(view.getInt32(idx * 4, true) * INV_I32);
  }

  if (IS_LITTLE_ENDIAN && (absOffset & 3) === 0) {
    const pcm = new Float32Array(data.buffer, absOffset, totalSamples);
    return (idx) => pcm[idx];
  }
  const view = new DataView(data.buffer, absOffset, header.dataSize);
  return (idx) => view.getFloat32(idx * 4, true);
}

function decodePcmWavPayload(
  data: Uint8Array,
  header: PcmWavHeader,
  blockSize: number,
): DecodeResult {
  const { sampleFormat, numChannels, frameCount, dataOffset } = header;
  const absOffset = data.byteOffset + dataOffset;

  if (sampleFormat === "i16" && IS_LITTLE_ENDIAN && (absOffset & 1) === 0) {
    const pcm = new Int16Array(
      data.buffer,
      absOffset,
      frameCount * numChannels,
    );
    if (numChannels === 1) {
      return decodePcm16MonoAligned(pcm, frameCount, blockSize);
    }
    if (numChannels === 2) {
      return decodePcm16StereoAligned(pcm, frameCount, blockSize);
    }
  }

  const readSample = createSampleReader(data, header);
  const channels: Float32Array[] = new Array(numChannels);
  const mins: Float32Array[] = new Array(numChannels);
  const maxs: Float32Array[] = new Array(numChannels);
  let globalMin = Number.POSITIVE_INFINITY;
  let globalMax = Number.NEGATIVE_INFINITY;

  for (let ch = 0; ch < numChannels; ch++) {
    const res = decodeChannelStrided(
      readSample,
      frameCount,
      numChannels,
      ch,
      blockSize,
    );
    channels[ch] = res.samples;
    mins[ch] = res.mins;
    maxs[ch] = res.maxs;
    if (res.min < globalMin) {
      globalMin = res.min;
    }
    if (res.max > globalMax) {
      globalMax = res.max;
    }
  }

  return {
    channels,
    precomputedMinMax: { min: globalMin, max: globalMax },
    precomputedPeaks: { blockSize, mins, maxs },
  };
}

export class PcmWavFastDecoder implements IAudioDecoder {
  private _samples: Float32Array[];
  private _precomputedMinMax: PrecomputedMinMax | undefined;
  private _precomputedPeaks: PrecomputedPeaks | undefined;
  private readonly _numChannels: number;
  private readonly _sampleRate: number;
  private readonly _length: number;
  private readonly _bitDepth: number;
  private readonly _fileSize: number;
  private readonly _format: string;

  private constructor(
    header: PcmWavHeader,
    result: DecodeResult,
    fileSize: number,
    ext: string,
  ) {
    this._numChannels = header.numChannels;
    this._sampleRate = header.sampleRate;
    this._length = header.frameCount;
    this._bitDepth = header.bitsPerSample;
    this._fileSize = fileSize;
    this._format = ext.toUpperCase();
    this._samples = result.channels;
    this._precomputedMinMax = result.precomputedMinMax;
    this._precomputedPeaks = result.precomputedPeaks;
  }

  public static tryDecode(
    data: Uint8Array,
    ext = "wav",
    blockSize = WAV_PEAK_BLOCK_SIZE,
  ): PcmWavFastDecoder | null {
    const header = parsePcmWavHeader(data);
    if (!header) {
      return null;
    }
    const result = decodePcmWavPayload(data, header, blockSize);
    return new PcmWavFastDecoder(header, result, data.byteLength, ext);
  }

  get numChannels(): number {
    return this._numChannels;
  }
  get sampleRate(): number {
    return this._sampleRate;
  }
  get sourceSampleRate(): number | null {
    return this._sampleRate;
  }
  get duration(): number {
    return this._sampleRate > 0 ? this._length / this._sampleRate : 0;
  }
  get length(): number {
    return this._length;
  }
  get format(): string {
    return this._format;
  }
  get encoding(): string {
    return "PCM";
  }
  get bitDepth(): number | null {
    return this._bitDepth;
  }
  get fileSize(): number {
    return this._fileSize;
  }
  get samples(): Float32Array[] {
    return this._samples;
  }
  get precomputedMinMax(): PrecomputedMinMax | undefined {
    return this._precomputedMinMax;
  }
  get precomputedPeaks(): PrecomputedPeaks | undefined {
    return this._precomputedPeaks;
  }

  public readAudioInfo(): void {
    return;
  }

  public decode(): void {
    return;
  }

  public dispose(): void {
    this._samples = [];
    this._precomputedMinMax = undefined;
    this._precomputedPeaks = undefined;
  }
}
