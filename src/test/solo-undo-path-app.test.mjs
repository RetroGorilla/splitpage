import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo, splitCell, textOf, typeAt } from "./_solo-format4.mjs";
import { soloUndo } from "./_solo-undo.mjs";
import { undoOwner, undoPorts } from "../bootstrap/wiring/undo.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const source = () => ({ title: "Solo", rows: [{ id: "r1", audioText: "Hello", visualText: "" }, { id: "r2", audioText: "There", visualText: "" }] });

test("solo typing on Format 4 records in its own history and gives the whole-document undo diff nothing to read", t => {
  openSolo(t, source());
  for (const letter of "sea") {
    typeAt(splitCell(), textOf().length, letter);
    soloUndo.flush();
    assert.equal(undoPorts().held(), null);
  }
  assert.equal(textOf(), "Hellosea");
  assert.ok(soloUndo.sizes().undo > 0);
  assert.deepEqual(undoOwner().sizes(), { undo: 0, redo: 0 });
});

test("with Format 4 off the whole-document undo diff records solo typing", t => {
  openSolo(t, source(), { format4: false });
  typeAt(splitCell(), textOf().length, "!");
  undoOwner().flush();
  assert.notEqual(undoPorts().held(), null);
  assert.deepEqual(undoOwner().sizes(), { undo: 1, redo: 0 });
});
