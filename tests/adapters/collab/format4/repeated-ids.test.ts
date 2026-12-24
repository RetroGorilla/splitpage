import assert from "node:assert/strict";
import { after, test } from "node:test";
import { dom } from "../../../../src/test/_dom.mjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { toHtml } from "../../../../src/core/text/html.ts";
import { cells } from "../native/helpers.ts";
import * as f from "../../../../src/adapters/collab/format4/index.ts";

after(() => { dom.window.close(); });

type Item = Record<string, unknown>;

function converted(raw: Item) {
  const source = migrateRows({ schema: 3, docId: "d" + "7".repeat(32), title: "Script", ...raw });
  const before = JSON.stringify(source);
  const state = f.documentToFormat4(source, cells);
  assert.equal(JSON.stringify(source), before, "the file's own copy is not changed");
  const session = f.createFormat4Session(state);
  const out = f.format4ToDocument(session);
  session.doc.destroy();
  return out;
}

const rows = [{ id: "r1", audioText: "one" }];

test("repeated people, comment, reply and shot ids are separated in the Format 4 copy", () => {
  const out = converted({
    rows,
    people: [{ id: "a", name: "Ann" }, { id: "a", name: "Bob" }, { id: "a-1", name: "Cy" }],
    comments: [{ id: "c", rowId: "r1", body: "first", replies: [{ id: "q", body: "x" }, { id: "q", body: "z" }] },
      { id: "c", rowId: "r1", body: "second", replies: [{ id: "q", body: "y" }] }],
    brollShots: [{ id: "s", name: "Steam", origin: "list" }, { id: "s", name: "Hands", origin: "list" }]
  });
  assert.deepEqual(out.people.map(p => [p.id, p.name]), [["a", "Ann"], ["a-2", "Bob"], ["a-1", "Cy"]]);
  assert.deepEqual(out.comments.map(c => [c.id, c.anchorId, c.replies?.map(r => r.id)]), [["c", "c", ["q", "q-1"]], ["c-1", "c", ["q"]]]);
  assert.deepEqual(out.brollShots.map(s => [s.id, s.name]), [["s", "Steam"], ["s-1", "Hands"]]);
});

test("a reply id used in two comments is no repeat, and stays", () => {
  const out = converted({
    rows,
    comments: [{ id: "c", rowId: "r1", body: "first", replies: [{ id: "q", body: "x" }] }, { id: "e", rowId: "r1", body: "second", replies: [{ id: "q", body: "y" }] }]
  });
  assert.deepEqual(out.comments.map(c => [c.id, c.replies?.map(r => [r.id, r.body])]), [["c", [["q", "x"]]], ["e", [["q", "y"]]]]);
});

for (const [where, beats] of [
  ["", (beat: Item) => ({ rows: [beat] })],
  [" in an archived beat", (beat: Item) => ({ rows, archivedBeats: [{ ...beat, id: "r2" }] })]
] as const) {
  test("of two shots with one id, the one named on the chip's line" + where + " keeps it, also when opened again", () => {
    const visualText = toHtml([{ atom: "broll", id: "s", text: "B-roll:", marks: {} }, { text: " Hands", marks: {} }]);
    const raw = {
      ...beats({ id: "r1", visualText }),
      brollShots: [{ id: "s", name: "Steam", notes: "first", origin: "list" }, { id: "s", name: "Hands", notes: "second", origin: "list" }]
    };
    const out = converted(raw);
    const shots = [["s", "Hands", "second"], ["s-1", "Steam", "first"]];
    assert.deepEqual(out.brollShots.map(s => [s.id, s.name, s.notes]).sort(), shots);
    assert.deepEqual(converted(JSON.parse(JSON.stringify(out)) as Item).brollShots.map(s => [s.id, s.name, s.notes]).sort(), shots);
  });
}
