import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const SEMVER_PATTERN =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/;
const SDK_SCOPE = "@ear-audio/";
const DEPENDENCY_SECTIONS = [
  "dependencies",
  "peerDependencies",
  "optionalDependencies",
];

let configImportSeq = 0;

export function validateSemver(version, label = "SDK version") {
  if (typeof version !== "string" || !SEMVER_PATTERN.test(version)) {
    throw new Error(
      `Invalid ${label}: ${JSON.stringify(version)}. Expected strict semver (e.g. 0.1.0 or 0.2.0-beta.1 without leading v).`,
    );
  }
  return version;
}

async function loadSdkConfig(root) {
  const configPath = path.join(root, "scripts/sdk-config.mjs");
  const source = fs.readFileSync(configPath, "utf8");
  const mod = await import(
    `${pathToFileURL(configPath).href}?v=${++configImportSeq}`
  );
  if (!Array.isArray(mod.sdkPublishOrder) || mod.sdkPublishOrder.length === 0) {
    throw new Error("scripts/sdk-config.mjs must export non-empty sdkPublishOrder");
  }
  return { configPath, source, mod };
}

function validatePublishOrder(mod) {
  const order = mod.sdkPublishOrder;
  const seen = new Set();
  for (const name of order) {
    if (typeof name !== "string" || !name) {
      throw new Error(`Invalid package name in sdkPublishOrder: ${name}`);
    }
    if (seen.has(name)) {
      throw new Error(`Duplicate package in sdkPublishOrder: ${name}`);
    }
    seen.add(name);
  }
  if (mod.sdkPackages && typeof mod.sdkPackages === "object") {
    const expected = new Set([...Object.keys(mod.sdkPackages), "theme"]);
    for (const name of expected) {
      if (!seen.has(name)) {
        throw new Error(`sdkPublishOrder is missing package: ${name}`);
      }
    }
    for (const name of seen) {
      if (!expected.has(name)) {
        throw new Error(
          `sdkPublishOrder contains unknown package not in sdkPackages/theme: ${name}`,
        );
      }
    }
  }
  return new Map(order.map((name, index) => [name, index]));
}

export async function checkSdkVersions(root, options = {}) {
  const { mod } = await loadSdkConfig(root);
  const sdkVersion = validateSemver(mod.sdkVersion, "sdkVersion");

  if (options.expect !== undefined) {
    const expected = validateSemver(options.expect, "expected version");
    if (sdkVersion !== expected) {
      throw new Error(
        `SDK version mismatch: sdk-config.mjs has ${sdkVersion}, expected ${expected}`,
      );
    }
  }

  const orderIndex = validatePublishOrder(mod);
  const expectedRepoUrl = mod.sdkRepositoryUrl;
  const expectedBugsUrl = mod.sdkBugsUrl;

  for (const [index, name] of mod.sdkPublishOrder.entries()) {
    const manifestPath = path.join(root, "packages", name, "package.json");
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`Missing SDK manifest: packages/${name}/package.json`);
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const expectedName = `${SDK_SCOPE}${name}`;
    if (manifest.name !== expectedName) {
      throw new Error(
        `packages/${name}/package.json name must be ${expectedName}, found ${manifest.name}`,
      );
    }
    if (manifest.version !== sdkVersion) {
      throw new Error(
        `packages/${name}/package.json version ${manifest.version} does not match sdkVersion ${sdkVersion}`,
      );
    }

    for (const section of DEPENDENCY_SECTIONS) {
      const deps = manifest[section];
      if (!deps || typeof deps !== "object") continue;
      for (const [depName, depVersion] of Object.entries(deps)) {
        if (!depName.startsWith(SDK_SCOPE)) continue;
        if (depVersion !== sdkVersion) {
          throw new Error(
            `packages/${name}/package.json ${section}.${depName} must be exact "${sdkVersion}", found "${depVersion}"`,
          );
        }
        const depPkg = depName.slice(SDK_SCOPE.length);
        const depOrder = orderIndex.get(depPkg);
        if (depOrder === undefined) {
          throw new Error(
            `packages/${name}/package.json depends on unknown internal package ${depName}`,
          );
        }
        if (depOrder >= index) {
          throw new Error(
            `Topological publish order violation: ${expectedName} (index ${index}) depends on ${depName} (index ${depOrder})`,
          );
        }
      }
    }

    if (
      typeof manifest.description !== "string" ||
      manifest.description.trim().length === 0
    ) {
      throw new Error(`packages/${name}/package.json is missing description`);
    }
    if (
      manifest.repository?.type !== "git" ||
      typeof manifest.repository?.url !== "string" ||
      !manifest.repository.url ||
      (expectedRepoUrl && manifest.repository.url !== expectedRepoUrl) ||
      manifest.repository?.directory !== `packages/${name}`
    ) {
      throw new Error(
        `packages/${name}/package.json has invalid repository metadata`,
      );
    }
    if (
      typeof manifest.homepage !== "string" ||
      manifest.homepage.trim().length === 0
    ) {
      throw new Error(`packages/${name}/package.json is missing homepage`);
    }
    if (
      typeof manifest.bugs?.url !== "string" ||
      !manifest.bugs.url ||
      (expectedBugsUrl && manifest.bugs.url !== expectedBugsUrl)
    ) {
      throw new Error(`packages/${name}/package.json is missing bugs.url`);
    }
    if (!Array.isArray(manifest.keywords) || manifest.keywords.length === 0) {
      throw new Error(`packages/${name}/package.json is missing keywords`);
    }
    if (
      typeof manifest.engines?.node !== "string" ||
      manifest.engines.node.trim().length === 0
    ) {
      throw new Error(`packages/${name}/package.json is missing engines.node`);
    }
    if (manifest.publishConfig?.access !== "public") {
      throw new Error(
        `packages/${name}/package.json must set publishConfig.access = "public"`,
      );
    }
  }

  return {
    version: sdkVersion,
    packages: [...mod.sdkPublishOrder],
  };
}

