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

/** Expand the script's own glob into a matcher; never trust the current filesystem. */
function globToRegExp(glob) {
  const escaped = /[.+^${}()|[\]\\]/;
  let out = "";
  for (let index = 0; index < glob.length; ) {
    const rest = glob.slice(index);
    // "**/" spans zero or more directories, so "src/**/*.ts" also matches "src/a.ts".
    if (rest.startsWith("**/")) {
      out += "(?:[^/]+/)*";
      index += 3;
    } else if (rest.startsWith("**")) {
      out += ".*";
      index += 2;
    } else if (rest.startsWith("*")) {
      out += "[^/]*";
      index += 1;
    } else if (rest.startsWith("{")) {
      const brace = rest.match(/^\{([^}]+)\}/);
      assert.ok(brace, `Unbalanced brace in format glob: ${glob}`);
      out += `(?:${brace[1].split(",").join("|")})`;
      index += brace[0].length;
    } else {
      out += escaped.test(rest[0]) ? `\\${rest[0]}` : rest[0];
      index += 1;
    }
  }
  return new RegExp(`^${out}$`);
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

test("the canonical scope reaches the CSS and JS that format rewrites", () => {
  const { checkTarget } = formatScope();
  const pattern = globToRegExp(checkTarget);
  for (const sample of [
    "src/message.ts",
    "src/webview/styles/earPrimitives.css",
    "src/webview/styles/tokens/base.css",
    "src/__mocks__/jestSetup.js",
  ]) {
    assert.match(
      sample,
      pattern,
      `${sample} must be inside ${checkTarget}, or format rewrites files CI never reads`,
    );
  }
  for (const outside of [
    "doc/testing.md",
    "package.json",
    "bench/benchmark.ts",
    "src/webview/styles/earPrimitives.scss",
  ]) {
    assert.doesNotMatch(
      outside,
      pattern,
      `${outside} must stay outside ${checkTarget}; the check covers shipped source only`,
    );
  }
});

test("format-check rejects misformatted CSS and JS, not just TypeScript", () => {
  const { checkTarget } = formatScope();
  const probes = [
    ["src/webview/styles/__formatScopeProbe.css", ".probe{color:red}\n"],
    ["src/__mocks__/__formatScopeProbe.js", "export const probe = {a:1}\n"],
  ];
  for (const [file, drift] of probes) {
    const absolute = path.join(root, file);
    try {
      fs.writeFileSync(absolute, drift);
      const result = runPrettier("--check", checkTarget);
      assert.equal(result.ok, false, `${file} drift must fail format-check`);
      assert.match(result.output, /__formatScopeProbe/);
    } finally {
      fs.rmSync(absolute, { force: true });
    }
  }
});
