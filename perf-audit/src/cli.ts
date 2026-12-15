import "./nodeShims";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execSync } from "child_process";
import { executeBenchCase } from "./harness";
import { collectCases, suiteBuilders } from "./suites/index";
import type { BenchMetrics, SuiteReport } from "./types";

function getArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return undefined;
}

function safeRatio(
  cases: Record<string, BenchMetrics>,
  numId: string,
  denId: string,
): number | undefined {
  const a = cases[numId];
  const b = cases[denId];
  if (!a || !b || b.meanMs <= 0) {
    return undefined;
  }
  return Number((a.meanMs / b.meanMs).toFixed(3));
}

function computeRatios(cases: Record<string, BenchMetrics>): Record<string, number> {
  const pairs: Array<[string, string, string]> = [
    ["ipcDoubleCopyVsSingleCopy50mb", "ipc.chunkDoubleCopy.50mb", "ipc.chunkSingleCopy.50mb"],
    ["webviewFloat32FromVsSlice300s", "ipc.webviewFloat32From.300sStereo", "ipc.webviewTypedSlice.300sStereo"],
    ["oggOpusTripleCrcVsSingle10mb", "decoders.oggOpusTripleCrc.10mb", "decoders.oggOpusSingleCrc.10mb"],
    ["essentiaVsOouraStft5s", "stft.essentia.real.5s.w2048h512", "stft.ooura.5s.w2048h512"],
    ["essentiaVsOouraStft30s", "stft.essentia.real.30s.w4096h1024", "stft.ooura.30s.w4096h1024"],
    ["essentiaVsOouraStft60s", "stft.essentia.real.60s.w4096h1024", "stft.ooura.60s.w4096h1024"],
    ["essentiaStft60sVs30sScaling", "stft.essentia.real.60s.w4096h1024", "stft.essentia.real.30s.w4096h1024"],
    ["oouraMelVsLinearStft30s", "stft.ooura.mel.30s.w4096h1024", "stft.ooura.30s.w4096h1024"],
    ["harmonic60sVs5sScaling", "harmonic.essentia.real.60s", "harmonic.essentia.real.5s"],
    ["ebur128TriplePassVsStereo60s", "loudness.ebur128.real.redundantTriplePass.60s", "loudness.ebur128.real.truePeakStereo.60s"],
    ["ebur128Triple300sVs60sScaling", "loudness.ebur128.real.redundantTriplePass.300s", "loudness.ebur128.real.redundantTriplePass.60s"],
    ["wav24VsWav16_60sStereo", "export.wav24.60sStereo", "export.wav16.60sStereo"],
    ["wav32fVsWav16_60sStereo", "export.wav32f.60sStereo", "export.wav16.60sStereo"],
    ["wav24VsWav16_300sStereo", "export.wav24.300sStereo", "export.wav16.300sStereo"],
    ["alignedForcedYieldVsDirect60s", "export.alignedBufferForcedYields.60sStereo", "export.alignedBufferDirectCopy.60sStereo"],
    ["alignmentComplexVsOouraRealFft64k", "math.alignmentComplexFft.65536", "math.oouraRealFft.65536"],
    ["alignmentMaxLag10sVs2s60s", "comparison.alignment.estimate.60sMaxLag10s", "comparison.alignment.estimate.60sStereo"],
    ["weightedRmsAVsZ", "descriptors.weightedRms.A.500frames", "descriptors.weightedRms.Z.500frames"],
  ];
  const out: Record<string, number> = {};
  for (const [name, numId, denId] of pairs) {
    const val = safeRatio(cases, numId, denId);
    if (val !== undefined) {
      out[name] = val;
    }
  }
  return out;
}

function readGitCommit(): string {
  try {
    return execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--list")) {
    const all = collectCases();
    console.log(`Suites: ${Object.keys(suiteBuilders).join(", ")}`);
    for (const c of all) {
      console.log(`  [${c.suite}] ${c.id}`);
    }
    return;
  }

  const suite = getArg(args, "--suite");
  const caseFilter = getArg(args, "--case");
  const jsonOut = getArg(args, "--json");
  const quick = args.includes("--quick");

  const casesToRun = collectCases(suite, caseFilter);
  if (casesToRun.length === 0) {
    throw new Error(`No matching benchmark cases for suite=${suite ?? "*"} case=${caseFilter ?? "*"}`);
  }

  const results: Record<string, BenchMetrics> = {};
  for (const bench of casesToRun) {
    const metrics = await executeBenchCase(bench, quick);
    results[bench.id] = metrics;
    const allocStr = metrics.allocKbPerOp >= 0 ? `${metrics.allocKbPerOp} KiB` : "n/a";
    console.log(
      `${bench.id.padEnd(48)} mean=${metrics.meanMs.toFixed(2).padStart(9)}ms  ` +
        `p95=${metrics.p95Ms.toFixed(2).padStart(9)}ms  alloc=${allocStr.padStart(12)}  ` +
        `rssΔ=${metrics.rssDeltaMb.toFixed(1).padStart(6)}MB`,
    );
  }

  const ratios = computeRatios(results);
  const ratioKeys = Object.keys(ratios);
  if (ratioKeys.length > 0) {
    console.log("\nKey Ratios:");
    for (const key of ratioKeys) {
      console.log(`  ${key.padEnd(40)} ${ratios[key].toFixed(3)}x`);
    }
  }

  if (jsonOut) {
    const report: SuiteReport = {
      meta: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        cpus: os.cpus().length,
        gcExposed: typeof (global as { gc?: () => void }).gc === "function",
        mode: quick ? "quick" : "full",
        date: new Date().toISOString(),
        gitCommit: readGitCommit(),
      },
      cases: results,
      ratios,
    };
    const absPath = path.resolve(process.cwd(), jsonOut);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, JSON.stringify(report, null, 2) + "\n", "utf8");
    console.log(`\nSaved JSON report: ${absPath} (${Object.keys(results).length} cases)`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack : String(err));
  process.exit(1);
});
