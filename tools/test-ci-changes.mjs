import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { needsChecks, needsAppChecks, needsDesktopChecks, needsRelayChecks, changedFiles } from "./ci-changes.mjs";
import { isScanned, canScan } from "./comment-gate.mjs";
import { listRepoFiles } from "./source-scan.mjs";
import { check, eq, finish } from "./checks.mjs";

console.log("\nneedsChecks():\n");

eq("prose alone skips the checks", needsChecks(["README.md", "docs/architecture/testing.md", ".claude/handoff/x/y.html"]), false);
eq("docs/help.md is built into the app", needsChecks(["docs/help.md"]), true);
eq("a source file needs the checks", needsChecks(["README.md", "src/bootstrap/05-render.js"]), true);
eq("a new folder needs the checks", needsChecks(["src/core/text/runs.ts"]), true);
eq("a browser suite needs the checks", needsChecks([".claude/skills/run-splitpage-app/tests/01-core.txt"]), true);
eq("a workflow change needs the checks", needsChecks([".github/workflows/ci.yml"]), true);
eq("an unknown diff runs everything", needsChecks(null), true);
eq("an empty diff runs everything", needsChecks([]), true);
eq("an issue template's YAML needs the checks: the comment gate reads it", needsChecks([".github/ISSUE_TEMPLATE/bug.yml"]), true);
eq("a Markdown issue template is still prose", needsChecks([".github/ISSUE_TEMPLATE/question.md"]), false);
eq("CODEOWNERS and LICENSE are prose", needsChecks([".github/CODEOWNERS", "LICENSE"]), false);

{
  const gated = (p) => isScanned(p) && canScan(p);
  const samples = [".github/ISSUE_TEMPLATE/bug.yml", ".github/ISSUE_TEMPLATE/config.yml", ".github/dependabot.yml", "docs/x.yaml", "tsconfig.json", "Dockerfile", "tools/x.sh"];
  eq("no file the comment gate reads is prose-only", samples.filter((p) => gated(p) && !needsChecks([p])), []);
  const tree = listRepoFiles().filter((p) => gated(p) && !needsChecks([p]));
  eq("and none in the repository is either", tree, []);
}

console.log("\nchangedFiles():\n");

for (const files of [null, [], ["src/features/rows/view.ts"], ["server/server.ts"], ["docs/help.md"], ["build.mjs"], ["package-lock.json"], ["tools/run-suites.mjs"], [".github/workflows/ci.yml"], [".github/workflows/nightly.yml"], [".claude/skills/run-splitpage-app/tests/01-core.txt"], ["unknown/new.file"]]) {
  eq(`app checks stay enabled for ${JSON.stringify(files)}`, needsAppChecks(files), true);
}
for (const files of [["README.md"], ["tests/application/session.test.ts"], ["src/test/a.test.mjs"], ["desktop/test/smoke.mjs"], ["tools/test-run-suites.mjs"], ["tools/ci-changes.mjs"], [".github/ISSUE_TEMPLATE/bug.yml"], [".github/dependabot.yml"], [".github/workflows/windows-local.yml"], [".github/workflows/release.yml"]]) {
  eq(`app checks can skip ${JSON.stringify(files)}`, needsAppChecks(files), false);
  if (files[0] !== "README.md") eq("static checks and tests remain required", needsChecks(files), true);
}
eq("mixed app and metadata changes run app checks", needsAppChecks([".github/dependabot.yml", "src/page.html"]), true);
eq("mixed prose and test-only changes skip app checks", needsAppChecks(["README.md", "tests/core/a.test.ts"]), false);

console.log("\nneedsDesktopChecks():\n");

for (const files of [null, [], ["desktop/main.ts"], ["src/bootstrap/main.ts"], ["desktop/test/smoke.mjs"], ["package.json"], [".github/workflows/ci.yml"], ["unknown/new.file"], ["README.md", "desktop/test/smoke.mjs"]]) {
  eq(`the desktop smoke runs for ${JSON.stringify(files)}`, needsDesktopChecks(files), true);
}
for (const files of [["README.md"], ["tests/application/session.test.ts"], ["src/test/a.test.mjs"], ["tools/test-run-suites.mjs"], ["tools/ci-changes.mjs"], [".github/dependabot.yml"], [".github/workflows/release.yml"], ["desktop/test/notes.md"]]) {
  eq(`the desktop smoke skips ${JSON.stringify(files)}`, needsDesktopChecks(files), false);
}
eq("a smoke change that is not prose runs the smoke although app checks skip it", [needsAppChecks(["desktop/test/smoke.mjs"]), needsDesktopChecks(["desktop/test/smoke.mjs"])], [false, true]);

