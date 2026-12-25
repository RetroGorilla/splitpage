import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flattenBraces, help, startNotes } from "../.claude/hooks/tool-help.mjs";
import { check, eq, finish } from "./checks.mjs";

const grep = (glob) => help({ hook_event_name: "PreToolUse", tool_name: "Grep", tool_input: { pattern: "x", glob } });

console.log("\nsearch globs:\n");

eq("nested braces become one flat list", grep("{src/{a,b}/*.ts,docs/*.md}"), { updatedInput: { pattern: "x", glob: "{src/a/*.ts,src/b/*.ts,docs/*.md}" } });
eq("a flat glob is left alone", grep("*.{ts,mjs}"), null);
eq("two flat groups are left alone", grep("{a,b}/*.{ts,mjs}"), null);
eq("a leading ! stays outside the braces", grep("!{docs/{a,b}.md,src/**}").updatedInput.glob, "!{docs/a.md,docs/b.md,src/**}");
eq("a list of globs with spaces is left alone", grep("*.md {src/{a,b}/*.ts,x}"), null);
eq("a list of globs with commas is left alone", [grep("!src/**,{docs/{a,b}/*.md,x}"), grep("{src/{a,b}/*.ts,x},!y")], [null, null]);
eq("a brace that never closes is left as it is", flattenBraces("{a,{b}"), ["{a,{b}"]);

console.log("\nbig reads:\n");

{
  const repo = mkdtempSync(join(tmpdir(), "tool-help-"));
  writeFileSync(join(repo, "big.txt"), "0123456789\n".repeat(30000));
  writeFileSync(join(repo, "small.txt"), "one\n");
  const read = (input) => help({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input: input, cwd: repo });
  const big = read({ file_path: "big.txt", offset: 50 });
  eq("a read over the size limit gets a line limit and keeps its offset", big.updatedInput, { file_path: "big.txt", offset: 50, limit: 400 });
  check("and says that it shows only a part", /322 KB, 30001 lines.*only 400 lines from line 50/.test(big.additionalContext), big.additionalContext);
  eq("a read with its own limit is left alone", read({ file_path: "big.txt", limit: 10 }), null);
  eq("a read that asks for the whole file is left alone", read({ file_path: "big.txt", allow_large: true }), null);
  eq("a small file is left alone", read({ file_path: "small.txt" }), null);
  eq("a missing file is left alone", read({ file_path: "none.txt" }), null);

  mkdirSync(join(repo, "desktop"));
  for (const folder of [".", "desktop"]) writeFileSync(join(repo, folder, "package.json"), "{}");
  mkdirSync(join(repo, "node_modules"));
  check("the start note names only the folder without packages", /npm ci --prefix desktop\./.test(startNotes(repo)) && !/the root folder/.test(startNotes(repo)), startNotes(repo));
  mkdirSync(join(repo, "desktop", "node_modules"));
  check("with everything installed it says nothing about packages", !/npm ci/.test(startNotes(repo)), startNotes(repo));
  rmSync(repo, { recursive: true, force: true });
}

finish();
