import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { REPO } from "./source-scan.mjs";

const readWorkflow = (name) => parse(readFileSync(join(REPO, `.github/workflows/${name}.yml`), "utf8"));
const ci = readWorkflow("ci");
const { checks, lint, "browser-suites": browser } = ci.jobs;
const steps = browser.steps;
const appSteps = ["Build index.html and stamp sw.js", "sw.js is committed with the current VERSION stamp", "Select persistent Chromium cache", "Install Chromium", "Pick this runner's port block", "Browser suites 01 (core) and 52 (content security policy)", "Browser suites for save, typing, undo and export"];
assert.equal(ci.jobs.changes.outputs.app, "${{ steps.classify.outputs.app }}");
assert.equal(ci.jobs.changes.outputs.code, "${{ steps.classify.outputs.code }}");
assert.equal(browser.if, "needs.changes.outputs.app == 'true' && needs.changes.outputs.tested != 'true'");
assert.equal(checks.if, "needs.changes.outputs.code == 'true' && needs.changes.outputs.tested != 'true'");
assert.equal(lint.if, checks.if);
assert.deepEqual(lint.steps.slice(1, 3), checks.steps.slice(1, 3));
for (const job of [checks, lint, browser]) {
  assert.equal(job.needs, "changes");
  assert.equal(job["continue-on-error"], undefined);
  for (const step of job.steps) assert.equal(step["continue-on-error"], undefined, step.name ?? step.uses);
}
for (const name of appSteps) {
  const step = steps.find((s) => s.name === name);
  assert.ok(step, name);
  assert.equal(step.if, undefined, name);
}
assert.equal(steps.find((s) => s.name === "Upload the built app")?.if, "needs.changes.outputs.app == 'true' && github.event_name == 'push'");
assert.equal(steps.find((s) => s.name === "Upload the suite logs")?.if, "failure()");
const lintStep = lint.steps.find((s) => s.name === "Lint");
assert.equal(lintStep.if, undefined);
assert.equal(lintStep.run, "npm run lint -- --concurrency 2");
const staticChecks = checks.steps.find((s) => s.name === "Types and repository checks");
assert.equal(staticChecks.if, undefined);
assert.equal(checks.steps.find((s) => s.uses?.startsWith("actions/checkout@")).with["fetch-depth"], 2);
const cache = steps.find((s) => s.name === "Select persistent Chromium cache");
assert.equal(browser.env.PLAYWRIGHT_BROWSERS_PATH, undefined);
if (existsSync(join(REPO, ".github/workflows/nightly.yml"))) {
  const job = readWorkflow("nightly").jobs.suites;
  assert.equal(cache.run, job.steps.find((s) => s.name === cache.name)?.run);
  assert.equal(job.env.PLAYWRIGHT_BROWSERS_PATH, undefined);
}
assert.ok(cache.run.includes("$RUNNER_TOOL_CACHE/splitpage-playwright/$PLAYWRIGHT_VERSION"));
assert.ok(!cache.run.includes("github.workspace"));
assert.ok(steps.findIndex((s) => s.name === cache.name) < steps.findIndex((s) => s.name === "Install Chromium"));
const testSteps = parse(readFileSync(join(REPO, ".github/actions/root-test-setup/action.yml"), "utf8")).runs.steps;
assert.equal(testSteps.find((s) => s.name === cache.name)?.run, cache.run);
assert.ok(testSteps.findIndex((s) => s.name === cache.name) < testSteps.findIndex((s) => s.name === "Install Chromium"));
for (const job of [ci.jobs.tests, readWorkflow("nightly").jobs["root-tests"]]) {
  assert.equal(job.steps[1].uses, "./.github/actions/root-test-setup");
  assert.ok(job.steps[2].run.includes("npm run test:all"));
}
assert.equal(ci.jobs.tests.env.SPLITPAGE_CHROME_ARGS, browser.env.SPLITPAGE_CHROME_ARGS);

