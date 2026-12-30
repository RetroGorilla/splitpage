import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { nativeJoinOf } from "../../../../src/adapters/collab/native/join-separators.ts";
import { decodeNativePendingEdits, encodeNativePendingEdits } from "../../../../src/adapters/collab/native/pending-edits.ts";
import { declareNativeRoots } from "../../../../src/adapters/collab/native/roots.ts";
import { compoundSeed } from "./compound-harness.ts";
import { convertedScript } from "./helpers.ts";
import { noticeCopy, noticeDeliver, noticeRange } from "./notice-harness.ts";
import { structureScript } from "./structure-harness.ts";

const seed = compoundSeed({ A: "abcd", B: "efgh" }, { A: "wide", B: "detail" });
const oldSeed = Y.encodeStateAsUpdate(convertedScript(structureScript({ A: "abcd", B: "efgh" }, { A: "wide", B: "detail" })).doc);
const hits = [
  { row: "A", cell: "narration", start: 4, end: 5, projected: true },
  { row: "A", cell: "visual", start: 4, end: 5, projected: true }
] as const;

type Replica = ReturnType<typeof noticeCopy>;
const text = (copy: Replica) => copy.document().rows.map(row => [row.id, row.audioText, row.visualText]);
const record = (copy: Replica) => {
  const lower = declareNativeRoots(copy.ydoc).beats.get("B");
  assert.ok(lower);
  return lower;
};

for (const cell of ["narration", "visual"] as const) for (const reverse of [true, false]) {
  test("opposite deletions on each side of a join keep one separator through Undo " + cell + " " + reverse, t => {
    const original = noticeCopy(seed, 2);
    t.after(original.close);
    assert.equal(original.commands.joinRow("B", "A", " / ").kind, "written");
    const a = noticeCopy(original.encodeState(), 3), b = noticeCopy(original.encodeState(), 4);
    t.after(a.close);
    t.after(b.close);
    const [first, second] = reverse ? [b, a] : [a, b];
    const visual = cell === "visual", left = visual ? "wide" : "abcd", right = visual ? "detail" : "efgh";
    const glue = visual ? "<br>" : " / ", shift = visual ? 1 : 3;
    const check = (expected: string) => {
      noticeDeliver(first, second);
      noticeDeliver(second, first);
      const reopened = noticeCopy(a.encodeState(), 5);
      t.after(reopened.close);
      for (const copy of [a, b, reopened]) {
        assert.deepEqual(text(copy), [["A", visual ? "abcd / efgh" : expected, visual ? expected : "wide<br>detail"]]);
      }
    };
    assert.equal(a.commands.deleteText(noticeRange(a, "A", cell, 0, left.length)).kind, "written");
    assert.equal(b.commands.deleteText(noticeRange(b, "A", cell, left.length + shift, left.length + shift + right.length)).kind, "written");
    check(glue);
    assert.equal(first.commands.undo().kind, "written");
    check(reverse ? glue + right : left + glue);
    assert.equal(second.commands.undo().kind, "written");
    check(left + glue + right);
    assert.equal(second.commands.redo().kind, "written");
    check(reverse ? glue + right : left + glue);
    assert.equal(first.commands.redo().kind, "written");
    check(glue);
  });
}

for (const cell of ["narration", "visual"] as const) for (const beat of ["A", "B"] as const) for (const reverse of [true, false]) {
  test("concurrent partial deletions keep the separator when their side empties " + JSON.stringify({ cell, beat, reverse }), t => {
    const original = noticeCopy(seed, 2);
    t.after(original.close);
    assert.equal(original.commands.joinRow("B", "A", " / ").kind, "written");
    const a = noticeCopy(original.encodeState(), 3), b = noticeCopy(original.encodeState(), 4);
    t.after(a.close);
    t.after(b.close);
    const [first, second] = reverse ? [b, a] : [a, b];
    const visual = cell === "visual", left = visual ? "wide" : "abcd", right = visual ? "detail" : "efgh";
    const glue = visual ? "<br>" : " / ", word = beat === "A" ? left : right;
    const start = beat === "A" ? 0 : left.length + (visual ? 1 : 3);
    const check = (remaining: string) => {
      noticeDeliver(first, second);
      noticeDeliver(second, first);
      const expected = beat === "A" ? remaining + glue + right : left + glue + remaining;
      const reopened = noticeCopy(a.encodeState(), 5);
      t.after(reopened.close);
      for (const copy of [a, b, reopened]) {
        assert.deepEqual(text(copy), [["A", visual ? "abcd / efgh" : expected, visual ? expected : "wide<br>detail"]]);
      }
    };
    assert.equal(a.commands.deleteText(noticeRange(a, "A", cell, start, start + 2)).kind, "written");
    assert.equal(b.commands.deleteText(noticeRange(b, "A", cell, start + 2, start + word.length)).kind, "written");
    check("");
    assert.equal(first.commands.undo().kind, "written");
    check(reverse ? word.slice(2) : word.slice(0, 2));
    assert.equal(first.commands.redo().kind, "written");
    check("");
  });
}

