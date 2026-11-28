import {
  applyChannelMode,
  applyOfflineFilters,
  bufferRms,
  extractRegion,
  renderExportBuffer,
  renderExportWav,
} from "./audioExportService";
import EditExportSettingsService from "./editExportSettingsService";
import { createAudioContext, MockAudioBuffer } from "../../__mocks__/helper";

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
});
