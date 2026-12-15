import { spawnSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const distCli = path.join(repoRoot, ".perf-audit-dist", "perf-audit", "src", "cli.js");
const tsconfigPath = path.join(scriptDir, "tsconfig.json");
const rawArgs = process.argv.slice(2);
const forceRebuild = rawArgs.includes("--rebuild");
const forwardArgs = rawArgs.filter((a) => a !== "--rebuild");

function newestMtime(dirPath) {
  let latest = 0;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      const sub = newestMtime(full);
      if (sub > latest) {
        latest = sub;
      }
    } else if (entry.name.endsWith(".ts")) {
      const m = fs.statSync(full).mtimeMs;
      if (m > latest) {
        latest = m;
      }
    }
  }
  return latest;
}

function needsBuild() {
  if (forceRebuild || !fs.existsSync(distCli)) {
    return true;
  }
  const distMtime = fs.statSync(distCli).mtimeMs;
  const srcMtime = newestMtime(path.join(scriptDir, "src"));
  return srcMtime > distMtime;
}

if (needsBuild()) {
  const tscBin = path.join(repoRoot, "node_modules", ".bin", "tsc");
  const build = spawnSync(tscBin, ["-p", tsconfigPath], {
    cwd: repoRoot,
    stdio: "inherit",
  });
  if (build.status !== 0) {
    process.exit(build.status ?? 1);
  }
}

const run = spawnSync(
  process.execPath,
  ["--expose-gc", "--no-warnings", distCli, ...forwardArgs],
  {
    cwd: repoRoot,
    stdio: "inherit",
  },
);

process.exit(run.status ?? 1);
