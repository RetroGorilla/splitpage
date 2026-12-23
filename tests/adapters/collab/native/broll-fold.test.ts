import assert from "node:assert/strict";
import { test } from "node:test";
import { newBrollShot } from "../../../../src/core/document/broll.ts";
import { foldNativeBrollRecords } from "../../../../src/adapters/collab/native/registry-projection.ts";

for (const [restored, edited] of [["a", "b"], ["b", "a"]] as const) {
  test(`a never-edited shot record gives way to the edited one when its ID sorts ${restored < edited ? "first" : "last"}`, () => {
    const shots = [newBrollShot(restored, { name: "drone" }), newBrollShot(edited, { name: "drone", status: "shot", notes: "Dawn" })];
    const claims = new Map(shots.map(shot => [shot.id, { source: "line", state: "named" as const }]));
    const { hidden, filled, alternatives } = foldNativeBrollRecords(shots, [], claims);
    const shown = shots.filter(shot => !hidden.has(shot.id)).map(shot => ({ ...shot, ...filled.get(shot.id) }));
    assert.deepEqual(shown.map(({ status, notes }) => [status, notes]), [["shot", "Dawn"]]);
    assert.deepEqual([...alternatives.values()].flat().map(({ field, value }) => [field, value]), [["status", "To film"], ["notes", "Blank"]]);
  });
}
