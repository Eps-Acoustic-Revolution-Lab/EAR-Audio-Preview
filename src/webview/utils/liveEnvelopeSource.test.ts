import { createAnalyserEnvelopeSource } from "./liveEnvelopeSource";

function mockAnalyser(amplitude: number, fftSize = 2048): AnalyserNode {
  return {
    fftSize,
    getFloatTimeDomainData(buf: Float32Array) {
      buf.fill(amplitude);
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
});
