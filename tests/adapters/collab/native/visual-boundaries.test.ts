import assert from "node:assert/strict";
import { test } from "node:test";
import { sharedState } from "./helpers.ts";
import { noticeCopy, noticeDeliver, noticeRange } from "./notice-harness.ts";
import { structureScript } from "./structure-harness.ts";

type Copy = ReturnType<typeof noticeCopy>;

function seed(visual = "Look at the lamp", second = "", third = "") {
  return sharedState(structureScript({ A: "One", B: "Two", C: "Three" }, { A: visual, B: second, C: third }));
}

const text = (writer: Copy) => writer.document().rows.map(row => row.visualText);

function split(writer: Copy, at: number, id = "A", end = at) {
  const row = writer.readRow(id);
  assert.ok(row);
  const result = writer.commands.splitVisual(id, row.visualText, at, end);
  assert.equal(result.kind, "written");
  return result.created;
}

function sync(first: Copy, second: Copy) {
  noticeDeliver(first, second);
  noticeDeliver(second, first);
  assert.deepEqual(second.document(), first.document());
}

function reopens(writer: Copy) {
  const reopened = noticeCopy(writer.encodeState(), 7);
  try { assert.deepEqual(reopened.document(), writer.document()); }
  finally { reopened.close(); }
}

for (const [a, b] of [[2, 3], [3, 2]] as const) {
  for (const second of [5, 8]) {
    test(`two offline Visual cuts lose no word and settle the same on both copies (${a}, ${b} at ${second})`, t => {
      const bytes = seed(), left = noticeCopy(bytes, a), right = noticeCopy(bytes, b);
      t.after(left.close);
      t.after(right.close);
      split(left, 5);
      split(right, second);
      sync(left, right);
      const shown = text(left).join("");
      for (const word of ["Look ", "at ", "the ", "lamp"]) assert.ok(shown.includes(word), shown);
      reopens(left);
    });
  }

  test(`a letter typed offline in the half a Visual cut moves is kept, through Undo and Redo (${a}, ${b})`, t => {
    const bytes = seed(), writer = noticeCopy(bytes, a), peer = noticeCopy(bytes, b);
    t.after(writer.close);
    t.after(peer.close);
    split(writer, 5);
    assert.equal(peer.commands.typeText(noticeRange(peer, "A", "visual", 9), "X", {}).kind, "written");
    sync(peer, writer);
    const letters = () => text(writer).join("").split("").sort().join("");
    const expected = "Look at the lampX".split("").sort().join("");
    assert.equal(letters(), expected);
    assert.equal(writer.commands.undo().kind, "written");
    sync(writer, peer);
    assert.equal(letters(), expected);
    assert.equal(writer.commands.redo().kind, "written");
    sync(writer, peer);
    assert.equal(peer.commands.undo().kind, "written");
    sync(peer, writer);
    assert.deepEqual(text(writer), ["Look ", "at the lamp", "", ""]);
  });
}

test("splitting rejoined sections keeps the new suffix together across three source fields", t => {
  const writer = noticeCopy(seed("Wide", "shot", "now"), 2);
  t.after(writer.close);
  assert.equal(writer.commands.joinRow("C", "B", " ").kind, "written");
  assert.equal(writer.commands.joinRow("B", "A", " ").kind, "written");
  const child = split(writer, 2);
  assert.equal(writer.commands.joinRow(child, "A", " ").kind, "written");
  assert.deepEqual(text(writer), ["Wi<br>de<br>shot<br>now"]);
  split(writer, 1);
  assert.deepEqual(text(writer), ["W", "i<br>de<br>shot<br>now"]);
  reopens(writer);
  assert.equal(writer.commands.undo().kind, "written");
  assert.deepEqual(text(writer), ["Wi<br>de<br>shot<br>now"]);
});

test("a split child remains editable after moving it and removing the original beat", t => {
  const writer = noticeCopy(seed(), 2);
  t.after(writer.close);
  const child = split(writer, 5);
  assert.equal(writer.commands.moveBlocks([{ kind: "beat", id: child }], { kind: "beat", id: "C" }).kind, "written");
  assert.equal(writer.commands.removeRows(["A"]).kind, "written");
  assert.equal(writer.commands.typeText(noticeRange(writer, child, "visual", 7), "red ", {}).kind, "written");
  assert.deepEqual(text(writer), ["", "at the red lamp", ""]);
  reopens(writer);
  const saved = writer.historyOutline().flatMap(item => "beat" in item && item.beat.id === child ? [item.beat] : [])[0];
  assert.ok(saved);
  const result = writer.commands.putBack(saved);
  assert.equal(result.kind, "written");
  assert.equal(writer.readRow(result.created)?.visualText, "at the red lamp");
});

test("closing and renaming a shot in a Visual section leaves the neighboring section untouched", t => {
  const writer = noticeCopy(seed("Keep "), 2);
  t.after(writer.close);
  assert.equal(writer.commands.typeText(noticeRange(writer, "A", "visual", 5), "B-roll: Desk", {}).kind, "written");
  const child = split(writer, 5);
  assert.equal(writer.commands.closeBroll(child).kind, "written");
  const id = writer.document().brollShots[0]?.id;
  assert.ok(id);
  assert.equal(writer.commands.changeRegistry({ kind: "renameScriptShot", id, rowId: child, previous: "Desk", name: "Lamp" }).kind, "written");
  assert.equal(text(writer)[0], "Keep ");
  assert.match(text(writer)[1] ?? "", /broll-key.*Lamp$/);
  reopens(writer);
  assert.equal(writer.commands.undo().kind, "written");
  assert.match(text(writer)[1] ?? "", /Desk$/);
});
