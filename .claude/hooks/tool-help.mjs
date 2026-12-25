import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { isMain } from "../../tools/main-module.mjs";

const READ_LIMIT = 256 * 1024;
const FIRST_LINES = 400;
const COUNT_LINES_UP_TO = 32 * 1024 * 1024;

export function flattenBraces(glob) {
  const open = glob.indexOf("{");
  if (open < 0) return [glob];
  let depth = 0, start = open + 1;
  const options = [];
  for (let i = open; i < glob.length; i++) {
    if (glob[i] === "{") depth++;
    if (glob[i] === "}") depth--;
    if ((glob[i] === "," && depth === 1) || depth === 0) { options.push(glob.slice(start, i)); start = i + 1; }
    if (depth === 0) return options.flatMap(o => flattenBraces(glob.slice(0, open) + o + glob.slice(i + 1)));
  }
  return [glob];
}

const nested = glob => /\{[^}]*\{/.test(glob);

function isList(glob) {
  let depth = 0;
  for (const c of glob) {
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (depth === 0 && /[\s,]/.test(c)) return true;
  }
  return false;
}

export function helpSearch(input) {
  if (typeof input.glob !== "string" || !nested(input.glob) || isList(input.glob)) return null;
  const not = input.glob.startsWith("!") ? "!" : "";
  const flat = flattenBraces(input.glob.slice(not.length));
  return flat.length > 1 ? { updatedInput: { ...input, glob: `${not}{${flat.join(",")}}` } } : null;
}

export function helpRead(input, cwd) {
  if (input.limit || input.pages || input.allow_large || typeof input.file_path !== "string") return null;
  if (/\.(png|jpe?g|gif|webp|pdf|ipynb)$/i.test(input.file_path)) return null;
  const file = resolve(cwd, input.file_path);
  if (!existsSync(file)) return null;
  const { size } = statSync(file);
  if (size <= READ_LIMIT) return null;
  const lines = size > COUNT_LINES_UP_TO ? "" : `, ${readFileSync(file, "utf8").split("\n").length} lines`;
  const from = input.offset ?? 1;
  return {
    updatedInput: { ...input, limit: FIRST_LINES },
    additionalContext: `${input.file_path} is too big to read at once (${Math.round(size / 1024)} KB${lines}). This read shows only ${FIRST_LINES} lines from line ${from}. Search the file for the rest, read on with offset and limit, or set allow_large when you need all of it.`
  };
}

export function startNotes(root) {
  const notes = ["Search patterns go to ripgrep: no look-ahead or look-behind such as (?!...). To leave lines out, search for what you want, or filter with a small Node script."];
  const missing = [".", "desktop", "collab-server"].filter(d => existsSync(join(root, d, "package.json")) && !existsSync(join(root, d, "node_modules")));
  if (missing.length) {
    const commands = missing.map(d => (d === "." ? "npm ci" : `npm ci --prefix ${d}`)).join("; ");
    notes.push(`Packages are not installed in ${missing.map(d => (d === "." ? "the root folder" : d)).join(", ")}. Before the first npm script, test or node tools/*.mjs that needs them (code-map.mjs needs the root ones), run: ${commands}. Otherwise it stops with ERR_MODULE_NOT_FOUND. Reading and searching code needs no install.`);
  }
  return notes.join("\n");
}

export function help({ hook_event_name: event, tool_name: tool, tool_input: input = {}, cwd = process.cwd() }) {
  if (event === "SessionStart") return { additionalContext: startNotes(process.env.CLAUDE_PROJECT_DIR ?? cwd) };
  if (tool === "Grep") return helpSearch(input);
  if (tool === "Read") return helpRead(input, cwd);
  return null;
}

if (isMain(import.meta.url)) {
  const call = JSON.parse(readFileSync(0, "utf8"));
  const found = help(call);
  if (found) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: call.hook_event_name, ...found } }));
}
