import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, writeFileSync, copyFileSync, symlinkSync, unlinkSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { REPO, listRepoFiles } from "./source-scan.mjs";
import { discover, runTests, parseArgs, assignShards, unweightedFiles, nodeVersionWarning, unsupportedNodeError, testConcurrency, SETS, POOL_PLACES } from "./run-tests.mjs";
import { typecheck, CONFIGS } from "./typecheck.mjs";
import { check, eq, finish, skipped, tempRepo } from "./checks.mjs";

const links = [];

const groupFiles = (found, name) => found.groups.find((g) => g.group.name === name).files;
const groupRequired = (found, name) => found.groups.find((g) => g.group.name === name).required;

console.log("\ndiscover():\n");

{
  const found = discover([
    "src/test/a.test.mjs",
    "src/core/text/runs.ts",
    "src/core/text/runs.test.ts",
    "src/features/rows/view.test.mts",
    "tests/application/session.test.ts",
    "desktop/test/drafts.test.mjs",
    "desktop/electron-arch.test.mjs",
    "desktop/test/smoke.mjs",
    "tools/test-x.mjs"
  ]);
  eq("frontend tests are found", groupFiles(found, "frontend"), ["src/test/a.test.mjs"]);
  eq("colocated TypeScript tests are found", groupFiles(found, "source"), ["src/core/text/runs.test.ts", "src/features/rows/view.test.mts"]);
  eq("tests/ is found", groupFiles(found, "tests"), ["tests/application/session.test.ts"]);
  eq("desktop scripts that are not tests are left alone", groupFiles(found, "desktop"), ["desktop/electron-arch.test.mjs", "desktop/test/drafts.test.mjs"]);
  eq("nothing is orphaned", found.orphans, []);
}

{
  const found = discover(["src/test/a.test.mjs", "src/test/b.test.ts", "server/api.test.mjs"]);
  eq("a test file no group runs is an orphan", found.orphans, ["server/api.test.mjs", "src/test/b.test.ts"]);
}

{
  const found = discover(["src/test/a.test.mjs", "src/core/text/runs.ts", "tests/core/text/runs.test.ts"]);
  eq("tests under tests/ satisfy migrated source", groupRequired(found, "source"), false);
  eq("migrated source with no test anywhere requires the source group", groupRequired(discover(["src/test/a.test.mjs", "src/core/text/runs.ts"]), "source"), true);
}

{
  const found = discover(["src/test/a.test.mjs"]);
  eq("the source group may be empty before any migration", groupRequired(found, "source"), false);
  eq("the frontend group is always required", groupRequired(found, "frontend"), true);
}

console.log("\nevery migrated area has a test:\n");

