import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

const auditDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(auditDir, "..");
const maxLines = 1000;
const maxLoopDepth = 3;
const codeExts = new Set([".ts", ".js", ".mjs", ".sh"]);

function walkFiles(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (codeExts.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
}

function checkShellComments(text) {
  const lines = text.split(/\r?\n/);
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (i === 0 && trimmed.startsWith("#!")) {
      continue;
    }
    if (trimmed.startsWith("#")) {
      hits.push(i + 1);
    }
  }
  return hits;
}

function scanJsLike(text) {
  const commentLines = [];
  let line = 1;
  let i = 0;
  let state = "code";
  const tokens = [];
  const n = text.length;

  while (i < n) {
    const ch = text[i];
    const next = i + 1 < n ? text[i + 1] : "";
    if (ch === "\n") {
      line++;
      if (state === "lineComment") {
        state = "code";
      }
      i++;
      continue;
    }
    if (state === "lineComment") {
      i++;
      continue;
    }
    if (state === "blockComment") {
      if (ch === "*" && next === "/") {
        state = "code";
        i += 2;
      } else {
        i++;
      }
      continue;
    }
    if (state === "single" || state === "double" || state === "template") {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (
        (state === "single" && ch === "'") ||
        (state === "double" && ch === '"') ||
        (state === "template" && ch === "`")
      ) {
        state = "code";
      }
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      commentLines.push(line);
      state = "lineComment";
      i += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      commentLines.push(line);
      state = "blockComment";
      i += 2;
      continue;
    }
    if (ch === "'") {
      state = "single";
      i++;
      continue;
    }
    if (ch === '"') {
      state = "double";
      i++;
      continue;
    }
    if (ch === "`") {
      state = "template";
      i++;
      continue;
    }
    if (ch === "{" || ch === "}" || ch === "(" || ch === ")") {
      tokens.push({ kind: ch, line });
      i++;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < n && /[A-Za-z0-9_$]/.test(text[end])) {
        end++;
      }
      tokens.push({ kind: "id", value: text.slice(i, end), line });
      i = end;
      continue;
    }
    i++;
  }

  let maxDepth = 0;
  let maxDepthLine = 0;
  let currentDepth = 0;
  let pendingLoop = false;
  let parenDepth = 0;
  const braceStack = [];

  for (const tok of tokens) {
    if (tok.kind === "id" && (tok.value === "for" || tok.value === "while" || tok.value === "do")) {
      if (parenDepth === 0) {
        pendingLoop = true;
      }
    } else if (tok.kind === "(" && pendingLoop) {
      parenDepth++;
    } else if (tok.kind === ")" && parenDepth > 0) {
      parenDepth--;
    } else if (tok.kind === "{") {
      const isLoopBrace = pendingLoop && parenDepth === 0;
      braceStack.push(isLoopBrace);
      if (isLoopBrace) {
        currentDepth++;
        pendingLoop = false;
        if (currentDepth > maxDepth) {
          maxDepth = currentDepth;
          maxDepthLine = tok.line;
        }
      }
    } else if (tok.kind === "}") {
      const wasLoop = braceStack.pop();
      if (wasLoop) {
        currentDepth = Math.max(0, currentDepth - 1);
      }
    }
  }

  return { commentLines, maxDepth, maxDepthLine };
}

function verifyIssuesFile(violations) {
  const issuesPath = path.join(auditDir, "issues.json");
  if (!fs.existsSync(issuesPath)) {
    return;
  }
  const issues = JSON.parse(fs.readFileSync(issuesPath, "utf8"));
  if (!Array.isArray(issues) || issues.length !== 100) {
    violations.push(`issues.json must contain exactly 100 issues (found ${Array.isArray(issues) ? issues.length : "non-array"})`);
    return;
  }
  const seen = new Set();
  for (let idx = 0; idx < issues.length; idx++) {
    const item = issues[idx];
    const expectedId = `PERF-${String(idx + 1).padStart(3, "0")}`;
    if (item.id !== expectedId) {
      violations.push(`issues.json index ${idx}: expected ${expectedId}, got ${item.id}`);
    }
    if (seen.has(item.id)) {
      violations.push(`issues.json duplicate id: ${item.id}`);
    }
    seen.add(item.id);
    const srcFile = path.join(repoRoot, item.file);
    if (!fs.existsSync(srcFile)) {
      violations.push(`issues.json ${item.id}: missing cited file ${item.file}`);
    }
    if (item.evidenceType !== "MEASURED" && item.evidenceType !== "CODE_VERIFIED") {
      violations.push(`issues.json ${item.id}: invalid evidenceType ${item.evidenceType}`);
    }
  }
}

const files = [];
walkFiles(auditDir, files);
files.sort();
const violations = [];

for (const file of files) {
  const rel = path.relative(repoRoot, file);
  const text = fs.readFileSync(file, "utf8");
  const lineCount = text.split(/\r?\n/).length;
  if (lineCount > maxLines) {
    violations.push(`${rel}: ${lineCount} lines exceeds max ${maxLines}`);
  }
  if (file.endsWith(".sh")) {
    const hits = checkShellComments(text);
    if (hits.length > 0) {
      violations.push(`${rel}: shell comments on lines ${hits.join(", ")}`);
    }
  } else {
    const scan = scanJsLike(text);
    if (scan.commentLines.length > 0) {
      violations.push(`${rel}: comments on lines ${scan.commentLines.join(", ")}`);
    }
    if (scan.maxDepth > maxLoopDepth) {
      violations.push(`${rel}: loop nesting depth ${scan.maxDepth} at line ${scan.maxDepthLine} exceeds ${maxLoopDepth}`);
    }
  }
}

verifyIssuesFile(violations);

if (violations.length > 0) {
  console.error("Guardrail violations detected:");
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
}

console.log(`Guardrails verified OK across ${files.length} code files (0 comments, <=${maxLines} lines, <=${maxLoopDepth} loop nesting).`);
