/** Inspect the actual ZIP directory without extracting or adding dependencies. */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const MIN_NATIVE_ENGINE_BYTES = 100 * 1024;

export const DESKTOP_TARGETS = Object.freeze([
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "linux-arm64",
  "win32-x64",
  "win32-arm64",
]);

export const VALID_TARGETS = Object.freeze([...DESKTOP_TARGETS, "web"]);

const desktopTargetSet = new Set(DESKTOP_TARGETS);
const validTargetSet = new Set(VALID_TARGETS);

export function parseZipDirectory(archive) {
  let end = archive.length - 22;
  const lowerBound = Math.max(0, archive.length - 65557);
  while (end >= lowerBound && archive.readUInt32LE(end) !== 0x06054b50) {
    end--;
  }
  assert.ok(end >= lowerBound, "Missing ZIP directory");
  const count = archive.readUInt16LE(end + 10);
  const offset = archive.readUInt32LE(end + 16);
  assert.notEqual(count, 65535, "ZIP64 packages are unsupported");
  let position = offset;
  const files = [];
  const zipEntries = new Map();
  for (let i = 0; i < count; i++) {
    assert.equal(archive.readUInt32LE(position), 0x02014b50);
    const versionMadeBy = archive.readUInt16LE(position + 4);
    const compressionMethod = archive.readUInt16LE(position + 10);
    const compressedBytes = archive.readUInt32LE(position + 20);
    const installedBytes = archive.readUInt32LE(position + 24);
    const nameSize = archive.readUInt16LE(position + 28);
    const externalFileAttributes = archive.readUInt32LE(position + 38);
    const localHeaderOffset = archive.readUInt32LE(position + 42);
    const name = archive.toString(
      "utf8",
      position + 46,
      position + 46 + nameSize,
    );
    const entry = {
      path: name,
      compressedBytes,
      installedBytes,
    };
    files.push(entry);
    zipEntries.set(name, {
      ...entry,
      versionMadeBy,
      compressionMethod,
      externalFileAttributes,
      localHeaderOffset,
    });
    position +=
      46 +
      nameSize +
      archive.readUInt16LE(position + 30) +
      archive.readUInt16LE(position + 32);
  }
  return { files, zipEntries };
}

export function readZipEntryBuffer(archive, zipEntries, entryPath) {
  const entry = zipEntries.get(entryPath);
  assert.ok(entry, `Missing ZIP entry: ${entryPath}`);
  const { compressionMethod, compressedBytes, localHeaderOffset } = entry;
  assert.equal(
    archive.readUInt32LE(localHeaderOffset),
    0x04034b50,
    `Invalid ZIP local file header for ${entryPath}`,
  );
  const localNameSize = archive.readUInt16LE(localHeaderOffset + 26);
  const localExtraSize = archive.readUInt16LE(localHeaderOffset + 28);
  const dataStart = localHeaderOffset + 30 + localNameSize + localExtraSize;
  const compressed = archive.subarray(dataStart, dataStart + compressedBytes);
  if (compressionMethod === 0) {
    return compressed;
  }
  if (compressionMethod === 8) {
    return zlib.inflateRawSync(compressed);
  }
  throw new Error(
    `Unsupported ZIP compressionMethod ${compressionMethod} for ${entryPath}`,
  );
}

export function parseVsixManifestIdentity(xmlText) {
  const identityMatch = xmlText.match(/<Identity\b([^>]*)\/?>/i);
  assert.ok(
    identityMatch,
    "extension.vsixmanifest is missing <Identity ... /> element",
  );
  const attrs = identityMatch[1];
  const readAttr = (attrName) => {
    const match = attrs.match(new RegExp(`\\b${attrName}="([^"]*)"`, "i"));
    return match ? match[1] : null;
  };
  return {
    id: readAttr("Id"),
    publisher: readAttr("Publisher"),
    version: readAttr("Version"),
    targetPlatform: readAttr("TargetPlatform") || null,
  };
}