test("joining a row whose head beat is empty puts the glue before the first member with text, on both copies and through undo and redo", t => {
  const start = compoundSeed({ A: "abcd", B: "", C: "efgh" }, { A: "wide", B: "mid", C: "detail" });
  const writer = noticeCopy(start, 2), peer = noticeCopy(start, 3);
  t.after(writer.close);
  t.after(peer.close);
  const words = (copy: Replica) => copy.document().rows.map(row => [row.id, row.audioText]);
  assert.equal(writer.commands.joinRow("C", "B", "").kind, "written");
  assert.equal(writer.commands.joinRow("B", "A", " ").kind, "written");
  noticeDeliver(writer, peer);
  assert.deepEqual(words(writer), [["A", "abcd efgh"]]);
  assert.deepEqual(text(peer), text(writer));
  assert.equal(writer.commands.undo().kind, "written");
  assert.deepEqual(words(writer), [["A", "abcd"], ["B", "efgh"]]);
  assert.equal(writer.commands.redo().kind, "written");
  noticeDeliver(writer, peer);
  assert.deepEqual(words(writer), [["A", "abcd efgh"]]);
  assert.deepEqual(text(peer), text(writer));
});

test("a restored legacy join accepts edits to both separators in one transaction and reloads with undo and redo retained locally", t => {
  const old = noticeCopy(oldSeed, 2);
  t.after(old.close);
  record(old).set("joined", { into: "A", glue: " " });
  const writer = noticeCopy(old.encodeState(), 3, true), peer = noticeCopy(old.encodeState(), 4);
  t.after(writer.close);
  t.after(peer.close);
  const before = [["A", "abcd efgh", "wide<br>detail"]];
  const after = [["A", "abcdXefgh", "wideXdetail"]];
  assert.deepEqual(text(writer), before);
  const capture = writer.captureJoinedRange("A", false, 4, 5);
  assert.ok(capture);
  assert.deepEqual(capture.locate(), { start: 4, end: 5 });
  let transactions = 0;
  writer.ydoc.on("afterTransaction", () => { transactions++; });
  const step = writer.commands.replaceAll.withSelection(capture.before, hits, "X");
  assert.equal(step.result.kind, "written");
  assert.equal(transactions, 1);
  step.recordAfter(noticeRange(writer, "A", "narration", 5));
  assert.deepEqual(text(writer), after);
  assert.deepEqual(nativeJoinOf(record(writer)), { into: "A", glue: " " });
  noticeDeliver(writer, peer);
  assert.deepEqual(text(peer), after);
  const journal = writer.pendingEdits?.data();
  assert.ok(journal?.entries.length);
  assert.deepEqual(decodeNativePendingEdits(encodeNativePendingEdits(journal)), journal);
  const reopened = noticeCopy(writer.encodeState(), 5, journal);
  t.after(reopened.close);
  assert.deepEqual(text(reopened), after);
  const undo = writer.commands.undo();
  assert.equal(undo.kind, "written");
  assert.deepEqual(undo.selection, {
    anchor: { target: { beat: "A", cell: "narration" }, offset: 4 },
    head: { target: { beat: "B", cell: "narration" }, offset: 0 }
  });
  assert.deepEqual(text(writer), before);
  assert.equal(writer.commands.undo().kind, "unchanged");
  noticeDeliver(writer, peer);
  assert.deepEqual(text(peer), before);
  assert.equal(writer.commands.redo().kind, "written");
  noticeDeliver(writer, peer);
  assert.deepEqual(text(peer), after);
});

test("replacing part of an older multi-character separator keeps its surrounding text and restores the selected offsets", t => {
  const old = noticeCopy(oldSeed, 2);
  t.after(old.close);
  record(old).set("joined", { into: "A", glue: " / " });
  const writer = noticeCopy(old.encodeState(), 3);
  t.after(writer.close);
  const capture = writer.captureJoinedRange("A", false, 5, 6);
  assert.ok(capture);
  assert.deepEqual(capture.locate(), { start: 5, end: 6 });
  assert.equal(writer.commands.replaceAll.withSelection(capture.before, [{ ...hits[0], start: 5, end: 6 }], "X").result.kind, "written");
  assert.deepEqual(text(writer), [["A", "abcd X efgh", "wide<br>detail"]]);
  const undo = writer.commands.undo();
  assert.equal(undo.kind, "written");
  assert.deepEqual(text(writer), [["A", "abcd / efgh", "wide<br>detail"]]);
  assert.deepEqual([undo.selection?.anchor.separator, undo.selection?.head.separator], [{ row: "A", offset: 5 }, { row: "A", offset: 6 }]);
});
