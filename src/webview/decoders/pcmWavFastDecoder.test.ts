import { MockAudioBuffer } from "../../__mocks__/helper";
import AnalyzeSettingsService from "../services/analyzeSettingsService";
import {
  PcmWavFastDecoder,
  WAV_PEAK_BLOCK_SIZE,
  parsePcmWavHeader,
} from "./pcmWavFastDecoder";

const KSDATAFORMAT_TAIL = [
  0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b,
  0x71,
];

interface WavChunkSpec {
  id: string;
  payload: Uint8Array;
}

function writeFourCC(target: Uint8Array, offset: number, fourcc: string): void {
  for (let i = 0; i < 4; i++) {
    target[offset + i] = fourcc.charCodeAt(i);
  }
}

function buildRiffWav(chunks: WavChunkSpec[], riffFourCC = "RIFF"): Uint8Array {
  let bodyLen = 4;
  for (const chunk of chunks) {
    bodyLen += 8 + chunk.payload.byteLength + (chunk.payload.byteLength & 1);
  }
  const out = new Uint8Array(8 + bodyLen);
  const view = new DataView(out.buffer);
  writeFourCC(out, 0, riffFourCC);
  view.setUint32(4, bodyLen, true);
  writeFourCC(out, 8, "WAVE");
  let offset = 12;
  for (const chunk of chunks) {
    writeFourCC(out, offset, chunk.id);
    view.setUint32(offset + 4, chunk.payload.byteLength, true);
    out.set(chunk.payload, offset + 8);
    offset += 8 + chunk.payload.byteLength + (chunk.payload.byteLength & 1);
  }
  return out;
}

function buildFmtPayload(options: {
  formatCode: number;
  numChannels: number;
  sampleRate: number;
  bitsPerSample: number;
  blockAlign?: number;
  extensibleSubFormat?: number;
  extensibleGuidTail?: number[];
  validBits?: number;
}): Uint8Array {
  const isExt = options.formatCode === 0xfffe;
  const payload = new Uint8Array(isExt ? 40 : 16);
  const view = new DataView(payload.buffer);
  const blockAlign =
    options.blockAlign ?? options.numChannels * (options.bitsPerSample / 8);
  view.setUint16(0, options.formatCode, true);
  view.setUint16(2, options.numChannels, true);
  view.setUint32(4, options.sampleRate, true);
  view.setUint32(8, options.sampleRate * blockAlign, true);
  view.setUint16(12, blockAlign, true);
  view.setUint16(14, options.bitsPerSample, true);
  if (isExt) {
    view.setUint16(16, 22, true);
    view.setUint16(18, options.validBits ?? options.bitsPerSample, true);
    view.setUint32(20, 0, true);
    view.setUint16(24, options.extensibleSubFormat ?? 1, true);
    const tail = options.extensibleGuidTail ?? KSDATAFORMAT_TAIL;
    payload.set(tail, 26);
  }
  return payload;
}

function encodeInterleavedSamples(
  format: "u8" | "i16" | "i24" | "i32" | "f32",
  rawChannels: number[][],
): Uint8Array {
  const numChannels = rawChannels.length;
  const frameCount = rawChannels[0].length;
  const bytesPerSample =
    format === "u8" ? 1 : format === "i16" ? 2 : format === "i24" ? 3 : 4;
  const out = new Uint8Array(frameCount * numChannels * bytesPerSample);
  const view = new DataView(out.buffer);
  let bytePos = 0;
  for (let f = 0; f < frameCount; f++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const val = rawChannels[ch][f];
      if (format === "u8") {
        out[bytePos] = val & 0xff;
      } else if (format === "i16") {
        view.setInt16(bytePos, val, true);
      } else if (format === "i24") {
        const u24 = val < 0 ? val + 0x1000000 : val;
        out[bytePos] = u24 & 0xff;
        out[bytePos + 1] = (u24 >> 8) & 0xff;
        out[bytePos + 2] = (u24 >> 16) & 0xff;
      } else if (format === "i32") {
        view.setInt32(bytePos, val, true);
      } else {
        view.setFloat32(bytePos, val, true);
      }
      bytePos += bytesPerSample;
    }
  }
  return out;
}

