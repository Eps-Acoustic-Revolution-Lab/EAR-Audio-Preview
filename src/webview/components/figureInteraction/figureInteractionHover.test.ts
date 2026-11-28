import { createAudioContext } from "../../../__mocks__/helper";
import { EventType, type CursorReadoutPayload } from "../../events";
import AnalyzeService from "../../services/analyzeService";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import LoudnessService from "../../services/loudnessService";
import PlayerService from "../../services/playerService";
import PlayerSettingsService from "../../services/playerSettingsService";
import FigureInteractionComponent from "./figureInteractionComponent";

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

const playerDefault = {
  volumeUnitDb: true,
  initialVolumeDb: 0.0,
  initialVolume: 1.0,
  enableSpacekeyPlay: true,
  enableSeekToPlay: true,
  enableHpf: false,
  hpfFrequency: PlayerSettingsService.FILTER_FREQUENCY_HPF_DEFAULT,
  enableLpf: false,
  lpfFrequency: PlayerSettingsService.FILTER_FREQUENCY_LPF_DEFAULT,
  matchFilterFrequencyToSpectrogram: false,
};

/**
 * Build one figure over a buffer whose channels have very different levels, so
 * a readout taken from the wrong channel is impossible to miss.
 */
function mountFigure(
  channels: number,
  channelIndex: number,
  options: { view?: { channelLabel?: string } } = {},
) {
  document.body.innerHTML = '<div id="figure"></div>';
  const audioContext = createAudioContext(44100);
  const audioBuffer = audioContext.createBuffer(channels, 4410, 44100);
  for (let ch = 0; ch < channels; ch++) {
    audioBuffer.copyToChannel(new Float32Array(4410).fill(0.01 * (ch + 1)), ch);
  }
  const analyzeSettingsService = AnalyzeSettingsService.fromDefaultSetting(
    analyzeDefault,
    audioBuffer,
  );
  const playerSettingsService = PlayerSettingsService.fromDefaultSetting(
    playerDefault,
    audioBuffer,
  );
  const playerService = new PlayerService(
    audioContext,
    audioBuffer,
    playerSettingsService,
    analyzeSettingsService,
  );
  const analyzeService = new AnalyzeService(audioBuffer);
  const loudnessService = new LoudnessService(audioBuffer);
  const figure = new FigureInteractionComponent(
    "#figure",
    true,
    playerService,
    analyzeService,
    analyzeSettingsService,
    audioBuffer,
    channelIndex,
    loudnessService,
    options.view,
  );
  return {
    figure,
    playerService,
    analyzeService,
    analyzeSettingsService,
    loudnessService,
  };
}

/** Fake geometry so the pointer lands inside the plot area. */
function stubGeometry(root: HTMLElement) {
  root.getBoundingClientRect = () =>
    ({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 200,
      bottom: 100,
      width: 200,
      height: 100,
      toJSON: () => ({}),
    }) as DOMRect;
  const input = root.querySelector(".userInputDiv") as HTMLElement;
  input.getBoundingClientRect = root.getBoundingClientRect;
  return input;
}

function hover(
  input: HTMLElement,
  clientX: number,
): Promise<CursorReadoutPayload> {
  return new Promise((resolve) => {
    window.addEventListener(
      EventType.CURSOR_READOUT,
      (event: CustomEvent<CursorReadoutPayload>) => {
        if (event.detail.kind !== "clear") {
          resolve(event.detail);
        }
      },
      { once: true },
    );
    input.dispatchEvent(
      new MouseEvent("mousemove", { clientX, clientY: 40, bubbles: true }),
    );
  });
}

describe("figureInteractionComponent multichannel hover", () => {
  /** Record window slices without depending on the optional WASM module. */
  function recordTruePeak(loudnessService: LoudnessService) {
    return jest
      .spyOn(loudnessService, "truePeakWindow")
      .mockImplementation(() => ({ l: -6, r: -6, max: -6 }));
  }

  test("a raw lane measures dBTP on its own channel, not the first two", async () => {
    const { figure, loudnessService, playerService } = mountFigure(6, 4);
    const tp = recordTruePeak(loudnessService);
    const input = stubGeometry(
      document.querySelector("#figure") as HTMLElement,
    );
    await hover(input, 120);
    expect(tp).toHaveBeenCalledTimes(1);
    const [left] = tp.mock.calls[0];
    // Channel 5 holds 0.05; the linked L/R pair would hold 0.01 / 0.02.
    expect(left[0]).toBeCloseTo(0.05, 6);
    figure.dispose();
    playerService.dispose();
  });

  test("the readout names the viewed raw channel", async () => {
    const { figure, loudnessService, playerService } = mountFigure(4, 2, {
      view: { channelLabel: "Z" },
    });
    recordTruePeak(loudnessService);
    const input = stubGeometry(
      document.querySelector("#figure") as HTMLElement,
    );
    const detail = (await hover(input, 100)) as Extract<
      CursorReadoutPayload,
      { kind: "waveform" }
    >;
    expect(detail.channelIndex).toBe(2);
    // RMS / Peak come from the hovered channel (0.03), not channel 1.
    expect(detail.rms).toBeCloseTo(0.03, 6);
    expect(detail.peak).toBeCloseTo(0.03, 6);
    const readout = document.querySelector(".figureHoverReadout");
    expect(readout?.textContent).toContain("Z");
    expect(readout?.textContent).not.toContain("Ch 3");
    figure.dispose();
    playerService.dispose();
  });

  test("stereo keeps the linked L/R true-peak pair and the Ch <n> label", async () => {
    const { figure, loudnessService, playerService } = mountFigure(2, 1);
    const tp = recordTruePeak(loudnessService);
    const input = stubGeometry(
      document.querySelector("#figure") as HTMLElement,
    );
    await hover(input, 60);
    const [left, right] = tp.mock.calls[0];
    expect(left[0]).toBeCloseTo(0.01, 6);
    expect(right?.[0]).toBeCloseTo(0.02, 6);
    const readout = document.querySelector(".figureHoverReadout");
    expect(readout?.textContent).toContain("Ch 2");
    figure.dispose();
    playerService.dispose();
  });

  test("mono hover still reports the only channel", async () => {
    const { figure, loudnessService, playerService } = mountFigure(1, 0);
    const tp = recordTruePeak(loudnessService);
    const input = stubGeometry(
      document.querySelector("#figure") as HTMLElement,
    );
    await hover(input, 40);
    const [left, right] = tp.mock.calls[0];
    expect(left[0]).toBeCloseTo(0.01, 6);
    expect(right).toBeNull();
    figure.dispose();
    playerService.dispose();
  });
});