export function readVsixMetadata(vsixPath) {
  const resolvedPath = path.resolve(vsixPath);
  const archive = fs.readFileSync(resolvedPath);
  const { zipEntries } = parseZipDirectory(archive);
  const manifestXml = readZipEntryBuffer(
    archive,
    zipEntries,
    "extension.vsixmanifest",
  ).toString("utf8");
  const identity = parseVsixManifestIdentity(manifestXml);
  return {
    packagePath: resolvedPath,
    packageName: path.basename(resolvedPath),
    archiveBytes: archive.length,
    ...identity,
  };
}

export function auditVsix(vsixPath, options = {}) {
  const { expectedTarget = null } = options;
  const resolvedPath = path.resolve(vsixPath);
  const archive = fs.readFileSync(resolvedPath);
  const { files, zipEntries } = parseZipDirectory(archive);

  const readEntry = (entryPath) =>
    readZipEntryBuffer(archive, zipEntries, entryPath);

  const manifestXml = readEntry("extension.vsixmanifest").toString("utf8");
  const identity = parseVsixManifestIdentity(manifestXml);
  const detectedTarget = identity.targetPlatform;

  if (expectedTarget !== null) {
    if (expectedTarget === "universal") {
      assert.equal(
        detectedTarget,
        null,
        `Expected universal VSIX (no TargetPlatform), but extension.vsixmanifest declares TargetPlatform="${detectedTarget}"`,
      );
    } else {
      assert.ok(
        validTargetSet.has(expectedTarget),
        `Unsupported --target assertion "${expectedTarget}". Valid targets: ${VALID_TARGETS.join(", ")}, universal`,
      );
      assert.equal(
        detectedTarget,
        expectedTarget,
        `Expected TargetPlatform="${expectedTarget}" in extension.vsixmanifest, got ${detectedTarget ? `"${detectedTarget}"` : "none (universal)"}`,
      );
    }
  }

  for (const file of files) {
    assert.ok(
      !/^extension\/(?:node_modules|src|scripts|bench|assets|artifacts|canvases|doc|docs|_site|\.tasks|\.cross-gan|\.github|\.local-release|local-tests|rust|apps|perf-audit|\.agents|\.perf-audit-dist)\//.test(
        file.path,
      ),
      `Development asset shipped: ${file.path}`,
    );
    assert.ok(!/\.map$/.test(file.path), `Source map shipped: ${file.path}`);
    assert.ok(
      !/opus-ml/.test(file.path),
      "Unused Opus enhancement model shipped",
    );
  }

  for (const entry of [
    "package.json",
    "readme.md",
    "README.zh-CN.md",
    "ear_audio.png",
    "dist/extension.js",
    "dist/audioPreview.js",
    "dist/comparison.js",
    "dist/comparisonWorker.js",
    "dist/sequenceWorker.js",
    "dist/stftWorker.js",
    "dist/essentia-wasm.web.wasm",
    "dist/aacDecoderWorker.js",
    "dist/comparisonLoudnessWorker.js",
    "dist/loudness.worklet.js",
    "dist/web/extension.js",
    "third-party/aac/NOTICE.txt",
    "third-party/aac/ics.js",
    "third-party/aac/LGPL-3.0.txt",
    "third-party/aac/GPL-3.0.txt",
    "third-party/aac/aac-0.1.3.tgz",
    "third-party/aac/av-0.4.9.tgz",
    "third-party/omnitone/omnitone.min.js",
    "third-party/omnitone/NOTICE.md",
    "third-party/omnitone/Apache-2.0.txt",
    "third-party/omnitone/LICENSE-pano-player.txt",
  ]) {
    assert.ok(
      files.some((f) => f.path === `extension/${entry}`),
      `Missing runtime entry: ${entry}`,
    );
  }

  const nativeBinEntries = files.filter((f) =>
    /^extension\/dist\/bin\//.test(f.path),
  );
  let nativeEngineBytes = 0;
  if (detectedTarget && desktopTargetSet.has(detectedTarget)) {
    const isWindowsTarget = detectedTarget.startsWith("win32-");
    const expectedBinPath = isWindowsTarget
      ? "extension/dist/bin/ear-engine.exe"
      : "extension/dist/bin/ear-engine";
    const engineEntry = zipEntries.get(expectedBinPath);
    assert.ok(
      engineEntry,
      `Desktop target "${detectedTarget}" is missing required native engine binary: ${expectedBinPath}`,
    );
    const unexpectedBins = nativeBinEntries.filter(
      (f) => f.path !== expectedBinPath,
    );
    assert.equal(
      unexpectedBins.length,
      0,
      `Unexpected files under extension/dist/bin/ for target "${detectedTarget}": ${unexpectedBins.map((f) => f.path).join(", ")}`,
    );
    assert.ok(
      engineEntry.installedBytes > MIN_NATIVE_ENGINE_BYTES,
      `${expectedBinPath} must be > ${MIN_NATIVE_ENGINE_BYTES} bytes (got ${engineEntry.installedBytes} bytes)`,
    );
    if (!isWindowsTarget) {
      const unixMode = (engineEntry.externalFileAttributes >>> 16) & 0xffff;
      assert.ok(
        (unixMode & 0o111) !== 0,
        `${expectedBinPath} in POSIX target "${detectedTarget}" must have executable bit set in ZIP external attributes (mode=0o${unixMode.toString(8)})`,
      );
    }
    nativeEngineBytes = engineEntry.installedBytes;
  } else {
    assert.equal(
      nativeBinEntries.length,
      0,
      `Target "${detectedTarget ?? "universal"}" must not ship native binaries under extension/dist/bin/: found ${nativeBinEntries.map((f) => f.path).join(", ")}`,
    );
  }

  const packagedReadme = readEntry("extension/readme.md").toString("utf8");
  assert.doesNotMatch(
    packagedReadme,
    /ear-showcase\.svg|github-showcase:/,
    "The Marketplace README must link out to the SVG rather than embedding it",
  );
  assert.ok(
    !zipEntries.has("extension/README.md"),
    "GitHub README shipped separately",
  );

  const stftWorkerEntry = zipEntries.get("extension/dist/stftWorker.js");
  assert.ok(
    stftWorkerEntry &&
      stftWorkerEntry.installedBytes > 0 &&
      stftWorkerEntry.installedBytes < 512 * 1024,
    `dist/stftWorker.js must be > 0 and < 512 KiB (got ${stftWorkerEntry?.installedBytes ?? 0} bytes)`,
  );
  const stftWorkerSource = readEntry("extension/dist/stftWorker.js").toString(
    "utf8",
  );
  assert.ok(
    !/new Function|new_\(Function/.test(stftWorkerSource),
    "dist/stftWorker.js must not contain dynamic code generation",
  );

  const webExtensionEntry = zipEntries.get("extension/dist/web/extension.js");
  assert.ok(
    webExtensionEntry &&
      webExtensionEntry.installedBytes > 0 &&
      webExtensionEntry.installedBytes < 512 * 1024,
    `dist/web/extension.js must be > 0 and < 512 KiB (got ${webExtensionEntry?.installedBytes ?? 0} bytes)`,
  );
  const webExtensionSource = readEntry(
    "extension/dist/web/extension.js",
  ).toString("utf8");
  assert.ok(
    !webExtensionSource.includes("essentia-wasm.umd") &&
      !webExtensionSource.includes("essentia.js-core.umd") &&
      !webExtensionSource.includes("__embind_register_class") &&
      !webExtensionSource.includes("EssentiaJS"),
    "dist/web/extension.js must exclude the Essentia Node/WASM runtime",
  );

  /**
   * The vendored classic Omnitone script and its notices must ship together, and
   * the shipped script must still be the byte-identical upstream 1.3.0 build that
   * `third-party/omnitone/NOTICE.md` pins. Replacing the file without updating the
   * recorded SHA-256 (or the other way round) fails here instead of reaching users.
   */
  const omnitoneEntries = files.filter((f) =>
    /^extension\/third-party\/omnitone\//.test(f.path),
  );
  assert.equal(
    omnitoneEntries.length,
    4,
    `third-party/omnitone must ship exactly 4 files; found ${omnitoneEntries
      .map((f) => f.path)
      .join(", ")}`,
  );
  const omnitoneDir = fileURLToPath(
    new URL("../third-party/omnitone/", import.meta.url),
  );
  const omnitoneScriptPath = path.join(omnitoneDir, "omnitone.min.js");
  const omnitoneBytes = fs.readFileSync(omnitoneScriptPath);
  const omnitoneDigest = crypto
    .createHash("sha256")
    .update(omnitoneBytes)
    .digest("hex");
  const omnitoneNotice = fs.readFileSync(
    path.join(omnitoneDir, "NOTICE.md"),
    "utf8",
  );
  assert.match(
    omnitoneNotice,
    /Apache-2\.0/,
    "Omnitone NOTICE.md must state the Apache-2.0 licence",
  );
  assert.match(
    omnitoneNotice,
    /embedded[^\n]*HRIR/i,
    "Omnitone NOTICE.md must document the embedded HRIR filters",
  );
  assert.ok(
    omnitoneNotice.includes(omnitoneDigest),
    `Omnitone NOTICE.md must pin the vendored script SHA-256 (${omnitoneDigest})`,
  );
  assert.match(
    omnitoneBytes.subarray(0, 400).toString("utf8"),
    /Apache License/,
    "Vendored Omnitone script must retain its Apache-2.0 header",
  );
  const shippedOmnitoneScript = files.find(
    (f) => f.path === "extension/third-party/omnitone/omnitone.min.js",
  );
  assert.equal(
    shippedOmnitoneScript?.installedBytes,
    omnitoneBytes.length,
    "Shipped Omnitone script size must match the pinned vendored file",
  );

  return {
    package: path.basename(resolvedPath),
    targetPlatform: detectedTarget ?? "universal",
    nativeEngineBytes,
    archiveBytes: archive.length,
    installedBytes: files.reduce((sum, f) => sum + f.installedBytes, 0),
    fileCount: files.length,
    files: [...files].sort((a, b) => b.compressedBytes - a.compressedBytes),
  };
}

