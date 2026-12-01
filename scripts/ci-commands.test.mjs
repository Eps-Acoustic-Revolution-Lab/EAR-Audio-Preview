import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { sdkPublishOrder } from "./sdk-config.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const workflow = yaml.load(
  fs.readFileSync(path.join(root, ".github/workflows/verify.yml"), "utf8"),
);
const sdkReleaseWorkflow = yaml.load(
  fs.readFileSync(path.join(root, ".github/workflows/sdk-release.yml"), "utf8"),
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

function assertSdkReleaseWorkflow(document) {
  assert.deepEqual(
    document.on?.push?.tags,
    ["sdk-v*"],
    "sdk-release.yml must trigger on sdk-v* tags",
  );
  assert.ok(
    document.on?.workflow_dispatch?.inputs?.version,
    "sdk-release.yml must expose workflow_dispatch version input",
  );
  assert.ok(
    document.on?.workflow_dispatch?.inputs?.dry_run,
    "sdk-release.yml must expose workflow_dispatch dry_run input",
  );
  assert.equal(
    document.permissions?.contents,
    "read",
    "sdk-release.yml must keep contents: read",
  );
  assert.equal(
    document.permissions?.["id-token"],
    "write",
    "sdk-release.yml must grant id-token: write for npm OIDC Trusted Publishing",
  );

  const jobs = Object.values(document.jobs ?? {});
  assert.equal(jobs.length, 1, "sdk-release.yml must define one publish job");
  const [publishJob] = jobs;

  const setupNode = publishJob.steps?.find((step) =>
    String(step.uses ?? "").startsWith("actions/setup-node@"),
  );
  assert.equal(
    String(setupNode?.with?.["node-version"]),
    "24",
    "sdk-release.yml must use Node 24 for npm >= 11.5.1 OIDC Trusted Publishing",
  );
  assert.equal(
    setupNode?.with?.["registry-url"],
    "https://registry.npmjs.org",
    "sdk-release.yml must configure registry-url",
  );

  const runs = commands(publishJob).join("\n");
  assert.match(runs, /\bnpm ci\b/, "sdk-release.yml must install with npm ci");
  assert.match(
    runs,
    /\bnpm run check:sdk\b/,
    "sdk-release.yml must run npm run check:sdk",
  );
  assert.match(
    runs,
    /sdk-version\.mjs\s+--check\s+--expect/,
    "sdk-release.yml must enforce lockstep sdk-version --check --expect",
  );
  assert.match(
    runs,
    /npm view\s+"@ear-audio\/\$\{pkg\}@\$\{VERSION\}"\s+version/,
    "sdk-release.yml must check npm view for idempotent publishing",
  );
  assert.match(
    runs,
    /npm publish --provenance --access public/,
    "sdk-release.yml must publish with --provenance --access public",
  );
  assert.match(
    runs,
    /npm publish --dry-run --access public/,
    "sdk-release.yml must support --dry-run --access public",
  );
  assert.match(
    runs,
    /examples\/sdk-native/,
    "sdk-release.yml must run post-publish smoke check on examples/sdk-native",
  );
  assert.match(
    runs,
    /importmap/,
    "sdk-release.yml smoke check must verify importmap targets",
  );

  const packagesMatch = runs.match(/PACKAGES=\(([\s\S]*?)\)/);
  assert.ok(
    packagesMatch,
    "sdk-release.yml must declare PACKAGES=(...) in topological publish order",
  );
  const declaredOrder = packagesMatch[1]
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  assert.deepEqual(
    declaredOrder,
    sdkPublishOrder,
    "sdk-release.yml PACKAGES order must match sdkPublishOrder",
  );
}

test("sdk-release.yml configures OIDC provenance, topological publishing, and post-publish smoke check", () => {
  assertSdkReleaseWorkflow(sdkReleaseWorkflow);
});

test("sdk-release assertion rejects missing OIDC permission, dropped checks, or bad publish order", () => {
  const drift = (mutate) => {
    const copy = yaml.load(
      fs.readFileSync(
        path.join(root, ".github/workflows/sdk-release.yml"),
        "utf8",
      ),
    );
    mutate(copy);
    return () => assertSdkReleaseWorkflow(copy);
  };
  assert.throws(
    drift((copy) => {
      delete copy.permissions["id-token"];
    }),
    /id-token/,
  );
  assert.throws(
    drift((copy) => {
      copy.jobs.publish.steps = copy.jobs.publish.steps.map((step) =>
        typeof step.run === "string"
          ? { ...step, run: step.run.replace("npm run check:sdk", "true") }
          : step,
      );
    }),
    /check:sdk/,
  );
  assert.throws(
    drift((copy) => {
      copy.jobs.publish.steps = copy.jobs.publish.steps.map((step) =>
        typeof step.run === "string"
          ? {
              ...step,
              run: step.run.replace(
                "dsp\n  core",
                "core\n  dsp",
              ).replace(/dsp\s+core/, "core\n            dsp"),
            }
          : step,
      );
    }),
    /sdkPublishOrder/,
  );
});
