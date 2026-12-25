import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { removeRefTree, withRefTrees } from "./ref-trees.mjs";

function makeTempRepo() {
  const work = mkdtempSync(join(tmpdir(), "ref-trees-test-"));
  const repo = join(work, "repo");
  mkdirSync(repo, { recursive: true });
  mkdirSync(join(repo, "node_modules"), { recursive: true });
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  writeFileSync(join(repo, "a.txt"), "hello\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return { work, repo, git, sha: git("rev-parse", "HEAD") };
}

test("removeRefTree retries after a transient failure and succeeds", async () => {
  const calls = [];
  const waits = [];
  let remaining = true;
  await removeRefTree("/fake/base", async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (calls.length === 1) throw new Error("fatal: failed to read .git/worktrees/base1/commondir: No such file or directory");
    remaining = false;
  }, {
    record: "/fake/.git/worktrees/base",
    attempts: 4,
    waitMs: 10,
    exists: () => remaining,
    sleep: async (ms) => { waits.push(ms); }
  });
  assert.deepEqual(calls, [
    ["git", "worktree", "remove", "--force", "/fake/base"],
    ["git", "worktree", "remove", "--force", "/fake/base"]
  ]);
  assert.deepEqual(waits, [10]);
});

test("removeRefTree retries while only the git record still exists", async () => {
  const calls = [];
  const waits = [];
  const present = new Set(["/fake/.git/worktrees/base"]);
  await removeRefTree("/fake/base", async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (calls.length === 1) throw new Error("transient failure");
    present.delete("/fake/.git/worktrees/base");
  }, {
    record: "/fake/.git/worktrees/base",
    attempts: 3,
    waitMs: 15,
    exists: (p) => present.has(p),
    sleep: async (ms) => { waits.push(ms); }
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(waits, [15]);
});

test("removeRefTree fails after all retries are exhausted", async () => {
  let calls = 0;
  const waits = [];
  await assert.rejects(
    () => removeRefTree("/fake/base", async () => {
      calls++;
      throw new Error(`remove failed #${calls}`);
    }, {
      record: "/fake/.git/worktrees/base",
      attempts: 3,
      waitMs: 20,
      exists: () => true,
      sleep: async (ms) => { waits.push(ms); }
    }),
    /^Error: remove failed #1\nlast try: remove failed #3$/
  );
  assert.equal(calls, 3);
  assert.deepEqual(waits, [20, 20]);
});

test("removeRefTree stops retrying if folder and git record are gone after failure", async () => {
  let calls = 0;
  const waits = [];
  let remaining = true;
  await assert.rejects(
    () => removeRefTree("/fake/base", async () => {
      calls++;
      remaining = false;
      throw new Error("fatal: vanished");
    }, {
      record: "/fake/.git/worktrees/base",
      attempts: 4,
      waitMs: 10,
      exists: () => remaining,
      sleep: async (ms) => { waits.push(ms); }
    }),
    /vanished/
  );
  assert.equal(calls, 1);
  assert.deepEqual(waits, []);
});

test("removeRefTree does nothing when neither folder nor git record exists", async () => {
  let calls = 0;
  await removeRefTree("/fake/base", async () => {
    calls++;
  }, {
    record: "/fake/.git/worktrees/base",
    exists: () => false
  });
  assert.equal(calls, 0);
});

test("withRefTrees removes the git record even if the worktree folder was already deleted", async () => {
  const { work, repo, git, sha } = makeTempRepo();
  try {
    const status = await withRefTrees(repo, "test-record", [["base", sha]], async ({ dirs }) => {
      unlinkSync(join(dirs.base, "node_modules"));
      rmSync(dirs.base, { recursive: true, force: true });
      return 0;
    });
    assert.equal(status, 0);
    const worktrees = git("worktree", "list", "--porcelain").split("worktree ").length - 1;
    assert.equal(worktrees, 1);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("withRefTrees reports cleanup failure and returns non-zero when removal keeps failing", async () => {
  const { work, repo, sha } = makeTempRepo();
  const saved = { dir: "", scratch: "" };
  const errors = [];
  const origError = console.error;
  console.error = (...args) => { errors.push(args.join(" ")); };
  try {
    const status = await withRefTrees(repo, "test-fail", [["base", sha]], async ({ dirs, scratch }) => {
      saved.dir = dirs.base;
      saved.scratch = scratch;
      unlinkSync(join(dirs.base, ".git"));
      writeFileSync(join(dirs.base, ".git"), "gitdir: /nonexistent/invalid/gitdir\n");
      return 0;
    });
    assert.equal(status, 1);
    assert.ok(errors.some((line) => line.includes("cleanup failed:") && line.includes("worktree remove --force")), errors.join("\n"));
    assert.ok(existsSync(saved.scratch));
  } finally {
    console.error = origError;
    if (saved.dir && existsSync(join(saved.dir, "node_modules"))) unlinkSync(join(saved.dir, "node_modules"));
    if (saved.scratch) rmSync(saved.scratch, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});
