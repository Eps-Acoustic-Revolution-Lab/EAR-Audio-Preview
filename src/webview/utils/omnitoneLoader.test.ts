import {
  OMNITONE_GLOBAL_NAME,
  OMNITONE_SCRIPT_ATTRIBUTE,
  resolveWebviewNonce,
  getLoadedOmnitone,
  getOmnitoneScriptUri,
  isOmnitoneGlobal,
  loadOmnitone,
  resetOmnitoneLoaderForTests,
  setOmnitoneScriptUri,
} from "./omnitoneLoader";

/**
 * Behavior anchors for the classic-script loader: per-URI success and pending
 * caching, failure eviction with retry, global validation and stale-init
 * protection. Scripts are injected into jsdom and settled by the test, so no real
 * network or Web Audio is involved.
 */

/* eslint-disable @typescript-eslint/naming-convention -- Mirrors the global the vendored classic script installs. */
type LoaderWindow = Window & { Omnitone?: unknown };
/* eslint-enable @typescript-eslint/naming-convention */

function installGlobal(value: unknown): void {
  (window as LoaderWindow).Omnitone = value;
}

function clearGlobal(): void {
  delete (window as LoaderWindow).Omnitone;
}

const fakeModule = {
  version: "1.3.0",
  createFOARenderer: jest.fn(),
};

/** Collect every injected script so tests can settle them by hand. */
function makeAppender(): {
  append: (script: HTMLScriptElement) => void;
  scripts: HTMLScriptElement[];
} {
  const scripts: HTMLScriptElement[] = [];
  return { append: (script) => scripts.push(script), scripts };
}