{
  const untested = (files) => (discover(files).untested ?? null)?.map((u) => `${u.area} ${u.tests}`) ?? null;
  eq("today's tree has a test for every area", untested(listRepoFiles(REPO)), []);
  eq("a test under tests/ for one area does not cover another", untested(["src/core/text/runs.ts", "src/application/a.ts", "tests/application/a.test.ts"]), ["src/core/text tests/core/text/"]);
  eq("and the source group is then required", groupRequired(discover(["src/core/text/runs.ts", "src/application/a.ts", "tests/application/a.test.ts"]), "source"), true);
  eq("a test beside the source covers its area", untested(["src/core/text/runs.ts", "src/core/text/runs.test.ts"]), []);
  eq("each core folder is its own area", untested(["src/core/text/a.ts", "src/core/text/a.test.ts", "src/core/merge/b.ts"]), ["src/core/merge tests/core/merge/"]);
  eq("a test under tests/core/<folder> covers only that folder", untested(["src/core/text/a.ts", "src/core/merge/b.ts", "tests/core/text/x.test.ts"]), ["src/core/merge tests/core/merge/"]);
  eq("a test directly under tests/core covers no core folder", untested(["src/core/text/a.ts", "tests/core/x.test.ts"]), ["src/core/text tests/core/text/"]);
  eq("each feature folder is its own area", untested(["src/features/rows/v.ts", "src/features/menu/m.ts", "src/features/menu/m.test.ts", "tests/legacy/x.test.ts"]), ["src/features/rows tests/features/rows/"]);
  eq("one feature's tests do not cover another feature", untested(["src/features/rows/view.ts", "src/features/title/flow-topbar.ts", "tests/features/title/flow-topbar.test.ts"]), ["src/features/rows tests/features/rows/"]);
  eq("tests/features/<folder> covers that feature", untested(["src/features/rows/v.ts", "tests/features/rows/v.test.ts"]), []);
  eq("a test directly under tests/features covers no feature", untested(["src/features/rows/v.ts", "tests/features/rows.test.ts"]), ["src/features/rows tests/features/rows/"]);
  eq("declaration files alone do not make an area", untested(["src/core/text/types.d.ts", "src/application/api.d.mts"]), []);
  eq("a file directly in src/core is an area of its own", untested(["src/core/a.ts", "src/core/text/a.test.ts", "tests/core/text/b.test.ts"]), ["src/core tests/core/"]);
  eq("covered by a test beside it in src/core", untested(["src/core/a.ts", "src/core/a.test.ts"]), []);
  eq("or directly under tests/core", untested(["src/core/a.ts", "tests/core/a.test.ts"]), []);
  eq("and that root test covers no core folder", untested(["src/core/a.ts", "src/core/text/b.ts", "tests/core/a.test.ts"]), ["src/core/text tests/core/text/"]);
  eq("nested folders belong to their top-level area", untested(["src/bootstrap/start/a.ts", "src/application/x/c.mts", "src/adapters/idb/a.cts", "tests/application/c.test.ts"]), ["src/adapters tests/adapters/", "src/bootstrap tests/bootstrap/"]);
  eq("a test in the wrong tests/ folder does not count", untested(["src/application/a.ts", "tests/application-old/a.test.ts", "tests/features/a.test.ts"]), ["src/application tests/application/"]);
  eq("JavaScript and test files alone do not make an area", untested(["src/application/a.js", "src/core/text/a.test.ts"]), []);

  const files = ["src/test/a.test.mjs", "src/core/text/runs.ts", "src/core/text/runs.test.ts", "src/application/a.ts", "tests/core/x.test.ts"];
  const err = [];
  const code = runTests({ repo: REPO, sets: ["unit"], files, print: () => {}, printError: (l) => err.push(l), spawn: () => ({ status: 0 }) });
  eq("an untested area fails the run before anything runs", code, 1);
  check("and is named with the folder that would cover it", err.join("\n").includes("run-tests: src/application holds TypeScript source but has no test beside it or under tests/application/"), err.join("\n"));
  const focused = runTests({ repo: REPO, sets: ["unit"], files, only: ["src/test/a"], print: () => {}, printError: () => {}, spawn: () => ({ status: 0 }) });
  eq("an untested area still fails a focused run", focused, 1);
  eq("a run of the tools set alone does not check areas", runTests({ repo: REPO, sets: ["tools"], files: [...files, "tools/test-x.mjs"], print: () => {}, printError: () => {}, spawn: () => ({ status: 0 }) }), 0);
}

const work = mkdtempSync(join(tmpdir(), "splitpage-run-tests-"));

const repoWith = (files) => tempRepo(work, files);