const gitPath = process.platform === "win32" ? spawnSync("git", ["--exec-path"], { encoding: "utf8" }).stdout?.trim() : null;
const bash = process.platform === "win32" ? resolve(gitPath, "../../../bin/bash.exe") : "bash";
const work = mkdtempSync(join(tmpdir(), "splitpage-cache-check-"));
try {
  for (const status of [0, 1]) {
    const fake = `npm() { echo "npm $*"; return ${status}; }\n`;
    const run = spawnSync(bash, ["-e", "-c", fake + lintStep.run], { encoding: "utf8" });
    assert.equal(run.status, status, run.stderr);
    assert.equal(run.stdout.trim(), lintStep.run);
  }
  const types = "run typecheck -- --fresh";
  const gates = ["run check:deps", "run check:comments", "run check:size -- --base HEAD~1", "run check:mutants"];
  for (const failures of [[], [types], ...gates.map((gate) => [gate]), [types, gates[0]]]) {
    const fake = 'npm() { echo "npm $*"; [[ "$FAILURES" != *"|$*|"* ]]; }\n';
    const env = { ...process.env, RUNNER_TEMP: work.replaceAll("\\", "/"), FAILURES: `|${failures.join("|")}|` };
    const run = spawnSync(bash, ["-e", "-c", fake + staticChecks.run], { env, encoding: "utf8" });
    assert.equal(run.status, failures.length ? 1 : 0, `failed ${failures}: ${run.stderr}`);
    const failedGate = gates.findIndex((gate) => failures.includes(gate));
    const expected = [...gates.slice(0, failedGate < 0 ? gates.length : failedGate + 1), types];
    assert.deepEqual(run.stdout.split(/\r?\n/).filter((line) => line.startsWith("npm ")), expected.map((command) => `npm ${command}`));
  }
  const smokeLibraries = ci.jobs["desktop-smoke"].steps.find((s) => s.name === "Xvfb and Chromium's shared libraries").run;
  for (const [name, script] of [["browser suites", steps.find((s) => s.name === "Install Chromium").run], ["root tests", testSteps.find((s) => s.name === "Install Chromium").run], ["desktop smoke", smokeLibraries]]) {
    for (const missing of [false, true]) {
      const fake = `npx() { echo "npx $*"; }\nsudo() { :; }\nfind() { echo /browser/chrome; }\nXvfb() { :; }\nldd() { echo "libnss3.so => ${missing ? "not found" : "/lib/libnss3.so"}"; }\n`;
      const run = spawnSync(bash, ["-eo", "pipefail", "-c", fake + script], { env: { ...process.env, PLAYWRIGHT_VERSION: "1.63.0", PLAYWRIGHT_BROWSERS_PATH: "/browser", GITHUB_ENV: join(work, "chromium-env").replaceAll("\\", "/") }, encoding: "utf8" });
      assert.equal(run.status, 0, `${name}: ${run.stderr}`);
      assert.equal(run.stdout.includes("install-deps chromium"), missing, `${name} installs system libraries only when one is missing`);
    }
  }
  const output = join(work, "github-env");
  const toolCache = join(work, "tool cache").replaceAll("\\", "/");
  const result = spawnSync(bash, ["-e", "-c", cache.run], {
    env: { ...process.env, RUNNER_TOOL_CACHE: toolCache, PLAYWRIGHT_VERSION: "1.63.0", GITHUB_ENV: output.replaceAll("\\", "/") },
    encoding: "utf8"
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.equal(readFileSync(output, "utf8").trim(), `PLAYWRIGHT_BROWSERS_PATH=${toolCache}/splitpage-playwright/1.63.0`);
  assert.notEqual(spawnSync(bash, ["-e", "-c", cache.run], {
    env: { ...process.env, RUNNER_TOOL_CACHE: "", PLAYWRIGHT_VERSION: "1.63.0", GITHUB_ENV: output.replaceAll("\\", "/") }
  }).status, 0);
} finally {
  rmSync(work, { recursive: true, force: true });
}

const classifier = ci.jobs.changes.steps;
assert.deepEqual(classifier.map((s) => s.uses ?? s.id), ["actions/checkout@v7", "classify", "tested"]);
assert.deepEqual(classifier[0].with, { "fetch-depth": 0, filter: "blob:none", "sparse-checkout": "tools" });
for (const step of classifier) assert.equal(step["continue-on-error"], undefined);

console.log("CI filtering preserves required checks; persistent versioned browser cache works with spaces");
