import {
  createDecodedAudioBuffer,
  isDecodedAudioBuffer,
  materializeAudioBuffer,
} from "./decodedAudioBuffer";
import { createAudioContext } from "../../__mocks__/helper";

describe("decodedAudioBuffer", () => {
  test("exposes zero-copy AudioBuffer interface and materializes into native AudioContext buffer", () => {
    const ch0 = new Float32Array([0.25, -0.5, 0.75, 1.0]);
    const ch1 = new Float32Array([-0.25, 0.5, -0.75, -1.0]);
    const decoded = createDecodedAudioBuffer([ch0, ch1], 4, 48000);

    expect(isDecodedAudioBuffer(decoded)).toBe(true);
    expect(decoded.numberOfChannels).toBe(2);
    expect(decoded.length).toBe(4);
    expect(decoded.sampleRate).toBe(48000);
    expect(decoded.duration).toBeCloseTo(4 / 48000);
    expect(decoded.getChannelData(0)).toBe(ch0);
    expect(decoded.getChannelData(1)).toBe(ch1);

    const out = new Float32Array(2);
    decoded.copyFromChannel(out, 0, 1);
    expect(Array.from(out)).toEqual([-0.5, 0.75]);

    const ctx = createAudioContext(48000);
    const native = materializeAudioBuffer(ctx, decoded);
    expect(isDecodedAudioBuffer(native)).toBe(false);
    expect(native.numberOfChannels).toBe(2);
    expect(native.length).toBe(4);
    expect(Array.from(native.getChannelData(0))).toEqual(Array.from(ch0));
    expect(Array.from(native.getChannelData(1))).toEqual(Array.from(ch1));
    expect(materializeAudioBuffer(ctx, native)).toBe(native);
  });
});
