import type { DisposableLike } from "../../dispose";
import type { ExtMessage, PostMessage, WebviewMessage } from "../../message";
import { EventType } from "../events";

export interface HostBridge extends DisposableLike {
  postMessage(message: WebviewMessage): void;
  onMessage(handler: (message: ExtMessage) => void): DisposableLike;
  getState?<T = unknown>(): T | undefined;
  setState?<T = unknown>(state: T): void;
}

export type EarBridge = HostBridge;

export function createPostMessageBridge(
  postMessage: PostMessage,
  target: EventTarget = window,
): HostBridge {
  let disposed = false;
  const activeCleanups = new Set<() => void>();

  return {
    postMessage(message: WebviewMessage): void {
      if (disposed) {
        return;
      }
      postMessage(message);
    },

    onMessage(handler: (message: ExtMessage) => void): DisposableLike {
      if (disposed) {
        return { dispose() {} };
      }
      const listener = (event: Event) => {
        if (disposed) {
          return;
        }
        const data = (event as MessageEvent<unknown>).data;
        if (data && typeof (data as { type?: unknown }).type === "string") {
          handler(data as ExtMessage);
        }
      };
      target.addEventListener(EventType.VSCODE_MESSAGE, listener);

      let removed = false;
      const cleanup = () => {
        if (removed) {
          return;
        }
        removed = true;
        target.removeEventListener(EventType.VSCODE_MESSAGE, listener);
        activeCleanups.delete(cleanup);
      };
      activeCleanups.add(cleanup);

      return { dispose: cleanup };
    },

    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      for (const cleanup of [...activeCleanups]) {
        cleanup();
      }
      activeCleanups.clear();
    },
  };
}
