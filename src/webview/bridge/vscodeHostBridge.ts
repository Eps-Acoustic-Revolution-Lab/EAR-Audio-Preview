import { Disposable, type DisposableLike } from "../../dispose";
import type { ExtMessage, WebviewMessage } from "../../message";
import { EventType } from "../events";
import type { HostBridge } from "./hostBridge";

export interface VsCodeApi {
  postMessage(message: WebviewMessage): void;
  getState?<T = unknown>(): T | undefined;
  setState?<T = unknown>(state: T): void;
}

export default class VsCodeHostBridge extends Disposable implements HostBridge {
  private readonly _subscriptions = new Set<() => void>();

  constructor(
    private readonly _api: VsCodeApi,
    private readonly _target: EventTarget = window,
  ) {
    super();
  }

  public postMessage(message: WebviewMessage): void {
    if (this._isDisposed) {
      return;
    }
    this._api.postMessage(message);
  }

  public onMessage(handler: (message: ExtMessage) => void): DisposableLike {
    if (this._isDisposed) {
      return { dispose() {} };
    }
    const listener = (event: Event) => {
      if (this._isDisposed) {
        return;
      }
      const data = (event as MessageEvent<unknown>).data;
      if (data && typeof (data as { type?: unknown }).type === "string") {
        handler(data as ExtMessage);
      }
    };
    this._target.addEventListener(EventType.VSCODE_MESSAGE, listener);

    let removed = false;
    const cleanup = () => {
      if (removed) {
        return;
      }
      removed = true;
      this._target.removeEventListener(EventType.VSCODE_MESSAGE, listener);
      this._subscriptions.delete(cleanup);
    };
    this._subscriptions.add(cleanup);

    return { dispose: cleanup };
  }

  public getState<T = unknown>(): T | undefined {
    return this._api.getState?.() as T | undefined;
  }

  public setState<T = unknown>(state: T): void {
    this._api.setState?.(state);
  }

  public override dispose(): void {
    if (this._isDisposed) {
      return;
    }
    for (const cleanup of [...this._subscriptions]) {
      cleanup();
    }
    this._subscriptions.clear();
    super.dispose();
  }
}
