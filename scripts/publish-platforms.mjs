import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  VALID_TARGETS,
  auditVsix,
  readVsixMetadata,
} from "./package-audit.mjs";

const validTargetSet = new Set(VALID_TARGETS);

export function parsePublishArgs(args) {
  const inputs = [];
  let dryRun = false;
  let marketplace = false;
  let openvsx = false;
  let skipAudit = false;
  let skipDuplicate = false;
  let expectedTargets = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--marketplace") {
      marketplace = true;
      continue;
    }
    if (arg === "--openvsx") {
      openvsx = true;
      continue;
    }
    if (arg === "--skip-audit") {
      skipAudit = true;
      continue;
    }
    if (arg === "--skip-duplicate") {
      skipDuplicate = true;
      continue;
    }
    if (arg === "--expected-targets" || arg.startsWith("--expected-targets=")) {
      const raw = arg.includes("=")
        ? arg.slice(arg.indexOf("=") + 1)
        : args[++i];
      if (!raw) {
        throw new Error("Missing value for --expected-targets");
      }
      const list = raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (list.length === 0) {
        throw new Error("--expected-targets must list at least one target");
      }
      for (const t of list) {
        if (!validTargetSet.has(t)) {
          throw new Error(
            `Unknown target "${t}" in --expected-targets. Valid targets: ${VALID_TARGETS.join(", ")}`,
          );
        }
      }
      expectedTargets = Array.from(new Set(list)).sort();
      continue;
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    }
    inputs.push(arg);
  }

  if (inputs.length === 0) {
    throw new Error(
      "Usage: node scripts/publish-platforms.mjs <vsix-dir-or-files...> [--dry-run] [--marketplace] [--openvsx] [--expected-targets <csv>] [--skip-audit] [--skip-duplicate]",
    );
  }

  if (!marketplace && !openvsx) {
    marketplace = true;
    openvsx = true;
  }

  return {
    inputs,
    dryRun,
    marketplace,
    openvsx,
    skipAudit,
    skipDuplicate,
    expectedTargets,
  };
}

export function collectVsixPaths(inputs) {
  const discovered = [];
  const seen = new Set();

  for (const input of inputs) {
    const resolved = path.resolve(input);
    let stats;
    try {
      stats = fs.statSync(resolved);
    } catch (error) {
      throw new Error(
        `Input path does not exist: "${resolved}" (${error instanceof Error ? error.message : String(error)})`,
      );
    }
    if (stats.isDirectory()) {
      const entries = fs
        .readdirSync(resolved)
        .filter((name) => name.toLowerCase().endsWith(".vsix"))
        .sort();
      for (const entry of entries) {
        const full = path.join(resolved, entry);
        if (!seen.has(full)) {
          seen.add(full);
          discovered.push(full);
        }
      }
    } else if (stats.isFile()) {
      if (!resolved.toLowerCase().endsWith(".vsix")) {
        throw new Error(`Expected a .vsix file, got "${resolved}"`);
      }
      if (!seen.has(resolved)) {
        seen.add(resolved);
        discovered.push(resolved);
      }
    } else {
      throw new Error(`Unsupported input path: "${resolved}"`);
    }
  }

  if (discovered.length === 0) {
    throw new Error(
      `No .vsix files found in: ${inputs.map((p) => path.resolve(p)).join(", ")}`,
    );
  }

  return discovered.sort();
}

export function validatePublishBatch(items, options = {}) {
  const { expectedTargets = null } = options;
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("At least one VSIX package is required for publishing.");
  }

  const first = items[0];
  const universalItems = [];
  const platformItems = [];
  const seenTargets = new Map();

  for (const item of items) {
    if (
      item.publisher !== first.publisher ||
      item.id !== first.id ||
      item.version !== first.version
    ) {
      throw new Error(
        `Mismatched extension identity/version in batch: ${first.packageName} is ${first.publisher}.${first.id}@${first.version}, but ${item.packageName} is ${item.publisher}.${item.id}@${item.version}`,
      );
    }
    if (!item.targetPlatform) {
      universalItems.push(item);
      continue;
    }
    if (!validTargetSet.has(item.targetPlatform)) {
      throw new Error(
        `Unsupported TargetPlatform "${item.targetPlatform}" in ${item.packageName}. Valid targets: ${VALID_TARGETS.join(", ")}`,
      );
    }
    if (seenTargets.has(item.targetPlatform)) {
      throw new Error(
        `Duplicate TargetPlatform "${item.targetPlatform}" found in ${seenTargets.get(item.targetPlatform)} and ${item.packageName}`,
      );
    }
    seenTargets.set(item.targetPlatform, item.packageName);
    platformItems.push(item);
  }

  if (universalItems.length > 0 && platformItems.length > 0) {
    throw new Error(
      `Cannot mix universal VSIX (${universalItems.map((i) => i.packageName).join(", ")}) with target-specific VSIXs (${platformItems.map((i) => `${i.packageName} [${i.targetPlatform}]`).join(", ")}). Remove the universal VSIX before publishing platform packages.`,
    );
  }

  if (universalItems.length > 1) {
    throw new Error(
      `Found multiple universal VSIXs: ${universalItems.map((i) => i.packageName).join(", ")}`,
    );
  }

  if (expectedTargets) {
    const actualTargets = Array.from(seenTargets.keys()).sort();
    const missing = expectedTargets.filter((t) => !seenTargets.has(t));
    const extra = actualTargets.filter((t) => !expectedTargets.includes(t));
    if (missing.length > 0 || extra.length > 0) {
      const details = [];
      if (missing.length > 0) {
        details.push(`missing: ${missing.join(", ")}`);
      }
      if (extra.length > 0) {
        details.push(`unexpected: ${extra.join(", ")}`);
      }
      throw new Error(
        `Platform target set mismatch (${details.join("; ")}). Expected: ${expectedTargets.join(", ")}.`,
      );
    }
  }

  return [...items].sort((a, b) =>
    (a.targetPlatform ?? "universal").localeCompare(
      b.targetPlatform ?? "universal",
    ),
  );
}

