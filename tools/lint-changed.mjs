import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { REPO } from "./source-scan.mjs";
import { isMain } from "./main-module.mjs";

const LINTED = /\.(?:js|mjs|cjs|ts|mts|cts)$/;
const EVERY_FILE = /^(?:eslint\.config\.mjs|package(?:-lock)?\.json|(?:.*\/)?tsconfig[^/]*\.json|types\/.*)$/;

export function changedFiles(repo = REPO, base = "origin/main") {
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\0").filter(Boolean);
  const [from] = git("merge-base", base, "HEAD").map((line) => line.trim());
  return [...new Set([
    ...git("diff", "--name-only", "--no-renames", "-z", from, "--"),
    ...git("ls-files", "--others", "--exclude-standard", "-z")
  ])].sort();
}

export function lintScope(changed, exists) {
  const reason = changed.find((path) => EVERY_FILE.test(path));
  if (reason) return { every: true, reason, files: [] };
  return { every: false, reason: null, files: changed.filter((path) => LINTED.test(path) && exists(path)) };
}

export function lintChanged({ repo = REPO, base = "origin/main", spawn = spawnSync, print = console.log, printError = console.error } = {}) {
  let changed;
  try {
    changed = changedFiles(repo, base);
  } catch (error) {
    printError(`lint-changed: cannot compare with ${base}: ${error.message}`);
    return 2;
  }
  const scope = lintScope(changed, (path) => existsSync(join(repo, path)));
  if (!scope.every && scope.files.length === 0) {
    print(`lint-changed: no script differs from ${base}`);
    return 0;
  }
  print(scope.every
    ? `lint-changed: ${scope.reason} changed, so every file is linted`
    : `lint-changed: ${scope.files.length} files that differ from ${base}; CI lints every file`);
  const eslint = join(dirname(createRequire(import.meta.url).resolve("eslint/package.json")), "bin", "eslint.js");
  const targets = scope.every ? ["."] : scope.files;
  const result = spawn(process.execPath, [eslint, "--max-warnings", "0", "--no-warn-ignored", ...targets], { cwd: repo, stdio: "inherit" });
  return result.status ?? 1;
}

if (isMain(import.meta.url)) {
  const [base, ...extra] = process.argv.slice(2);
  if (extra.length || base?.startsWith("-")) {
    console.error("usage: npm run lint:changed [-- <base ref>]   (default origin/main)");
    process.exitCode = 2;
  } else process.exitCode = lintChanged(base ? { base } : {});
}
