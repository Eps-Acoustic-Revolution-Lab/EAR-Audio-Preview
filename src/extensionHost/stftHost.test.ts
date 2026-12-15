import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { disposeRustEngineClient } from "./rustEngineClient";
import {
  analyzeFileChannelStftInHost,
  analyzeStftInHost,
  buildPrecomputeOptionsFromAnalyzeDefault,
  extractPrecomputedChannelWire,
  isPrecomputableAudioExtension,
  isRustStftAvailable,
  precomputeFileStftInHost,
} from "./stftHost";

function writePcm16Wav(
  filePath: string,
  channels: Float32Array[],
  sampleRate: number,
): void {
  const chCount = channels.length;
  const frames = channels[0]?.length ?? 0;
  const dataBytes = frames * chCount * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(chCount, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * chCount * 2, 28);
  buf.writeUInt16LE(chCount * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  let off = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < chCount; c++) {
      const clamped = Math.max(-1, Math.min(1, channels[c][i]));
      const q = Math.max(-32768, Math.min(32767, Math.round(clamped * 32768)));
      buf.writeInt16LE(q, off);
      off += 2;
    }
  }
  fs.writeFileSync(filePath, buf);
}

function makeQuantizedSine(
  freqHz: number,
  sampleRate: number,
  frames: number,
): Float32Array {
  const out = new Float32Array(frames);
  const scale = (2 * Math.PI * freqHz) / sampleRate;
  for (let i = 0; i < frames; i++) {
    const raw = 0.4 * Math.sin(scale * i);
    const q = Math.max(-32768, Math.min(32767, Math.round(raw * 32768)));
    out[i] = q / 32768;
  }
  return out;
}

