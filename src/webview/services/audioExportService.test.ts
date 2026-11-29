import {
  applyChannelMode,
  applyOfflineFilters,
  bufferRms,
  extractRegion,
  renderExportBuffer,
  renderExportWav,
  resolveRegionFrames,
} from "./audioExportService";
import EditExportSettingsService from "./editExportSettingsService";
import { createAudioContext, MockAudioBuffer } from "../../__mocks__/helper";

/** Frame count and data offset of a RIFF/PCM WAV produced by our encoder. */
function wavLayout(wav: Uint8Array) {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const channels = view.getUint16(22, true);
  const depth = view.getUint16(34, true);
  const isFloat = view.getUint16(20, true) === 3;
  const dataOffset = isFloat ? 58 : 44;
  const dataBytes = view.getUint32(dataOffset - 4, true);
  const bytesPerFrame = channels * (depth / 8);
  return {
    view,
    channels,
    depth,
    dataOffset,
    frames: dataBytes / bytesPerFrame,
    sample: (frame: number, ch: number) => {
      const offset = dataOffset + (frame * channels + ch) * (depth / 8);
      if (depth === 32) {
        return view.getFloat32(offset, true);
      }
      if (depth === 16) {
        return view.getInt16(offset, true) / 0x8000;
      }
      if (depth === 8) {
        return (view.getUint8(offset) - 128) / 128;
      }
      const raw =
        view.getUint8(offset) |
        (view.getUint8(offset + 1) << 8) |
        (view.getUint8(offset + 2) << 16);
      const signed = raw & 0x800000 ? raw | 0xff000000 : raw;
      return signed / 0x800000;
    },
  };
}

function makeBuffer(
  sampleRate: number,
  channels: number,
  seconds: number,
  fill: (ch: number, i: number) => number,
): AudioBuffer {
  const length = Math.max(1, Math.round(sampleRate * seconds));
  const buf = new MockAudioBuffer(
    channels,
    length,
    sampleRate,
  ) as unknown as AudioBuffer;
  for (let ch = 0; ch < channels; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = fill(ch, i);
    }
  }
  return buf;
}

