import fs from "node:fs";
import path from "node:path";
import {
  CODE_EXTENSIONS,
  collectFiles,
  isDirectRun,
  isTestOrMockPath,
  loadTsParser,
  parseModuleAst,
  printCheckSummary,
  resolveRepoRoot,
} from "./shared.mjs";

const IGNORED_AST_KEYS = new Set(["parent", "loc", "range", "tokens", "comments"]);
const SYNC_SPAWN_FUNCS = new Set(["spawnSync", "execSync", "execFileSync"]);
const ASYNC_SPAWN_FUNCS = new Set(["spawn", "execFile"]);
const CHILD_PROCESS_SPECS = new Set(["child_process", "node:child_process"]);
const MAP_ITERATOR_METHODS = new Set(["keys", "values", "entries"]);
const MULTIBYTE_TYPED_ARRAYS = new Set([
  "Float32Array", "Float64Array", "Int16Array", "Int32Array", "Uint16Array", "Uint32Array",
]);
const TYPED_VIEW_CONSTRUCTORS = new Set([...MULTIBYTE_TYPED_ARRAYS, "Uint8Array", "DataView"]);
const AUDIO_BUFFER_NAME_RE =
  /(?:pcm|samples?|float32|float64|channel|channels|spectrum|chroma|melody|onset|f0|dbvalues|wavbytes|typedarray)/i;
const BINARY_IPC_FILE_RE = /(?:rustEngine|earEngine|sidecar|binaryIpc)/i;

const RULE_GUIDANCE = {
  "binary-ipc-no-json-float-array":
    "Never convert typed audio arrays to JS arrays (Array.from / spread) for JSON IPC. Send raw little-endian bytes in the EARB binary payload section instead.",
  "binary-ipc-unsafe-buffer-view":
    "Never pass view.buffer alone to Buffer.from(...) or new TypedArray(...): Node Buffer slab pools and subarrays can have non-zero byteOffset. Pass (view.buffer, view.byteOffset, view.byteLength) or copy into an aligned TypedArray.",
  "sidecar-no-static-child-process":
    "Never statically import or require(\"child_process\") in Extension Host files: webpack webExtensionConfig (target: \"webworker\") does not stub child_process and fails dist/web/extension.js. Use `import type` plus process.getBuiltinModule / module[\"require\"] gated on process.versions?.node.",
  "sidecar-no-shell-spawn":
    "Never spawn the Rust sidecar with shell: true. Killing a shell leaves ear-engine orphaned and creates argument-injection risk; invoke the binary directly with argv.",
  "sidecar-no-sync-process":
    "Never call spawnSync/execSync/execFileSync in Extension Host code: synchronous process calls block the VS Code Extension Host and Remote SSH RPC loop.",
  "sidecar-missing-unref-lifecycle":
    "Persistent sidecar spawners MUST .unref() child and stdio handles when idle (and .ref() only while requests are pending) so Jest workers and CLI benchmarks exit cleanly.",
};

function isExtensionHostFile(relPath) {
  return (
    relPath === "src/extension.ts" ||
    relPath === "src/audioPreviewEditor.ts" ||
    relPath.startsWith("src/extensionHost/") ||
    relPath.startsWith("src/comparison/")
  );
}

function getCalleeName(callee) {
  if (callee?.type === "Identifier") {
    return callee.name;
  }
  if (callee?.type === "MemberExpression" && callee.property?.type === "Identifier") {
    return callee.property.name;
  }
  return null;
}

function isMemberProperty(node, objName, propName) {
  return Boolean(
    node?.type === "MemberExpression" &&
      node.object?.type === "Identifier" &&
      node.object.name === objName &&
      node.property?.type === "Identifier" &&
      node.property.name === propName,
  );
}

function isNonFreshDotBuffer(node) {
  return Boolean(
    node?.type === "MemberExpression" &&
      !node.computed &&
      node.property?.type === "Identifier" &&
      node.property.name === "buffer" &&
      node.object?.type !== "NewExpression",
  );
}

