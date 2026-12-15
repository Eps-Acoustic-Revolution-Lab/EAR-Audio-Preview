import { encodeToWav } from "../encoder";
import { materializeAudioBuffer } from "../utils/decodedAudioBuffer";
import {
  applyChannelMode,
  type OfflineFilterOptions,
} from "./audioBufferTransforms";
import {
  resolveExportChannelMode,
  type ExportChannelMode,
} from "./editExportSettingsService";

export interface WavExportFormat {
  sampleRate: number | null;
  bitDepth: 8 | 16 | 24 | 32 | "auto";
  channelMode: ExportChannelMode;
}
export const exportSampleRates = [
  8000, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000, 176400, 192000,
] as const;
export type OverloadChoice = "float" | "attenuate" | "clip" | "cancel";
export type OverloadHandler = (peak: number) => Promise<OverloadChoice>;

export function defaultBitDepth(sourceDepth: number | null): 8 | 16 | 24 | 32 {
  return sourceDepth === 8 || sourceDepth === 16 || sourceDepth === 24
    ? sourceDepth
    : 32;
}

export async function renderMix(
  buffers: readonly AudioBuffer[],
  start: number,
  end: number,
  sampleRate: number,
  filters: OfflineFilterOptions,
  monoPan = false,
  trackGains?: readonly number[],
): Promise<AudioBuffer> {
  if (
    !buffers.length ||
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end <= start ||
    !Number.isSafeInteger(sampleRate) ||
    sampleRate < 8000 ||
    sampleRate > 192000
  ) {
    throw new Error(
      "Choose a nonempty region, source audio, and a supported sample rate",
    );
  }
  if (
    trackGains &&
    (trackGains.length !== buffers.length ||
      trackGains.some((g) => !Number.isFinite(g) || g < 0 || g > 1))
  ) {
    throw new Error("Invalid mix gains");
  }
  const channels =
    monoPan || buffers.some((b) => b.numberOfChannels === 2)
      ? 2
      : buffers[0].numberOfChannels;
  const context = new OfflineAudioContext(
    channels,
    Math.ceil((end - start) * sampleRate),
    sampleRate,
  );
  const bus = context.createGain();
  let tail: AudioNode = bus;
  for (const [enabled, hz, type] of [
    [filters.enableHpf, filters.hpfHz, "highpass"],
    [filters.enableLpf, filters.lpfHz, "lowpass"],
  ] as const) {
    if (enabled) {
      const filter = context.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = Math.max(1, Math.min(sampleRate * 0.49, hz));
      filter.Q.value = Math.SQRT1_2;
      tail.connect(filter);
      tail = filter;
    }
  }
  tail.connect(context.destination);
  const sources: AudioBufferSourceNode[] = [];
  for (const [index, buffer] of buffers.entries()) {
    if (start >= buffer.duration) {
      continue;
    }
    const source = context.createBufferSource();
    source.buffer = materializeAudioBuffer(context, buffer);
    const gain = context.createGain();
    gain.gain.value =
      (trackGains?.[index] ?? 1) *
      (monoPan && buffer.numberOfChannels === 1 ? Math.SQRT1_2 : 1);
    source.connect(gain).connect(bus);
    source.start(0, start, Math.min(end, buffer.duration) - start);
    sources.push(source);
  }
  try {
    return await context.startRendering();
  } finally {
    sources.forEach((s) => s.disconnect());
    bus.disconnect();
  }
}

function scaleChannel(channel: Float32Array, gain: number): Float32Array {
  const scaled = new Float32Array(channel.length);
  for (let i = 0; i < channel.length; i++) {
    scaled[i] = channel[i] * gain;
  }
  return scaled;
}

export async function encodeRenderedWav(
  buffer: AudioBuffer,
  format: WavExportFormat,
  sourceDepth: number | null,
  onOverload?: OverloadHandler,
): Promise<Uint8Array | null> {
  const output = applyChannelMode(
    buffer,
    resolveExportChannelMode(format.channelMode, buffer.numberOfChannels),
  );
  const samples = Array.from({ length: output.numberOfChannels }, (_, ch) =>
    output.getChannelData(ch),
  );
  let depth =
    format.bitDepth === "auto" ? defaultBitDepth(sourceDepth) : format.bitDepth;
  let peak = 0;
  for (let ch = 0; ch < samples.length; ch++) {
    const channel = samples[ch];
    for (let i = 0; i < channel.length; i++) {
      const sample = channel[i];
      if (!Number.isFinite(sample)) {
        throw new Error("Cannot export non-finite audio samples");
      }
      const abs = sample < 0 ? -sample : sample;
      if (abs > peak) {
        peak = abs;
      }
    }
  }
  let gain = 1;
  if (depth !== 32 && peak > 1) {
    if (!onOverload) {
      throw new Error(
        "Mix exceeds 0 dBFS. Choose float32, attenuation, or clipping.",
      );
    }
    const choice = await onOverload(peak);
    if (choice === "cancel") {
      return null;
    }
    if (choice === "float") {
      depth = 32;
    }
    if (choice === "attenuate") {
      gain = 1 / peak;
    }
  }
  const data =
    gain === 1
      ? samples
      : samples.map((channel) => scaleChannel(channel, gain));
  return encodeToWav(data, output.sampleRate, output.numberOfChannels, depth);
}
