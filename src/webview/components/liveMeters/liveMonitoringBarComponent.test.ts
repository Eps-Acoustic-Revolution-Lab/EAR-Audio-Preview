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

  test("SW⇄LR toggles swap ↔ lr and updates stage data-active-mode", () => {
    const swapBtn = document.querySelector(
      ".js-lm-swap-mode",
    ) as HTMLButtonElement;
    const lrBtn = document.querySelector(".js-lm-lr") as HTMLButtonElement;
    const stage = document.querySelector(".lmStage") as HTMLElement;
    expect(analyzeSettingsService.liveMonitoringMode).toBe("lr");
    click(swapBtn);
    expect(analyzeSettingsService.liveMonitoringMode).toBe("swap");
    expect(stage.dataset.activeMode).toBe("swap");
    expect(swapBtn.classList.contains("earEqPill--active")).toBe(true);
    expect(lrBtn.classList.contains("earEqPill--active")).toBe(false);
    // Clicking swap again returns cleanly to normal stereo LR
    click(swapBtn);
    expect(analyzeSettingsService.liveMonitoringMode).toBe("lr");
    expect(stage.dataset.activeMode).toBe("lr");
    expect(swapBtn.classList.contains("earEqPill--active")).toBe(false);
    expect(lrBtn.classList.contains("earEqPill--active")).toBe(true);
  });

  test("clicking polar canvas zones selects Mid, Side, Left, Right, and toggles back to LR", () => {
    const polar = document.querySelector(
      ".js-lm-polarCanvas",
    ) as HTMLCanvasElement;
    expect(polar).toBeTruthy();
    const rectSpy = jest.spyOn(polar, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 340,
      height: 156,
      right: 340,
      bottom: 156,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    try {
      const clickAt = (clientX: number, clientY: number) => {
        polar.dispatchEvent(
          new MouseEvent("pointerdown", { button: 0, clientX, clientY }),
        );
      };
      const hoverAt = (clientX: number, clientY: number) => {
        polar.dispatchEvent(
          new MouseEvent("pointermove", { clientX, clientY }),
        );
      };
      const readout = document.querySelector(
        ".js-lm-modeReadout",
      ) as HTMLElement;

      // Hovering Mid beam previews "MID" in top-right status readout
      hoverAt(170, 56);
      expect(readout.textContent).toBe("MID");
      expect(readout.classList.contains("lmStage__readout--preview")).toBe(
        true,
      );
      // Hovering outer wing previews "SIDE"
      hoverAt(262, 120);
      expect(readout.textContent).toBe("SIDE");
      // Leaving restores active status ("STEREO")
      polar.dispatchEvent(new MouseEvent("pointerleave"));
      expect(readout.textContent).toBe("STEREO");
      expect(readout.classList.contains("lmStage__readout--preview")).toBe(
        false,
      );

      // Hovering reverse button previews "REVERSE"
      const swapBtn = document.querySelector(
        ".js-lm-swap-mode",
      ) as HTMLButtonElement;
      swapBtn.dispatchEvent(new MouseEvent("pointerenter"));
      expect(readout.textContent).toBe("REVERSE");
      swapBtn.dispatchEvent(new MouseEvent("pointerleave"));
      expect(readout.textContent).toBe("STEREO");

      // Center narrow beam (straight ahead, cx=170, cy=144 → y=56) → Mid
      clickAt(170, 56);
      expect(analyzeSettingsService.liveMonitoringMode).toBe("m");
      // Clicking active Mid beam again restores full stereo LR
      clickAt(170, 56);
      expect(analyzeSettingsService.liveMonitoringMode).toBe("lr");

      // Outer right lateral wing (deg ~ +75°, dx=+92, dy=24 → x=262, y=120) → Side
      clickAt(262, 120);
      expect(analyzeSettingsService.liveMonitoringMode).toBe("s");

      // Left quadrant (deg ~ -38°, dx=-48, dy=62 → x=122, y=82) → Left
      clickAt(122, 82);
      expect(analyzeSettingsService.liveMonitoringMode).toBe("l");

      // Right quadrant (deg ~ +38°, dx=+48, dy=62 → x=218, y=82) → Right
      clickAt(218, 82);
      expect(analyzeSettingsService.liveMonitoringMode).toBe("r");

      // Bottom-center pivot hub (cx=170, cy=144 → y=136) → Stereo LR
      clickAt(170, 136);
      expect(analyzeSettingsService.liveMonitoringMode).toBe("lr");

      // Speaker icons are removed in the streamlined polar design
      expect(document.querySelector(".lmStage__speakers")).toBeNull();
    } finally {
      rectSpy.mockRestore();
    }
  });

  test("hovering bandpass filter previews band name in header readout and restores on leave", () => {
    analyzeSettingsService.resetMonitorBandSolo();
    const canvas = document.querySelector(
      ".js-lm-bandCanvas",
    ) as HTMLCanvasElement;
    const readout = document.querySelector(".js-lm-bandReadout") as HTMLElement;
    const rectSpy = jest
      .spyOn(canvas, "getBoundingClientRect")
      .mockReturnValue({
        left: 0,
        top: 0,
        width: 340,
        height: 108,
        right: 340,
        bottom: 108,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
    try {
      const edges = analyzeSettingsService.monitorBandEdgesHz;
      const nyq = Math.floor(analyzeSettingsService.sampleRate / 2);
      const lo = Math.log10(10);
      const hi = Math.log10(nyq);
      const freqToX = (f: number) =>
        12 + ((Math.log10(f) - lo) / (hi - lo)) * (340 - 24);
      const midHz = Math.sqrt(edges[2] * edges[3]);
      canvas.dispatchEvent(
        new MouseEvent("pointermove", { clientX: freqToX(midHz), clientY: 54 }),
      );
      expect(readout.textContent).toBe("L-MID");
      expect(readout.classList.contains("lmBandDeck__readout--preview")).toBe(
        true,
      );
      canvas.dispatchEvent(new MouseEvent("pointerleave"));
      expect(readout.textContent).toBe("FULL");
      expect(readout.classList.contains("lmBandDeck__readout--preview")).toBe(
        false,
      );
    } finally {
      rectSpy.mockRestore();
    }
  });

  test("envelope source lifecycle wakes when active and playing, sleeps on deactivate", () => {
    let playing = false;
    let reads = 0;
    const reset = jest.fn();
    let playingCb: (() => void) | null = null;
    const mount = document.createElement("div");
    mount.id = "transportEnvelopeMount";
    document.body.appendChild(mount);
    const localBar = new LiveMonitoringBarComponent(
      "#transportEnvelopeMount",
      analyzeSettingsService,
      undefined,
      undefined,
      undefined,
      {
        getEnvelope: () => {
          reads++;
          return {
            left: 0.72,
            right: 0.45,
            playing,
            spectrum: new Float32Array(48).fill(0.6),
          };
        },
        reset,
        subscribePlaying: (cb) => {
          playingCb = cb;
          return () => {
            playingCb = null;
          };
        },
      },
    );
    try {
      localBar.setActive(true);
      const readsWhenPaused = reads;
      playing = true;
      playingCb?.();
      expect(reads).toBeGreaterThan(readsWhenPaused);
      localBar.setActive(false);
      expect(reset).toHaveBeenCalledTimes(1);
      const readsWhenClosed = reads;
      playingCb?.();
      expect(reads).toBe(readsWhenClosed);
    } finally {
      localBar.dispose();
      mount.remove();
    }
    expect(playingCb).toBeNull();
  });

  test("clicking directly inside a band on the band canvas toggles solo mask", () => {
    analyzeSettingsService.resetMonitorBandSolo();
    const canvas = document.querySelector(
      ".js-lm-bandCanvas",
    ) as HTMLCanvasElement;
    const rectSpy = jest
      .spyOn(canvas, "getBoundingClientRect")
      .mockReturnValue({
        left: 0,
        top: 0,
        width: 340,
        height: 102,
        right: 340,
        bottom: 102,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
    try {
      const edges = analyzeSettingsService.monitorBandEdgesHz;
      const nyq = Math.floor(analyzeSettingsService.sampleRate / 2);
      const lo = Math.log10(10);
      const hi = Math.log10(nyq);
      const freqToX = (f: number) =>
        12 + ((Math.log10(f) - lo) / (hi - lo)) * (340 - 24);
      // Geometric midpoint of band 2 (L-MID)
      const midHz = Math.sqrt(edges[2] * edges[3]);
      canvas.dispatchEvent(
        new MouseEvent("pointerdown", {
          button: 0,
          clientX: freqToX(midHz),
          clientY: 50,
        }),
      );
      expect(analyzeSettingsService.monitorBandSoloMask).toBe(1 << 2);
      // Clicking the same band again mutes it back to full bandwidth (mask 0)
      canvas.dispatchEvent(
        new MouseEvent("pointerdown", {
          button: 0,
          clientX: freqToX(midHz),
          clientY: 50,
        }),
      );
      expect(analyzeSettingsService.monitorBandSoloMask).toBe(0);

      // When all 5 bands are set (mask === 31, visually identical FULL bypass),
      // clicking Band 2 still consistently solos Band 2 rather than inverting it.
      analyzeSettingsService.monitorBandSoloMask = 0b11111;
      canvas.dispatchEvent(
        new MouseEvent("pointerdown", {
          button: 0,
          clientX: freqToX(midHz),
          clientY: 50,
        }),
      );
      expect(analyzeSettingsService.monitorBandSoloMask).toBe(1 << 2);
      analyzeSettingsService.resetMonitorBandSolo();
    } finally {
      rectSpy.mockRestore();
    }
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

  test("dragging crossover handle on band canvas updates monitorBandEdgesHz and enables edge reset", () => {
    const canvas = document.querySelector(
      ".js-lm-bandCanvas",
    ) as HTMLCanvasElement;
    const resetEdgesBtn = document.querySelector(
      ".js-lm-edges-reset",
    ) as HTMLButtonElement;
    expect(canvas).toBeTruthy();
    expect(resetEdgesBtn.hidden).toBe(true);

    // Mock bounding box so log-frequency mapping is deterministic
    jest.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 336,
      height: 74,
      right: 336,
      bottom: 74,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const initialEdges = [...analyzeSettingsService.monitorBandEdgesHz];
    const nyq = Math.floor(analyzeSettingsService.sampleRate / 2);
    const lo = Math.log10(10);
    const hi = Math.log10(nyq);
    const freqToX = (f: number) =>
      12 + ((Math.log10(f) - lo) / (hi - lo)) * (336 - 24);

    // Grab edge index 2 (default 240 Hz) and drag it to ~400 Hz
    const startX = freqToX(initialEdges[2]);
    const targetX = freqToX(400);
    canvas.dispatchEvent(
      new MouseEvent("pointerdown", { clientX: startX, clientY: 20 }),
    );
    canvas.dispatchEvent(
      new MouseEvent("pointermove", { clientX: targetX, clientY: 20 }),
    );
    canvas.dispatchEvent(
      new MouseEvent("pointerup", { clientX: targetX, clientY: 20 }),
    );

    expect(analyzeSettingsService.monitorBandEdgesHz[2]).toBeGreaterThan(340);
    expect(analyzeSettingsService.monitorBandEdgesHz[2]).toBeLessThan(460);
    expect(
      document.querySelectorAll<HTMLInputElement>(".js-lm-edge")[2]
        .valueAsNumber,
    ).toBe(analyzeSettingsService.monitorBandEdgesHz[2]);
    expect(resetEdgesBtn.hidden).toBe(false);

    // Clicking EDGES reset restores default edges
    click(resetEdgesBtn);
    expect(analyzeSettingsService.monitorBandEdgesHz[2]).toBeCloseTo(
      initialEdges[2],
      0,
    );
    expect(resetEdgesBtn.hidden).toBe(true);
  });

  test("six labelled edge inputs accept exact Hz from the keyboard, clamp and reset", () => {
    const inputs = Array.from(
      document.querySelectorAll<HTMLInputElement>(".js-lm-edge"),
    );
    expect(inputs).toHaveLength(6);
    expect(
      new Set(inputs.map((input) => input.getAttribute("aria-label"))).size,
    ).toBe(6);
    const reset =
      document.querySelector<HTMLButtonElement>(".js-lm-edges-reset");
    const original = [...analyzeSettingsService.monitorBandEdgesHz];
    const edit = inputs[2];
    edit.focus();
    edit.value = "240.5";
    edit.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(analyzeSettingsService.monitorBandEdgesHz).toEqual([
      ...original.slice(0, 2),
      240.5,
      ...original.slice(3),
    ]);
    expect(reset.hidden).toBe(false);

    edit.value = "999999";
    edit.dispatchEvent(new Event("change"));
    expect(edit.valueAsNumber).toBe(Number(edit.max));
    const clamped = edit.value;
    edit.value = "";
    edit.dispatchEvent(new Event("change"));
    expect(edit.value).toBe(clamped);

    click(reset);
    expect(inputs.map((input) => input.valueAsNumber)).toEqual(original);
    expect(reset.hidden).toBe(true);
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

      // Direct polar canvas clicks are also ignored when multichannel locked.
      const polar = document.querySelector(
        ".js-lm-polarCanvas",
      ) as HTMLCanvasElement;
      jest.spyOn(polar, "getBoundingClientRect").mockReturnValue({
        left: 0,
        top: 0,
        width: 340,
        height: 154,
        right: 340,
        bottom: 154,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      polar.dispatchEvent(
        new MouseEvent("pointerdown", { button: 0, clientX: 170, clientY: 60 }),
      );
      expect(analyzeSettingsService.liveMonitoringMode).toBe("lr");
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