function isMapIteratorCall(node) {
  return Boolean(
    node?.type === "CallExpression" &&
      node.callee?.type === "MemberExpression" &&
      node.callee.property?.type === "Identifier" &&
      MAP_ITERATOR_METHODS.has(node.callee.property.name),
  );
}

function isAudioBufferExpr(node) {
  if (!node) {
    return false;
  }
  if (node.type === "NewExpression" && TYPED_VIEW_CONSTRUCTORS.has(node.callee?.name)) {
    return true;
  }
  if (node.type === "Identifier") {
    return AUDIO_BUFFER_NAME_RE.test(node.name);
  }
  if (node.type === "MemberExpression" && node.property?.type === "Identifier") {
    return AUDIO_BUFFER_NAME_RE.test(node.property.name);
  }
  return false;
}

function hasTruthyShellOption(node) {
  if (!node || node.type !== "ObjectExpression") {
    return false;
  }
  for (let i = 0; i < node.properties.length; i++) {
    const prop = node.properties[i];
    if (!prop || prop.type !== "Property" || prop.computed) {
      continue;
    }
    const keyName =
      prop.key.type === "Identifier"
        ? prop.key.name
        : prop.key.type === "Literal"
          ? String(prop.key.value)
          : "";
    if (keyName !== "shell") {
      continue;
    }
    const val = prop.value;
    if (
      val?.type === "Literal" &&
      (val.value === true || (typeof val.value === "string" && val.value.length > 0))
    ) {
      return true;
    }
  }
  return false;
}

