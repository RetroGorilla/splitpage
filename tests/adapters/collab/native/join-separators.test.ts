import assert from "node:assert/strict";
import { test } from "node:test";
import { nativeJoinOf } from "../../../../src/adapters/collab/native/join-separators.ts";
import { declareNativeRoots } from "../../../../src/adapters/collab/native/roots.ts";
import { decodeNativePendingEdits, encodeNativePendingEdits } from "../../../../src/adapters/collab/native/pending-edits.ts";
import { compoundSeed } from "./compound-harness.ts";
import { noticeCopy, noticeDeliver, noticeRange } from "./notice-harness.ts";

const seed = compoundSeed({ A: "abcd", B: "efgh" }, { A: "wide", B: "detail" });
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
  test("opposite whole-member deletions share one retained separator through Undo " + cell + " " + reverse, t => {
    const original = noticeCopy(seed, 2);
    t.after(original.close);
    assert.equal(original.commands.joinRow("B", "A", " / ").kind, "written");
    const a = noticeCopy(original.encodeState(), 3), b = noticeCopy(original.encodeState(), 4);
    t.after(a.close);
    t.after(b.close);
    const [first, second] = reverse ? [b, a] : [a, b];
    const visual = cell === "visual", left = visual ? "wide" : "abcd", right = visual ? "detail" : "efgh";
    const glue = visual ? "<br>" : " / ";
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
    assert.equal(b.commands.deleteText(noticeRange(b, "B", cell, 0, right.length)).kind, "written");
    check(glue);
    assert.equal(first.commands.undo().kind, "written");
    check(reverse ? glue + right : left + glue);
    assert.equal(second.commands.undo().kind, "written");
    check(left + glue + right);
    assert.equal(second.commands.redo().kind, "written");
    check(reverse ? glue + right : left + glue);
    assert.equal(first.commands.redo().kind, "written");
    check(glue);
    assert.equal(first.commands.unjoinRow("B").kind, "written");
    noticeDeliver(first, second);
    for (const copy of [a, b]) assert.deepEqual(text(copy), visual
      ? [["A", "abcd", ""], ["B", "efgh", ""]]
      : [["A", "", "wide"], ["B", "", "detail"]]);
  });
}

for (const cell of ["narration", "visual"] as const) for (const beat of ["A", "B"] as const) for (const reverse of [true, false]) {
  test("concurrent partial deletions keep the separator when their member empties " + JSON.stringify({ cell, beat, reverse }), t => {
    const original = noticeCopy(seed, 2);
    t.after(original.close);
    assert.equal(original.commands.joinRow("B", "A", " / ").kind, "written");
    const a = noticeCopy(original.encodeState(), 3), b = noticeCopy(original.encodeState(), 4);
    t.after(a.close);
    t.after(b.close);
    const [first, second] = reverse ? [b, a] : [a, b];
    const visual = cell === "visual", left = visual ? "wide" : "abcd", right = visual ? "detail" : "efgh";
    const glue = visual ? "<br>" : " / ", word = beat === "A" ? left : right;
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
    assert.equal(a.commands.deleteText(noticeRange(a, beat, cell, 0, 2)).kind, "written");
    assert.equal(b.commands.deleteText(noticeRange(b, beat, cell, 2, word.length)).kind, "written");
    check("");
    assert.equal(first.commands.undo().kind, "written");
    check(reverse ? word.slice(2) : word.slice(0, 2));
    assert.equal(first.commands.redo().kind, "written");
    check("");
  });
}

test("deleting recovered words beside an empty original span keeps the next joined separator", t => {
  const state = compoundSeed({ A: "abc", B: "", C: "def" });
  const writer = noticeCopy(state, 2), peer = noticeCopy(state, 3);
  t.after(writer.close);
  t.after(peer.close);
  assert.equal(writer.commands.removeRows(["A"]).kind, "written");
  assert.equal(peer.commands.typeText(noticeRange(peer, "A", "narration", 1), "X", {}).kind, "written");
  noticeDeliver(peer, writer);
  noticeDeliver(writer, peer);
  assert.equal(writer.commands.joinRow("C", "B", " / ").kind, "written");
  const check = (expected: string) => {
    noticeDeliver(writer, peer);
    const reopened = noticeCopy(writer.encodeState(), 4);
    t.after(reopened.close);
    for (const copy of [writer, peer, reopened]) assert.deepEqual(text(copy), [["B", expected, ""]]);
  };
  check("X / def");
  assert.equal(writer.commands.deleteText(noticeRange(writer, "B", "narration", 0, 1)).kind, "written");
  check(" / def");
  assert.equal(writer.commands.undo().kind, "written");
  check("X / def");
  assert.equal(writer.commands.redo().kind, "written");
  check(" / def");
});

