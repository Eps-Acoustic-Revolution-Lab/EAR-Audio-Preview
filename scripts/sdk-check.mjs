import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  sdkBugsUrl,
  sdkEngines,
  sdkName,
  sdkPackages,
  sdkPublishOrder,
  sdkRepositoryUrl,
  sdkRepositoryWebUrl,
  sdkVersion,
} from "./sdk-config.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const consumer = await fs.mkdtemp(path.join(os.tmpdir(), "ear-sdk-consumer-"));
try {
  await fs.writeFile(
    path.join(consumer, "package.json"),
    '{"private":true,"type":"module"}\n',
  );
  const names = sdkPublishOrder;
  assert.deepEqual(
    [...names].sort(),
    [...Object.keys(sdkPackages), "theme"].sort(),
    "sdkPublishOrder must match sdkPackages + theme",
  );
  const tarballs = names.map((name) =>
    path.join(
      root,
      "artifacts/sdk-tarballs",
      `ear-audio-${name}-${sdkVersion}.tgz`,
    ),
  );
  execFileSync(
    "npm",
    ["install", "--ignore-scripts", "--no-audit", "--no-fund", ...tarballs],
    { cwd: consumer, stdio: "inherit" },
  );
  await fs.writeFile(
    path.join(consumer, "check.mjs"),
    names.map((name) => `await import('${sdkName(name)}');`).join("\n") +
      "\nawait import('@ear-audio/core/settings');\n",
  );
  execFileSync(process.execPath, ["check.mjs"], {
    cwd: consumer,
    stdio: "inherit",
  });
  for (const name of names) {
    const manifest = JSON.parse(
      await fs.readFile(
        path.join(consumer, "node_modules", sdkName(name), "package.json"),
        "utf8",
      ),
    );
    assert.equal(manifest.type, "module");
    assert.equal(manifest.version, sdkVersion);
    assert.ok(
      typeof manifest.description === "string" &&
        manifest.description.trim().length > 0,
      `${name} must declare a description`,
    );
    assert.deepEqual(manifest.repository, {
      type: "git",
      url: sdkRepositoryUrl,
      directory: `packages/${name}`,
    });
    assert.equal(
      manifest.homepage,
      `${sdkRepositoryWebUrl}/tree/main/packages/${name}#readme`,
    );
    assert.deepEqual(manifest.bugs, { url: sdkBugsUrl });
    assert.ok(
      Array.isArray(manifest.keywords) && manifest.keywords.includes(name),
      `${name} must declare keywords including "${name}"`,
    );
    assert.deepEqual(manifest.engines, sdkEngines);
    assert.deepEqual(manifest.publishConfig, { access: "public" });
    for (const [depName, depVersion] of Object.entries(
      manifest.dependencies ?? {},
    )) {
      if (depName.startsWith("@ear-audio/")) {
        assert.equal(
          depVersion,
          sdkVersion,
          `${name} dependency ${depName} must match exact sdkVersion ${sdkVersion}`,
        );
      }
    }
    const script = await fs.readFile(
      path.join(consumer, "node_modules", sdkName(name), "dist/index.js"),
      "utf8",
    );
    assert(
      !/acquireVsCodeApi|PlayerService|essentia\.js/.test(script),
      `${name} includes a host dependency`,
    );
  }
  const source = names
    .map(
      (name) =>
        `import * as ${name.replaceAll("-", "_")} from '${sdkName(name)}';`,
    )
    .join("\n");
  await fs.writeFile(path.join(consumer, "check.ts"), source);
  execFileSync(
    process.execPath,
    [
      path.join(root, "node_modules/typescript/bin/tsc"),
      "--noEmit",
      "--strict",
      "--module",
      "nodenext",
      "--moduleResolution",
      "nodenext",
      "--target",
      "es2020",
      "--lib",
      "es2020,dom",
      "check.ts",
    ],
    { cwd: consumer, stdio: "inherit" },
  );
  // Every declared subpath must resolve, and its declaration must typecheck in the
  // installed package. A runtime import alone accepts a stale `types` path, which is
  // exactly the failure a module move causes, so both checks run.
  const subpathImports = [];
  const subpathSpecifiers = [];
  for (const name of new Set(names)) {
    const manifest = JSON.parse(
      await fs.readFile(
        path.join(root, "packages", name, "package.json"),
        "utf8",
      ),
    );
    for (const [subpath, target] of Object.entries(manifest.exports ?? {})) {
      if (subpath === "." || subpath.endsWith(".css")) continue;
      assert.ok(
        typeof target === "object" && target.types,
        `${sdkName(name)}${subpath.slice(1)} must declare a "types" target`,
      );
      const specifier = sdkName(name) + subpath.slice(1);
      subpathImports.push(`await import('${specifier}');`);
      subpathSpecifiers.push(specifier);
    }
  }
  // An empty list would make the subpath checks below pass without checking anything.
  assert.ok(
    subpathSpecifiers.length > 0,
    "No declared SDK subpaths were found; the exports map or package list changed",
  );
  await fs.writeFile(
    path.join(consumer, "subpaths.mjs"),
    subpathImports.join("\n") + "\n",
  );
  execFileSync(process.execPath, ["subpaths.mjs"], {
    cwd: consumer,
    stdio: "inherit",
  });
  await fs.writeFile(
    path.join(consumer, "subpaths.ts"),
    subpathSpecifiers
      .map(
        (specifier, index) =>
          `import * as subpath${index} from '${specifier}';\nexport const used${index} = [subpath${index}];`,
      )
      .join("\n") + "\n",
  );
  execFileSync(
    process.execPath,
    [
      path.join(root, "node_modules/typescript/bin/tsc"),
      "--noEmit",
      "--strict",
      "--module",
      "nodenext",
      "--moduleResolution",
      "nodenext",
      "--target",
      "es2020",
      "--lib",
      "es2020,dom",
      "subpaths.ts",
    ],
    { cwd: consumer, stdio: "inherit" },
  );
  console.log(
    "SDK tarballs install, import without DOM, resolve every declared subpath, and typecheck in an isolated consumer.",
  );
} finally {
  await fs.rm(consumer, { recursive: true, force: true });
}
