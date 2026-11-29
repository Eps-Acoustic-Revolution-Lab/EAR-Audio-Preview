import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

const root = fileURLToPath(new URL("../", import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const workflow = yaml.load(
  fs.readFileSync(path.join(root, ".github/workflows/verify.yml"), "utf8"),
);

const commands = (job) =>
  job.steps.map((step) => step.run).filter((run) => typeof run === "string");

/** Shared assertions so the real workflow and a synthetic drift are judged alike. */
function assertVerifiedCi(document, scripts) {
  const check = document.jobs?.check;
  const sdk = document.jobs?.sdk;
  assert.ok(check, "verify.yml must keep the check job");
  assert.ok(sdk, "verify.yml must run SDK validation in CI, not only locally");

  const checkRuns = commands(check);
  assert.ok(
    checkRuns.some((run) => /\bnpm run check\b/.test(run)),
    "the check job must run the same canonical command documented for local use",
  );
  for (const duplicate of ["npm run typecheck", "npm run lint-check", "npm run format-check"]) {
    assert.ok(
      !checkRuns.some((run) => run.includes(duplicate)),
      `the check job must not restate ${duplicate}; npm run check already runs it`,
    );
  }
  const joined = checkRuns.join("\n");
  assert.match(joined, /npm run vsix/, "check must build the real package");
  assert.match(joined, /package-audit\.mjs/, "check must audit the shipped archive");
  assert.match(
    joined,
    /release-notes\.mjs[^\n]*--output/,
    "check must still stage the bilingual release body",
  );

  const sdkRuns = commands(sdk).join("\n");
  assert.match(sdkRuns, /npm run check:sdk/, "the sdk job must run the SDK checks");
  assert.match(
    scripts["check:sdk"] ?? "",
    /sdk:check:consumers/,
    "check:sdk must exercise a real consumer build, not only tarball packing",
  );
  assert.match(
    scripts["check:sdk"] ?? "",
    /sdk:check/,
    "check:sdk must install and import the packed tarballs",
  );
}

test("CI runs the canonical check path plus a real-consumer SDK job", () => {
  assertVerifiedCi(workflow, pkg.scripts);
});

test("the CI assertion rejects a workflow that duplicates local steps or drops SDK/archive checks", () => {
  const drift = (mutate) => {
    const copy = yaml.load(
      fs.readFileSync(path.join(root, ".github/workflows/verify.yml"), "utf8"),
    );
    mutate(copy);
    return () => assertVerifiedCi(copy, pkg.scripts);
  };
  assert.throws(
    drift((copy) => {
      copy.jobs.check.steps = copy.jobs.check.steps.map((step) =>
        step.run === "npm run check" ? { run: "npm run typecheck" } : step,
      );
    }),
    /canonical command/,
  );
  assert.throws(
    drift((copy) => {
      delete copy.jobs.sdk;
    }),
    /SDK validation/,
  );
  assert.throws(
    drift((copy) => {
      copy.jobs.check.steps = copy.jobs.check.steps.filter(
        (step) => !String(step.run ?? "").includes("package-audit"),
      );
    }),
    /audit/,
  );
  assert.throws(
    drift((copy) => {
      copy.jobs.check.steps = copy.jobs.check.steps.map((step) =>
        step.run === "npm run check"
          ? { run: "npm run check && npm run typecheck" }
          : step,
      );
    }),
    /restate/,
  );
  assert.throws(
    drift((copy) => {
      copy.jobs.check.steps = copy.jobs.check.steps.filter(
        (step) => !String(step.run ?? "").includes("--output"),
      );
    }),
    /release body/,
  );
});

test("package scripts expose one entry point for checks and one for the release gate", () => {
  const { check, ci } = pkg.scripts;
  const steps = check.split(/\s*&&\s*/);
  assert.ok(steps.includes("npm run typecheck"), "check must typecheck src");
  assert.ok(
    steps.includes("npm run bench:typecheck"),
    "check must typecheck the benchmark entries without running timings",
  );
  assert.match(check, /lint-check/, "check must lint");
  assert.match(check, /format-check/, "check must check formatting");
  assert.match(check, /test:tooling/, "check must run tooling tests");
  assert.match(check, /docs:check/, "check must validate release docs");
  assert.match(check, /npm test/, "check must run the full Jest suite");
  assert.match(ci, /npm run check/, "ci must reuse the canonical check path");
  assert.match(ci, /vsix/, "ci must package");
  assert.match(ci, /package:audit/, "ci must audit the package");
  assert.match(ci, /check:sdk/, "ci must validate the SDK");
});
