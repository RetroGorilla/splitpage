import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { isMain } from "../../tools/main-module.mjs";

const READ_LIMIT = 256 * 1024;
const FIRST_LINES = 400;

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

export function helpSearch(input) {
  if (typeof input.glob !== "string" || !nested(input.glob)) return null;
  const flat = flattenBraces(input.glob);
  return { updatedInput: { ...input, glob: `{${flat.join(",")}}` } };
}

export function helpRead(input, cwd) {
  if (input.limit || input.pages || typeof input.file_path !== "string") return null;
  if (/\.(png|jpe?g|gif|webp|pdf|ipynb)$/i.test(input.file_path)) return null;
  const file = resolve(cwd, input.file_path);
  if (!existsSync(file)) return null;
  const { size } = statSync(file);
  if (size <= READ_LIMIT) return null;
  const lines = readFileSync(file, "utf8").split("\n").length;
  const from = input.offset ?? 1;
  return {
    updatedInput: { ...input, limit: FIRST_LINES },
    additionalContext: `${input.file_path} is too big to read at once (${Math.round(size / 1024)} KB, ${lines} lines). This read shows only ${FIRST_LINES} lines from line ${from}. Search the file for the rest, or read on with offset and limit.`
  };
}

export function startNotes(cwd) {
  const notes = ["Search patterns go to ripgrep: no look-ahead or look-behind such as (?!...). To leave lines out, search for what you want, or filter with a small Node script."];
  const missing = [".", "desktop", "collab-server"].filter(d => existsSync(join(cwd, d, "package.json")) && !existsSync(join(cwd, d, "node_modules")));
  if (missing.length) {
    const commands = missing.map(d => (d === "." ? "npm ci" : `npm ci --prefix ${d}`)).join("; ");
    notes.push(`This checkout has no installed packages in: ${missing.map(d => (d === "." ? "the root" : d)).join(", ")}. Every npm script, test and most node tools/*.mjs, code-map.mjs included, stop with ERR_MODULE_NOT_FOUND until you run: ${commands}. Reading and searching code needs no install.`);
  }
  return notes.join("\n");
}

export function help({ hook_event_name: event, tool_name: tool, tool_input: input = {}, cwd = process.cwd() }) {
  if (event === "SessionStart") return { additionalContext: startNotes(cwd) };
  if (tool === "Grep") return helpSearch(input);
  if (tool === "Read") return helpRead(input, cwd);
  return null;
}

if (isMain(import.meta.url)) {
  const call = JSON.parse(readFileSync(0, "utf8"));
  const found = help(call);
  if (found) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: call.hook_event_name, ...found } }));
}
