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

for (const [list, items] of [
  ["people", [{ id: "a", name: "Ann" }, { id: "a", name: "Bob" }, { id: "a-1", name: "Cy" }]],
  ["comments", [{ id: "a", body: "Ann" }, { id: "a", body: "Bob" }, { id: "a-1", body: "Cy" }]],
  ["brollShots", [{ id: "a", name: "Ann", origin: "list" }, { id: "a", name: "Bob", origin: "list" }, { id: "a-1", name: "Cy", origin: "list" }]]
] as const) {
  test("a repeated id in " + list + " is separated and every record is kept", () => {
    const out = read({ [list]: items }) as unknown as Record<string, Item[]>;
    assert.deepEqual(out[list]!.map(x => x.id), ["a", "a-2", "a-1"]);
    assert.deepEqual(out[list]!.map(x => x.name ?? x.body), ["Ann", "Bob", "Cy"]);
    assertStable(out);
  });
}

test("a reply id repeated in another comment is separated and both replies are kept", () => {
  const out = read({ comments: [
    { id: "c1", replies: [{ id: "q", body: "Ann" }] },
    { id: "c2", replies: [{ id: "q", body: "Bob" }] }
  ] });
  assert.deepEqual(out.comments.map(c => (c.replies as Item[]).map(r => [r.id, r.body])), [[["q", "Ann"]], [["q-1", "Bob"]]]);
  assertStable(out);
});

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
