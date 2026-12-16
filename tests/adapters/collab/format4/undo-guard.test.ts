import assert from "node:assert/strict";
import { test } from "node:test";

import * as f from "../../../../src/adapters/collab/format4/index.ts";
import { beats, seed, pair, sync } from "./fixtures.ts";

test("typing groups indefinitely and history crosses a peer-deleted item without a clear", () => {
  const [a, b] = pair();
  assert.equal(a.undoManager.captureTimeout, Infinity);
  assert(f.splitBeat(a, "A", 1, "T"));
  assert(f.insertText(a, "T", 0, "x"));
  assert(f.insertText(a, "T", 1, "y"));
  assert.equal(a.undoManager.undoStack.length, 2);
  sync(a, b);
  assert(f.deleteText(b, "T", 0, 2));
  sync(a, b);
  let clears = 0;
  a.undoManager.on("stack-cleared", () => clears++);
  assert.equal(a.undo().kind, "written");
  assert.deepEqual(
    sync(a, b).map((r) => r.audioText),
    ["abc", "defghi"],
  );
  assert.equal(a.undo().kind, "unchanged");
  assert.equal(a.redo().kind, "written");
  assert.equal(clears, 0);
});
for (const apart of [true, false]) {
  test("guard only covers copied ranges, separate strands " + apart, () => {
    const [a, b] = pair(seed(["abc", "defghi"], apart));
    assert(f.insertText(a, "A", 0, "old", {}, "visual"));
    assert(f.insertText(a, "B", 0, "shot", {}, "visual"));
    sync(a, b);
    assert(f.joinBeats(a, "A", "B", " "));
    sync(a, b);
    assert(f.insertText(b, "A", apart ? 1 : 5, "!"));
    assert(f.insertText(b, "A", 1, "?", {}, "visual"));
    sync(a, b);
    assert.equal(a.undo().kind, "written");
    assert.deepEqual(
      sync(a, b).map((r) => [r.audioText, r.visualText]),
      [
        [apart ? "a!bc" : "abc", "o?ld"],
        [apart ? "defghi" : "d!efghi", "shot"],
      ],
    );
    assert.equal(a.redo().kind, "written");
    assert.deepEqual(
      sync(a, b).map((r) => [r.audioText, r.visualText]),
      [[apart ? "a!bc defghi" : "abc d!efghi", "o?ld\nshot"]],
    );
  });
}
for (const change of ["insert", "format", "replace", "redo"]) {
  test("guard rejects peer " + change + " in copied text even below empty history", () => {
    const [a, b] = pair(seed(["abc", "def"], true));
    assert(f.joinBeats(a, "A", "B"));
    sync(a, b);
    if (change === "redo") {
      assert.equal(a.undo().kind, "written");
      sync(a, b);
      assert(f.insertText(b, "B", 1, "!"));
    } else {
      assert(f.insertText(a, "A", 0, "x"));
      sync(a, b);
      assert(f.deleteText(b, "A", 0, 1));
      if (change === "format") assert(f.formatRange(b, "A", 4, 1, { b: true }));
      else {
        if (change === "replace") assert(f.deleteText(b, "A", 4, 1));
        assert(f.insertText(b, "A", 4, change === "replace" ? "e" : "!"));
      }
    }
    sync(a, b);
    const before = beats(a);
    assert.deepEqual(change === "redo" ? a.redo() : a.undo(), { kind: "skipped", reason: "peer-modified" });
    assert.deepEqual(beats(a), before);
  });
}

test("history listeners see the remaining Undo and Redo entries during a pop", () => {
  const [a] = pair();
  assert(f.splitBeat(a, "A", 1, "T"));
  assert(f.insertText(a, "T", 0, "x"));
  const seen: boolean[][] = [];
  const u = a.undoManager;
  u.on("stack-item-popped", () => seen.push([u.canUndo(), u.canRedo()]));
  for (const action of [a.undo, a.undo, a.redo, a.redo]) assert.equal(action().kind, "written");
  assert.deepEqual(seen, [[true, true], [false, true], [true, true], [true, false]]);
});

test("explicit word boundaries and structural commands separate typing groups", () => {
  const [s] = pair(seed([""]));
  assert(f.insertText(s, "A", 0, "one "));
  s.stopCapturing();
  assert(f.insertText(s, "A", 4, "t"));
  assert(f.insertText(s, "A", 5, "wo"));
  assert(f.splitBeat(s, "A", 7, "B"));
  assert(f.insertText(s, "B", 0, "three"));
  for (const expected of [["one two", ""], ["one two"], ["one "], [""]]) {
    assert.equal(s.undo().kind, "written");
    assert.deepEqual(beats(s).map(row => row.audioText), expected);
  }
});

test("independent copy joins and dual Undo keep both restored copies", () => {
  const [a, b] = pair(seed(["abc", "def"], true));
  for (const s of [a, b]) assert(f.joinBeats(s, "A", "B"));
  assert.deepEqual(sync(a, b).map(row => row.audioText), ["abcdefdef"]);
  for (const s of [a, b]) assert.equal(s.undo().kind, "written");
  assert.deepEqual(sync(a, b).map(row => row.audioText), ["abc", "defdef"]);
});

test("a skipped join leaves the older word available to the next Undo", () => {
  const [a, b] = pair(seed(["abc", "def"], true));
  assert(f.insertText(a, "A", 0, "old "));
  assert(f.joinBeats(a, "A", "B"));
  sync(a, b);
  assert(f.insertText(b, "A", 8, "!"));
  sync(a, b);
  assert.equal(a.undo().kind, "skipped");
  assert.equal(beats(a)[0]?.audioText, "old abcd!ef");
  assert.equal(a.undo().kind, "written");
  assert.equal(sync(a, b)[0]?.audioText, "abcd!ef");
});
