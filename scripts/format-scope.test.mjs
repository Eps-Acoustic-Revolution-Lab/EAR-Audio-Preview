import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const prettier = path.join(root, "node_modules/prettier/bin/prettier.cjs");

/** Compare the check and write scripts so the two can never drift apart again. */
function formatScope() {
  const check = pkg.scripts["format-check"];
  const write = pkg.scripts.format;
  assert.ok(check, "package.json must define a format-check script");
  assert.ok(write, "package.json must define a format script");
  const targetOf = (script) => {
    const match = script.match(/prettier\s+--(?:check|write)\s+("[^"]+"|\S+)/);
    assert.ok(match, `Unreadable Prettier invocation: ${script}`);
    return match[1].replace(/^"|"$/g, "");
  };
  return { check, write, checkTarget: targetOf(check), writeTarget: targetOf(write) };
}

function runPrettier(mode, target) {
  try {
    const output = execFileSync(process.execPath, [prettier, mode, target], {
      cwd: root,
      stdio: "pipe",
      encoding: "utf8",
    });
    return { ok: true, output };
  } catch (error) {
    return { ok: false, output: `${error.stdout ?? ""}${error.stderr ?? ""}` };
  }
}

/**
 * Write a fixture, run the real command, remove it. Returns the Prettier result.
 * The fixture briefly lives inside the checked tree, so callers run in one file
 * with `concurrency: 1`; a concurrent `format-check` would see the drift.
 */
function withFixture(file, contents, run) {
  const absolute = path.join(root, file);
  fs.writeFileSync(absolute, contents);
  try {
    return run();
  } finally {
    fs.rmSync(absolute, { force: true });
  }
}

test("format and format-check cover the same canonical path", () => {
  const { checkTarget, writeTarget } = formatScope();
  assert.equal(
    checkTarget,
    writeTarget,
    "format and format-check must scan the same path, or a write-only scope drifts from CI",
  );
});

test("the canonical scope is a real, non-empty tree", () => {
  const { checkTarget } = formatScope();
  const clean = runPrettier("--check", checkTarget);
  assert.doesNotMatch(
    clean.output,
    /No files matching the pattern/,
    `format-check glob must match files, not silently pass: ${checkTarget}`,
  );
  assert.ok(clean.ok, `format-check must pass on the current tree:\n${clean.output}`);
});

test("format-check rejects misformatting in every extension format rewrites", () => {
  const { checkTarget } = formatScope();
  // Real Prettier, real files: a scope that silently skipped CSS or JS would pass
  // these probes while `npm run format` kept rewriting them.
  const probes = [
    ["src/webview/styles/__formatScopeProbe.css", ".probe{color:red}\n"],
    ["src/__mocks__/__formatScopeProbe.js", "export const probe = {a:1}\n"],
    ["src/__formatScopeProbe.ts", "export const probe={a:1}\n"],
  ];
  for (const [file, drift] of probes) {
    const result = withFixture(file, drift, () =>
      runPrettier("--check", checkTarget),
    );
    assert.equal(result.ok, false, `${file} drift must fail format-check`);
    assert.match(result.output, /__formatScopeProbe/);
  }
});

test("format-check leaves files outside the checked scope alone", () => {
  const { checkTarget } = formatScope();
  // `scripts/` is outside the shipped-source scope but is not Prettier-ignored, so a
  // real probe there distinguishes a narrower scope from a silently skipped check.
  const result = withFixture(
    "scripts/__formatScopeProbe.css",
    ".probe{color:red}\n",
    () => runPrettier("--check", checkTarget),
  );
  assert.ok(
    result.ok,
    `format-check must not reach outside ${checkTarget}:\n${result.output}`,
  );
});
