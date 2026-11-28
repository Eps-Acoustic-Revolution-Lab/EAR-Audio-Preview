import {
  channelLabelAt,
  foaChannelAxes,
  isRawMultichannelCount,
  normalizeRawSourceViewOptions,
  rawChannelLabels,
} from "./rawChannelLabels";

describe("rawChannelLabels", () => {
  test("non-FOA sources use ch1…chN in original order", () => {
    expect(rawChannelLabels(3)).toEqual(["ch1", "ch2", "ch3"]);
    expect(rawChannelLabels(6)).toEqual([
      "ch1",
      "ch2",
      "ch3",
      "ch4",
      "ch5",
      "ch6",
    ]);
  });

  test("a declared WYZX four-channel source shows original-order W/Y/Z/X", () => {
    expect(rawChannelLabels(4, { foaOrder: "WYZX" })).toEqual([
      "W",
      "Y",
      "Z",
      "X",
    ]);
  });

  test("a declared WXYZ four-channel source shows original-order W/X/Y/Z", () => {
    expect(rawChannelLabels(4, { foaOrder: "WXYZ" })).toEqual([
      "W",
      "X",
      "Y",
      "Z",
    ]);
  });

  test("a four-channel source without a declaration keeps neutral labels", () => {
    expect(rawChannelLabels(4)).toEqual(["ch1", "ch2", "ch3", "ch4"]);
    expect(rawChannelLabels(4, { foaOrder: null })).toEqual([
      "ch1",
      "ch2",
      "ch3",
      "ch4",
    ]);
  });

  test("the FOA axis table never applies to other channel counts", () => {
    expect(foaChannelAxes(4, "WYZX")).toEqual(["W", "Y", "Z", "X"]);
    expect(foaChannelAxes(2, "WYZX")).toBeNull();
    expect(foaChannelAxes(6, "WXYZ")).toBeNull();
    expect(foaChannelAxes(4, null)).toBeNull();
  });

  test("explicit labels win, blank entries fall back per index", () => {
    expect(
      rawChannelLabels(4, {
        foaOrder: "WYZX",
        labels: ["Front L", "  ", "Surround", ""],
      }),
    ).toEqual(["Front L", "Y", "Surround", "X"]);
  });

  test("mono and stereo keep their neutral labels", () => {
    expect(rawChannelLabels(1)).toEqual(["ch1"]);
    expect(rawChannelLabels(2)).toEqual(["ch1", "ch2"]);
  });

  test("invalid counts and indices degrade instead of throwing", () => {
    expect(rawChannelLabels(Number.NaN)).toEqual([]);
    expect(rawChannelLabels(-3)).toEqual([]);
    expect(channelLabelAt(null, 4)).toBe("ch5");
    expect(channelLabelAt(["A"], 1)).toBe("ch2");
    expect(channelLabelAt([" "], 0)).toBe("ch1");
  });

  test("raw multichannel detection only covers >2 channels", () => {
    expect(isRawMultichannelCount(1)).toBe(false);
    expect(isRawMultichannelCount(2)).toBe(false);
    expect(isRawMultichannelCount(3)).toBe(true);
    expect(isRawMultichannelCount(4)).toBe(true);
    expect(isRawMultichannelCount(Number.NaN)).toBe(false);
  });

  test("options are copied and unknown orders dropped", () => {
    const labels = ["W", "Y", "Z", "X"];
    const normalized = normalizeRawSourceViewOptions({
      foaOrder: "WYZX",
      labels,
    });
    labels[0] = "mutated";
    expect(normalized.labels).toEqual(["W", "Y", "Z", "X"]);
    expect(normalized.foaOrder).toBe("WYZX");
    expect(
      normalizeRawSourceViewOptions({
        foaOrder: "XYZW" as unknown as "WXYZ",
      }).foaOrder,
    ).toBeNull();
  });
});
