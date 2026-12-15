import fs from "node:fs";
import path from "node:path";
import {
  CODE_EXTENSIONS,
  collectFiles,
  isDirectRun,
  isStrictGuardPath,
  loadRatchet,
  loadTsParser,
  parseModuleAst,
  printCheckSummary,
  resolveRepoRoot,
} from "./shared.mjs";

export function countAstComments(ast) {
  const comments = Array.isArray(ast.comments) ? ast.comments : [];
  const firstLine =
    comments.length > 0 && comments[0].loc ? comments[0].loc.start.line : 0;
  return { count: comments.length, firstLine };
}

export function checkZeroComments(options = {}) {
  const repoRoot = options.repoRoot ?? resolveRepoRoot(import.meta.url);
  const targets = options.targets ?? ["src", "scripts/guards"];
  const tsParser = options.tsParser ?? loadTsParser(repoRoot);
  const ratchet =
    options.ratchet !== undefined
      ? options.ratchet
      : loadRatchet(repoRoot, options.ratchetPath).comments ?? {};
  const files =
    options.files ?? collectFiles(repoRoot, targets, CODE_EXTENSIONS);
  const violations = [];
  const shrunk = [];

  for (const relPath of files) {
    const absPath = path.join(repoRoot, relPath);
    const source = fs.readFileSync(absPath, "utf8");
    const ast = parseModuleAst(tsParser, source, relPath);
    const { count, firstLine } = countAstComments(ast);
    const baselineCount = isStrictGuardPath(relPath)
      ? 0
      : typeof ratchet[relPath] === "number"
        ? ratchet[relPath]
        : 0;

    if (count > baselineCount) {
      const detail =
        baselineCount === 0
          ? `found ${count} code comment(s); zero comments are allowed`
          : `comment count increased from ${baselineCount} to ${count}`;
      violations.push({
        file: relPath,
        line: firstLine,
        rule: "zero-comments",
        message: `${detail}. Express intent with descriptive names, types, and small pure functions.`,
      });
    } else if (baselineCount > 0 && count < baselineCount) {
      shrunk.push({
        file: relPath,
        previous: baselineCount,
        current: count,
      });
    }
  }

  return {
    name: "check-zero-comments",
    ok: violations.length === 0,
    checkedFiles: files.length,
    violations,
    shrunk,
  };
}

if (isDirectRun(import.meta.url)) {
  const result = checkZeroComments();
  printCheckSummary(result);
  process.exit(result.ok ? 0 : 1);
}
