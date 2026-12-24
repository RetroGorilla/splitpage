import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo } from "./_solo-format4.mjs";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollTo = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 4, top: 0, bottom: 10, width: 4, height: 10 });
window.scrollTo = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const settle = async () => { for (let i = 0; i < 2; i++) { settleBeforeCapture(); await new Promise(r => setImmediate(r)); } };
const cellOf = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]');
const show = () => currentDocument().rows.map(r => r.audioText).join(" | ");
function select(a, b) { cellOf().focus(); setCellSelection(cellOf(), a, b); document.dispatchEvent(new window.Event("selectionchange")); }
function input(inputType, data = null) {
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const e = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
  Object.defineProperty(e, "getTargetRanges", { value: () => [range] });
  document.activeElement.dispatchEvent(e);
}
function key(k, o) { const e = new window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...o }); document.activeElement.dispatchEvent(e); return e.defaultPrevented; }
const type = s => { for (const c of s) input("insertText", c); };
const undo = async () => { select(0, 0); key("z", { ctrlKey: true }); await settle(); };

test("undoing everything after an undo and more typing returns the starting words", async t => {
  openSolo(t, { schema: 5, title: "Undo", paragraphsDecided: true, rows: [{ id: "r1", audioText: "Alpha one two.", visualText: "Wide shot", paragraphStart: true }] }, { format4: true });
  await settle();
  select(2, 2); type("new"); await settle();
  select(0, 8); input("deleteContentBackward"); await settle();
  await undo();
  select(4, 4); type("x"); await settle();
  for (let i = 0; i < 20; i++) await undo();
  assert.equal(show(), "Alpha one two.");
});
