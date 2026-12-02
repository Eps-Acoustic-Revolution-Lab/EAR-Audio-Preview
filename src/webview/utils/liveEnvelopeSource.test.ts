import {
  createAnalyserEnvelopeSource,
  LIVE_SPECTRUM_COLUMNS,
} from "./liveEnvelopeSource";

function mockAnalyser(
  amplitude: number,
  fftSize = 2048,
  freqFillDb?: (bin: number, count: number) => number,
): AnalyserNode {
  const frequencyBinCount = Math.floor(fftSize / 2);
  return {
    fftSize,
    frequencyBinCount,
    context: { sampleRate: 48000 },
    getFloatTimeDomainData(buf: Float32Array) {
      buf.fill(amplitude);
    },
    getFloatFrequencyData(buf: Float32Array) {
      for (let i = 0; i < buf.length; i++) {
        buf[i] = freqFillDb ? freqFillDb(i, buf.length) : -100;
      }
    },
  } as unknown as AnalyserNode;
}

describe("liveEnvelopeSource", () => {
  test("returns zeroed stopped envelope when not playing", () => {
    const src = createAnalyserEnvelopeSource(
      () => ({ left: mockAnalyser(0.5), right: mockAnalyser(0.5) }),
      () => false,
    );
    expect(src.getEnvelope()).toEqual({ left: 0, right: 0, playing: false });
  });

  test("maps silent and loud signals into [0..1] while playing", () => {
    let ampL = 0;
    let ampR = 0.5; // -6 dBFS → ~1.0
    const src = createAnalyserEnvelopeSource(
      () => ({ left: mockAnalyser(ampL), right: mockAnalyser(ampR) }),
      () => true,
    );
    const first = src.getEnvelope();
    expect(first?.playing).toBe(true);
    expect(first?.left).toBe(0);
    expect(first?.right).toBeGreaterThan(0.95);

    ampL = 0.05; // -26 dBFS → mid range (~0.58)
    ampR = 0.01; // -40 dBFS → low range (~0.29)
    const second = src.getEnvelope();
    expect(second?.left).toBeGreaterThan(0.5);
    expect(second?.left).toBeLessThan(0.66);
    expect(second?.right).toBeGreaterThan(0.2);
    expect(second?.right).toBeLessThan(0.36);
  });

  test("returns null when analysers are unavailable while playing", () => {
    const src = createAnalyserEnvelopeSource(
      () => null,
      () => true,
    );
    expect(src.getEnvelope()).toBeNull();
  });

  test("reads the most recent tail samples of large fftSize buffers", () => {
    const analyser = {
      fftSize: 2048,
      getFloatTimeDomainData(buf: Float32Array) {
        buf.fill(0);
        // Only the newest 256 tail samples carry audio signal
        buf.fill(0.5, buf.length - 256);
      },
    } as unknown as AnalyserNode;
    const src = createAnalyserEnvelopeSource(
      () => ({ left: analyser, right: analyser }),
      () => true,
    );
    const env = src.getEnvelope();
    expect(env?.playing).toBe(true);
    expect(env?.left).toBeGreaterThan(0.95);
  });

  test("samples RMS and spectrum independently while returning cached values between reads", () => {
    const now = jest.spyOn(performance, "now");
    try {
      let peak = -10;
      let playing = true;
      let left = mockAnalyser(0.2, 32768, () => peak);
      const right = mockAnalyser(0.3, 32768);
      const readRms = jest.spyOn(right, "getFloatTimeDomainData");
      const readSpectrum = jest.spyOn(right, "getFloatFrequencyData");
      const src = createAnalyserEnvelopeSource(
        () => ({ left, right }),
        () => playing,
      );

      now.mockReturnValue(0);
      expect(src.getEnvelope()?.spectrum?.[0]).toBeGreaterThan(0.9);
      peak = -100;
      now.mockReturnValue(17);
      expect(src.getEnvelope()?.spectrum?.[0]).toBeGreaterThan(0.9);
      expect(readRms).toHaveBeenCalledTimes(1);
      expect(readSpectrum).toHaveBeenCalledTimes(1);

      now.mockReturnValue(34);
      expect(src.getEnvelope()?.spectrum?.[0]).toBeGreaterThan(0.9);
      expect(readRms).toHaveBeenCalledTimes(2);
      expect(readSpectrum).toHaveBeenCalledTimes(1);

      now.mockReturnValue(51);
      expect(src.getEnvelope()?.spectrum?.[0]).toBe(0);
      expect(readRms).toHaveBeenCalledTimes(2);
      expect(readSpectrum).toHaveBeenCalledTimes(2);

      left = mockAnalyser(0.5, 32768);
      expect(src.getEnvelope()?.left).toBeGreaterThan(0.95);
      expect(readSpectrum).toHaveBeenCalledTimes(3);
      Object.defineProperty(left, "fftSize", { value: 2048 });
      src.getEnvelope();
      expect(readSpectrum).toHaveBeenCalledTimes(4);

      playing = false;
      expect(src.getEnvelope()?.playing).toBe(false);
      expect(readSpectrum).toHaveBeenCalledTimes(4);
      playing = true;
      expect(src.getEnvelope()?.playing).toBe(true);
      expect(readSpectrum).toHaveBeenCalledTimes(5);
      src.reset();
      src.getEnvelope();
      expect(readSpectrum).toHaveBeenCalledTimes(6);
    } finally {
      now.mockRestore();
    }
  });

  test("maps live FFT frequency bins into log-spaced spectrum columns", () => {
    // Inject a loud -10 dB tone around ~1 kHz (bin ~43 at 48kHz / 2048)
    const analyser = mockAnalyser(0.3, 2048, (bin) =>
      bin >= 41 && bin <= 45 ? -10 : -96,
    );
    const src = createAnalyserEnvelopeSource(
      () => ({ left: analyser, right: analyser }),
      () => true,
    );
    const env = src.getEnvelope();
    expect(env?.spectrum).toBeInstanceOf(Float32Array);
    expect(env?.spectrum?.length).toBe(LIVE_SPECTRUM_COLUMNS);
    const spec = env!.spectrum!;
    // 1 kHz sits around column ~28 of 48 on [10 Hz .. 23.8 kHz] log axis
    const peakCol = spec.reduce(
      (best, val, idx, arr) => (val > arr[best] ? idx : best),
      0,
    );
    expect(spec[peakCol]).toBeGreaterThan(0.9);
    expect(peakCol).toBeGreaterThan(22);
    expect(peakCol).toBeLessThan(34);
    // Distant bins remain quiet
    expect(spec[2]).toBe(0);
    expect(spec[LIVE_SPECTRUM_COLUMNS - 1]).toBe(0);
    expect(env?.spectrumMaxHz).toBeGreaterThan(22000);
  });

  test("handles -Infinity bins without NaN poisoning and zeroes above Nyquist for 16 kHz sources", () => {
    const left = {
      fftSize: 512,
      frequencyBinCount: 256,
      context: { sampleRate: 16000 },
      getFloatTimeDomainData(buf: Float32Array) {
        buf.fill(0.2);
      },
      getFloatFrequencyData(buf: Float32Array) {
        buf.fill(-Infinity);
      },
    } as unknown as AnalyserNode;
    const right = {
      fftSize: 512,
      frequencyBinCount: 256,
      context: { sampleRate: 16000 },
      getFloatTimeDomainData(buf: Float32Array) {
        buf.fill(0.2);
      },
      getFloatFrequencyData(buf: Float32Array) {
        buf.fill(-Infinity);
        // Active tone at bin 16 (~500 Hz) on right channel only
        buf[16] = -12;
      },
    } as unknown as AnalyserNode;
    const src = createAnalyserEnvelopeSource(
      () => ({ left, right }),
      () => true,
    );
    const env = src.getEnvelope();
    const spec = env!.spectrum!;
    expect([...spec].every((v) => Number.isFinite(v))).toBe(true);
    expect(Math.max(...spec)).toBeGreaterThan(0.8);
    // Above 8 kHz Nyquist on 16 kHz source must be strictly 0
    expect(spec[LIVE_SPECTRUM_COLUMNS - 1]).toBe(0);
  });
});
