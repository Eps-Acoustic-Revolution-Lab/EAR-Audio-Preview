import type * as ChildProcessModule from "child_process";
import type * as FsModule from "fs";
import * as path from "path";

export interface NodeRuntime {
  childProcess: typeof ChildProcessModule;
  fs: typeof FsModule;
}

export function loadNodeBuiltin<T>(moduleName: string): T | null {
  if (typeof process === "undefined" || !process.versions?.node) {
    return null;
  }
  try {
    const getBuiltin = (
      process as NodeJS.Process & {
        getBuiltinModule?: (id: string) => unknown;
      }
    ).getBuiltinModule;
    if (typeof getBuiltin === "function") {
      const mod = getBuiltin(moduleName);
      if (mod) {
        return mod as T;
      }
    }
    const modObj =
      typeof module === "object"
        ? (module as unknown as Record<string, unknown>)
        : null;
    const req = modObj?.["require"];
    if (typeof req === "function") {
      return (req as (id: string) => T)(moduleName);
    }
    return null;
  } catch {
    return null;
  }
}

export function loadNodeRuntime(): NodeRuntime | null {
  const childProcess =
    loadNodeBuiltin<typeof ChildProcessModule>("child_process");
  const fs = loadNodeBuiltin<typeof FsModule>("fs");
  if (!childProcess || !fs) {
    return null;
  }
  return { childProcess, fs };
}

function isExecutableFile(fsMod: typeof FsModule, filePath: string): boolean {
  if (!filePath) {
    return false;
  }
  try {
    const stat = fsMod.statSync(filePath);
    if (!stat.isFile()) {
      return false;
    }
    if (process.platform !== "win32") {
      fsMod.accessSync(filePath, fsMod.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export function isRustEngineDisabled(): boolean {
  return (
    typeof process !== "undefined" && process.env?.EAR_ENGINE_DISABLE === "1"
  );
}

export function discoverRustEngineBinary(explicitPath?: string): string | null {
  if (isRustEngineDisabled()) {
    return null;
  }
  const runtime = loadNodeRuntime();
  if (!runtime) {
    return null;
  }
  if (explicitPath !== undefined) {
    return isExecutableFile(runtime.fs, explicitPath) ? explicitPath : null;
  }
  const envBin = process.env?.EAR_ENGINE_BIN?.trim();
  if (envBin && isExecutableFile(runtime.fs, envBin)) {
    return envBin;
  }
  const binName =
    process.platform === "win32" ? "ear-engine.exe" : "ear-engine";
  const roots = Array.from(
    new Set([
      path.resolve(__dirname, ".."),
      path.resolve(__dirname, "../.."),
      process.cwd(),
    ]),
  );
  const candidates: string[] = [path.join(__dirname, "bin", binName)];
  for (let i = 0; i < roots.length; i++) {
    candidates.push(path.join(roots[i], "dist", "bin", binName));
  }
  for (let i = 0; i < roots.length; i++) {
    candidates.push(path.join(roots[i], "rust", "target", "release", binName));
  }
  for (let i = 0; i < roots.length; i++) {
    candidates.push(path.join(roots[i], "rust", "target", "debug", binName));
  }
  for (let i = 0; i < candidates.length; i++) {
    if (isExecutableFile(runtime.fs, candidates[i])) {
      return candidates[i];
    }
  }
  return null;
}

export function toNonNegativeInt(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.round(value);
}
