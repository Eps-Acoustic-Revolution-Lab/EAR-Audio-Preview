import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { buildPagesSite } from "./build-pages.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

test("pages.yml builds production assets, assembles _site, and deploys to GitHub Pages", () => {
  const workflow = yaml.load(
    fs.readFileSync(path.join(root, ".github/workflows/pages.yml"), "utf8"),
  );
  assert.ok(workflow.on?.push?.branches?.includes("main"));
  assert.ok(workflow.on?.workflow_dispatch !== undefined);
  assert.equal(workflow.permissions?.pages, "write");
  assert.equal(workflow.permissions?.["id-token"], "write");

  const buildSteps = workflow.jobs?.build?.steps ?? [];
  const runs = buildSteps
    .map((step) => step.run)
    .filter((run) => typeof run === "string")
    .join("\n");
  assert.match(runs, /npm run vscode:prepublish/);
  assert.match(runs, /scripts\/build-pages\.mjs/);

  const uses = buildSteps
    .map((step) => step.uses)
    .filter((u) => typeof u === "string");
  assert.ok(uses.some((u) => u.startsWith("actions/configure-pages@")));
  assert.ok(uses.some((u) => u.startsWith("actions/upload-pages-artifact@")));

  const deployUses = (workflow.jobs?.deploy?.steps ?? [])
    .map((step) => step.uses)
    .filter((u) => typeof u === "string");
  assert.ok(deployUses.some((u) => u.startsWith("actions/deploy-pages@")));
});

test("buildPagesSite assembles a self-contained static bundle excluding host-only assets", async () => {
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "ear-pages-site-"));
  try {
    const result = await buildPagesSite(tmpOut);
    assert.ok(fs.existsSync(path.join(tmpOut, ".nojekyll")));
    assert.ok(fs.existsSync(path.join(tmpOut, "index.html")));
    assert.ok(fs.existsSync(path.join(tmpOut, "styles/demo.css")));
    assert.ok(fs.existsSync(path.join(tmpOut, "scripts/lineField.js")));
    assert.ok(fs.existsSync(path.join(tmpOut, "scripts/signalFixtures.js")));
    assert.ok(fs.existsSync(path.join(tmpOut, "scripts/demoApp.js")));
    assert.ok(fs.existsSync(path.join(tmpOut, "ear_audio.png")));
    assert.ok(fs.existsSync(path.join(tmpOut, "dist/audioPreview.js")));
    assert.ok(fs.existsSync(path.join(tmpOut, "dist/stftWorker.js")));
    assert.ok(fs.existsSync(path.join(tmpOut, "dist/sequenceWorker.js")));
    assert.ok(fs.existsSync(path.join(tmpOut, "dist/loudness.worklet.js")));
    assert.ok(fs.existsSync(path.join(tmpOut, "dist/essentia-wasm.web.wasm")));
    assert.ok(
      fs.existsSync(
        path.join(tmpOut, "third-party/omnitone/omnitone.min.js"),
      ),
    );
    assert.equal(fs.existsSync(path.join(tmpOut, "dist/extension.js")), false);
    assert.equal(fs.existsSync(path.join(tmpOut, "dist/web")), false);
    assert.ok(
      result.copiedDist.some((file) => file.endsWith(".module.wasm")),
      "async ebur128 module wasm must be copied into _site/dist",
    );

    const html = fs.readFileSync(path.join(tmpOut, "index.html"), "utf8");
    assert.ok(!html.includes("../../dist/"));
    assert.ok(!html.includes("../../ear_audio.png"));
    assert.ok(html.includes("./dist/audioPreview.js"));
    assert.ok(html.includes("./ear_audio.png"));
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

test("VSIX packaging ignores _site and package-audit rejects _site leakage", () => {
  const vscodeignore = fs.readFileSync(path.join(root, ".vscodeignore"), "utf8");
  assert.match(vscodeignore, /^_site\/\*\*$/m);
  const auditScript = fs.readFileSync(
    path.join(root, "scripts/package-audit.mjs"),
    "utf8",
  );
  assert.match(auditScript, /\b_site\b/);
});
