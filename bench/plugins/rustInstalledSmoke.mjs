/**
 * Isolated installed-VSIX end-to-end Rust verification harness.
 *
 * Launches VS Code from a clean /tmp workDir with EAR_ENGINE_BIN unset so the
 * extension MUST discover and spawn its own packaged dist/bin/ear-engine binary,
 * then verifies Settings overlay, Loudness/F0/Onset analysis, and drag-zoom +
 * post-zoom hover behavior.
 */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import CDP from "./cdp.mjs";
import { editorIsolationPaths, editorRuntimeRoot } from "./editorRuntime.mjs";

const exec = promisify(execFile);
const [, , vsixArg, workDirArg] = process.argv;
if (!vsixArg) {
  throw Error(
    "Usage: node bench/plugins/rustInstalledSmoke.mjs <vsixPath> [workDir]",
  );
}

const sourceVsix = path.resolve(vsixArg);
const binary =
  process.env.VSCODE_EXECUTABLE ??
  (process.platform === "darwin"
    ? "/Applications/Visual Studio Code.app/Contents/MacOS/Code"
    : "code");
const cli =
  process.env.VSCODE_CLI ??
  (process.platform === "darwin"
    ? path.resolve(path.dirname(binary), "../Resources/app/bin/code")
    : "code");

const createdWorkDir = !workDirArg;
const workDir = workDirArg
  ? path.resolve(workDirArg)
  : await fs.mkdtemp(path.join(editorRuntimeRoot(), "ear-rust-smoke-work-"));
await fs.mkdir(workDir, { recursive: true });

const isolatedVsix = path.join(workDir, path.basename(sourceVsix));
if (sourceVsix !== isolatedVsix) {
  await fs.copyFile(sourceVsix, isolatedVsix);
}

const runtime = await fs.mkdtemp(
  path.join(editorRuntimeRoot(), "ear-rust-smoke-rt-"),
);
const { profile, extensions, args: isolation } = editorIsolationPaths(runtime);
const fixture = path.join(workDir, "smoke-3s-stereo.wav");
const sampleRate = 48000;
const channels = 2;
const durationSec = 3;
const frames = sampleRate * durationSec;

function buildSanitizedEnv() {
  const env = { ...process.env };
  delete env.EAR_ENGINE_BIN;
  delete env.EAR_ENGINE_DISABLE;
  delete env.EAR_ENGINE_STAGE_BIN;
  delete env.EAR_ENGINE_PATH;
  return env;
}

/** Generate a 3-second stereo PCM16 WAV with pitched harmonics & level envelope. */
function makeStereoFixtureWav() {
  const dataBytes = frames * channels * 2;
  const wav = Buffer.alloc(44 + dataBytes);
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
  wav.writeUInt32LE(dataBytes, 40);

  let offset = 44;
  for (let i = 0; i < frames; i++) {
    const t = i / sampleRate;
    const f0 = t < 1.0 ? 220 : t < 2.0 ? 440 : 330;
    const notePhase = t % 0.5;
    const attack = Math.min(1, notePhase / 0.02);
    const decay = Math.exp(-notePhase * 2.2);
    const macroGain = t < 1.5 ? 0.55 : 0.28;
    const env = macroGain * attack * (0.35 + 0.65 * decay);

    const tone =
      0.65 * Math.sin(2 * Math.PI * f0 * t) +
      0.25 * Math.sin(2 * Math.PI * f0 * 2 * t) +
      0.1 * Math.sin(2 * Math.PI * f0 * 3 * t);
    const left = Math.max(-1, Math.min(1, env * tone));
    const right = Math.max(
      -1,
      Math.min(1, env * (tone * 0.92 + 0.08 * Math.sin(2 * Math.PI * f0 * t + 0.4))),
    );
    wav.writeInt16LE(Math.round(left * 32767), offset);
    wav.writeInt16LE(Math.round(right * 32767), offset + 2);
    offset += 4;
  }
  return wav;
}

async function waitFor(label, operation, timeout = 30000) {
  const deadline = Date.now() + timeout;
  let error;
  do {
    try {
      const result = await operation();
      if (result) {
        return result;
      }
    } catch (caught) {
      error = caught;
    }
    await delay(120);
  } while (Date.now() < deadline);
  throw Error(`Timed out waiting for ${label}`, { cause: error });
}

