import {
  ExtMessageType,
  WebviewMessageType,
  type WavWriteResultPayload,
  type WebviewMessage,
  type WebviewWriteWavMessage,
} from "../../message";
import { PageRpcClient } from "./pageRpcClient";
import WavWriterClient from "./wavWriterClient";

afterEach(() => jest.useRealTimers());

function connection() {
  const sent: WebviewMessage[] = [];
  const rpc = new PageRpcClient((message) => sent.push(message));
  const writer = new WavWriterClient(rpc);
  const write = () =>
    writer.write({
      filename: "export.wav",
      samples: new Uint8Array([1, 2, 3, 4]),
      destination: "source_dir",
    });
  const requestId = (index = 0) =>
    (sent[index] as WebviewWriteWavMessage).data.requestId;
  const acknowledge = (path: string, index = 0) => ({
    type: ExtMessageType.WRITE_WAV_RESULT,
    data: { requestId: requestId(index), payload: { path } },
  });
  return { sent, rpc, writer, write, requestId, acknowledge };
}

test("the request carries a page RPC id, typed destination and the WAV bytes", () => {
  const { sent, write, rpc } = connection();
  const pending = write();

  const message = sent[0] as WebviewWriteWavMessage;
  expect(message.type).toBe(WebviewMessageType.WRITE_WAV);
  expect(message.data.requestId).toMatch(/^rpc-/);
  expect(message.data.filename).toBe("export.wav");
  expect(message.data.destination).toBe("source_dir");
  expect(message.data.samples).toEqual(new Uint8Array([1, 2, 3, 4]));

  rpc.dispose();
  return expect(pending).rejects.toThrow(/disposed/);
});

test("acknowledgements settle with the authoritative written path", async () => {
  const { write, acknowledge, rpc } = connection();
  const pending = write();
  expect(rpc.handleResponse(acknowledge("/w/export.wav"))).toBe(true);
  await expect(pending).resolves.toEqual({ path: "/w/export.wav" });
  // A duplicate reply for the settled request is ignored.
  expect(rpc.handleResponse(acknowledge("/w/other.wav"))).toBe(false);
  rpc.dispose();
});

test("a host error rejects with the host's reason rather than a path", async () => {
  const { write, requestId, rpc } = connection();
  const pending = write();
  const rejected = expect(pending).rejects.toThrow("disk full");
  rpc.handleResponse({
    type: ExtMessageType.WRITE_WAV_RESULT,
    data: { requestId: requestId(), error: "disk full" },
  });
  await rejected;
  rpc.dispose();
});

test("a reply of another request type cannot settle a write", () => {
  const { write, requestId, rpc } = connection();
  const pending = write();
  expect(
    rpc.handleResponse({
      type: ExtMessageType.AUTOEQ_RESULT,
      data: { requestId: requestId(), payload: { path: "/w/x.wav" } },
    }),
  ).toBe(false);
  rpc.dispose();
  return expect(pending).rejects.toThrow(/disposed/);
});

test("a vanished host fails the write instead of leaving it pending forever", async () => {
  jest.useFakeTimers();
  const { write, acknowledge, rpc } = connection();
  const pending = write();
  const rejected = expect(pending).rejects.toThrow(/timed out/);
  jest.advanceTimersByTime(30000);
  await rejected;
  // A late acknowledgement cannot settle the failed request.
  expect(rpc.handleResponse(acknowledge("/w/late.wav"))).toBe(false);
  expect(jest.getTimerCount()).toBe(0);
  rpc.dispose();
});

test("page disposal rejects a pending write and releases its timer", async () => {
  jest.useFakeTimers();
  const { write, rpc } = connection();
  const pending = write();
  const rejected = expect(pending).rejects.toThrow(/disposed/);
  rpc.dispose();
  await rejected;
  expect(jest.getTimerCount()).toBe(0);
});

test("a synchronous send failure rejects instead of hanging", async () => {
  jest.useFakeTimers();
  const rpc = new PageRpcClient(() => {
    throw new Error("bridge torn down");
  });
  await expect(
    new WavWriterClient(rpc).write({
      filename: "export.wav",
      samples: new Uint8Array([1]),
      destination: "workspace_root",
    }),
  ).rejects.toThrow("bridge torn down");
  expect(jest.getTimerCount()).toBe(0);
  rpc.dispose();
});

test("ids stay unique across page RPC instances under a frozen clock", () => {
  const now = jest.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
  try {
    const first = connection();
    const second = connection();
    void first.write().catch(() => undefined);
    void second.write().catch(() => undefined);

    expect(first.requestId()).not.toBe(second.requestId());
    first.rpc.dispose();
    second.rpc.dispose();
  } finally {
    now.mockRestore();
  }
});

test("the writer resolves to the payload the page RPC unwraps", async () => {
  const { write, acknowledge, rpc } = connection();
  const pending = write();
  const payload: WavWriteResultPayload = { path: "/w/unwrapped.wav" };
  rpc.handleResponse({
    type: ExtMessageType.WRITE_WAV_RESULT,
    data: {
      requestId: (acknowledge("").data as { requestId: string }).requestId,
      payload,
    },
  });
  await expect(pending).resolves.toBe(payload);
  rpc.dispose();
});
