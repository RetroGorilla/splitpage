import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { basename, join } from "node:path";
import ts from "typescript";
import { REPO, isScript, lineOf, listRepoFiles, parseScript } from "./source-scan.mjs";
import { byCodePoint } from "./dep-report.mjs";
import { isMain } from "./main-module.mjs";

export const BASELINE_FILE = "tools/size-baseline.json";
export const FILE_LIMIT = 800;
export const FUNCTION_LIMIT = 300;

const PRODUCT = /^(src|desktop|shared|collab-server|server)\//;

export const EXEMPT = [
  /(^|\/)(node_modules|dist(-[^/]*)?|\.stage|\.build)\//,
  /^(src|desktop)\/test\//,
  /\.test\.[cm]?[jt]s$/,
  /^desktop\/(preload|tabstrip-preload|tabstrip\/tabstrip)\.js$/
];

export function isMeasured(path) {
  return PRODUCT.test(path) && isScript(path) && !EXEMPT.some((re) => re.test(path));
}

export function lineCount(text) {
  return text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

const ASSIGNMENTS = new Set([
  ts.SyntaxKind.EqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken, ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.AmpersandAmpersandEqualsToken
]);

function nameChain(node) {
  if (ts.isIdentifier(node)) return node.text;
  if (node.kind === ts.SyntaxKind.ThisKeyword) return "this";
  if (!ts.isPropertyAccessExpression(node)) return null;
  const left = nameChain(node.expression);
  return left === null ? node.name.text : `${left}.${node.name.text}`;
}

function givenName(node, sf) {
  if (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node) || ts.isBindingElement(node) || ts.isParameter(node)) {
    return ts.isObjectBindingPattern(node.name) || ts.isArrayBindingPattern(node.name) ? null : node.name.getText(sf).replace(/\s+/g, " ");
  }
  if (ts.isBinaryExpression(node) && ASSIGNMENTS.has(node.operatorToken.kind)) return nameChain(node.left);
  return ts.isExportAssignment(node) ? "default" : null;
}

function ownName(node, sf) {
  if (ts.isConstructorDeclaration(node)) return "constructor";
  const name = node.name?.getText(sf).replace(/\s+/g, " ");
  if (ts.isGetAccessorDeclaration(node)) return `get ${name}`;
  if (ts.isSetAccessorDeclaration(node)) return `set ${name}`;
  if (name) return name;
  if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) return "default";
  if (ts.isClassExpression(node)) return "(class)";
  const call = node.parent;
  if ((ts.isCallExpression(call) || ts.isNewExpression(call)) && call.arguments?.includes(node)) return `(callback of ${nameChain(call.expression) ?? "a call"})`;
  return "(anonymous)";
}

function isTransparent(node) {
  return ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node);
}

export function functionSizes(path, text) {
  const sf = parseScript(path, text);
  const sizes = [];
  const visit = (node, names, named) => {
    const isFunction = ts.isFunctionLike(node) && Boolean(node.body);
    let inside = names;
    let nameGiven = false;
    if (isFunction || ts.isClassLike(node) || ts.isModuleDeclaration(node)) {
      if (!named) inside = [...names, ownName(node, sf)];
      if (isFunction) {
        const start = node.getStart(sf);
        sizes.push({ file: path, function: inside.join(" > "), lines: lineCount(text.slice(start, node.end)), line: lineOf(text, start) });
      }
    } else if (isTransparent(node)) {
      nameGiven = named;
    } else {
      const given = givenName(node, sf);
      if (given !== null) {
        inside = [...names, given];
        nameGiven = true;
      }
    }
    ts.forEachChild(node, (child) => { visit(child, inside, nameGiven); });
  };
  visit(sf, [], false);
  return sizes;
}

export function overLimit(files) {
  const over = [];
  for (const { path, text } of files) {
    const lines = lineCount(text);
    if (lines > FILE_LIMIT) over.push({ file: path, lines });
    if (lines > FUNCTION_LIMIT) over.push(...functionSizes(path, text).filter((f) => f.lines > FUNCTION_LIMIT));
  }
  return over;
}

function key(entry) {
  return `${entry.file}\u0000${entry.function ?? ""}`;
}

// why: anonymous and duplicate names share a key, so a key holds a list of sizes and the largest are paired first.
function byKey(entries) {
  const groups = new Map();
  for (const entry of entries) groups.set(key(entry), [...(groups.get(key(entry)) ?? []), entry]);
  for (const group of groups.values()) group.sort((a, b) => b.lines - a.lines);
  return groups;
}

