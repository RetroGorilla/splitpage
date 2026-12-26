import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { REPO, listRepoFiles } from "./source-scan.mjs";
import { loadGraph } from "./dep-report.mjs";
import { GROUP_SECONDS, parseShard, shardPositions, smokeGroups } from "../desktop/test/smoke.mjs";
import { assignShards, discover, rootTestNeedsChromium, unweightedFiles } from "./run-tests.mjs";

const workflow = parse(readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8"));
const { changes, checks, lint, "browser-suites": browser, tests, gate } = workflow.jobs;
const rootShards = tests.strategy.matrix.shard;
const shardCount = rootShards.length;
const files = listRepoFiles(REPO);
const found = discover(files).groups;
const discovered = found.flatMap((entry) => entry.files).sort();
for (const count of [3, 4, shardCount]) assert.deepEqual(assignShards(found, count).flat().sort(), discovered);
assert.ok(assignShards(found, shardCount).every((files) => files.length > 0));
const smoke = workflow.jobs["desktop-smoke"];
assert.equal(smoke.needs, "changes");
assert.equal(smoke["runs-on"], "ubuntu-24.04");
assert.equal(smoke["timeout-minutes"], 90);
const smokeCount = smoke.strategy.matrix.shard.length;
assert.deepEqual(smoke.strategy.matrix.shard, Array.from({ length: smokeCount }, (_, index) => index + 1));
assert.equal(smoke.strategy["fail-fast"], false);
assert.equal(smoke.name, `Desktop smoke (\${{ matrix.shard }}/${smokeCount})`);
assert.ok(smoke.steps.at(-1).run.includes(`--shard "\${{ matrix.shard }}/${smokeCount}"`));
const groups = smokeGroups({ name: "dev" }, "");
const names = groups.map(([name]) => name);
assert.equal(new Set(names).size, names.length);
assert.deepEqual(Object.keys(GROUP_SECONDS).filter((name) => !names.includes(name)), []);
const everyPosition = [...groups.keys()];
const added = [...groups, ["a group nobody has timed", () => {}]];
for (const windows of [false, true]) {
  assert.deepEqual([...shardPositions(groups, null, windows)], everyPosition);
  const hookFree = Array.from({ length: 7 }, (_, index) => [...shardPositions(groups, { index: index + 1, total: 7 }, windows, true)]);
  for (const positions of hookFree) {
    assert.ok(positions.some(i => groups[i][2]?.hookFree && (windows || !groups[i][2].windowsOnly)), "each hook-free shard needs a runnable group");
  }
  assert.deepEqual(hookFree.flat().sort((a, b) => a - b), everyPosition);
  for (const [list, total] of [[groups, smokeCount], [added, smokeCount], [groups, 2], [groups, 3], [groups, 7]]) {
    const shards = Array.from({ length: total }, (_, index) => [...shardPositions(list, { index: index + 1, total }, windows)]);
    assert.ok(shards.every((positions) => positions.length > 0));
    assert.deepEqual(shards.flat().sort((a, b) => a - b), [...list.keys()]);
  }
}
for (const bad of ["0/3", "4/3", "1", "", undefined]) assert.throws(() => parseShard(bad));
const emptyShard = groups.length + 1;
const emptySmoke = spawnSync(process.execPath, [
  join(REPO, "desktop/test/smoke.mjs"), "--exe", "never-launched.exe", "--hook-free", "--shard", `${emptyShard}/${emptyShard}`
], { encoding: "utf8" });
assert.equal(emptySmoke.status, 1, emptySmoke.stdout + emptySmoke.stderr);
assert.match(emptySmoke.stdout, /NOTHING RAN/);
assert.doesNotMatch(emptySmoke.stdout, /ALL PASS/);
assert.equal(smoke.if, "needs.changes.outputs.desktop == 'true' && needs.changes.outputs.tested != 'true'");
assert.equal(changes.outputs.desktop, "${{ steps.classify.outputs.desktop }}");
assert.equal(checks.steps.find((s) => s.run === "node tools/build-preload.mjs && node tools/check-preload.mjs").if, undefined);
const appOnly = (s) => /^node build\.mjs|playwright@|run-suites/.test(s.run ?? "");
assert.equal(browser.if, "needs.changes.outputs.app == 'true' && needs.changes.outputs.tested != 'true'");
assert.equal(browser.steps.filter(appOnly).length, 4);
assert.equal(checks.steps.some(appOnly), false);
assert.deepEqual(rootShards, Array.from({ length: shardCount }, (_, index) => index + 1));
assert.equal(shardCount, 23);
assert.equal(tests.name, `Tests (\${{ matrix.shard }}/${shardCount})`);
assert.equal(tests.strategy["fail-fast"], false);
assert.equal(tests.needs, "changes");
assert.equal(tests.if, "needs.changes.outputs.root_due == 'true'");
for (const job of [checks, lint, browser]) assert.equal(tests["runs-on"], job["runs-on"]);
assert.equal(tests["runs-on"], changes["runs-on"]);
for (const job of [checks, lint, browser]) assert.equal(job.steps.some((s) => s.run?.includes("npm run test:all")), false);
assert.equal(tests.steps.filter((s) => s.run?.includes("npm run test:all")).length, 1);
assert.equal(tests.steps.find((s) => s.run?.includes("npm run test:all")).run, `npm run test:all -- --shard "\${{ matrix.shard }}/${shardCount}"`);
const setup = parse(readFileSync(join(REPO, ".github/actions/root-test-setup/action.yml"), "utf8")).runs.steps;
assert.ok(setup.some((s) => s.run === "node build.mjs"));
assert.ok(setup.some((s) => s.run === "git diff --exit-code -- sw.js"));
const nightly = parse(readFileSync(join(REPO, ".github/workflows/nightly.yml"), "utf8"));
const nightlyRoot = nightly.jobs["root-tests"];
const nightlyCount = nightlyRoot.strategy.matrix.shard.length;
assert.equal(nightlyCount, 10);
assert.equal(nightlyRoot.if, undefined);
assert.ok(assignShards(found, nightlyCount).every((files) => files.length > 0));
assert.deepEqual(tests.steps.find((step) => step.uses === "./.github/actions/root-test-setup")?.with, {
  shard: `\${{ matrix.shard }}/${shardCount}`
});
assert.deepEqual(nightlyRoot.strategy.matrix.shard, Array.from({ length: nightlyCount }, (_, index) => index + 1));
assert.deepEqual(nightlyRoot.steps.filter((s) => s.run?.includes("npm run test:all")).map((s) => s.run), [
  `npm run test:all -- --shard "\${{ matrix.shard }}/${nightlyCount}"`
]);
assert.deepEqual(assignShards(found, nightlyCount).flat().sort(), discovered);
assert.deepEqual(nightlyRoot.steps.find((step) => step.uses === "./.github/actions/root-test-setup")?.with, {
  shard: `\${{ matrix.shard }}/${nightlyCount}`
});
const browserUsers = new Set(["tests/adapters/formats/fixtures/inspect-script-print.mjs"]);
const modules = loadGraph();
for (const dependency of browserUsers) {
  for (const [path, { edges }] of modules) {
    if (edges.some((edge) => edge.target === dependency)) browserUsers.add(path);
  }
}
assert.deepEqual(discovered.filter(rootTestNeedsChromium), discovered.filter((path) => browserUsers.has(path)));
const unweighted = "tests/ci/unweighted-probe.test.ts";
const withUnweighted = discover([...files, unweighted]).groups;
assert.deepEqual(unweightedFiles([unweighted]), [unweighted]);
assert.ok(discovered.includes("tests/application/commit-time-writers.test.ts"));
for (const count of [shardCount, nightlyCount]) {
  assert.deepEqual(assignShards(withUnweighted, count).flat().sort(), [...discovered, unweighted].sort());
}
assert.equal(nightly.jobs.mutants, undefined);
const windows = parse(readFileSync(join(REPO, ".github/workflows/nightly-windows.yml"), "utf8"));
const windowsSmoke = windows.jobs.smoke;
const windowsCount = windowsSmoke.strategy.matrix.shard.length;
assert.deepEqual(windowsSmoke.strategy.matrix.shard, Array.from({ length: windowsCount }, (_, index) => index + 1));
assert.equal(windowsSmoke.strategy["fail-fast"], false);
assert.equal(windowsSmoke.if, undefined);
assert.equal(windowsSmoke.name, `Desktop smoke (Windows, dev target, \${{ matrix.shard }}/${windowsCount})`);
assert.deepEqual(windowsSmoke.steps.filter((s) => s.run?.includes("test/smoke.mjs")).map((s) => s.run.trim().split("\n").at(-1)), [
  `node test/smoke.mjs --only-target dev --shard "\${{ matrix.shard }}/${windowsCount}" 2>&1 | tee "$RUNNER_TEMP/windows-smoke/smoke.log"`
]);
assert.equal(windowsSmoke.steps.find((s) => s.uses?.startsWith("actions/upload-artifact@")).with.name, "windows-smoke-${{ matrix.shard }}");
assert.equal(windows.jobs.report.needs, "smoke");
assert.equal(windows.jobs.report.if, "failure()");
const fastBaselineJob = nightly.jobs["mutants-fast-baseline"];
const fastJob = nightly.jobs["mutants-fast"];
const fastReport = nightly.jobs["mutants-fast-report"];
for (const job of [fastBaselineJob, fastJob]) {
  assert.equal(job.needs, undefined);
  assert.equal(job.if, undefined);
  assert.equal(job["runs-on"], nightly.jobs.suites["runs-on"]);
  assert.equal(job["timeout-minutes"], 30);
}
assert.deepEqual(fastJob.strategy.matrix.shard, [1, 2, 3, 4, 5, 6]);
assert.equal(fastJob.strategy["fail-fast"], false);
assert.deepEqual(fastBaselineJob.steps.slice(0, 3), fastJob.steps.slice(0, 3));
assert.equal(fastBaselineJob.steps.length, 4);
const fastBaselineRun = fastBaselineJob.steps[3].run;
assert.equal(fastBaselineRun, 'node tools/mutants.mjs tests/collab/*-mutants.json --baseline-only --baseline-timeout 1500\n');
const fastMutants = fastJob.steps.find((s) => s.run?.includes("tools/mutants.mjs")).run;
assert.equal(fastMutants, 'node tools/mutants.mjs tests/collab/*-mutants.json --shard "${{ matrix.shard }}/6" --concurrency 4 --no-baseline --fail-on-survivor\n');
assert.deepEqual(fastReport.needs, ["mutants-fast-baseline", "mutants-fast"]);
assert.equal(fastReport.if, "failure()");
assert.deepEqual(gate.needs, ["changes", "checks", "lint", "browser-suites", "tests", "desktop-smoke", "relay-container-smoke"]);
assert.deepEqual(Object.keys(workflow.jobs).filter((name) => name !== "gate" && name !== "npm-cache").sort(), [...gate.needs].sort());
assert.equal(gate.if, "always()");
assert.deepEqual(gate.permissions, { actions: "read" });
const step = gate.steps[0];
const individual = gate.steps[1];
assert.equal(individual.if, "needs.changes.outputs.root_due == 'true'");
assert.deepEqual(individual.env, {
  GH_TOKEN: "${{ github.token }}",
  ROOT_TESTS: "${{ needs.changes.outputs.root_due }}",
  ROOT_SHARDS: String(shardCount),
  SMOKE_DUE: "${{ needs.desktop-smoke.result != 'skipped' }}",
  SMOKE_SHARDS: String(smokeCount)
});
assert.equal(step.env.SMOKE, "${{ needs.desktop-smoke.result }}");
assert.equal(step.env.DESKTOP, "${{ needs.changes.outputs.desktop }}");
assert.equal(step.env.RELAY_SMOKE, "${{ needs.relay-container-smoke.result }}");
assert.equal(step.env.RELAY, "${{ needs.changes.outputs.relay }}");
assert.equal(step.env.TESTS, "${{ needs.tests.result }}");
assert.equal(step.env.CHECKS, "${{ needs.checks.result }}");
assert.equal(step.env.LINT, "${{ needs.lint.result }}");
assert.equal(step.env.BROWSER, "${{ needs.browser-suites.result }}");
assert.equal(step.env.APP, "${{ needs.changes.outputs.app }}");
assert.equal(step.env.CHANGES, "${{ needs.changes.result }}");
assert.equal(step.env.CODE, "${{ needs.changes.outputs.code }}");
assert.equal(step.env.ROOT_DUE, "${{ needs.changes.outputs.root_due }}");
assert.equal(changes.outputs.root_due, "${{ steps.tested.outputs.root_tested != 'true' && ((github.event_name == 'push' && github.ref == 'refs/heads/main') || steps.classify.outputs.code == 'true') }}");
assert.equal(step.env.TESTED, "${{ needs.changes.outputs.tested }}");
assert.equal(checks.if, "needs.changes.outputs.code == 'true' && needs.changes.outputs.tested != 'true'");
assert.equal(changes.outputs.tested, "${{ steps.tested.outputs.tested }}");
assert.equal(changes.outputs.tree, "${{ steps.tested.outputs.tree }}");
assert.equal(changes.permissions.actions, "read");
assert.equal(changes.permissions["pull-requests"], "read");
for (const job of [changes, tests]) {
  const checkout = job.steps.find((s) => s.uses?.startsWith("actions/checkout@"));
  assert.ok(checkout);
  assert.equal(checkout.with?.ref, undefined);
}
const lookup = changes.steps.find((s) => s.id === "tested");
assert.equal(lookup.run, "node tools/ci-tested-tree.mjs ${{ github.event_name == 'push' && github.ref == 'refs/heads/main' && '--lookup' || '' }}");
const ran = "needs.checks.result == 'success' && needs.lint.result == 'success' && (needs.browser-suites.result == 'success' || needs.browser-suites.result == 'skipped') && needs.tests.result == 'success' && (needs.desktop-smoke.result == 'success' || needs.desktop-smoke.result == 'skipped') && (needs.relay-container-smoke.result == 'success' || needs.relay-container-smoke.result == 'skipped') && needs.changes.outputs.tree != ''";
const upload = gate.steps.find((s) => s.uses?.startsWith("actions/upload-artifact@"));
assert.equal(upload.with.name, "ci-passed-tree-${{ needs.changes.outputs.tree }}");
assert.equal(upload.if, ran);
assert.ok(gate.steps.indexOf(upload) > 0);
assert.ok(gate.steps.slice(2).every((s) => s.if === ran));

const gitPath = process.platform === "win32" ? spawnSync("git", ["--exec-path"], { encoding: "utf8" }).stdout?.trim() : null;
const candidates = process.platform === "win32" ? [...(gitPath ? [resolve(gitPath, "../../../bin/bash.exe")] : []), "bash"] : ["bash"];
const bash = candidates.find((exe) => spawnSync(exe, ["-c", "exit 0"], { timeout: 5000, stdio: "ignore" }).status === 0);
if (!bash && (process.platform !== "win32" || process.env.CI)) throw new Error("bash is required to verify the CI gate's actual success/failure behavior");
let cases = 0;
const results = ["success", "failure", "cancelled", "skipped"];
const gateCases = [];
const gateCase = (env, expected, detail) => gateCases.push({ env, expected, detail });
const gateEnv = ({ change = "success", code, tested, desktop = "false", relay = "false", app = "false", checks, lint = checks, browser = "skipped", test, smoke = "skipped", relaySmoke = "skipped" }) => ({
  CHANGES: change, CODE: code, ROOT_DUE: String(code === "true" && tested !== "true"), TESTED: tested, DESKTOP: desktop, RELAY: relay,
  APP: app, CHECKS: checks, LINT: lint, BROWSER: browser, TESTS: test, SMOKE: smoke, RELAY_SMOKE: relaySmoke
});
for (const change of bash ? results : []) {
  const others = change === "success" ? results : ["success", "skipped"];
  for (const code of ["true", "false"]) {
    for (const tested of ["true", "false", ""]) {
      for (const desktop of ["true", "false"]) {
        for (const checks of others) {
          for (const test of others) {
            for (const smoke of others) {
              const ranFresh = code === "true" && tested !== "true";
              const wantSmoke = ranFresh && desktop === "true" ? "success" : "skipped";
              const expected = change === "success" && (ranFresh ? checks === "success" && test === "success" : checks === "skipped" && test === "skipped") && smoke === wantSmoke;
              gateCase(gateEnv({ change, code, tested, desktop, checks, test, smoke }), expected, { change, code, tested, desktop, checks, test, smoke });
            }
          }
        }
      }
    }
  }
}
for (const code of bash ? ["true", "false"] : []) {
  for (const tested of ["true", "false", ""]) {
    for (const app of code === "true" ? ["true", "false"] : ["false"]) {
      const ranFresh = code === "true" && tested !== "true";
      const want = ranFresh ? "success" : "skipped";
      const wantBrowser = ranFresh && app === "true" ? "success" : "skipped";
      for (const checks of results) {
        for (const lint of [...results, ""]) {
          gateCase(gateEnv({ code, tested, app, checks, lint, browser: wantBrowser, test: want }), checks === want && lint === want, { code, tested, app, checks, lint });
        }
        for (const browser of results) {
          gateCase(gateEnv({ code, tested, app, checks, browser, test: want }), checks === want && browser === wantBrowser, { code, tested, app, checks, browser });
        }
      }
    }
  }
}
for (const code of bash ? ["true", "false"] : []) {
  for (const tested of ["true", "false", ""]) {
    for (const relay of ["true", "false"]) {
      for (const relaySmoke of results) {
        const ranFresh = code === "true" && tested !== "true";
        const wantRelay = ranFresh && relay === "true" ? "success" : "skipped";
        const want = ranFresh ? "success" : "skipped";
        gateCase(gateEnv({ code, tested, relay, checks: want, test: want, relaySmoke }), relaySmoke === wantRelay, { code, tested, relay, relaySmoke });
      }
    }
  }
}
if (gateCases.length > 0) {
  const reused = gateEnv({ code: "true", tested: "true", desktop: "true", relay: "true", app: "true", checks: "skipped", test: "skipped" });
  gateCase(reused, true, "verified merge reuses the matrix and reports a passing gate");
  gateCase({ ...reused, ROOT_DUE: "true", TESTS: "success" }, true, "a direct push may reuse the other jobs but still needs the matrix");
  gateCase({ ...reused, ROOT_DUE: "true" }, false, "a direct push fails the gate if the matrix was skipped");
  gateCase({ ...reused, CODE: "false", ROOT_DUE: "true", TESTED: "false", TESTS: "success" }, true, "a prose-only push runs the matrix");
  const names = Object.keys(gateCases[0].env);
  for (const { env } of gateCases) {
    assert.deepEqual(Object.keys(env), names);
    for (const value of Object.values(env)) assert.match(value, /^[a-z]*$/);
  }
  const work = mkdtempSync(join(tmpdir(), "splitpage-gate-"));
  try {
    const script = join(work, "gate.sh");
    writeFileSync(script, step.run);
    // why: each Git Bash fork costs about a second on Windows, so every case runs as a function in one shell.
    // exit becomes return there; the representative cases below still run the step under real bash -e.
    const loop = [
      "shopt -s expand_aliases",
      "alias exit=return",
      'eval "gate() { $(cat "$1")',
      '}"',
      `while IFS='|' read -r ${names.join(" ")}; do export ${names.join(" ")}; gate >/dev/null 2>&1; printf '%s\\n' "$?"; done`
    ].join("\n");
    const result = spawnSync(bash, ["-c", loop, "gate", script.replaceAll("\\", "/")], {
      input: gateCases.map(({ env }) => names.map((name) => env[name]).join("|") + "\n").join(""),
      encoding: "utf8",
      timeout: 60000
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    const statuses = result.stdout.split("\n").filter(Boolean);
    assert.equal(statuses.length, gateCases.length);
    gateCases.forEach(({ expected, detail }, index) => {
      assert.match(statuses[index], /^\d+$/);
      assert.equal(statuses[index] === "0", expected, JSON.stringify(detail));
      cases++;
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  const passed = { code: "true", tested: "false", app: "true", checks: "success", browser: "success", test: "success" };
  const plain = { ...passed, app: "false", browser: "skipped" };
  const representative = [
    passed,
    { ...passed, lint: "failure" },
    { ...passed, lint: "cancelled" },
    { ...passed, lint: "skipped" },
    { ...passed, checks: "failure" },
    { ...passed, browser: "failure" },
    { ...passed, browser: "cancelled" },
    { ...passed, browser: "skipped" },
    plain,
    { ...plain, test: "failure" },
    { ...plain, desktop: "true", smoke: "success" },
    { ...plain, desktop: "true", smoke: "failure" },
    { ...plain, relay: "true", relaySmoke: "success" },
    { ...plain, relay: "true", relaySmoke: "failure" },
    { code: "false", tested: "", checks: "skipped", test: "skipped" },
    { ...plain, tested: "true", test: "skipped" },
    { ...plain, change: "failure" }
  ];
  const representativeExpected = [];
  for (const partial of representative) {
    const env = gateEnv(partial);
    const match = gateCases.find((entry) => names.every((name) => entry.env[name] === env[name]));
    assert.ok(match, JSON.stringify(env));
    const result = spawnSync(bash, ["-e", "-c", step.run], { env: { ...process.env, ...env }, encoding: "utf8", timeout: 15000 });
    assert.equal(result.error, undefined);
    assert.equal(result.status === 0, match.expected, JSON.stringify({ ...match.detail, bashE: true }));
    representativeExpected.push(match.expected);
  }
  assert.deepEqual(representativeExpected, [true, false, false, false, false, false, false, false, true, false, true, false, true, false, true, false, false]);
}
if (bash) {
  const shardJobs = (label, count) => Array.from({ length: count }, (_, index) => `${label} (${index + 1}/${count})\t1\tsuccess`);
  const rootJobs = shardJobs("Tests", shardCount);
  const unsettled = rootJobs.map((job, index) => index === 1 ? job.replace("\tsuccess", "\t") : job);
  const pendingFirstFailedSecond = rootJobs.map((job, index) =>
    index === 0 ? job.replace("\tsuccess", "\t") : index === 1 ? job.replace("success", "failure") : job);
  const smokeJobs = shardJobs("Desktop smoke", smokeCount);
  for (const { jobs, later, apiStatus = "0", laterStatus, pass, reads, error, smokeDue = false } of [
    { jobs: rootJobs, smokeDue: true, pass: false, reads: 12, error: `Desktop smoke (1/${smokeCount}) must have exactly one successful job (found: missing)` },
    { jobs: [...rootJobs, ...smokeJobs], smokeDue: true, pass: true, reads: 1 },
    { jobs: [...rootJobs, ...smokeJobs.slice(1)], later: [...rootJobs, ...smokeJobs], smokeDue: true, pass: true, reads: 2 },
    { jobs: [...unsettled, smokeJobs[0].replace("success", "cancelled"), ...smokeJobs.slice(1)], smokeDue: true, pass: false, reads: 1, error: `Desktop smoke (1/${smokeCount}) must have exactly one successful job (found: cancelled)` },
    { jobs: unsettled, later: rootJobs, pass: true, reads: 2 },
    { jobs: [rootJobs[0], ...rootJobs.slice(2)], later: rootJobs, pass: true, reads: 2 },
    { jobs: unsettled, pass: false, reads: 12, error: `Tests (2/${shardCount}) must have exactly one successful job (found: pending)` },
    { jobs: [...rootJobs.slice(1), rootJobs[0].replace("success", "failure")], later: rootJobs, pass: false, reads: 1 },
    {
      jobs: pendingFirstFailedSecond, later: rootJobs, pass: false, reads: 1,
      error: `Tests (2/${shardCount}) must have exactly one successful job (found: failure)`
    },
    { jobs: rootJobs, pass: true },
    { jobs: [rootJobs[0].replace("\t1\tsuccess", "\t2\tsuccess"), ...rootJobs], pass: true },
    { jobs: [...rootJobs, rootJobs[0].replace("\t1\tsuccess", "\t2\tcancelled")], pass: false },
    { jobs: rootJobs.slice(1), pass: false },
    { jobs: [...rootJobs, rootJobs[0]], pass: false },
    ...["failure", "cancelled", "skipped"].map((status) => ({
      jobs: [...rootJobs.slice(1), rootJobs[0].replace("success", status)], pass: false
    })),
    { jobs: rootJobs, apiStatus: "1", pass: false, reads: 12, error: "The list of this run's jobs could not be read" },
    { jobs: [], apiStatus: "1", later: rootJobs, laterStatus: "0", pass: true, reads: 2 },
    { jobs: rootJobs, apiStatus: "1", laterStatus: "0", pass: true, reads: 2 },
    {
      jobs: rootJobs, apiStatus: "1", later: unsettled, laterStatus: "0", pass: false, reads: 12,
      error: `Tests (2/${shardCount}) must have exactly one successful job (found: pending)`
    }
  ]) {
    const mock = 'gh() { echo MOCK_READ >&2; printf "%s\\n" "$MOCK_JOBS"; return "$MOCK_STATUS"; }\n' +
      'sleep() { MOCK_JOBS=${MOCK_LATER-$MOCK_JOBS}; MOCK_STATUS=${MOCK_STATUS_LATER-$MOCK_STATUS}; }\n';
    const result = spawnSync(bash, ["-e", "-c", mock + individual.run], {
      env: {
        ...process.env, MOCK_JOBS: jobs.join("\n"), MOCK_STATUS: apiStatus, ...(later && { MOCK_LATER: later.join("\n") }),
        ...(laterStatus !== undefined && { MOCK_STATUS_LATER: laterStatus }),
        ROOT_TESTS: "true", ROOT_SHARDS: String(shardCount), SMOKE_DUE: String(smokeDue), SMOKE_SHARDS: String(smokeCount)
      },
      encoding: "utf8",
      timeout: 15000
    });
    assert.equal(result.error, undefined);
    const detail = JSON.stringify({ jobs, later, apiStatus, output: result.stdout, error: result.stderr });
    assert.equal(result.status === 0, pass, detail);
    if (reads !== undefined) assert.equal(result.stderr.split("\n").filter((line) => line === "MOCK_READ").length, reads, detail);
    if (error !== undefined) assert.equal(result.stdout.trim(), `::error::${error}`, detail);
    cases++;
  }
  const manifestsRunBy = (script) => {
    const echo = 'node() { for arg in "$@"; do case "$arg" in *-mutants.json) printf "%s\\n" "$arg";; esac; done; }\n';
    const work = mkdtempSync(join(tmpdir(), "splitpage-manifests-"));
    try {
      const result = spawnSync(bash, ["-e", "-c", echo + script.replaceAll("${{ matrix.shard }}", "1")], { cwd: REPO, env: { ...process.env, RUNNER_TEMP: work.replaceAll("\\", "/") }, encoding: "utf8", timeout: 5000 });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.split("\n").filter(Boolean);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  };
  const fastFiles = manifestsRunBy(fastMutants);
  assert.deepEqual(manifestsRunBy(fastBaselineRun), fastFiles);
  const manifests = readdirSync(join(REPO, "tests/collab")).filter((name) => name.endsWith("-mutants.json")).map((name) => `tests/collab/${name}`).sort();
  for (const file of manifests) assert.equal(fastFiles.filter((f) => f === file).length, 1, `${file} must be run by exactly one nightly mutant job`);
  assert.deepEqual([...fastFiles].sort(), manifests);
  cases++;
}
console.log(`CI shard configuration covers ${discovered.length} root test files and ${cases} real gate outcomes passed`);
if (!bash) console.log("SKIP real CI gate outcomes: bash is unavailable on this Windows machine outside CI; static workflow checks passed");