test("a restored legacy join accepts edits to both separators in one transaction and reloads with undo and redo retained locally", t => {
  const old = noticeCopy(seed, 2);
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

for (const reverse of [false, true]) test("separator changes preserve peer typing and concurrent unjoin, then expire on rejoin " + reverse, t => {
  const origin = noticeCopy(seed, 2);
  t.after(origin.close);
  assert.equal(origin.commands.joinRow("B", "A", " ").kind, "written");
  const writer = noticeCopy(origin.encodeState(), 3), peer = noticeCopy(origin.encodeState(), 4);
  t.after(writer.close);
  t.after(peer.close);
  const before = nativeJoinOf(record(writer));
  assert.ok(before?.occurrence);
  assert.equal(writer.commands.replaceAll(hits, "").kind, "written");
  assert.equal(peer.commands.typeText(noticeRange(peer, "B", "visual", 2), "!", {}).kind, "written");
  assert.equal(peer.commands.unjoinRow("B").kind, "written");
  if (reverse) { noticeDeliver(peer, writer); noticeDeliver(writer, peer); }
  else { noticeDeliver(writer, peer); noticeDeliver(peer, writer); }
  const split = [["A", "abcd", "wide"], ["B", "efgh", "de!tail"]];
  assert.deepEqual(text(writer), split);
  assert.deepEqual(text(peer), split);
  assert.equal(record(writer).has("joined"), false);
  assert.equal(peer.commands.joinRow("B", "A", " ").kind, "written");
  noticeDeliver(peer, writer);
  assert.notEqual(nativeJoinOf(record(writer))?.occurrence, before.occurrence);
  const joined = [["A", "abcd efgh", "wide<br>de!tail"]];
  assert.deepEqual(text(writer), joined);
  writer.commands.undo();
  noticeDeliver(writer, peer);
  assert.deepEqual(text(peer), joined);
  writer.commands.redo();
  noticeDeliver(writer, peer);
  assert.deepEqual(text(peer), joined);
});

for (const [oldId, newId] of [[3, 4], [4, 3]] as const) {
  test("separator deletes for an old join and a concurrent rejoin both survive exchange " + oldId, t => {
    const origin = noticeCopy(seed, 2);
    t.after(origin.close);
    assert.equal(origin.commands.joinRow("B", "A", " ").kind, "written");
    const old = noticeCopy(origin.encodeState(), oldId), fresh = noticeCopy(origin.encodeState(), newId);
    t.after(old.close);
    t.after(fresh.close);
    assert.equal(old.commands.replaceAll(hits, "").kind, "written");
    assert.equal(fresh.commands.unjoinRow("B").kind, "written");
    assert.equal(fresh.commands.joinRow("B", "A", " ").kind, "written");
    assert.equal(fresh.commands.replaceAll(hits, "").kind, "written");
    noticeDeliver(old, fresh);
    noticeDeliver(fresh, old);
    const edited = [["A", "abcdefgh", "widedetail"]], unedited = [["A", "abcd efgh", "wide<br>detail"]];
    assert.deepEqual(text(fresh), edited);
    assert.deepEqual(text(old), edited);
    const reopened = noticeCopy(old.encodeState(), 5);
    t.after(reopened.close);
    assert.deepEqual(text(reopened), edited);
    old.commands.undo();
    noticeDeliver(old, fresh);
    assert.deepEqual(text(fresh), edited);
    fresh.commands.undo();
    noticeDeliver(fresh, old);
    assert.deepEqual(text(old), unedited);
    fresh.commands.redo();
    noticeDeliver(fresh, old);
    assert.deepEqual(text(old), edited);
  });
}

test("replacing part of an older multi-character separator keeps its surrounding text and restores the selected offsets", t => {
  const old = noticeCopy(seed, 2);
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

test("the observed separator may be edited without changing either member and undoing an unjoin restores that occurrence", t => {
  const writer = noticeCopy(seed, 2);
  t.after(writer.close);
  assert.equal(writer.commands.joinRow("B", "A", " ").kind, "written");
  const start = nativeJoinOf(record(writer))?.occurrence;
  assert.ok(start);
  assert.equal(writer.commands.replaceAll(hits, "").kind, "written");
  assert.equal(writer.readBeat("A")?.narration[0]?.text, "abcd");
  assert.equal(writer.readBeat("B")?.visual[0]?.text, "detail");
  assert.equal(writer.commands.unjoinRow("B").kind, "written");
  assert.equal(writer.commands.undo().kind, "written");
  assert.equal(nativeJoinOf(record(writer))?.occurrence, start);
  assert.deepEqual(text(writer), [["A", "abcdefgh", "widedetail"]]);
  assert.equal(writer.commands.undo().kind, "written");
  assert.deepEqual(text(writer), [["A", "abcd efgh", "wide<br>detail"]]);
});