async function findInstalledEngineBinary(extensionsDir) {
  const entries = await fs.readdir(extensionsDir, { withFileTypes: true });
  const extDir = entries.find(
    (entry) =>
      entry.isDirectory() &&
      entry.name.toLowerCase().includes("ear-audio-preview"),
  );
  if (!extDir) {
    return null;
  }
  const binName = process.platform === "win32" ? "ear-engine.exe" : "ear-engine";
  const installedRoot = path.join(extensionsDir, extDir.name);
  const engineBinPath = path.join(installedRoot, "dist", "bin", binName);
  const stats = await fs.stat(engineBinPath);
  assert.ok(stats.isFile() && stats.size > 0, `Invalid engine binary at ${engineBinPath}`);
  if (process.platform !== "win32") {
    await fs.access(engineBinPath, fsConstants.X_OK);
  }
  return {
    installedRoot,
    rawEngineBinPath: engineBinPath,
    engineBinPath: await fs.realpath(engineBinPath),
    sizeBytes: stats.size,
  };
}

async function findRunningEngineProcesses(expectedBinPaths) {
  const candidates = Array.from(
    new Set(
      (Array.isArray(expectedBinPaths) ? expectedBinPaths : [expectedBinPaths])
        .filter(Boolean),
    ),
  );
  if (process.platform === "win32") {
    const { stdout } = await exec("powershell.exe", [
      "-NoProfile",
      "-Command",
      "Get-CimInstance Win32_Process -Filter \"Name='ear-engine.exe'\" | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress",
    ]);
    const trimmed = stdout.trim();
    if (!trimmed) {
      return [];
    }
    const parsed = JSON.parse(trimmed);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const targetLowers = candidates.map((p) => p.toLowerCase());
    return list
      .filter((proc) => {
        const hay = String(proc.ExecutablePath || proc.CommandLine || "").toLowerCase();
        return targetLowers.some((targetLower) => hay.includes(targetLower));
      })
      .map((proc) => ({
        pid: Number(proc.ProcessId),
        command: String(proc.ExecutablePath || proc.CommandLine || ""),
      }));
  }

  const { stdout } = await exec("ps", ["-axo", "pid=,ppid=,command="]);
  const matches = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.includes("ear-engine")) {
      continue;
    }
    const parts = trimmed.match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!parts) {
      continue;
    }
    const pid = Number(parts[1]);
    const ppid = Number(parts[2]);
    const command = parts[3].trim();
    if (candidates.some((candidate) => command.includes(candidate))) {
      matches.push({ pid, ppid, command });
    }
  }
  return matches;
}

