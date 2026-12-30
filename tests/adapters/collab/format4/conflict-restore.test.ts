import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { cells, sharedState } from "../native/helpers.ts";
import { written } from "../native/restore-harness.ts";
import { openLive } from "./fixtures.ts";

after(() => { dom.window.close(); });

const AT = "2026-12-11T10:00:00.000Z", STAMP = { by: "Alice", at: AT };
const card = (id: string, rowId: string, field: string) => ({ id, rowId, field, anchorId: null, quotedText: "", author: "Ann", body: "Mine",
  resolved: false, createdAt: AT, updatedAt: AT, kind: "conflict", replies: [] });
const mine = { kind: "text", runs: cells("Mine <strong>own</strong>") } as const;

function copies() {
  const state = sharedState(migrateRows({
    schema: 2, title: "Joined", docId: "joined", rev: 0,
    rows: [{ id: "A", audioText: "Upper", visualText: "UpperVisual" }, { id: "B", audioText: "Middle", visualText: "MiddleVisual" },
      { id: "C", audioText: "Next", visualText: "" }],
    comments: [card("audio", "A", "audioText"), card("visual", "A", "visualText"), card("lower", "B", "audioText")],
    people: [], productionTags: [], brollShots: []
  }));
  return [openLive(state, 4), openLive(state, 9)] as const;
}

test("Use my version refuses a card on a beat that is gone, and writes nothing", () => {
  const [left, right] = copies();
  try {
    written(left.commands.removeRows(["A"]));
    const before = left.encodeState();
    assert.deepEqual(left.commands.restoreConflict("audio", mine, STAMP), { kind: "refused", reason: "missing" });
    assert.deepEqual(left.encodeState(), before);
  } finally { left.close(); right.close(); }
});

for (const [id, field, other] of [["audio", "audioText", "visualText"], ["visual", "visualText", "audioText"]] as const) {
  test(`Use my version on a joined beat replaces its whole ${field === "audioText" ? "narration" : "Visual"} in one Undo step on every copy`, () => {
    const [left, right] = copies();
    try {
      written(left.commands.joinRow("B", "A", " "));
      const before = left.document();
      assert.equal(before.rows[0]?.audioText, "Upper Middle");
      written(left.commands.restoreConflict(id, mine, STAMP));
      for (const step of ["written", "undone"]) {
        Y.applyUpdate(right.ydoc, left.encodeState(), "peer");
        assert.deepEqual(right.document(), left.document());
        const row = right.document().rows[0];
        assert.equal(row?.[field], step === "written" ? "Mine <strong>own</strong>" : before.rows[0]?.[field]);
        assert.equal(row?.[other], before.rows[0]?.[other]);
        assert.equal(right.document().comments.some(comment => comment.id === id), step === "undone");
        if (step === "written") written(left.commands.undo());
      }
    } finally { left.close(); right.close(); }
  });
}