export async function updateSdkVersions(root, nextVersion, options = {}) {
  const version = validateSemver(nextVersion, "new SDK version");
  const { configPath, source, mod } = await loadSdkConfig(root);
  validatePublishOrder(mod);

  const versionDeclPattern =
    /(export\s+const\s+sdkVersion\s*=\s*")([^"]+)(";)/;
  if (!versionDeclPattern.test(source)) {
    throw new Error(
      "Could not find `export const sdkVersion = \"...\";` in scripts/sdk-config.mjs",
    );
  }
  const updatedConfig = source.replace(versionDeclPattern, `$1${version}$3`);
  fs.writeFileSync(configPath, updatedConfig);

  const updatedManifests = [];
  for (const name of mod.sdkPublishOrder) {
    const manifestPath = path.join(root, "packages", name, "package.json");
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`Missing SDK manifest: packages/${name}/package.json`);
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.version = version;
    for (const section of DEPENDENCY_SECTIONS) {
      const deps = manifest[section];
      if (!deps || typeof deps !== "object") continue;
      for (const depName of Object.keys(deps)) {
        if (depName.startsWith(SDK_SCOPE)) {
          deps[depName] = version;
        }
      }
    }
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    updatedManifests.push(`packages/${name}/package.json`);
  }

  if (options.build) {
    execFileSync(process.execPath, [path.join(root, "scripts/sdk-build.mjs")], {
      cwd: root,
      stdio: "inherit",
    });
  }

  return {
    version,
    updatedManifests,
  };
}

export function parseArgs(argv) {
  let check = false;
  let build = false;
  let expect;
  let positionalVersion;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check") {
      check = true;
    } else if (arg === "--build") {
      build = true;
    } else if (arg === "--expect") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("Missing value for --expect");
      }
      expect = next;
      i += 1;
    } else if (arg.startsWith("--expect=")) {
      expect = arg.slice("--expect=".length);
      if (!expect) {
        throw new Error("Missing value for --expect");
      }
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (positionalVersion === undefined) {
      positionalVersion = arg;
    } else {
      throw new Error(`Unexpected extra argument: ${arg}`);
    }
  }

  if (check && positionalVersion !== undefined) {
    throw new Error("Cannot combine --check with a new version argument");
  }
  if (expect !== undefined && positionalVersion !== undefined) {
    throw new Error("Cannot combine --expect with a new version argument");
  }

  return {
    mode: positionalVersion !== undefined ? "update" : "check",
    version: positionalVersion,
    expect,
    build,
  };
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.mode === "update") {
    const result = await updateSdkVersions(root, parsed.version, {
      build: parsed.build,
    });
    const verified = await checkSdkVersions(root, { expect: result.version });
    console.log(
      `Updated ${verified.packages.length} SDK packages to ${verified.version}${parsed.build ? " (rebuilt)" : ""}.`,
    );
  } else {
    const verified = await checkSdkVersions(root, { expect: parsed.expect });
    console.log(
      `Verified ${verified.packages.length} SDK packages at lockstep version ${verified.version} in topological publish order.`,
    );
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
