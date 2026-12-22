import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { BASELINE_FILE, FILE_LIMIT, FUNCTION_LIMIT, compareSizes, formatBaseline, functionSizes, isMeasured, lineCount, run } from "./size-gate.mjs";
import { REPO } from "./source-scan.mjs";

let passed = 0;
const failures = [];

function check(name, ok, detail) {
  if (ok) { passed++; console.log("  ok   " + name); return; }
  failures.push(name + (detail ? " — " + detail : ""));
  console.log("  FAIL " + name + (detail ? " — " + detail : ""));
}

function eq(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const sizes = (text, path = "src/a.ts") => functionSizes(path, text).map((f) => `${f.function} ${f.lines}`);

console.log("\ncounting lines:\n");

eq("a final newline does not add a line", [lineCount(""), lineCount("a"), lineCount("a\n"), lineCount("a\nb"), lineCount("a\n\n")], [0, 1, 1, 2, 2]);
eq("CRLF and LF count the same", lineCount("a\r\n\r\nb\r\n"), lineCount("a\n\nb\n"));
eq("a function runs from its first line to its closing brace, blank lines and comments included", sizes([
  "// why: before the function",
  "export function f() {",
  "",
  "  // why: inside",
  "  return 1;",
  "}",
  ""
].join("\n")), ["f 5"]);
eq("a function counts the functions inside it", sizes("function a() {\n  function b() {\n    return 1;\n  }\n  return b;\n}\n"), ["a 6", "a > b 3"]);
eq("a signature without a body is not a function", sizes("function f(a: string): void;\nfunction f(a: unknown) {\n}\ninterface I { m(): void }\ndeclare function g(): void;\n"), ["f 2"]);

console.log("\nnaming functions:\n");

eq("functions, methods, accessors, constructors and arrows are named by where they are", sizes([
  "class Box {",
  "  constructor() {}",
  "  get size() { return 1; }",
  "  set size(v) {}",
  "  open = () => {};",
  "  [Symbol.iterator]() {}",
  "}",
  "const api = { start() {}, stop: () => {}, 'a-b': function named() {} };",
  "const once = (() => {}) as () => void;",
  "module.exports.run = async () => {};",
  "namespace Space { export function f() {} }"
].join("\n")), [
  "Box > constructor 1", "Box > get size 1", "Box > set size 1", "Box > open 1", "Box > [Symbol.iterator] 1",
  "api > start 1", "api > stop 1", "api > 'a-b' 1", "once 1", "module.exports.run 1", "Space > f 1"
]);
eq("an unnamed function is named by the call it is passed to and by what holds it", sizes([
  "function mount() {",
  "  const off = root.addEventListener('x', () => {});",
  "  return () => {};",
  "}",
  "(() => {})();",
  "make()(() => {});",
  "export default function () {}"
].join("\n")), ["mount 4", "mount > off > (callback of root.addEventListener) 1", "mount > (anonymous) 1", "(anonymous) 1", "(callback of a call) 1", "default 1"]);
eq("an edit elsewhere in the file changes no name", functionSizes("src/a.ts", "const x = 1;\n\nfunction a() {\n}\n").map((f) => [f.function, f.lines, f.line]), [["a", 2, 3]]);

console.log("\nwhich files are measured:\n");

eq("product scripts are measured", ["src/core/a.ts", "desktop/main.ts", "desktop/stage.mjs", "shared/a.d.ts", "collab-server/a.ts", "server/server.ts"].map(isMeasured), Array(6).fill(true));
eq("tests, generated scripts, installs, builds and everything else are not", [
  "src/test/a.mjs", "src/features/find/find.test.ts", "desktop/electron-arch.test.mjs", "desktop/test/smoke.mjs", "tests/a.test.ts", "tools/a.mjs", "build.mjs",
  "desktop/preload.js", "desktop/tabstrip-preload.js", "desktop/tabstrip/tabstrip.js", "desktop/node_modules/a/i.js", "desktop/dist/a.js", "desktop/dist-dev/a.js",
  "src/styles/a.css", "src/page.html"
].map(isMeasured), Array(15).fill(false));

console.log("\ncompareSizes():\n");

{
  const f = (lines, name = "x") => ({ file: "src/a.ts", function: name, lines });
  const names = (r) => Object.fromEntries(Object.entries(r).filter(([, list]) => list.length).map(([k, list]) => [k, list.map((e) => e.lines)]));
  eq("the same sizes pass, in any order", names(compareSizes([f(400), f(500)], [f(500), f(400)])), {});
  eq("functions that share a name are paired by size", names(compareSizes([f(400), f(501)], [f(500), f(400)])), { grown: [501] });
  eq("one more function with a name already listed is new", names(compareSizes([f(500), f(400), f(350)], [f(500), f(400)])), { added: [350] });
  eq("a function may not take the room another one left", names(compareSizes([f(450), f(450)], [f(500), f(400)])), { grown: [450], smaller: [450] });
  eq("smaller and gone entries are told apart", names(compareSizes([f(400)], [f(500), f(450, "y")])), { smaller: [400], resolved: [450] });
  eq("an entry above both the size and the earlier baseline was raised", names(compareSizes([f(500)], [f(510)], [f(505)])), { raised: [510] });
  eq("an entry raised to the exact size is left to review", names(compareSizes([f(510)], [f(510)], [f(505)])), {});
  eq("an entry added by hand for nothing that big was raised", names(compareSizes([], [f(400)], [])), { raised: [400] });
}

console.log("\nthe baseline file:\n");

const work = mkdtempSync(join(tmpdir(), "splitpage-size-gate-"));

{
  const entries = [
    { file: "src/b.ts", function: "x", lines: 400 }, { file: "src/b.ts", lines: 900 }, { file: "src/B.ts", lines: 901 }, { file: "src/a.ts", function: "x", lines: 301 }, { file: "src/a.ts", function: "x", lines: 500 }
  ];
  const text = formatBaseline(entries);
  eq("one entry per line, sorted, with a blank line between files", text, [
    '{', '  "entries": [',
    '    {"file":"src/B.ts","lines":901},', '',
    '    {"file":"src/a.ts","function":"x","lines":500},', '    {"file":"src/a.ts","function":"x","lines":301},', '',
    '    {"file":"src/b.ts","lines":900},', '    {"file":"src/b.ts","function":"x","lines":400}',
    '  ]', '}', ''
  ].join("\n"));
  eq("an empty baseline is valid JSON", JSON.parse(formatBaseline([])), { entries: [] });
  const lower = (file) => formatBaseline(entries.map((e) => (e.file === file ? { ...e, lines: e.lines - 1 } : e)));
  for (const [name, content] of [["base", text], ["ours", lower("src/a.ts")], ["theirs", lower("src/b.ts")]]) writeFileSync(join(work, name), content);
  const merged = spawnSync("git", ["merge-file", "-p", "ours", "base", "theirs"], { cwd: work, encoding: "utf8" });
  eq("two branches that shrink neighbouring files merge without a conflict", [merged.status, JSON.parse(merged.status === 0 ? merged.stdout : "{}").entries?.map((e) => e.lines)], [0, [901, 499, 300, 899, 399]]);
}

console.log("\nrun() over a repository:\n");

const body = (lines, line = "  x();") => Array(lines - 2).fill(line);
const fn = (name, lines) => [`export function ${name}() {`, ...body(lines), "}"].join("\n") + "\n";
const flat = (lines) => "x();\n".repeat(lines);

function git(repo, ...args) {
  const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
}

function commit(repo, message) {
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", "commit", "-q", "-m", message);
}

function put(repo, path, text) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}

