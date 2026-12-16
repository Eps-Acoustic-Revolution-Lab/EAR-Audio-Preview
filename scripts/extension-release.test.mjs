import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import {
  DESKTOP_TARGETS,
  VALID_TARGETS,
  cleanupStagedEngineBinary,
  expectedEngineBinaryName,
  marketplaceReadme,
  parseReleaseArgs,
  stageEngineBinary,
  validateEngineBinary,
} from "./extension-release.mjs";
import {
  buildPublishPlan,
  parsePublishArgs,
  validatePublishBatch,
} from "./publish-platforms.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

test("marketplaceReadme strips the GitHub showcase block cleanly", () => {
  const sample =
    "# Header\n<!-- github-showcase:start -->\n<img src=\"ear-showcase.svg\"/>\n<!-- github-showcase:end -->\nFooter\n";
  const out = marketplaceReadme(sample);
  assert.doesNotMatch(out, /ear-showcase\.svg|github-showcase:/);
  assert.match(out, /Watch the animated showcase on GitHub/);
  assert.throws(() => marketplaceReadme("# No block"), /one ordered/);
});

test("parseReleaseArgs supports universal, web, and all desktop platform targets", () => {
  const universal = parseReleaseArgs(["--out", "artifacts/out.vsix"], {});
  assert.equal(universal.target, null);
  assert.equal(universal.engineBin, null);
  assert.equal(universal.outPath, "artifacts/out.vsix");
  assert.deepEqual(universal.vsceArgs, ["--out", "artifacts/out.vsix"]);

  const web = parseReleaseArgs(["--target", "web", "--out=artifacts/web.vsix"], {
    EAR_ENGINE_STAGE_BIN: "/ignored/for/web",
  });
  assert.equal(web.target, "web");
  assert.equal(web.engineBin, null);
  assert.equal(web.outPath, "artifacts/web.vsix");

  for (const target of DESKTOP_TARGETS) {
    const parsed = parseReleaseArgs(
      ["--target", target, "--engine-bin", "/tmp/fake-ear-engine", "-o", "out.vsix"],
      {},
    );
    assert.equal(parsed.target, target);
    assert.equal(parsed.engineBin, "/tmp/fake-ear-engine");
    assert.equal(parsed.outPath, "out.vsix");
    assert.ok(
      !parsed.vsceArgs.includes("--engine-bin"),
      "--engine-bin must be stripped from vsceArgs",
    );
    assert.equal(parsed.packOptions.target, target);
    assert.equal(parsed.packOptions.packagePath, "out.vsix");
  }

  const fromEnv = parseReleaseArgs(["--target=darwin-arm64"], {
    EAR_ENGINE_STAGE_BIN: "/tmp/env-ear-engine",
  });
  assert.equal(fromEnv.engineBin, "/tmp/env-ear-engine");
});

test("parseReleaseArgs rejects invalid targets, missing desktop binaries, and binary on web/universal", () => {
  assert.throws(
    () => parseReleaseArgs(["--target", "solaris-sparc"], {}),
    /Unsupported --target/,
  );
  assert.throws(
    () => parseReleaseArgs(["--target", "darwin-arm64"], {}),
    /requires --engine-bin/,
  );
  assert.throws(
    () => parseReleaseArgs(["--target", "win32-x64"], {}),
    /ear-engine\.exe/,
  );
  assert.throws(
    () =>
      parseReleaseArgs(["--target", "web", "--engine-bin", "/tmp/ear-engine"], {}),
    /cannot be used with target "web"/,
  );
  assert.throws(
    () => parseReleaseArgs(["--engine-bin", "/tmp/ear-engine"], {}),
    /cannot be used with target "universal"/,
  );
});

