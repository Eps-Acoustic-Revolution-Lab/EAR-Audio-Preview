/** Inspect the actual ZIP directory without extracting or adding dependencies. */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
if (!args[0]) {
  const pkg = JSON.parse(
    fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  args.push(`${pkg.name}-${pkg.version}.vsix`);
}
const archive = fs.readFileSync(args[0]);
let end = archive.length - 22;
const lowerBound = Math.max(0, archive.length - 65557);
while (end >= lowerBound && archive.readUInt32LE(end) !== 0x06054b50) {
  end--;
}
assert.ok(end >= lowerBound, "Missing ZIP directory");
const count = archive.readUInt16LE(end + 10),
  offset = archive.readUInt32LE(end + 16);
assert.notEqual(count, 65535, "ZIP64 packages are unsupported");
let position = offset;
const files = [];
for (let i = 0; i < count; i++) {
  assert.equal(archive.readUInt32LE(position), 0x02014b50);
  const nameSize = archive.readUInt16LE(position + 28);
  const name = archive.toString(
    "utf8",
    position + 46,
    position + 46 + nameSize,
  );
  files.push({
    path: name,
    compressedBytes: archive.readUInt32LE(position + 20),
    installedBytes: archive.readUInt32LE(position + 24),
  });
  position +=
    46 +
    nameSize +
    archive.readUInt16LE(position + 30) +
    archive.readUInt16LE(position + 32);
}
for (const file of files) {
  assert.ok(
    !/^extension\/(?:node_modules|src|scripts|bench|assets|artifacts|canvases|doc|docs|\.tasks|\.cross-gan|\.github|\.local-release)\//.test(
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
const report = {
  package: path.basename(args[0]),
  archiveBytes: archive.length,
  installedBytes: files.reduce((sum, f) => sum + f.installedBytes, 0),
  fileCount: files.length,
  files: files.sort((a, b) => b.compressedBytes - a.compressedBytes),
};
const saveIndex = args.indexOf("--save");
if (saveIndex >= 0) {
  assert.ok(args[saveIndex + 1], "Missing report path");
  fs.mkdirSync(path.dirname(args[saveIndex + 1]), { recursive: true });
  fs.writeFileSync(args[saveIndex + 1], JSON.stringify(report, null, 2) + "\n");
}
console.log(
  `${report.fileCount} files; ${(report.archiveBytes / 1048576).toFixed(2)} MiB download; ${(report.installedBytes / 1048576).toFixed(2)} MiB installed. Package contents passed.`,
);
