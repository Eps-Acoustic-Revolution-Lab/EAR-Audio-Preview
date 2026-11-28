/**
 * Loader for the vendored classic Omnitone 1.3.0 script.
 *
 * Omnitone ships as a classic browser script that installs `window.Omnitone`, not
 * as an ES module, so the webview bundle cannot `import` it. Instead the extension
 * host exposes `third-party/omnitone/omnitone.min.js` through `asWebviewUri` and
 * this loader injects it once per URI with a `nonce`, which is exactly what the
 * existing `script-src 'nonce-…' ${webview.cspSource}` policy already allows. No
 * CSP relaxation and no new host message type are introduced.
 *
 * Contract:
 *
 * - Successes and pending loads are cached **per local URI**, so concurrent
 *   callers share one `<script>` element.
 * - A failure evicts only that URI, so a retry injects a fresh element.
 * - The resolved global is validated against the interface this extension uses;
 *   a script that loaded but produced the wrong global is a failure, not a win.
 * - A load that settles after a reset or after a different URI won is stale: it
 *   may be returned to its own caller but never becomes the current module.
 */

/** The Omnitone surface this extension depends on. */
export interface OmnitoneGlobal {
  readonly version?: string;
  createFOARenderer(
    context: BaseAudioContext,
    options?: { channelMap?: number[] },
  ): OmnitoneRendererLike;
}

/** Structural view of the renderer the graph builder consumes. */
export interface OmnitoneRendererLike {
  readonly input: AudioNode;
  readonly output: AudioNode;
  initialize(): Promise<void>;
  setRotationMatrixFromCamera(camera: { elements: ArrayLike<number> }): void;
}

/** Name of the global the classic script installs. */
export const OMNITONE_GLOBAL_NAME = "Omnitone";

/** Attribute marking an injected script, so teardown can find it. */
export const OMNITONE_SCRIPT_ATTRIBUTE = "data-ear-omnitone";

export interface LoadOmnitoneOptions {
  /**
   * CSP nonce for the injected `<script>`. Defaults to the webview's own script
   * nonce (see {@link resolveWebviewNonce}); omit only when the policy is
   * nonce-free.
   */
  nonce?: string;
  /** Document to inject into. Defaults to the current `document`. */
  document?: Document;
  /** Overridable for tests; defaults to `head.appendChild`. */
  appendScript?: (script: HTMLScriptElement) => void;
}

/** One successful load, keyed by URI. */
const _loaded = new Map<string, OmnitoneGlobal>();
/** One in-flight load, keyed by URI. */
const _pending = new Map<string, Promise<OmnitoneGlobal>>();

let _scriptUri: string | null = null;
/** URI of the module the rest of the app should use. */
let _currentUri: string | null = null;
/** Monotonic token: a load that settles with a stale token never wins. */
let _generation = 0;

/**
 * Configure the packaged script URI (`asWebviewUri` of the vendored file).
 *
 * Switching URI bumps the generation, so a load still in flight for the previous
 * location cannot install itself as the current module afterwards.
 */
export function setOmnitoneScriptUri(uri: string | null): void {
  const next = uri ?? null;
  if (next === _scriptUri) {
    return;
  }
  _scriptUri = next;
  _generation++;
}

export function getOmnitoneScriptUri(): string | null {
  return _scriptUri;
}

/** Module for the configured URI, if it already loaded successfully. */
export function getLoadedOmnitone(): OmnitoneGlobal | null {
  if (_currentUri === null) {
    return null;
  }
  return _loaded.get(_currentUri) ?? null;
}

function readGlobal(): unknown {
  if (typeof window === "undefined") {
    return undefined;
  }
  return (window as unknown as Record<string, unknown>)[OMNITONE_GLOBAL_NAME];
}

/**
 * Validate the global before caching it.
 *
 * The version string is informational: the vendored file reports `1.3.0`, but a
 * missing or different string must not break playback, so only the constructor
 * this extension calls is required.
 */
export function isOmnitoneGlobal(value: unknown): value is OmnitoneGlobal {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as { createFOARenderer?: unknown };
  return typeof candidate.createFOARenderer === "function";
}