function repoWith(files, parent = work) {
  const repo = mkdtempSync(join(parent, "repo-"));
  spawnSync("git", ["init", "-q"], { cwd: repo });
  spawnSync("git", ["config", "core.autocrlf", "false"], { cwd: repo });
  mkdirSync(join(repo, "tools"));
  for (const [path, text] of Object.entries(files)) put(repo, path, text);
  return repo;
}

function runIn(repo, mode, base) {
  const out = [];
  const err = [];
  const code = run({ repo, mode, base, print: (l) => out.push(l), printError: (l) => err.push(l) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const entriesOf = (repo) => JSON.parse(readFileSync(join(repo, BASELINE_FILE), "utf8")).entries;
const saveEntries = (repo, entries) => writeFileSync(join(repo, BASELINE_FILE), formatBaseline(entries));

{
  const big = fn("big", 400) + flat(500);
  const repo = repoWith({ "src/a.ts": big, "src/ok.ts": fn("ok", FUNCTION_LIMIT) + flat(FILE_LIMIT - FUNCTION_LIMIT), "src/a.test.ts": flat(2000), "desktop/preload.js": flat(2000), "docs/a.md": flat(2000) });
  const missing = runIn(repo, "check");
  check("without a baseline every big file and function is new", missing.code === 1 && missing.err.includes("new src/a.ts: 900 lines, 100 over the limit of 800 for a file") && missing.err.includes("new src/a.ts:1 big: 400 lines, 100 over the limit of 300 for a function"), missing.err);
  eq("init writes what is over a limit and nothing at one", [runIn(repo, "init").code, entriesOf(repo)], [0, [{ file: "src/a.ts", lines: 900 }, { file: "src/a.ts", function: "big", lines: 400 }]]);
  eq("init will not replace a baseline", runIn(repo, "init").code, 2);
  const clean = runIn(repo, "check");
  check("an unchanged tree passes, and says origin/main was not there to compare with", clean.code === 0 && clean.err.trim().startsWith("warning: origin/main is not available") && clean.out.endsWith("size-gate: OK"), clean.err + clean.out);
  commit(repo, "one");

  put(repo, "src/a.ts", big.replaceAll("\n", "\r\n"));
  eq("the same tree with CRLF line endings passes", runIn(repo, "check", "HEAD").code, 0);

  put(repo, "src/a.ts", fn("big", 401) + flat(500));
  const grown = runIn(repo, "check", "HEAD");
  eq("one line more fails", grown.code, 1);
  check("it says what grew, by how much and the limit", grown.err.includes("grew src/a.ts: 901 lines, 1 more than the 900 in the baseline (the limit is 800)") && grown.err.includes("grew src/a.ts:1 big: 401 lines, 1 more than the 400 in the baseline (the limit is 300)"), grown.err);
  check("it says what to do", grown.err.includes("move a whole responsibility into a module of its own; do not cut code up") && grown.err.includes("docs/architecture/dependencies.md#size-gate"), grown.err);
  const before = readFileSync(join(repo, BASELINE_FILE), "utf8");
  eq("prune will not raise a number", [runIn(repo, "prune").code, readFileSync(join(repo, BASELINE_FILE), "utf8") === before], [1, true]);

  saveEntries(repo, [{ file: "src/a.ts", lines: 950 }, { file: "src/a.ts", function: "big", lines: 401 }]);
  const loose = runIn(repo, "check", "HEAD");
  check("an entry raised by hand past the real size fails", loose.code === 1 && loose.err.includes("raised src/a.ts: its entry was raised by hand from 900 to 950, but the real size is 901"), loose.err);
  check("it says how to correct it, also when only the merge with main fails", loose.err.includes("(correct it with `node tools/size-gate.mjs --prune`; merge main first if this passes on your branch)"), loose.err);
  check("an entry raised by hand to the exact size does not", !loose.err.includes("big"), loose.err);
  eq("prune lowers it to the real size", [runIn(repo, "prune").code, entriesOf(repo)[0].lines, runIn(repo, "check", "HEAD").code], [0, 901, 0]);
  eq("a base commit that cannot be read is an error, not a pass", runIn(repo, "check", "nowhere").code, 2);

  writeFileSync(join(repo, BASELINE_FILE), before);
  put(repo, "src/a.ts", fn("big", 350) + flat(500));
  const smaller = runIn(repo, "check", "HEAD");
  check("a smaller file and function warn and pass", smaller.code === 0 && smaller.err.includes("warning: smaller src/a.ts: 850 lines, the baseline says 900 (lower it with `node tools/size-gate.mjs --prune`)"), smaller.err);
  eq("prune lowers both", [runIn(repo, "prune").code, entriesOf(repo).map((e) => e.lines)], [0, [850, 350]]);
  put(repo, "src/a.ts", fn("big", 100));
  const resolved = runIn(repo, "check", "HEAD");
  check("what is under its limit again warns and passes", resolved.code === 0 && resolved.err.includes("warning: resolved src/a.ts big: no longer over 300 lines"), resolved.err);
  eq("prune removes it", [runIn(repo, "prune").code, entriesOf(repo)], [0, []]);

  put(repo, "src/new.ts", fn("fresh", 301));
  const fresh = runIn(repo, "check", "HEAD");
  check("a new 301-line function fails", fresh.code === 1 && fresh.err.includes("new src/new.ts:1 fresh: 301 lines, 1 over the limit of 300 for a function"), fresh.err);
  eq("prune will not list it", [runIn(repo, "prune").code, entriesOf(repo)], [1, []]);
  put(repo, "src/new.ts", flat(801));
  const long = runIn(repo, "check", "HEAD");
  check("a new 801-line file fails", long.code === 1 && long.err.includes("new src/new.ts: 801 lines, 1 over the limit of 800 for a file"), long.err);
  put(repo, "src/new.ts", fn("fresh", 300) + flat(500));
  eq("300 and 800 lines pass", runIn(repo, "check", "HEAD").code, 0);
}

{
  const repo = repoWith({ "src/a.ts": flat(900) });
  runIn(repo, "init");
  commit(repo, "branch point");
  put(repo, "src/a.ts", flat(880));
  runIn(repo, "prune");
  commit(repo, "main moves on");
  git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(repo, "reset", "-q", "--hard", "HEAD~1");
  saveEntries(repo, [{ file: "src/a.ts", lines: 950 }]);
  commit(repo, "raised on a branch");
  const raised = runIn(repo, "check");
  check("without a base commit, a committed entry is compared with the branch point from origin/main", raised.code === 1 && raised.err.includes("raised by hand from 900 to 950"), raised.err);
}

{
  const repo = repoWith({ "src/one/a.ts": fn("start", 400) + flat(500), "src/keep.ts": fn("left", 340) });
  runIn(repo, "init");
  commit(repo, "one");
  mkdirSync(join(repo, "src/two"));
  renameSync(join(repo, "src/one/a.ts"), join(repo, "src/two/a.ts"));
  const moved = runIn(repo, "check", "HEAD");
  check("a moved file fails with the entries to write", moved.code === 1
    && moved.err.includes('if this is src/one/a.ts moved or renamed, edit its entry in tools/size-baseline.json by hand to: {"file":"src/two/a.ts","lines":900}')
    && moved.err.includes('if this is src/one/a.ts start moved or renamed, edit its entry in tools/size-baseline.json by hand to: {"file":"src/two/a.ts","function":"start","lines":400}'), moved.err);
  check("and does not also call the old entries resolved", !moved.err.includes("resolved"), moved.err);
  saveEntries(repo, entriesOf(repo).map((e) => ({ ...e, file: e.file.replace("one", "two") })));
  eq("and passes once they are written", runIn(repo, "check", "HEAD").code, 0);
  commit(repo, "two");

  put(repo, "src/two/a.ts", fn("begin", 405) + flat(495));
  const renamed = runIn(repo, "check", "HEAD");
  check("a renamed function that grew says both", renamed.code === 1 && renamed.err.includes("if this is src/two/a.ts start moved or renamed") && renamed.err.includes("it also grew by 5 lines on the way; bring it back to 400 first"), renamed.err);
  put(repo, "src/two/a.ts", flat(850));
  put(repo, "src/keep.ts", fn("left", 340) + fn("other", 800 - 340));
  const unrelated = runIn(repo, "check", "HEAD");
  rmSync(join(repo, "src/two/a.ts"));
  const removed = runIn(repo, "check", "HEAD");
  check("a deleted file's entries say the file is gone", removed.err.includes("warning: resolved src/two/a.ts: the file is gone"), removed.err);
  check("an unrelated new function is not taken for a move", unrelated.code === 1 && unrelated.err.includes("new src/keep.ts:341 other: 460 lines") && !unrelated.err.includes("moved or renamed"), unrelated.err);
}

{
  const repo = repoWith({ "src/a.ts": flat(10), [BASELINE_FILE]: '{"entries":[{"file":"src/a.ts","lines":"900"}]}\n' });
  const text = runIn(repo, "check");
  check("an entry without a whole number fails", text.code === 1 && text.err.includes('tools/size-baseline.json: every entry needs a "file"'), text.err);
  writeFileSync(join(repo, BASELINE_FILE), "<<<<<<< ours\n");
  const conflict = runIn(repo, "check");
  check("a baseline that does not parse fails and is named", conflict.code === 1 && conflict.err.includes("FAILED — tools/size-baseline.json: "), conflict.err);
}

console.log("\nthe command:\n");

{
  const cli = (...args) => spawnSync(process.execPath, [join(import.meta.dirname, "size-gate.mjs"), ...args], { encoding: "utf8", timeout: 60000 });
  const refused = (...args) => { const r = cli(...args); return [r.status, r.stderr.includes("size-gate: unknown argument")]; };
  eq("an unknown argument and a missing commit are refused", [refused("--bogus"), refused("--base"), refused("--prune", "--init")], Array(3).fill([2, true]));
  eq("an unreadable base commit exits with 2", cli("--base", "0".repeat(40)).status, 2);

  const cache = join(REPO, ".cache");
  mkdirSync(cache, { recursive: true });
  const parent = mkdtempSync(join(cache, "size-gate-test-"));
  try {
    const tools = ["size-gate.mjs", "source-scan.mjs", "dep-report.mjs", "main-module.mjs"].map((name) => [`tools/${name}`, readFileSync(join(import.meta.dirname, name), "utf8")]);
    const repo = repoWith({ ...Object.fromEntries(tools), "src/a.ts": flat(900) }, parent);
    const inCopy = (flag) => { const r = spawnSync(process.execPath, ["tools/size-gate.mjs", flag], { cwd: repo, encoding: "utf8", timeout: 60000 }); return [r.status, entriesOf(repo).map((e) => e.lines)]; };
    eq("--init writes the baseline", inCopy("--init"), [0, [900]]);
    put(repo, "src/a.ts", flat(850));
    eq("--prune lowers it", inCopy("--prune"), [0, [850]]);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}

rmSync(work, { recursive: true, force: true });

console.log(`\n${passed} passed, ${failures.length} failed\n`);
if (failures.length) {
  for (const f of failures) console.log("  " + f);
  process.exit(1);
}
