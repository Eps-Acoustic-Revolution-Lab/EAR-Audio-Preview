import fs from "node:fs";
import path from "node:path";
import {
  CODE_EXTENSIONS,
  collectFiles,
  isDirectRun,
  isStrictGuardPath,
  loadRatchet,
  printCheckSummary,
  resolveRepoRoot,
} from "./shared.mjs";

export const DEFAULT_MAX_LINES = 1000;

export function countRawLines(source) {
  if (source.length === 0) {
    return 0;
  }
  return source.split(/\r?\n/).length;
}

export function checkFileLines(options = {}) {
  const repoRoot = options.repoRoot ?? resolveRepoRoot(import.meta.url);
  const maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
  const targets = options.targets ?? ["src", "scripts/guards", "rust/crates"];
  const extensions =
    options.extensions ?? new Set([...CODE_EXTENSIONS, ".rs"]);
  const ratchet =
    options.ratchet !== undefined
      ? options.ratchet
      : loadRatchet(repoRoot, options.ratchetPath).fileLines ?? {};
  const files = options.files ?? collectFiles(repoRoot, targets, extensions);
  const violations = [];
  const shrunk = [];

  for (const relPath of files) {
    const absPath = path.join(repoRoot, relPath);
    const source = fs.readFileSync(absPath, "utf8");
    const lines = countRawLines(source);
    const baselineLimit = isStrictGuardPath(relPath)
      ? undefined
      : ratchet[relPath];
    const allowedMax =
      typeof baselineLimit === "number"
        ? Math.max(maxLines, baselineLimit)
        : maxLines;

    if (lines > allowedMax) {
      const reason =
        typeof baselineLimit === "number"
          ? `grew to ${lines} lines (legacy ratchet cap is ${baselineLimit}; target <= ${maxLines})`
          : `${lines} lines exceeds hard limit of ${maxLines}`;
      violations.push({
        file: relPath,
        line: lines,
        rule: "max-file-lines",
        message: `${reason}. Split cohesive helpers or submodules instead of growing oversized files.`,
      });
    } else if (typeof baselineLimit === "number" && lines < baselineLimit) {
      shrunk.push({ file: relPath, previous: baselineLimit, current: lines });
    }
  }

  return {
    name: "check-file-lines",
    ok: violations.length === 0,
    checkedFiles: files.length,
    violations,
    shrunk,
  };
}

if (isDirectRun(import.meta.url)) {
  const result = checkFileLines();
  printCheckSummary(result);
  process.exit(result.ok ? 0 : 1);
}
