/** Installed VSIX regression for WAV frame preservation and host-confirmed status. */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import CDP from "./cdp.mjs";

const exec = promisify(execFile);
const [, , vsixArg, outputArg] = process.argv;
if (!vsixArg || !outputArg) {
  throw Error(
    "Usage: node bench/plugins/exportSmoke.mjs <VSIX> <output-directory>",
  );
}

const vsix = path.resolve(vsixArg);
const binary =
  process.env.VSCODE_EXECUTABLE ??
  "/Applications/Visual Studio Code.app/Contents/MacOS/Code";
const cli =
  process.env.VSCODE_CLI ??
  (process.platform === "darwin"
    ? path.resolve(path.dirname(binary), "../Resources/app/bin/code")
    : "code");
const output = path.resolve(outputArg);
await fs.mkdir(output, { recursive: true });
const run = await fs.mkdtemp(path.join(output, "installed-export-"));
// VS Code's main IPC socket has a short path limit on macOS.
const runtime = await fs.mkdtemp(
  path.join(process.platform === "darwin" ? "/tmp" : os.tmpdir(), "ear-vsix-"),
);
const profile = path.join(runtime, "user");
const extensions = path.join(runtime, "extensions");
const isolation = [
  `--user-data-dir=${profile}`,
  `--extensions-dir=${extensions}`,
];
const fixture = path.join(run, "source-44109.wav");
const exported = path.join(run, "source-export.wav");
const rejected = path.join(run, "no-workspace-export.wav");
const channels = 4;
const sampleRate = 44100;
const frames = 44109;
const lastFrame = [4096, -8192, 12288, -16384];

function makeFixture() {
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
  lastFrame.forEach((value, channel) => {
    wav.writeInt16LE(value, wav.length - (channels - channel) * 2);
  });
  return wav;
}

function readPcm16(wav) {
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  const chunks = new Map();
  for (let offset = 12; offset + 8 <= wav.length; ) {
    const size = wav.readUInt32LE(offset + 4);
    assert.ok(
      offset + 8 + size <= wav.length,
      "WAV chunk must not be truncated",
    );
    chunks.set(
      wav.toString("ascii", offset, offset + 4),
      wav.subarray(offset + 8, offset + 8 + size),
    );
    offset += 8 + size + (size % 2);
  }
  const fmt = chunks.get("fmt ");
  const pcm = chunks.get("data");
  assert.ok(fmt && pcm, "WAV must contain fmt and data chunks");
  assert.equal(fmt.readUInt16LE(0), 1, "WAV is integer PCM");
  assert.equal(fmt.readUInt16LE(14), 16, "WAV is 16-bit");
  const channelCount = fmt.readUInt16LE(2);
  return {
    channels: channelCount,
    sampleRate: fmt.readUInt32LE(4),
    frames: pcm.length / channelCount / 2,
    lastFrame: Array.from({ length: channelCount }, (_, channel) =>
      pcm.readInt16LE(pcm.length - (channelCount - channel) * 2),
    ),
  };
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
    await delay(100);
  } while (Date.now() < deadline);
  throw Error(`Timed out waiting for ${label}`, { cause: error });
}

const results = { vsix, run };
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
  await fs.writeFile(fixture, makeFixture());
  const install = await exec(cli, [...isolation, "--install-extension", vsix], {
    timeout: 60000,
  });
  await fs.writeFile(
    path.join(run, "install.log"),
    install.stdout + install.stderr,
  );
  log = await fs.open(path.join(run, "editor.log"), "w");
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
    { stdio: ["ignore", log.fd, log.fd] },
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
  const click = (selector) =>
    evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const setName = (name) =>
    evaluate(
      `document.querySelector('.js-editExport-filename').value = ${JSON.stringify(name)}`,
    );
  const status = () =>
    evaluate(
      "document.querySelector('.js-editExport-status').textContent.trim()",
    );
  await evaluate("document.querySelector('.js-tourSkip')?.click()");
  await click("#tabEdit");
  await click(".js-editExport-selectAll");
  await setName(path.basename(exported, ".wav"));
  await click(".js-editExport-export");
  results.export = {
    status: await waitFor("successful export status", async () => {
      const value = await status();
      return /^Exported\b/i.test(value) && value;
    }),
    pcm: readPcm16(
      await waitFor("WAV written to disk", () => fs.readFile(exported)),
    ),
  };

  await click('.js-editExport-destinations [data-value="workspace_root"]');
  await setName(path.basename(rejected, ".wav"));
  await click(".js-editExport-export");
  results.workspaceError = await waitFor(
    "missing workspace outcome",
    async () => {
      const value = await status();
      // Recognize the old failure signature too, so the baseline records both regressions.
      if (/^Exported\b/i.test(value)) {
        const notified = await outer.evaluate(
          "document.body.textContent.includes('No workspace folder available for export.')",
        );
        return notified && value;
      }
      return (
        /no workspace|workspace (?:root|folder).*?(?:unavailable|required)/i.test(
          value,
        ) && value
      );
    },
  );
  results.rejectedFileExists = await fs.stat(rejected).then(
    () => true,
    (error) => {
      if (error.code !== "ENOENT") {
        throw error;
      }
      return false;
    },
  );
  results.checks = {
    sourceFormat:
      results.export.pcm.channels === channels &&
      results.export.pcm.sampleRate === sampleRate,
    frameCount: results.export.pcm.frames === frames,
    // PCM16 decoding/encoding can round a positive source value down by one LSB.
    tailOrderAndValues: results.export.pcm.lastFrame.every(
      (sample, channel) => Math.abs(sample - lastFrame[channel]) <= 1,
    ),
    hostFailureShown: !/^Exported\b/i.test(results.workspaceError),
    noRejectedFile: !results.rejectedFileExists,
  };
  assert.deepEqual(
    Object.entries(results.checks).filter(([, passed]) => !passed),
    [],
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
    path.join(run, "result.json"),
    JSON.stringify(results, null, 2) + "\n",
  );
  console.log(JSON.stringify(results, null, 2));
}
