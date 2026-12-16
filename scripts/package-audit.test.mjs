import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  auditVsix,
  parseAuditArgs,
  parseVsixManifestIdentity,
  readVsixMetadata,
} from "./package-audit.mjs";

const require = createRequire(import.meta.url);
const yazl = require("yazl");
const root = fileURLToPath(new URL("../", import.meta.url));

async function createSyntheticVsix(outPath, { targetPlatform = null, extraFiles = [] } = {}) {
  const omnitoneDir = path.join(root, "third-party", "omnitone");
  const targetAttr = targetPlatform ? ` TargetPlatform="${targetPlatform}"` : "";
  const manifestXml = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="ear-audio-preview" Version="0.8.1" Publisher="Eps-Acoustic-Revolution-Lab"${targetAttr}/>
  </Metadata>
</PackageManifest>`;

  const baseFiles = [
    { path: "extension.vsixmanifest", contents: Buffer.from(manifestXml, "utf8") },
    { path: "extension/package.json", contents: Buffer.from('{"name":"ear-audio-preview"}') },
    { path: "extension/readme.md", contents: Buffer.from("# EAR Audio Preview\n") },
    { path: "extension/README.zh-CN.md", contents: Buffer.from("# EAR\n") },
    { path: "extension/ear_audio.png", contents: Buffer.from("png") },
    { path: "extension/dist/extension.js", contents: Buffer.from("module.exports={};") },
    { path: "extension/dist/audioPreview.js", contents: Buffer.from("console.log(1);") },
    { path: "extension/dist/comparison.js", contents: Buffer.from("console.log(2);") },
    { path: "extension/dist/comparisonWorker.js", contents: Buffer.from("self.onmessage=()=>{};") },
    { path: "extension/dist/sequenceWorker.js", contents: Buffer.from("self.onmessage=()=>{};") },
    { path: "extension/dist/stftWorker.js", contents: Buffer.from("self.onmessage=()=>{};") },
    { path: "extension/dist/essentia-wasm.web.wasm", contents: Buffer.from("wasm") },
    { path: "extension/dist/aacDecoderWorker.js", contents: Buffer.from("self.onmessage=()=>{};") },
    { path: "extension/dist/comparisonLoudnessWorker.js", contents: Buffer.from("self.onmessage=()=>{};") },
    { path: "extension/dist/loudness.worklet.js", contents: Buffer.from("registerProcessor('p',class{});") },
    { path: "extension/dist/web/extension.js", contents: Buffer.from("module.exports={};") },
    { path: "extension/third-party/aac/NOTICE.txt", contents: Buffer.from("notice") },
    { path: "extension/third-party/aac/ics.js", contents: Buffer.from("// ics") },
    { path: "extension/third-party/aac/LGPL-3.0.txt", contents: Buffer.from("lgpl") },
    { path: "extension/third-party/aac/GPL-3.0.txt", contents: Buffer.from("gpl") },
    { path: "extension/third-party/aac/aac-0.1.3.tgz", contents: Buffer.from("tgz") },
    { path: "extension/third-party/aac/av-0.4.9.tgz", contents: Buffer.from("tgz") },
    {
      path: "extension/third-party/omnitone/omnitone.min.js",
      contents: fs.readFileSync(path.join(omnitoneDir, "omnitone.min.js")),
    },
    {
      path: "extension/third-party/omnitone/NOTICE.md",
      contents: fs.readFileSync(path.join(omnitoneDir, "NOTICE.md")),
    },
    {
      path: "extension/third-party/omnitone/Apache-2.0.txt",
      contents: fs.readFileSync(path.join(omnitoneDir, "Apache-2.0.txt")),
    },
    {
      path: "extension/third-party/omnitone/LICENSE-pano-player.txt",
      contents: fs.readFileSync(path.join(omnitoneDir, "LICENSE-pano-player.txt")),
    },
    ...extraFiles,
  ];

  await new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    for (const file of baseFiles) {
      zip.addBuffer(file.contents, file.path, {
        mode: file.mode ?? 0o100644,
      });
    }
    zip.end();
    const out = fs.createWriteStream(outPath);
    zip.outputStream.pipe(out);
    zip.outputStream.once("error", reject);
    out.once("error", reject);
    out.once("finish", resolve);
  });
}

test("parseVsixManifestIdentity extracts TargetPlatform when present and null when universal", () => {
  const darwin = parseVsixManifestIdentity(
    '<Identity Language="en-US" Id="ear-audio-preview" Version="0.8.1" Publisher="Eps" TargetPlatform="darwin-arm64"/>',
  );
  assert.equal(darwin.targetPlatform, "darwin-arm64");
  assert.equal(darwin.version, "0.8.1");

  const universal = parseVsixManifestIdentity(
    '<Identity Language="en-US" Id="ear-audio-preview" Version="0.8.1" Publisher="Eps" />',
  );
  assert.equal(universal.targetPlatform, null);
});

test("parseAuditArgs parses positional path, --target, and --save", () => {
  const parsed = parseAuditArgs([
    "artifacts/pkg.vsix",
    "--target",
    "darwin-arm64",
    "--save=artifacts/report.json",
  ]);
  assert.equal(parsed.vsixPath, "artifacts/pkg.vsix");
  assert.equal(parsed.expectedTarget, "darwin-arm64");
  assert.equal(parsed.savePath, "artifacts/report.json");
});

test("auditVsix enforces native engine presence, size > 100 KiB, and POSIX executable bit on desktop targets", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ear-audit-test-"));
  const bigBinary = Buffer.alloc(120 * 1024, 0x7f);
  const tinyBinary = Buffer.alloc(1024, 0x7f);

  try {
    const validDarwin = path.join(dir, "valid-darwin.vsix");
    await createSyntheticVsix(validDarwin, {
      targetPlatform: "darwin-arm64",
      extraFiles: [
        {
          path: "extension/dist/bin/ear-engine",
          contents: bigBinary,
          mode: 0o100755,
        },
      ],
    });
    const report = auditVsix(validDarwin, { expectedTarget: "darwin-arm64" });
    assert.equal(report.targetPlatform, "darwin-arm64");
    assert.equal(report.nativeEngineBytes, bigBinary.length);

    const meta = readVsixMetadata(validDarwin);
    assert.equal(meta.targetPlatform, "darwin-arm64");
    assert.equal(meta.version, "0.8.1");

    assert.throws(
      () => auditVsix(validDarwin, { expectedTarget: "linux-x64" }),
      /Expected TargetPlatform="linux-x64"/,
    );

    const nonExecLinux = path.join(dir, "nonexec-linux.vsix");
    await createSyntheticVsix(nonExecLinux, {
      targetPlatform: "linux-x64",
      extraFiles: [
        {
          path: "extension/dist/bin/ear-engine",
          contents: bigBinary,
          mode: 0o100644,
        },
      ],
    });
    assert.throws(
      () => auditVsix(nonExecLinux, { expectedTarget: "linux-x64" }),
      /executable bit/,
    );

    const tinyDarwin = path.join(dir, "tiny-darwin.vsix");
    await createSyntheticVsix(tinyDarwin, {
      targetPlatform: "darwin-arm64",
      extraFiles: [
        {
          path: "extension/dist/bin/ear-engine",
          contents: tinyBinary,
          mode: 0o100755,
        },
      ],
    });
    assert.throws(
      () => auditVsix(tinyDarwin, { expectedTarget: "darwin-arm64" }),
      /must be > 102400 bytes/,
    );

    const missingBinDarwin = path.join(dir, "missing-bin-darwin.vsix");
    await createSyntheticVsix(missingBinDarwin, {
      targetPlatform: "darwin-arm64",
    });
    assert.throws(
      () => auditVsix(missingBinDarwin, { expectedTarget: "darwin-arm64" }),
      /missing required native engine binary/,
    );

    const validWin = path.join(dir, "valid-win32.vsix");
    await createSyntheticVsix(validWin, {
      targetPlatform: "win32-x64",
      extraFiles: [
        {
          path: "extension/dist/bin/ear-engine.exe",
          contents: bigBinary,
          mode: 0o100644,
        },
      ],
    });
    const winReport = auditVsix(validWin, { expectedTarget: "win32-x64" });
    assert.equal(winReport.targetPlatform, "win32-x64");
    assert.equal(winReport.nativeEngineBytes, bigBinary.length);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("auditVsix forbids native binaries on web and universal targets", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ear-audit-web-"));
  const bigBinary = Buffer.alloc(120 * 1024, 0x7f);

  try {
    const validWeb = path.join(dir, "valid-web.vsix");
    await createSyntheticVsix(validWeb, { targetPlatform: "web" });
    const webReport = auditVsix(validWeb, { expectedTarget: "web" });
    assert.equal(webReport.targetPlatform, "web");
    assert.equal(webReport.nativeEngineBytes, 0);

    const leakyWeb = path.join(dir, "leaky-web.vsix");
    await createSyntheticVsix(leakyWeb, {
      targetPlatform: "web",
      extraFiles: [
        {
          path: "extension/dist/bin/ear-engine",
          contents: bigBinary,
          mode: 0o100755,
        },
      ],
    });
    assert.throws(
      () => auditVsix(leakyWeb, { expectedTarget: "web" }),
      /must not ship native binaries/,
    );

    const validUniversal = path.join(dir, "valid-universal.vsix");
    await createSyntheticVsix(validUniversal, { targetPlatform: null });
    const univReport = auditVsix(validUniversal, { expectedTarget: "universal" });
    assert.equal(univReport.targetPlatform, "universal");
    assert.equal(univReport.nativeEngineBytes, 0);

    const leakyUniversal = path.join(dir, "leaky-universal.vsix");
    await createSyntheticVsix(leakyUniversal, {
      targetPlatform: null,
      extraFiles: [
        {
          path: "extension/dist/bin/ear-engine",
          contents: bigBinary,
          mode: 0o100755,
        },
      ],
    });
    assert.throws(
      () => auditVsix(leakyUniversal),
      /must not ship native binaries/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