function injectScript(
  uri: string,
  nonce: string | undefined,
  targetDocument: Document,
  appendScript: (script: HTMLScriptElement) => void,
): Promise<OmnitoneGlobal> {
  return new Promise<OmnitoneGlobal>((resolve, reject) => {
    const script = targetDocument.createElement("script");
    script.src = uri;
    script.async = true;
    script.setAttribute(OMNITONE_SCRIPT_ATTRIBUTE, "true");
    if (nonce) {
      script.setAttribute("nonce", nonce);
    }
    const cleanup = (): void => {
      script.onload = null;
      script.onerror = null;
      script.remove?.();
    };
    script.onload = () => {
      cleanup();
      const globalValue = readGlobal();
      if (!isOmnitoneGlobal(globalValue)) {
        reject(
          new Error(`Omnitone script did not expose ${OMNITONE_GLOBAL_NAME}`),
        );
        return;
      }
      resolve(globalValue);
    };
    script.onerror = () => {
      cleanup();
      reject(new Error(`Could not load Omnitone from ${uri}`));
    };
    try {
      appendScript(script);
    } catch (error) {
      cleanup();
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/**
 * Resolve the CSP nonce of the webview's own bundle script.
 *
 * The extension host tags `dist/audioPreview.js` with the same nonce it puts in
 * the policy, so reading it here keeps the injected script admissible without a
 * new CONFIG field. Returns `undefined` outside a nonce-based webview (tests,
 * plain browser demos); the loader then injects without one, which the existing
 * `script-src ${cspSource}` allowance still permits.
 */
export function resolveWebviewNonce(
  targetDocument: Document | undefined = globalThis.document,
): string | undefined {
  if (!targetDocument) {
    return undefined;
  }
  const script =
    targetDocument.querySelector<HTMLScriptElement>("script[nonce]");
  const nonce = script?.getAttribute("nonce") ?? script?.nonce;
  return nonce ? nonce : undefined;
}

/**
 * Resolve the Omnitone global, loading the packaged script at most once per URI.
 *
 * `uri` overrides the configured URI, which the extension host sets from CONFIG.
 * Rejects when no URI is configured, or when the script fails to load or does not
 * install a usable global; a rejection never leaves a cached failure behind.
 */
export async function loadOmnitone(
  uri?: string | null,
  options: LoadOmnitoneOptions = {},
): Promise<OmnitoneGlobal> {
  const target = uri ?? _scriptUri;
  if (!target) {
    throw new Error("No Omnitone script URI is configured");
  }
  const cached = _loaded.get(target);
  if (cached) {
    return cached;
  }
  const pending = _pending.get(target);
  if (pending) {
    return pending;
  }
  const targetDocument = options.document ?? globalThis.document;
  if (!targetDocument) {
    throw new Error("Cannot load Omnitone without a document");
  }
  const appendScript =
    options.appendScript ??
    ((script: HTMLScriptElement) => {
      (targetDocument.head ?? targetDocument.body).appendChild(script);
    });
  const generation = _generation;

  const promise = injectScript(
    target,
    options.nonce ?? resolveWebviewNonce(targetDocument),
    targetDocument,
    appendScript,
  )
    .then((globalValue) => {
      _loaded.set(target, globalValue);
      // A load that started before a URI change or reset is still valid for its
      // own caller, but it must not become the app-wide current module.
      if (generation === _generation) {
        _currentUri = target;
      }
      return globalValue;
    })
    .catch((error: unknown) => {
      _loaded.delete(target);
      throw error instanceof Error ? error : new Error(String(error));
    })
    .finally(() => {
      if (_pending.get(target) === promise) {
        _pending.delete(target);
      }
    });
  _pending.set(target, promise);
  return promise;
}

/** Drop every cached script, pending load and loaded module (tests, reload). */
export function resetOmnitoneLoaderForTests(): void {
  _scriptUri = null;
  _loaded.clear();
  _pending.clear();
  _currentUri = null;
  _generation++;
}