test("validateEngineBinary and stageEngineBinary validate, set POSIX chmod 0755, and clean up", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ear-stage-test-"));
  try {
    const missing = path.join(tempRoot, "does-not-exist");
    assert.throws(() => validateEngineBinary(missing), /not found/);

    const emptyFile = path.join(tempRoot, "empty-bin");
    fs.writeFileSync(emptyFile, Buffer.alloc(0));
    assert.throws(() => validateEngineBinary(emptyFile), /empty/);

    assert.throws(() => validateEngineBinary(tempRoot), /not a regular file/);

    const fakeBin = path.join(tempRoot, "raw-ear-engine");
    fs.writeFileSync(fakeBin, Buffer.from("fake-binary-payload"), { mode: 0o644 });

    const stagedPosix = stageEngineBinary(tempRoot, fakeBin, "darwin-arm64");
    assert.equal(stagedPosix.destName, "ear-engine");
    assert.equal(
      stagedPosix.destPath,
      path.join(tempRoot, "dist", "bin", "ear-engine"),
    );
    if (process.platform !== "win32") {
      const mode = fs.statSync(stagedPosix.destPath).mode & 0o777;
      assert.equal(mode, 0o755, "POSIX staged binary must be chmod 0755");
    }

    const stagedWin = stageEngineBinary(tempRoot, fakeBin, "win32-x64");
    assert.equal(stagedWin.destName, "ear-engine.exe");
    assert.equal(
      fs.existsSync(path.join(tempRoot, "dist", "bin", "ear-engine")),
      false,
      "staging a new target must clear stale files from dist/bin",
    );
    assert.equal(
      fs.existsSync(path.join(tempRoot, "dist", "bin", "ear-engine.exe")),
      true,
    );

    cleanupStagedEngineBinary(tempRoot);
    assert.equal(fs.existsSync(path.join(tempRoot, "dist", "bin")), false);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("expectedEngineBinaryName maps Windows and POSIX targets", () => {
  assert.equal(expectedEngineBinaryName("win32-x64"), "ear-engine.exe");
  assert.equal(expectedEngineBinaryName("win32-arm64"), "ear-engine.exe");
  assert.equal(expectedEngineBinaryName("darwin-arm64"), "ear-engine");
  assert.equal(expectedEngineBinaryName("linux-x64"), "ear-engine");
  assert.ok(VALID_TARGETS.includes("web"));
});

test("publish-platforms parses flags and rejects mixed universal/platform batches", () => {
  const bothDefault = parsePublishArgs(["/tmp/vsix", "--dry-run"]);
  assert.equal(bothDefault.marketplace, true);
  assert.equal(bothDefault.openvsx, true);
  assert.equal(bothDefault.dryRun, true);

  const mpOnly = parsePublishArgs(["/tmp/vsix", "--marketplace"]);
  assert.equal(mpOnly.marketplace, true);
  assert.equal(mpOnly.openvsx, false);

  const ovsxOnly = parsePublishArgs(["/tmp/vsix", "--openvsx"]);
  assert.equal(ovsxOnly.marketplace, false);
  assert.equal(ovsxOnly.openvsx, true);

  const mkItem = (targetPlatform, version = "0.8.1", name = null) => ({
    packagePath: `/tmp/${name ?? `ear-${targetPlatform ?? "universal"}.vsix`}`,
    packageName: name ?? `ear-${targetPlatform ?? "universal"}.vsix`,
    archiveBytes: 2_000_000,
    publisher: "Eps-Acoustic-Revolution-Lab",
    id: "ear-audio-preview",
    version,
    targetPlatform,
  });

  const validBatch = validatePublishBatch(
    [mkItem("web"), mkItem("darwin-arm64")],
    { expectedTargets: ["darwin-arm64", "web"] },
  );
  assert.deepEqual(
    validBatch.map((i) => i.targetPlatform),
    ["darwin-arm64", "web"],
  );

  const plan = buildPublishPlan(validBatch, {
    marketplace: true,
    openvsx: true,
    skipDuplicate: true,
  });
  assert.equal(plan.length, 4);
  assert.match(plan[0].display, /vsce publish --packagePath .* --skip-duplicate/);
  assert.match(plan[1].display, /npx --yes ovsx publish/);

  assert.throws(
    () => validatePublishBatch([mkItem(null), mkItem("darwin-arm64")]),
    /Cannot mix universal VSIX/,
  );
  assert.throws(
    () =>
      validatePublishBatch([
        mkItem("darwin-arm64", "0.8.1", "a.vsix"),
        mkItem("darwin-arm64", "0.8.1", "b.vsix"),
      ]),
    /Duplicate TargetPlatform/,
  );
  assert.throws(
    () =>
      validatePublishBatch([
        mkItem("darwin-arm64", "0.8.0"),
        mkItem("web", "0.8.1"),
      ]),
    /Mismatched extension identity\/version/,
  );
  assert.throws(
    () =>
      validatePublishBatch([mkItem("darwin-arm64")], {
        expectedTargets: ["darwin-arm64", "web"],
      }),
    /missing: web/,
  );
});

test("release.yml configures the multi-OS platform VSIX matrix and release validation", () => {
  const releaseWorkflow = yaml.load(
    fs.readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8"),
  );
  const matrix = releaseWorkflow.jobs?.["platform-vsix"]?.strategy?.matrix?.include;
  assert.ok(Array.isArray(matrix), "release.yml must define platform-vsix matrix");
  assert.deepEqual(
    matrix.map((row) => row.target),
    ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "win32-x64", "web"],
  );
  const byTarget = new Map(matrix.map((row) => [row.target, row]));
  assert.equal(byTarget.get("darwin-arm64").rust_target, "aarch64-apple-darwin");
  assert.equal(byTarget.get("darwin-x64").rust_target, "x86_64-apple-darwin");
  assert.equal(byTarget.get("linux-x64").rust_target, "x86_64-unknown-linux-musl");
  assert.equal(
    byTarget.get("linux-arm64").rust_target,
    "aarch64-unknown-linux-musl",
  );
  assert.equal(byTarget.get("win32-x64").rust_target, "x86_64-pc-windows-msvc");
  assert.equal(byTarget.get("web").native, false);

  const ghRelease = releaseWorkflow.jobs?.["github-release"];
  assert.ok(ghRelease?.needs?.includes("platform-vsix"));
  const ghStepsText = ghRelease.steps
    .map((s) => `${s.run ?? ""} ${JSON.stringify(s.with ?? {})}`)
    .join("\n");
  assert.match(ghStepsText, /publish-platforms\.mjs artifacts --dry-run/);
  assert.match(ghStepsText, /release-meta\/release-notes\.md/);
  assert.match(ghStepsText, /artifacts\/ear-audio-preview-\*\.vsix/);
});
