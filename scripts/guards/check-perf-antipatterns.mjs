import fs from "node:fs";
import path from "node:path";
import {
  CODE_EXTENSIONS,
  LOOP_NODE_TYPES,
  collectFiles,
  isDirectRun,
  isStrictGuardPath,
  isTestOrMockPath,
  loadRatchet,
  loadTsParser,
  parseModuleAst,
  printCheckSummary,
  resolveRepoRoot,
} from "./shared.mjs";

const IGNORED_AST_KEYS = new Set([
  "parent",
  "loc",
  "range",
  "tokens",
  "comments",
]);

const FUNCTION_NODE_TYPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

const HOT_TYPED_ARRAYS = new Set([
  "Float32Array",
  "Int16Array",
  "Float64Array",
  "Int32Array",
  "Uint16Array",
  "Uint32Array",
  "Uint8Array",
]);

const ESSENTIA_FRAME_METHODS = new Set(["arrayToVector", "Windowing"]);

const RULE_GUIDANCE = {
  "typed-array-from":
    "Avoid TypedArray.from(..., fn) callback allocation or loop-body TypedArray.from(x) copy (PERF-006/PERF-077). Preallocate new Float32Array(n) with an indexed for-loop or use .slice().",
  "uint8-double-copy":
    "Avoid new Uint8Array(x.slice(...)) double-copy allocation (PERF-001). Use new Uint8Array(x.subarray(start, end)).buffer for a single-copy exact-length ArrayBuffer safe on both Uint8Array and Node Buffer.",
  "node-buffer-slice-buffer":
    "Avoid x.slice(...).buffer in Node Extension Host code: Node Buffer.prototype.slice() returns a view into an 8 KiB slab pool with non-zero byteOffset, corrupting transferred chunks. Use new Uint8Array(x.subarray(start, end)).buffer.",
  "pow2-in-loop":
    "Avoid 2 ** expr or Math.pow(2, expr) inside loops (PERF-013). Use integer bit shifts (1 << n), DataView, or hoist constants outside the loop.",
  "unbudgeted-settimeout-zero":
    "Avoid unconditional setTimeout(..., 0) inside loops without a time budget (PERF-082). Gate yields with performance.now() - lastYield >= 12 or Date.now() - lastYield >= 12.",
  "essentia-per-frame":
    "Avoid per-frame essentia.arrayToVector / essentia.Windowing inside frame loops (PERF-025/PERF-041). Use chunked Rust DSP or precomputed JS typed-array FFT + window LUTs.",
};

function isExtensionHostPath(relPath) {
  return (
    relPath === "src/extension.ts" ||
    relPath === "src/audioPreviewEditor.ts" ||
    relPath.startsWith("src/extensionHost/") ||
    relPath.startsWith("src/comparison/")
  );
}

function isNumericTwo(node) {
  return Boolean(node && node.type === "Literal" && node.value === 2);
}

function isZeroLiteral(node) {
  return Boolean(node && node.type === "Literal" && node.value === 0);
}

function enqueueSubtree(items, out) {
  for (let i = items.length - 1; i >= 0; i--) {
    const child = items[i];
    if (child && typeof child.type === "string") {
      out.push(child);
    }
  }
}

function subtreeHasTimeBudget(rootNode) {
  const stack = [rootNode];
  while (stack.length > 0) {
    const node = stack.pop();
    if (
      node.type === "MemberExpression" &&
      node.object &&
      node.object.type === "Identifier" &&
      node.property &&
      node.property.type === "Identifier" &&
      ((node.object.name === "Date" && node.property.name === "now") ||
        (node.object.name === "performance" && node.property.name === "now"))
    ) {
      return true;
    }
    const keys = Object.keys(node);
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      if (IGNORED_AST_KEYS.has(key)) {
        continue;
      }
      const value = node[key];
      if (Array.isArray(value)) {
        enqueueSubtree(value, stack);
      } else if (value && typeof value.type === "string") {
        stack.push(value);
      }
    }
  }
  return false;
}