describe("stftHost helpers and Rust file STFT parity", () => {
  let tempDir = "";
  const originalDisable = process.env.EAR_ENGINE_DISABLE;
  const originalBin = process.env.EAR_ENGINE_BIN;
  const releaseBin = path.resolve(
    __dirname,
    "../../rust/target/release",
    process.platform === "win32" ? "ear-engine.exe" : "ear-engine",
  );

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ear-stft-host-test-"));
  });

  afterAll(async () => {
    await disposeRustEngineClient();
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  afterEach(async () => {
    await disposeRustEngineClient();
    if (originalDisable === undefined) {
      delete process.env.EAR_ENGINE_DISABLE;
    } else {
      process.env.EAR_ENGINE_DISABLE = originalDisable;
    }
    if (originalBin === undefined) {
      delete process.env.EAR_ENGINE_BIN;
    } else {
      process.env.EAR_ENGINE_BIN = originalBin;
    }
  });

  test("maps analyze defaults and validates precomputed matches", () => {
    expect(isPrecomputableAudioExtension("wav")).toBe(true);
    expect(isPrecomputableAudioExtension("FLAC")).toBe(true);
    expect(isPrecomputableAudioExtension("opus")).toBe(false);

    expect(
      buildPrecomputeOptionsFromAnalyzeDefault({
        windowType: 2,
        windowSizeIndex: 4,
        fftWindowAuto: true,
        highResolutionSpectrogram: true,
      }),
    ).toEqual({
      windowType: "blackmanharris62",
      windowSizeIndex: 4,
      fftWindowAuto: true,
      highResolutionSpectrogram: true,
    });

    const precomputed = {
      sampleRate: 48000,
      totalSamples: 240000,
      channelCount: 2,
      windowSize: 1024,
      hopSize: 133,
      windowType: "hann",
      frameCount: Math.ceil(240000 / 133),
      binCount: 512,
      channels: [new ArrayBuffer(16), new ArrayBuffer(16)],
    };
    const matching = extractPrecomputedChannelWire(precomputed, 1, 48000, {
      windowSize: 1024,
      windowType: "hann",
      hopSize: 133,
      minTime: 0,
      maxTime: 5,
      minFrequency: 0,
      maxFrequency: 24000,
    });
    expect(matching).not.toBeNull();
    expect(matching?.dbValues).toBe(precomputed.channels[1]);

    const zoomed = extractPrecomputedChannelWire(precomputed, 1, 48000, {
      windowSize: 1024,
      windowType: "hann",
      hopSize: 133,
      minTime: 1,
      maxTime: 4,
      minFrequency: 0,
      maxFrequency: 24000,
    });
    expect(zoomed).toBeNull();
  });

  test("Rust file-path STFT matches Rust PCM STFT within 0.001 dB on 3s mono, 5s stereo, and 60s stereo", async () => {
    if (!fs.existsSync(releaseBin)) {
      return;
    }
    delete process.env.EAR_ENGINE_DISABLE;
    process.env.EAR_ENGINE_BIN = releaseBin;
    expect(isRustStftAvailable()).toBe(true);

    const sampleRate = 48000;
    const fixtures = [
      {
        name: "mono-3s.wav",
        channels: [makeQuantizedSine(440, sampleRate, 3 * sampleRate)],
        windowType: "hann",
        windowSizeIndex: 2,
      },
      {
        name: "stereo-5s.wav",
        channels: [
          makeQuantizedSine(440, sampleRate, 5 * sampleRate),
          makeQuantizedSine(880, sampleRate, 5 * sampleRate),
        ],
        windowType: "blackmanharris62",
        windowSizeIndex: 2,
      },
      {
        name: "stereo-60s.wav",
        channels: [
          makeQuantizedSine(440, sampleRate, 60 * sampleRate),
          makeQuantizedSine(660, sampleRate, 60 * sampleRate),
        ],
        windowType: "hann",
        windowSizeIndex: 2,
      },
    ];

    for (const fixture of fixtures) {
      const wavPath = path.join(tempDir, fixture.name);
      writePcm16Wav(wavPath, fixture.channels, sampleRate);
      const precomputed = await precomputeFileStftInHost(wavPath, {
        windowType: fixture.windowType,
        windowSizeIndex: fixture.windowSizeIndex,
        fftWindowAuto: false,
        highResolutionSpectrogram: false,
      });
      expect(precomputed).not.toBeNull();
      if (!precomputed) {
        continue;
      }
      expect(precomputed.sampleRate).toBe(sampleRate);
      expect(precomputed.totalSamples).toBe(fixture.channels[0].length);
      expect(precomputed.channelCount).toBe(fixture.channels.length);

      const duration = fixture.channels[0].length / sampleRate;
      const settings = {
        windowSize: precomputed.windowSize,
        windowType: fixture.windowType,
        hopSize: precomputed.hopSize,
        minTime: 0,
        maxTime: duration,
        minFrequency: 0,
        maxFrequency: sampleRate / 2,
      };
      for (let ch = 0; ch < fixture.channels.length; ch++) {
        const preWire = extractPrecomputedChannelWire(
          precomputed,
          ch,
          sampleRate,
          settings,
        );
        expect(preWire).not.toBeNull();
        const pcmWire = await analyzeStftInHost(
          fixture.channels[ch],
          sampleRate,
          settings,
        );
        expect(pcmWire).not.toBeNull();
        expect(preWire?.frameCount).toBe(pcmWire?.frameCount);
        expect(preWire?.binCount).toBe(pcmWire?.binCount);
        const a = new Float32Array(preWire?.dbValues as ArrayBuffer);
        const b = new Float32Array(pcmWire?.dbValues as ArrayBuffer);
        expect(a.length).toBe(b.length);
        let maxDiff = 0;
        let nonFinite = 0;
        for (let i = 0; i < a.length; i++) {
          if (!Number.isFinite(a[i])) {
            nonFinite++;
          }
          const diff = Math.abs(a[i] - b[i]);
          if (diff > maxDiff) {
            maxDiff = diff;
          }
        }
        expect(nonFinite).toBe(0);
        expect(maxDiff).toBeLessThan(0.001);
      }

      if (fixture.channels.length === 2 && fixture.name === "stereo-5s.wav") {
        const zoomSettings = {
          windowSize: 2048,
          windowType: "hamming",
          hopSize: 128,
          minTime: 0.5,
          maxTime: 2.0,
          minFrequency: 0,
          maxFrequency: sampleRate / 2,
        };
        const fileZoom = await analyzeFileChannelStftInHost(
          wavPath,
          1,
          zoomSettings,
        );
        const pcmZoom = await analyzeStftInHost(
          fixture.channels[1],
          sampleRate,
          zoomSettings,
        );
        expect(fileZoom).not.toBeNull();
        expect(pcmZoom).not.toBeNull();
        const za = new Float32Array(fileZoom?.dbValues as ArrayBuffer);
        const zb = new Float32Array(pcmZoom?.dbValues as ArrayBuffer);
        expect(za.length).toBe(zb.length);
        let maxDiff = 0;
        for (let i = 0; i < za.length; i++) {
          const diff = Math.abs(za[i] - zb[i]);
          if (diff > maxDiff) {
            maxDiff = diff;
          }
        }
        expect(maxDiff).toBeLessThan(0.001);
      }
    }
  });
});