export function buildPublishPlan(sortedItems, options) {
  const { marketplace, openvsx, skipDuplicate } = options;
  const require = createRequire(import.meta.url);
  let vsceBin = null;
  try {
    vsceBin = require.resolve("@vscode/vsce/vsce");
  } catch {
    vsceBin = null;
  }
  const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";
  const steps = [];

  for (const item of sortedItems) {
    if (marketplace) {
      const command = vsceBin ? process.execPath : npxCmd;
      const args = vsceBin
        ? [
            vsceBin,
            "publish",
            "--packagePath",
            item.packagePath,
            "--no-dependencies",
          ]
        : [
            "--yes",
            "@vscode/vsce",
            "publish",
            "--packagePath",
            item.packagePath,
            "--no-dependencies",
          ];
      if (skipDuplicate) {
        args.push("--skip-duplicate");
      }
      steps.push({
        registry: "marketplace",
        target: item.targetPlatform ?? "universal",
        packageName: item.packageName,
        command,
        args,
        display: `vsce publish --packagePath ${item.packagePath} --no-dependencies${skipDuplicate ? " --skip-duplicate" : ""}`,
      });
    }
    if (openvsx) {
      const args = ["--yes", "ovsx", "publish", item.packagePath];
      steps.push({
        registry: "openvsx",
        target: item.targetPlatform ?? "universal",
        packageName: item.packageName,
        command: npxCmd,
        args,
        display: `npx --yes ovsx publish ${item.packagePath}`,
      });
    }
  }

  return steps;
}

function runPublish(argv, env = process.env) {
  const options = parsePublishArgs(argv);
  const vsixPaths = collectVsixPaths(options.inputs);
  const items = vsixPaths.map((p) => readVsixMetadata(p));
  const sortedItems = validatePublishBatch(items, {
    expectedTargets: options.expectedTargets,
  });

  if (!options.skipAudit) {
    for (const item of sortedItems) {
      auditVsix(item.packagePath, {
        expectedTarget: item.targetPlatform ?? "universal",
      });
    }
  }

  const plan = buildPublishPlan(sortedItems, options);
  const head = sortedItems[0];
  console.log(
    `Validated ${sortedItems.length} VSIX package(s) for ${head.publisher}.${head.id}@${head.version}:`,
  );
  for (const item of sortedItems) {
    console.log(
      `  - [${item.targetPlatform ?? "universal"}] ${item.packageName} (${(item.archiveBytes / 1048576).toFixed(2)} MiB)`,
    );
  }

  if (options.dryRun) {
    console.log("Dry run — planned publish commands:");
    for (const step of plan) {
      console.log(`  [${step.registry}] (${step.target}) ${step.display}`);
    }
    return 0;
  }

  if (options.marketplace && !env.VSCE_PAT?.trim()) {
    throw new Error(
      "VSCE_PAT environment variable is required to publish to VS Code Marketplace (or use --dry-run / --openvsx).",
    );
  }
  if (options.openvsx && !env.OVSX_PAT?.trim()) {
    throw new Error(
      "OVSX_PAT environment variable is required to publish to Open VSX (or use --dry-run / --marketplace).",
    );
  }

  for (const step of plan) {
    console.log(`Publishing [${step.registry}] (${step.target}): ${step.packageName}`);
    const result = spawnSync(step.command, step.args, {
      stdio: "inherit",
      env,
      shell: process.platform === "win32" && step.command === "npx.cmd",
    });
    if (result.error) {
      throw result.error;
    }
    if ((result.status ?? 1) !== 0) {
      throw new Error(
        `Publish failed for [${step.registry}] ${step.packageName} with exit code ${result.status ?? 1}`,
      );
    }
  }

  console.log(`Published ${plan.length} registry target(s) successfully.`);
  return 0;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    process.exitCode = runPublish(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