export function compareSizes(current, entries, before = null) {
  const now = byKey(current);
  const recorded = byKey(entries);
  const earlier = byKey(before ?? []);
  const result = { grown: [], added: [], raised: [], smaller: [], resolved: [] };
  for (const k of new Set([...recorded.keys(), ...now.keys()])) {
    const sizes = now.get(k) ?? [];
    const limits = recorded.get(k) ?? [];
    for (let i = 0; i < Math.max(sizes.length, limits.length); i++) {
      const size = sizes[i];
      const limit = limits[i];
      if (!limit) { result.added.push(size); continue; }
      if (size?.lines > limit.lines) { result.grown.push({ ...size, recorded: limit.lines }); continue; }
      if (size?.lines === limit.lines) continue;
      const was = earlier.get(k)?.[i]?.lines ?? null;
      if (before && (was === null || limit.lines > was)) result.raised.push({ ...limit, was, actual: size?.lines ?? null });
      else if (size) result.smaller.push({ ...size, recorded: limit.lines });
      else result.resolved.push(limit);
    }
  }
  return result;
}

function near(a, b) {
  return Math.abs(a.lines - b.lines) <= b.lines / 10;
}

function lastName(entry) {
  return entry.function?.split(" > ").at(-1);
}

export function likelySource(entry, unmatched, exists) {
  const candidates = unmatched.filter((old) => Boolean(old.function) === Boolean(entry.function));
  if (!entry.function) {
    const missing = candidates.filter((old) => !exists(old.file));
    return missing.find((old) => basename(old.file) === basename(entry.file)) ?? missing.find((old) => near(entry, old)) ?? null;
  }
  return candidates.find((old) => old.function === entry.function)
    ?? candidates.find((old) => lastName(old) === lastName(entry) && near(entry, old))
    ?? candidates.find((old) => old.file === entry.file && near(entry, old))
    ?? null;
}

export function loadFiles(repo = REPO) {
  return listRepoFiles(repo)
    .filter(isMeasured)
    .filter((p) => existsSync(join(repo, p)))
    .map((path) => ({ path, text: readFileSync(join(repo, path), "utf8") }));
}

function parseBaseline(text, from) {
  let entries;
  try {
    ({ entries } = JSON.parse(text));
  } catch (error) {
    throw new Error(`${from}: ${error.message}`, { cause: error });
  }
  const valid = Array.isArray(entries) && entries.every((e) => typeof e?.file === "string" && ["string", "undefined"].includes(typeof e.function) && Number.isInteger(e.lines));
  if (!valid) throw new Error(`${from}: every entry needs a "file", a whole number of "lines" and, for a function, its "function" name`);
  return entries;
}

