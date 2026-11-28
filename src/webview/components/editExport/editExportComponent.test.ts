import { AnalyzeDefault, PlayerDefault } from "../../../config";
import { createAudioContext, MockAudioBuffer } from "../../../__mocks__/helper";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import EditExportSettingsService from "../../services/editExportSettingsService";
import EditListenService from "../../services/editListenService";
import PlayerService from "../../services/playerService";
import PlayerSettingsService from "../../services/playerSettingsService";
import EditExportComponent from "./editExportComponent";

function makeBuffer(channels: number): AudioBuffer {
  const buffer = new MockAudioBuffer(
    channels,
    4800,
    48000,
  ) as unknown as AudioBuffer;
  for (let ch = 0; ch < channels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      data[i] = 0.05 * (ch + 1);
    }
  }
  return buffer;
}

function mountComponent(channels: number, labels?: string[]) {
  document.body.innerHTML = '<div id="editHost"></div>';
  const audioContext = createAudioContext(48000);
  const audioBuffer = makeBuffer(channels);
  const playerSettings = PlayerSettingsService.fromDefaultSetting(
    { initialVolume: 100 } as PlayerDefault,
    audioBuffer,
  );
  const analyzeSettings = AnalyzeSettingsService.fromDefaultSetting(
    {} as AnalyzeDefault,
    audioBuffer,
  );
  const playerService = new PlayerService(
    audioContext,
    audioBuffer,
    playerSettings,
    analyzeSettings,
  );
  const editExportSettings = EditExportSettingsService.create(audioBuffer);
  const editListenService = new EditListenService(
    audioBuffer,
    editExportSettings,
    playerSettings,
    analyzeSettings,
    playerService,
  );
  const component = new EditExportComponent(
    "#editHost",
    audioBuffer,
    editExportSettings,
    editListenService,
    playerSettings,
    analyzeSettings,
    playerService,
    jest.fn(),
    null,
    undefined,
    labels,
  );
  return {
    component,
    dispose: () => {
      component.dispose();
      editListenService.dispose();
      playerService.dispose();
      analyzeSettings.dispose();
      playerSettings.dispose();
    },
  };
}

const channelModeLabels = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>(
      ".js-editExport-channelModes .earEqSegment__option",
    ),
  ).map((el) => el.textContent);

const laneLabels = () =>
  Array.from(document.querySelectorAll(".editExport__laneLabel")).map(
    (el) => el.textContent,
  );

describe("EditExportComponent raw multichannel preview", () => {
  test("renders one stacked lane per raw channel with in-order chN defaults", () => {
    const { dispose } = mountComponent(4);
    const lanes = Array.from(document.querySelectorAll(".editExport__lane"));
    expect(lanes).toHaveLength(4);
    expect(
      lanes.map((lane) => (lane as HTMLElement).dataset.channelIndex),
    ).toEqual(["0", "1", "2", "3"]);
    expect(document.querySelectorAll(".editExport__dragLayer")).toHaveLength(1);
    expect(
      document.querySelector(".editExport__lanes .editExport__dragLayer"),
    ).not.toBeNull();
    expect(laneLabels()).toEqual(["ch1", "ch2", "ch3", "ch4"]);
    dispose();
  });

  test("channel UI exposes only As-is for >2 channels", () => {
    const { dispose } = mountComponent(4);
    expect(channelModeLabels()).toEqual(["As-is"]);
    expect(
      document.querySelector(".js-editExport-multichannelHint")?.textContent,
    ).toContain("4 raw channels");
    dispose();
  });

  test("mono and stereo keep every channel mode", () => {
    for (const channels of [1, 2]) {
      const { dispose } = mountComponent(channels);
      expect(channelModeLabels()).toEqual([
        "As-is",
        "Mono mix",
        "L only",
        "R only",
        "Fake stereo",
      ]);
      expect(document.querySelector(".editExport__lanes")).toBeNull();
      expect(
        document.querySelector(".js-editExport-multichannelHint"),
      ).toBeNull();
      dispose();
    }
  });

  test("optional raw labels replace default tags without changing order", () => {
    const labels = ["W", "Y", "Z", "X"];
    const { dispose, component } = mountComponent(4, labels);
    expect(labels.map((_, index) => component.channelLabel(index))).toEqual(
      labels,
    );
    expect(laneLabels()).toEqual(labels);
    dispose();
  });

  test("missing or blank dynamic labels fall back to chN", () => {
    const { dispose } = mountComponent(4, ["W", "  ", ""]);
    expect(laneLabels()).toEqual(["W", "ch2", "ch3", "ch4"]);
    expect(
      Array.from(
        document.querySelectorAll<HTMLElement>(".editExport__lane"),
      ).map((lane) => lane.dataset.channelIndex),
    ).toEqual(["0", "1", "2", "3"]);
    dispose();
  });
});
