import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSolo, splitCell, typeAt } from "./_solo-format4.mjs";
import { addBeatCommand, deleteBeatCommand, moveBeatCommand } from "../application/commands/rows.ts";
import { setHome } from "../bootstrap/wiring/location-owner.ts";
import { autoSavePolicy, confirmSavedNow, setAutoSaveEnabled } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument, onSessionChange, runCommand, sessionStamps } from "../bootstrap/wiring/session-owner.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const source = () => ({
  schema: 2, title: "Save now",
  rows: ["r1", "r2", "r3"].map(id => ({ id, audioText: id, visualText: "", status: "todo" }))
});

for (const format4 of [true, false]) {
  test(`${format4 ? "solo Format 4" : "legacy solo"}: a status or a move saves at once; adding, deleting, typing and Undo wait for the pause`, t => {
    openSolo(t, source(), { format4 });
    const file = createHeldFileHandle({ name: "Save now.splitpage", text: "" });
    setHome("file", { handle: file.handle, format: "splitpage", name: "Save now.splitpage" });
    confirmSavedNow();
    setAutoSaveEnabled(true);
    const asked = [];
    t.after(onSessionChange(({ changes }) => { asked.push(changes.saveNow); }));
    const saves = act => {
      autoSavePolicy().clear();
      asked.length = 0;
      act();
      assert.ok(asked.length, "the edit was published");
      return { now: asked.includes(true), waiting: autoSavePolicy().pending() };
    };
    const atOnce = { now: true, waiting: false }, debounced = { now: false, waiting: true };
    assert.deepEqual(saves(() => document.querySelector('#rows .row[data-id="r2"] [data-action="cycle-status"]').click()), atOnce);
    assert.equal(currentDocument().rows[1].status, "ready");
    if (format4) assert.deepEqual(saves(() => { assert.equal(sharedUndoRoute().actions.undo().ok, true); }), debounced);
    assert.deepEqual(saves(() => { assert.equal(runCommand(moveBeatCommand("r1", "r2", true)).kind, "applied"); }), atOnce);
    assert.deepEqual(saves(() => { assert.equal(runCommand(addBeatCommand("r3", "r4", sessionStamps)).kind, "applied"); }), debounced);
    assert.deepEqual(saves(() => { assert.equal(runCommand(deleteBeatCommand("r3")).kind, "applied"); }), debounced);
    if (format4) assert.deepEqual(saves(() => { typeAt(splitCell("r2"), 0, "x"); sharedUndoRoute().latest(); }), debounced);
  });
}