function git(repo, ...args) {
  try {
    return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

function earlierBaseline(repo, base) {
  const commit = git(repo, ...(base ? ["rev-parse", "--verify", "--quiet", `${base}^{commit}`] : ["merge-base", "HEAD", "origin/main"]))?.trim();
  if (!commit) return { commit: null, entries: null };
  const text = git(repo, "show", `${commit}:${BASELINE_FILE}`);
  return { commit, entries: text === null ? null : parseBaseline(text, `${BASELINE_FILE} at ${commit}`) };
}

function rowOf({ file, function: name, lines }) {
  return JSON.stringify({ file, ...(name ? { function: name } : {}), lines });
}

// why: git conflicts when two branches change neighbouring lines, so a blank line keeps each file's entries apart.
export function formatBaseline(entries) {
  const sorted = [...entries].sort((a, b) => byCodePoint(a.file, b.file) || byCodePoint(a.function ?? "", b.function ?? "") || b.lines - a.lines);
  const rows = sorted.map((entry, i) => (i > 0 ? (sorted[i - 1].file === entry.file ? ",\n" : ",\n\n") : "") + "    " + rowOf(entry));
  return rows.length ? `{\n  "entries": [\n${rows.join("")}\n  ]\n}\n` : "{\n  \"entries\": []\n}\n";
}

function limitOf(entry) {
  return entry.function ? FUNCTION_LIMIT : FILE_LIMIT;
}

function nameOf(entry) {
  return entry.file + (entry.line ? `:${entry.line}` : "") + (entry.function ? ` ${entry.function}` : "");
}

function plural(n) {
  return `${n} line${n === 1 ? "" : "s"}`;
}

export function run({ repo = REPO, mode = "check", base = null, print = console.log, printError = console.error } = {}) {
  const baselinePath = join(repo, BASELINE_FILE);
  const files = loadFiles(repo);
  const current = overLimit(files);

  if (mode === "init") {
    if (existsSync(baselinePath)) { printError(`size-gate: ${BASELINE_FILE} already exists; use --prune`); return 2; }
    writeFileSync(baselinePath, formatBaseline(current));
    print(`size-gate: wrote ${current.length} entries`);
    return 0;
  }

  let entries;
  let earlier;
  try {
    entries = existsSync(baselinePath) ? parseBaseline(readFileSync(baselinePath, "utf8"), BASELINE_FILE) : [];
    earlier = earlierBaseline(repo, base);
  } catch (error) {
    printError(`size-gate: FAILED — ${error.message}`);
    return 1;
  }
  if (base && !earlier.commit) { printError(`size-gate: cannot read the commit ${base} to compare the baseline with; fetch it first`); return 2; }

  const { grown, added, raised, smaller, resolved } = compareSizes(current, entries, earlier.entries);
  const functions = entries.filter((e) => e.function).length;
  print(`size-gate: ${files.length} files measured; the baseline lists ${entries.length - functions} files over ${FILE_LIMIT} lines and ${functions} functions over ${FUNCTION_LIMIT}`);

  for (const e of grown) printError(`  grew ${nameOf(e)}: ${plural(e.lines)}, ${e.lines - e.recorded} more than the ${e.recorded} in the baseline (the limit is ${limitOf(e)})`);
  const exists = (file) => existsSync(join(repo, file));
  const unmatched = [...resolved, ...raised.filter((e) => e.actual === null)];
  for (const e of added) {
    printError(`  new ${nameOf(e)}: ${plural(e.lines)}, ${e.lines - limitOf(e)} over the limit of ${limitOf(e)} for a ${e.function ? "function" : "file"}`);
    const source = likelySource(e, unmatched, exists);
    if (!source) continue;
    unmatched.splice(unmatched.indexOf(source), 1);
    printError(`    if this is ${nameOf(source)} moved or renamed, edit its entry in ${BASELINE_FILE} by hand to: ${rowOf(e)}`);
    if (e.lines > source.lines) printError(`    it also grew by ${plural(e.lines - source.lines)} on the way; bring it back to ${source.lines} first`);
  }
  const failed = grown.length + added.length > 0;
  if (failed) {
    printError("size-gate: a size is every line from the first to the last, blank lines and comments included");
    printError("size-gate: to fix it, move a whole responsibility into a module of its own; do not cut code up or squeeze lines to pass the number");
    printError(`size-gate: only a hand edit of ${BASELINE_FILE} raises a number, to the exact size, and review has to accept it; see docs/architecture/dependencies.md#size-gate`);
  }

  if (mode === "prune") {
    if (failed) { printError("size-gate: baselines only shrink; nothing was written"); return 1; }
    writeFileSync(baselinePath, formatBaseline(current));
    print(`size-gate: lowered ${smaller.length + raised.filter((e) => e.actual !== null).length} entries and removed ${resolved.length + raised.filter((e) => e.actual === null).length}`);
    return 0;
  }

  for (const e of raised) {
    const from = e.was === null ? `was added by hand at ${e.lines}` : `was raised by hand from ${e.was} to ${e.lines}`;
    const actual = e.actual === null ? `nothing over ${plural(limitOf(e))} has that name` : `the real size is ${e.actual}`;
    printError(`  raised ${nameOf(e)}: its entry ${from}, but ${actual} (correct it with \`node tools/size-gate.mjs --prune\`; merge main first if this passes on your branch)`);
  }
  for (const e of smaller) printError(`  warning: smaller ${nameOf(e)}: ${plural(e.lines)}, the baseline says ${e.recorded} (lower it with \`node tools/size-gate.mjs --prune\`)`);
  for (const e of resolved.filter((old) => unmatched.includes(old))) {
    const why = exists(e.file) ? `no longer over ${plural(limitOf(e))}` : "the file is gone";
    printError(`  warning: resolved ${nameOf(e)}: ${why} (remove it with \`node tools/size-gate.mjs --prune\`)`);
  }
  if (!earlier.commit) printError("  warning: origin/main is not available, so entries raised by hand were not checked");
  if (failed || raised.length) {
    printError("size-gate: FAILED");
    return 1;
  }
  print("size-gate: OK");
  return 0;
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const modes = { "--init": "init", "--prune": "prune" };
  let options = null;
  if (args.length === 0) options = {};
  else if (args.length === 1 && modes[args[0]]) options = { mode: modes[args[0]] };
  else if (args.length === 2 && args[0] === "--base" && args[1]) options = { base: args[1] };
  if (options === null) {
    console.error(`size-gate: unknown argument ${args.join(" ")}; use --base <commit>, --prune or --init`);
    process.exitCode = 2;
  } else {
    process.exitCode = run(options);
  }
}
