import HarmonicTimeline from "./harmonicTimeline";
import type SequenceFeatureService from "../../services/sequenceFeatureService";
import type AnalyzeSettingsService from "../../services/analyzeSettingsService";
import { SEQUENCE_ANALYSIS_INVALIDATED } from "../../services/sequenceFeatureService";

interface FakeService extends EventTarget {
  analyzeHarmonics: jest.Mock;
}

function fixture(analyze: jest.Mock, sampleRate = 44100, withEvents = false) {
  const mount = document.createElement("div");
  const settings = Object.assign(new EventTarget(), { minTime: 0, maxTime: 1 });
  const service = withEvents
    ? Object.assign(new EventTarget(), { analyzeHarmonics: analyze })
    : { analyzeHarmonics: analyze };
  const component = new HarmonicTimeline(
    mount,
    service as unknown as SequenceFeatureService,
    settings as AnalyzeSettingsService,
    1,
    sampleRate,
  );
  return { mount, component, button: mount.querySelector("button")! };
}

function harmonicProfile() {
  return {
    harmonic: {
      chroma: new Float32Array(12).fill(0.5),
      chromaTimeSec: new Float32Array([0, 0.5]),
      melodyHz: new Float32Array([440, Number.NaN]),
      melodyConfidence: new Float32Array([1, 0]),
      melodyHopSec: 0.5,
    },
  };
}

test("does not analyze until requested and permits retry after a failed analysis", async () => {
  const analyze = jest.fn().mockRejectedValue(new Error("unavailable"));
  const { mount, component, button } = fixture(analyze);
  expect(analyze).not.toHaveBeenCalled();
  button.click();
  expect(button.disabled).toBe(true);
  await Promise.resolve();
  await Promise.resolve();
  expect(mount.textContent).toContain("Try again");
  expect(button.disabled).toBe(false);
  component.dispose();
  expect(mount.children).toHaveLength(0);
});

test("unsupported audio explains availability without sending a request", () => {
  const analyze = jest.fn();
  const { mount, component, button } = fixture(analyze, 96000);
  expect(button.disabled).toBe(true);
  expect(mount.textContent).toContain("kHz");
  button.click();
  expect(analyze).not.toHaveBeenCalled();
  component.dispose();
});

test("late completion after disposal cannot resurrect the timeline", async () => {
  let finish: (value: unknown) => void = () => {};
  const analyze = jest.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { mount, component, button } = fixture(analyze);
  button.click();
  component.dispose();
  finish(null);
  await Promise.resolve();
  await Promise.resolve();
  expect(mount.children).toHaveLength(0);
});

test("a parameter change clears chroma/melody and waits for a new click", async () => {
  const analyze = jest.fn().mockResolvedValue(harmonicProfile());
  const { mount, component, button } = fixture(analyze, 44100, true);
  button.click();
  await Promise.resolve();
  await Promise.resolve();
  expect(button.textContent).toBe("Chroma & melody analyzed");
  expect(mount.querySelector("canvas")?.hasAttribute("hidden")).toBe(false);

  // The shared service announces that the render changed.
  const service = (component as unknown as { _service: FakeService })._service;
  service.dispatchEvent(
    new CustomEvent(SEQUENCE_ANALYSIS_INVALIDATED, {
      detail: { revision: 3 },
    }),
  );

  expect(button.textContent).toBe("Analyze chroma & melody");
  expect(mount.querySelector("canvas")?.hasAttribute("hidden")).toBe(true);
  expect(mount.textContent).toContain("Parameters changed");
  // Nothing recomputes on its own.
  expect(analyze).toHaveBeenCalledTimes(1);

  button.click();
  await Promise.resolve();
  await Promise.resolve();
  expect(analyze).toHaveBeenCalledTimes(2);
  component.dispose();
});
