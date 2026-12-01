import { ExtMessageType, WebviewMessageType } from "../../message";
import { createPostMessageBridge } from "./hostBridge";
import VsCodeHostBridge, { type VsCodeApi } from "./vscodeHostBridge";

describe("VsCodeHostBridge", () => {
  test("forwards postMessage, getState, and setState to VsCodeApi", () => {
    let stored: unknown = { onboardingSeen: true };
    const getStateMock = jest.fn(() => stored);
    const setStateMock = jest.fn((next: unknown) => {
      stored = next;
    });
    const api: VsCodeApi = {
      postMessage: jest.fn(),
      getState: getStateMock as VsCodeApi["getState"],
      setState: setStateMock as VsCodeApi["setState"],
    };
    const target = new EventTarget();
    const bridge = new VsCodeHostBridge(api, target);

    bridge.postMessage({ type: WebviewMessageType.CONFIG });
    expect(api.postMessage).toHaveBeenCalledWith({
      type: WebviewMessageType.CONFIG,
    });

    expect(bridge.getState()).toEqual({ onboardingSeen: true });
    bridge.setState({ onboardingSeen: false });
    expect(api.setState).toHaveBeenCalledWith({ onboardingSeen: false });
    expect(bridge.getState()).toEqual({ onboardingSeen: false });

    bridge.dispose();
  });

  test("subscribes to message events and cleans up on subscription or bridge dispose", () => {
    const api: VsCodeApi = { postMessage: jest.fn() };
    const target = new EventTarget();
    const bridge = new VsCodeHostBridge(api, target);

    const receivedA: unknown[] = [];
    const receivedB: unknown[] = [];
    const subA = bridge.onMessage((msg) => receivedA.push(msg));
    bridge.onMessage((msg) => receivedB.push(msg));

    target.dispatchEvent(
      new MessageEvent("message", { data: { type: ExtMessageType.RELOAD } }),
    );
    expect(receivedA).toHaveLength(1);
    expect(receivedB).toHaveLength(1);

    subA.dispose();
    target.dispatchEvent(
      new MessageEvent("message", { data: { type: ExtMessageType.RELOAD } }),
    );
    expect(receivedA).toHaveLength(1);
    expect(receivedB).toHaveLength(2);

    // Ignores non-EAR payloads without throwing.
    target.dispatchEvent(new MessageEvent("message", { data: "noise" }));
    expect(receivedB).toHaveLength(2);

    bridge.dispose();
    target.dispatchEvent(
      new MessageEvent("message", { data: { type: ExtMessageType.RELOAD } }),
    );
    expect(receivedB).toHaveLength(2);

    // Post-dispose calls are no-ops.
    bridge.postMessage({ type: WebviewMessageType.CONFIG });
    expect(api.postMessage).not.toHaveBeenCalled();
  });

  test("createPostMessageBridge adapts legacy PostMessage callbacks", () => {
    const post = jest.fn();
    const target = new EventTarget();
    const bridge = createPostMessageBridge(post, target);

    const seen: unknown[] = [];
    const sub = bridge.onMessage((msg) => seen.push(msg));
    bridge.postMessage({ type: WebviewMessageType.CONFIG });
    expect(post).toHaveBeenCalledWith({ type: WebviewMessageType.CONFIG });

    target.dispatchEvent(
      new MessageEvent("message", { data: { type: ExtMessageType.RELOAD } }),
    );
    expect(seen).toEqual([{ type: ExtMessageType.RELOAD }]);

    sub.dispose();
    target.dispatchEvent(
      new MessageEvent("message", { data: { type: ExtMessageType.RELOAD } }),
    );
    expect(seen).toHaveLength(1);
    bridge.dispose();
  });
});
