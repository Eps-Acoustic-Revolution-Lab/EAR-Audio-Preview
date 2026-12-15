const DECODED_BUFFER_TAG = Symbol("earDecodedAudioBuffer");

export function createDecodedAudioBuffer(
  channels: Float32Array[],
  length: number,
  sampleRate: number,
): AudioBuffer {
  const numberOfChannels = channels.length;
  const duration = sampleRate > 0 ? length / sampleRate : 0;
  const buffer = {
    [DECODED_BUFFER_TAG]: true,
    sampleRate,
    length,
    duration,
    numberOfChannels,
    getChannelData(channel: number): Float32Array {
      return channels[channel];
    },
    copyFromChannel(
      destination: Float32Array,
      channelNumber: number,
      bufferOffset = 0,
    ): void {
      const src = channels[channelNumber];
      const count = Math.min(
        destination.length,
        Math.max(0, src.length - bufferOffset),
      );
      destination.set(src.subarray(bufferOffset, bufferOffset + count));
    },
    copyToChannel(
      source: Float32Array,
      channelNumber: number,
      bufferOffset = 0,
    ): void {
      const dst = channels[channelNumber];
      const count = Math.min(
        source.length,
        Math.max(0, dst.length - bufferOffset),
      );
      dst.set(source.subarray(0, count), bufferOffset);
    },
  };
  return buffer as unknown as AudioBuffer;
}

export function isDecodedAudioBuffer(buffer: AudioBuffer): boolean {
  return Boolean(
    buffer &&
      typeof buffer === "object" &&
      (buffer as unknown as Record<symbol, unknown>)[DECODED_BUFFER_TAG] ===
        true,
  );
}

export function materializeAudioBuffer(
  context: BaseAudioContext,
  buffer: AudioBuffer,
): AudioBuffer {
  if (!isDecodedAudioBuffer(buffer)) {
    return buffer;
  }
  const native = context.createBuffer(
    buffer.numberOfChannels,
    buffer.length,
    buffer.sampleRate,
  );
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    native.copyToChannel(buffer.getChannelData(ch), ch);
  }
  return native;
}