function detectNodeAntipatterns(
  node,
  loopStack,
  functionDepth,
  isHostFile,
  findings,
) {
  const line = node.loc ? node.loc.start.line : 0;

  if (
    node.type === "CallExpression" &&
    node.callee &&
    node.callee.type === "MemberExpression" &&
    node.callee.object &&
    node.callee.object.type === "Identifier" &&
    HOT_TYPED_ARRAYS.has(node.callee.object.name) &&
    node.callee.property &&
    node.callee.property.type === "Identifier" &&
    node.callee.property.name === "from"
  ) {
    const hasCallback = node.arguments.length >= 2;
    const insideLoop = loopStack.length > 0;
    const isFloatOrInt16 =
      node.callee.object.name === "Float32Array" ||
      node.callee.object.name === "Int16Array";
    if ((hasCallback && (functionDepth > 0 || isFloatOrInt16)) || insideLoop) {
      findings.push({ rule: "typed-array-from", line });
    }
  }

  if (
    node.type === "NewExpression" &&
    node.callee &&
    node.callee.type === "Identifier" &&
    node.callee.name === "Uint8Array" &&
    node.arguments.length === 1 &&
    node.arguments[0].type === "CallExpression" &&
    node.arguments[0].callee &&
    node.arguments[0].callee.type === "MemberExpression" &&
    node.arguments[0].callee.property &&
    node.arguments[0].callee.property.type === "Identifier" &&
    node.arguments[0].callee.property.name === "slice"
  ) {
    findings.push({ rule: "uint8-double-copy", line });
  }

  if (
    isHostFile &&
    node.type === "MemberExpression" &&
    node.property &&
    node.property.type === "Identifier" &&
    node.property.name === "buffer" &&
    node.object &&
    node.object.type === "CallExpression" &&
    node.object.callee &&
    node.object.callee.type === "MemberExpression" &&
    node.object.callee.property &&
    node.object.callee.property.type === "Identifier" &&
    node.object.callee.property.name === "slice"
  ) {
    findings.push({ rule: "node-buffer-slice-buffer", line });
  }

  if (loopStack.length > 0) {
    const isPowOp =
      node.type === "BinaryExpression" &&
      node.operator === "**" &&
      isNumericTwo(node.left);
    const isMathPow2 =
      node.type === "CallExpression" &&
      node.callee &&
      node.callee.type === "MemberExpression" &&
      node.callee.object &&
      node.callee.object.type === "Identifier" &&
      node.callee.object.name === "Math" &&
      node.callee.property &&
      node.callee.property.type === "Identifier" &&
      node.callee.property.name === "pow" &&
      node.arguments.length >= 2 &&
      isNumericTwo(node.arguments[0]);
    if (isPowOp || isMathPow2) {
      findings.push({ rule: "pow2-in-loop", line });
    }
  }

  if (
    loopStack.length > 0 &&
    node.type === "CallExpression" &&
    node.callee &&
    node.callee.type === "Identifier" &&
    node.callee.name === "setTimeout" &&
    node.arguments.length >= 2 &&
    isZeroLiteral(node.arguments[1])
  ) {
    const budgeted = loopStack.some((loopNode) =>
      subtreeHasTimeBudget(loopNode),
    );
    if (!budgeted) {
      findings.push({ rule: "unbudgeted-settimeout-zero", line });
    }
  }

  if (
    loopStack.length > 0 &&
    node.type === "CallExpression" &&
    node.callee &&
    node.callee.type === "MemberExpression" &&
    node.callee.property &&
    node.callee.property.type === "Identifier" &&
    ESSENTIA_FRAME_METHODS.has(node.callee.property.name)
  ) {
    findings.push({ rule: "essentia-per-frame", line });
  }
}

function enqueueFrameChildren(items, loopStack, functionDepth, stack) {
  for (let i = items.length - 1; i >= 0; i--) {
    const child = items[i];
    if (child && typeof child.type === "string") {
      stack.push({ node: child, loopStack, functionDepth });
    }
  }
}

