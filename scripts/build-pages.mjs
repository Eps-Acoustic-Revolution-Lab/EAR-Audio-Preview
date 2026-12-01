import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function resolveOutDir(argv) {
  const outIdx = argv.indexOf("--out");
  if (outIdx >= 0) {
    const raw = argv[outIdx + 1];
    if (!raw) {
      throw new Error("Missing path after --out");
    }
    return path.resolve(root, raw);
  }
  return path.join(root, "_site");
}

async function copyTree(srcDir, destDir) {
  await fs.mkdir(destDir, { recursive: true });
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      await copyTree(srcPath, destPath);
    } else if (entry.isFile()) {
      await fs.copyFile(srcPath, destPath);
    }
  }
}

export async function buildPagesSite(outDir = path.join(root, "_site")) {
  const distDir = path.join(root, "dist");
  const demoDir = path.join(root, "examples/standalone-demo");

  for (const required of [
    "audioPreview.js",
    "stftWorker.js",
    "sequenceWorker.js",
    "loudness.worklet.js",
    "essentia-wasm.web.wasm",
  ]) {
    await fs.access(path.join(distDir, required));
  }

  await fs.rm(outDir, { recursive: true, force: true });
  await copyTree(demoDir, outDir);

  const outDistDir = path.join(outDir, "dist");
  await fs.mkdir(outDistDir, { recursive: true });
  const distEntries = await fs.readdir(distDir, { withFileTypes: true });
  const copiedDist = [];
  for (const entry of distEntries) {
    if (!entry.isFile()) continue;
    if (entry.name === "extension.js" || entry.name.endsWith(".map")) continue;
    if (!entry.name.endsWith(".js") && !entry.name.endsWith(".wasm")) continue;
    await fs.copyFile(
      path.join(distDir, entry.name),
      path.join(outDistDir, entry.name),
    );
    copiedDist.push(entry.name);
  }

  await copyTree(
    path.join(root, "third-party/omnitone"),
    path.join(outDir, "third-party/omnitone"),
  );
  await fs.mkdir(path.join(outDir, "third-party/aac"), { recursive: true });
  for (const notice of ["NOTICE.txt", "LGPL-3.0.txt", "GPL-3.0.txt"]) {
    await fs.copyFile(
      path.join(root, "third-party/aac", notice),
      path.join(outDir, "third-party/aac", notice),
    );
  }
  await fs.copyFile(path.join(root, "LICENSE"), path.join(outDir, "LICENSE"));
  await fs.copyFile(
    path.join(root, "ear_audio.png"),
    path.join(outDir, "ear_audio.png"),
  );

  const indexPath = path.join(outDir, "index.html");
  let html = await fs.readFile(indexPath, "utf8");
  if (!html.includes("../../dist/audioPreview.js")) {
    throw new Error("Expected ../../dist/audioPreview.js in demo index.html");
  }
  html = html
    .replaceAll("../../dist/audioPreview.js", "./dist/audioPreview.js")
    .replaceAll("../../ear_audio.png", "./ear_audio.png");
  await fs.writeFile(indexPath, html, "utf8");

  await fs.writeFile(path.join(outDir, ".nojekyll"), "", "utf8");

  return { outDir, copiedDist };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const target = resolveOutDir(process.argv.slice(2));
  const result = await buildPagesSite(target);
  console.log(
    `Built GitHub Pages bundle at ${path.relative(root, result.outDir) || "."} (${result.copiedDist.length} dist assets)`,
  );
}
