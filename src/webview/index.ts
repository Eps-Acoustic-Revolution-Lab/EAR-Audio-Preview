import "./styles/vscode.css";
import type { DisposableLike } from "../dispose";
import type { HostBridge } from "./bridge/hostBridge";
import StandaloneHostBridge, {
  type StandaloneAudioSource,
  type StandaloneHostBridgeOptions,
} from "./bridge/standaloneHostBridge";
import VsCodeHostBridge, { type VsCodeApi } from "./bridge/vscodeHostBridge";
import WebView from "./components/webview/webview";
import type { IAudioDecoder } from "./decoders/audioDecoderInterface";
import { createDecoder as createNewDecoder } from "./decoders/decoderFactory";

export type { EarBridge, HostBridge } from "./bridge/hostBridge";
export type { VsCodeApi } from "./bridge/vscodeHostBridge";
export type {
  StandaloneAssetUris,
  StandaloneAudioSource,
  StandaloneHostBridgeOptions,
} from "./bridge/standaloneHostBridge";
export { StandaloneHostBridge, VsCodeHostBridge, WebView };

declare const acquireVsCodeApi: (() => VsCodeApi) | undefined;

export interface CreateStandaloneAudioPreviewOptions
  extends StandaloneHostBridgeOptions {
  bridge?: StandaloneHostBridge;
  createAudioContext?: (sampleRate: number) => AudioContext;
  createDecoder?: (fileData: Uint8Array, ext: string) => Promise<IAudioDecoder>;
}

export interface StandaloneAudioPreviewHandle extends DisposableLike {
  readonly bridge: StandaloneHostBridge;
  readonly webview: WebView;
  loadSource(source: StandaloneAudioSource): void;
  setAutoEqBaseUrl(baseUrl: string): void;
}

function createAudioContext(sampleRate: number): AudioContext {
  return new AudioContext({ sampleRate });
}

export function createStandaloneAudioPreview(
  options: CreateStandaloneAudioPreviewOptions = {},
): StandaloneAudioPreviewHandle {
  const {
    bridge: providedBridge,
    createAudioContext: customCreateAudioContext,
    createDecoder: customCreateDecoder,
    ...bridgeOptions
  } = options;
  const bridge = providedBridge ?? new StandaloneHostBridge(bridgeOptions);
  const ownsBridge = !providedBridge;
  const webview = new WebView(
    bridge,
    customCreateAudioContext ?? createAudioContext,
    customCreateDecoder ?? createNewDecoder,
  );
  return {
    bridge,
    webview,
    loadSource(source: StandaloneAudioSource) {
      bridge.loadSource(source);
    },
    setAutoEqBaseUrl(baseUrl: string) {
      bridge.setAutoEqBaseUrl(baseUrl);
    },
    dispose() {
      webview.dispose();
      if (ownsBridge) {
        bridge.dispose();
      }
    },
  };
}

function isHostBridge(value: unknown): value is HostBridge {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    typeof (value as HostBridge).postMessage === "function" &&
    typeof (value as HostBridge).onMessage === "function"
  );
}

if (typeof acquireVsCodeApi === "function") {
  const bridge = new VsCodeHostBridge(acquireVsCodeApi());
  new WebView(bridge, createAudioContext, createNewDecoder);
} else {
  const globalScope = globalThis as unknown as Record<string, unknown>;
  const earNamespace: Record<string, unknown> = {};
  earNamespace["WebView"] = WebView;
  earNamespace["StandaloneHostBridge"] = StandaloneHostBridge;
  earNamespace["createStandaloneAudioPreview"] = createStandaloneAudioPreview;
  globalScope["EarAudioPreview"] = earNamespace;

  if (globalScope["__EAR_STANDALONE_AUTOSTART__"] !== false) {
    const injectedBridge = globalScope["__EAR_BRIDGE__"];
    if (isHostBridge(injectedBridge)) {
      new WebView(injectedBridge, createAudioContext, createNewDecoder);
    } else if (typeof document !== "undefined") {
      const rootEl = document.querySelector("#root[data-ear-standalone]");
      if (rootEl instanceof HTMLElement && rootEl.dataset.earSrc) {
        createStandaloneAudioPreview({
          source: {
            kind: "url",
            url: rootEl.dataset.earSrc,
            fileName: rootEl.dataset.earFilename || undefined,
          },
          autoEqBaseUrl: rootEl.dataset.earAutoeqBaseUrl || undefined,
        });
      }
    }
  }
}
