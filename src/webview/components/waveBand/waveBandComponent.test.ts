import { createAudioContext } from "../../../__mocks__/helper";
import AnalyzeService from "../../services/analyzeService";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import PlayerService from "../../services/playerService";
import PlayerSettingsService from "../../services/playerSettingsService";
import type { RawSourceViewOptions } from "../../utils/rawChannelLabels";
import WaveBandComponent from "./waveBandComponent";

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

/** Shared harness: real services, mock Web Audio, fresh DOM root. */
function mountWaveBand(
  channels: number,
  options: {
    length?: number;
    rawView?: RawSourceViewOptions;
    liveMonitoringMode?: string;
  } = {},
) {
  const length = options.length ?? 4410;
  document.body.innerHTML =
    '<div id="waveBand"><div class="channels"></div></div>';
  const audioContext = createAudioContext(44100);
  const audioBuffer = audioContext.createBuffer(channels, length, 44100);
  // Distinct per-channel content: lane 0 stays silent so a wrong channel read
  // is visible in the read counts as well as the pixels.
  for (let ch = 1; ch < channels; ch++) {
    audioBuffer.copyToChannel(new Float32Array(length).fill(0.1 * ch), ch);
  }
  const analyzeSettingsService = AnalyzeSettingsService.fromDefaultSetting(
    analyzeDefault,
    audioBuffer,
  );
  if (options.liveMonitoringMode) {
    analyzeSettingsService.liveMonitoringMode =
      options.liveMonitoringMode as never;
  }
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
  const component = new WaveBandComponent(
    "#waveBand .channels",
    audioBuffer,
    analyzeSettingsService,
    playerService,
    analyzeService,
    undefined,
    options.rawView,
  );
  return {
    component,
    audioBuffer,
    analyzeSettingsService,
    analyzeService,
    playerService,
    playerSettingsService,
    channelsRoot: document.querySelector("#waveBand .channels") as HTMLElement,
  };
}

function laneLabels(): (string | null)[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("#waveBand .waveBand__channel"),
  ).map(
    (lane) =>
      lane.querySelector(".waveBand__channelLabel")?.textContent ?? null,
  );
}

function laneChannelTagPaints(): string[] {
  const tags: string[] = [];
  for (const canvas of Array.from(
    document.querySelectorAll<HTMLCanvasElement>(
      "#waveBand .waveBand__channel .axisCanvas",
    ),
  )) {
    const ctx = canvas.getContext("2d");
    for (const call of jest.mocked(ctx.fillText).mock.calls) {
      const text = String(call[0]);
      if (/^(Lch|Rch|ch\d+|[WXYZ])$/.test(text)) {
        tags.push(text);
      }
    }
  }
  return tags;
}

