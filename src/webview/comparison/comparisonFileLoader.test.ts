import { ComparisonFileLoader } from "./comparisonFileLoader";
import { ComparisonSession } from "./comparisonSession";
import { createDecoder } from "../decoders/decoderFactory";
import { MockAudioBuffer } from "../../__mocks__/helper";
import type { ComparisonRequest } from "../../comparison/protocol";

jest.mock("../decoders/decoderFactory", () => ({ createDecoder: jest.fn() }));

test("a partially successful batch keeps every decode failure in its final status", async () => {
  const originalAudioBuffer = globalThis.AudioBuffer;
  globalThis.AudioBuffer = class extends MockAudioBuffer {
    constructor(options: AudioBufferOptions) {
      super(options.numberOfChannels, options.length, options.sampleRate);
    }
  } as unknown as typeof AudioBuffer;
  const session = new ComparisonSession();
  const status = jest.fn();
  const post = (message: ComparisonRequest) => {
    if (message.type === "compare.read") {
      loader.receive({
        type: "compare.data",
        id: message.id,
        revision: message.revision,
        offset: 0,
        length: 1,
        samples: new Uint8Array([message.id === "good" ? 1 : 0]).buffer,
      });
    }
  };
  const loader = new ComparisonFileLoader(
    session,
    post,
    status,
    () => Promise.resolve(),
    jest.fn(),
    async () => undefined,
  );
  jest.mocked(createDecoder).mockImplementation(async (bytes) => {
    if (!bytes[0]) {
      throw new Error("invalid audio");
    }
    return {
      numChannels: 1,
      length: 480,
      sampleRate: 48000,
      sourceSampleRate: 48000,
      bitDepth: 24,
      samples: [new Float32Array(480)],
      dispose: jest.fn(),
    } as unknown as Awaited<ReturnType<typeof createDecoder>>;
  });
  try {
    loader.receive({
      type: "compare.files",
      initial: true,
      files: ["bad1", "good", "bad2"].map((id) => ({
        id,
        uri: id,
        name: id,
        ext: "flac",
        revision: 1,
      })),
      workerUri: "",
      loudnessWorkerUri: "",
      loudnessWorkletUri: "",
    });
    await loader["_queue"];
    expect(session.tracks.map((track) => track.id)).toEqual(["good"]);
    const finalStatus = status.mock.calls[status.mock.calls.length - 1][0];
    expect(finalStatus).toContain("1 / 8 audio files");
    expect(finalStatus).toContain("Failed to load bad1: Error: invalid audio");
    expect(finalStatus).toContain("Failed to load bad2: Error: invalid audio");
  } finally {
    loader.dispose();
    globalThis.AudioBuffer = originalAudioBuffer;
    jest.restoreAllMocks();
  }
});

function loaderHarness(options: { ready: () => Promise<unknown> }) {
  const session = new ComparisonSession();
  const beforeReplace = jest.fn();
  const prepare = jest.fn(async () => undefined);
  const decoderDisposes: jest.Mock[] = [];
  const confirmRequests: string[] = [];
  let reads = 0;
  const post = (message: ComparisonRequest) => {
    if (message.type === "compare.read") {
      reads++;
      loader.receive({
        type: "compare.data",
        id: message.id,
        revision: message.revision,
        offset: 0,
        length: 1,
        samples: new Uint8Array([1]).buffer,
      });
    }
    if (message.type === "compare.confirm") {
      // Left pending on purpose so a test can publish a snapshot while the
      // batch waits, then answer explicitly.
      confirmRequests.push(message.requestId);
    }
  };
  const loader = new ComparisonFileLoader(
    session,
    post,
    jest.fn(),
    options.ready,
    beforeReplace,
    prepare,
  );
  jest.mocked(createDecoder).mockReset();
  jest.mocked(createDecoder).mockImplementation(async () => {
    const dispose = jest.fn();
    decoderDisposes.push(dispose);
    return {
      numChannels: 1,
      length: 480,
      sampleRate: 48000,
      sourceSampleRate: 48000,
      bitDepth: 24,
      samples: [new Float32Array(480)],
      dispose,
    } as unknown as Awaited<ReturnType<typeof createDecoder>>;
  });
  return {
    session,
    loader,
    beforeReplace,
    prepare,
    decoderDisposes,
    confirmRequests,
    reads: () => reads,
    answer: (accepted: boolean) => {
      const requestId = confirmRequests.shift();
      if (!requestId) {
        throw new Error("No pending comparison confirmation");
      }
      loader.receive({ type: "compare.confirmed", requestId, accepted });
    },
  };
}

const snapshot = (ids: string[], initial: boolean) => ({
  type: "compare.files" as const,
  files: ids.map((id) => ({
    id,
    uri: id,
    name: `${id}.wav`,
    ext: "wav",
    revision: 1,
  })),
  initial,
  workerUri: "",
  loudnessWorkerUri: "",
  loudnessWorkletUri: "",
});