function parseFiniteMetric(text) {
  if (typeof text !== "string") {
    return NaN;
  }
  const match = text.match(/[-+]?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : NaN;
}

function parseReadoutSeconds(text) {
  if (typeof text !== "string") {
    return NaN;
  }
  const secMatch = text.match(/^(\d+(?:\.\d+)?)\s*s\b/);
  if (secMatch) {
    return Number(secMatch[1]);
  }
  const minMatch = text.match(/^(\d+):(\d+(?:\.\d+)?)\b/);
  if (minMatch) {
    return Number(minMatch[1]) * 60 + Number(minMatch[2]);
  }
  return NaN;
}

const env = buildSanitizedEnv();
const results = {
  vsix: sourceVsix,
  isolatedVsix,
  workDir,
  envSanitized: !("EAR_ENGINE_BIN" in env) && !("EAR_ENGINE_DISABLE" in env),
};
const clients = [];
let log;
let editor;
let stopped;

try {
  await fs.mkdir(path.join(profile, "User"), { recursive: true });
  await fs.writeFile(
    path.join(profile, "User", "settings.json"),
    JSON.stringify({
      "workbench.startupEditor": "none",
      "window.restoreWindows": "none",
      "extensions.autoUpdate": "off",
      "extensions.autoCheckUpdates": false,
      "telemetry.telemetryLevel": "off",
      "update.mode": "none",
      "security.workspace.trust.enabled": false,
      "workbench.editorAssociations": {
        "*.wav": "earAudioPreview.audioPreview",
      },
    }),
  );
  await fs.writeFile(fixture, makeStereoFixtureWav());

  const install = await exec(
    cli,
    [...isolation, "--install-extension", isolatedVsix],
    {
      cwd: workDir,
      env,
      timeout: 60000,
    },
  );
  await fs.writeFile(
    path.join(workDir, "install.log"),
    install.stdout + install.stderr,
  );

  const installedEngine = await findInstalledEngineBinary(extensions);
  assert.ok(
    installedEngine,
    `Installed extension under ${extensions} is missing dist/bin/ear-engine`,
  );
  results.installedEngine = installedEngine;

  log = await fs.open(path.join(workDir, "editor.log"), "w");
  editor = spawn(
    binary,
    [
      ...isolation,
      "--remote-debugging-address=127.0.0.1",
      "--remote-debugging-port=0",
      "--skip-welcome",
      "--skip-release-notes",
      "--mute-audio",
      "--new-window",
    ],
    {
      cwd: workDir,
      env,
      stdio: ["ignore", log.fd, log.fd],
    },
  );
  stopped = once(editor, "exit");

  const port = await Promise.race([
    waitFor("isolated VS Code DevTools port", async () => {
      const activePort = await fs.readFile(
        path.join(profile, "DevToolsActivePort"),
        "utf8",
      );
      return Number(activePort.split("\n")[0]);
    }),
    stopped.then(() => {
      throw Error("Isolated VS Code exited before DevTools was ready");
    }),
  ]);

  const targets = () =>
    fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(2000),
    }).then((response) => response.json());

  const main = await waitFor("VS Code workbench", async () =>
    (await targets()).find(
      (target) =>
        target.type === "page" && target.url.startsWith("vscode-file:"),
    ),
  );
  const outer = await CDP.connect(main.webSocketDebuggerUrl);
  clients.push(outer);
  await waitFor("VS Code workbench UI", () =>
    outer.evaluate("!!document.querySelector('.monaco-workbench')"),
  );

  await exec(cli, [...isolation, "--reuse-window", fixture], {
    cwd: workDir,
    env,
    timeout: 30000,
  });

  const target = await waitFor("EAR webview", async () =>
    (await targets()).find(
      (candidate) =>
        candidate.type === "iframe" &&
        candidate.url.toLowerCase().includes("ear-audio-preview"),
    ),
  );
  const webview = await CDP.connect(target.webSocketDebuggerUrl);
  clients.push(webview);
  await webview.send("Runtime.enable");

  const context = await waitFor("decoded fixture", async () => {
    const events = webview.events.filter(
      (entry) =>
        entry.method === "Runtime.executionContextCreated" &&
        entry.params.context.auxData?.isDefault,
    );
    for (const {
      params: { context },
    } of events) {
      const ready = await webview
        .evaluate(
          "document.title === 'EAR Audio Preview' && !!document.querySelector('#settingsFab:not([disabled])')",
          context.id,
        )
        .catch(() => false);
      if (ready) {
        return context.id;
      }
    }
  });

  const evaluate = (code) => webview.evaluate(code, context);
  await evaluate("document.querySelector('.js-tourSkip')?.click()");

  // 1. Verify live ear-engine child process is spawned from the installed VSIX path.
  const spawnedEngineProcs = await waitFor(
    `live ear-engine process from ${installedEngine.engineBinPath}`,
    async () => {
      const procs = await findRunningEngineProcesses([
        installedEngine.rawEngineBinPath,
        installedEngine.engineBinPath,
      ]);
      return procs.length > 0 ? procs : null;
    },
    30000,
  );
  results.runningEngineProcesses = spawnedEngineProcs;

  // 2. Open Settings overlay on STFT pane and assert Rust Native badge + absence of legacy Ooura/Essentia FFT buttons.
  await evaluate("document.querySelector('#tabStft')?.click()");
  await evaluate("document.querySelector('.js-openSettings').click()");
  await waitFor("open Settings overlay", () =>
    evaluate(
      "(() => { const el = document.querySelector('#settingsOverlay'); return !!el && !el.hidden && !!el.querySelector('#settingTab'); })()",
    ),
  );
  const settingsInspection = await evaluate(`(() => {
    const overlay = document.querySelector('#settingsOverlay');
    const text = (overlay?.textContent || '').replace(/\\s+/g, ' ').trim();
    const buttons = Array.from(overlay?.querySelectorAll('button') || []).map(
      (btn) => (btn.textContent || '').trim()
    );
    const hasLegacyFftSeg = !!overlay?.querySelector('.js-seg-fftBackend');
    const legacyBackendButtons = buttons.filter((label) =>
      /^(?:Ooura|Essentia)$/i.test(label)
    );
    return {
      hasRustNativeBadge: /\\bRust Native\\b/i.test(text),
      hasLegacyFftSeg,
      legacyBackendButtons,
      sampleText: text.slice(0, 400),
    };
  })()`);
  results.settings = settingsInspection;

  await evaluate("document.querySelector('.js-settingsClose')?.click()");
  await waitFor("closed Settings overlay", () =>
    evaluate("!!document.querySelector('#settingsOverlay')?.hidden"),
  );

  // 3. Switch to Loudness tab (#tabLoudness) and verify finite metrics & F0/Onset canvases.
  await evaluate("document.querySelector('#tabLoudness').click()");
  const loudnessState = await waitFor(
    "completed Loudness + F0/Onset analysis",
    async () => {
      const snap = await evaluate(`(() => {
        const statusEl = document.querySelector('.js-loudnessStatus');
        const statusText = (statusEl?.textContent || '').trim();
        const lufsI = (document.querySelector('.js-lufsI')?.textContent || '').trim();
        const lra = (document.querySelector('.js-lra')?.textContent || '').trim();
        const maxTp = (document.querySelector('.js-maxTp')?.textContent || '').trim();
        const f0Canvas = document.querySelector('.js-f0CanvasWrap canvas');
        const onsetCanvas = document.querySelector('.js-onsetCanvasWrap canvas');
        const f0Placeholder = document.querySelector('.js-f0Placeholder');
        const onsetPlaceholder = document.querySelector('.js-onsetPlaceholder');
        return {
          statusText,
          lufsI,
          lra,
          maxTp,
          f0CanvasSize: f0Canvas ? { width: f0Canvas.width, height: f0Canvas.height } : null,
          onsetCanvasSize: onsetCanvas ? { width: onsetCanvas.width, height: onsetCanvas.height } : null,
          f0HiddenPlaceholder: f0Placeholder ? f0Placeholder.classList.contains('hidden') : false,
          onsetHiddenPlaceholder: onsetPlaceholder ? onsetPlaceholder.classList.contains('hidden') : false,
        };
      })()`);
      if (/Could not analyze loudness/i.test(snap.statusText)) {
        return snap;
      }
      if (/Analyzing loudness/i.test(snap.statusText)) {
        return null;
      }
      const lufsNum = parseFiniteMetric(snap.lufsI);
      const lraNum = parseFiniteMetric(snap.lra);
      const tpNum = parseFiniteMetric(snap.maxTp);
      if (
        Number.isFinite(lufsNum) &&
        Number.isFinite(lraNum) &&
        Number.isFinite(tpNum) &&
        snap.f0CanvasSize?.width > 0 &&
        snap.onsetCanvasSize?.width > 0
      ) {
        return snap;
      }
      return null;
    },
    30000,
  );
  results.loudness = {
    ...loudnessState,
    parsed: {
      lufsI: parseFiniteMetric(loudnessState.lufsI),
      lra: parseFiniteMetric(loudnessState.lra),
      maxTp: parseFiniteMetric(loudnessState.maxTp),
    },
  };

  // 4. Test Loudness timeline drag-zoom + post-zoom hover.
  const zoomHover = await evaluate(`(async () => {
    const strips = document.querySelector('.loudnessComponent__strips');
    const selection = document.querySelector('.loudnessComponent__selection');
    const hoverLine = document.querySelector('.loudnessComponent__hoverLine');
    const hoverReadout = document.querySelector('.loudnessComponent__hoverReadout');
    if (!strips || !selection || !hoverLine || !hoverReadout) {
      return { missingDom: true };
    }
    const rect = strips.getBoundingClientRect();
    const x0 = rect.left + rect.width * 0.25;
    const x1 = rect.left + rect.width * 0.65;
    const y = rect.top + rect.height * 0.5;

    strips.dispatchEvent(new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: 1,
      clientX: x0,
      clientY: y,
    }));
    strips.dispatchEvent(new MouseEvent('mousemove', {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: 1,
      clientX: x1,
      clientY: y,
    }));

    const duringDrag = {
      selectionDisplay: getComputedStyle(selection).display,
      selectionStyleDisplay: selection.style.display,
      selectionWidth: selection.getBoundingClientRect().width,
      hoverLineDisplay: getComputedStyle(hoverLine).display,
      hoverLineStyleDisplay: hoverLine.style.display,
    };

    strips.dispatchEvent(new MouseEvent('mouseup', {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: 0,
      clientX: x1,
      clientY: y,
    }));

    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    const hoverX = rect.left + rect.width * 0.5;
    strips.dispatchEvent(new MouseEvent('mousemove', {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: 0,
      clientX: hoverX,
      clientY: y,
    }));

    const afterZoom = {
      hoverLineDisplay: getComputedStyle(hoverLine).display,
      hoverLineStyleDisplay: hoverLine.style.display,
      hoverReadoutVisibility: getComputedStyle(hoverReadout).visibility,
      hoverReadoutStyleVisibility: hoverReadout.style.visibility,
      hoverReadoutText: (hoverReadout.textContent || '').trim(),
    };

    return {
      stripsRect: { width: rect.width, height: rect.height },
      duringDrag,
      afterZoom,
    };
  })()`);

  const zoomedTimestampSec = parseReadoutSeconds(
    zoomHover?.afterZoom?.hoverReadoutText,
  );
  results.zoomHover = {
    ...zoomHover,
    zoomedTimestampSec,
  };

  results.checks = {
    installedBinaryExists: Boolean(installedEngine?.engineBinPath),
    liveEngineFromInstalledPath: spawnedEngineProcs.length > 0,
    settingsShowsRustNative: Boolean(settingsInspection.hasRustNativeBadge),
    legacyFftButtonsRemoved:
      !settingsInspection.hasLegacyFftSeg &&
      settingsInspection.legacyBackendButtons.length === 0,
    noLoudnessError: !/Could not analyze loudness/i.test(
      loudnessState.statusText,
    ),
    finiteLufsI: Number.isFinite(results.loudness.parsed.lufsI),
    finiteLra: Number.isFinite(results.loudness.parsed.lra),
    finiteTruePeak: Number.isFinite(results.loudness.parsed.maxTp),
    f0AndOnsetRendered:
      (loudnessState.f0CanvasSize?.width ?? 0) > 0 &&
      (loudnessState.f0CanvasSize?.height ?? 0) > 0 &&
      (loudnessState.onsetCanvasSize?.width ?? 0) > 0 &&
      (loudnessState.onsetCanvasSize?.height ?? 0) > 0 &&
      loudnessState.f0HiddenPlaceholder &&
      loudnessState.onsetHiddenPlaceholder,
    dragSelectionVisible:
      zoomHover?.duringDrag?.selectionStyleDisplay === "block" &&
      (zoomHover?.duringDrag?.selectionWidth ?? 0) > 0,
    dragHoverLineVisible:
      zoomHover?.duringDrag?.hoverLineStyleDisplay === "block",
    postZoomHoverLineVisible:
      zoomHover?.afterZoom?.hoverLineStyleDisplay === "block",
    postZoomHoverReadoutVisible:
      zoomHover?.afterZoom?.hoverReadoutStyleVisibility === "visible" &&
      Number.isFinite(zoomedTimestampSec) &&
      zoomedTimestampSec > 0 &&
      zoomedTimestampSec < durationSec,
  };

  const failedChecks = Object.entries(results.checks).filter(
    ([, passed]) => !passed,
  );
  assert.deepEqual(
    failedChecks,
    [],
    `Failed smoke checks: ${failedChecks.map(([k]) => k).join(", ")}`,
  );
} catch (error) {
  results.failure = String(error);
  throw error;
} finally {
  for (const client of clients) {
    client.close();
  }
  if (editor?.pid) {
    const exited = stopped.catch(() => {});
    editor.kill();
    await Promise.race([exited, delay(3000, null, { ref: false })]);
    if (editor.exitCode === null && editor.signalCode === null) {
      editor.kill("SIGKILL");
      await exited;
    }
  }
  await log?.close();
  await fs.rm(runtime, { recursive: true, force: true });
  await fs.writeFile(
    path.join(workDir, "result.json"),
    JSON.stringify(results, null, 2) + "\n",
  );
  console.log(JSON.stringify(results, null, 2));
  if (createdWorkDir && !results.failure) {
    // Keep result.json only when caller supplied workDir; clean temp workDir on success.
    await fs.rm(workDir, { recursive: true, force: true });
  }
}
