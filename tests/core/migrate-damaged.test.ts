import { test } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../../src/core/migrate.ts";
import { fakeMigration, jsonCopy } from "./migrate-ports.ts";

type Item = Record<string, unknown>;

const rows = [{ id: "r1", audioText: "one" }, { id: "r2", audioText: "two" }];

function read(raw: Item) {
  return migrateRows(jsonCopy({ schema: 3, docId: "d" + "7".repeat(32), rows, ...raw }), fakeMigration().ports);
}

function assertStable(out: unknown) {
  assert.equal(JSON.stringify(migrateRows(jsonCopy(out), fakeMigration().ports)), JSON.stringify(out));
}

test("a repeated packaging id keeps both records", () => {
  const imageRef = { sha256: "a".repeat(64), width: 4, height: 4, mime: "image/png" };
  const out = read({ packaging: {
    titles: [{ id: "k", text: "Ann" }, { id: "k", text: "Bob" }],
    thumbnails: [{ id: "h", imageRef, name: "Cy" }, { id: "h", imageRef, name: "Di" }],
    pairs: []
  } });
  const packaging = out.packaging as { titles: Item[]; thumbnails: Item[] };
  assert.deepEqual(packaging.titles.map(t => [t.id, t.text]), [["k", "Ann"], ["k-1", "Bob"]]);
  assert.deepEqual(packaging.thumbnails.map(t => [t.id, t.name]), [["h", "Cy"], ["h-1", "Di"]]);
  assertStable(out);
});

for (const [kind, id] of [["a number", 7], ["empty", ""], ["a list", ["s1"]], ["missing", undefined], ["repeated", "s1"]] as const) {
  test("a heading whose id is " + kind + " keeps its name and place", () => {
    const sections = [{ id: "s1", name: "First", firstSceneId: "r1" }, { id, name: "Second", firstSceneId: "r2" }];
    const out = read({ sections });
    const read2 = out.sections as Item[];
    assert.deepEqual(read2.map(s => [s.name, s.firstSceneId]), [["First", "r1"], ["Second", "r2"]]);
    assert.equal(new Set(read2.map(s => s.id)).size, 2);
    assert.equal(JSON.stringify(read({ sections })), JSON.stringify(out));
    assertStable(out);
  });
}

const imageRef = { sha256: "a".repeat(64), width: 4, height: 4, mime: "image/png" };

test("a thumbnail or title that cannot be read does not take the id from the one that can", () => {
  const out = read({ packaging: {
    titles: [{ id: "k", text: "" }, { id: "k", text: "Ann" }],
    thumbnails: [{ id: "h" }, { id: "h", imageRef, name: "Cy" }],
    pairs: [{ id: "m", thumb: "h", title: "k", ready: true }]
  } });
  const packaging = out.packaging as { titles: Item[]; thumbnails: Item[]; pairs: Item[] };
  assert.deepEqual(packaging.pairs, [{ id: "m", thumb: "h", title: "k", ready: true }]);
});

for (const id of [7, "s1"]) {
  test("a heading repaired from id " + JSON.stringify(id) + " does not push out a sound heading on its beat", () => {
    const out = read({ sections: [
      { id: "s1", name: "First", firstSceneId: "r1" }, { id, name: "Broken", firstSceneId: "r2" }, { id: "s2", name: "Sound", firstSceneId: "r2" }
    ] });
    assert.deepEqual((out.sections as Item[]).map(s => [s.id, s.name]), [["s1", "First"], ["s2", "Sound"]]);
  });
}
