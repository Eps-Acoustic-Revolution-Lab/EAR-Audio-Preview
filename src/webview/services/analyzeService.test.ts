import { MockAudioBuffer } from "../../__mocks__/helper";
import { ExtMessageType } from "../../message";
import { flatSpectrogramToRows } from "../../shared/stftEssentiaCompute";
import AnalyzeService from "./analyzeService";
import { FftBackend, WindowType } from "./analyzeSettingsService";
import EssentiaHostClient from "./essentiaHostClient";
import { PageRpcClient } from "./pageRpcClient";

describe("analyzeService", () => {
  test("Mel reuse preserves outputs when spectrum or any filter parameter changes", () => {
    const buffer = new MockAudioBuffer(1, 128, 48000) as unknown as AudioBuffer;
    const cached = new AnalyzeService(buffer);
    const cases: Array<[number, number, number, number, number]> = [
      [8, 128, 48000, 0, 64],
      [8, 128, 48000, 0, 64],
      [12, 128, 48000, 0, 64],
      [12, 256, 48000, 0, 64],
      [12, 256, 44100, 0, 64],
      [12, 256, 44100, 2, 64],
      [12, 256, 44100, 2, 80],
      [8, 128, 48000, 0, 64],
    ];
    for (const [index, [filters, length, rate, low, high]] of cases.entries()) {
      const spectrum = Array.from(
        { length },
        (_, bin) => Math.sin(bin + index) ** 2,
      );
      const fresh = new AnalyzeService(buffer);
      const expected = fresh["applyMelFilterBank"](
        filters,
        spectrum,
        rate,
        low,
        high,
      );
      const actual = cached["applyMelFilterBank"](
        filters,
        spectrum,
        rate,
        low,
        high,
      );
      expect(new Uint8Array(new Float64Array(actual).buffer)).toEqual(
        new Uint8Array(new Float64Array(expected).buffer),
      );
    }
    // Skipping zero-weight terms would change NaN/Infinity behavior.
    const invalid = Array(128).fill(0);
    invalid[127] = Infinity;
    expect(cached["applyMelFilterBank"](8, invalid, 48000, 0, 64)).toEqual(
      new AnalyzeService(buffer)["applyMelFilterBank"](
        8,
        invalid,
        48000,
        0,
        64,
      ),
    );
  });
  test("roundToNearestNiceNumber", () => {
    const examples = [
      { input: -5, expNice: 0, expDigs: 0 },
      { input: 0, expNice: 0, expDigs: 0 },
      { input: 0.0011, expNice: 0.001, expDigs: 3 },
      { input: 0.061, expNice: 0.05, expDigs: 2 },
      { input: 0.084, expNice: 0.1, expDigs: 1 },
      { input: 0.12, expNice: 0.1, expDigs: 1 },
      { input: 0.19, expNice: 0.2, expDigs: 1 },
      { input: 0.38, expNice: 0.5, expDigs: 1 },
      { input: 0.85, expNice: 1.0, expDigs: 0 },
      { input: 1.12, expNice: 1.0, expDigs: 0 },
      { input: 9.3, expNice: 10, expDigs: 0 },
      { input: 10.5, expNice: 10, expDigs: 0 },
      { input: 265, expNice: 200, expDigs: 0 },
      { input: 6890, expNice: 5000, expDigs: 0 },
    ];

    for (const example of examples) {
      const [nice, dig] = AnalyzeService.roundToNearestNiceNumber(
        example.input,
      );
      expect(nice).toBe(example.expNice);
      expect(dig).toBe(example.expDigs);
    }
  });

  test("ANALYZE event should be dispatched", () => {
    const audioBuffer = new MockAudioBuffer(
      1,
      44100,
      44100,
    ) as unknown as AudioBuffer;
    const analyzeService = new AnalyzeService(audioBuffer);
    const spy = jest.spyOn(analyzeService, "dispatchEvent");
    analyzeService.analyze();
    expect(spy).toHaveBeenCalledWith(new CustomEvent("ANALYZE"));
    spy.mockReset();
    spy.mockRestore();
  });

  test("windowRmsPeak", () => {
    const data = new Float32Array([0.6, -0.8, 0, 0.6]);
    const { rms, peak } = AnalyzeService.windowRmsPeak(data, 1, 4);
    expect(peak).toBeCloseTo(0.8, 5);
    const meanSq = (0.36 + 0.64 + 0 + 0.36) / 4;
    expect(rms).toBeCloseTo(Math.sqrt(meanSq), 5);
  });

  test("getSpectrogramFlat matches legacy getSpectrogram for Ooura and Essentia host backends", async () => {
    const sampleRate = 8000;
    const length = 1024;
    const buffer = new MockAudioBuffer(
      1,
      length,
      sampleRate,
    ) as unknown as AudioBuffer;
    const ch = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      ch[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate);
    }
    const service = new AnalyzeService(buffer);
    const oouraSettings = {
      waveformVerticalScale: 1,
      spectrogramVerticalScale: 1,
      windowSize: 256,
      hopSize: 128,
      minFrequency: 200,
      maxFrequency: 3000,
      minTime: 0,
      maxTime: length / sampleRate,
      minAmplitude: -1,
      maxAmplitude: 1,
      spectrogramAmplitudeRange: -90,
      spectrogramAmplitudeLow: -90,
      spectrogramAmplitudeHigh: 0,
      frequencyScale: 0,
      frequencyScaleHybridRatio: 0.5,
      melFilterNum: 24,
      windowType: WindowType.Hann,
      fftBackend: FftBackend.Ooura,
    };

    const legacyOoura = service.getSpectrogram(0, oouraSettings);
    const flatOoura = service.getSpectrogramFlat(0, oouraSettings);
    expect(flatOoura.frameCount).toBe(legacyOoura.length);
    expect(flatOoura.binCount).toBe(legacyOoura[0].length);
    for (let f = 0; f < flatOoura.frameCount; f++) {
      for (let b = 0; b < flatOoura.binCount; b++) {
        expect(flatOoura.data[f * flatOoura.binCount + b]).toBeCloseTo(
          legacyOoura[f][b],
          3,
        );
      }
    }

    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const hostClient = new EssentiaHostClient(rpc);
    service.attachEssentiaHostClient(hostClient);
    const essentiaSettings = {
      ...oouraSettings,
      fftBackend: FftBackend.Essentia,
    };
    const ensurePromise = service.ensureHostStftReady(0, essentiaSettings);
    const req = post.mock.calls[0][0].data;
    const bins = 128;
    const frames = 4;
    const dbValues = new Float32Array(frames * bins);
    for (let i = 0; i < dbValues.length; i++) {
      dbValues[i] = -((i % bins) * 0.5);
    }
    rpc.handleResponse({
      type: ExtMessageType.STFT_RESULT,
      data: {
        requestId: req.requestId,
        payload: {
          frameCount: frames,
          binCount: bins,
          dbValues: dbValues.buffer,
        },
      },
    });
    await ensurePromise;

    const flatHost = service.getSpectrogramFlat(0, essentiaSettings);
    expect(flatHost.data.buffer).toBe(dbValues.buffer);
    expect(flatSpectrogramToRows(flatHost)).toEqual(
      service.getSpectrogram(0, essentiaSettings),
    );

    const flatMelHost = service.getMelSpectrogramFlat(0, essentiaSettings);
    expect(flatSpectrogramToRows(flatMelHost)).toEqual(
      service.getMelSpectrogram(0, essentiaSettings),
    );
    hostClient.dispose();
  });

  test("prefers Host Rust STFT even when stale settings carry fftBackend Ooura", async () => {
    const buffer = new MockAudioBuffer(1, 512, 8000) as unknown as AudioBuffer;
    const service = new AnalyzeService(buffer);
    const post = jest.fn();
    const rpc = new PageRpcClient(post);
    const hostClient = new EssentiaHostClient(rpc, {
      hostAvailable: true,
      rustEngineAvailable: true,
    });
    service.attachEssentiaHostClient(hostClient);
    const staleSettings = {
      waveformVerticalScale: 1,
      spectrogramVerticalScale: 1,
      windowSize: 256,
      hopSize: 128,
      minFrequency: 0,
      maxFrequency: 4000,
      minTime: 0,
      maxTime: 512 / 8000,
      minAmplitude: -1,
      maxAmplitude: 1,
      spectrogramAmplitudeRange: -90,
      spectrogramAmplitudeLow: -90,
      spectrogramAmplitudeHigh: 0,
      frequencyScale: 0,
      frequencyScaleHybridRatio: 0.5,
      melFilterNum: 24,
      windowType: WindowType.Hann,
      fftBackend: FftBackend.Ooura,
    };
    expect(service.rustEngineAvailable).toBe(true);
    expect(service.shouldUseHostStft(staleSettings)).toBe(true);
    const pending = service.ensureHostStftReady(0, staleSettings);
    expect(post).toHaveBeenCalledTimes(1);
    const req = post.mock.calls[0][0].data;
    rpc.handleResponse({
      type: ExtMessageType.STFT_RESULT,
      data: {
        requestId: req.requestId,
        payload: {
          frameCount: 2,
          binCount: 128,
          dbValues: new Float32Array(256).buffer,
        },
      },
    });
    await pending;
    hostClient.dispose();
    rpc.dispose();
  });
});
