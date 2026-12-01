/** Browser STFT worker, host-fallback, and cancellation E2E verification under strict CSP. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import CDP from "./plugins/cdp.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const chromeBinary =
  process.env.CHROME_EXECUTABLE ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function makeSineWav(sampleRate = 44100, durationSec = 0.5) {
  const frames = Math.floor(sampleRate * durationSec);
  const channels = 2;
  const wav = Buffer.alloc(44 + frames * channels * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * channels * 2, 28);
  wav.writeUInt16LE(channels * 2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  for (let i = 0; i < frames; i++) {
    const sample = Math.round(
      Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 16000,
    );
    const offset = 44 + i * channels * 2;
    wav.writeInt16LE(sample, offset);
    wav.writeInt16LE(sample, offset + 2);
  }
  return wav;
}

const wavBase64 = makeSineWav().toString("base64");

function contentType(filePath) {
  if (filePath.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (filePath.endsWith(".wasm")) return "application/wasm";
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  return "application/octet-stream";
}

function buildHtml(nonce) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'wasm-unsafe-eval' 'nonce-${nonce}' blob: 'self'; worker-src 'self' blob:; connect-src 'self' data: blob:;">
  <title>EAR STFT Worker E2E</title>
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}">
    (function () {
      const mode = new URLSearchParams(location.search).get("mode") || "direct";
      const raw = Uint8Array.from(atob("${wavBase64}"), (c) => c.charCodeAt(0));
      const posted = [];
      const errors = [];
      window.__e2e = { mode, posted, errors, workerRequests: 0 };
      const origFetch = window.fetch.bind(window);
      window.fetch = function (input, init) {
        const url = typeof input === "string" ? input : input?.url || "";
        if (url.includes("stftWorker.js")) {
          window.__e2e.workerRequests++;
        }
        return origFetch(input, init);
      };
      window.addEventListener("error", (e) => errors.push(e.message || String(e.error)));
      window.addEventListener("unhandledrejection", (e) => errors.push(String(e.reason)));
      let reloadFired = false;
      window.acquireVsCodeApi = () => ({
        postMessage(msg) {
          posted.push(msg.type);
          if (msg.type === "ERROR") {
            errors.push("WEBVIEW_ERROR:" + (msg.data && msg.data.message));
            return;
          }
          if (msg.type === "CONFIG") {
            queueMicrotask(() => {
              window.postMessage({
                type: "CONFIG",
                data: {
                  autoAnalyze: true,
                  fileExt: "wav",
                  fileName: "sine440.wav",
                  stftWorkerUri: location.origin + "/dist/stftWorker.js",
                  essentiaWasmUri: location.origin + "/dist/essentia-wasm.web.wasm",
                  sequenceWorkerUri: location.origin + "/dist/sequenceWorker.js",
                  loudnessWorkletUri: location.origin + "/dist/loudness.worklet.js",
                  omnitoneUri: location.origin + "/third-party/omnitone/omnitone.min.js",
                  stftHostAvailable: mode !== "direct",
                  playerDefault: {},
                  analyzeDefault: {
                    fftBackend: 1,
                    waveformVisible: true,
                    spectrogramVisible: true,
                  },
                },
              }, "*");
            });
          } else if (msg.type === "DATA") {
            const start = msg.data.start;
            const end = Math.min(msg.data.end, raw.length);
            const slice = raw.slice(start, end).buffer;
            queueMicrotask(() => {
              window.postMessage({
                type: "DATA",
                data: {
                  samples: slice,
                  start,
                  end,
                  wholeLength: raw.length,
                },
              }, "*");
            });
          } else if (msg.type === "ANALYZE_STFT") {
            if (mode === "fallback") {
              queueMicrotask(() => {
                window.postMessage({
                  type: "STFT_RESULT",
                  data: {
                    requestId: msg.data.requestId,
                    cacheKey: msg.data.cacheKey,
                    error: "Simulated Node host STFT failure",
                  },
                }, "*");
              });
            } else if (mode === "cancel") {
              if (!reloadFired) {
                reloadFired = true;
                queueMicrotask(() => {
                  window.postMessage({ type: "RELOAD" }, "*");
                });
              } else {
                const bins = Math.max(1, Math.floor((msg.data.settings?.windowSize || 256) / 2));
                const db = new Float32Array(bins * 2).fill(-12);
                queueMicrotask(() => {
                  window.postMessage({
                    type: "STFT_RESULT",
                    data: {
                      requestId: msg.data.requestId,
                      cacheKey: msg.data.cacheKey,
                      wire: { frameCount: 2, binCount: bins, dbValues: db.buffer },
                    },
                  }, "*");
                });
              }
            }
          }
        },
      });
    })();
  </script>
  <script nonce="${nonce}" src="/dist/audioPreview.js"></script>
</body>
</html>`;
}

async function waitFor(label, fn, timeout = 30000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}`, { cause: lastError });
}

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url, "http://127.0.0.1");
    if (reqUrl.pathname === "/index.html") {
      const nonce = crypto.randomBytes(16).toString("base64");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(buildHtml(nonce));
      return;
    }
    if (
      reqUrl.pathname.startsWith("/dist/") ||
      reqUrl.pathname.startsWith("/third-party/")
    ) {
      const filePath = path.resolve(root, reqUrl.pathname.slice(1));
      if (!filePath.startsWith(root)) {
        res.writeHead(403);
        res.end();
        return;
      }
      const data = await fs.readFile(filePath);
      res.writeHead(200, { "Content-Type": contentType(filePath) });
      res.end(data);
      return;
    }
    res.writeHead(404);
    res.end();
  } catch (error) {
    res.writeHead(500);
    res.end(String(error));
  }
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}/index.html`;
const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ear-chrome-e2e-"));
let chrome;
let logChunks = "";

try {
  chrome = spawn(
    chromeBinary,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      "--autoplay-policy=no-user-gesture-required",
      "--mute-audio",
      "--no-first-run",
      "--no-default-browser-check",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  chrome.stderr.on("data", (d) => {
    logChunks += d.toString();
  });
  chrome.stdout.on("data", (d) => {
    logChunks += d.toString();
  });

  const cdpPort = await waitFor("Chrome DevToolsActivePort", async () => {
    const text = await fs
      .readFile(path.join(userDataDir, "DevToolsActivePort"), "utf8")
      .catch(() => "");
    const firstLine = text.split("\n")[0]?.trim();
    return firstLine ? Number(firstLine) : 0;
  });

  const runMode = async (mode) => {
    const targets = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then(
      (r) => r.json(),
    );
    const pageTarget = targets.find((t) => t.type === "page");
    assert.ok(pageTarget, "Chrome page target not found");
    const cdp = await CDP.connect(pageTarget.webSocketDebuggerUrl);
    try {
      await cdp.send("Page.enable");
      await cdp.send("Runtime.enable");
      await cdp.send("Page.navigate", { url: `${baseUrl}?mode=${mode}` });

      await waitFor(`spectrogram render (${mode})`, async () => {
        return cdp.evaluate(`(() => {
          const fab = document.querySelector("#settingsFab:not([disabled])");
          const tab = document.querySelector("#tabStft");
          if (tab && tab.getAttribute("aria-selected") !== "true") tab.click();
          const canvases = Array.from(document.querySelectorAll("#stftGraphMount .analyzeResultBox .canvasBox canvas"));
          if (!fab || canvases.length === 0) return null;
          let nonZero = 0;
          for (const c of canvases) {
            if (!c.width || !c.height) continue;
            const ctx = c.getContext("2d");
            if (!ctx) continue;
            const data = ctx.getImageData(0, 0, Math.min(c.width, 64), Math.min(c.height, 64)).data;
            for (let i = 0; i < data.length; i += 4) {
              if (data[i] + data[i + 1] + data[i + 2] > 0) {
                nonZero++;
                break;
              }
            }
          }
          return nonZero > 0 ? {
            canvases: canvases.length,
            posted: window.__e2e.posted,
            errors: window.__e2e.errors,
            workerRequests: window.__e2e.workerRequests,
          } : null;
        })()`);
      });

      const state = await cdp.evaluate("window.__e2e");
      assert.deepEqual(state.errors, [], `${mode} had uncaught errors`);
      if (mode === "direct") {
        assert.ok(
          !state.posted.includes("ANALYZE_STFT"),
          "direct mode must never post ANALYZE_STFT",
        );
        assert.ok(
          state.workerRequests >= 1,
          "direct mode must fetch stftWorker.js",
        );
      } else if (mode === "fallback") {
        assert.ok(
          state.posted.includes("ANALYZE_STFT"),
          "fallback mode must try host ANALYZE_STFT first",
        );
        assert.ok(
          state.workerRequests >= 1,
          "fallback mode must fall back to stftWorker.js",
        );
      } else if (mode === "cancel") {
        assert.ok(
          state.posted.includes("CANCEL_ANALYSIS"),
          "cancel mode must cancel in-flight ANALYZE_STFT on RELOAD",
        );
        assert.equal(
          state.workerRequests,
          0,
          "cancel mode must NOT fall back to browser worker after RELOAD",
        );
      }
      return state;
    } finally {
      cdp.close();
    }
  };

  const results = {
    direct: await runMode("direct"),
    fallback: await runMode("fallback"),
    cancel: await runMode("cancel"),
  };
  console.log(JSON.stringify(results, null, 2));
} finally {
  if (chrome?.pid) {
    chrome.kill("SIGKILL");
  }
  await fs.rm(userDataDir, { recursive: true, force: true });
  server.close();
}
