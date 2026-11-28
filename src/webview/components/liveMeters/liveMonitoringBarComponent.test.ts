import { MockAudioBuffer } from "../../../__mocks__/helper";
import { EventType } from "../../events";
import AnalyzeService from "../../services/analyzeService";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import { AnalyzeDefault } from "../../../config";
import LiveMonitoringBarComponent from "./liveMonitoringBarComponent";

function click(el: HTMLElement) {
  el.dispatchEvent(new MouseEvent(EventType.CLICK));
}

describe("liveMonitoringBarComponent", () => {
  let analyzeService: AnalyzeService;
  let analyzeSettingsService: AnalyzeSettingsService;
  let bar: LiveMonitoringBarComponent;

  beforeAll(() => {
    document.body.innerHTML = '<div id="transportMonitorMount"></div>';
    // MockAudioBuffer(numberOfChannels, length, sampleRate): this is a stereo
    // document, which is what the solo-matrix assertions below describe.
    const audioBuffer = new MockAudioBuffer(
      2,
      44100,
      44100,
    ) as unknown as AudioBuffer;
    analyzeService = new AnalyzeService(audioBuffer);
    const analyzeDefault = {} as AnalyzeDefault;
    analyzeSettingsService = AnalyzeSettingsService.fromDefaultSetting(
      analyzeDefault,
      audioBuffer,
    );
    bar = new LiveMonitoringBarComponent(
      "#transportMonitorMount",
      analyzeSettingsService,
    );
  });

  afterAll(() => {
    analyzeService.dispose();
    analyzeSettingsService.dispose();
    bar.dispose();
  });

  test("SW⇄LR selects swap mode (mutually exclusive with LR)", () => {
    const swapBtn = document.querySelector(
      ".js-lm-swap-mode",
    ) as HTMLButtonElement;
    const lrBtn = document.querySelector(".js-lm-lr") as HTMLButtonElement;
    expect(analyzeSettingsService.liveMonitoringMode).toBe("lr");
    click(swapBtn);
    expect(analyzeSettingsService.liveMonitoringMode).toBe("swap");
    expect(swapBtn.classList.contains("earEqPill--active")).toBe(true);
    expect(lrBtn.classList.contains("earEqPill--active")).toBe(false);
    click(lrBtn);
    expect(analyzeSettingsService.liveMonitoringMode).toBe("lr");
  });

  test("band RESET clears solo mask and band active UI", () => {
    analyzeSettingsService.monitorBandSoloMask = 0b011;
    click(document.querySelector(".js-lm-bands-reset") as HTMLButtonElement);
    expect(analyzeSettingsService.monitorBandSoloMask).toBe(0);
    const bands = document.querySelectorAll(".js-lm-band");
    expect(
      [...bands].every(
        (b) => !(b as HTMLElement).classList.contains("earEqPill--active"),
      ),
    ).toBe(true);
  });

  test("band toggle flips bitmask and active class", () => {
    analyzeSettingsService.resetMonitorBandSolo();
    const b1 = document.querySelector(
      '.js-lm-band[data-band="1"]',
    ) as HTMLButtonElement;
    click(b1);
    expect((analyzeSettingsService.monitorBandSoloMask >> 1) & 1).toBe(1);
    expect(b1.classList.contains("earEqPill--active")).toBe(true);
    click(b1);
    expect(analyzeSettingsService.monitorBandSoloMask & (1 << 1)).toBe(0);
  });
});

describe("liveMonitoringBarComponent multichannel", () => {
  const STEREO_ONLY = [
    ".js-lm-swap-mode",
    ".js-lm-l",
    ".js-lm-r",
    ".js-lm-m",
    ".js-lm-s",
  ];

  function mountBar(channels: number) {
    document.body.innerHTML = '<div id="transportMonitorMount"></div>';
    const audioBuffer = new MockAudioBuffer(
      channels,
      44100,
      44100,
    ) as unknown as AudioBuffer;
    const analyzeSettingsService = AnalyzeSettingsService.fromDefaultSetting(
      {} as AnalyzeDefault,
      audioBuffer,
    );
    const bar = new LiveMonitoringBarComponent(
      "#transportMonitorMount",
      analyzeSettingsService,
    );
    return { bar, analyzeSettingsService };
  }

  test("a four-channel document disables the stereo solo matrix", () => {
    const { bar, analyzeSettingsService } = mountBar(4);
    try {
      expect(analyzeSettingsService.canUseSoloMonitoringModes).toBe(false);
      for (const selector of STEREO_ONLY) {
        const btn = document.querySelector(selector) as HTMLButtonElement;
        expect(btn.disabled).toBe(true);
      }
      expect(
        (document.querySelector(".js-lm-lr") as HTMLButtonElement).disabled,
      ).toBe(false);
      // Disabling is a UI statement only: the stereo preference is untouched.
      expect(analyzeSettingsService.requestedLiveMonitoringMode).toBe("lr");
    } finally {
      bar.dispose();
      analyzeSettingsService.dispose();
    }
  });

  test("disabling solo buttons does not overwrite the stereo preference", () => {
    const { bar, analyzeSettingsService } = mountBar(2);
    try {
      analyzeSettingsService.liveMonitoringMode = "s";
      expect(analyzeSettingsService.requestedLiveMonitoringMode).toBe("s");

      // Switch to a 4-channel document: effective lr, preference intact.
      (
        analyzeSettingsService as unknown as { _channelCount: number }
      )._channelCount = 4;
      analyzeSettingsService.dispatchEvent(
        new CustomEvent(EventType.AS_UPDATE_LIVE_MONITORING_MODE, {
          detail: { value: analyzeSettingsService.liveMonitoringMode },
        }),
      );
      expect(analyzeSettingsService.liveMonitoringMode).toBe("lr");
      expect(analyzeSettingsService.requestedLiveMonitoringMode).toBe("s");
      expect(analyzeSettingsService.toCachedDefaults().liveMonitoringMode).toBe(
        "s",
      );
    } finally {
      bar.dispose();
      analyzeSettingsService.dispose();
    }
  });

  test("a stereo document keeps the solo matrix usable", () => {
    const { bar, analyzeSettingsService } = mountBar(2);
    try {
      for (const selector of STEREO_ONLY) {
        const btn = document.querySelector(selector) as HTMLButtonElement;
        expect(btn.disabled).toBe(false);
      }
    } finally {
      bar.dispose();
      analyzeSettingsService.dispose();
    }
  });

  test("the route badge is only mounted for a host that owns a monitor", () => {
    document.body.innerHTML = '<div id="transportMonitorMount"></div>';
    const audioBuffer = new MockAudioBuffer(
      4,
      44100,
      44100,
    ) as unknown as AudioBuffer;
    const analyzeSettingsService = AnalyzeSettingsService.fromDefaultSetting(
      {} as AnalyzeDefault,
      audioBuffer,
    );
    const bar = new LiveMonitoringBarComponent(
      "#transportMonitorMount",
      analyzeSettingsService,
    );
    try {
      const badge = document.querySelector(
        "#transportMonitorMount .foaRouteBadge",
      ) as HTMLElement;
      expect(badge).toBeNull();
      expect(document.querySelector("[data-foa-route-mount]")).not.toBeNull();
    } finally {
      bar.dispose();
      analyzeSettingsService.dispose();
    }
  });
});
