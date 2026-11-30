import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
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
