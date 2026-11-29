import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const { scripts } = JSON.parse(
  fs.readFileSync(path.join(root, "package.json"), "utf8"),
);
const prettier = path.join(root, "node_modules/prettier/bin/prettier.cjs");

function targetFor(name, mode) {
  const invocation = scripts[name];
  const match = invocation?.match(
    new RegExp(`^prettier ${mode} ("[^"]+"|\\S+)(?: \\|\\| .*)?$`),
  );
  assert.ok(match, `Expected a single Prettier target in ${name}`);
  return match[1].replace(/^"|"$/g, "");
}

function runPrettier(cwd, mode, target) {
  const { status, stdout, stderr, error } = spawnSync(
    process.execPath,
    [prettier, mode, target],
    { cwd, encoding: "utf8" },
  );
  if (error) {
    throw error;
  }
  return { status, output: stdout + stderr };
}

test("format and format-check cover the same target", () => {
  assert.equal(
    targetFor("format-check", "--check"),
    targetFor("format", "--write"),
  );
});

test("Prettier checks and fixes CSS, JavaScript and TypeScript in the source tree", () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ear-format-scope-"));
  const probes = [
    ["src/webview/styles/probe.css", ".probe{color:red}\n"],
    ["src/__mocks__/probe.js", "export const probe = {a:1}\n"],
    ["src/probe.ts", "export const probe:number=1\n"],
  ];
  const outsideScope = path.join(cwd, "scripts/probe.css");
  const outsideSource = ".probe{color:red}\n";
  try {
    for (const config of [".prettierrc", ".prettierignore"]) {
      fs.copyFileSync(path.join(root, config), path.join(cwd, config));
    }
    for (const [file, drift] of probes) {
      const absolute = path.join(cwd, file);
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, drift);
    }
    fs.mkdirSync(path.dirname(outsideScope));
    fs.writeFileSync(outsideScope, outsideSource);

    const checkTarget = targetFor("format-check", "--check");
    const before = runPrettier(cwd, "--check", checkTarget);
    assert.equal(before.status, 1, before.output);
    for (const [file] of probes) {
      assert.ok(before.output.includes(file), `${file} must be checked`);
    }

    const afterWrite = runPrettier(
      cwd,
      "--write",
      targetFor("format", "--write"),
    );
    assert.equal(afterWrite.status, 0, afterWrite.output);
    const after = runPrettier(cwd, "--check", checkTarget);
    assert.equal(after.status, 0, after.output);
    assert.equal(fs.readFileSync(outsideScope, "utf8"), outsideSource);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