export function scanPerfAntipatternsInAst(ast, relPath = "") {
  const findings = [];
  const isHostFile = isExtensionHostPath(relPath);
  const stack = [{ node: ast, loopStack: [], functionDepth: 0 }];

  while (stack.length > 0) {
    const frame = stack.pop();
    const { node, loopStack, functionDepth } = frame;
    const nextLoops = LOOP_NODE_TYPES.has(node.type)
      ? loopStack.concat(node)
      : loopStack;
    const nextFnDepth = FUNCTION_NODE_TYPES.has(node.type)
      ? functionDepth + 1
      : functionDepth;

    detectNodeAntipatterns(
      node,
      nextLoops,
      nextFnDepth,
      isHostFile,
      findings,
    );

    const keys = Object.keys(node);
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      if (IGNORED_AST_KEYS.has(key)) {
        continue;
      }
      const value = node[key];
      if (Array.isArray(value)) {
        enqueueFrameChildren(value, nextLoops, nextFnDepth, stack);
      } else if (value && typeof value.type === "string") {
        stack.push({
          node: value,
          loopStack: nextLoops,
          functionDepth: nextFnDepth,
        });
      }
    }
  }

  return findings;
}

function groupFindingsByRule(findings) {
  const grouped = new Map();
  for (const item of findings) {
    const entry = grouped.get(item.rule) ?? { count: 0, firstLine: item.line };
    entry.count += 1;
    if (item.line < entry.firstLine || entry.firstLine === 0) {
      entry.firstLine = item.line;
    }
    grouped.set(item.rule, entry);
  }
  return grouped;
}

export function checkPerfAntipatterns(options = {}) {
  const repoRoot = options.repoRoot ?? resolveRepoRoot(import.meta.url);
  const targets = options.targets ?? ["src", "scripts/guards"];
  const tsParser = options.tsParser ?? loadTsParser(repoRoot);
  const ratchet =
    options.ratchet !== undefined
      ? options.ratchet
      : loadRatchet(repoRoot, options.ratchetPath).perfAntipatterns ?? {};
  const includeTests = options.includeTests ?? false;
  const rawFiles =
    options.files ?? collectFiles(repoRoot, targets, CODE_EXTENSIONS);
  const files = includeTests
    ? rawFiles
    : rawFiles.filter((f) => !isTestOrMockPath(f));
  const violations = [];
  const shrunk = [];

  for (const relPath of files) {
    const absPath = path.join(repoRoot, relPath);
    const source = fs.readFileSync(absPath, "utf8");
    const ast = parseModuleAst(tsParser, source, relPath);
    const findings = scanPerfAntipatternsInAst(ast, relPath);
    const byRule = groupFindingsByRule(findings);
    const fileBaseline = isStrictGuardPath(relPath)
      ? {}
      : ratchet[relPath] ?? {};

    const allRules = new Set([
      ...Object.keys(fileBaseline),
      ...Array.from(byRule.keys()),
    ]);
    for (const rule of allRules) {
      const current = byRule.get(rule)?.count ?? 0;
      const firstLine = byRule.get(rule)?.firstLine ?? 0;
      const allowed =
        typeof fileBaseline[rule] === "number" ? fileBaseline[rule] : 0;
      if (current > allowed) {
        violations.push({
          file: relPath,
          line: firstLine,
          rule,
          message: `${current} occurrence(s) exceeds allowed ${allowed}. ${RULE_GUIDANCE[rule]}`,
        });
      } else if (allowed > 0 && current < allowed) {
        shrunk.push({
          file: `${relPath}#${rule}`,
          previous: allowed,
          current,
        });
      }
    }
  }

  return {
    name: "check-perf-antipatterns",
    ok: violations.length === 0,
    checkedFiles: files.length,
    violations,
    shrunk,
  };
}

if (isDirectRun(import.meta.url)) {
  const result = checkPerfAntipatterns();
  printCheckSummary(result);
  process.exit(result.ok ? 0 : 1);
}
