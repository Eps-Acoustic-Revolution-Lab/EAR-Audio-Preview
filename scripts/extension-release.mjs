import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const start = "<!-- github-showcase:start -->";
const end = "<!-- github-showcase:end -->";
const showcaseLink =
  "[Watch the animated showcase on GitHub](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview#readme)";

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

export function isDesktopTarget(target) {
  return typeof target === "string" && desktopTargetSet.has(target);
}

export function expectedEngineBinaryName(target) {
  return typeof target === "string" && target.startsWith("win32-")
    ? "ear-engine.exe"
    : "ear-engine";
}

export function marketplaceReadme(source) {
  const from = source.indexOf(start);
  const to = source.indexOf(end);
  if (
    from < 0 ||
    to < from ||
    from !== source.lastIndexOf(start) ||
    to !== source.lastIndexOf(end)
  ) {
    throw new Error("README.md must have one ordered GitHub showcase block");
  }
  return source.slice(0, from) + showcaseLink + source.slice(to + end.length);
}

function readFlagValue(args, index, flagName) {
  const token = args[index];
  const eq = token.indexOf("=");
  if (eq >= 0) {
    const value = token.slice(eq + 1);
    if (!value) {
      throw new Error(`Missing value for ${flagName}`);
    }
    return { value, nextIndex: index };
  }
  const value = args[index + 1];
  if (!value || value.startsWith("-")) {
    throw new Error(`Missing value for ${flagName}`);
  }
  return { value, nextIndex: index + 1 };
}

