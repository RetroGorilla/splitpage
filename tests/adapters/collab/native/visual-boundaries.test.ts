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

// why: Format 4 copies the words after a cut to the new beat, so two unseen cuts of one Visual show those words twice
for (const [a, b] of [[2, 3], [3, 2]] as const) {
  const byWriter = <T>(left: T, right: T): readonly T[] => a < b ? [left, right] : [right, left];

  for (const [second, lower] of [[5, "at the lamp"], [8, "the lamp"]] as const) {
    test(`two offline Visual cuts each keep their own lower part, including Undo and Redo (${a}, ${b} at ${second})`, t => {
      const bytes = seed(), left = noticeCopy(bytes, a), right = noticeCopy(bytes, b);
      t.after(left.close);
      t.after(right.close);
      const early = split(left, 5), late = split(right, second);
      sync(left, right);
      assert.deepEqual(text(left), ["Look ", ...byWriter("at the lamp", lower), "", ""]);
      assert.deepEqual(left.document().rows.map(row => row.id), ["A", ...byWriter(early, late), "B", "C"]);
      const whole = left.document();
      reopens(left);
      assert.equal(left.commands.undo().kind, "written");
      sync(left, right);
      assert.deepEqual(text(left), ["Look at the lamp", lower, "", ""]);
      assert.equal(right.commands.undo().kind, "written");
      sync(right, left);
      assert.deepEqual(text(right), ["Look at the lamp" + lower, "", ""]);
      assert.equal(right.commands.redo().kind, "written");
      sync(right, left);
      assert.deepEqual(text(right), ["Look at the lamp", lower, "", ""]);
      assert.equal(left.commands.redo().kind, "written");
      sync(left, right);
      assert.deepEqual(left.document(), whole);
    });
  }

  test(`a letter typed offline in the half a Visual cut moves stays in the upper beat until the cut is undone (${a}, ${b})`, t => {
    const bytes = seed(), writer = noticeCopy(bytes, a), peer = noticeCopy(bytes, b);
    t.after(writer.close);
    t.after(peer.close);
    const cursor = peer.presencePoint("A", "visualText", 9, 0);
    assert.ok(cursor);
    const child = split(writer, 5);
    assert.equal(peer.commands.typeText(noticeRange(peer, "A", "visual", 9), "X", {}).kind, "written");
    sync(peer, writer);
    assert.deepEqual(text(writer), ["Look X", "at the lamp", "", ""]);
    assert.equal(peer.presenceOffset(child, "visualText", cursor), null);
    assert.equal(peer.presenceOffset("A", "visualText", cursor), 6);
    assert.equal(writer.commands.undo().kind, "written");
    sync(writer, peer);
    assert.deepEqual(text(peer), ["Look at tXhe lamp", "", ""]);
    assert.equal(writer.commands.redo().kind, "written");
    sync(writer, peer);
    assert.deepEqual(text(peer), ["Look X", "at the lamp", "", ""]);
    assert.equal(peer.commands.undo().kind, "written");
    sync(peer, writer);
    assert.deepEqual(text(writer), ["Look ", "at the lamp", "", ""]);
  });

  test(`consecutive cuts in one copy stay together beside a cut from a peer (${a}, ${b})`, t => {
    const bytes = seed(), writer = noticeCopy(bytes, a), peer = noticeCopy(bytes, b);
    t.after(writer.close);
    t.after(peer.close);
    const child = split(writer, 5);
    split(writer, 3, child);
    split(peer, 12);
    sync(peer, writer);
    assert.deepEqual(text(peer), ["Look ", ...byWriter(["at ", "the lamp"], ["lamp"]).flat(), "", ""]);
    reopens(writer);
  });

  test(`a peer insertion after the moved break stays on the right, and keeps a beat of its own after Undo (${a}, ${b})`, t => {
    const writer = noticeCopy(seed("Wide", "shot"), a);
    t.after(writer.close);
    assert.equal(writer.commands.joinRow("B", "A", " ").kind, "written");
    const child = split(writer, 2);
    const peer = noticeCopy(writer.encodeState(), b);
    t.after(peer.close);
    assert.equal(peer.commands.typeText(noticeRange(peer, child, "visual", 3), "X", {}).kind, "written");
    sync(peer, writer);
    assert.deepEqual(text(writer), ["Wi", "de<br>Xshot", ""]);
    assert.equal(writer.commands.undo().kind, "written");
    sync(writer, peer);
    assert.deepEqual(text(writer), ["Wide<br>shot", "X", ""]);
    assert.equal(writer.commands.redo().kind, "written");
    sync(writer, peer);
    assert.deepEqual(text(writer), ["Wi", "de<br>Xshot", ""]);
  });

  test(`consecutive joined cuts stay together beside an independent cut (${a}, ${b})`, t => {
    const writer = noticeCopy(seed("Wide", "shot"), a);
    t.after(writer.close);
    assert.equal(writer.commands.joinRow("B", "A", " ").kind, "written");
    const peer = noticeCopy(writer.encodeState(), b);
    t.after(peer.close);
    const child = split(writer, 2);
    split(writer, 2, child);
    split(peer, 6);
    sync(peer, writer);
    const cut = ["Wi", ...byWriter(["de", "<br>shot"], ["hot"]).flat(), ""];
    assert.deepEqual(text(writer), cut);
    reopens(peer);
    assert.equal(writer.commands.undo().kind, "written");
    sync(writer, peer);
    assert.deepEqual(text(peer), ["Wi", ...byWriter("de<br>shot", "hot"), ""]);
    assert.equal(writer.commands.redo().kind, "written");
    sync(writer, peer);
    assert.deepEqual(text(writer), cut);
  });

  test(`rejoining a whole Visual after a zero cut keeps each later cut's lower part whole (${a}, ${b})`, t => {
    const seedCopy = noticeCopy(seed("Wide", "shot"), 4);
    t.after(seedCopy.close);
    assert.equal(seedCopy.commands.joinRow("B", "A", " ").kind, "written");
    const child = split(seedCopy, 0);
    assert.equal(seedCopy.commands.joinRow(child, "A", " ").kind, "written");
    assert.deepEqual(text(seedCopy), ["Wide<br>shot", ""]);
    const bytes = seedCopy.encodeState(), left = noticeCopy(bytes, a), right = noticeCopy(bytes, b);
    t.after(left.close);
    t.after(right.close);
    split(left, 2);
    split(right, 1);
    sync(left, right);
    const cut = ["W", ...byWriter("de<br>shot", "ide<br>shot"), ""];
    assert.deepEqual(text(left), cut);
    reopens(right);
    assert.equal(left.commands.undo().kind, "written");
    sync(left, right);
    assert.deepEqual(text(left), ["Wde<br>shot", "ide<br>shot", ""]);
    assert.equal(left.commands.redo().kind, "written");
    sync(left, right);
    assert.deepEqual(text(left), cut);
  });

  test(`two writers cut a joined Visual across three fields (${a}, ${b})`, t => {
    const first = noticeCopy(seed("Wide", "shot", "now"), 4);
    t.after(first.close);
    assert.equal(first.commands.joinRow("C", "B", " ").kind, "written");
    assert.equal(first.commands.joinRow("B", "A", " ").kind, "written");
    const bytes = first.encodeState();
    for (const x of [0, 2, 4, 5, 6, 9, 10, 13]) for (const y of [0, 2, 4, 5, 6, 9, 10, 13]) {
      const left = noticeCopy(bytes, a), right = noticeCopy(bytes, b);
      try {
        split(left, x);
        split(right, y);
        sync(left, right);
        const words = "Wide\nshot\nnow", upper = words.slice(0, Math.min(x, y));
        const html = (value: string) => value.replaceAll("\n", "<br>");
        assert.deepEqual(text(left), [upper, ...byWriter(words.slice(x), words.slice(y))].map(html));
        assert.equal(left.commands.undo().kind, "written");
        sync(left, right);
        assert.deepEqual(text(right), [upper + words.slice(x), words.slice(y)].map(html));
      } finally { left.close(); right.close(); }
    }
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
