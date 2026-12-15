import fs from "node:fs";
import path from "node:path";
import {
  CODE_EXTENSIONS,
  LOOP_NODE_TYPES,
  collectFiles,
  isDirectRun,
  isStrictGuardPath,
  loadRatchet,
  loadTsParser,
  parseModuleAst,
  printCheckSummary,
  resolveRepoRoot,
} from "./shared.mjs";

export const DEFAULT_MAX_LOOP_DEPTH = 3;

const IGNORED_AST_KEYS = new Set([
  "parent",
  "loc",
  "range",
  "tokens",
  "comments",
]);

function enqueueArrayChildren(items, nextDepth, stack) {
  for (let i = items.length - 1; i >= 0; i--) {
    const child = items[i];
    if (child && typeof child.type === "string") {
      stack.push({ node: child, depth: nextDepth });
    }
  }
}

export function measureMaxLoopDepth(ast) {
  let maxDepth = 0;
  let maxLine = 0;
  const stack = [{ node: ast, depth: 0 }];

  while (stack.length > 0) {
    const frame = stack.pop();
    const { node, depth } = frame;
    let nextDepth = depth;
    if (LOOP_NODE_TYPES.has(node.type)) {
      nextDepth = depth + 1;
      if (nextDepth > maxDepth) {
        maxDepth = nextDepth;
        maxLine = node.loc ? node.loc.start.line : 0;
      }
    }
    const keys = Object.keys(node);
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      if (IGNORED_AST_KEYS.has(key)) {
        continue;
      }
      const value = node[key];
      if (Array.isArray(value)) {
        enqueueArrayChildren(value, nextDepth, stack);
      } else if (value && typeof value.type === "string") {
        stack.push({ node: value, depth: nextDepth });
      }
    }
  }

  return { maxDepth, maxLine };
}

export function checkLoopDepth(options = {}) {
  const repoRoot = options.repoRoot ?? resolveRepoRoot(import.meta.url);
  const maxLoopDepth = options.maxLoopDepth ?? DEFAULT_MAX_LOOP_DEPTH;
  const targets = options.targets ?? ["src", "scripts/guards"];
  const tsParser = options.tsParser ?? loadTsParser(repoRoot);
  const ratchet =
    options.ratchet !== undefined
      ? options.ratchet
      : loadRatchet(repoRoot, options.ratchetPath).loopDepth ?? {};
  const files =
    options.files ?? collectFiles(repoRoot, targets, CODE_EXTENSIONS);
  const violations = [];
  const shrunk = [];

  for (const relPath of files) {
    const absPath = path.join(repoRoot, relPath);
    const source = fs.readFileSync(absPath, "utf8");
    const ast = parseModuleAst(tsParser, source, relPath);
    const { maxDepth, maxLine } = measureMaxLoopDepth(ast);
    const baselineDepth = isStrictGuardPath(relPath)
      ? undefined
      : ratchet[relPath];
    const allowedDepth =
      typeof baselineDepth === "number"
        ? Math.max(maxLoopDepth, baselineDepth)
        : maxLoopDepth;

    if (maxDepth > allowedDepth) {
      const reason =
        typeof baselineDepth === "number"
          ? `loop nesting depth ${maxDepth} exceeds legacy ratchet cap ${baselineDepth} (target <= ${maxLoopDepth})`
          : `loop nesting depth ${maxDepth} exceeds hard limit ${maxLoopDepth}`;
      violations.push({
        file: relPath,
        line: maxLine,
        rule: "max-loop-depth",
        message: `${reason}. Extract inner loop bodies into focused pure helper functions.`,
      });
    } else if (typeof baselineDepth === "number" && maxDepth < baselineDepth) {
      shrunk.push({
        file: relPath,
        previous: baselineDepth,
        current: maxDepth,
      });
    }
  }

  return {
    name: "check-loop-depth",
    ok: violations.length === 0,
    checkedFiles: files.length,
    violations,
    shrunk,
  };
}

if (isDirectRun(import.meta.url)) {
  const result = checkLoopDepth();
  printCheckSummary(result);
  process.exit(result.ok ? 0 : 1);
}
