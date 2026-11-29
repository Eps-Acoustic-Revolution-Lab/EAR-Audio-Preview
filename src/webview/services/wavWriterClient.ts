import {
  ExtMessageType,
  WebviewMessageType,
  type WavWriteResultPayload,
  type WriteWavDestination,
} from "../../message";
import type { PageRpcClient } from "./pageRpcClient";

export interface WavWriteRequest {
  filename: string;
  samples: Uint8Array;
  destination: WriteWavDestination;
}

/**
 * WAV export results are authoritative host outcomes, so they use the page
 * RPC rather than a private component table: request ids stay unique across
 * RELOAD, and a page that is disposed or replaced cannot adopt a stale reply.
 *
 * Writing is a local filesystem operation behind a destination decision, not
 * a user prompt, so it keeps the default bounded wait: a vanished host must
 * fail the export instead of leaving the button disabled forever.
 */
export default class WavWriterClient {
  constructor(private readonly _rpc: PageRpcClient) {}

  /** Resolves with the written path or rejects with the host's reason. */
  public write(request: WavWriteRequest): Promise<WavWriteResultPayload> {
    return this._rpc.request(ExtMessageType.WRITE_WAV_RESULT, (requestId) => ({
      type: WebviewMessageType.WRITE_WAV,
      data: {
        requestId,
        filename: request.filename,
        samples: request.samples,
        destination: request.destination,
      },
    })) as Promise<WavWriteResultPayload>;
  }
}
