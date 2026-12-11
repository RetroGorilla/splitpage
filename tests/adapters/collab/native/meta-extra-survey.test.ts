import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { after, test } from "node:test";
import { dom } from "../../../../src/test/_dom.mjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { decodeNativeValue } from "../../../../src/adapters/collab/native/values.ts";
import { convertedScript, fixtures } from "./helpers.ts";

after(() => { dom.window.close(); });

type Script = readonly [name: string, source: unknown];

function scriptsIn(folder: URL, keep: (name: string) => boolean): Script[] {
  return readdirSync(folder).filter(keep).sort().map(name => [name, JSON.parse(readFileSync(new URL(name, folder), "utf8")) as unknown] as const);
}

const shipped: Script[] = [
  ...scriptsIn(new URL("../../../../src/", import.meta.url), name => name === "seed-state.json"),
  ...scriptsIn(new URL("../../../../src/starters/", import.meta.url), name => name.endsWith(".json"))
];
const files: Script[] = [
  ...scriptsIn(new URL("../../../../src/test/fixtures/", import.meta.url), name => name.endsWith(".splitpage")),
  ...scriptsIn(new URL("../../../collab/fixtures/projection/", import.meta.url), name => name.endsWith(".splitpage"))
];
const references: Script[] = fixtures.map(item => [item.name, item.document] as const);

const MODELLED = ["title", "packaging", "docId", "schema", "wordsPerMinute", "targetSeconds",
  "rows", "sections", "comments", "people", "productionTags", "brollShots"];

function extraOf(source: unknown): Record<string, unknown> {
  const script = convertedScript(migrateRows(structuredClone(source)));
  try {
    const stored = decodeNativeValue(script.roots.meta.get("extra"));
    assert.ok(stored && typeof stored.value === "object" && stored.value !== null);
    const extra = stored.value as Record<string, unknown>;
    const read = script.reader.document() as unknown as Record<string, unknown>;
    for (const key of Object.keys(extra)) {
      assert.deepEqual(Object.getOwnPropertyDescriptor(read, key)?.value, extra[key], key + " reads back from extra");
    }
    return extra;
  } finally { script.doc.destroy(); }
}

const keysOf = (scripts: readonly Script[]) => [...new Set(scripts.flatMap(([, source]) => Object.keys(extraOf(source))))].sort();

test("shipped scripts freeze only rev in extra", () => {
  assert.ok(shipped.length >= 5);
  for (const [name, source] of shipped) assert.deepEqual(Object.keys(extraOf(source)), ["rev"], name);
});

test("the fixture scripts freeze save stamps, Writer paragraphs, colours, file naming and unknown keys in extra", () => {
  assert.ok(files.length >= 8 && references.length > 100);
  assert.deepEqual(keysOf([...shipped, ...files, ...references]), [
    "__proto__", "constructor", "lastEditedAt", "lastEditedBy", "paragraphsDecided", "personColors", "prototype", "rev", "titleOrigin", "titleVersion", "unknownField"
  ]);
  assert.deepEqual(keysOf(files), ["__proto__", "constructor", "paragraphsDecided", "prototype", "rev"]);
});

test("no modelled top-level field lands in extra", () => {
  for (const [name, source] of [...shipped, ...files, ...references]) {
    const extra = extraOf(source);
    assert.deepEqual(MODELLED.filter(key => Object.hasOwn(extra, key)), [], name);
  }
});
