import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { changedFiles, lintChanged, lintScope } from "./lint-changed.mjs";

const repo = mkdtempSync(join(tmpdir(), "splitpage-lint-changed-"));
after(() => rmSync(repo, { recursive: true, force: true }));
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.autocrlf=false", ...args], { cwd: repo, encoding: "utf8" });
const put = (path, text) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
const all = () => true;

git("init", "-q", "-b", "main");
for (const name of ["same", "committed", "staged", "edited", "removed", "moved"]) put(`src/${name}.ts`, `export const ${name} = 1;\n`);
git("add", "."); git("commit", "-q", "-m", "base");
git("switch", "-q", "-c", "work");

function run(options = {}) {
  const calls = [], lines = [];
  const code = lintChanged({ repo, base: "main", spawn: (_node, args) => { calls.push(args.slice(1)); return { status: 0 }; }, print: (line) => lines.push(line), printError: (line) => lines.push(line), ...options });
  return { code, calls, said: lines.join("\n") };
}

test("nothing changed runs nothing and passes", () => {
  const { code, calls, said } = run();
  assert.equal(code, 0);
  assert.deepEqual(calls, []);
  assert.match(said, /no script differs from main/);
});

test("committed, staged, edited, moved and new files are linted, removed and unchanged ones are not", () => {
  put("src/committed.ts", "export const committed = 2;\n");
  git("add", "."); git("commit", "-q", "-m", "work");
  put("src/staged.ts", "export const staged = 2;\n"); git("add", ".");
  put("src/edited.ts", "export const edited = 2;\n");
  put("src/a new.ts", "export const fresh = 1;\n");
  put("docs/note.md", "words\n");
  git("mv", "src/moved.ts", "src/renamed.ts");
  unlinkSync(join(repo, "src/removed.ts"));
  assert.ok(changedFiles(repo, "main").includes("src/removed.ts"));
  const { code, calls } = run();
  assert.equal(code, 0);
  assert.deepEqual(calls, [["--max-warnings", "0", "--no-warn-ignored", "src/a new.ts", "src/committed.ts", "src/edited.ts", "src/renamed.ts", "src/staged.ts"]]);
});

test("a change to what every file is linted with lints every file", () => {
  for (const path of ["eslint.config.mjs", "package.json", "package-lock.json", "tsconfig.base.json", "collab-server/tsconfig.json", "types/app.d.ts"]) {
    assert.deepEqual(lintScope(["src/edited.ts", path], all), { every: true, reason: path, files: [] }, path);
  }
  put("eslint.config.mjs", "export default [];\n");
  assert.deepEqual(run().calls, [["--max-warnings", "0", "--no-warn-ignored", "."]]);
});

test("a lint failure and a base that does not exist both fail", () => {
  assert.equal(run({ spawn: () => ({ status: 1 }) }).code, 1);
  assert.equal(run({ spawn: () => ({ status: null }) }).code, 1);
  const lost = run({ base: "no-such-ref" });
  assert.equal(lost.code, 2);
  assert.deepEqual(lost.calls, []);
  assert.match(lost.said, /cannot compare with no-such-ref/);
});