export function parseReleaseArgs(args, env = process.env) {
  let target = null;
  let explicitEngineBin = null;
  let outPath = null;
  const vsceArgs = [];
  const packOptions = {
    dependencies: false,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (
      arg === "--target" ||
      arg === "-t" ||
      arg.startsWith("--target=") ||
      arg.startsWith("-t=")
    ) {
      const parsed = readFlagValue(args, i, "--target");
      target = parsed.value;
      i = parsed.nextIndex;
      vsceArgs.push("--target", target);
      packOptions.target = target;
      continue;
    }
    if (arg === "--engine-bin" || arg.startsWith("--engine-bin=")) {
      const parsed = readFlagValue(args, i, "--engine-bin");
      explicitEngineBin = parsed.value;
      i = parsed.nextIndex;
      continue;
    }
    if (
      arg === "--out" ||
      arg === "-o" ||
      arg.startsWith("--out=") ||
      arg.startsWith("-o=")
    ) {
      const parsed = readFlagValue(args, i, "--out");
      outPath = parsed.value;
      i = parsed.nextIndex;
      vsceArgs.push("--out", outPath);
      packOptions.packagePath = outPath;
      continue;
    }
    if (arg === "--pre-release") {
      vsceArgs.push(arg);
      packOptions.preRelease = true;
      continue;
    }
    if (arg === "--ignore-other-target-folders") {
      vsceArgs.push(arg);
      packOptions.ignoreOtherTargetFolders = true;
      continue;
    }
    if (arg === "--skip-license") {
      vsceArgs.push(arg);
      packOptions.skipLicense = true;
      continue;
    }
    if (arg === "--ignoreFile" || arg.startsWith("--ignoreFile=")) {
      const parsed = readFlagValue(args, i, "--ignoreFile");
      i = parsed.nextIndex;
      vsceArgs.push("--ignoreFile", parsed.value);
      packOptions.ignoreFile = parsed.value;
      continue;
    }
    if (arg === "--changelog-path" || arg.startsWith("--changelog-path=")) {
      const parsed = readFlagValue(args, i, "--changelog-path");
      i = parsed.nextIndex;
      vsceArgs.push("--changelog-path", parsed.value);
      packOptions.changelogPath = parsed.value;
      continue;
    }
    if (arg === "--baseContentUrl" || arg.startsWith("--baseContentUrl=")) {
      const parsed = readFlagValue(args, i, "--baseContentUrl");
      i = parsed.nextIndex;
      vsceArgs.push("--baseContentUrl", parsed.value);
      packOptions.baseContentUrl = parsed.value;
      continue;
    }
    if (arg === "--baseImagesUrl" || arg.startsWith("--baseImagesUrl=")) {
      const parsed = readFlagValue(args, i, "--baseImagesUrl");
      i = parsed.nextIndex;
      vsceArgs.push("--baseImagesUrl", parsed.value);
      packOptions.baseImagesUrl = parsed.value;
      continue;
    }
    if (arg === "--githubBranch" || arg.startsWith("--githubBranch=")) {
      const parsed = readFlagValue(args, i, "--githubBranch");
      i = parsed.nextIndex;
      vsceArgs.push("--githubBranch", parsed.value);
      packOptions.githubBranch = parsed.value;
      continue;
    }
    if (arg === "--gitlabBranch" || arg.startsWith("--gitlabBranch=")) {
      const parsed = readFlagValue(args, i, "--gitlabBranch");
      i = parsed.nextIndex;
      vsceArgs.push("--gitlabBranch", parsed.value);
      packOptions.gitlabBranch = parsed.value;
      continue;
    }
    if (arg === "--no-rewrite-relative-links") {
      vsceArgs.push(arg);
      packOptions.rewriteRelativeLinks = false;
      continue;
    }
    if (arg === "--no-gitHubIssueLinking") {
      vsceArgs.push(arg);
      packOptions.gitHubIssueLinking = false;
      continue;
    }
    if (arg === "--no-gitLabIssueLinking") {
      vsceArgs.push(arg);
      packOptions.gitLabIssueLinking = false;
      continue;
    }
    if (arg === "--allow-missing-repository") {
      vsceArgs.push(arg);
      packOptions.allowMissingRepository = true;
      continue;
    }
    if (arg === "--allow-star-activation") {
      vsceArgs.push(arg);
      packOptions.allowStarActivation = true;
      continue;
    }
    if (arg === "--allow-unused-files-pattern") {
      vsceArgs.push(arg);
      packOptions.allowUnusedFilesPattern = true;
      continue;
    }
    if (arg === "--allow-package-all-secrets") {
      vsceArgs.push(arg);
      packOptions.allowPackageAllSecrets = true;
      continue;
    }
    if (arg === "--allow-package-env-file") {
      vsceArgs.push(arg);
      packOptions.allowPackageEnvFile = true;
      continue;
    }
    if (arg === "--follow-symlinks") {
      vsceArgs.push(arg);
      packOptions.followSymlinks = true;
      continue;
    }
    if (arg === "--no-dependencies") {
      packOptions.dependencies = false;
      continue;
    }
    if (arg === "--dependencies") {
      vsceArgs.push(arg);
      packOptions.dependencies = true;
      continue;
    }
    vsceArgs.push(arg);
  }

  if (target !== null && !validTargetSet.has(target)) {
    throw new Error(
      `Unsupported --target "${target}". Valid targets: ${VALID_TARGETS.join(", ")}`,
    );
  }

  const envEngineBin = env?.EAR_ENGINE_STAGE_BIN?.trim() || null;
  let engineBin = null;
  if (isDesktopTarget(target)) {
    engineBin = explicitEngineBin ?? envEngineBin;
    if (!engineBin) {
      throw new Error(
        `Desktop target "${target}" requires --engine-bin <path> (or EAR_ENGINE_STAGE_BIN) pointing to the compiled ${expectedEngineBinaryName(target)} binary.`,
      );
    }
  } else if (explicitEngineBin) {
    throw new Error(
      `--engine-bin cannot be used with target "${target ?? "universal"}"; native binaries are only packaged for desktop targets (${DESKTOP_TARGETS.join(", ")}).`,
    );
  }

  return {
    target,
    engineBin,
    outPath,
    vsceArgs,
    packOptions,
  };
}

