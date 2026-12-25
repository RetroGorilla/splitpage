import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkMutantFiles, main, mutantManifestFiles } from "./check-mutants.mjs";

function write(root, rel, text) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
}

const work = mkdtempSync(join(tmpdir(), "splitpage-check-mutants-"));
try {
  write(work, "src/a.ts", "export const a = 1;\nexport const dup = 2;\nexport const dup2 = 2;\n");
  write(work, "tools/paragraph-mutants.json", JSON.stringify({
    tests: [],
    mutants: [{ label: "p1", file: "src/a.ts", find: "const a = 1;", replace: "const a = 0;" }]
  }));
  write(work, "tools/mutants/one.json", JSON.stringify([
    { label: "m1", file: "src/a.ts", find: "export const a = 1;", replace: "export const a = 2;" }
  ]));
  write(work, "tools/mutants/ignored.txt", "not json");
  write(work, "tests/collab/x-mutants.json", JSON.stringify({
    mutants: [{ label: "c1", file: "src/a.ts", find: "const dup2 = 2;", replace: "const dup2 = 3;" }]
  }));
  write(work, "tests/collab/other.json", "not a mutant manifest");

  assert.deepEqual(mutantManifestFiles(work), [
    "tools/paragraph-mutants.json",
    "tools/mutants/one.json",
    "tests/collab/x-mutants.json"
  ]);

  const clean = checkMutantFiles(work);
  assert.equal(clean.checked, 3);
  assert.equal(clean.files, 3);
  assert.deepEqual(clean.issues, []);
  const out = [];
  const err = [];
  assert.equal(main({ repo: work, print: (m) => out.push(m), printError: (m) => err.push(m) }), 0);
  assert.equal(out[0], "Mutant entries checked: 3 across 3 files");
  assert.deepEqual(err, []);

  write(work, "tools/mutants/bad.json", JSON.stringify([
    { label: "missing-text", file: "src/a.ts", find: "nope", replace: "yep" },
    { label: "ambiguous", file: "src/a.ts", find: "= 2;", replace: "= 3;" },
    { label: "missing-file", file: "src/missing.ts", find: "x", replace: "y" },
    { label: "outside", file: "../outside.ts", find: "x", replace: "y" }
  ]));
  const broken = checkMutantFiles(work);
  assert.equal(broken.issues.length, 4);
  assert.deepEqual(broken.issues.map((i) => i.label), ["missing-text", "ambiguous", "missing-file", "outside"]);
  assert.equal(broken.issues[0].reason, "find string not present");
  assert.equal(broken.issues[1].reason, "find string occurs more than once");
  assert.equal(broken.issues[2].reason, "file not found");
  assert.equal(broken.issues[3].reason, "path is outside the repository or under node_modules");

  const failErr = [];
  assert.equal(main({ repo: work, print: () => {}, printError: (m) => failErr.push(m) }), 1);
  assert.equal(failErr.length, 5);
} finally {
  rmSync(work, { recursive: true, force: true });
}

const real = checkMutantFiles();
assert.ok(real.files > 0);
assert.ok(real.checked > 0);
assert.deepEqual(real.issues, []);
for (const file of ["tools/mutants-example.json", "tests/features/find/shared-refusal-mutants.json"]) {
  assert.ok(mutantManifestFiles().includes(file), `${file} is checked`);
}
console.log(`check-mutants tests passed (${real.checked} entries across ${real.files} real files)`);
