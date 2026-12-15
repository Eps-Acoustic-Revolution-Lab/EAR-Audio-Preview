const g = globalThis as Record<string, unknown>;
if (typeof g.AudioWorkletNode === "undefined") {
  g.AudioWorkletNode = class AudioWorkletNodeShim {};
}
