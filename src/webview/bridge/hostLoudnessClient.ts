import {
  ExtMessageType,
  WebviewMessageType,
  type PostMessage,
} from "../../message";
import type { LoudnessProfileWire } from "../../shared/loudnessWire";
import type { LoudnessHostContext } from "../services/loudnessService";
import type { PageRpcClient } from "../services/pageRpcClient";

export function createHostLoudnessContext(
  rpc: PageRpcClient,
  rustEngineAvailable: boolean,
  send?: PostMessage,
): LoudnessHostContext {
  const requestIds = new Set<string>();
  return {
    rustEngineAvailable,
    async requestLoudness(
      channels: readonly Float32Array[],
      sampleRate: number,
      hopSec: number,
    ): Promise<LoudnessProfileWire | null> {
      const copies = channels.map((ch) => ch.slice().buffer);
      let requestId = "";
      try {
        const wire = await rpc.request(
          ExtMessageType.LOUDNESS_RESULT,
          (id) => {
            requestId = id;
            requestIds.add(id);
            return {
              type: WebviewMessageType.ANALYZE_LOUDNESS,
              data: {
                requestId: id,
                channels: copies,
                sampleRate,
                hopSec,
              },
            };
          },
          10 * 60 * 1000,
          () => rpc.postCancellation(requestId, send),
          send,
        );
        return (wire as LoudnessProfileWire | undefined) ?? null;
      } finally {
        if (requestId) {
          requestIds.delete(requestId);
        }
      }
    },
    cancelAll(): void {
      for (const id of requestIds) {
        rpc.cancel(id);
      }
      requestIds.clear();
    },
  };
}
