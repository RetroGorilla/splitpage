import { execFile, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { markerName, treeOf, passedRun, passedPullRun, WORKFLOW } from "./ci-tested-tree.mjs";

let passed = 0;
const failures = [];

function eq(name, actual, expected) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { passed++; console.log("  ok   " + name); return; }
  const detail = `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`;
  failures.push(`${name} — ${detail}`);
  console.log(`  FAIL ${name} — ${detail}`);
}

console.log("\ntreeOf():\n");

const repo = mkdtempSync(join(tmpdir(), "splitpage-ci-tested-tree-"));
const git = (...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" }).stdout.trim();
git("init", "-q");
eq("a repository with no commit has no tree", treeOf("HEAD", repo), null);
writeFileSync(join(repo, "a.js"), "a\n");
git("add", ".");
git("commit", "-qm", "one");
const tree = git("rev-parse", "HEAD^{tree}");
eq("the tree of the commit is read", treeOf("HEAD", repo), tree);
git("commit", "-q", "--allow-empty", "-m", "two");
eq("a commit with the same files has the same tree", treeOf("HEAD", repo), tree);
eq("an unknown commit has no tree", treeOf("deadbeef", repo), null);
rmSync(repo, { recursive: true, force: true });

console.log("\npassedRun():\n");

const REPOSITORY = "owner/repo";
const T = "a".repeat(40);
const MERGE = "c".repeat(40);
const HEAD = "d".repeat(40);
const good = { id: 1, conclusion: "success", path: WORKFLOW, head_repository: { full_name: REPOSITORY } };
function api(runs, artifacts, pulls = []) {
  const calls = [];
  const get = async (path) => {
    calls.push(path);
    if (path.startsWith(`/repos/${REPOSITORY}/actions/artifacts?`)) return { artifacts };
    if (path === `/repos/${REPOSITORY}/commits/${MERGE}/pulls`) return pulls;
    const id = Number(path.split("/").pop());
    const run = runs.find((r) => r.id === id);
    if (!run) throw new Error("GET " + path + ": HTTP 404");
    return run;
  };
  return { get, calls };
}
const marker = (id, extra = {}) => ({ name: markerName(T), expired: false, workflow_run: { id }, ...extra });
const found = async (runs, artifacts, runId = 99) => (await passedRun({ tree: T, repository: REPOSITORY, runId, get: api(runs, artifacts).get }))?.id ?? null;

eq("the marker is named by the tree", markerName(T), "ci-passed-tree-" + T);
{
  const { get, calls } = api([good], [marker(1)]);
  await passedRun({ tree: T, repository: REPOSITORY, runId: 99, get });
  eq("one listing by name, then the run", calls, [`/repos/${REPOSITORY}/actions/artifacts?name=ci-passed-tree-${T}&per_page=100`, `/repos/${REPOSITORY}/actions/runs/1`]);
}
eq("a successful CI run with the marker counts", await found([good], [marker(1)]), 1);
eq("no marker, no run", await found([good], []), null);
eq("a failed run does not count", await found([{ ...good, conclusion: "failure" }], [marker(1)]), null);
eq("a run still going does not count", await found([{ ...good, conclusion: null }], [marker(1)]), null);
eq("another workflow's run does not count", await found([{ ...good, path: ".github/workflows/nightly.yml" }], [marker(1)]), null);
eq("a workflow path with a ref suffix still counts", await found([{ ...good, path: WORKFLOW + "@refs/heads/x" }], [marker(1)]), 1);
eq("a run from a fork does not count", await found([{ ...good, head_repository: { full_name: "fork/repo" } }], [marker(1)]), null);
eq("an expired marker does not count", await found([good], [marker(1, { expired: true })]), null);
eq("a marker with another name does not count", await found([good], [marker(1, { name: markerName("b".repeat(40)) })]), null);
eq("the current run's own marker does not count", await found([good], [marker(1)], 1), null);
eq("a later good run is found after a bad one", await found([{ ...good, conclusion: "failure" }, { ...good, id: 2 }], [marker(1), marker(2)]), 2);

let threw = "";
try { await found([], [marker(7)]); } catch (error) { threw = error.message; }
eq("an API failure reaches the caller, which then runs every check", threw.includes("HTTP 404"), true);

console.log("\npassedPullRun():\n");

const pull = { merged_at: "2026-12-01T00:00:00Z", merge_commit_sha: MERGE, base: { ref: "main" }, head: { sha: HEAD } };
const pullRun = { ...good, event: "pull_request", status: "completed", head_sha: HEAD };
const foundPull = async ({ runs = [pullRun], artifacts = [marker(1)], pulls = [pull] } = {}) => {
  const lookup = { tree: T, repository: REPOSITORY, runId: 99, get: api(runs, artifacts, pulls).get };
  const previousRun = await passedRun(lookup);
  if (!previousRun) return null;
  return (await passedPullRun({ ...lookup, commit: MERGE, previousRun }))?.id ?? null;
};
eq("a completed PR run of the exact pushed tree counts", await foundPull(), 1);
eq("a direct push with a matching marker still runs the root tests", await foundPull({ pulls: [] }), null);
eq("an open PR with the same candidate merge SHA does not count", await foundPull({ pulls: [{ ...pull, merged_at: null }] }), null);
eq("an associated PR merged at a different commit does not count", await foundPull({ pulls: [{ ...pull, merge_commit_sha: HEAD }] }), null);
eq("a PR merged to another branch does not count", await foundPull({ pulls: [{ ...pull, base: { ref: "hotfix/x" } }] }), null);
eq("a successful push run of the same tree does not count", await foundPull({ runs: [{ ...pullRun, event: "push" }] }), null);
eq("a successful PR run of a different head does not count", await foundPull({ runs: [{ ...pullRun, head_sha: MERGE }] }), null);
eq("a successful older trial merge of that head cannot cover a different tree", await foundPull({ artifacts: [marker(1, { name: markerName(MERGE) })] }), null);
for (const conclusion of ["failure", "cancelled", null]) {
  eq(`a PR run with conclusion ${conclusion} does not count`, await foundPull({ runs: [{ ...pullRun, conclusion }] }), null);
}
eq("a rerun still in progress does not count", await foundPull({ runs: [{ ...pullRun, status: "in_progress" }] }), null);
eq("an earlier matching PR run can follow a newer push run in the results", await foundPull({
  runs: [{ ...pullRun, event: "push" }, { ...pullRun, id: 2 }], artifacts: [marker(1), marker(2)]
}), 2);

console.log("\nCI entry point:\n");

{
  const pushedTree = treeOf();
  const entry = fileURLToPath(new URL("./ci-tested-tree.mjs", import.meta.url));
  const runFile = promisify(execFile);
  const markerForPush = marker(1, { name: markerName(pushedTree) });
  const cases = [
    { name: "qualifying exact-tree merge", tested: true, rootTested: true },
    { name: "direct push with a matching marker", pulls: [], tested: true },
    { name: "failed association lookup", pullStatus: 500, tested: true },
    { name: "failed artifact lookup", artifactStatus: 500 },
    { name: "rate-limited artifact lookup", artifactStatus: 429 },
    { name: "marker without a qualifying run", run: { ...pullRun, head_sha: MERGE }, tested: true },
    { name: "marker without an expiry field", artifacts: [{ ...markerForPush, expired: undefined }] },
    { name: "marker with non-boolean expiry", artifacts: [{ ...markerForPush, expired: 0 }] }
  ];
  const responses = new Map();
  const server = createServer((request, response) => {
    const [status, data] = responses.get(request.url) ?? [404, {}];
    response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
  });
  const work = mkdtempSync(join(tmpdir(), "splitpage-ci-entry-"));
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const output = join(work, "output");
    const env = {
      ...process.env,
      GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
      GITHUB_TOKEN: "fixture",
      GITHUB_REPOSITORY: REPOSITORY,
      GITHUB_RUN_ID: "99",
      GITHUB_SHA: MERGE,
      GITHUB_OUTPUT: output
    };
    for (const { name, pulls = [pull], pullStatus = 200, artifacts = [markerForPush], artifactStatus = 200,
      run = pullRun, tested = false, rootTested = false } of cases) {
      responses.set(`/repos/${REPOSITORY}/actions/artifacts?name=${markerForPush.name}&per_page=100`, [artifactStatus, { artifacts }]);
      responses.set(`/repos/${REPOSITORY}/actions/runs/1`, [200, run]);
      responses.set(`/repos/${REPOSITORY}/commits/${MERGE}/pulls`, [pullStatus, pulls]);
      writeFileSync(output, "");
      await runFile(process.execPath, [entry, "--lookup"], { env, timeout: 5000 });
      eq(name, readFileSync(output, "utf8"), `tree=${pushedTree}\ntested=${tested}\nroot_tested=${rootTested}\n`);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(work, { recursive: true, force: true });
  }
}

console.log(`\n${passed} passed, ${failures.length} failed\n`);
if (failures.length) {
  for (const f of failures) console.log("  " + f);
  process.exit(1);
}