function inspectStaticImports(node, line, findings) {
  const isRuntimeImport =
    node.type === "ImportDeclaration" && node.importKind !== "type";
  const isRuntimeExport =
    (node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") &&
    node.exportKind !== "type";
  const isDynamicImport =
    node.type === "ImportExpression" && node.source?.type === "Literal";
  if ((isRuntimeImport || isRuntimeExport || isDynamicImport) && CHILD_PROCESS_SPECS.has(node.source?.value)) {
    findings.push({ rule: "sidecar-no-static-child-process", line });
  }
}

function inspectCallExpression(node, line, insideJsonStringify, isIpcFile, state, findings) {
  const calleeName = getCalleeName(node.callee);
  if (
    node.callee?.type === "Identifier" &&
    node.callee.name === "require" &&
    node.arguments[0]?.type === "Literal" &&
    CHILD_PROCESS_SPECS.has(node.arguments[0].value)
  ) {
    findings.push({ rule: "sidecar-no-static-child-process", line });
  }
  if (calleeName === "unref") {
    state.hasUnref = true;
  }
  if (calleeName && SYNC_SPAWN_FUNCS.has(calleeName)) {
    findings.push({ rule: "sidecar-no-sync-process", line });
  }
  if (calleeName && ASYNC_SPAWN_FUNCS.has(calleeName)) {
    if (calleeName === "spawn" && state.spawnLine === 0) {
      state.spawnLine = line;
    }
    for (let i = 0; i < node.arguments.length; i++) {
      if (hasTruthyShellOption(node.arguments[i])) {
        findings.push({ rule: "sidecar-no-shell-spawn", line });
      }
    }
  }
  if (
    isMemberProperty(node.callee, "Buffer", "from") &&
    node.arguments.length === 1 &&
    isNonFreshDotBuffer(node.arguments[0])
  ) {
    findings.push({ rule: "binary-ipc-unsafe-buffer-view", line });
  }
  if (isIpcFile && isMemberProperty(node.callee, "Array", "from") && node.arguments.length >= 1) {
    const target = node.arguments[0];
    if (!isMapIteratorCall(target) && (insideJsonStringify || isAudioBufferExpr(target))) {
      findings.push({ rule: "binary-ipc-no-json-float-array", line });
    }
  }
}

function inspectNode(node, insideJsonStringify, isIpcFile, state, findings) {
  const line = node.loc ? node.loc.start.line : 0;
  inspectStaticImports(node, line, findings);
  if (node.type === "CallExpression") {
    inspectCallExpression(node, line, insideJsonStringify, isIpcFile, state, findings);
  }
  if (
    node.type === "NewExpression" &&
    MULTIBYTE_TYPED_ARRAYS.has(node.callee?.name) &&
    node.arguments.length === 1 &&
    isNonFreshDotBuffer(node.arguments[0])
  ) {
    findings.push({ rule: "binary-ipc-unsafe-buffer-view", line });
  }
  if (isIpcFile && node.type === "SpreadElement" && isAudioBufferExpr(node.argument)) {
    findings.push({ rule: "binary-ipc-no-json-float-array", line });
  }
}

function enqueueChildren(items, insideJsonStringify, stack) {
  for (let i = items.length - 1; i >= 0; i--) {
    const child = items[i];
    if (child && typeof child.type === "string") {
      stack.push({ node: child, insideJsonStringify });
    }
  }
}

export function scanBinaryIpcInAst(ast, relPath = "", source = "") {
  const findings = [];
  const isIpcFile = BINARY_IPC_FILE_RE.test(relPath) || source.includes("EARB");
  const state = { spawnLine: 0, hasUnref: false };
  const stack = [{ node: ast, insideJsonStringify: false }];

  while (stack.length > 0) {
    const { node, insideJsonStringify } = stack.pop();
    const nextInJson =
      insideJsonStringify ||
      (node.type === "CallExpression" && isMemberProperty(node.callee, "JSON", "stringify"));
    inspectNode(node, nextInJson, isIpcFile, state, findings);

    const keys = Object.keys(node);
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      if (IGNORED_AST_KEYS.has(key)) {
        continue;
      }
      const value = node[key];
      if (Array.isArray(value)) {
        enqueueChildren(value, nextInJson, stack);
      } else if (value && typeof value.type === "string") {
        stack.push({ node: value, insideJsonStringify: nextInJson });
      }
    }
  }

  if (isIpcFile && state.spawnLine > 0 && !state.hasUnref) {
    findings.push({ rule: "sidecar-missing-unref-lifecycle", line: state.spawnLine });
  }
  return findings;
}

export function checkBinaryIpc(options = {}) {
  const repoRoot = options.repoRoot ?? resolveRepoRoot(import.meta.url);
  const targets = options.targets ?? [
    "src/extension.ts",
    "src/audioPreviewEditor.ts",
    "src/extensionHost",
    "src/comparison",
  ];
  const tsParser = options.tsParser ?? loadTsParser(repoRoot);
  const includeTests = options.includeTests ?? false;
  const rawFiles = options.files ?? collectFiles(repoRoot, targets, CODE_EXTENSIONS);
  const files = includeTests
    ? rawFiles
    : rawFiles.filter(
        (f) => !isTestOrMockPath(f) && (options.files || isExtensionHostFile(f)),
      );
  const violations = [];

  for (const relPath of files) {
    const absPath = path.join(repoRoot, relPath);
    const source = fs.readFileSync(absPath, "utf8");
    const ast = parseModuleAst(tsParser, source, relPath);
    const findings = scanBinaryIpcInAst(ast, relPath, source);
    for (const item of findings) {
      violations.push({
        file: relPath,
        line: item.line,
        rule: item.rule,
        message: RULE_GUIDANCE[item.rule],
      });
    }
  }

  return {
    name: "check-binary-ipc",
    ok: violations.length === 0,
    checkedFiles: files.length,
    violations,
    shrunk: [],
  };
}

if (isDirectRun(import.meta.url)) {
  const result = checkBinaryIpc();
  printCheckSummary(result);
  process.exit(result.ok ? 0 : 1);
}