console.log("\nneedsRelayChecks():\n");

for (const files of [
  null, [], ["collab-server/relay.ts"], ["collab-server/Dockerfile"], ["src/adapters/collab/native/relay.ts"],
  ["shared/blob-policy.ts"], ["tests/adapters/collab/native/server-container-smoke.ts"],
  ["tests/adapters/collab/native/relay-harness.ts"], ["package.json"], ["package-lock.json"],
  [".nvmrc"], ["tools/ci-changes.mjs"], [".github/workflows/ci.yml"], ["build.mjs"], ["tools/build-preload.mjs"],
  ["tools/css-inputs.mjs"], ["desktop/relay-setup/index.html"]
]) {
  eq(`the relay container smoke runs for ${JSON.stringify(files)}`, needsRelayChecks(files), true);
}
const relayShared = readFileSync(new URL("../collab-server/Dockerfile", import.meta.url), "utf8").match(/(?<=^COPY )shared\/\S+/gm) ?? [];
eq("the relay Dockerfile names shared files", relayShared.length > 1, true);
eq("a change to any shared file the relay image copies runs the container smoke",
  relayShared.filter((file) => !needsRelayChecks([file.endsWith("/") ? file + "new.ts" : file])), []);
for (const files of [["README.md"], ["src/features/rows/view.ts"], ["tests/core/a.test.ts"], ["desktop/main.ts"]]) {
  eq(`the relay container smoke skips ${JSON.stringify(files)}`, needsRelayChecks(files), false);
}

for (const path of ["tests/collab/fixtures/projection-reference.json", "tests/collab/fixtures/projection/supplement.splitpage", "tests/collab/fixtures/projection/special-keys.splitpage"]) {
  eq(`shared projection fixture ${path} runs root tests and skips app checks`, [needsChecks([path]), needsAppChecks([path])], [true, false]);
}

eq("an oracle change runs root tests", needsChecks(["tests/collab/agreement.ts"]), true);
eq("a native adapter change runs root tests", needsChecks(["src/adapters/collab/native/document.ts"]), true);

const repo = mkdtempSync(join(tmpdir(), "splitpage-ci-changes-"));
const git = (...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" }).stdout.trim();
git("init", "-q");
writeFileSync(join(repo, "a.md"), "a\n");
git("add", ".");
git("commit", "-qm", "one");
const base = git("rev-parse", "HEAD");
writeFileSync(join(repo, "b.js"), "b\n");
git("add", ".");
git("commit", "-qm", "two");
const head = git("rev-parse", "HEAD");

eq("the diff between two commits is listed", changedFiles(base, head, repo), ["b.js"]);
eq("a new branch's zero base is unknown", changedFiles("0000000000000000000000000000000000000000", head, repo), null);
eq("an unknown commit is unknown", changedFiles("deadbeef", head, repo), null);

mkdirSync(join(repo, "tests"));
renameSync(join(repo, "b.js"), join(repo, "tests/b.test.mjs"));
git("add", "-A");
git("commit", "-qm", "move production code into tests");
const moved = changedFiles(head, git("rev-parse", "HEAD"), repo);
eq("a rename keeps both the removed and added paths", moved, ["b.js", "tests/b.test.mjs"]);
eq("moving production code into a test folder still runs app checks", needsAppChecks(moved), true);

rmSync(repo, { recursive: true, force: true });

console.log("\nthe changes job's scripts, from tools/ alone with nothing installed:\n");

const bare = mkdtempSync(join(tmpdir(), "splitpage-ci-bare-"));
cpSync(new URL(".", import.meta.url), join(bare, "tools"), { recursive: true });
const inBare = (...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: bare, encoding: "utf8" }).stdout.trim();
inBare("init", "-q");
inBare("add", ".");
inBare("commit", "-qm", "one");
const before = inBare("rev-parse", "HEAD");
writeFileSync(join(bare, "c.js"), "c\n");
inBare("add", ".");
inBare("commit", "-qm", "two");
const runBare = (...args) => spawnSync(process.execPath, args, { cwd: bare, encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: "", NODE_PATH: "" } });
const classified = runBare("tools/ci-changes.mjs", before, inBare("rev-parse", "HEAD"));
check("the classifier reads the diff", classified.status === 0 && classified.stdout.includes("ci-changes: 1 files changed"), classified.stderr);
const tree = runBare("tools/ci-tested-tree.mjs");
check("the tree lookup names the tree", tree.status === 0 && tree.stdout.includes(`tree=${inBare("rev-parse", "HEAD^{tree}")}`), tree.stderr);
rmSync(bare, { recursive: true, force: true });

finish();
