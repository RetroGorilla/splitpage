import { bootApp, closeApp } from "./_app-boot.mjs";
import { after } from "node:test";
import assert from "node:assert/strict";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { SHOT_HIDE_GRACE_MS } from "../application/shot-hiding.ts";
import { cycleRowStatus, setBeatFilmed } from "../bootstrap/wiring/beat-status.ts";
import { setHideShotBeats } from "../bootstrap/wiring/hide-shot.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

window.scrollTo = () => {};
window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const cell = id => document.querySelector(`#rows .cell-editable[data-id="${id}"][data-field="audioText"]`);
const shown = () => [...document.querySelectorAll("#rows > .row, #rows > .hidden-shot-strip")].map(el =>
  el.classList.contains("row") ? el.dataset.id : "[" + el.dataset.ids + "]").join(" ");
const strips = () => [...document.querySelectorAll(".hidden-shot-label")].map(el => el.textContent);
const settled = () => new Promise(done => { setTimeout(done, SHOT_HIDE_GRACE_MS + 200); });

function open(t, hide = true) {
  openSoloDocument(migrateRows({ title: "Filmed", paragraphsDecided: true, rows: [
    { id: "r1", audioText: "one", status: "shot" }, { id: "r2", audioText: "two", status: "ready" },
    { id: "r3", audioText: "three", status: "shot" }, { id: "r4", audioText: "four", status: "todo" }
  ] }));
  setHideShotBeats(hide);
  t.after(() => { document.activeElement?.blur(); setHideShotBeats(false); });
}

function caretIn(id, offset) {
  cell(id).focus();
  setCellSelection(cell(id), offset);
}

testOnBothEditors("Hide filmed: a beat you mark Filmed and then type in stays open until a moment after you leave it", async t => {
  open(t);
  assert.equal(shown(), "[r1] r2 [r3] r4");
  cycleRowStatus("r2");
  caretIn("r2", 3);
  const typed = cell("r2");
  await settled();
  assert.equal(shown(), "[r1] r2 [r3] r4");
  assert.equal(document.activeElement, typed);
  assert.equal(document.getElementById("progress-text").textContent, "3/4 filmed");
  caretIn("r4", 0);
  assert.equal(shown(), "[r1] r2 [r3] r4");
  await settled();
  assert.equal(shown(), "[r1,r2,r3] r4");
  assert.deepEqual(strips(), ["3 filmed beats hidden"]);
  assert.equal(document.activeElement, cell("r4"));
});

testOnBothEditors("Hide filmed: turning it on keeps the filmed beat you are typing in, and only that one", async t => {
  open(t, false);
  caretIn("r3", 2);
  setHideShotBeats(true);
  assert.equal(shown(), "[r1] r2 r3 r4");
  assert.equal(document.activeElement, cell("r3"));
  document.activeElement.blur();
  await settled();
  assert.equal(shown(), "[r1] r2 [r3] r4");
});

testOnBothEditors("Hide filmed: a beat you are not in collapses as before", async t => {
  open(t);
  caretIn("r4", 0);
  setBeatFilmed("r2", true);
  assert.equal(shown(), "[r1] r2 [r3] r4");
  await settled();
  assert.equal(shown(), "[r1,r2,r3] r4");
});
