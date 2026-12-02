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

async function listPagesDistFiles(distDir) {
  const entries = await fs
    .readdir(distDir, { withFileTypes: true })
    .catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
  const files = entries
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name !== "extension.js" &&
        (entry.name.endsWith(".js") || entry.name.endsWith(".wasm")),
    )
    .map((entry) => entry.name);
  const missing = [
    "audioPreview.js",
    "stftWorker.js",
    "sequenceWorker.js",
    "loudness.worklet.js",
    "essentia-wasm.web.wasm",
  ].filter((file) => !files.includes(file));
  // Webpack gives the async ebur128 WASM module a content-hashed filename.
  if (!files.some((file) => file.endsWith(".module.wasm"))) {
    missing.push("*.module.wasm");
  }
  if (missing.length > 0) {
    throw new Error(
      `Missing required Pages assets in ${distDir}: ${missing.join(", ")}. Run npm run vscode:prepublish before staging Pages.`,
    );
  }
  return files;
}

export async function buildPagesSite(
  outDir = path.join(root, "_site"),
  { distDir = path.join(root, "dist") } = {},
) {
  const copiedDist = await listPagesDistFiles(distDir);
  const demoDir = path.join(root, "examples/standalone-demo");

  await fs.rm(outDir, { recursive: true, force: true });
  await copyTree(demoDir, outDir);

  const outDistDir = path.join(outDir, "dist");
  await fs.mkdir(outDistDir, { recursive: true });
  for (const file of copiedDist) {
    await fs.copyFile(path.join(distDir, file), path.join(outDistDir, file));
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
