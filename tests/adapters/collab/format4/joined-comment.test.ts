import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import { dom } from "../../../../src/test/_dom.mjs";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { cells } from "../native/helpers.ts";
import { anchor, open, receive, written } from "../native/restore-harness.ts";
import type { RestoreTestSession as Session } from "../native/restore-harness.ts";

after(() => { dom.window.close(); });

const START = documentToFormat4(migrateRows({
  schema: 5, title: "Script", docId: "joined-comment",
  rows: ["A", "B", "C"].map(id => ({ id, audioText: id + " red lamp", visualText: id + " blue door" }))
}), cells);

type Meet = () => void;
function everyOrder(t: TestContext, run: (ann: Session, ben: Session, meet: Meet) => void) {
  for (const [annId, benId] of [[2001, 3001], [3001, 2001]] as const) for (const annFirst of [true, false]) {
    const ann = open(START, annId), ben = open(START, benId);
    t.after(() => { ann.close(); ben.close(); });
    run(ann, ben, () => {
      const [first, second] = annFirst ? [ann, ben] : [ben, ann];
      receive(second, first.encodeState());
      receive(first, second.encodeState());
      receive(second, first.encodeState());
      assert.deepEqual(ann.document(), ben.document());
      const fresh = open(ann.encodeState(), 9001);
      try { assert.deepEqual(fresh.document(), ann.document()); } finally { fresh.close(); }
    });
  }
}

const CELLS = [["narration", "audioText", "red"], ["visual", "visualText", "blue"]] as const;
type Cell = (typeof CELLS)[number];
function comment(session: Session, [cell, field, quotedText]: Cell, beat = "B") {
  const range = anchor(session, 2, 2 + quotedText.length, beat, cell);
  written(session.commands.createComment({ author: "Ben", body: "Note", createdAt: "2026-12-30T10:00:00.000Z", field, rowId: beat, anchorId: "mark",
    quotedText, range }));
  assert.equal(marked(session), true);
}
const join = (session: Session, lower: string, upper: string) => { written(session.commands.joinRow(lower, upper, " ")); };
const place = (session: Session) => session.document().comments[0]?.rowId;
const marked = (session: Session) => session.document().rows.some(row => (String(row.audioText) + String(row.visualText)).includes('data-cmt="'));

for (const cell of CELLS) test("a comment that reaches a beat after its join belongs to the beat that has the words: " + cell[0], t => {
  everyOrder(t, (ann, ben, meet) => {
    comment(ben, cell);
    join(ann, "B", "A");
    meet();
    assert.equal(place(ann), "A");
    if (marked(ann)) {
      const row = ann.document().rows[0], words = String(cell[0] === "narration" ? row?.audioText : row?.visualText);
      const from = words.replace(/<[^>]*>/g, "").lastIndexOf(cell[2]);
      const range = anchor(ann, from, from + cell[2].length, "A", cell[0]);
      written(ann.commands.replaceText(range, []));
      meet();
      assert.equal(marked(ann), false);
      assert.equal(place(ann), "A");
    }
    join(ben, "C", "A");
    meet();
    assert.equal(place(ann), "A");
  });
});

test("a comment follows two joins, and its beat again after both are undone", t => {
  everyOrder(t, (ann, ben, meet) => {
    comment(ben, CELLS[1], "C");
    join(ann, "C", "B");
    join(ann, "B", "A");
    meet();
    assert.equal(place(ann), "A");
    written(ann.commands.undo());
    meet();
    assert.equal(place(ann), "B");
    written(ann.commands.undo());
    meet();
    assert.equal(place(ann), "C");
  });
});

test("a comment stays with a beat that was deleted, or joined into one that was deleted later", t => {
  everyOrder(t, (ann, ben, meet) => {
    comment(ben, CELLS[1]);
    written(ann.commands.removeRows(["B"]));
    meet();
    assert.equal(place(ann), "B");
    assert.equal(ann.document().rows.some(row => row.id === "B"), false);
  });
  everyOrder(t, (ann, ben, meet) => {
    comment(ben, CELLS[1]);
    join(ann, "B", "A");
    written(ann.commands.removeRows(["A"]));
    meet();
    assert.equal(ann.document().rows.some(row => row.id === place(ann)), false);
  });
});
