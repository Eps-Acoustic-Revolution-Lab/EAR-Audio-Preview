import fs from "node:fs";
import path from "node:path";
import {
  CODE_EXTENSIONS,
  collectFiles,
  isDirectRun,
  isTestOrMockPath,
  loadRatchet,
  loadTsParser,
  parseModuleAst,
  printCheckSummary,
  resolveRepoRoot,
  toPosixPath,
} from "./shared.mjs";

const IGNORED_AST_KEYS = new Set([
  "parent",
  "loc",
  "range",
  "tokens",
  "comments",
]);

const FORBIDDEN_HOST_AUDIO_TOKENS = new Set([
  "AudioContext",
  "OfflineAudioContext",
  "webkitAudioContext",
]);

const FORBIDDEN_HOST_AUDIO_MODULES = new Set([
  "speaker",
  "node-speaker",
  "audify",
  "naudiodon",
  "portaudio",
  "cpal",
  "rodio",
]);

const FORBIDDEN_WEBVIEW_HOST_MODULES = new Set([
  "vscode",
  "fs",
  "node:fs",
  "fs/promises",
  "node:fs/promises",
  "child_process",
  "node:child_process",
]);

const FORBIDDEN_RUST_AUDIO_CRATES = [
  "cpal",
  "rodio",
  "kira",
  "portaudio",
  "alsa",
  "coreaudio-rs",
  "wasapi",
];

const FORBIDDEN_HOST_AUDIO_COMMANDS = /\b(afplay|aplay|paplay|pw-play)\b/;

function enqueueChildren(items, stack) {
  for (let i = items.length - 1; i >= 0; i--) {
    const child = items[i];
    if (child && typeof child.type === "string") {
      stack.push(child);
    }
  }
}

export function extractModuleSpecifiers(ast) {
  const specs = [];
  const stack = [ast];

  while (stack.length > 0) {
    const node = stack.pop();
    if (
      (node.type === "ImportDeclaration" ||
        node.type === "ExportNamedDeclaration" ||
        node.type === "ExportAllDeclaration") &&
      node.source &&
      typeof node.source.value === "string"
    ) {
      specs.push({
        specifier: node.source.value,
        line: node.loc ? node.loc.start.line : 0,
      });
    } else if (
      node.type === "ImportExpression" &&
      node.source &&
      node.source.type === "Literal" &&
      typeof node.source.value === "string"
    ) {
      specs.push({
        specifier: node.source.value,
        line: node.loc ? node.loc.start.line : 0,
      });
    } else if (
      node.type === "CallExpression" &&
      node.callee &&
      node.callee.type === "Identifier" &&
      node.callee.name === "require" &&
      node.arguments.length >= 1 &&
      node.arguments[0].type === "Literal" &&
      typeof node.arguments[0].value === "string"
    ) {
      specs.push({
        specifier: node.arguments[0].value,
        line: node.loc ? node.loc.start.line : 0,
      });
    }

    const keys = Object.keys(node);
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      if (IGNORED_AST_KEYS.has(key)) {
        continue;
      }
      const value = node[key];
      if (Array.isArray(value)) {
        enqueueChildren(value, stack);
      } else if (value && typeof value.type === "string") {
        stack.push(value);
      }
    }
  }

  return specs;
}

function findHostAudioReferenceInAst(ast) {
  const stack = [ast];
  while (stack.length > 0) {
    const node = stack.pop();
    if (
      node.type === "Identifier" &&
      FORBIDDEN_HOST_AUDIO_TOKENS.has(node.name)
    ) {
      return { token: node.name, line: node.loc ? node.loc.start.line : 0 };
    }
    if (
      node.type === "Literal" &&
      typeof node.value === "string" &&
      FORBIDDEN_HOST_AUDIO_COMMANDS.test(node.value)
    ) {
      return { token: node.value, line: node.loc ? node.loc.start.line : 0 };
    }
    const keys = Object.keys(node);
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      if (IGNORED_AST_KEYS.has(key)) {
        continue;
      }
      const value = node[key];
      if (Array.isArray(value)) {
        enqueueChildren(value, stack);
      } else if (value && typeof value.type === "string") {
        stack.push(value);
      }
    }
  }
  return null;
}