describe("omnitoneLoader", () => {
  beforeEach(() => {
    resetOmnitoneLoaderForTests();
    clearGlobal();
  });

  afterEach(() => {
    resetOmnitoneLoaderForTests();
    clearGlobal();
  });

  test("exports the global name the classic script installs", () => {
    expect(OMNITONE_GLOBAL_NAME).toBe("Omnitone");
    expect(OMNITONE_SCRIPT_ATTRIBUTE).toBe("data-ear-omnitone");
  });

  test("rejects when no URI is configured", async () => {
    await expect(loadOmnitone()).rejects.toThrow(/No Omnitone script URI/);
  });

  test("injects one nonce-tagged script and caches the success per URI", async () => {
    const { append, scripts } = makeAppender();
    installGlobal(fakeModule);
    const load = loadOmnitone("vscode-webview://third-party/omnitone.min.js", {
      nonce: "abc123",
      appendScript: append,
    });
    expect(scripts).toHaveLength(1);
    expect(scripts[0].src).toBe("vscode-webview://third-party/omnitone.min.js");
    expect(scripts[0].getAttribute("nonce")).toBe("abc123");
    expect(scripts[0].getAttribute(OMNITONE_SCRIPT_ATTRIBUTE)).toBe("true");
    scripts[0].onload?.(new Event("load"));
    await expect(load).resolves.toBe(fakeModule);

    // Second call reuses the module without injecting again.
    await expect(
      loadOmnitone("vscode-webview://third-party/omnitone.min.js", {
        appendScript: append,
      }),
    ).resolves.toBe(fakeModule);
    expect(scripts).toHaveLength(1);
  });

  test("concurrent callers share one pending load", async () => {
    const { append, scripts } = makeAppender();
    installGlobal(fakeModule);
    const first = loadOmnitone("u://a", { appendScript: append });
    const second = loadOmnitone("u://a", { appendScript: append });
    expect(scripts).toHaveLength(1);
    scripts[0].onload?.(new Event("load"));
    await expect(Promise.all([first, second])).resolves.toEqual([
      fakeModule,
      fakeModule,
    ]);
  });

  test("a different URI gets its own script and module", async () => {
    const { append, scripts } = makeAppender();
    installGlobal(fakeModule);
    const a = loadOmnitone("u://a", { appendScript: append });
    scripts[0].onload?.(new Event("load"));
    await a;
    const other = { createFOARenderer: jest.fn() };
    installGlobal(other);
    const b = loadOmnitone("u://b", { appendScript: append });
    expect(scripts).toHaveLength(2);
    scripts[1].onload?.(new Event("load"));
    await expect(b).resolves.toBe(other);
  });

  test("a script error rejects and a retry injects a fresh element", async () => {
    const { append, scripts } = makeAppender();
    const failing = loadOmnitone("u://retry", { appendScript: append });
    scripts[0].onerror?.(new Event("error"));
    await expect(failing).rejects.toThrow(/Could not load Omnitone/);

    installGlobal(fakeModule);
    const retry = loadOmnitone("u://retry", { appendScript: append });
    expect(scripts).toHaveLength(2);
    scripts[1].onload?.(new Event("load"));
    await expect(retry).resolves.toBe(fakeModule);
  });

  test("a loaded script with the wrong global is a failure, not a win", async () => {
    const { append, scripts } = makeAppender();
    installGlobal({ notOmnitone: true });
    const load = loadOmnitone("u://wrong", { appendScript: append });
    scripts[0].onload?.(new Event("load"));
    await expect(load).rejects.toThrow(/did not expose Omnitone/);
    expect(getLoadedOmnitone()).toBeNull();
  });

  test("validation only requires the renderer constructor", () => {
    expect(isOmnitoneGlobal({ createFOARenderer: () => undefined })).toBe(true);
    expect(isOmnitoneGlobal({ createFOARenderer: 1 })).toBe(false);
    expect(isOmnitoneGlobal(null)).toBe(false);
    expect(isOmnitoneGlobal("Omnitone")).toBe(false);
  });

  test("script injection failures reject without caching", async () => {
    const load = loadOmnitone("u://throw", {
      appendScript: () => {
        throw new Error("head is gone");
      },
    });
    await expect(load).rejects.toThrow("head is gone");
    expect(getLoadedOmnitone()).toBeNull();
  });

  test("setOmnitoneScriptUri exposes the configured URI", () => {
    expect(getOmnitoneScriptUri()).toBeNull();
    setOmnitoneScriptUri("u://configured");
    expect(getOmnitoneScriptUri()).toBe("u://configured");
    setOmnitoneScriptUri(null);
    expect(getOmnitoneScriptUri()).toBeNull();
  });

  test("a load that settles after a URI change cannot become the current module", async () => {
    const { append, scripts } = makeAppender();
    installGlobal(fakeModule);
    const stale = loadOmnitone("u://old", { appendScript: append });
    // The host republishes CONFIG with a new packaged path while the old
    // script is still in flight.
    setOmnitoneScriptUri("u://new");
    scripts[0].onload?.(new Event("load"));
    // Its own caller still gets a usable module …
    await expect(stale).resolves.toBe(fakeModule);
    // … but the app-wide current module is not silently replaced.
    expect(getLoadedOmnitone()).toBeNull();
  });

  test("a reset drops cached state and protects against stale initialization", async () => {
    const { append, scripts } = makeAppender();
    installGlobal(fakeModule);
    const stale = loadOmnitone("u://stale", { appendScript: append });
    resetOmnitoneLoaderForTests();
    const replacement = { createFOARenderer: jest.fn() };
    installGlobal(replacement);
    const fresh = loadOmnitone("u://stale", { appendScript: append });
    expect(scripts).toHaveLength(2);
    // The pre-reset script lands last and must not win.
    scripts[1].onload?.(new Event("load"));
    await fresh;
    scripts[0].onload?.(new Event("load"));
    await stale;
    expect(getLoadedOmnitone()).toBe(replacement);
  });

  test("the configured URI is used when no override is passed", async () => {
    const { append, scripts } = makeAppender();
    installGlobal(fakeModule);
    setOmnitoneScriptUri("u://configured");
    const load = loadOmnitone(undefined, { appendScript: append });
    expect(scripts[0].src).toBe("u://configured");
    scripts[0].onload?.(new Event("load"));
    await expect(load).resolves.toBe(fakeModule);
    expect(getLoadedOmnitone()).toBe(fakeModule);
  });

  test("the webview's own script nonce is reused when none is passed", async () => {
    const host = document.createElement("script");
    host.setAttribute("nonce", "from-host");
    document.head.appendChild(host);
    try {
      const { append, scripts } = makeAppender();
      installGlobal(fakeModule);
      const load = loadOmnitone("u://nonce", { appendScript: append });
      expect(scripts[0].getAttribute("nonce")).toBe("from-host");
      scripts[0].onload?.(new Event("load"));
      await expect(load).resolves.toBe(fakeModule);
      expect(resolveWebviewNonce(document)).toBe("from-host");
    } finally {
      host.remove();
    }
  });

  test("an explicit nonce wins over the document's", async () => {
    const host = document.createElement("script");
    host.setAttribute("nonce", "from-host");
    document.head.appendChild(host);
    try {
      const { append, scripts } = makeAppender();
      installGlobal(fakeModule);
      const load = loadOmnitone("u://nonce2", {
        nonce: "explicit",
        appendScript: append,
      });
      expect(scripts[0].getAttribute("nonce")).toBe("explicit");
      scripts[0].onload?.(new Event("load"));
      await expect(load).resolves.toBe(fakeModule);
    } finally {
      host.remove();
    }
  });

  test("no nonce anywhere still injects, relying on the cspSource allowance", async () => {
    const { append, scripts } = makeAppender();
    installGlobal(fakeModule);
    const load = loadOmnitone("u://nonce-free", { appendScript: append });
    expect(scripts[0].hasAttribute("nonce")).toBe(false);
    scripts[0].onload?.(new Event("load"));
    await expect(load).resolves.toBe(fakeModule);
  });
});
