import { checkBinaryIpc } from "./check-binary-ipc.mjs";
import { checkFileLines } from "./check-file-lines.mjs";
import { checkLayerBoundaries } from "./check-layer-boundaries.mjs";
import { checkLoopDepth } from "./check-loop-depth.mjs";
import { checkPerfAntipatterns } from "./check-perf-antipatterns.mjs";
import { checkZeroComments } from "./check-zero-comments.mjs";
import {
  isDirectRun,
  loadTsParser,
  printCheckSummary,
  resolveRepoRoot,
} from "./shared.mjs";

export function runAllGuards(options = {}) {
  const repoRoot = options.repoRoot ?? resolveRepoRoot(import.meta.url);
  const tsParser = options.tsParser ?? loadTsParser(repoRoot);
  const sharedOpts = {
    repoRoot,
    tsParser,
    ratchetPath: options.ratchetPath,
  };

  const results = [
    checkFileLines(sharedOpts),
    checkLoopDepth(sharedOpts),
    checkZeroComments(sharedOpts),
    checkPerfAntipatterns(sharedOpts),
    checkLayerBoundaries(sharedOpts),
    checkBinaryIpc(sharedOpts),
  ];

  const ok = results.every((r) => r.ok);
  const totalViolations = results.reduce(
    (sum, r) => sum + r.violations.length,
    0,
  );
  const totalShrunk = results.reduce(
    (sum, r) => sum + (r.shrunk ? r.shrunk.length : 0),
    0,
  );

  return { ok, totalViolations, totalShrunk, results };
}

if (isDirectRun(import.meta.url)) {
  const jsonMode = process.argv.includes("--json");
  const summary = runAllGuards();
  if (jsonMode) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    for (const res of summary.results) {
      printCheckSummary(res);
    }
    const status = summary.ok ? "ALL GUARDS PASSED" : "GUARD CHECKS FAILED";
    console.log(
      `${status}: ${summary.results.length} checks, ${summary.totalViolations} violations, ${summary.totalShrunk} ratchet improvements.`,
    );
  }
  process.exit(summary.ok ? 0 : 1);
}
