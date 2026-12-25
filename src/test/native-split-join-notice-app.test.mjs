import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { captureNotices, openEditor, settle, splitCell } from "./_solo-format4.mjs";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { breakUndoGroup, sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
window.scrollTo = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const KEPT_BOTH = ["Joined the beats and kept both visuals.", "ok"];
const pairs = () => currentDocument().rows.map(row => [row.audioText, row.visualText]);

async function open(t, mode, rows) {
  const source = { schema: 5, title: "Joins", paragraphsDecided: true, rows: rows.map(row => ({ status: "todo", paragraphStart: true, ...row })) };
  await openEditor(t, mode, source);
  await settle();
  breakUndoGroup();
  return captureNotices(t);
}

function press(key, id, at) {
  const cell = splitCell(id);
  cell.focus();
  setCellSelection(cell, at, at);
  const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  assert.equal(cell.dispatchEvent(event), false, "the native editor takes the key");
}

for (const mode of ["solo", "shared"]) {
  test(`${mode}: Backspace at the start of Split Audio tells that both visuals were kept`, async t => {
    const told = await open(t, mode, [
      { id: "r1", audioText: "One", visualText: "Wide" },
      { id: "r2", audioText: "Two", visualText: "Close" }
    ]);
    press("Backspace", "r2", 0);
    await settle();
    assert.deepEqual(pairs(), [["One Two", "Wide<br>Close"]]);
    assert.deepEqual(told, [KEPT_BOTH]);
    assert.equal(sharedUndoRoute().actions.undo().ok, true);
    await settle();
    assert.deepEqual(pairs(), [["One", "Wide"], ["Two", "Close"]]);
  });

  test(`${mode}: Delete at the end of Split Audio tells that both visuals were kept`, async t => {
    const told = await open(t, mode, [
      { id: "r1", audioText: "One", visualText: "Wide" },
      { id: "r2", audioText: "Two", visualText: "Close" }
    ]);
    press("Delete", "r1", 3);
    await settle();
    assert.deepEqual(pairs(), [["One Two", "Wide<br>Close"]]);
    assert.deepEqual(told, [KEPT_BOTH]);
  });

  test(`${mode}: a Split Audio join with one visual says nothing`, async t => {
    const told = await open(t, mode, [
      { id: "r1", audioText: "One", visualText: "Wide" },
      { id: "r2", audioText: "Two", visualText: "" }
    ]);
    press("Backspace", "r2", 0);
    await settle();
    assert.deepEqual(pairs(), [["One Two", "Wide"]]);
    assert.deepEqual(told, []);
  });
}
