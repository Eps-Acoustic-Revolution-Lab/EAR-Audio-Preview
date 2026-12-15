import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);

export const LOOP_NODE_TYPES = new Set([
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
]);

export function resolveRepoRoot(fromMetaUrl = import.meta.url) {
  return path.resolve(path.dirname(fileURLToPath(fromMetaUrl)), "../..");
}

export function toPosixPath(filePath) {
  return filePath.split(path.sep).join("/");
}

export function isDirectRun(metaUrl) {
  if (!process.argv[1]) {
    return false;
  }
  return pathToFileURL(path.resolve(process.argv[1])).href === metaUrl;
}

function resolveGitCommonParent(repoRoot) {
  try {
    const commonDir = execFileSync(
      "git",
      ["rev-parse", "--git-common-dir"],
      { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    if (!commonDir) {
      return null;
    }
    const resolved = path.isAbsolute(commonDir)
      ? commonDir
      : path.resolve(repoRoot, commonDir);
    return path.dirname(resolved);
  } catch {
    return null;
  }
}

export function loadTsParser(repoRoot) {
  const candidates = [repoRoot];
  const commonParent = resolveGitCommonParent(repoRoot);
  if (commonParent && commonParent !== repoRoot) {
    candidates.push(commonParent);
  }
  for (const baseDir of candidates) {
    const pkgPath = path.join(baseDir, "package.json");
    if (!fs.existsSync(pkgPath)) {
      continue;
    }
    try {
      const req = createRequire(pkgPath);
      return req("@typescript-eslint/parser");
    } catch {
      continue;
    }
  }
  throw new Error(
    "Unable to resolve @typescript-eslint/parser from workspace or git common root. Run npm install first.",
  );
}

export function parseModuleAst(tsParser, source, filePath = "virtual.ts") {
  return tsParser.parse(source, {
    loc: true,
    range: true,
    comment: true,
    sourceType: "module",
    filePath,
  });
}

function walkDirectory(rootDir, currentDir, extensions, out) {
  if (!fs.existsSync(currentDir)) {
    return;
  }
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (
      entry.name === "node_modules" ||
      entry.name === ".git" ||
      entry.name === "dist" ||
      entry.name === "target"
    ) {
      continue;
    }
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      walkDirectory(rootDir, fullPath, extensions, out);
    } else if (extensions.has(path.extname(entry.name))) {
      out.push(toPosixPath(path.relative(rootDir, fullPath)));
    }
  }
}

export function collectFiles(rootDir, relativeRoots, extensions = CODE_EXTENSIONS) {
  const collected = [];
  for (const relRoot of relativeRoots) {
    const fullRoot = path.join(rootDir, relRoot);
    if (!fs.existsSync(fullRoot)) {
      continue;
    }
    const stat = fs.statSync(fullRoot);
    if (stat.isFile()) {
      if (extensions.has(path.extname(fullRoot))) {
        collected.push(toPosixPath(path.relative(rootDir, fullRoot)));
      }
    } else {
      walkDirectory(rootDir, fullRoot, extensions, collected);
    }
  }
  return Array.from(new Set(collected)).sort();
}

export function loadRatchet(repoRoot, ratchetPath) {
  const target =
    ratchetPath ?? path.join(repoRoot, "scripts/guards/baseline-ratchet.json");
  if (!fs.existsSync(target)) {
    return {
      fileLines: {},
      loopDepth: {},
      comments: {},
      perfAntipatterns: {},
      layerBoundaries: {},
    };
  }
  return JSON.parse(fs.readFileSync(target, "utf8"));
}

export function isTestOrMockPath(relPath) {
  return (
    relPath.includes(".test.") ||
    relPath.includes(".spec.") ||
    relPath.includes("/__mocks__/") ||
    relPath.includes("/__fixtures__/")
  );
}

export function isStrictGuardPath(relPath) {
  return relPath.startsWith("scripts/guards/");
}

export function printCheckSummary(result) {
  const status = result.ok ? "PASS" : "FAIL";
  const header = `[${status}] ${result.name}: checked ${result.checkedFiles} files, ${result.violations.length} violations`;
  console.log(header);
  for (const item of result.violations) {
    console.error(`  - ${item.file}${item.line ? `:${item.line}` : ""} [${item.rule}] ${item.message}`);
  }
  if (result.shrunk && result.shrunk.length > 0) {
    console.log(
      `  (ratchet improved on ${result.shrunk.length} legacy entries; tighten scripts/guards/baseline-ratchet.json when landing)`,
    );
  }
}
