import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkSdkVersions,
  parseArgs,
  updateSdkVersions,
  validateSemver,
} from "./sdk-version.mjs";
import { sdkPublishOrder } from "./sdk-config.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

function createTempSdkWorkspace(version = "0.1.0") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ear-sdk-version-"));
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  const configText = fs
    .readFileSync(path.join(repoRoot, "scripts/sdk-config.mjs"), "utf8")
    .replace(
      /(export\s+const\s+sdkVersion\s*=\s*")([^"]+)(";)/,
      `$1${version}$3`,
    );
  fs.writeFileSync(path.join(root, "scripts/sdk-config.mjs"), configText);

  for (const name of sdkPublishOrder) {
    const srcManifest = JSON.parse(
      fs.readFileSync(
        path.join(repoRoot, "packages", name, "package.json"),
        "utf8",
      ),
    );
    srcManifest.version = version;
    for (const [dep, depVer] of Object.entries(
      srcManifest.dependencies ?? {},
    )) {
      if (dep.startsWith("@ear-audio/") && depVer) {
        srcManifest.dependencies[dep] = version;
      }
    }
    fs.mkdirSync(path.join(root, "packages", name), { recursive: true });
    fs.writeFileSync(
      path.join(root, "packages", name, "package.json"),
      JSON.stringify(srcManifest, null, 2) + "\n",
    );
  }
  return root;
}

test("validateSemver accepts strict semver and rejects prefixed or malformed versions", () => {
  assert.equal(validateSemver("0.1.0"), "0.1.0");
  assert.equal(validateSemver("1.2.3-beta.1"), "1.2.3-beta.1");
  for (const bad of [
    "v0.1.0",
    "sdk-v0.1.0",
    "0.1",
    "0.1.0 ",
    "../0.1.0",
    "^0.1.0",
    "",
    "0.1.0+build.1",
  ]) {
    assert.throws(() => validateSemver(bad), /Invalid/);
  }
});

test("parseArgs supports --check, --expect, and bump mode while rejecting conflicting flags", () => {
  assert.deepEqual(parseArgs([]), {
    mode: "check",
    version: undefined,
    expect: undefined,
    build: false,
  });
  assert.deepEqual(parseArgs(["--check", "--expect", "0.1.0"]), {
    mode: "check",
    version: undefined,
    expect: "0.1.0",
    build: false,
  });
  assert.deepEqual(parseArgs(["0.2.0", "--build"]), {
    mode: "update",
    version: "0.2.0",
    expect: undefined,
    build: true,
  });
  assert.throws(() => parseArgs(["--check", "0.2.0"]), /Cannot combine/);
  assert.throws(() => parseArgs(["--expect"]), /Missing value/);
  assert.throws(() => parseArgs(["--unknown"]), /Unknown option/);
});

test("checkSdkVersions passes on valid lockstep workspace and enforces --expect", async () => {
  const root = createTempSdkWorkspace("0.1.0");
  try {
    const ok = await checkSdkVersions(root, { expect: "0.1.0" });
    assert.equal(ok.version, "0.1.0");
    assert.equal(ok.packages.length, 10);
    await assert.rejects(
      () => checkSdkVersions(root, { expect: "0.2.0" }),
      /mismatch/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("checkSdkVersions rejects internal dependency range drift and topological order violations", async () => {
  const root = createTempSdkWorkspace("0.1.0");
  try {
    const corePkgPath = path.join(root, "packages/core/package.json");
    const corePkg = JSON.parse(fs.readFileSync(corePkgPath, "utf8"));
    corePkg.dependencies["@ear-audio/dsp"] = "^0.1.0";
    fs.writeFileSync(corePkgPath, JSON.stringify(corePkg, null, 2) + "\n");
    await assert.rejects(() => checkSdkVersions(root), /must be exact/);

    corePkg.dependencies["@ear-audio/dsp"] = "0.1.0";
    corePkg.dependencies["@ear-audio/live-panel"] = "0.1.0";
    fs.writeFileSync(corePkgPath, JSON.stringify(corePkg, null, 2) + "\n");
    await assert.rejects(
      () => checkSdkVersions(root),
      /Topological publish order violation/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("checkSdkVersions rejects incomplete npm metadata", async () => {
  const root = createTempSdkWorkspace("0.1.0");
  try {
    const themePkgPath = path.join(root, "packages/theme/package.json");
    const themePkg = JSON.parse(fs.readFileSync(themePkgPath, "utf8"));
    delete themePkg.repository;
    fs.writeFileSync(themePkgPath, JSON.stringify(themePkg, null, 2) + "\n");
    await assert.rejects(() => checkSdkVersions(root), /repository/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("updateSdkVersions bumps sdk-config.mjs and all 10 manifests in lockstep", async () => {
  const root = createTempSdkWorkspace("0.1.0");
  try {
    const updated = await updateSdkVersions(root, "0.2.0-rc.1");
    assert.equal(updated.version, "0.2.0-rc.1");
    assert.equal(updated.updatedManifests.length, 10);

    const verified = await checkSdkVersions(root, { expect: "0.2.0-rc.1" });
    assert.equal(verified.version, "0.2.0-rc.1");

    const livePanel = JSON.parse(
      fs.readFileSync(
        path.join(root, "packages/live-panel/package.json"),
        "utf8",
      ),
    );
    assert.equal(livePanel.version, "0.2.0-rc.1");
    assert.equal(livePanel.dependencies["@ear-audio/core"], "0.2.0-rc.1");
    assert.equal(livePanel.dependencies["@ear-audio/dsp"], "0.2.0-rc.1");

    const configSource = fs.readFileSync(
      path.join(root, "scripts/sdk-config.mjs"),
      "utf8",
    );
    assert.match(configSource, /export const sdkVersion = "0\.2\.0-rc\.1";/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("CLI --check succeeds against the repository", () => {
  const output = execFileSync(
    process.execPath,
    [path.join(repoRoot, "scripts/sdk-version.mjs"), "--check"],
    { cwd: repoRoot, encoding: "utf8" },
  );
  assert.match(output, /Verified 10 SDK packages/);
});
