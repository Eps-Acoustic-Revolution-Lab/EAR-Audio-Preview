import WaveFormComponent, {
  sampleRangeMinMaxFromPeaks,
  type ChannelPeaks,
} from "./waveFormComponent";

const settings = {
  minTime: 0,
  maxTime: 2,
  minAmplitude: -1,
  maxAmplitude: 1,
  waveformVerticalScale: 1,
};
test("a short source ends at its absolute time on a longer shared waveform axis", () => {
  const root = document.createElement("div");
  new WaveFormComponent(
    root,
    100,
    80,
    settings,
    100,
    new Float32Array(100).fill(0.5),
    0,
    1,
    { color: "#123456" },
  );
  const ctx = root
    .querySelector<HTMLCanvasElement>(".mainCanvas")
    .getContext("2d");
  const bars = jest.mocked(ctx.fillRect).mock.calls;
  expect(bars).toHaveLength(50);
  expect(bars[49][0]).toBe(49);
  expect(ctx.fillStyle).toBe("#123456");
  const axis = root
    .querySelector<HTMLCanvasElement>(".axisCanvas")
    .getContext("2d");
  expect(
    jest.mocked(axis.fillText).mock.calls.some((call) => call[0] === "1.8"),
  ).toBe(true);
});

test("long source envelopes use the original renderer without scanning PCM", () => {
  const root = document.createElement("div"),
    envelope = jest.fn(() => [-0.25, 0.5] as const);
  new WaveFormComponent(
    root,
    100,
    80,
    settings,
    48000,
    new Float32Array(96000),
    0,
    1,
    { envelope },
  );
  expect(envelope).toHaveBeenCalledTimes(100);
  expect(envelope).toHaveBeenLastCalledWith(95040, 96000);
  const ctx = root
    .querySelector<HTMLCanvasElement>(".mainCanvas")
    .getContext("2d");
  expect(jest.mocked(ctx.fillRect).mock.calls[0]).toEqual([0, 20, 1, 30]);
});

function paintedTags(root: HTMLElement): string[] {
  const ctx = root
    .querySelector<HTMLCanvasElement>(".axisCanvas")
    .getContext("2d");
  return jest
    .mocked(ctx.fillText)
    .mock.calls.map((call) => String(call[0]))
    .filter((text) => /^(Lch|Rch|ch\d+|[WXYZ]|Ch \d)$/.test(text));
}

test("other callers keep the painted ch<n> tag for >2 channels", () => {
  const root = document.createElement("div");
  new WaveFormComponent(
    root,
    100,
    80,
    settings,
    100,
    new Float32Array(100).fill(0.5),
    2,
    4,
  );
  expect(paintedTags(root)).toEqual(["ch3"]);
});

test("stereo callers keep the painted Lch / Rch tags", () => {
  const left = document.createElement("div");
  new WaveFormComponent(
    left,
    100,
    80,
    settings,
    100,
    new Float32Array(100),
    0,
    2,
  );
  expect(paintedTags(left)).toEqual(["Lch"]);

  const right = document.createElement("div");
  new WaveFormComponent(
    right,
    100,
    80,
    settings,
    100,
    new Float32Array(100),
    1,
    2,
  );
  expect(paintedTags(right)).toEqual(["Rch"]);
});

test("an explicit channel label replaces the painted tag", () => {
  const root = document.createElement("div");
  new WaveFormComponent(
    root,
    100,
    80,
    settings,
    100,
    new Float32Array(100),
    1,
    4,
    { channelLabel: "X" },
  );
  expect(paintedTags(root)).toEqual(["X"]);
});

test("paintChannelLabel false leaves the canvas tag-free for DOM labels", () => {
  const root = document.createElement("div");
  new WaveFormComponent(
    root,
    100,
    80,
    settings,
    100,
    new Float32Array(100),
    0,
    4,
    { channelLabel: "W", paintChannelLabel: false },
  );
  expect(paintedTags(root)).toEqual([]);
});

test("sampleRangeMinMaxFromPeaks matches full sample scan bit-exactly across all alignments", () => {
  const blockSize = 16;
  const total = 100;
  const data = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    data[i] = Math.sin(i * 0.37) * 0.8;
  }
  data[0] = -0.99;
  data[15] = 0.98;
  data[32] = -0.95;
  data[63] = 0.97;
  data[99] = -0.96;

  const blockCount = Math.ceil(total / blockSize);
  const mins = new Float32Array(blockCount);
  const maxs = new Float32Array(blockCount);
  for (let b = 0; b < blockCount; b++) {
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    const end = Math.min((b + 1) * blockSize, total);
    for (let i = b * blockSize; i < end; i++) {
      if (data[i] < lo) {
        lo = data[i];
      }
      if (data[i] > hi) {
        hi = data[i];
      }
    }
    mins[b] = lo;
    maxs[b] = hi;
  }
  const peaks: ChannelPeaks = { blockSize, mins, maxs };

  const ranges: Array<[number, number]> = [
    [0, total],
    [0, 16],
    [5, 95],
    [15, 64],
    [16, 48],
    [3, 14],
    [17, 31],
    [60, 100],
  ];
  for (const [from, to] of ranges) {
    let expectedLo = Number.POSITIVE_INFINITY;
    let expectedHi = Number.NEGATIVE_INFINITY;
    for (let i = from; i < to; i++) {
      if (data[i] < expectedLo) {
        expectedLo = data[i];
      }
      if (data[i] > expectedHi) {
        expectedHi = data[i];
      }
    }
    expect(sampleRangeMinMaxFromPeaks(data, peaks, from, to)).toEqual([
      expectedLo,
      expectedHi,
    ]);
  }
});

test("WaveFormComponent with precomputed peaks renders identical bars to full PCM scan", () => {
  const sampleRate = 48000;
  const total = 96000;
  const blockSize = 256;
  const data = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    data[i] = Math.sin(i * 0.017) * 0.7 + Math.cos(i * 0.003) * 0.25;
  }
  const blockCount = Math.ceil(total / blockSize);
  const mins = new Float32Array(blockCount);
  const maxs = new Float32Array(blockCount);
  for (let b = 0; b < blockCount; b++) {
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    const end = Math.min((b + 1) * blockSize, total);
    for (let i = b * blockSize; i < end; i++) {
      if (data[i] < lo) {
        lo = data[i];
      }
      if (data[i] > hi) {
        hi = data[i];
      }
    }
    mins[b] = lo;
    maxs[b] = hi;
  }

  const rootFull = document.createElement("div");
  new WaveFormComponent(rootFull, 100, 80, settings, sampleRate, data, 0, 1);
  const rootPeaks = document.createElement("div");
  new WaveFormComponent(rootPeaks, 100, 80, settings, sampleRate, data, 0, 1, {
    peaks: { blockSize, mins, maxs },
  });

  const barsFull = jest.mocked(
    rootFull.querySelector<HTMLCanvasElement>(".mainCanvas").getContext("2d")
      .fillRect,
  ).mock.calls;
  const barsPeaks = jest.mocked(
    rootPeaks.querySelector<HTMLCanvasElement>(".mainCanvas").getContext("2d")
      .fillRect,
  ).mock.calls;
  expect(barsPeaks).toEqual(barsFull);
});