export function parseAuditArgs(args) {
  let vsixPath = null;
  let expectedTarget = null;
  let savePath = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--save" || arg.startsWith("--save=")) {
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : args[++i];
      assert.ok(value, "Missing report path");
      savePath = value;
      continue;
    }
    if (arg === "--target" || arg.startsWith("--target=")) {
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : args[++i];
      assert.ok(value, "Missing --target value");
      expectedTarget = value;
      continue;
    }
    if (!vsixPath && !arg.startsWith("-")) {
      vsixPath = arg;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  if (!vsixPath) {
    const pkg = JSON.parse(
      fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    );
    vsixPath = `${pkg.name}-${pkg.version}.vsix`;
  }

  return { vsixPath, expectedTarget, savePath };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { vsixPath, expectedTarget, savePath } = parseAuditArgs(
    process.argv.slice(2),
  );
  const report = auditVsix(vsixPath, { expectedTarget });
  if (savePath) {
    fs.mkdirSync(path.dirname(savePath), { recursive: true });
    fs.writeFileSync(savePath, JSON.stringify(report, null, 2) + "\n");
  }
  const engineSummary =
    report.nativeEngineBytes > 0
      ? `; native engine ${(report.nativeEngineBytes / 1048576).toFixed(2)} MiB`
      : "";
  console.log(
    `[${report.targetPlatform}] ${report.fileCount} files; ${(report.archiveBytes / 1048576).toFixed(2)} MiB download; ${(report.installedBytes / 1048576).toFixed(2)} MiB installed${engineSummary}. Package contents passed.`,
  );
}
