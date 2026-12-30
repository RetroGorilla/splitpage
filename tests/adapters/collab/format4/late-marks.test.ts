import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import * as f from "../../../../src/adapters/collab/format4/index.ts";
import { pair, seed, sync } from "./fixtures.ts";

after(() => { dom.window.close(); });

const TAG = "t:t:prop:door" + String.fromCharCode(0x1f) + "b.1";
const [UPPER, LOWER] = [59, 60].map(at => String.fromCharCode(65 + at)) as [string, string];

function base(words: string[], apart: boolean, prepare: (s: f.Format4Session) => void = () => {}) {
  const s = f.createFormat4Session(seed(words, apart), 1002);
  prepare(s);
  const bytes = Y.encodeStateAsUpdate(s.doc);
  s.doc.destroy();
  return bytes;
}
const visuals = (s: f.Format4Session) => {
  for (const id of ["A", "B"]) assert(f.insertText(s, id, 0, "blue door", {}, "visual"));
};
const words = (s: f.Format4Session, id: string, cell: f.Format4Field) => f.runs(s, id, cell).map(run => String(run.insert)).join("");
const marked = (s: f.Format4Session, id: string, cell: f.Format4Field, key: string) =>
  f.runs(s, id, cell).filter(run => run.attributes?.[key] === true).map(run => String(run.insert)).join("");

const JOINS = [
  { name: "Narration, neighbours stored together", state: base(["red lamp", "blue door"], false), upper: "A", lower: "B", cell: "narration", kept: true },
  { name: "Narration, a beat added on its own", state: base(["red lamp", "blue door"], true), upper: "A", lower: "B", cell: "narration", kept: false },
  { name: "Narration, a beat that was moved", state: base(["red lamp", "green hat", "blue door"], false, s => { assert(f.moveBlocks(s, ["C"], "B")); }),
    upper: "A", lower: "C", cell: "narration", kept: false },
  { name: "Narration, the edge of a 60-beat block", state: base([...Array.from({ length: 60 }, () => "red lamp"), "blue door"], false),
    upper: UPPER, lower: LOWER, cell: "narration", kept: false },
  { name: "Visual", state: base(["red lamp", "white wall"], false, visuals), upper: "A", lower: "B", cell: "visual", kept: false }
] as const;

for (const { name, state, upper, lower, cell, kept } of JOINS) for (const [mark, key] of [["comment", "c:late"], ["tag", TAG]] as const) {
  test(`a ${mark} still on its way when its beat is joined is ${kept ? "kept" : "lost, and no words are"}: ${name}`, () => {
    for (const client of [1, 2]) {
      const [ann, ben] = pair(state, client);
      try {
        assert(f.formatRange(ben, lower, 0, 4, { [key]: true }, cell));
        assert(f.joinBeats(ann, upper, lower, " "));
        sync(ann, ben);
        assert.equal(marked(ann, upper, cell, key).trim(), kept ? "blue" : "");
        assert.match(words(ann, upper, cell), /blue door$/);
        assert.equal(ann.undo().kind, "written");
        sync(ann, ben);
        assert.equal(marked(ann, lower, cell, key), kept ? "blue" : "");
        assert.equal(words(ann, lower, cell), "blue door");
      } finally { ann.doc.destroy(); ben.doc.destroy(); }
    }
  });
}

test("a mark on a word its writer undoes and redoes is lost, as in plain Yjs, unless it covers a neighbouring word", () => {
  for (const [from, kept] of [[4, false], [0, true]] as const) {
    const ann = new Y.Doc({ gc: false }), ben = new Y.Doc({ gc: false });
    const meet = () => { Y.applyUpdate(ben, Y.encodeStateAsUpdate(ann), "peer"); Y.applyUpdate(ann, Y.encodeStateAsUpdate(ben), "peer"); };
    try {
      ann.getText("words").insert(0, "red ");
      const undo = new Y.UndoManager(ann.getText("words"));
      ann.getText("words").insert(4, "lamp");
      meet();
      ben.getText("words").format(from, 8 - from, { "c:late": true });
      meet();
      undo.undo();
      meet();
      undo.redo();
      meet();
      assert.equal(ann.getText("words").toString(), "red lamp");
      assert.deepEqual(ann.getText("words").toDelta(), ben.getText("words").toDelta());
      const last = (ann.getText("words").toDelta() as { attributes?: Record<string, unknown> }[]).at(-1);
      assert.equal(last?.attributes?.["c:late"] === true, kept);
    } finally { ann.destroy(); ben.destroy(); }
  }
});
