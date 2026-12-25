import assert from "node:assert/strict";
import { test } from "node:test";
import * as f from "../../../../src/adapters/collab/format4/index.ts";
import { assignVisual, pair, seed, sync } from "./fixtures.ts";

for (const client of [1, 2]) {
  for (const moved of [false, true]) {
    for (const action of ["undo", "beat", "heading X", "heading Y", "move", "prefix"]) {
      test(`concurrent splits followed by ${action}, moved ${moved}, client ${client}`, () => {
        const [a, b] = pair(moved ? seed() : seed(["defghi"]), client);
        try {
          const parent = moved ? "B" : "A";
          if (moved) {
            assert(f.moveBlocks(a, ["B"], "A"));
            sync(a, b);
          }
          assert(f.splitBeat(a, parent, 4, "Y"));
          assert(f.splitBeat(b, parent, 1, "X"));
          const expected = [parent + ":d", "X:efg", "Y:hi"];
          if (moved) expected.push("A:abc");
          function check() {
            sync(a, b);
            assert.deepEqual(f.readRows(a).map(r => r.id + ":" + (r.kind === "beat" ? r.audioText : r.name)), expected);
          }
          check();
          if (action === "undo") {
            assert(f.splitBeat(a, "Y", 1, "Z"));
            assert.equal(a.undo().kind, "written");
          } else if (action === "beat") {
            assert(f.createBeat(a, "Z", "X"));
            expected.splice(1, 0, "Z:");
          } else if (action === "move") {
            assert(f.moveBlocks(a, ["X"], null));
            expected.splice(1, 1);
            expected.push("X:efg");
          } else if (action === "prefix") {
            assert(assignVisual(a, "Y", 0, 1, "shot", () => "Z"));
            expected.splice(2, 1, "Z:h", "Y:i");
          } else {
            const before = action.endsWith("X") ? "X" : "Y";
            assert(f.createHeading(a, "H", "Scene", before));
            expected.splice(before === "X" ? 1 : 2, 0, "H:Scene");
          }
          check();
        } finally { a.doc.destroy(); b.doc.destroy(); }
      });
    }
  }

  test(`rolling after concurrent cuts keeps the entire strand in order, client ${client}`, () => {
    const [a, b] = pair(seed([...Array<string>(57).fill("a"), "defghi"]), client);
    try {
      const last = String.fromCharCode(65 + 57);
      assert(f.splitBeat(a, last, 4, "later"));
      assert(f.splitBeat(b, last, 1, "early"));
      sync(a, b);
      assert(f.splitBeat(a, "later", 2, "roll"));
      assert.equal(a.roots.narration.size, 2);
      assert.deepEqual(sync(a, b).slice(-4).map(r => [r.id, r.audioText]),
        [[last, "d"], ["early", "efg"], ["later", "hi"], ["roll", ""]]);
    } finally { a.doc.destroy(); b.doc.destroy(); }
  });
  test(`unsynced heading, beat, removed heading and concurrent split keep narration order, client ${client}`, () => {
    const names = (s: f.Format4Session) =>
      f.readRows(s).map((r) => r.id + ":" + (r.kind === "beat" ? r.audioText : r.name));
    for (const kind of ["heading", "removed-heading", "beat"] as const) {
      const [a, b] = pair(seed(["defghi"]), client);
      try {
        assert(f.splitBeat(a, "A", 4, "Y"));
        assert(f.splitBeat(b, "A", 1, "X"));
        if (kind === "beat") {
          assert(f.createBeat(a, "N", null));
          assert(f.insertText(a, "N", 0, "new"));
        } else {
          assert(f.createHeading(a, "H", "Scene", null));
          if (kind === "removed-heading") assert(f.removeHeading(a, "H"));
        }
        sync(a, b);
        const expected = ["A:d", "X:efg", "Y:hi"];
        if (kind === "heading") expected.push("H:Scene");
        if (kind === "beat") expected.push("N:new");
        assert.deepEqual(names(a), expected);
      } finally { a.doc.destroy(); b.doc.destroy(); }
    }
    const [a, b] = pair(seed(["defghi"]), client);
    try {
      assert(f.splitBeat(a, "A", 4, "Y"));
      assert(f.splitBeat(b, "A", 1, "X"));
      sync(a, b);
      assert(f.createHeading(a, "H", "Scene", "Y"));
      assert(f.splitBeat(b, "A", 0, "Z"));
      sync(a, b);
      assert.deepEqual(
        f.readRows(a).filter((r) => r.kind === "beat").map((r) => r.audioText),
        ["", "d", "efg", "hi"],
      );
      assert.deepEqual(names(a), ["A:", "Z:d", "X:efg", "H:Scene", "Y:hi"]);
    } finally { a.doc.destroy(); b.doc.destroy(); }
  });
}

test("live Format 4 sessions retain deleted items", () => {
  const s = f.createFormat4Session();
  try { assert.equal(s.doc.gc, false); } finally { s.doc.destroy(); }
});
