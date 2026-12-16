import { analyzeLoudnessInHost } from "./loudnessHost";
import {
  RustEngineCancelledError,
  RustEngineUnavailableError,
  buildWireRecord,
  disposeRustEngineClient,
  encodeEarbFrame,
  FLAG_BINARY_ENVELOPE,
  FLAG_FINAL_CHUNK,
  FLAG_LITTLE_ENDIAN_F32,
  float32ToLeBytes,
  getDefaultRustEngineClient,
  makeBinarySliceWire,
} from "./rustEngineClient";
import { FRAME_KIND_LOUDNESS_PROFILE } from "./rustEngineProtocol";
import { loudnessProfileFromWire } from "../shared/loudnessWire";

describe("loudnessHost", () => {
  afterEach(async () => {
    jest.restoreAllMocks();
    await disposeRustEngineClient();
  });

  test("encodes planar channels and decodes binary loudness curves from Rust", async () => {
    const timeSec = new Float32Array([0.1, 0.2, 0.3]);
    const momentary = new Float32Array([NaN, -18.5, -16.2]);
    const shortTerm = new Float32Array([NaN, NaN, -17.1]);
    const truePeak = new Float32Array([-3.2, NaN, -1.4]);
    const chunks = [
      float32ToLeBytes(timeSec),
      float32ToLeBytes(momentary),
      float32ToLeBytes(shortTerm),
      float32ToLeBytes(truePeak),
    ];
    let offset = 0;
    const slices = chunks.map((chunk) => {
      const s = makeBinarySliceWire(offset, chunk.byteLength);
      offset += chunk.byteLength;
      return s;
    });
    const binaryPayload = new Uint8Array(offset);
    let pos = 0;
    for (const chunk of chunks) {
      binaryPayload.set(chunk, pos);
      pos += chunk.byteLength;
    }

    const client = getDefaultRustEngineClient();
    const requestSpy = jest.spyOn(client, "request").mockResolvedValue({
      header: {
        version: 1,
        kind: FRAME_KIND_LOUDNESS_PROFILE,
        flags: FLAG_FINAL_CHUNK | FLAG_BINARY_ENVELOPE | FLAG_LITTLE_ENDIAN_F32,
        jobId: 1,
        payloadLen: binaryPayload.byteLength,
      },
      meta: buildWireRecord([
        ["status", "loudness_ready"],
        ["integrated_lufs", -17.4],
        ["loudness_range_lu", 2.3],
        ["max_true_peak_dbtp", -1.4],
        ["plr_lu", 16.0],
        ["frame_count", 3],
        ["hop_sec", 0.1],
        ["time_sec", slices[0]],
        ["momentary_lufs", slices[1]],
        ["short_term_lufs", slices[2]],
        ["true_peak_dbtp", slices[3]],
      ]),
      binaryPayload,
    });

    const left = new Float32Array([0.1, -0.2, 0.3, -0.1]);
    const right = new Float32Array([0.05, -0.1, 0.15, -0.05]);
    const wire = await analyzeLoudnessInHost([left, right], 48000, 0.1);

    expect(requestSpy).toHaveBeenCalledTimes(1);
    const [reqMeta, reqChunks] = requestSpy.mock.calls[0];
    expect(reqMeta["op"]).toBe("compute_loudness");
    expect(reqMeta["sample_rate"]).toBe(48000);
    expect(reqMeta["hop_sec"]).toBe(0.1);
    expect(reqChunks).toHaveLength(2);
    expect(wire).not.toBeNull();

    const profile = loudnessProfileFromWire(wire!);
    expect(profile.integratedLufs).toBeCloseTo(-17.4, 4);
    expect(profile.loudnessRangeLu).toBeCloseTo(2.3, 4);
    expect(profile.maxTruePeakDbTp).toBeCloseTo(-1.4, 4);
    expect(profile.plrLu).toBeCloseTo(16.0, 4);
    expect(Array.from(profile.timeSec)).toEqual(Array.from(timeSec));
    expect(Number.isNaN(profile.momentaryLufs[0])).toBe(true);
    expect(profile.momentaryLufs[1]).toBeCloseTo(-18.5, 4);
    expect(profile.shortTermLufs[2]).toBeCloseTo(-17.1, 4);
    expect(profile.truePeakDbTp[2]).toBeCloseTo(-1.4, 4);
    expect(
      encodeEarbFrame(FRAME_KIND_LOUDNESS_PROFILE, FLAG_FINAL_CHUNK, 1, {})
        .byteLength,
    ).toBeGreaterThan(24);
  });

  test("returns null cleanly when Rust engine is unavailable or cancelled", async () => {
    const client = getDefaultRustEngineClient();
    jest
      .spyOn(client, "request")
      .mockRejectedValueOnce(new RustEngineUnavailableError("missing"))
      .mockRejectedValueOnce(new RustEngineCancelledError());

    const samples = [new Float32Array(256)];
    await expect(
      analyzeLoudnessInHost(samples, 48000, 0.1),
    ).resolves.toBeNull();
    await expect(
      analyzeLoudnessInHost(samples, 48000, 0.1),
    ).resolves.toBeNull();
    await expect(
      analyzeLoudnessInHost(samples, 48000, 0.1, () => true),
    ).resolves.toBeNull();
  });

  test("computes real loudness curves end-to-end via Rust ear-engine binary when present", async () => {
    const client = getDefaultRustEngineClient();
    if (!client.isAvailable()) {
      return;
    }
    const sr = 48000;
    const len = sr;
    const left = new Float32Array(len);
    const right = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const s = 0.25 * Math.sin((2 * Math.PI * 1000 * i) / sr);
      left[i] = s;
      right[i] = s;
    }
    const wire = await analyzeLoudnessInHost([left, right], sr, 0.1);
    expect(wire).not.toBeNull();
    const profile = loudnessProfileFromWire(wire!);
    expect(profile.timeSec.length).toBeGreaterThanOrEqual(8);
    expect(Number.isFinite(profile.integratedLufs)).toBe(true);
    expect(profile.integratedLufs).toBeGreaterThan(-30);
    expect(Number.isFinite(profile.maxTruePeakDbTp)).toBe(true);
  });
});
