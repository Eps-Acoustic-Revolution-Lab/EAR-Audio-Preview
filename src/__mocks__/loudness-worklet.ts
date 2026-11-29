/* eslint-disable @typescript-eslint/no-unused-vars */

export interface LoudnessMeasurements {
  momentaryLoudness: number;
  shortTermLoudness: number;
  integratedLoudness: number;
  loudnessRange: number;
  maximumTruePeakLevel: number;
}

export interface LoudnessSnapshot {
  currentTime: number;
  currentMeasurements: LoudnessMeasurements[];
}

export class LoudnessWorkletNode {
  /**
   * Minimal `MessagePort` stand-in.
   *
   * Real ports keep deliveries queued when the handler is cleared, so a closed
   * port must stop invoking `onmessage`; tests rely on that to model snapshots
   * the processor posted before a route switch.
   */
  port = {
    onmessage: null as ((e: MessageEvent) => void) | null,
    closed: false,
    close(this: { closed: boolean }) {
      this.closed = true;
    },
    post(
      this: {
        onmessage: ((e: MessageEvent) => void) | null;
        closed: boolean;
      },
      event: MessageEvent,
    ) {
      if (!this.closed) {
        this.onmessage?.(event);
      }
    },
  };
  constructor(_ctx: BaseAudioContext, _opts?: unknown) {}
  connect(destination?: unknown) {
    return destination;
  }
  disconnect() {}
  static async loadModule(_ctx: BaseAudioContext): Promise<void> {}
}

export async function createLoudnessWorklet(
  _ctx: BaseAudioContext,
  _opts?: unknown,
): Promise<AudioWorkletNode> {
  return {
    port: { onmessage: null },
    disconnect: () => {},
    connect: () => {},
  } as unknown as AudioWorkletNode;
}
