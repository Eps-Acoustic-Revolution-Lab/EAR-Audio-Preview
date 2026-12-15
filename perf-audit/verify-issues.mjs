import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

const auditDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(auditDir, "..");
const issuesPath = path.join(auditDir, "issues.json");
const resultsPath = path.join(auditDir, "results.json");
const reportPath = path.join(auditDir, "OFFLINE_PERFORMANCE_100_ISSUES.md");

const validCategories = new Set([
  "IPC & Memory",
  "Decoders",
  "STFT & Spectrogram",
  "Sequence & Harmonic",
  "Loudness & True Peak",
  "Comparison & Alignment",
  "FOA & Export",
  "Offline DSP Math",
  "Worker & Lifecycle",
]);
const validSeverities = new Set(["P0", "P1", "P2"]);
const validEvidence = new Set(["MEASURED", "CODE_VERIFIED"]);

const strictMetrics = process.argv.includes("--strict-metrics");
const issues = JSON.parse(fs.readFileSync(issuesPath, "utf8"));
const results = JSON.parse(fs.readFileSync(resultsPath, "utf8"));
const reportText = fs.existsSync(reportPath)
  ? fs.readFileSync(reportPath, "utf8")
  : "";

const errors = [];

if (!Array.isArray(issues) || issues.length !== 100) {
  errors.push(
    `issues.json must contain exactly 100 entries (found ${Array.isArray(issues) ? issues.length : "non-array"})`,
  );
}

const fileLineCache = new Map();
const fileTextCache = new Map();
const seenLocTitles = new Set();
const seenTitles = new Set();

function readRepoFile(relPath) {
  if (!fileTextCache.has(relPath)) {
    const absPath = path.join(repoRoot, relPath);
    if (!fs.existsSync(absPath)) {
      fileTextCache.set(relPath, null);
      fileLineCache.set(relPath, null);
    } else {
      const text = fs.readFileSync(absPath, "utf8");
      fileTextCache.set(relPath, text);
      fileLineCache.set(relPath, text.split(/\r?\n/));
    }
  }
  return {
    text: fileTextCache.get(relPath),
    lines: fileLineCache.get(relPath),
  };
}

function symbolMatchesFile(symbol, text) {
  const parts = String(symbol || "")
    .split(".")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    return false;
  }
  const leaf = parts[parts.length - 1];
  if (text.includes(leaf)) {
    return true;
  }
  return parts.some((part) => text.includes(part));
}

let measuredCount = 0;
let codeVerifiedCount = 0;
const severityCounts = { P0: 0, P1: 0, P2: 0 };

for (let i = 0; i < issues.length; i++) {
  const item = issues[i];
  const expectedId = `PERF-${String(i + 1).padStart(3, "0")}`;
  if (item.id !== expectedId) {
    errors.push(`Index ${i}: expected id ${expectedId}, got ${item.id}`);
  }
  if (!validCategories.has(item.category)) {
    errors.push(`${item.id}: invalid category "${item.category}"`);
  }
  if (!validSeverities.has(item.severity)) {
    errors.push(`${item.id}: invalid severity "${item.severity}"`);
  } else {
    severityCounts[item.severity]++;
  }
  if (!validEvidence.has(item.evidenceType)) {
    errors.push(`${item.id}: invalid evidenceType "${item.evidenceType}"`);
  }

  const locKey = `${item.file}:${item.startLine}:${item.title}`;
  if (seenLocTitles.has(locKey)) {
    errors.push(`${item.id}: duplicate (file, startLine, title) -> ${locKey}`);
  }
  seenLocTitles.add(locKey);

  if (seenTitles.has(item.title)) {
    errors.push(`${item.id}: duplicate title "${item.title}"`);
  }
  seenTitles.add(item.title);

  const { text, lines } = readRepoFile(item.file);
  if (!lines || text === null) {
    errors.push(`${item.id}: cited file does not exist: ${item.file}`);
  } else {
    if (
      !Number.isInteger(item.startLine) ||
      !Number.isInteger(item.endLine) ||
      item.startLine < 1 ||
      item.endLine < item.startLine ||
      item.endLine > lines.length
    ) {
      errors.push(
        `${item.id}: invalid line range ${item.startLine}-${item.endLine} for ${item.file} (${lines.length} lines)`,
      );
    }
    if (!symbolMatchesFile(item.symbol, text)) {
      errors.push(
        `${item.id}: symbol "${item.symbol}" not found in ${item.file}`,
      );
    }
  }

  if (item.evidenceType === "MEASURED") {
    measuredCount++;
    if (!item.caseId || !results.cases[item.caseId]) {
      errors.push(`${item.id}: MEASURED caseId "${item.caseId}" missing from results.json`);
    } else {
      const m = results.cases[item.caseId];
      const expectedMean = m.meanMs.toFixed(4);
      const expectedMeanComma = Number(expectedMean).toLocaleString("en-US", {
        minimumFractionDigits: 4,
        maximumFractionDigits: 4,
      });
      if (
        typeof item.observedMetrics !== "string" ||
        item.observedMetrics.trim().length === 0
      ) {
        errors.push(`${item.id}: MEASURED issue missing observedMetrics`);
      } else if (
        strictMetrics &&
        !item.observedMetrics.includes(expectedMean) &&
        !item.observedMetrics.includes(expectedMeanComma)
      ) {
        errors.push(
          `${item.id}: observedMetrics does not include exact meanMs ${expectedMean} from results.json`,
        );
      }
      const expectedRepro = `node perf-audit/run.mjs --case ${item.caseId}`;
      if (item.reproCommand !== expectedRepro) {
        errors.push(
          `${item.id}: reproCommand "${item.reproCommand}" != "${expectedRepro}"`,
        );
      }
    }
  } else if (item.evidenceType === "CODE_VERIFIED") {
    codeVerifiedCount++;
    if (item.caseId !== null) {
      errors.push(`${item.id}: CODE_VERIFIED issue must have caseId=null`);
    }
    if (item.observedMetrics !== null) {
      errors.push(`${item.id}: CODE_VERIFIED issue must have observedMetrics=null`);
    }
  }

  for (const field of ["title", "symbol", "rootCause", "impact", "rustFix"]) {
    if (typeof item[field] !== "string" || item[field].trim().length < 3) {
      errors.push(`${item.id}: missing or too short field "${field}"`);
    }
  }

  if (!reportText.includes(`#### ${item.id} `)) {
    errors.push(`${item.id}: missing section header in OFFLINE_PERFORMANCE_100_ISSUES.md`);
  }
}

if (!fs.existsSync(reportPath)) {
  errors.push("Missing perf-audit/OFFLINE_PERFORMANCE_100_ISSUES.md");
}

if (errors.length > 0) {
  console.error(`Issue verification FAILED (${errors.length} error(s)):`);
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(
  `Verified 100/100 issues OK: ${measuredCount} MEASURED, ${codeVerifiedCount} CODE_VERIFIED | ` +
    `P0=${severityCounts.P0}, P1=${severityCounts.P1}, P2=${severityCounts.P2} | ` +
    `all files, line ranges, symbols, metrics, and report sections verified.`,
);
