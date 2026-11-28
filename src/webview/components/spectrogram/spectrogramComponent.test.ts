import { createAudioContext } from "../../../__mocks__/helper";
import { FftBackend } from "../../services/analyzeSettingsService";
import AnalyzeService from "../../services/analyzeService";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import SpectrogramComponent from "./spectrogramComponent";

const analyzeDefault = {
  waveformVisible: undefined,
  waveformVerticalScale: undefined,
  spectrogramVisible: undefined,
  spectrogramVerticalScale: undefined,
  windowSizeIndex: undefined,
  minAmplitude: undefined,
  maxAmplitude: undefined,
  minFrequency: undefined,
  maxFrequency: undefined,
  spectrogramAmplitudeRange: undefined,
  frequencyScale: undefined,
  melFilterNum: undefined,
};

function mountSpectrogram(
  channels: number,
  ch: number,
  label?: { channelLabel?: string; paintChannelLabel?: boolean },
) {
  document.body.innerHTML = '<div id="spec"></div>';
  const audioContext = createAudioContext(44100);
  const audioBuffer = audioContext.createBuffer(channels, 2048, 44100);
  const analyzeSettingsService = AnalyzeSettingsService.fromDefaultSetting(
    analyzeDefault,
    audioBuffer,
  );
  analyzeSettingsService.fftBackend = FftBackend.Ooura;
  const analyzeService = new AnalyzeService(audioBuffer);
  const root = document.querySelector("#spec") as HTMLElement;
  new SpectrogramComponent(
    "#spec",
    AnalyzeSettingsService.spectrogramRenderWidth(false),
    AnalyzeSettingsService.spectrogramRenderHeightBase(false),
    analyzeService,
    analyzeSettingsService.toProps(),
    audioBuffer.sampleRate,
    ch,
    channels,
    label,
  );
  return root;
}

function paintedTags(root: HTMLElement): string[] {
  const axis = root.querySelector<HTMLCanvasElement>(".axisCanvas");
  const ctx = axis.getContext("2d");
  return jest
    .mocked(ctx.fillText)
    .mock.calls.map((call) => String(call[0]))
    .filter((text) => /^(Lch|Rch|ch\d+|[WXYZ])$/.test(text));
}

describe("spectrogramComponent channel labels", () => {
  test("stereo keeps the painted Lch / Rch tags", () => {
    expect(paintedTags(mountSpectrogram(2, 0))).toEqual(["Lch"]);
    document.body.innerHTML = "";
    expect(paintedTags(mountSpectrogram(2, 1))).toEqual(["Rch"]);
  });

  test("other callers keep the painted ch<n> tag for >2 channels", () => {
    expect(paintedTags(mountSpectrogram(6, 4))).toEqual(["ch5"]);
  });

  test("an explicit raw label replaces the painted tag", () => {
    expect(paintedTags(mountSpectrogram(4, 3, { channelLabel: "X" }))).toEqual([
      "X",
    ]);
  });

  test("paintChannelLabel false leaves room for a DOM tag", () => {
    expect(
      paintedTags(
        mountSpectrogram(4, 0, {
          channelLabel: "W",
          paintChannelLabel: false,
        }),
      ),
    ).toEqual([]);
  });

  test("mono paints nothing either way", () => {
    expect(paintedTags(mountSpectrogram(1, 0))).toEqual([]);
  });
});
