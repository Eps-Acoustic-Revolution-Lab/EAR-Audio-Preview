/** Headless Chrome E2E acceptance test for examples/standalone-demo/index.html. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import CDP from "./plugins/cdp.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const siteDirArgIdx = process.argv.indexOf("--site-dir");
const siteDir =
  siteDirArgIdx >= 0 && process.argv[siteDirArgIdx + 1]
    ? path.resolve(root, process.argv[siteDirArgIdx + 1])
    : null;
const serveRoot = siteDir ?? root;
const chromeBinary =
  process.env.EAR_CHROME_EXECUTABLE ??
  process.env.CHROME_EXECUTABLE ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function makeSineWav(sampleRate = 48000, durationSec = 5) {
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
      Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.25 * 32767,
    );
    const offset = 44 + i * channels * 2;
    wav.writeInt16LE(sample, offset);
    wav.writeInt16LE(sample, offset + 2);
  }
  return wav;
}

function contentType(filePath) {
  if (filePath.endsWith(".html")) return "text/html; charset=utf-8";
  if (filePath.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".wasm")) return "application/wasm";
  if (filePath.endsWith(".json")) return "application/json; charset=utf-8";
  if (filePath.endsWith(".wav")) return "audio/wav";
  if (filePath.endsWith(".png")) return "image/png";
  return "application/octet-stream";
}

async function waitFor(label, fn, timeout = 45000) {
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

for (const requiredFile of [
  "dist/audioPreview.js",
  "dist/stftWorker.js",
  "dist/sequenceWorker.js",
  "dist/loudness.worklet.js",
  "dist/essentia-wasm.web.wasm",
]) {
  await fs.access(path.join(serveRoot, requiredFile));
}

const urlFixtureWav = makeSineWav(44100, 1.5);

const staticServer = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url, "http://127.0.0.1");
    if (reqUrl.pathname === "/test-fixture/tone440.wav") {
      res.writeHead(200, { "Content-Type": "audio/wav" });
      res.end(urlFixtureWav);
      return;
    }
    let relPath = reqUrl.pathname.replace(/^\/+/, "");
    if (!relPath || relPath.endsWith("/")) {
      relPath += "index.html";
    }
    const filePath = path.resolve(serveRoot, relPath);
    if (!filePath.startsWith(serveRoot)) {
      res.writeHead(403).end();
      return;
    }
    const stat = await fs.stat(filePath).catch(() => null);
    const resolvedPath =
      stat && stat.isDirectory() ? path.join(filePath, "index.html") : filePath;
    const data = await fs.readFile(resolvedPath);
    res.writeHead(200, { "Content-Type": contentType(resolvedPath) });
    res.end(data);
  } catch (error) {
    res.writeHead(404).end(String(error));
  }
});

const autoEqHits = {
  entries: 0,
  targets: 0,
  equalize: 0,
  lastEqualizeBody: null,
};
let failAutoEqTargets = false;

const autoEqServer = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept");
  if (req.method === "OPTIONS") {
    res.writeHead(204).end();
    return;
  }
  const reqUrl = new URL(req.url, "http://127.0.0.1");
  if (req.method === "GET" && reqUrl.pathname === "/entries") {
    autoEqHits.entries += 1;
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        "Test Cans 440": [
          { source: "oratory1990", rig: "GRAS 45CA", form: "over-ear" },
        ],
      }),
    );
    return;
  }
  if (req.method === "GET" && reqUrl.pathname === "/targets") {
    if (failAutoEqTargets) {
      req.socket.destroy();
      return;
    }
    autoEqHits.targets += 1;
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify([
        {
          label: "Harman over-ear 2018",
          compatible: [
            { source: "oratory1990", form: "over-ear", rig: "GRAS 45CA" },
          ],
          recommended: [
            { source: "oratory1990", form: "over-ear", rig: "GRAS 45CA" },
          ],
        },
      ]),
    );
    return;
  }
  if (req.method === "POST" && reqUrl.pathname === "/equalize") {
    autoEqHits.equalize += 1;
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    autoEqHits.lastEqualizeBody = JSON.parse(
      Buffer.concat(chunks).toString("utf8"),
    );
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        parametric_eq: {
          preamp: -3.5,
          filters: [
            { type: "LOW_SHELF", fc: 105, q: 0.7, gain: 3.5 },
            { type: "PEAKING", fc: 1000, q: 1.4, gain: -2.0 },
          ],
        },
      }),
    );
    return;
  }
  res.writeHead(404).end("Not found");
});

await Promise.all([
  new Promise((resolve) => staticServer.listen(0, "127.0.0.1", resolve)),
  new Promise((resolve) => autoEqServer.listen(0, "127.0.0.1", resolve)),
]);

const staticPort = staticServer.address().port;
const autoEqPort = autoEqServer.address().port;
const demoUrl = siteDir
  ? `http://127.0.0.1:${staticPort}/index.html`
  : `http://127.0.0.1:${staticPort}/examples/standalone-demo/index.html`;
const autoEqUrl = `http://127.0.0.1:${autoEqPort}`;

const userDataDir = await fs.mkdtemp(
  path.join(os.tmpdir(), "ear-standalone-demo-"),
);
let chrome;
let chromeOutput = "";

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
    chromeOutput += d.toString();
  });
  chrome.stdout.on("data", (d) => {
    chromeOutput += d.toString();
  });

  const cdpPort = await waitFor("Chrome DevToolsActivePort", async () => {
    const text = await fs
      .readFile(path.join(userDataDir, "DevToolsActivePort"), "utf8")
      .catch(() => "");
    const first = text.split("\n")[0]?.trim();
    return first ? Number(first) : 0;
  });

  const targets = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then(
    (r) => r.json(),
  );
  const pageTarget = targets.find((t) => t.type === "page");
  assert.ok(pageTarget, "Chrome page target not found");
  const cdp = await CDP.connect(pageTarget.webSocketDebuggerUrl);

  const pageErrors = [];
  const origWsHandler = cdp.ws;
  origWsHandler.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.method === "Runtime.exceptionThrown") {
      pageErrors.push(JSON.stringify(msg.params.exceptionDetails));
    }
  });

  try {
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send("Page.navigate", { url: demoUrl });

    // Wait for page + script to finish initializing.
    const bootstrap = await waitFor("standalone demo bootstrap", async () => {
      return cdp.evaluate(`(() => {
        if (!window.EarAudioPreview || !document.getElementById("demoLoad440Btn")) {
          return null;
        }
        window.__demoErrors = [];
        window.addEventListener("error", (e) => window.__demoErrors.push(e.message || String(e.error)));
        window.addEventListener("unhandledrejection", (e) => window.__demoErrors.push(String(e.reason)));
        return {
          hasAcquireVsCodeApi: typeof window.acquireVsCodeApi !== "undefined",
          hasNamespace: typeof window.EarAudioPreview.createStandaloneAudioPreview === "function",
        };
      })()`);
    });
    assert.equal(bootstrap.hasAcquireVsCodeApi, false);
    assert.equal(bootstrap.hasNamespace, true);

    // 0. Verify Quantized Line Field design system, CSS isolation, and responsive layout.
    const designCheck = await waitFor("Quantized Line Field canvases & paper shell", async () => {
      return cdp.evaluate(`(() => {
        const bodyBg = getComputedStyle(document.body).backgroundColor;
        const rootBg = getComputedStyle(document.getElementById("root")).backgroundColor;
        const overflowDesktop = document.documentElement.scrollWidth > document.documentElement.clientWidth;
        const fieldIds = ["heroLineFieldCanvas", "capStftLineField", "capLoudnessLineField"];
        const fields = fieldIds.map((id) => {
          const canvas = document.getElementById(id);
          if (!canvas || !canvas.width || !canvas.height) return null;
          const ctx = canvas.getContext("2d");
          const data = ctx?.getImageData(0, 0, Math.min(canvas.width, 160), Math.min(canvas.height, 160)).data;
          let painted = 0;
          if (data) {
            for (let i = 3; i < data.length; i += 4) {
              if (data[i] > 0) painted++;
            }
          }
          return {
            id,
            widths: canvas.getAttribute("data-quantized-widths"),
            painted,
          };
        });
        if (fields.some((f) => !f || f.painted === 0)) return null;
        return { bodyBg, rootBg, overflowDesktop, fields };
      })()`);
    });
    assert.equal(designCheck.bodyBg, "rgb(10, 11, 10)", "Outer shell must use dark obsidian #0a0b0a");
    assert.equal(designCheck.rootBg, "rgb(7, 8, 8)", "Workbench #root must use matte obsidian #070808");
    assert.equal(designCheck.overflowDesktop, false, "Desktop viewport must have no horizontal overflow");
    for (const f of designCheck.fields) {
      assert.equal(f.widths, "1,2,3,4");
      assert.ok(f.painted > 0, `${f.id} must draw quantized vertical strokes`);
    }

    // Verify smooth continuous spring physics (no frame-1 jump on pointerenter) + surface switch + URL error state
    const enterCheck = await cdp.evaluate(`(() => {
      const card = document.getElementById("heroLineFieldCard");
      const rect = card.getBoundingClientRect();
      card.dispatchEvent(new PointerEvent("pointerenter", {
        bubbles: true,
        clientX: rect.left + rect.width * 0.25,
        clientY: rect.top + rect.height * 0.45,
      }));
      return window.__earDemoHeroField?.getMotionState() ?? null;
    })()`);
    assert.ok(enterCheck, "Hero line field motion state must be exposed");
    assert.ok(
      Math.abs(enterCheck.springOffset) < 2.5,
      `pointerenter must not teleport springOffset immediately (got ${enterCheck.springOffset})`,
    );
    await delay(120);
    const settledMotion = await cdp.evaluate(`window.__earDemoHeroField?.getMotionState() ?? null`);
    assert.ok(
      settledMotion.hoverStrength > 0.15,
      `hoverStrength should ramp smoothly over animation frames (got ${settledMotion.hoverStrength})`,
    );

    const interactiveShell = await cdp.evaluate(`(() => {
      const card = document.getElementById("heroLineFieldCard");
      document.querySelector('[data-hero-surface="obsidian"]').click();
      const obsidianSurface = card.getAttribute("data-surface");
      document.querySelector('[data-hero-surface="emerald"]').click();
      const emeraldSurface = card.getAttribute("data-surface");
      document.getElementById("demoLoadUrlBtn").click();
      const invalidAttr = document.getElementById("demoUrlInput").getAttribute("aria-invalid");
      return { obsidianSurface, emeraldSurface, invalidAttr };
    })()`);
    assert.equal(interactiveShell.obsidianSurface, "obsidian");
    assert.equal(interactiveShell.emeraldSurface, "emerald");
    assert.equal(interactiveShell.invalidAttr, "true");

    // Verify narrow mobile viewport has no horizontal overflow, then restore desktop
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    });
    const mobileOverflow = await cdp.evaluate(
      `document.documentElement.scrollWidth > document.documentElement.clientWidth`,
    );
    assert.equal(mobileOverflow, false, "Mobile 390px viewport must have no horizontal overflow");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    // 1. Configure AutoEq proxy URL and click Load 440 Hz Stereo Test WAV.
    await cdp.evaluate(`(() => {
      const input = document.getElementById("demoAutoEqInput");
      input.value = ${JSON.stringify(autoEqUrl)};
      document.getElementById("demoSaveAutoEqBtn").click();
      document.getElementById("demoLoad440Btn").click();
    })()`);

    const loadedMeta = await waitFor("440 Hz WAV decode & load", async () => {
      return cdp.evaluate(`(() => {
        const fab = document.querySelector("#settingsFab:not([disabled])");
        if (!fab) return null;
        document.querySelector(".js-tourSkip")?.click();
        return {
          channels: document.querySelector(".js-audioMeta-number_of_channel .audioMeta__value")?.textContent?.trim(),
          savedAutoEq: localStorage.getItem("earAudioPreview.standaloneDemo.autoEqBaseUrl.v1"),
          heroMode: document.getElementById("heroModeToggleBtn")?.textContent?.trim(),
        };
      })()`);
    });
    assert.equal(loadedMeta.heroMode, "Mode: Signal Envelope");

    // 2. STFT Essentia WASM worker (stftWorker.js + essentia-wasm.web.wasm, no Node Host).
    await cdp.evaluate(`(() => {
      document.querySelector("#tabStft").click();
      document.querySelector(".js-openSettings").click();
    })()`);
    await waitFor("STFT Essentia backend switch", async () => {
      return cdp.evaluate(`(() => {
        const sel = document.querySelector(".js-analyzeSetting-fftBackend");
        if (!sel) return false;
        sel.selectedIndex = 1;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        document.querySelector(".js-settingsClose")?.click();
        document.querySelector(".js-saveSpectrogram")?.click();
        return true;
      })()`);
    });
    const stftResult = await waitFor("Essentia STFT spectrogram canvas pixels", async () => {
      return cdp.evaluate(`(() => {
        const canvases = Array.from(document.querySelectorAll("#stftGraphMount .analyzeResultBox .canvasBox canvas"));
        if (!canvases.length) return null;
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
        return nonZero > 0 ? { canvases: canvases.length, nonZero } : null;
      })()`);
    }, 60000);

    // 3. Live Spec + Level Meter: play audio and verify 440 Hz descriptor & RMS update.
    await cdp.evaluate(`(() => {
      document.querySelector("#tabLiveSpec").click();
      const meterBtn = document.querySelector(".js-toggleLevelMeter");
      if (meterBtn && meterBtn.getAttribute("aria-pressed") !== "true") {
        meterBtn.click();
      }
      document.querySelector(".js-transportExpand")?.click();
      document.querySelector(".js-transportPanelPlay[aria-label=Play]")?.click();
      document.querySelector(".js-transportClose")?.click();
      const summary = document.querySelector(".spectralDescriptors summary");
      if (summary && !summary.closest("details")?.open) {
        summary.click();
      }
    })()`);
    const liveResult = await waitFor("Live Spec 440 Hz descriptor + RMS meter", async () => {
      return cdp.evaluate(`(() => {
        const rows = document.querySelector(".spectralDescriptors__rows")?.textContent || "";
        const rmsL = document.querySelector(".js-meterRmsL")?.textContent?.trim() || "";
        if (!rows.includes("440 Hz") || !rmsL || rmsL === "—" || rmsL === "-∞") {
          return null;
        }
        return { rows, rmsL };
      })()`);
    });
    // Pause playback before switching tabs.
    await cdp.evaluate(`(() => {
      document.querySelector(".js-transportExpand")?.click();
      document.querySelector(".js-transportPanelPlay[aria-label=Pause]")?.click();
      document.querySelector(".js-transportClose")?.click();
    })()`);

    // 4. Loudness tab (EBU R128 + F0 + Onset via sequenceWorker.js).
    await cdp.evaluate(`(() => {
      document.querySelector("#tabLoudness").click();
    })()`);
    const loudnessResult = await waitFor("Loudness F0/Onset canvases", async () => {
      return cdp.evaluate(`(() => {
        const canvases = Array.from(document.querySelectorAll("#loudnessGraphMount .loudnessHost__inline canvas"));
        if (canvases.length < 3) return null;
        let rendered = 0;
        for (const c of canvases) {
          if (c.width > 0 && c.height > 0 && !c.hidden) {
            const ctx = c.getContext("2d");
            const data = ctx?.getImageData(0, 0, Math.min(c.width, 64), Math.min(c.height, 64)).data;
            if (data && data.some((v, idx) => idx % 4 !== 3 && v > 0)) {
              rendered++;
            }
          }
        }
        return rendered >= 3 ? { canvasCount: canvases.length, rendered } : null;
      })()`);
    }, 60000);

    // 5. Edit & Export WAV download.
    await cdp.evaluate(`(() => {
      document.querySelector("#tabEdit").click();
    })()`);
    await waitFor("Edit & Export mount", async () => {
      return cdp.evaluate(`Boolean(document.querySelector(".js-editExport-export"))`);
    });
    await cdp.evaluate(`(() => {
      document.querySelector(".js-editExport-export").click();
    })()`);
    const exportResult = await waitFor("WAV export status", async () => {
      return cdp.evaluate(`(() => {
        const st = document.querySelector(".js-editExport-status")?.textContent?.trim() || "";
        const demoSt = document.getElementById("demoStatus")?.textContent?.trim() || "";
        return /^Exported /.test(st) ? { editStatus: st, demoStatus: demoSt } : null;
      })()`);
    });

    // 6. Curve Correction: AutoEq proxy + localStorage + IndexedDB preset library.
    await cdp.evaluate(`(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "e", bubbles: true }));
    })()`);
    await waitFor("AutoEq catalog from proxy", async () => {
      return cdp.evaluate(`(() => {
        const search = document.querySelector(".js-cc-search");
        if (!search) return null;
        search.focus();
        search.value = "Test Cans";
        search.dispatchEvent(new Event("input", { bubbles: true }));
        const item = document.querySelector('.js-cc-list [data-kind="autoeq"][data-name="Test Cans 440"]');
        if (!item) return null;
        item.click();
        return true;
      })()`);
    });
    await cdp.evaluate(`(() => {
      document.querySelector(".js-cc-apply").click();
    })()`);
    const autoEqApplied = await waitFor("AutoEq equalize applied", async () => {
      return cdp.evaluate(`(() => {
        const st = document.querySelector(".js-cc-status")?.textContent?.trim() || "";
        return st.startsWith("Applied ") ? st : null;
      })()`);
    });
    const eqEdits = [];
    const mouse = (type, x, y, options = {}) =>
      cdp.send("Input.dispatchMouseEvent", { type, x, y, ...options });
    for (const [width, height] of [
      [1280, 900],
      [320, 240],
      [800, 240],
    ]) {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await cdp.evaluate(`(() => {
        document.querySelector("#root").scrollIntoView({ block: "center", behavior: "instant" });
        document.querySelector(".js-cc-reset").click();
      })()`);
      await delay(380); // Let the curve morph finish before locating the handle.
      const handle = await cdp.evaluate(`(() => {
        const canvas = document.querySelector(".js-cc-canvas");
        const rect = canvas.getBoundingClientRect(), style = getComputedStyle(canvas);
        const top = parseFloat(style.getPropertyValue("--cc-plot-top")) || 56;
        const bottom = parseFloat(style.getPropertyValue("--cc-plot-bottom")) || 54;
        const x = rect.left + 18 + Math.log10(105 / 20) / 3 * (canvas.clientWidth - 58);
        const y = rect.top + top + (12 - 3.5) / 36 * (canvas.clientHeight - top - bottom);
        const hit = document.elementFromPoint(x, y);
        const toolbar = [...document.querySelectorAll(".js-cc-search, .curveCorrectionOverlay__hudBtn")];
        const controlsAbovePlot = toolbar.every((control) => {
          const { left, right, top, bottom } = control.getBoundingClientRect();
          const target = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
          return bottom <= rect.top && control.contains(target);
        });
        return { x, y, hitsCanvas: hit === canvas, hitLabel: hit?.textContent.trim(), controlsAbovePlot };
      })()`);
      const edit = { width, height, ...handle };
      eqEdits.push(edit);
      if (!handle.hitsCanvas) continue;

      const { x, y } = handle;
      await mouse("mouseMoved", x, y);
      await mouse("mouseWheel", x, y, { deltaX: 0, deltaY: -120 });
      await mouse("mousePressed", x, y, {
        button: "left", buttons: 1, clickCount: 1,
      });
      await mouse("mouseMoved", x + 25, y + 12, { button: "left", buttons: 1 });
      await mouse("mouseReleased", x + 25, y + 12, {
        button: "left", clickCount: 1,
      });
      await cdp.evaluate('document.querySelector(".js-cc-save-ws").click()');
      edit.filter = await cdp.evaluate(`JSON.parse(
        localStorage.getItem("earAudioPreview.standalone.headphoneEq.v1") || "null"
      )?.profile?.filters?.[0]`);
    }
    await cdp.evaluate(`(() => {
      document.querySelector(".js-cc-save-ws").click();
    })()`);
    const persistedCheck = await waitFor("localStorage EQ + IndexedDB preset write", async () => {
      return cdp.evaluate(`(async () => {
        const eqRaw = localStorage.getItem("earAudioPreview.standalone.headphoneEq.v1");
        if (!eqRaw) return null;
        const eq = JSON.parse(eqRaw);
        const bridge = new window.EarAudioPreview.StandaloneHostBridge();
        const written = await new Promise((resolve) => {
          const sub = bridge.onMessage((m) => {
            if (m.type === "EQ_PRESET_OP_RESULT" && m.data.requestId === "e2e-write") {
              sub.dispose();
              resolve(m.data);
            }
          });
          bridge.postMessage({
            type: "EQ_PRESET_OP",
            data: { requestId: "e2e-write", op: "write_library", payload: { profile: eq.profile } },
          });
        });
        bridge.dispose();
        return { savedProfile: eq.profile?.displayName, written };
      })()`);
    });

    assert.ok(autoEqHits.entries >= 1, "mock AutoEq /entries must be called");
    assert.ok(autoEqHits.targets >= 1, "mock AutoEq /targets must be called");
    assert.equal(autoEqHits.equalize, 1, "mock AutoEq /equalize must be called");
    assert.equal(autoEqHits.lastEqualizeBody?.response?.fr_f_step, 1.01);

    // 7. Reload page to verify persisted preset library + URL source loading.
    failAutoEqTargets = true;
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 460,
      height: 550,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send("Page.reload");
    await waitFor("demo reload", async () => {
      return cdp.evaluate(`Boolean(window.EarAudioPreview && document.getElementById("demoLoadUrlBtn"))`);
    });
    const reloadResult = await cdp.evaluate(`(async () => {
      const bridge = new window.EarAudioPreview.StandaloneHostBridge();
      const listed = await new Promise((resolve) => {
        const sub = bridge.onMessage((m) => {
          if (m.type === "EQ_PRESET_OP_RESULT" && m.data.requestId === "e2e-list") {
            sub.dispose();
            resolve(m.data.payload);
          }
        });
        bridge.postMessage({
          type: "EQ_PRESET_OP",
          data: { requestId: "e2e-list", op: "list" },
        });
      });
      bridge.dispose();
      document.getElementById("demoUrlInput").value = "/test-fixture/tone440.wav";
      document.getElementById("demoLoadUrlBtn").click();
      return {
        listed,
        persistedAutoEqUrl: document.getElementById("demoAutoEqInput").value,
      };
    })()`);
    assert.equal(reloadResult.persistedAutoEqUrl, autoEqUrl);
    assert.equal(reloadResult.listed.hasWorkspace, true);
    assert.ok(
      reloadResult.listed.presets.some((p) =>
        p.displayName.includes("Test Cans 440"),
      ),
      "IndexedDB/localStorage preset library must survive page reload",
    );
    await waitFor("URL source load after reload", async () => {
      return cdp.evaluate(`(() => {
        const fab = document.querySelector("#settingsFab:not([disabled])");
        if (!fab) return null;
        return document.querySelector(".js-audioMeta-sample_rate .audioMeta__value")?.textContent?.trim();
      })()`);
    });

    await cdp.evaluate(`(() => {
      document.querySelector("#root").scrollIntoView({ block: "center", behavior: "instant" });
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "e", bubbles: true }));
    })()`);
    await waitFor("recoverable AutoEq proxy error", () => cdp.evaluate(`
      (() => {
        const dialog = document.querySelector(".curveCorrectionOverlay__dialog");
        const status = document.querySelector(".js-cc-status");
        return getComputedStyle(dialog).opacity === "1" &&
          status.textContent.includes("Configure an AutoEq proxy URL if CORS is blocked.");
      })()
    `));
    await cdp.evaluate(`(() => {
      document.querySelector(".curveCorrectionOverlay__dialog").scrollIntoView({ block: "center", behavior: "instant" });
      document.querySelector(".js-cc-close").focus({ preventScroll: true });
    })()`);
    for (const type of ["keyDown", "keyUp"]) {
      await cdp.send("Input.dispatchKeyEvent", {
        type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9,
      });
    }
    const eqError = await cdp.evaluate(`(() => {
      const status = document.querySelector(".js-cc-status");
      const { left, right, top, bottom } = status.getBoundingClientRect();
      return {
        text: status.textContent, focused: document.activeElement === status,
        visible: top >= 0 && bottom <= innerHeight &&
          status === document.elementFromPoint((left + right) / 2, (top + bottom) / 2),
        width: status.clientWidth, scrollWidth: status.scrollWidth,
        height: status.clientHeight, scrollHeight: status.scrollHeight,
      };
    })()`);

    const windowErrors = await cdp.evaluate(`window.__demoErrors || []`);
    assert.deepEqual(windowErrors, [], "Demo page reported runtime errors");
    assert.deepEqual(pageErrors, [], "Chrome reported uncaught exceptions");

    for (const { width, height, hitsCanvas, hitLabel, controlsAbovePlot, filter } of eqEdits) {
      const size = `${width}×${height}`;
      assert.ok(
        hitsCanvas,
        `${size}: 105 Hz handle hits ${hitLabel || "another element"} instead of the canvas`,
      );
      if (height === 240) {
        assert.ok(controlsAbovePlot, `${size}: toolbar controls must be reachable above the canvas`);
      }
      assert.ok(
        filter?.frequency > 105 && filter.gainDb < 3.5,
        `${size}: drag must edit the filter`,
      );
      assert.equal(filter.q, 0.77, `${size}: wheel must edit Q`);
    }
    assert.ok(eqError.visible, "AutoEq recovery text must be visible and selectable at 460×550");
    assert.equal(eqError.scrollWidth, eqError.width, "AutoEq recovery text must not be horizontally clipped");
    assert.equal(eqError.scrollHeight, eqError.height, "AutoEq recovery text must not be vertically clipped");
    assert.ok(eqError.focused, "AutoEq recovery text must be reachable by keyboard");

    console.log(
      JSON.stringify(
        {
          ok: true,
          stftResult,
          liveResult,
          loudnessResult,
          exportResult,
          autoEqApplied,
          eqEdits,
          eqError,
          autoEqHits,
          persistedCheck,
          reloadPresetCount: reloadResult.listed.presets.length,
        },
        null,
        2,
      ),
    );
  } finally {
    cdp.close();
  }
} catch (error) {
  console.error("Chrome output:", chromeOutput);
  throw error;
} finally {
  if (chrome?.pid && chrome.exitCode === null && chrome.signalCode === null) {
    const exited = new Promise((resolve) => {
      chrome.once("close", resolve);
      chrome.once("exit", resolve);
    });
    chrome.kill("SIGKILL");
    await Promise.race([exited, delay(5000)]);
  }
  await fs.rm(userDataDir, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 50,
  });
  staticServer.close();
  autoEqServer.close();
}
