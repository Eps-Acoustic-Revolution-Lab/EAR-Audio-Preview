/**
 * The vendored classic Omnitone script is shipped as-is, so its integrity,
 * licence and notice have to be checked without building a VSIX: a rebuild that
 * silently swaps the file would otherwise only fail at `npm run ci`'s audit step.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dir = path.join(root, "third-party", "omnitone");
const scriptPath = path.join(dir, "omnitone.min.js");
const noticePath = path.join(dir, "NOTICE.md");

test("the vendored Omnitone script is present and pinned by NOTICE.md", () => {
  const bytes = fs.readFileSync(scriptPath);
  const digest = crypto.createHash("sha256").update(bytes).digest("hex");
  const notice = fs.readFileSync(noticePath, "utf8");
  assert.ok(
    notice.includes(digest),
    `NOTICE.md must pin the current SHA-256 (${digest})`,
  );
  assert.match(
    notice,
    new RegExp(`${bytes.length} bytes`),
    "NOTICE.md must pin the current file size",
  );
});

test("the vendored script keeps its Apache-2.0 header and version", () => {
  const text = fs.readFileSync(scriptPath, "utf8");
  assert.match(text.slice(0, 400), /Apache License/);
  assert.match(text.slice(0, 200), /Copyright 2016 Google Inc\./);
  // The release the notice pins, not just any build.
  assert.match(text, /Version 1\.3\.0/);
});

test("the embedded HRIR payload is present and no network fetch is required", () => {
  const text = fs.readFileSync(scriptPath, "utf8");
  // The 1.3.0 bundle carries its HRIRs as Base64 WAV data inside the script.
  assert.match(text, /UklGRiQEAABXQVZF/);
  assert.doesNotMatch(text, /https?:\/\/[^"']*\.wav/i);
  assert.match(fs.readFileSync(noticePath, "utf8"), /HRIR/);
});

test("licence and provenance files ship beside the script", () => {
  for (const name of [
    "Apache-2.0.txt",
    "LICENSE-pano-player.txt",
    "NOTICE.md",
  ]) {
    assert.ok(fs.existsSync(path.join(dir, name)), `missing ${name}`);
  }
  const apache = fs.readFileSync(path.join(dir, "Apache-2.0.txt"), "utf8");
  assert.match(apache, /Apache License\s+Version 2\.0/);
  const mit = fs.readFileSync(
    path.join(dir, "LICENSE-pano-player.txt"),
    "utf8",
  );
  assert.match(mit, /MIT License/);
});

test("the notice documents provenance, the CSP patch and the licence split", () => {
  const notice = fs.readFileSync(noticePath, "utf8");
  assert.match(notice, /pano-player/);
  assert.match(notice, /18e851a7f7968b00f44baf3fe161b5838879c3e8/);
  assert.match(notice, /Content-Security-Policy|CSP/);
  // The single documented change must stay the only one.
  assert.match(notice, /_rejectHandler=function\(\)\{\}/);
  assert.match(notice, /LICENSE-pano-player\.txt/);
});

test("the shipped file is not an LFS pointer or a rewritten bundle", () => {
  const bytes = fs.readFileSync(scriptPath);
  // A git-lfs pointer is a tiny ASCII text file with three lines.
  assert.ok(bytes.length > 40_000, "script is suspiciously small");
  assert.ok(
    !bytes.subarray(0, 60).toString("utf8").startsWith("version https://"),
    "script must not be a Git LFS pointer",
  );
  // A single IIFE assignment is what makes this the classic script build; an
  // ES module or a re-minified copy would not have it.
  assert.match(
    bytes.toString("utf8"),
    /var Omnitone=function\(\)\{/,
    "script must remain the classic Omnitone IIFE build",
  );
});