function runIn(repo, extra = {}) {
  const out = [];
  const err = [];
  const code = runTests({ repo, sets: ["unit"], print: (l) => out.push(l), printError: (l) => err.push(l), spawn: (cmd, args, opts) => spawnSync(cmd, args, { ...opts, stdio: "pipe", encoding: "utf8" }), ...extra });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const passingFrontend = 'import { test } from "node:test";\ntest("frontend", () => {});\n';

console.log("\nthe discovery probe (a real run):\n");

{
  const repo = repoWith({
    "src/test/a.test.mjs": passingFrontend,
    "src/core/text/runs.ts": "export function double(n: number): number { return n * 2; }\n"
  });
  const empty = runIn(repo);
  eq("migrated source with no tests fails", empty.code, 1);
  check("and names the empty group", empty.err.includes("group source found no test files"), empty.err);

  const testPath = join(repo, "src/core/text/runs.test.ts");
  writeFileSync(testPath, [
    'import { test } from "node:test";',
    'import assert from "node:assert/strict";',
    'import { double } from "./runs.ts";',
    'test("double", () => { assert.equal(double(2), 5); });',
    ""
  ].join("\n"));
  const failing = runIn(repo);
  eq("a failing TypeScript test fails the run", failing.code, 1);
  check("the TypeScript test was discovered", failing.out.includes("src/core/text/runs.test.ts"), failing.out);
  check("the summary reports the failure", failing.out.includes("source: 1 of 1 files executed, FAILED"), failing.out);

  writeFileSync(testPath, [
    'import { test } from "node:test";',
    'import assert from "node:assert/strict";',
    'import { double } from "./runs.ts";',
    'test("double", () => { assert.equal(double(2), 4); });',
    ""
  ].join("\n"));
  const fixed = runIn(repo);
  eq("the same test passing makes the run pass", fixed.code, 0);
  check("the summary reports it executed", fixed.out.includes("source: 1 of 1 files executed, passed"), fixed.out);

  writeFileSync(join(repo, "src/test/omitted.test.ts"), passingFrontend);
  const orphan = runIn(repo);
  eq("a TypeScript test where no group looks fails", orphan.code, 1);
  check("and is named", orphan.err.includes("src/test/omitted.test.ts looks like a test but no group runs it"), orphan.err);
}

console.log("\nfocused runs (--only):\n");

eq("--only takes a value in either spelling, and several", parseArgs(["unit", "--only", "src/test/a", "--only=b.test"]), { sets: ["unit"], listOnly: false, only: ["src/test/a", "b.test"] });
eq("--only takes several paths after it, or a comma list", [["--only", "src/a", "tests/b"], ["--only", "src/a,tests/b"], ["--only=src/a", "tests/b"]].map((args) => parseArgs(["unit", ...args])), Array(3).fill({ sets: ["unit"], listOnly: false, only: ["src/a", "tests/b"] }));
eq("a set named after --only is still a set", parseArgs(["--only", "src/a", "desktop"]), { sets: ["desktop"], listOnly: false, only: ["src/a"] });
check("a comma alone after --only is a usage error", Boolean(parseArgs(["--only", ","]).error));
check("an unknown set before --only is still a usage error", Boolean(parseArgs(["unti", "--only", "src/a"]).error));
eq("no set with --only means every set", parseArgs(["--only", "x"]).sets, SETS);
check("--only with no value is a usage error", Boolean(parseArgs(["--only"]).error) && Boolean(parseArgs(["--only", "--list"]).error));
check("an unknown flag is a usage error", Boolean(parseArgs(["--changed"]).error));

{
  const files = ["src/test/a.test.mjs", "src/test/b.test.mjs", "desktop/test/d.test.mjs", "tools/test-x.mjs", "tools/test-y.mjs"];
  const focusedRun = (only, sets = SETS, extra = {}) => {
    const out = [];
    const err = [];
    const calls = [];
    const code = runTests({ repo: REPO, sets, files, only, print: (l) => out.push(l), printError: (l) => err.push(l), spawn: (cmd, args) => { calls.push(args); return { status: 0 }; }, ...extra });
    return { code, out: out.join("\n"), err: err.join("\n"), calls };
  };

  const one = focusedRun(["src/test/b"]);
  eq("only the matching file runs", one.calls, [["--test", "--test-reporter=spec", "--test-reporter-destination=stdout", `--test-reporter=${new URL("./timing-reporter.mjs", import.meta.url).href}`, "--test-reporter-destination=stdout", "src/test/b.test.mjs"]]);
  eq("and the run passes", one.code, 0);
  check("the whole discovery is still printed", one.out.includes("discovered frontend: 2 files") && one.out.includes("  tools/test-y.mjs"), one.out);
  check("the selected scope is printed", one.out.includes("focused run: --only src/test/b selects 1 of 5 discovered test files in unit, desktop, tools"), one.out);
  check("it says it is not the full gate", one.out.includes("this is NOT the full gate") && one.out.includes("FOCUSED: 1 of 5 discovered test files ran; this is not the full gate"), one.out);
  check("groups with nothing selected say so", one.out.includes("desktop: none selected (1 discovered)") && one.out.includes("frontend: 1 of 1 selected files executed (2 discovered), passed"), one.out);

  const windows = focusedRun(["tools\\test-"]);
  eq("a Windows path selects the same files", windows.calls, [["tools/test-x.mjs"], ["tools/test-y.mjs"]]);

  const several = focusedRun(["a.test", "d.test"]);
  eq("several --only values select their union", several.calls, [["--test", "--test-reporter=spec", "--test-reporter-destination=stdout", `--test-reporter=${new URL("./timing-reporter.mjs", import.meta.url).href}`, "--test-reporter-destination=stdout", "src/test/a.test.mjs"], ["--test-timeout=60000", "desktop/test/d.test.mjs"]]);

  const halfWrong = focusedRun(["a.test", "no-such-test"]);
  eq("one path that matches nothing fails the run beside one that does", [halfWrong.code, halfWrong.calls.length], [2, 0]);
  check("and names only that path", halfWrong.err.includes("--only no-such-test matched no discovered test file"), halfWrong.err);

  const none = focusedRun(["no-such-test"]);
  eq("a filter that matches nothing is an error, not a pass", none.code, 2);
  check("and says so", none.err.includes("--only no-such-test matched no discovered test file"), none.err);
  eq("and runs nothing", none.calls, []);

  const wrongSet = focusedRun(["tools/test-x"], ["unit"]);
  eq("a filter outside the chosen set matches nothing", wrongSet.code, 2);

  const orphaned = runTests({ repo: REPO, sets: SETS, files: [...files, "server/api.test.mjs"], only: ["src/test/a"], print: () => {}, printError: () => {}, spawn: () => { throw new Error("must not run"); } });
  eq("an orphaned test still fails a focused run, before anything runs", orphaned, 1);

  const overlap = [{ name: "one", set: "unit", runner: "script", matches: (p) => p.startsWith("src/"), requiredWhen: () => true }, { name: "two", set: "unit", runner: "script", matches: (p) => p.endsWith(".mjs"), requiredWhen: () => true }];
  eq("an overlap still fails a focused run", runTests({ repo: REPO, sets: ["unit"], files: ["src/a.test.mjs"], groups: overlap, only: ["src/a"], print: () => {}, printError: () => {}, spawn: () => { throw new Error("must not run"); } }), 1);

  const emptyRequired = runTests({ repo: REPO, sets: ["unit"], files: ["src/core/text/runs.ts", "src/test/a.test.mjs"], only: ["src/test/a"], print: () => {}, printError: () => {}, spawn: () => ({ status: 0 }) });
  eq("an empty required group still fails a focused run", emptyRequired, 1);

  const failing = focusedRun(["src/test/a"], SETS, { spawn: () => ({ status: 1 }) });
  eq("a failing selected file fails the focused run", failing.code, 1);

  const listed = focusedRun(["tools/"], SETS, { listOnly: true });
  eq("--list with --only prints the selection and runs nothing", [listed.code, listed.calls.length, listed.out.includes("selects 2 of 5")], [0, 0, true]);
}

console.log("\nsharded runs (--shard):\n");

eq("--shard takes a one-based index and total", parseArgs(["all", "--shard", "1/2"]), { sets: SETS, listOnly: false, only: [], shard: { index: 1, total: 2 } });
eq("--shard= works with --list", parseArgs(["unit", "--list", "--shard=2/3"]), { sets: ["unit"], listOnly: true, only: [], shard: { index: 2, total: 3 } });
check("the retired suite flag is refused", Boolean(parseArgs(["--shard=1/5", "--suite=unknown"]).error));
for (const value of ["", "0/2", "1/0", "3/2", "1", "1.5/2", "-1/2", "1/two", "1/2/3", "1/9007199254740992"]) {
  check(`invalid shard ${JSON.stringify(value)} is a usage error`, Boolean(parseArgs(["--shard", value]).error));
}
check("a missing shard is a usage error", Boolean(parseArgs(["--shard"]).error));
check("a repeated shard is a usage error", Boolean(parseArgs(["--shard=1/2", "--shard=2/2"]).error));
check("shards cannot hide partial coverage behind --only", Boolean(parseArgs(["--shard=1/2", "--only", "src/test/a"]).error));

{
  const tree = listRepoFiles(REPO);
  const found = discover(tree);
  const all = found.groups.flatMap((g) => g.files).sort();
  for (const total of [1, 2, 3, 4]) {
    const chunks = assignShards(found.groups, total);
    eq(`${total} shards cover the real discovered tree exactly once`, chunks.flat().sort(), all);
    eq(`${total} shards are independent of filesystem enumeration order`, assignShards(discover([...tree].reverse()).groups, total), chunks);
  }
  const group = { name: "scripts", runner: "script" };
  const sample = [{ group, files: ["a", "b", "c", "d"] }];
  eq("largest weights go to the lightest shard; missing weights use a default and stale entries are ignored", assignShards(sample, 2, { a: 8000, b: 7000, c: 3000, stale: 999999 }), [["a", "d"], ["b", "c"]]);
  const grouped = [{ group: { name: "parallel", runner: "node-test" }, files: ["a", "c"] }, { group, files: ["b", "d"] }];
  eq("parallel files share a group load and scripts add sequential time", assignShards(grouped, 2, { a: 10000, b: 9000, c: 8000, d: 7000 }), [["a", "d"], ["b", "c"]]);
  const heavy = "tests/bootstrap/module-load.test.ts";
  const others = Array.from({ length: 69 }, (_, i) => `z${String(i).padStart(2, "0")}`);
  const crowded = [{ group: { name: "parallel", runner: "node-test" }, files: [heavy, ...others] }];
  const shares = assignShards(crowded, 2, { [heavy]: 10000 });
  eq("ten seconds of module loading count as fourteen seconds in the pool", shares.map((files) => [files.includes(heavy), files.length]), [[true, 29], [false, 41]]);
  eq("every file counted as more than one place is a discovered test", Object.keys(POOL_PLACES).filter((file) => !all.includes(file)), []);
  const print = "tests/adapters/formats/printed-layout.test.mjs";
  const scene = "tests/adapters/formats/scene-printed-layout.test.mjs";
  const printing = [{ group: grouped[0].group, files: [print, scene] }, { group, files: ["a", "b", "c"] }];
  eq("Chromium setup counts once per shard outside the pool",
    assignShards(printing, 2, { a: 19000, [print]: 6000, [scene]: 5000, b: 4000, c: 3000 }), [["a", "c"], ["b", print, scene]]);
  const pools = ["one", "two"].map((name) => ({ name, set: "unit", runner: "node-test", matches: (p) => p.startsWith(`${name}/`), requiredWhen: () => true }));
  const script = { name: "script", set: "tools", runner: "script", matches: (p) => p.startsWith("script/"), requiredWhen: () => true };
  const poolRun = (status) => {
    const calls = [], out = [];
    const code = runTests({ repo: REPO, sets: ["unit", "tools"], files: ["one/a.test.mjs", "two/b.test.mjs", "script/c.mjs"], groups: [...pools, script], shard: { index: 1, total: 1 }, print: (l) => out.push(l), printError: () => {}, spawn: (cmd, args) => { calls.push(args.filter((a) => !a.startsWith("--"))); return { status }; } });
    return { calls, code, out: out.join("\n") };
  };
  eq("a shard runs every node --test group in one pool and its scripts after it", poolRun(0).calls, [["one/a.test.mjs", "two/b.test.mjs"], ["script/c.mjs"]]);
  check("the pool's summary counts the files of all its groups", poolRun(0).out.includes("one + two: 2 of 2 selected files executed (2 discovered), passed"), poolRun(0).out);
  eq("a failing pool fails the shard", poolRun(1).code, 1);

  const repo = repoWith({
    "src/test/a.test.mjs": passingFrontend,
    "src/test/b.test.mjs": 'import { test } from "node:test";\ntest("failure on shard two", () => { throw new Error("shard failure canary"); });\n'
  });
  const groups = [{ ...found.groups[0].group, requiredWhen: () => true }];
  const files = ["src/test/b.test.mjs", "src/test/a.test.mjs"];
  const first = runIn(repo, { files, groups, shard: { index: 1, total: 2 } });
  const second = runIn(repo, { files, groups, shard: { index: 2, total: 2 } });
  eq("the passing shard passes a real child process", first.code, 0);
  eq("a failure confined to the other shard fails that shard", second.code, 1);
  check("the shard summary names the incomplete share of the full gate", first.out.includes("SHARD 1/2: 1 of 2 discovered test files ran; every shard is required"), first.out);
  check("the failed shard reports its file as failed", second.out.includes("frontend: 1 of 1 selected files executed (2 discovered), FAILED"), second.out);
  const listed = runIn(repo, { files, groups, shard: { index: 1, total: 2 }, listOnly: true, spawn: () => { throw new Error("list must not execute"); } });
  eq("a shard can be listed without running it", listed.code, 0);
  eq("an empty shard refuses to pass", runIn(repo, { files, groups, shard: { index: 3, total: 3 } }).code, 2);
  eq("direct calls cannot combine a shard with --only", runIn(repo, { files, groups, shard: { index: 1, total: 2 }, only: ["a.test"] }).code, 2);
  eq("direct calls reject invalid shard coordinates", runIn(repo, { files, groups, shard: { index: 0, total: 2 } }).code, 2);
  eq("an orphan outside the shard still fails discovery", runIn(repo, { files: [...files, "server/orphan.test.mjs"], groups, shard: { index: 1, total: 2 } }).code, 1);
  eq("an untested area outside the shard still fails discovery", runIn(repo, { files: [...files, "src/application/missing.ts"], groups, shard: { index: 1, total: 2 } }).code, 1);
  const required = [{ name: "missing", set: "unit", runner: "script", matches: () => false, requiredWhen: () => true }];
  eq("an empty required group still fails a shard", runIn(repo, { files, groups: [...groups, ...required], shard: { index: 1, total: 2 } }).code, 1);
}

console.log("\nshard weights:\n");

{
  const discovered = discover(listRepoFiles(REPO)).groups.flatMap((g) => g.files);
  const unweighted = unweightedFiles(discovered);
  check(
    "no more than 10% of discovered test files lack a weight in tools/test-weights.json",
    unweighted.length * 10 <= discovered.length,
    `${unweighted.length} of ${discovered.length} files have no entry; regenerate with: gh run view <run-id> --repo RetroGorilla/splitpage --log | node tools/update-test-weights.mjs > test-weights.new.json, then replace tools/test-weights.json`
  );
}

console.log("\ntestConcurrency():\n");

{
  const gb = 1024 ** 3;
  const at = (cores, freeGb, env = {}) => testConcurrency({ env, cores, free: freeGb * gb });
  eq("half the threads when memory is plentiful", at(32, 20), 16);
  eq("fewer when memory is short", at(32, 6), 8);
  eq("never fewer than two", at(32, 0.5), 2);
  eq("one on a single-thread machine", at(1, 20), 1);
  eq("CI keeps Node's own default", at(4, 16, { CI: "true" }), null);
  eq("the environment can ask for a number", at(32, 0.5, { SPLITPAGE_TEST_CONCURRENCY: "24", CI: "true" }), 24);
  let refused = null;
  try { at(32, 20, { SPLITPAGE_TEST_CONCURRENCY: "0" }); } catch (error) { refused = error.message; }
  check("a number that cannot be used is refused", !!refused?.includes("SPLITPAGE_TEST_CONCURRENCY"), refused);

  const calls = [];
  const out = [];
  const caches = [];
  const runAll = (status) => runTests({ repo: REPO, sets: SETS, files: ["src/test/a.test.mjs", "desktop/test/d.test.mjs", "tools/test-x.mjs"], concurrency: 8, print: (l) => out.push(l), printError: () => {}, spawn: (cmd, args, { env }) => { calls.push(args); if (env) caches.push([env.NODE_COMPILE_CACHE, readdirSync(env.NODE_COMPILE_CACHE).length]); return { status }; } });
  runAll(0);
  eq("node --test gets the limit", calls[0].slice(0, 2), ["--test", "--test-concurrency=8"]);
  eq("scripts that run one at a time do not", calls.slice(1), [["--test-timeout=60000", "desktop/test/d.test.mjs"], ["tools/test-x.mjs"]]);
  runAll(1);
  eq("each run starts with its own empty compile cache", [caches.map(([, files]) => files), new Set(caches.map(([folder]) => folder)).size], [[0, 0], 2]);
  eq("and removes it at the end, also after a failure", caches.filter(([folder]) => existsSync(folder)), []);
  check("the run says the limit", out.some((l) => l.includes("at most 8 at once")), out.join("\n"));
}
console.log("\na stray GOLDEN_UPDATE:\n");

{
  const run = (env, extra = {}) => {
    const err = [];
    const calls = [];
    const code = runTests({ repo: REPO, sets: ["unit"], files: ["src/test/a.test.mjs"], env, print: () => {}, printError: (l) => err.push(l), spawn: (cmd, args) => { calls.push(args); return { status: 0 }; }, ...extra });
    return { code, err: err.join("\n"), calls };
  };
  const stray = run({ GOLDEN_UPDATE: "all" });
  eq("GOLDEN_UPDATE in the environment refuses the run", stray.code, 2);
  eq("and runs nothing", stray.calls, []);
  check("and says how to regenerate fixtures on purpose", stray.err.includes("node src/test/golden-helpers.mjs --update"), stray.err);
  eq("an empty GOLDEN_UPDATE is refused too", run({ GOLDEN_UPDATE: "" }).code, 2);
  eq("a focused run is refused too", run({ GOLDEN_UPDATE: "richtext" }, { only: ["src/test/a"] }).code, 2);
  eq("so is --list", run({ GOLDEN_UPDATE: "richtext" }, { listOnly: true }).code, 2);
  eq("without it the same run goes ahead", run({}).code, 0);
  const cli = spawnSync(process.execPath, [join(REPO, "tools", "run-tests.mjs"), "unit", "--list"], { cwd: REPO, encoding: "utf8", env: { ...process.env, GOLDEN_UPDATE: "all" } });
  eq("npm test reads it from the real environment and exits 2", cli.status, 2);
  check("with the same advice", (cli.stderr ?? "").includes("node src/test/golden-helpers.mjs --update"), cli.stderr);
}

console.log("\nnodeVersionWarning():\n");

{
  const repo = mkdtempSync(join(tmpdir(), "splitpage-nvmrc-"));
  eq("no .nvmrc means no warning", nodeVersionWarning("v22.22.0", repo), null);
  writeFileSync(join(repo, ".nvmrc"), "22.22.2\n");
  eq("the pinned version is silent", nodeVersionWarning("v22.22.2", repo), null);
  const warning = nodeVersionWarning("v22.22.0", repo) ?? "";
  check("another version names both and nvm use", warning.includes("22.22.0") && warning.includes("22.22.2") && warning.includes("nvm use"), warning);
  rmSync(repo, { recursive: true, force: true });
}

console.log("\nunsupportedNodeError():\n");

{
  const repo = mkdtempSync(join(tmpdir(), "splitpage-engines-"));
  eq("no package.json means no error", unsupportedNodeError("v22.22.0", repo), null);
  writeFileSync(join(repo, "package.json"), JSON.stringify({ engines: { node: "^22.22.2 || ^24.15.0 || >=26.0.0" } }));
  writeFileSync(join(repo, ".nvmrc"), "24.22.0\n");
  for (const v of ["v22.22.2", "v22.30.0", "v24.15.0", "v24.22.0", "v26.0.0", "v27.1.0"]) eq(`${v} is inside the range`, unsupportedNodeError(v, repo), null);
  for (const v of ["v22.22.0", "v22.21.9", "v23.5.0", "v24.14.1", "v25.9.0", "v20.19.0"]) {
    const error = unsupportedNodeError(v, repo) ?? "";
    check(`${v} is outside it, and the error names it, the range and the pinned version`, error.includes(v.slice(1)) && error.includes("^22.22.2 || ^24.15.0 || >=26.0.0") && error.includes("24.22.0"), error);
  }
  writeFileSync(join(repo, "package.json"), JSON.stringify({ engines: { node: "22.x || ^24.15.0" } }));
  eq("a range it cannot read is not refused", unsupportedNodeError("v22.22.0", repo), null);
  rmSync(repo, { recursive: true, force: true });
}

{
  const spawned = [];
  const errors = [];
  const run = (opts) => runTests({ repo: REPO, sets: ["unit"], files: ["src/test/a.test.mjs"], spawn: (...a) => { spawned.push(a); return { status: 0 }; }, print: () => {}, printError: (m) => errors.push(m), ...opts });
  eq("an unsupported Node lists the tests", run({ nodeError: "too old", listOnly: true }), 0);
  eq("but refuses to run them, with exit 2", run({ nodeError: "too old" }), 2);
  eq("before spawning any", spawned.length, 0);
  check("and prints why", errors.includes("too old"), JSON.stringify(errors));
  eq("a supported Node runs them", run({}), 0);
  eq("by spawning the group", spawned.length, 1);
}

console.log("\ntypecheck():\n");

function linkNodeModules(repo) {
  const link = join(repo, "node_modules");
  try {
    symlinkSync(join(REPO, "node_modules"), link, process.platform === "win32" ? "junction" : "dir");
    links.push(link);
    return null;
  } catch (error) {
    return `${error.code ?? "error"}: ${error.message}`;
  }
}

function typedRepo(files) {
  const repo = repoWith({ "package.json": '{ "type": "module" }\n', ...files });
  for (const name of ["tsconfig.base.json", ...CONFIGS]) {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    copyFileSync(join(REPO, name), join(repo, name));
  }
  const problem = linkNodeModules(repo);
  return problem ? { problem } : { repo };
}

function checkTypes(repo) {
  const out = [];
  const err = [];
  const code = typecheck({ repo, print: (l) => out.push(l), printError: (l) => err.push(l) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const typed = typedRepo({
  "src/core/text/runs.ts": "export function double(n: number): number { return n * 2; }\n",
  "src/core/text/runs.test.ts": 'import { test } from "node:test";\nimport { double } from "./runs.ts";\ntest("d", () => { double(1); });\n'
});

if (typed.problem && process.platform === "win32" && !process.env.CI) {
  skipped.push(`typecheck() over a temporary repository — node_modules could not be linked into it (${typed.problem})`);
  console.log("  SKIP typecheck() — node_modules could not be linked into a temporary repository: " + typed.problem);
} else if (typed.problem) {
  check("node_modules can be linked into a temporary repository (a skip is allowed only on Windows outside CI)", false, typed.problem);
} else {
  const { repo } = typed;
  const clean = checkTypes(repo);
  eq("clean core and test files pass", clean.code, 0);
  check("each config reports its own files", clean.out.includes("tsconfig.core.json: 1 files") && clean.out.includes("tsconfig.test.json: 1 files"), clean.out);

  writeFileSync(join(repo, "src/core/text/dom.ts"), "export const w = document.title;\n");
  const dom = checkTypes(repo);
  eq("core cannot see DOM declarations", dom.code, 1);
  check("the error names document", dom.err.includes("Cannot find name 'document'"), dom.err);
  rmSync(join(repo, "src/core/text/dom.ts"));

  writeFileSync(join(repo, "src/core/text/opt.ts"), "export interface O { a?: string }\nexport const o: O = { a: undefined };\n");
  eq("exactOptionalPropertyTypes is on", checkTypes(repo).code, 1);
  rmSync(join(repo, "src/core/text/opt.ts"));

  writeFileSync(join(repo, "src/core/text/ns.ts"), "export namespace N { export const a = 1; }\n");
  eq("non-erasable syntax is rejected", checkTypes(repo).code, 1);
  rmSync(join(repo, "src/core/text/ns.ts"));

  mkdirSync(join(repo, "uncovered"), { recursive: true });
  writeFileSync(join(repo, "uncovered/stray.ts"), "export const s = 1;\n");
  const stray = checkTypes(repo);
  eq("a TypeScript file outside every config fails", stray.code, 1);
  check("and is named", stray.err.includes("uncovered/stray.ts is not in any of"), stray.err);
}

for (const link of links) unlinkSync(link);
rmSync(work, { recursive: true, force: true });

finish();