function scanMinMax(channels: Float32Array[]): { min: number; max: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      if (ch[i] < min) {
        min = ch[i];
      }
      if (ch[i] > max) {
        max = ch[i];
      }
    }
  }
  return { min, max };
}

describe("PcmWavFastDecoder", () => {
  test("decodes 8-bit unsigned PCM with exact Web Audio normalization and no AudioContext", () => {
    const audioContextSpy = jest.fn();
    const originalAudioContext = globalThis.AudioContext;
    globalThis.AudioContext = audioContextSpy as unknown as typeof AudioContext;
    try {
      const raw = [
        [0, 64, 128, 192, 255],
        [255, 128, 1, 127, 0],
      ];
      const wav = buildRiffWav([
        {
          id: "fmt ",
          payload: buildFmtPayload({
            formatCode: 1,
            numChannels: 2,
            sampleRate: 44100,
            bitsPerSample: 8,
          }),
        },
        { id: "data", payload: encodeInterleavedSamples("u8", raw) },
      ]);

      const decoder = PcmWavFastDecoder.tryDecode(wav);
      expect(decoder).not.toBeNull();
      expect(audioContextSpy).not.toHaveBeenCalled();
      expect(decoder.numChannels).toBe(2);
      expect(decoder.sampleRate).toBe(44100);
      expect(decoder.sourceSampleRate).toBe(44100);
      expect(decoder.length).toBe(5);
      expect(decoder.duration).toBeCloseTo(5 / 44100, 10);
      expect(decoder.bitDepth).toBe(8);
      expect(decoder.format).toBe("WAV");
      expect(decoder.encoding).toBe("PCM");
      expect(decoder.fileSize).toBe(wav.byteLength);

      for (let ch = 0; ch < 2; ch++) {
        for (let i = 0; i < 5; i++) {
          expect(decoder.samples[ch][i]).toBe((raw[ch][i] - 128) / 128);
        }
      }
      expect(decoder.precomputedMinMax).toEqual(scanMinMax(decoder.samples));
      decoder.dispose();
      expect(decoder.samples).toEqual([]);
    } finally {
      globalThis.AudioContext = originalAudioContext;
    }
  });

  test("decodes 16-bit signed LE PCM mono, stereo, multichannel, and unaligned byteOffset bit-exactly", () => {
    const monoRaw = [[-32768, -16384, -1, 0, 1, 16384, 32767]];
    const monoWav = buildRiffWav([
      {
        id: "fmt ",
        payload: buildFmtPayload({
          formatCode: 1,
          numChannels: 1,
          sampleRate: 48000,
          bitsPerSample: 16,
        }),
      },
      { id: "data", payload: encodeInterleavedSamples("i16", monoRaw) },
    ]);
    const monoDec = PcmWavFastDecoder.tryDecode(monoWav);
    expect(monoDec).not.toBeNull();
    expect(Array.from(monoDec.samples[0])).toEqual(
      monoRaw[0].map((v) => v / 32768),
    );
    expect(monoDec.precomputedMinMax).toEqual({
      min: -1,
      max: 32767 / 32768,
    });

    const stereoRaw = [
      [-32768, 0, 12345, -23456],
      [32767, -1, -12345, 23456],
    ];
    const stereoWav = buildRiffWav([
      {
        id: "fmt ",
        payload: buildFmtPayload({
          formatCode: 1,
          numChannels: 2,
          sampleRate: 48000,
          bitsPerSample: 16,
        }),
      },
      { id: "data", payload: encodeInterleavedSamples("i16", stereoRaw) },
    ]);
    const stereoDec = PcmWavFastDecoder.tryDecode(stereoWav);
    expect(stereoDec).not.toBeNull();
    for (let ch = 0; ch < 2; ch++) {
      expect(Array.from(stereoDec.samples[ch])).toEqual(
        stereoRaw[ch].map((v) => v / 32768),
      );
    }

    const padded = new Uint8Array(stereoWav.byteLength + 1);
    padded.set(stereoWav, 1);
    const unalignedView = padded.subarray(1);
    const unalignedDec = PcmWavFastDecoder.tryDecode(unalignedView);
    expect(unalignedDec).not.toBeNull();
    expect(unalignedDec.samples[0]).toEqual(stereoDec.samples[0]);
    expect(unalignedDec.samples[1]).toEqual(stereoDec.samples[1]);

    const multiRaw = [
      [-32768, 100],
      [0, -200],
      [16384, 300],
      [32767, -400],
    ];
    const multiWav = buildRiffWav([
      {
        id: "fmt ",
        payload: buildFmtPayload({
          formatCode: 1,
          numChannels: 4,
          sampleRate: 96000,
          bitsPerSample: 16,
        }),
      },
      { id: "data", payload: encodeInterleavedSamples("i16", multiRaw) },
    ]);
    const multiDec = PcmWavFastDecoder.tryDecode(multiWav);
    expect(multiDec).not.toBeNull();
    expect(multiDec.numChannels).toBe(4);
    for (let ch = 0; ch < 4; ch++) {
      expect(Array.from(multiDec.samples[ch])).toEqual(
        multiRaw[ch].map((v) => v / 32768),
      );
    }
  });

  test("decodes 24-bit signed LE PCM bit-exactly across negative and positive extremes", () => {
    const raw = [
      [-8388608, -4194304, -1, 0, 1, 4194304, 8388607],
      [8388607, -1234567, 0, 7654321, -8388608, 123, -123],
    ];
    const wav = buildRiffWav([
      {
        id: "fmt ",
        payload: buildFmtPayload({
          formatCode: 1,
          numChannels: 2,
          sampleRate: 48000,
          bitsPerSample: 24,
        }),
      },
      { id: "data", payload: encodeInterleavedSamples("i24", raw) },
    ]);
    const dec = PcmWavFastDecoder.tryDecode(wav);
    expect(dec).not.toBeNull();
    expect(dec.bitDepth).toBe(24);
    for (let ch = 0; ch < 2; ch++) {
      expect(Array.from(dec.samples[ch])).toEqual(
        raw[ch].map((v) => v / 8388608),
      );
    }
    expect(dec.precomputedMinMax).toEqual(scanMinMax(dec.samples));
  });

  test("decodes 32-bit signed LE PCM and 32-bit IEEE float bit-exactly (aligned and unaligned)", () => {
    const i32Raw = [
      [-2147483648, -1073741824, -1, 0, 1, 1073741824, 2147483647],
    ];
    const i32Wav = buildRiffWav([
      {
        id: "fmt ",
        payload: buildFmtPayload({
          formatCode: 1,
          numChannels: 1,
          sampleRate: 48000,
          bitsPerSample: 32,
        }),
      },
      { id: "data", payload: encodeInterleavedSamples("i32", i32Raw) },
    ]);
    const i32Dec = PcmWavFastDecoder.tryDecode(i32Wav);
    expect(i32Dec).not.toBeNull();
    expect(i32Dec.bitDepth).toBe(32);
    expect(Array.from(i32Dec.samples[0])).toEqual(
      i32Raw[0].map((v) => Math.fround(v / 2147483648)),
    );
    expect(i32Dec.precomputedMinMax).toEqual(scanMinMax(i32Dec.samples));

    const f32Raw = [
      [-1.5, -0.5, 0, 0.25, 1.25],
      [0.75, -0.125, 0.5, -1.0, 0.0],
    ];
    const f32Wav = buildRiffWav([
      {
        id: "fmt ",
        payload: buildFmtPayload({
          formatCode: 3,
          numChannels: 2,
          sampleRate: 48000,
          bitsPerSample: 32,
        }),
      },
      { id: "data", payload: encodeInterleavedSamples("f32", f32Raw) },
    ]);
    const f32Dec = PcmWavFastDecoder.tryDecode(f32Wav);
    expect(f32Dec).not.toBeNull();
    expect(Array.from(f32Dec.samples[0])).toEqual(f32Raw[0].map(Math.fround));
    expect(Array.from(f32Dec.samples[1])).toEqual(f32Raw[1].map(Math.fround));
    expect(f32Dec.precomputedMinMax).toEqual(scanMinMax(f32Dec.samples));

    const shifted = new Uint8Array(f32Wav.byteLength + 2);
    shifted.set(f32Wav, 2);
    const unalignedF32 = PcmWavFastDecoder.tryDecode(shifted.subarray(2));
    expect(unalignedF32).not.toBeNull();
    expect(unalignedF32.samples[0]).toEqual(f32Dec.samples[0]);
    expect(unalignedF32.samples[1]).toEqual(f32Dec.samples[1]);
  });

  test("decodes WAVE_FORMAT_EXTENSIBLE (0xFFFE) for PCM and IEEE Float and skips odd-sized metadata chunks", () => {
    const rawPcm = [
      [-8388608, 0, 8388607],
      [4194304, -4194304, 1],
      [0, 1000, -1000],
      [-500, 500, 250],
    ];
    const extPcmWav = buildRiffWav([
      { id: "JUNK", payload: new Uint8Array(7) },
      { id: "bext", payload: new Uint8Array(13) },
      {
        id: "fmt ",
        payload: buildFmtPayload({
          formatCode: 0xfffe,
          numChannels: 4,
          sampleRate: 48000,
          bitsPerSample: 24,
          extensibleSubFormat: 1,
        }),
      },
      { id: "LIST", payload: new Uint8Array(11) },
      { id: "fact", payload: new Uint8Array(4) },
      { id: "data", payload: encodeInterleavedSamples("i24", rawPcm) },
    ]);
    const extPcmDec = PcmWavFastDecoder.tryDecode(extPcmWav);
    expect(extPcmDec).not.toBeNull();
    expect(extPcmDec.numChannels).toBe(4);
    expect(extPcmDec.bitDepth).toBe(24);
    for (let ch = 0; ch < 4; ch++) {
      expect(Array.from(extPcmDec.samples[ch])).toEqual(
        rawPcm[ch].map((v) => v / 8388608),
      );
    }

    const rawF32 = [
      [-0.75, 0.25],
      [0.5, -0.5],
    ];
    const extF32Wav = buildRiffWav([
      { id: "data", payload: encodeInterleavedSamples("f32", rawF32) },
      {
        id: "fmt ",
        payload: buildFmtPayload({
          formatCode: 0xfffe,
          numChannels: 2,
          sampleRate: 44100,
          bitsPerSample: 32,
          extensibleSubFormat: 3,
        }),
      },
    ]);
    const extF32Dec = PcmWavFastDecoder.tryDecode(extF32Wav);
    expect(extF32Dec).not.toBeNull();
    expect(Array.from(extF32Dec.samples[0])).toEqual(rawF32[0]);
    expect(Array.from(extF32Dec.samples[1])).toEqual(rawF32[1]);
  });

  test("computes exact coarse peak pyramid across multiple blocks including partial tail block", () => {
    const frameCount = WAV_PEAK_BLOCK_SIZE * 3 + 73;
    const ch0 = new Array<number>(frameCount);
    const ch1 = new Array<number>(frameCount);
    for (let i = 0; i < frameCount; i++) {
      ch0[i] = Math.round(Math.sin(i * 0.13) * 25000);
      ch1[i] = Math.round(Math.cos(i * 0.07) * 20000);
    }
    ch0[WAV_PEAK_BLOCK_SIZE + 17] = -32768;
    ch1[WAV_PEAK_BLOCK_SIZE * 3 + 50] = 32767;

    const wav = buildRiffWav([
      {
        id: "fmt ",
        payload: buildFmtPayload({
          formatCode: 1,
          numChannels: 2,
          sampleRate: 48000,
          bitsPerSample: 16,
        }),
      },
      { id: "data", payload: encodeInterleavedSamples("i16", [ch0, ch1]) },
    ]);

    const dec = PcmWavFastDecoder.tryDecode(wav);
    expect(dec).not.toBeNull();
    const peaks = dec.precomputedPeaks;
    expect(peaks).toBeDefined();
    expect(peaks.blockSize).toBe(WAV_PEAK_BLOCK_SIZE);
    expect(peaks.mins[0].length).toBe(4);
    expect(peaks.maxs[1].length).toBe(4);

    for (let ch = 0; ch < 2; ch++) {
      const samples = dec.samples[ch];
      for (let b = 0; b < 4; b++) {
        const start = b * WAV_PEAK_BLOCK_SIZE;
        const end = Math.min(start + WAV_PEAK_BLOCK_SIZE, frameCount);
        let lo = Number.POSITIVE_INFINITY;
        let hi = Number.NEGATIVE_INFINITY;
        for (let i = start; i < end; i++) {
          if (samples[i] < lo) {
            lo = samples[i];
          }
          if (samples[i] > hi) {
            hi = samples[i];
          }
        }
        expect(peaks.mins[ch][b]).toBe(lo);
        expect(peaks.maxs[ch][b]).toBe(hi);
      }
    }
    expect(dec.precomputedMinMax).toEqual(scanMinMax(dec.samples));
  });

  test("returns null cleanly for compressed, RF64, unsupported, or malformed WAVs", () => {
    const adpcm = buildRiffWav([
      {
        id: "fmt ",
        payload: buildFmtPayload({
          formatCode: 2,
          numChannels: 1,
          sampleRate: 44100,
          bitsPerSample: 4,
          blockAlign: 256,
        }),
      },
      { id: "data", payload: new Uint8Array(256) },
    ]);
    expect(PcmWavFastDecoder.tryDecode(adpcm)).toBeNull();

    const mulaw = buildRiffWav([
      {
        id: "fmt ",
        payload: buildFmtPayload({
          formatCode: 7,
          numChannels: 1,
          sampleRate: 8000,
          bitsPerSample: 8,
        }),
      },
      { id: "data", payload: new Uint8Array(16) },
    ]);
    expect(PcmWavFastDecoder.tryDecode(mulaw)).toBeNull();

    const alaw = buildRiffWav([
      {
        id: "fmt ",
        payload: buildFmtPayload({
          formatCode: 6,
          numChannels: 1,
          sampleRate: 8000,
          bitsPerSample: 8,
        }),
      },
      { id: "data", payload: new Uint8Array(16) },
    ]);
    expect(PcmWavFastDecoder.tryDecode(alaw)).toBeNull();

    const mp3InWav = buildRiffWav([
      {
        id: "fmt ",
        payload: buildFmtPayload({
          formatCode: 85,
          numChannels: 2,
          sampleRate: 44100,
          bitsPerSample: 16,
        }),
      },
      { id: "data", payload: new Uint8Array(64) },
    ]);
    expect(PcmWavFastDecoder.tryDecode(mp3InWav)).toBeNull();

    const rf64 = buildRiffWav(
      [
        {
          id: "fmt ",
          payload: buildFmtPayload({
            formatCode: 1,
            numChannels: 1,
            sampleRate: 48000,
            bitsPerSample: 16,
          }),
        },
        { id: "data", payload: new Uint8Array(32) },
      ],
      "RF64",
    );
    expect(PcmWavFastDecoder.tryDecode(rf64)).toBeNull();

    const badExtGuid = buildRiffWav([
      {
        id: "fmt ",
        payload: buildFmtPayload({
          formatCode: 0xfffe,
          numChannels: 2,
          sampleRate: 48000,
          bitsPerSample: 16,
          extensibleSubFormat: 1,
          extensibleGuidTail: KSDATAFORMAT_TAIL.map((v, i) =>
            i === 0 ? 0xff : v,
          ),
        }),
      },
      { id: "data", payload: new Uint8Array(32) },
    ]);
    expect(PcmWavFastDecoder.tryDecode(badExtGuid)).toBeNull();

    const validWav = buildRiffWav([
      {
        id: "fmt ",
        payload: buildFmtPayload({
          formatCode: 1,
          numChannels: 2,
          sampleRate: 48000,
          bitsPerSample: 16,
        }),
      },
      { id: "data", payload: new Uint8Array(16) },
    ]);
    expect(parsePcmWavHeader(validWav.subarray(0, 20))).toBeNull();
    expect(
      parsePcmWavHeader(validWav.subarray(0, validWav.byteLength - 4)),
    ).toBeNull();

    const partialFrame = buildRiffWav([
      {
        id: "fmt ",
        payload: buildFmtPayload({
          formatCode: 1,
          numChannels: 2,
          sampleRate: 48000,
          bitsPerSample: 16,
        }),
      },
      { id: "data", payload: new Uint8Array(6) },
    ]);
    expect(PcmWavFastDecoder.tryDecode(partialFrame)).toBeNull();

    const emptyData = buildRiffWav([
      {
        id: "fmt ",
        payload: buildFmtPayload({
          formatCode: 1,
          numChannels: 1,
          sampleRate: 48000,
          bitsPerSample: 16,
        }),
      },
      { id: "data", payload: new Uint8Array(0) },
    ]);
    expect(PcmWavFastDecoder.tryDecode(emptyData)).toBeNull();

    const badRate = buildRiffWav([
      {
        id: "fmt ",
        payload: buildFmtPayload({
          formatCode: 1,
          numChannels: 1,
          sampleRate: 4000,
          bitsPerSample: 16,
        }),
      },
      { id: "data", payload: new Uint8Array(16) },
    ]);
    expect(PcmWavFastDecoder.tryDecode(badRate)).toBeNull();
  });

  test("AnalyzeSettingsService.fromDefaultSetting skips scanning AudioBuffer when precomputedMinMax is provided", () => {
    const buffer = new MockAudioBuffer(
      2,
      1024,
      48000,
    ) as unknown as AudioBuffer;
    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.getChannelData(1);
    ch0[10] = -0.75;
    ch1[500] = 0.625;

    const getChannelDataSpy = jest.spyOn(buffer, "getChannelData");
    const analyzeDefault = {
      waveformVisible: undefined,
      waveformVerticalScale: undefined,
      spectrogramVisible: undefined,
      spectrogramVerticalScale: undefined,
      windowSizeIndex: undefined,
      minAmplitude: undefined,
      maxAmplitude: undefined,
      minFrequency: undefined,
      maxFrequency: undefined,
      spectrogramAmplitudeRange: undefined,
      frequencyScale: undefined,
      melFilterNum: undefined,
    };

    const withPrecomputed = AnalyzeSettingsService.fromDefaultSetting(
      analyzeDefault,
      buffer,
      { min: -0.75, max: 0.625 },
    );
    expect(getChannelDataSpy).not.toHaveBeenCalled();

    const scanned = AnalyzeSettingsService.fromDefaultSetting(
      analyzeDefault,
      buffer,
    );
    expect(getChannelDataSpy).toHaveBeenCalledTimes(2);
    expect(withPrecomputed.minAmplitude).toBe(scanned.minAmplitude);
    expect(withPrecomputed.maxAmplitude).toBe(scanned.maxAmplitude);
  });
});
