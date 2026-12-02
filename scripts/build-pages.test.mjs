import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { buildPagesSite } from "./build-pages.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const browserAssets = [
  "audioPreview.js",
  "stftWorker.js",
  "sequenceWorker.js",
  "loudness.worklet.js",
  "essentia-wasm.web.wasm",
  "fixturehash.module.wasm",
];

function createPagesFixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ear-pages-site-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const distDir = path.join(tmp, "dist");
  fs.mkdirSync(distDir);
  for (const file of browserAssets) {
    fs.writeFileSync(path.join(distDir, file), `fixture ${file}\n`);
  }
  return { distDir, outDir: path.join(tmp, "site") };
}

test("pages.yml builds production assets, assembles _site, and deploys to GitHub Pages", () => {
  const workflow = yaml.load(
    fs.readFileSync(path.join(root, ".github/workflows/pages.yml"), "utf8"),
  );
  assert.ok(workflow.on?.push?.branches?.includes("main"));
  assert.ok(workflow.on?.workflow_dispatch !== undefined);
  assert.equal(workflow.permissions?.pages, "write");
  assert.equal(workflow.permissions?.["id-token"], "write");

  const buildSteps = workflow.jobs?.build?.steps ?? [];
  const build = buildSteps.findIndex((step) =>
    /npm run vscode:prepublish/.test(step.run ?? ""),
  );
  const stage = buildSteps.findIndex((step) =>
    /scripts\/build-pages\.mjs --out _site\b/.test(step.run ?? ""),
  );
  const upload = buildSteps.findIndex((step) =>
    step.uses?.startsWith("actions/upload-pages-artifact@"),
  );
  assert.ok(build >= 0 && build < stage && stage < upload);
  assert.equal(buildSteps[upload].with?.path, "_site");
  assert.ok(
    buildSteps.some((step) =>
      step.uses?.startsWith("actions/configure-pages@"),
    ),
  );

  assert.equal(workflow.jobs?.deploy?.needs, "build");
  const deployUses = (workflow.jobs?.deploy?.steps ?? [])
    .map((step) => step.uses)
    .filter((u) => typeof u === "string");
  assert.ok(deployUses.some((u) => u.startsWith("actions/deploy-pages@")));
});

test("buildPagesSite stages browser fixtures, omitting host bundles and source maps", async (t) => {
  const { distDir, outDir } = createPagesFixture(t);
  fs.mkdirSync(path.join(distDir, "web"));
  for (const file of [
    "extension.js",
    "web/extension.js",
    "audioPreview.js.map",
    "ignored.txt",
  ]) {
    fs.writeFileSync(path.join(distDir, file), "not for Pages\n");
  }
  const extraWorker = "extraWorker.js";
  fs.writeFileSync(path.join(distDir, extraWorker), `fixture ${extraWorker}\n`);

  const result = await buildPagesSite(outDir, { distDir });
  const expectedDist = [...browserAssets, extraWorker].sort();
  assert.deepEqual(result.copiedDist.sort(), expectedDist);
  assert.deepEqual(
    fs.readdirSync(path.join(outDir, "dist")).sort(),
    expectedDist,
  );
  for (const file of expectedDist) {
    assert.equal(
      fs.readFileSync(path.join(outDir, "dist", file), "utf8"),
      `fixture ${file}\n`,
    );
  }
  for (const file of [
    ".nojekyll",
    "styles/demo.css",
    "scripts/lineField.js",
    "scripts/signalFixtures.js",
    "scripts/demoApp.js",
    "ear_audio.png",
    "third-party/omnitone/omnitone.min.js",
    "third-party/aac/NOTICE.txt",
    "third-party/aac/LGPL-3.0.txt",
    "third-party/aac/GPL-3.0.txt",
    "LICENSE",
  ]) {
    assert.ok(fs.existsSync(path.join(outDir, file)), `${file} is staged`);
  }

  const html = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
  assert.ok(!html.includes("../../dist/"));
  assert.ok(!html.includes("../../ear_audio.png"));
  assert.ok(html.includes("./dist/audioPreview.js"));
  assert.ok(html.includes("./ear_audio.png"));
});

test("buildPagesSite rejects a missing entry bundle before creating the site", async (t) => {
  const { distDir, outDir } = createPagesFixture(t);
  const entry = path.join(distDir, "audioPreview.js");
  fs.rmSync(entry);
  fs.mkdirSync(entry);
  await assert.rejects(
    buildPagesSite(outDir, { distDir }),
    /Missing required Pages assets.*audioPreview\.js.*npm run vscode:prepublish/,
  );
  assert.equal(fs.existsSync(outDir), false);
});

test("buildPagesSite rejects a missing async WASM module before replacing the site", async (t) => {
  const { distDir, outDir } = createPagesFixture(t);
  fs.rmSync(path.join(distDir, "fixturehash.module.wasm"));
  fs.mkdirSync(outDir);
  fs.writeFileSync(path.join(outDir, "index.html"), "previous site\n");
  await assert.rejects(
    buildPagesSite(outDir, { distDir }),
    /Missing required Pages assets.*\*\.module\.wasm.*npm run vscode:prepublish/,
  );
  assert.equal(
    fs.readFileSync(path.join(outDir, "index.html"), "utf8"),
    "previous site\n",
  );
});

test("VSIX packaging ignores _site and package-audit rejects _site leakage", () => {
  const vscodeignore = fs.readFileSync(
    path.join(root, ".vscodeignore"),
    "utf8",
  );
  assert.match(vscodeignore, /^_site\/\*\*$/m);
  const auditScript = fs.readFileSync(
    path.join(root, "scripts/package-audit.mjs"),
    "utf8",
  );
  assert.match(auditScript, /\b_site\b/);
});
