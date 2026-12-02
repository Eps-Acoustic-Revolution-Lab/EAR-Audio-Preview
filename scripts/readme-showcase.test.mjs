import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { marketplaceReadme } from "./extension-release.mjs";

const root = new URL("../", import.meta.url);
const read = (file) => readFileSync(new URL(file, root), "utf8");
const svg = "assets/demos/ear-showcase.svg";

test("both GitHub READMEs use the current standalone vector showcase", () => {
  for (const file of ["README.md", "README.zh-CN.md"]) {
    const source = read(file);
    assert.ok(
      source.includes(`src="${svg}"`),
      `${file} must embed the showcase`,
    );
    assert.ok(
      source.includes(
        `media="(prefers-reduced-motion: reduce)" srcset="${svg}#still"`,
      ),
    );
    assert.doesNotMatch(source, /-audio-workflow\.gif/);
  }
  const image = read(svg);
  assert.doesNotMatch(image, /<(?:script|image|foreignObject)\b/i);
  assert.doesNotMatch(image, /\b(?:href|src)=|@import|url\((?!#)/i);
  execFileSync(process.execPath, ["bench/demos/showcase.mjs", "--check"], {
    cwd: fileURLToPath(root),
    stdio: "pipe",
  });
});

test("the packaged README preserves release notes and links to the GitHub-only SVG", () => {
  const source = read("README.md");
  const expected =
    "[Watch the animated showcase on GitHub](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview#readme)";
  const result = marketplaceReadme(source);
  assert.doesNotMatch(result, /ear-showcase\.svg|github-showcase:/);
  assert.ok(result.includes(expected));
  assert.equal(
    result.replace(
      expected,
      source.match(
        /<!-- github-showcase:start -->[\s\S]*?<!-- github-showcase:end -->/,
      )[0],
    ),
    source,
  );
  assert.throws(() => marketplaceReadme(result), /one ordered/);
});