describe("audioExportService", () => {
  test.each([8, 16, 24, 32, null])(
    "export carries source depth %s through rendering",
    async (depth) => {
      const buffer = makeBuffer(48000, 2, 0.01, () => 1 / 8388608);
      const settings = EditExportSettingsService.create(buffer).toProps();
      const wav = await renderExportWav(
        buffer,
        { ...settings, enableHpf: false, enableLpf: false },
        depth,
      );
      const view = new DataView(wav.buffer);
      const expectedDepth = depth ?? 32;
      expect(view.getUint16(34, true)).toBe(expectedDepth);
      expect(view.getUint16(22, true)).toBe(2);
      expect(view.getUint32(24, true)).toBe(48000);
      expect(view.getUint32(28, true)).toBe((48000 * 2 * expectedDepth) / 8);
      if (depth === 24) {
        expect(wav[44]).toBe(1);
      }
      if (expectedDepth === 32) {
        expect(view.getFloat32(58, true)).toBe(1 / 8388608);
      }
    },
  );
  beforeAll(() => {
    const ctx = createAudioContext(44100);
    globalThis.AudioContext = function mockAudioContext() {
      return ctx;
    } as unknown as typeof AudioContext;
  });

  test("extractRegion slices without overrun", () => {
    const sr = 1000;
    const buf = makeBuffer(sr, 1, 1, (_ch, i) => i / sr);
    const slice = extractRegion(buf, 0.2, 0.5);
    expect(slice.numberOfChannels).toBe(1);
    expect(slice.length).toBe(300);
    expect(slice.getChannelData(0)[0]).toBeCloseTo(0.2, 2);
  });

  test("extractRegion clamps invalid bounds", () => {
    const buf = makeBuffer(44100, 2, 1, () => 0.5);
    const slice = extractRegion(buf, -1, 999);
    expect(slice.duration).toBeCloseTo(1, 3);
  });

  test("mono_mix reduces stereo to one channel", () => {
    const buf = makeBuffer(44100, 2, 0.01, (ch) => (ch === 0 ? 1 : -1));
    const out = applyChannelMode(buf, "mono_mix");
    expect(out.numberOfChannels).toBe(1);
    expect(out.getChannelData(0)[0]).toBeCloseTo(0, 5);
  });

  test("fake_stereo duplicates mono to L/R", () => {
    const buf = makeBuffer(44100, 1, 0.01, () => 0.42);
    const out = applyChannelMode(buf, "fake_stereo");
    expect(out.numberOfChannels).toBe(2);
    expect(out.getChannelData(0)[0]).toBeCloseTo(0.42, 5);
    expect(out.getChannelData(1)[0]).toBeCloseTo(0.42, 5);
  });

  test("mono_left and mono_right pick channels", () => {
    const buf = makeBuffer(44100, 2, 0.01, (ch) => (ch === 0 ? 0.25 : 0.75));
    const left = applyChannelMode(buf, "mono_left");
    const right = applyChannelMode(buf, "mono_right");
    expect(left.getChannelData(0)[0]).toBeCloseTo(0.25, 5);
    expect(right.getChannelData(0)[0]).toBeCloseTo(0.75, 5);
  });

  const hasOffline = typeof globalThis.OfflineAudioContext === "function";

  (hasOffline ? test : test.skip)(
    "HPF attenuates low-frequency energy",
    async () => {
      const sr = 48000;
      const seconds = 0.5;
      const buf = makeBuffer(sr, 1, seconds, (_ch, i) => {
        const t = i / sr;
        return 0.5 * Math.sin(2 * Math.PI * 80 * t) + 0.1;
      });
      const dryRms = bufferRms(buf);
      const filtered = await applyOfflineFilters(buf, {
        enableHpf: true,
        hpfHz: 200,
        enableLpf: false,
        lpfHz: 10000,
      });
      const wetRms = bufferRms(filtered);
      expect(wetRms).toBeLessThan(dryRms * 0.35);
    },
  );

  describe("raw multichannel export", () => {
    const sr = 48000;
    // Distinct constant value per channel index proves order is preserved.
    const values = [0.125, 0.25, 0.5, 0.75];
    const multichannel = () => makeBuffer(sr, 4, 0.01, (ch) => values[ch]);

    const floatPcm = (wav: Uint8Array, channels: number) => {
      const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
      const frames = view.getUint32(46, true);
      const out: number[][] = Array.from({ length: channels }, () => []);
      for (let frame = 0; frame < frames; frame++) {
        for (let ch = 0; ch < channels; ch++) {
          out[ch].push(view.getFloat32(58 + (frame * channels + ch) * 4, true));
        }
      }
      return { view, frames, out };
    };

    test("source-rate WAV preserves channel count, order and values", async () => {
      const buffer = multichannel();
      const settings = EditExportSettingsService.create(buffer).toProps();
      const wav = await renderExportWav(buffer, settings, 32);
      const { view, frames, out } = floatPcm(wav, 4);
      expect(view.getUint16(22, true)).toBe(4);
      expect(view.getUint16(34, true)).toBe(32);
      expect(view.getUint32(24, true)).toBe(sr);
      expect(frames).toBe(buffer.length);
      values.forEach((value, ch) => {
        expect(out[ch][0]).toBeCloseTo(value, 6);
        expect(out[ch][frames - 1]).toBeCloseTo(value, 6);
      });
    });

    test("As-is is enforced when settings request a downmix", async () => {
      const buffer = multichannel();
      const settings = {
        ...EditExportSettingsService.create(buffer).toProps(),
        channelMode: "mono_mix" as const,
      };
      const rendered = await renderExportBuffer(buffer, settings);
      expect(rendered.numberOfChannels).toBe(4);
      values.forEach((value, ch) => {
        expect(rendered.getChannelData(ch)[0]).toBeCloseTo(value, 6);
      });

      const wav = await renderExportWav(buffer, settings, 32);
      const { view, out } = floatPcm(wav, 4);
      expect(view.getUint16(22, true)).toBe(4);
      values.forEach((value, ch) => {
        expect(out[ch][0]).toBeCloseTo(value, 6);
      });
    });

    test("resampled export keeps every channel in order", async () => {
      const buffer = multichannel();
      const settings = EditExportSettingsService.create(buffer).toProps();
      const resampled = new MockAudioBuffer(4, 240, 24000);
      resampled.data.forEach((channel, ch) => channel.fill(values[ch]));
      const originalOffline = globalThis.OfflineAudioContext;
      globalThis.OfflineAudioContext = jest.fn().mockImplementation(() => ({
        destination: {},
        createBuffer: (channels: number, length: number, rate: number) =>
          new MockAudioBuffer(channels, length, rate),
        createGain: () => {
          const gain = {
            gain: { value: 1 },
            connect: jest.fn(),
            disconnect: jest.fn(),
          };
          gain.connect.mockImplementation(() => gain);
          return gain;
        },
        createBufferSource: () => {
          const source = {
            buffer: null as AudioBuffer | null,
            connect: jest.fn(),
            disconnect: jest.fn(),
            start: jest.fn(),
          };
          source.connect.mockImplementation(() => source);
          return source;
        },
        startRendering: () =>
          Promise.resolve(resampled as unknown as AudioBuffer),
      })) as unknown as typeof OfflineAudioContext;
      try {
        const wav = await renderExportWav(buffer, settings, 32, {
          sampleRate: 24000,
          bitDepth: 32,
          channelMode: "mono_left",
        });
        const { view, out } = floatPcm(wav, 4);
        expect(view.getUint16(22, true)).toBe(4);
        expect(view.getUint32(24, true)).toBe(24000);
        values.forEach((value, ch) => {
          expect(out[ch][0]).toBeCloseTo(value, 6);
        });
      } finally {
        globalThis.OfflineAudioContext = originalOffline;
      }
    });

    test("region slicing keeps channel identity", async () => {
      const buffer = makeBuffer(sr, 4, 0.1, (ch, i) => values[ch] * (i + 1));
      const settings = EditExportSettingsService.create(buffer).toProps();
      settings.regionStartSec = 0.05;
      const rendered = await renderExportBuffer(buffer, settings);
      expect(rendered.numberOfChannels).toBe(4);
      const startSample = Math.floor(0.05 * sr);
      values.forEach((value, ch) => {
        expect(rendered.getChannelData(ch)[0]).toBeCloseTo(
          value * (startSample + 1),
          5,
        );
      });
    });
  });

  describe("full-file frame boundaries", () => {
    /** Small deterministic PRNG so the invariant sweep is reproducible. */
    function seeded(seed: number) {
      let state = seed >>> 0;
      return () => {
        state = (state * 1664525 + 1013904223) >>> 0;
        return state / 0x100000000;
      };
    }

    /** 4-channel fixture whose only energy is the impulse in the last frame. */
    function lastFrameMultichannel(frames: number, sampleRate: number) {
      const buffer = new MockAudioBuffer(
        4,
        frames,
        sampleRate,
      ) as unknown as AudioBuffer;
      for (let ch = 0; ch < 4; ch++) {
        buffer.getChannelData(ch)[frames - 1] = 0.125 * (ch + 1);
      }
      return buffer;
    }

    test("4ch source-rate As-is export keeps the last-frame impulse (44109 @ 44.1 kHz)", async () => {
      const frames = 44109;
      const buffer = lastFrameMultichannel(frames, 44100);
      const settings = EditExportSettingsService.create(buffer).toProps();
      const wav = await renderExportWav(buffer, settings, 32, {
        sampleRate: null,
        bitDepth: 32,
        channelMode: "as_is",
      });
      const wavInfo = wavLayout(wav);
      expect(wavInfo.channels).toBe(4);
      expect(wavInfo.frames).toBe(frames);
      for (let ch = 0; ch < 4; ch++) {
        expect(wavInfo.sample(frames - 2, ch)).toBe(0);
        expect(wavInfo.sample(frames - 1, ch)).toBeCloseTo(0.125 * (ch + 1), 6);
      }
    });

    test("integer frames survive the float duration round-trip across rates and lengths", () => {
      // 44109 frames at 44.1 kHz is 44108.99999999999 when multiplied back.
      const cases: Array<[frames: number, rate: number]> = [
        [44109, 44100],
        [96001, 96000],
        [1001, 1000],
        [48000, 48000],
        [22050, 22050],
        [88200, 88200],
        [192000, 192000],
      ];
      for (const [frames, rate] of cases) {
        const buffer = lastFrameMultichannel(frames, rate);
        const { start, end } = resolveRegionFrames(buffer, 0, buffer.duration);
        expect({ frames, rate, start, end }).toEqual({
          frames,
          rate,
          start: 0,
          end: frames,
        });
      }
    });

    test("interior and fractional selections keep established floor bounds", () => {
      const rate = 44100;
      const buffer = makeBuffer(rate, 1, 1, () => 0);
      // The intentional fractional selection still floors both bounds.
      expect(resolveRegionFrames(buffer, 0.2, 0.5)).toEqual({
        start: 8820,
        end: 22050,
      });
      // A region that stops short of the file end is not extended.
      expect(resolveRegionFrames(buffer, 0, 0.75)).toEqual({
        start: 0,
        end: 33075,
      });
      // Clamped to the buffer, never past its explicit full-file end.
      expect(resolveRegionFrames(buffer, -1, 99)).toEqual({
        start: 0,
        end: buffer.length,
      });
    });

    test("systematic invariant: every rate and length keeps all frames and values", async () => {
      const random = seeded(0x0ea5);
      const rates = [8000, 22050, 32000, 44100, 48000, 96000];
      // Lengths just past a whole second are the ones the float duration
      // round-trip truncates (44109 @ 44.1 kHz, 96001 @ 96 kHz, ...), so the
      // sweep uses them explicitly instead of trusting random luck.
      for (const rate of rates) {
        for (let delta = 0; delta <= 6; delta++) {
          const frames = rate + delta;
          const channels = 1 + Math.floor(random() * 4);
          const buffer = new MockAudioBuffer(
            channels,
            frames,
            rate,
          ) as unknown as AudioBuffer;
          // Sparse impulses make a dropped or shifted frame visible.
          for (let ch = 0; ch < channels; ch++) {
            const data = buffer.getChannelData(ch);
            data[0] = 0.25;
            data[frames - 1] = -0.5;
          }
          const settings = EditExportSettingsService.create(buffer).toProps();
          const wav = await renderExportWav(buffer, settings, 32, {
            sampleRate: null,
            bitDepth: 32,
            channelMode: "as_is",
          });
          const wavInfo = wavLayout(wav);
          expect({ channels, frames, rate }).toEqual({
            channels,
            frames,
            rate,
          });
          expect(wavInfo.frames).toBe(frames);
          for (let ch = 0; ch < channels; ch++) {
            expect(wavInfo.sample(0, ch)).toBeCloseTo(0.25, 6);
            expect(wavInfo.sample(frames - 1, ch)).toBeCloseTo(-0.5, 6);
          }
        }
      }
    });

    test.each([
      ["mono", 1],
      ["stereo", 2],
    ])(
      "%s full-file export keeps the last frame at each integer depth",
      async (_label, channels) => {
        const rate = 44100;
        const frames = 44109;
        const buffer = new MockAudioBuffer(
          channels,
          frames,
          rate,
        ) as unknown as AudioBuffer;
        for (let ch = 0; ch < channels; ch++) {
          buffer.getChannelData(ch)[frames - 1] = 0.5;
        }
        for (const depth of [16, 24, 32] as const) {
          const settings = EditExportSettingsService.create(buffer).toProps();
          const wav = await renderExportWav(buffer, settings, depth);
          const wavInfo = wavLayout(wav);
          expect(wavInfo.channels).toBe(channels);
          expect(wavInfo.depth).toBe(depth);
          expect(wavInfo.frames).toBe(frames);
          for (let ch = 0; ch < channels; ch++) {
            expect(wavInfo.sample(frames - 2, ch)).toBe(0);
            expect(wavInfo.sample(frames - 1, ch)).toBeCloseTo(0.5, 4);
          }
        }
      },
    );
  });
});