export function validateEngineBinary(engineBinPath) {
  const resolved = path.resolve(engineBinPath);
  let stats;
  try {
    stats = statSync(resolved);
  } catch (error) {
    throw new Error(
      `Engine binary not found at "${resolved}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!stats.isFile()) {
    throw new Error(`Engine binary path "${resolved}" is not a regular file.`);
  }
  if (stats.size <= 0) {
    throw new Error(`Engine binary "${resolved}" is empty (0 bytes).`);
  }
  return { resolved, size: stats.size };
}

export function stageEngineBinary(rootDir, engineBinPath, target) {
  const { resolved, size } = validateEngineBinary(engineBinPath);
  const binDir = path.join(rootDir, "dist", "bin");
  rmSync(binDir, { recursive: true, force: true });
  mkdirSync(binDir, { recursive: true });
  const destName = expectedEngineBinaryName(target);
  const destPath = path.join(binDir, destName);
  copyFileSync(resolved, destPath);
  if (process.platform !== "win32" && !target.startsWith("win32-")) {
    chmodSync(destPath, 0o755);
  }
  return { destPath, destName, size };
}

export function cleanupStagedEngineBinary(rootDir) {
  rmSync(path.join(rootDir, "dist", "bin"), { recursive: true, force: true });
}

function runNpmPrepublish(rootDir) {
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(npmCmd, ["run", "vscode:prepublish"], {
    cwd: rootDir,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.error) {
    throw result.error;
  }
  if ((result.status ?? 1) !== 0) {
    throw new Error(
      `vscode:prepublish failed with exit code ${result.status ?? 1}`,
    );
  }
}

export function toPosixRelativePath(fromDir, toPath) {
  return path.relative(fromDir, toPath).split(path.sep).join("/");
}

async function run(command, args) {
  if (command !== "package" && command !== "publish") {
    throw new Error("Expected a vsce package or publish command");
  }
  const require = createRequire(import.meta.url);
  const parsed = parseReleaseArgs(args);

  if (command === "package" && parsed.engineBin) {
    validateEngineBinary(parsed.engineBin);
  }

  const readme = marketplaceReadme(
    readFileSync(path.join(root, "README.md"), "utf8"),
  );
  const staging = path.join(root, ".local-release");
  mkdirSync(staging, { recursive: true });
  const temp = mkdtempSync(path.join(staging, "readme-"));

  try {
    const readmeTarget = path.join(temp, "marketplace.md");
    writeFileSync(readmeTarget, readme);
    const relativeReadme = toPosixRelativePath(root, readmeTarget);

    if (parsed.outPath) {
      mkdirSync(path.dirname(path.resolve(root, parsed.outPath)), {
        recursive: true,
      });
    }

    if (command === "package" && parsed.engineBin) {
      // Run webpack prepublish first (which wipes dist/), then stage the
      // target-specific native ear-engine binary before packing the VSIX.
      runNpmPrepublish(root);
      const staged = stageEngineBinary(root, parsed.engineBin, parsed.target);
      console.log(
        `Staged native engine (${parsed.target}): ${path.relative(root, staged.destPath)} (${(staged.size / 1048576).toFixed(2)} MiB)`,
      );

      const vscePackage = require("@vscode/vsce/out/package");
      const vsceUtil = require("@vscode/vsce/out/util");
      const manifest = await vscePackage.readManifest(root);
      const options = {
        ...parsed.packOptions,
        cwd: root,
        readmePath: relativeReadme,
      };
      vsceUtil.patchOptionsWithManifest(options, manifest);
      const { packagePath, files } = await vscePackage.pack(options);
      const stats = statSync(packagePath);
      console.log(
        `Packaged: ${packagePath} (${files.length} files, ${(stats.size / 1048576).toFixed(2)} MiB)`,
      );
      return 0;
    }

    if (command === "package") {
      // Ensure web/universal builds never pick up a stale staged binary.
      cleanupStagedEngineBinary(root);
    }

    const result = spawnSync(
      process.execPath,
      [
        require.resolve("@vscode/vsce/vsce"),
        command,
        ...(command === "package" ? ["--no-dependencies"] : []),
        ...parsed.vsceArgs,
        "--readme-path",
        relativeReadme,
      ],
      { cwd: root, stdio: "inherit" },
    );
    if (result.error) throw result.error;
    return result.status ?? 1;
  } finally {
    cleanupStagedEngineBinary(root);
    rmSync(temp, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  run(process.argv[2], process.argv.slice(3))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
