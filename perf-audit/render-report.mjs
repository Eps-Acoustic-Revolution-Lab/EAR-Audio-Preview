import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

const auditDir = path.dirname(fileURLToPath(import.meta.url));
const resultsPath = path.join(auditDir, "results.json");
const issuesPath = path.join(auditDir, "issues.json");
const outPath = path.join(auditDir, "OFFLINE_PERFORMANCE_100_ISSUES.md");

const results = JSON.parse(fs.readFileSync(resultsPath, "utf8"));
const issues = JSON.parse(fs.readFileSync(issuesPath, "utf8"));

const categories = [
  "IPC & Memory",
  "Decoders",
  "STFT & Spectrogram",
  "Sequence & Harmonic",
  "Loudness & True Peak",
  "Comparison & Alignment",
  "FOA & Export",
  "Offline DSP Math",
  "Worker & Lifecycle",
];

function fmtMs(v) {
  return `${Number(v).toFixed(2)} ms`;
}

function fmtAlloc(v) {
  return `${Number(v).toFixed(1)} KiB`;
}

function fmtRss(v) {
  const n = Number(v);
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(2)} MB`;
}

function escapeCell(text) {
  return String(text ?? "—").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

const totalMeasured = issues.filter((i) => i.evidenceType === "MEASURED").length;
const totalCodeVerified = issues.filter(
  (i) => i.evidenceType === "CODE_VERIFIED",
).length;
const totalP0 = issues.filter((i) => i.severity === "P0").length;
const totalP1 = issues.filter((i) => i.severity === "P1").length;
const totalP2 = issues.filter((i) => i.severity === "P2").length;

const measuredP0 = issues
  .filter((i) => i.severity === "P0" && i.evidenceType === "MEASURED" && i.caseId && results.cases[i.caseId])
  .map((i) => ({ issue: i, metrics: results.cases[i.caseId] }))
  .sort((a, b) => b.metrics.meanMs - a.metrics.meanMs)
  .slice(0, 15);

const lines = [];
lines.push("# EAR Audio Preview — Offline Performance Audit (100 Verified Issues)");
lines.push("");
lines.push("## Executive Summary");
lines.push("");
lines.push(
  `This audit catalogs **${issues.length} distinct, code-verified offline performance issues** (\`PERF-001\` through \`PERF-100\`) across the TypeScript/Webview/WASM architecture of EAR Audio Preview at commit \`${results.meta.gitCommit}\`, paired with **${Object.keys(results.cases).length} real measured Node.js benchmark cases** and **${Object.keys(results.ratios).length} comparative scaling ratios** in \`perf-audit/results.json\`.`,
);
lines.push("");
lines.push("| Metric | Value |");
lines.push("| --- | --- |");
lines.push(`| Base Git Commit | \`${results.meta.gitCommit}\` |`);
lines.push(`| Runtime & Platform | Node \`${results.meta.node}\`, \`${results.meta.platform}/${results.meta.arch}\`, ${results.meta.cpus} CPUs, \`--expose-gc=${results.meta.gcExposed}\` |`);
lines.push(`| Benchmark Mode & Date | \`${results.meta.mode}\` (\`${results.meta.date}\`) |`);
lines.push(`| Total Issues | **${issues.length}** (\`PERF-001\`–\`PERF-100\`) |`);
lines.push(`| Evidence Split | **${totalMeasured} \`MEASURED\`** / **${totalCodeVerified} \`CODE_VERIFIED\`** |`);
lines.push(`| Severity Split | **${totalP0} P0** / **${totalP1} P1** / **${totalP2} P2** |`);
lines.push(`| Measured Cases / Ratios | **${Object.keys(results.cases).length} cases** across 8 suites / **${Object.keys(results.ratios).length} ratios** |`);
lines.push("");
lines.push("## Quick-Start Reproduction");
lines.push("");
lines.push("```bash");
lines.push("bash perf-audit/reproduce.sh");
lines.push("bash perf-audit/reproduce.sh --quick");
lines.push("node perf-audit/run.mjs --suite stft");
lines.push("node perf-audit/run.mjs --case loudness.ebur128.real.redundantTriplePass.300s");
lines.push("node perf-audit/verify-guardrails.mjs");
lines.push("node perf-audit/verify-issues.mjs");
lines.push("```");
lines.push("");
lines.push("## Category & Evidence Breakdown");
lines.push("");
lines.push("| Category | Total | P0 | P1 | P2 | MEASURED | CODE_VERIFIED |");
lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");

