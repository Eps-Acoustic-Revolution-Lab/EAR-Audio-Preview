import { createAudioContext } from "../../../__mocks__/helper";
import { FftBackend } from "../../services/analyzeSettingsService";
import AnalyzeService from "../../services/analyzeService";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import PlayerService from "../../services/playerService";
import PlayerSettingsService from "../../services/playerSettingsService";
import type { RawSourceViewOptions } from "../../utils/rawChannelLabels";
import AnalyzerComponent from "./analyzerComponent";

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

function mountAnalyzer(
  channels: number,
  options: {
    length?: number;
    rawView?: RawSourceViewOptions;
    liveMonitoringMode?: string;
    fftBackend?: FftBackend;
  } = {},
) {
  document.body.innerHTML = '<div id="analyzer"></div>';
  const audioContext = createAudioContext(44100);
  const length = options.length ?? 2048;
  const audioBuffer = audioContext.createBuffer(channels, length, 44100);
  for (let ch = 0; ch < channels; ch++) {
    audioBuffer.copyToChannel(
      new Float32Array(length).fill(0.05 * (ch + 1)),
      ch,
    );
  }
  const analyzeSettingsService = AnalyzeSettingsService.fromDefaultSetting(
    analyzeDefault,
    audioBuffer,
  );
  if (options.liveMonitoringMode) {
    analyzeSettingsService.liveMonitoringMode =
      options.liveMonitoringMode as never;
  }
  if (options.fftBackend !== undefined) {
    analyzeSettingsService.fftBackend = options.fftBackend;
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
  const component = new AnalyzerComponent(
    "#analyzer",
    audioBuffer,
    analyzeService,
    analyzeSettingsService,
    playerService,
    undefined,
    options.rawView,
  );
  return {
    component,
    audioBuffer,
    analyzeService,
    analyzeSettingsService,
    playerService,
    playerSettingsService,
  };
}

function spectrogramRows(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      "#analyzer .analyzeResultBox > .canvasBox",
    ),
  );
}

function rowLabels(): (string | null)[] {
  return spectrogramRows().map(
    (row) => row.querySelector(".analyzer__channelLabel")?.textContent ?? null,
  );
}