test("two cumulative snapshots during startup load each revision once", async () => {
  const originalAudioBuffer = globalThis.AudioBuffer;
  globalThis.AudioBuffer = class extends MockAudioBuffer {
    constructor(options: AudioBufferOptions) {
      super(options.numberOfChannels, options.length, options.sampleRate);
    }
  } as unknown as typeof AudioBuffer;
  let resolveStartup: () => void;
  const startup = new Promise<void>((resolve) => {
    resolveStartup = resolve;
  });
  const harness = loaderHarness({ ready: () => startup });
  try {
    // Both snapshots arrive while worker startup is still pending, so each
    // queue entry is computed before either batch has applied anything.
    harness.loader.receive(snapshot(["a"], true));
    harness.loader.receive(snapshot(["a", "b"], false));
    resolveStartup();
    await harness.loader["_queue"];
    expect(harness.session.tracks.map((track) => track.id)).toEqual(["a", "b"]);
    expect(harness.reads()).toBe(2);
    expect(jest.mocked(createDecoder)).toHaveBeenCalledTimes(2);
    expect(harness.decoderDisposes).toHaveLength(2);
    expect(harness.beforeReplace).not.toHaveBeenCalled();
    expect(harness.prepare).toHaveBeenCalledTimes(2);
    // The queued snapshot that created the first tracks keeps first-load
    // muting: the first track stays audible, later additions start muted.
    expect(harness.session.tracks[0].muted).toBe(false);
    expect(harness.session.tracks[1].muted).toBe(true);
  } finally {
    harness.loader.dispose();
    globalThis.AudioBuffer = originalAudioBuffer;
    jest.restoreAllMocks();
  }
});

test("a snapshot repeated during decoding does not read or replace again", async () => {
  const originalAudioBuffer = globalThis.AudioBuffer;
  globalThis.AudioBuffer = class extends MockAudioBuffer {
    constructor(options: AudioBufferOptions) {
      super(options.numberOfChannels, options.length, options.sampleRate);
    }
  } as unknown as typeof AudioBuffer;
  let finishDecode: () => void;
  const decoding = new Promise<void>((resolve) => {
    finishDecode = resolve;
  });
  const harness = loaderHarness({ ready: async () => undefined });
  jest.mocked(createDecoder).mockReset();
  jest.mocked(createDecoder).mockImplementationOnce(async () => {
    await decoding;
    return {
      numChannels: 1,
      length: 480,
      sampleRate: 48000,
      sourceSampleRate: 48000,
      bitDepth: 24,
      samples: [new Float32Array(480)],
      dispose: jest.fn(),
    } as unknown as Awaited<ReturnType<typeof createDecoder>>;
  });
  try {
    harness.loader.receive(snapshot(["a"], true));
    // Let the first batch clear its pending read and enter the decoder.
    while (jest.mocked(createDecoder).mock.calls.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(harness.loader["_reads"].size).toBe(0);
    harness.loader.receive(snapshot(["a"], false));
    finishDecode();
    await harness.loader["_queue"];
    expect(harness.session.tracks.map((track) => track.id)).toEqual(["a"]);
    expect(harness.reads()).toBe(1);
    expect(jest.mocked(createDecoder)).toHaveBeenCalledTimes(1);
    expect(harness.beforeReplace).not.toHaveBeenCalled();
    expect(harness.prepare).toHaveBeenCalledTimes(1);
    expect(harness.session.tracks[0].muted).toBe(false);
  } finally {
    harness.loader.dispose();
    globalThis.AudioBuffer = originalAudioBuffer;
    jest.restoreAllMocks();
  }
});

test("a snapshot repeated during rate confirmation does not replace the track again", async () => {
  const originalAudioBuffer = globalThis.AudioBuffer;
  globalThis.AudioBuffer = class extends MockAudioBuffer {
    constructor(options: AudioBufferOptions) {
      super(options.numberOfChannels, options.length, options.sampleRate);
    }
  } as unknown as typeof AudioBuffer;
  const harness = loaderHarness({ ready: async () => undefined });
  try {
    // An unknown source rate forces the cross-rate confirmation, which holds
    // the batch after both its read and its decode have finished.
    jest.mocked(createDecoder).mockImplementationOnce(
      async () =>
        ({
          numChannels: 1,
          length: 480,
          sampleRate: 48000,
          sourceSampleRate: null,
          bitDepth: 24,
          samples: [new Float32Array(480)],
          dispose: jest.fn(),
        }) as unknown as Awaited<ReturnType<typeof createDecoder>>,
    );
    harness.loader.receive(snapshot(["a"], true));
    while (harness.confirmRequests.length === 0) {
      await Promise.resolve();
    }
    // Queued while the batch still waits for the answer: nothing is applied yet.
    harness.loader.receive(snapshot(["a"], false));
    harness.answer(true);
    await harness.loader["_queue"];
    expect(harness.session.tracks.map((track) => track.id)).toEqual(["a"]);
    expect(harness.reads()).toBe(1);
    expect(jest.mocked(createDecoder)).toHaveBeenCalledTimes(1);
    expect(harness.beforeReplace).not.toHaveBeenCalled();
    expect(harness.prepare).toHaveBeenCalledTimes(1);
  } finally {
    harness.loader.dispose();
    globalThis.AudioBuffer = originalAudioBuffer;
    jest.restoreAllMocks();
  }
});