function resolveRelativeTarget(fromRelPath, specifier) {
  const dir = path.posix.dirname(fromRelPath);
  return path.posix.normalize(path.posix.join(dir, specifier));
}

function isHostSourceFile(relPath) {
  return (
    relPath === "src/extension.ts" ||
    relPath === "src/audioPreviewEditor.ts" ||
    relPath.startsWith("src/extensionHost/") ||
    relPath.startsWith("src/comparison/")
  );
}

function classifyCrossLayerLeak(relPath, resolvedTarget) {
  if (
    relPath.startsWith("src/webview/utils/") &&
    resolvedTarget.startsWith("src/webview/components/")
  ) {
    return {
      rule: "layer-webview-utils-to-components",
      target: resolvedTarget,
      guidance:
        "Move shared types/helpers into src/shared/ or src/webview/types/ instead of importing UI components from webview/utils.",
    };
  }
  if (
    relPath.startsWith("src/webview/components/") &&
    resolvedTarget.startsWith("src/sdk/")
  ) {
    return {
      rule: "layer-sdk-components-cycle",
      target: resolvedTarget,
      guidance:
        "Break the sdk <-> webview/components cycle by extracting shared interfaces into src/shared/ or src/webview/types/.",
    };
  }
  if (
    relPath.startsWith("src/sdk/") &&
    resolvedTarget.startsWith("src/webview/components/")
  ) {
    return {
      rule: "layer-sdk-components-cycle",
      target: resolvedTarget,
      guidance:
        "Avoid expanding sdk <-> webview/components coupling; depend on headless primitives under src/shared/ instead.",
    };
  }
  if (
    relPath.startsWith("src/webview/comparison/") &&
    resolvedTarget.startsWith("src/comparison/")
  ) {
    return {
      rule: "layer-webview-comparison-to-host",
      target: resolvedTarget,
      guidance:
        "Move comparison protocol/limits contracts into src/shared/ so browser webview code never imports host comparison files.",
    };
  }
  if (
    relPath.startsWith("src/webview/services/") &&
    /^src\/[^/]+$/.test(resolvedTarget)
  ) {
    return {
      rule: "layer-webview-services-to-root",
      target: resolvedTarget,
      guidance:
        "Move shared config/message/util types into src/shared/ instead of importing root src/* host files from webview/services.",
    };
  }
  return null;
}

function scanCargoTomlForAudioCrates(relPath, text, violations) {
  const lines = text.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const trimmed = lines[idx].trim();
    const hit = FORBIDDEN_RUST_AUDIO_CRATES.find(
      (crate) =>
        trimmed.startsWith(`${crate} =`) ||
        trimmed.startsWith(`${crate}.`) ||
        trimmed.startsWith(`"${crate}"`),
    );
    if (hit) {
      violations.push({
        file: relPath,
        line: idx + 1,
        rule: "remote-ssh-rust-no-audio-device",
        message: `Rust crate depends on host audio output crate "${hit}". Remote SSH playback MUST stay in the local webview Web Audio API.`,
      });
    }
  }
}

function checkRustAudioCrates(repoRoot, violations) {
  const rustRoot = path.join(repoRoot, "rust");
  if (!fs.existsSync(rustRoot)) {
    return 0;
  }
  const tomlFiles = collectFiles(repoRoot, ["rust"], new Set([".toml"]));
  let checked = 0;
  for (const relPath of tomlFiles) {
    if (!relPath.endsWith("Cargo.toml")) {
      continue;
    }
    checked += 1;
    const text = fs.readFileSync(path.join(repoRoot, relPath), "utf8");
    scanCargoTomlForAudioCrates(relPath, text, violations);
  }
  return checked;
}

