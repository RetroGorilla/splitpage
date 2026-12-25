import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { typecheck } from "./typecheck.mjs";
import { openCache } from "./typecheck-cache.mjs";

let passed = 0;
const failures = [];
function check(name, ok, detail = "") {
  if (ok) { passed++; console.log("  ok   " + name); }
  else { failures.push(name + (detail ? "\n       " + detail : "")); console.log("  FAIL " + name); }
}

const work = mkdtempSync(join(tmpdir(), "splitpage-typecheck-cache-"));
const repo = join(work, "repo");
const folder = join(work, "cache");
const config = "tsconfig.one.json";
const files = new Map();

function put(path, text) {
  files.set(path, text);
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}
function drop(path) {
  files.delete(path);
  rmSync(join(repo, path));
}
function run(cache, at = repo) {
  const out = [];
  const err = [];
  const names = [...files.keys()].sort();
  const code = typecheck({
    repo: at, configs: [config], files: names, print: (l) => out.push(l), printError: (l) => err.push(l.replaceAll("\r", "")),
    cache: cache ? openCache({ repo: at, folder, repoFiles: names }) : null
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
function same(name, code) {
  const fresh = run(false);
  const first = run(true);
  const second = run(true);
  check(`${name}: a fresh check exits ${code}`, fresh.code === code, fresh.err);
  check(`${name}: the cached check says the same`, first.code === fresh.code && first.err === fresh.err, `${first.err}\n       wanted\n${fresh.err}`);
  check(`${name}: and says it again`, second.code === fresh.code && second.err === fresh.err, second.err);
  return first;
}

try {
  const options = { target: "ES2023", module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true, allowJs: true, checkJs: false, allowImportingTsExtensions: true, skipLibCheck: true, types: [], lib: ["ES2023"] };
  const configText = (more = {}) => JSON.stringify({ compilerOptions: { ...options, ...more }, include: ["src/**/*.ts", "types/*.d.ts"] });
  put("package.json", '{ "type": "module" }\n');
  put(config, configText());
  put("types/shape.d.ts", "interface Shape { size: number }\n");
  put("src/base.ts", "export const base = (): number => 1;\n");
  put("src/barrel.ts", 'export { base } from "./base.ts";\n');
  put("src/top.ts", 'import { base } from "./barrel.ts";\nexport const top: number = base();\n');
  put("src/plain.js", "export const plain = () => 1;\n");
  put("src/uses-plain.ts", 'import { plain } from "./plain.js";\nexport const n: number = plain();\n');
  put("src/uses-shape.ts", "export const area = (s: Shape): number => s.size;\n");
  put("src/widen.ts", "export {};\ndeclare global { interface Widened { a: number } }\n");
  put("src/uses-widen.ts", "export const a = (w: Widened): number => w.a;\n");
  put("src/alone.ts", "export const alone = 1;\n");

  same("a clean tree", 0);
  check("an unchanged tree is not checked again", run(true).out.includes("nothing changed since the last check"));

  put("src/alone.ts", "export const alone = 2;\n");
  check("an edit to a file nothing imports checks that file only", run(true).out.includes("(1 of "), run(true).out);

  put("src/alone.ts", 'export const alone: number = "x";\n');
  same("an error in one file", 1);
  put("src/other.ts", 'export const other: number = "y";\n');
  same("a second error beside one already reported", 1);
  drop("src/other.ts");
  put("src/alone.ts", "export const alone = 1;\n");
  same("both errors fixed", 0);

  put("src/base.ts", 'export const base = (): string => "1";\n');
  same("a type changed behind a barrel breaks an unedited importer", 1);
  put("src/base.ts", "export const base = (): number => 1;\n");
  same("and is put back", 0);

  put("src/plain.js", 'export const plain = () => "1";\n');
  same("an inferred type changed in a JavaScript import", 1);
  put("src/plain.js", "export const plain = () => 1;\n");

  put("types/shape.d.ts", "interface Shape { width: number }\n");
  same("a global declaration changed", 1);
  put("types/shape.d.ts", "interface Shape { size: number }\n");

  put("src/widen.ts", "export {};\ndeclare global { interface Widened { b: number } }\n");
  same("a module's global augmentation changed", 1);
  put("src/widen.ts", "export {};\ndeclare global { interface Widened { a: number } }\n");
  same("the globals are put back", 0);

  drop("src/base.ts");
  same("an imported file was deleted", 1);
  put("src/base.d.ts", "export declare const base: () => number;\n");
  put("src/base.ts", "export const base = (): number => 1;\n");
  same("the file is back, beside a declaration of the same name", 0);
  drop("src/base.d.ts");

  put(config, configText({ noUnusedLocals: true }));
  put("src/unused.ts", "const unused = 1;\nexport {};\n");
  same("a stricter option", 1);
  put(config, configText());
  same("the option is off again", 0);

  const BRAND = "src/core/document/validated.ts";
  put(BRAND, "declare const validated: unique symbol;\nexport interface ValidatedDocument { readonly [validated]: true }\n");
  put("src/forge.ts", `import type { ValidatedDocument } from "./core/document/validated.ts";\nexport const doc = (JSON.parse("{}") as unknown) as ValidatedDocument;\n`);
  const forged = same("a forged document", 1);
  check("the forgery is named", forged.err.includes("src/forge.ts:2"), forged.err);
  drop("src/forge.ts");
  same("the forgery is gone", 0);

  const twin = join(work, "twin");
  for (const [path, text] of files) {
    mkdirSync(dirname(join(twin, path)), { recursive: true });
    writeFileSync(join(twin, path), text);
  }
  check("another checkout of the same files starts from what is known", run(true, twin).out.includes("(0 of "), run(true, twin).out);

  for (const name of readdirSync(folder)) writeFileSync(join(folder, name), "{ not json");
  same("a damaged cache", 0);
  check("no partial file is left behind", readdirSync(folder).every((name) => !name.endsWith(".tmp")));
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failures.length} failed\n`);
if (failures.length) {
  for (const f of failures) console.log("  " + f);
  process.exit(1);
}
