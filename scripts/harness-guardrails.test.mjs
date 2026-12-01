import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
import {
  EDITOR_SOCKET_PATH_LIMIT,
  editorIsolationPaths,
  editorRuntimeRoot,
} from "../bench/plugins/editorRuntime.mjs";
import {
  MONITOR_HARNESS_IMPORTS,
  monitorHarnessAliases,
} from "../bench/monitorHarnessResolve.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

test("editor runtime paths stay inside the platform socket limit", () => {
  const runtime = path.join(editorRuntimeRoot("darwin"), "ear-vsix-abcdef");
  const isolation = editorIsolationPaths(runtime);
  assert.ok(isolation.socket.length <= EDITOR_SOCKET_PATH_LIMIT);
  assert.deepEqual(isolation.args, [
    `--user-data-dir=${isolation.profile}`,
    `--extensions-dir=${isolation.extensions}`,
  ]);

  const linux = editorIsolationPaths(
    path.join(editorRuntimeRoot("linux"), "ear-vsix-abcdef"),
  );
  assert.equal(path.dirname(path.dirname(linux.profile)), editorRuntimeRoot("linux"));
  assert.ok(linux.socket.length <= EDITOR_SOCKET_PATH_LIMIT);
});

test("a deep output directory is rejected before VS Code is launched", () => {
  const deep = path.join(
    "/Users/example/a".repeat(8),
    "installed-export-abcdef",
    "run",
  );
  assert.throws(
    () => editorIsolationPaths(deep),
    /editor socket path is \d+ characters/,
  );
});

test("monitor harness aliases match the real TypeScript imports exactly", () => {
  const entry = fs.readFileSync(
    path.join(root, "bench/monitorStartupValidationEntry.ts"),
    "utf8",
  );
  for (const request of MONITOR_HARNESS_IMPORTS) {
    assert.match(entry, new RegExp(`from \"${request.replaceAll("/", "\\/")}\"`));
  }
  const aliases = monitorHarnessAliases({
    serviceRoot: "/snapshot/src/webview/services",
    playerSource: "/tmp/player-under-test.ts",
  });
  assert.deepEqual(Object.keys(aliases).sort(), [
    "../src/webview/services/analyzeSettingsService$",
    "../src/webview/services/playerService$",
    "../src/webview/services/playerSettingsService$",
  ]);
  assert.equal(aliases["../src/webview/services/playerService$"], "/tmp/player-under-test.ts");
  assert.equal(
    aliases["../src/webview/services/playerService.ts$"],
    undefined,
    "a prefix alias would retarget files that only share the service name",
  );
});

test("webpack config builds browser stftWorker and excludes essentia.js from webExtension", () => {
  const configs = require(path.join(root, "webpack.config.js"));
  const webviewConfig = configs.find(
    (config) => config.target === "web",
  );
  const webExtensionConfig = configs.find(
    (config) => config.target === "webworker",
  );
  assert.ok(webviewConfig, "missing webview webpack config");
  assert.ok(webExtensionConfig, "missing webExtension webpack config");
  assert.equal(
    webviewConfig.entry.stftWorker,
    "./src/webview/services/stftWorker.ts",
  );
  assert.equal(
    webExtensionConfig.resolve.alias["essentia.js$"],
    false,
    "webExtensionConfig must stub essentia.js$ to false instead of bundling Node WASM",
  );
});

test("built stftWorker.js and web/extension.js uphold CSP and size guardrails when present", () => {
  const stftWorkerPath = path.join(root, "dist/stftWorker.js");
  if (fs.existsSync(stftWorkerPath)) {
    const stat = fs.statSync(stftWorkerPath);
    const code = fs.readFileSync(stftWorkerPath, "utf8");
    assert.ok(
      !/new Function|new_\(Function/.test(code),
      "dist/stftWorker.js must not contain dynamic code generation",
    );
    const isDevBuild =
      /\/\/# sourceMappingURL=/.test(code) &&
      fs.existsSync(path.join(root, "dist/stftWorker.js.map"));
    const limitBytes = isDevBuild ? 1024 * 1024 : 512 * 1024;
    assert.ok(
      stat.size > 0 && stat.size < limitBytes,
      `dist/stftWorker.js size ${stat.size} must be < ${limitBytes}`,
    );
  }

  const webExtensionPath = path.join(root, "dist/web/extension.js");
  if (fs.existsSync(webExtensionPath)) {
    const stat = fs.statSync(webExtensionPath);
    const code = fs.readFileSync(webExtensionPath, "utf8");
    assert.ok(
      stat.size > 0 && stat.size < 512 * 1024,
      `dist/web/extension.js size ${stat.size} must be < 512 KiB`,
    );
    assert.ok(
      !code.includes("essentia-wasm.umd") &&
        !code.includes("essentia.js-core.umd") &&
        !code.includes("__embind_register_class") &&
        !code.includes("EssentiaJS"),
      "dist/web/extension.js must exclude the Essentia Node/WASM runtime",
    );
  }
});