describe("waveBandComponent raw multichannel views", () => {
  test("six raw channels render every index without monitor-mode folding", () => {
    const { component, playerService } = mountWaveBand(6, {
      liveMonitoringMode: "l",
    });
    expect(
      document.querySelectorAll("#waveBand .waveBand__channel"),
    ).toHaveLength(6);
    expect(laneLabels()).toEqual(["ch1", "ch2", "ch3", "ch4", "ch5", "ch6"]);
    // The painted canvas text is suppressed so a lane shows one name only.
    expect(laneChannelTagPaints()).toEqual([]);
    component.dispose();
    playerService.dispose();
  });

  test("monitor mode changes do not rebuild raw lanes or re-read audio", () => {
    const { component, audioBuffer, analyzeSettingsService, playerService } =
      mountWaveBand(5);
    const reads = jest.spyOn(audioBuffer, "getChannelData");
    const figuresBefore = document.querySelectorAll(
      "#waveBand .userInputDiv",
    ).length;
    analyzeSettingsService.liveMonitoringMode = "m";
    analyzeSettingsService.liveMonitoringMode = "l";
    analyzeSettingsService.liveMonitoringMode = "swap";
    expect(reads).not.toHaveBeenCalled();
    expect(
      document.querySelectorAll("#waveBand .waveBand__channel"),
    ).toHaveLength(5);
    expect(document.querySelectorAll("#waveBand .userInputDiv")).toHaveLength(
      figuresBefore,
    );
    component.dispose();
    playerService.dispose();
    reads.mockRestore();
  });

  test("a declared FOA order labels lanes W/Y/Z/X without touching samples", () => {
    const { component, audioBuffer, playerService } = mountWaveBand(4, {
      rawView: { foaOrder: "WYZX" },
    });
    const reads = jest.spyOn(audioBuffer, "getChannelData");
    expect(laneLabels()).toEqual(["W", "Y", "Z", "X"]);
    component.setRawViewOptions({ foaOrder: "WXYZ" });
    expect(laneLabels()).toEqual(["W", "X", "Y", "Z"]);
    expect(reads).not.toHaveBeenCalled();
    expect(
      document.querySelectorAll("#waveBand .waveBand__channel"),
    ).toHaveLength(4);
    component.dispose();
    playerService.dispose();
    reads.mockRestore();
  });

  test("retagging keeps selection, zoom and the mounted canvases", () => {
    const { component, analyzeSettingsService, playerService } = mountWaveBand(
      4,
      { rawView: { foaOrder: "WYZX" } },
    );
    analyzeSettingsService.minTime = 0.25;
    analyzeSettingsService.maxTime = 0.75;
    const canvases = Array.from(
      document.querySelectorAll("#waveBand .waveBand__channel .mainCanvas"),
    );
    const rangeBefore = {
      min: analyzeSettingsService.minTime,
      max: analyzeSettingsService.maxTime,
    };
    component.setRawViewOptions({ labels: ["FL", "FR", "BL", "BR"] });
    expect(laneLabels()).toEqual(["FL", "FR", "BL", "BR"]);
    expect(component.channelLabels).toEqual(["FL", "FR", "BL", "BR"]);
    expect(
      Array.from(
        document.querySelectorAll("#waveBand .waveBand__channel .mainCanvas"),
      ),
    ).toEqual(canvases);
    // Retagging rewrites text only; the view range is untouched.
    expect(analyzeSettingsService.minTime).toBe(rangeBefore.min);
    expect(analyzeSettingsService.maxTime).toBe(rangeBefore.max);
    expect(laneChannelTagPaints()).toEqual([]);
    component.dispose();
    playerService.dispose();
  });

  test("mode or order changes never re-read the raw source", () => {
    const { component, audioBuffer, analyzeSettingsService, playerService } =
      mountWaveBand(4, { rawView: { foaOrder: "WYZX" } });
    const reads = jest.spyOn(audioBuffer, "getChannelData");
    analyzeSettingsService.liveMonitoringMode = "s";
    component.setRawViewOptions({ foaOrder: "WXYZ" });
    analyzeSettingsService.liveMonitoringMode = "lr";
    expect(reads).not.toHaveBeenCalled();
    component.dispose();
    playerService.dispose();
    reads.mockRestore();
  });
});

describe("waveBandComponent mono/stereo regression", () => {
  test("stereo keeps the painted L/R channel tags", () => {
    const { component, playerService } = mountWaveBand(2);
    expect(
      document.querySelectorAll("#waveBand .waveBand__channel"),
    ).toHaveLength(2);
    expect(laneLabels()).toEqual([null, null]);
    // Legacy stereo labels are still painted on the canvas, not DOM.
    expect(laneChannelTagPaints().sort()).toEqual(["Lch", "Rch"]);
    component.dispose();
    playerService.dispose();
  });

  test("mono renders one lane and the monitor mode still folds stereo", () => {
    const { component, playerService } = mountWaveBand(1);
    expect(
      document.querySelectorAll("#waveBand .waveBand__channel"),
    ).toHaveLength(1);
    component.dispose();
    playerService.dispose();

    const stereo = mountWaveBand(2);
    stereo.analyzeSettingsService.liveMonitoringMode = "m";
    expect(
      document.querySelectorAll("#waveBand .waveBand__channel"),
    ).toHaveLength(1);
    expect(
      document.querySelector("#waveBand .waveBand__channel .axisCanvas"),
    ).not.toBeNull();
    stereo.component.dispose();
    stereo.playerService.dispose();
  });
});
