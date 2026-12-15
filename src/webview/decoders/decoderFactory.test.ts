import { createDecoder } from "./decoderFactory";
import { AacDecoder } from "./aacDecoder";
import { PcmWavFastDecoder } from "./pcmWavFastDecoder";
import { WebAudioDecoder } from "./webAudioDecoder";

jest.mock("./aacDecoder");
jest.mock("./webAudioDecoder");

beforeEach(() => jest.clearAllMocks());

test.each(["aac", "M4A", ".m4a"])(
  "%s uses local AAC decoding before browser decoding",
  async (ext) => {
    jest.spyOn(AacDecoder.prototype, "decodeAsync").mockResolvedValueOnce();
    const decoder = await createDecoder(new Uint8Array(4), ext);
    expect(decoder).toBeInstanceOf(AacDecoder);
    expect(AacDecoder).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      ext.toLowerCase().replace(/^\./, ""),
    );
    expect(WebAudioDecoder).not.toHaveBeenCalled();
    decoder.dispose();
  },
);

test("unsupported local AAC profiles release the worker before browser fallback", async () => {
  jest
    .spyOn(AacDecoder.prototype, "decodeAsync")
    .mockRejectedValueOnce(new Error("AAC-LC only"));
  jest.spyOn(WebAudioDecoder.prototype, "decodeAsync").mockResolvedValueOnce();
  const decoder = await createDecoder(new Uint8Array(4), "aac");
  expect(AacDecoder.prototype.dispose).toHaveBeenCalledTimes(1);
  expect(decoder).toBeInstanceOf(WebAudioDecoder);
  decoder.dispose();
});

test("dual AAC failure cleans both decoders and preserves the local support error", async () => {
  jest
    .spyOn(AacDecoder.prototype, "decodeAsync")
    .mockRejectedValueOnce(new Error("AAC-LC only"));
  jest
    .spyOn(WebAudioDecoder.prototype, "decodeAsync")
    .mockRejectedValueOnce(new Error("browser codec unavailable"));
  await expect(createDecoder(new Uint8Array(4), "m4a")).rejects.toThrow(
    /AAC-LC only.*browser codec unavailable/,
  );
  expect(AacDecoder.prototype.dispose).toHaveBeenCalledTimes(1);
  expect(WebAudioDecoder.prototype.dispose).toHaveBeenCalledTimes(1);
});

test("valid PCM WAV uses PcmWavFastDecoder synchronously without WebAudioDecoder", async () => {
  const wav = new Uint8Array(48);
  const view = new DataView(wav.buffer);
  wav.set([0x52, 0x49, 0x46, 0x46], 0);
  view.setUint32(4, 40, true);
  wav.set([0x57, 0x41, 0x56, 0x45], 8);
  wav.set([0x66, 0x6d, 0x74, 0x20], 12);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 48000, true);
  view.setUint32(28, 96000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  wav.set([0x64, 0x61, 0x74, 0x61], 36);
  view.setUint32(40, 4, true);
  view.setInt16(44, -32768, true);
  view.setInt16(46, 16384, true);

  const decoder = await createDecoder(wav, ".wav");
  expect(decoder).toBeInstanceOf(PcmWavFastDecoder);
  expect(WebAudioDecoder).not.toHaveBeenCalled();
  expect(Array.from(decoder.samples[0])).toEqual([-1, 0.5]);
  expect(decoder.precomputedMinMax).toEqual({ min: -1, max: 0.5 });
  decoder.dispose();
});

test("unsupported WAV falls back to WebAudioDecoder cleanly", async () => {
  jest.spyOn(WebAudioDecoder.prototype, "decodeAsync").mockResolvedValueOnce();
  const decoder = await createDecoder(new Uint8Array([0, 1, 2, 3]), "wav");
  expect(decoder).toBeInstanceOf(WebAudioDecoder);
  decoder.dispose();
});