function inspectFileBoundaries(
  relPath,
  ast,
  edgeCounts,
  strictViolations,
) {
  const specs = extractModuleSpecifiers(ast);
  const isWebviewOrSdk =
    relPath.startsWith("src/webview/") || relPath.startsWith("src/sdk/");
  const isHost = isHostSourceFile(relPath);

  for (const { specifier, line } of specs) {
    if (isWebviewOrSdk && FORBIDDEN_WEBVIEW_HOST_MODULES.has(specifier)) {
      strictViolations.push({
        file: relPath,
        line,
        rule: "remote-ssh-webview-no-host-runtime",
        message: `Browser/webview module imports Node/VS Code host module "${specifier}". Route host operations through src/webview/bridge/ RPC so Remote SSH and Web builds stay intact.`,
      });
    }
    if (isHost && FORBIDDEN_HOST_AUDIO_MODULES.has(specifier)) {
      strictViolations.push({
        file: relPath,
        line,
        rule: "remote-ssh-host-no-audio-playback",
        message: `Extension host imports native audio output module "${specifier}". In VS Code Remote SSH the host has no local speakers; audio playback MUST stay in webview Web Audio API.`,
      });
    }
    if (!specifier.startsWith(".")) {
      continue;
    }
    const resolved = resolveRelativeTarget(relPath, specifier);
    if (isWebviewOrSdk && resolved.startsWith("src/extensionHost/")) {
      strictViolations.push({
        file: relPath,
        line,
        rule: "remote-ssh-webview-no-host-runtime",
        message: `Browser/webview module imports extensionHost module "${resolved}". Communicate across the webview/host boundary via typed messages only.`,
      });
    }
    const leak = classifyCrossLayerLeak(relPath, resolved);
    if (leak) {
      const key = `${relPath} -> ${leak.target} [${leak.rule}]`;
      const prev = edgeCounts.get(key) ?? {
        count: 0,
        line,
        rule: leak.rule,
        guidance: leak.guidance,
        file: relPath,
      };
      prev.count += 1;
      edgeCounts.set(key, prev);
    }
  }

  if (isHost) {
    const audioRef = findHostAudioReferenceInAst(ast);
    if (audioRef) {
      strictViolations.push({
        file: relPath,
        line: audioRef.line,
        rule: "remote-ssh-host-no-audio-playback",
        message: `Extension host references audio playback primitive "${audioRef.token}". Remote SSH playback MUST remain strictly in the local webview Web Audio API.`,
      });
    }
  }
}

export function checkLayerBoundaries(options = {}) {
  const repoRoot = options.repoRoot ?? resolveRepoRoot(import.meta.url);
  const targets = options.targets ?? ["src"];
  const tsParser = options.tsParser ?? loadTsParser(repoRoot);
  const ratchet =
    options.ratchet !== undefined
      ? options.ratchet
      : loadRatchet(repoRoot, options.ratchetPath).layerBoundaries ?? {};
  const includeTests = options.includeTests ?? false;
  const rawFiles =
    options.files ?? collectFiles(repoRoot, targets, CODE_EXTENSIONS);
  const files = includeTests
    ? rawFiles
    : rawFiles.filter((f) => !isTestOrMockPath(f));
  const violations = [];
  const shrunk = [];
  const edgeCounts = new Map();

  for (const relPath of files) {
    const absPath = path.join(repoRoot, relPath);
    const source = fs.readFileSync(absPath, "utf8");
    const ast = parseModuleAst(tsParser, source, relPath);
    inspectFileBoundaries(
      toPosixPath(relPath),
      ast,
      edgeCounts,
      violations,
    );
  }

  const allEdgeKeys = new Set([
    ...Object.keys(ratchet),
    ...Array.from(edgeCounts.keys()),
  ]);
  for (const edgeKey of allEdgeKeys) {
    const entry = edgeCounts.get(edgeKey);
    const current = entry ? entry.count : 0;
    const allowed = typeof ratchet[edgeKey] === "number" ? ratchet[edgeKey] : 0;
    if (current > allowed && entry) {
      violations.push({
        file: entry.file,
        line: entry.line,
        rule: entry.rule,
        message: `Forbidden cross-layer import (${edgeKey}). ${entry.guidance}`,
      });
    } else if (allowed > 0 && current < allowed) {
      shrunk.push({ file: edgeKey, previous: allowed, current });
    }
  }

  const rustChecked = options.skipRust
    ? 0
    : checkRustAudioCrates(repoRoot, violations);

  return {
    name: "check-layer-boundaries",
    ok: violations.length === 0,
    checkedFiles: files.length + rustChecked,
    violations,
    shrunk,
  };
}

if (isDirectRun(import.meta.url)) {
  const result = checkLayerBoundaries();
  printCheckSummary(result);
  process.exit(result.ok ? 0 : 1);
}