describe("analyzerComponent raw multichannel spectrogram", () => {
  test("four raw channels each get a spectrogram row, in original order", () => {
    const { component, playerService } = mountAnalyzer(4, {
      rawView: { foaOrder: "WYZX" },
    });
    expect(spectrogramRows()).toHaveLength(4);
    expect(rowLabels()).toEqual(["W", "Y", "Z", "X"]);
    expect(spectrogramRows().map((row) => row.dataset.channelIndex)).toEqual([
      "0",
      "1",
      "2",
      "3",
    ]);
    component.dispose();
    playerService.dispose();
  });

  test("six channels ignore a stereo monitor mode and keep every row", () => {
    const { component, analyzeSettingsService, playerService } = mountAnalyzer(
      6,
      { liveMonitoringMode: "l" },
    );
    expect(spectrogramRows()).toHaveLength(6);
    expect(rowLabels()).toEqual(["ch1", "ch2", "ch3", "ch4", "ch5", "ch6"]);
    analyzeSettingsService.liveMonitoringMode = "m";
    expect(spectrogramRows()).toHaveLength(6);
    component.dispose();
    playerService.dispose();
  });

  test("retagging updates DOM labels without re-requesting STFT", () => {
    const { component, analyzeService, analyzeSettingsService, playerService } =
      mountAnalyzer(4, { rawView: { foaOrder: "WYZX" } });
    const analyzeSpy = jest.spyOn(analyzeService, "analyze");
    const stftSpy = jest.spyOn(analyzeService, "getSpectrogram");
    const rowsBefore = spectrogramRows();
    analyzeSettingsService.minTime = 0.002;
    analyzeSettingsService.maxTime = 0.004;

    component.setRawViewOptions({ foaOrder: "WXYZ" });

    expect(rowLabels()).toEqual(["W", "X", "Y", "Z"]);
    expect(spectrogramRows()).toEqual(rowsBefore);
    expect(analyzeSpy).not.toHaveBeenCalled();
    expect(stftSpy).not.toHaveBeenCalled();
    expect(analyzeSettingsService.minTime).toBe(0.002);
    expect(analyzeSettingsService.maxTime).toBe(0.004);
    component.dispose();
    playerService.dispose();
    analyzeSpy.mockRestore();
    stftSpy.mockRestore();
  });

  test("explicit labels win over a declared order", () => {
    const { component, playerService } = mountAnalyzer(3, {
      rawView: { foaOrder: "WYZX", labels: ["FL", "FR", "C"] },
    });
    expect(rowLabels()).toEqual(["FL", "FR", "C"]);
    component.dispose();
    playerService.dispose();
  });

  test("FOA order, normalization and pose changes never re-read raw samples", () => {
    const {
      component,
      audioBuffer,
      analyzeService,
      analyzeSettingsService,
      playerService,
    } = mountAnalyzer(4, { rawView: { foaOrder: "WYZX" } });
    const reads = jest.spyOn(audioBuffer, "getChannelData");
    const stft = jest.spyOn(analyzeService, "getSpectrogram");
    const requestSpy = jest.spyOn(analyzeService, "ensureHostStftReady");

    // Route / normalization / pose live outside these views; a label-only
    // update models the whole user-visible surface of those changes here.
    component.setRawViewOptions({
      foaOrder: "WXYZ",
      labels: ["W", "X", "Y", "Z"],
    });
    component.setRawViewOptions({ foaOrder: "WXZY" as never });
    component.setRawViewOptions({ foaOrder: null });

    expect(reads).not.toHaveBeenCalled();
    expect(stft).not.toHaveBeenCalled();
    expect(requestSpy).not.toHaveBeenCalled();
    expect(rowLabels()).toEqual(["ch1", "ch2", "ch3", "ch4"]);
    expect(analyzeSettingsService.maxTime).toBeGreaterThan(0);

    reads.mockRestore();
    stft.mockRestore();
    requestSpy.mockRestore();
    component.dispose();
    playerService.dispose();
  });

  test("a stale host STFT render cannot overwrite a newer one", async () => {
    // A stub spectrum keeps the paint step independent of the host backend.
    const spectrumSpy = jest
      .spyOn(AnalyzeService.prototype, "getSpectrogram")
      .mockReturnValue([
        [-10, -20],
        [-30, -40],
      ]);
    const pending: (() => void)[] = [];
    const ensureSpy = jest
      .spyOn(AnalyzeService.prototype, "ensureHostStftReady")
      .mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            pending.push(resolve);
          }),
      );

    // Render A starts in the constructor (four raw rows) and stays pending.
    const { component, analyzeService, playerService } = mountAnalyzer(4, {
      fftBackend: FftBackend.Essentia,
    });
    const aIndices = pending.map((_, index) => index);
    expect(aIndices).toHaveLength(4);
    // Render B supersedes A before A's host round-trip returns.
    analyzeService.analyze();
    const bIndices = pending
      .map((_, index) => index)
      .filter((index) => !aIndices.includes(index));
    expect(bIndices).toHaveLength(4);

    for (const index of bIndices) {
      pending[index]();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    const paintedRows = spectrogramRows();
    expect(paintedRows).toHaveLength(4);

    // A settles late: its stale payload must not replace the newer canvas.
    for (const index of aIndices) {
      pending[index]();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(spectrogramRows()).toHaveLength(4);
    expect(spectrogramRows()[0]).toBe(paintedRows[0]);

    ensureSpy.mockRestore();
    spectrumSpy.mockRestore();
    component.dispose();
    playerService.dispose();
  });

  test("a superseded render releases its derived mid/side service", async () => {
    // A stub spectrum keeps the paint step independent of the host backend.
    const spectrumSpy = jest
      .spyOn(AnalyzeService.prototype, "getSpectrogram")
      .mockReturnValue([
        [-10, -20],
        [-30, -40],
      ]);
    const { component, analyzeService, playerService } = mountAnalyzer(2, {
      fftBackend: FftBackend.Essentia,
      liveMonitoringMode: "m",
    });
    const pending: (() => void)[] = [];
    const ensureSpy = jest
      .spyOn(AnalyzeService.prototype, "ensureHostStftReady")
      .mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            pending.push(resolve);
          }),
      );
    const disposeSpy = jest.spyOn(AnalyzeService.prototype, "dispose");

    analyzeService.analyze();
    await Promise.resolve();
    const disposeBefore = disposeSpy.mock.calls.length;
    // The newest render wins; settling the older one must release its own
    // derived service instead of adopting it.
    pending[pending.length - 1]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    pending[0]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(disposeSpy.mock.calls.length).toBeGreaterThan(disposeBefore);

    ensureSpy.mockRestore();
    disposeSpy.mockRestore();
    spectrumSpy.mockRestore();
    component.dispose();
    playerService.dispose();
  });
});

describe("analyzerComponent mono/stereo regression", () => {
  test("stereo still renders one painted row per channel", () => {
    const { component, playerService } = mountAnalyzer(2);
    expect(spectrogramRows()).toHaveLength(2);
    expect(rowLabels()).toEqual([null, null]);
    component.dispose();
    playerService.dispose();
  });

  test("mono keeps a single row", () => {
    const { component, playerService } = mountAnalyzer(1);
    expect(spectrogramRows()).toHaveLength(1);
    expect(rowLabels()).toEqual([null]);
    component.dispose();
    playerService.dispose();
  });
});
