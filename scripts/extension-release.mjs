import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const start = "<!-- github-showcase:start -->";
const end = "<!-- github-showcase:end -->";
const showcaseLink =
  "[Watch the animated showcase on GitHub](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview#readme)";

export function marketplaceReadme(source) {
  const from = source.indexOf(start);
  const to = source.indexOf(end);
  if (
    from < 0 ||
    to < from ||
    from !== source.lastIndexOf(start) ||
    to !== source.lastIndexOf(end)
  ) {
    throw new Error("README.md must have one ordered GitHub showcase block");
  }
  return source.slice(0, from) + showcaseLink + source.slice(to + end.length);
}

function run(command, args) {
  if (command !== "package" && command !== "publish") {
    throw new Error("Expected a vsce package or publish command");
  }
  const require = createRequire(import.meta.url);
  const readme = marketplaceReadme(
    readFileSync(path.join(root, "README.md"), "utf8"),
  );
  const staging = path.join(root, ".local-release");
  mkdirSync(staging, { recursive: true });
  const temp = mkdtempSync(path.join(staging, "readme-"));
  try {
    const target = path.join(temp, "marketplace.md");
    writeFileSync(target, readme);
    const result = spawnSync(
      process.execPath,
      [
        require.resolve("@vscode/vsce/vsce"),
        command,
        ...(command === "package" ? ["--no-dependencies"] : []),
        ...args,
        "--readme-path",
        path.relative(root, target),
      ],
      { cwd: root, stdio: "inherit" },
    );
    if (result.error) throw result.error;
    return result.status ?? 1;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = run(process.argv[2], process.argv.slice(3));
}