for (const cat of categories) {
  const inCat = issues.filter((i) => i.category === cat);
  const p0 = inCat.filter((i) => i.severity === "P0").length;
  const p1 = inCat.filter((i) => i.severity === "P1").length;
  const p2 = inCat.filter((i) => i.severity === "P2").length;
  const m = inCat.filter((i) => i.evidenceType === "MEASURED").length;
  const c = inCat.filter((i) => i.evidenceType === "CODE_VERIFIED").length;
  lines.push(`| ${cat} | ${inCat.length} | ${p0} | ${p1} | ${p2} | ${m} | ${c} |`);
}

lines.push(`| **Total** | **${issues.length}** | **${totalP0}** | **${totalP1}** | **${totalP2}** | **${totalMeasured}** | **${totalCodeVerified}** |`);
lines.push("");
lines.push("## Top 15 Measured P0 Bottlenecks");
lines.push("");
lines.push("| Rank | ID | Issue | Location | Case ID | Mean | p95 | Alloc/Op | RSS Delta |");
lines.push("| ---: | --- | --- | --- | --- | ---: | ---: | ---: | ---: |");

for (let idx = 0; idx < measuredP0.length; idx++) {
  const { issue, metrics } = measuredP0[idx];
  const loc = `\`${issue.file}:${issue.startLine}-${issue.endLine}\``;
  lines.push(
    `| ${idx + 1} | \`${issue.id}\` | ${escapeCell(issue.title)} | ${loc} | \`${issue.caseId}\` | ${fmtMs(metrics.meanMs)} | ${fmtMs(metrics.p95Ms)} | ${fmtAlloc(metrics.allocKbPerOp)} | ${fmtRss(metrics.rssDeltaMb)} |`,
  );
}

lines.push("");
lines.push("## Key Measured Scaling & Comparison Ratios");
lines.push("");
lines.push("| Ratio Key | Measured Factor |");
lines.push("| --- | ---: |");

for (const [key, val] of Object.entries(results.ratios)) {
  lines.push(`| \`${key}\` | **${Number(val).toFixed(3)}x** |`);
}

lines.push("");
lines.push("## Complete 100-Issue Catalog");

for (const cat of categories) {
  const inCat = issues.filter((i) => i.category === cat);
  lines.push("");
  lines.push(`### ${cat} (${inCat.length} Issues)`);
  for (const item of inCat) {
    lines.push("");
    lines.push(`#### ${item.id} — ${item.title}`);
    lines.push("");
    lines.push(`- **Severity / Evidence**: \`${item.severity}\` · \`${item.evidenceType}\``);
    lines.push(`- **Location**: \`${item.file}:${item.startLine}-${item.endLine}\` (\`${item.symbol}\`)`);
    if (item.evidenceType === "MEASURED") {
      lines.push(`- **Measured Metrics (\`${item.caseId}\`)**: ${item.observedMetrics}`);
      lines.push(`- **Repro**: \`${item.reproCommand}\``);
    } else {
      lines.push("- **Verification**: Static source verification (requires Electron/Chromium/VS Code host runtime)");
    }
    lines.push(`- **Root Cause**: ${item.rootCause}`);
    lines.push(`- **Impact**: ${item.impact}`);
    lines.push(`- **Rust Remediation (\`ear-core\` / \`ear-engine\`)**: ${item.rustFix}`);
  }
}

lines.push("");
fs.writeFileSync(outPath, lines.join("\n"), "utf8");
console.log(`Rendered ${outPath} (${issues.length} issues, ${lines.length} lines).`);
