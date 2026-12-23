import { bootApp, closeApp } from "./_app-boot.mjs";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { undoControl } from "../bootstrap/wiring/ports/editing.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { currentDocument, noteDiskUpdate, noteReload, projectedSession } from "../bootstrap/wiring/session-owner.ts";
import { menuItem } from "./_row-menu.mjs";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { SHOT_HIDE_GRACE_MS } from "../application/shot-hiding.ts";
import { cycleRowStatus, setBeatFilmed } from "../bootstrap/wiring/beat-status.ts";
import { setHideShotBeats } from "../bootstrap/wiring/hide-shot.ts";
import { archiveBeat, showArchive } from "../bootstrap/wiring/rows.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

window.scrollTo = () => {};
window.HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
window.HTMLDialogElement.prototype.close ??= function () { this.open = false; this.dispatchEvent(new window.Event("close")); };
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

function openRows(t, rows) {
  openSoloDocument(migrateRows({ title: "Joined", paragraphsDecided: true, rows: rows.map(([id, audioText, status]) => ({ id, audioText, status })) }));
  setHideShotBeats(true);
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

const audio = () => currentDocument().rows.map(row => row.audioText);

function input(inputType, data = null) {
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
  Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  document.activeElement.dispatchEvent(event);
}

function undo() {
  const native = sharedUndoRoute();
  if (native) native.replay("undo");
  else undoControl.undo();
}

function typeNative(words) {
  for (const letter of words) input("insertText", letter);
  settleBeforeCapture();
}

for (const [name, from, offset, key, undone] of [["Backspace at the start of", "r2", 0, "deleteContentBackward", "r1 r2 r3"],
  ["Delete at the end of the beat above", "r1", 3, "deleteContentForward", "r1 [r2] r3"]]) {
  test("Hide filmed: " + name + " a filmed beat joins it and keeps the joined beat open", async t => {
    openRows(t, [["r1", "one", "todo"], ["r2", "two", "ready"], ["r3", "three", "todo"]]);
    cycleRowStatus("r2");
    caretIn("r2", 0);
    await settled();
    caretIn(from, offset);
    document.dispatchEvent(new window.Event("selectionchange"));
    input(key);
    assert.equal(shown(), "r1 r3");
    assert.equal(currentDocument().rows[0].status, "shot");
    assert.equal(document.activeElement, cell("r1"));
    await settled();
    typeNative("X");
    assert.deepEqual(audio(), ["one Xtwo", "three"]);
    undo();
    undo();
    assert.equal(shown(), undone);
    assert.equal(document.activeElement, cell(from));
    caretIn("r3", 0);
    await settled();
    assert.equal(shown(), "r1 [r2] r3");
  });
}

test("Hide filmed: Backspace at the start of a beat joins it into the hidden filmed beat above and opens that one", async t => {
  openRows(t, [["r1", "one", "shot"], ["r2", "two", "todo"], ["r3", "three", "todo"]]);
  caretIn("r2", 0);
  document.dispatchEvent(new window.Event("selectionchange"));
  assert.equal(shown(), "[r1] r2 r3");
  input("deleteContentBackward");
  assert.equal(shown(), "r1 r3");
  assert.equal(document.activeElement, cell("r1"));
  await settled();
  typeNative("X");
  assert.deepEqual(audio(), ["one Xtwo", "three"]);
});

test("Hide filmed: undoing a join puts the caret back in a filmed beat that would be hidden", async t => {
  openRows(t, [["r1", "one", "todo"], ["r2", "two", "shot"], ["r3", "three", "todo"]]);
  setHideShotBeats(false);
  caretIn("r2", 0);
  document.dispatchEvent(new window.Event("selectionchange"));
  input("deleteContentBackward");
  caretIn("r1", 1);
  setHideShotBeats(true);
  assert.equal(shown(), "r1 r3");
  undo();
  assert.equal(shown(), "r1 r2 r3");
  assert.equal(document.activeElement, cell("r2"));
  await settled();
  typeNative("X");
  assert.deepEqual(audio(), ["one", "Xtwo", "three"]);
});

testOnBothEditors("Hide filmed: undoing a split gives the caret back to the filmed beat and opens it", async t => {
  openRows(t, [["r1", "one", "todo"], ["r2", "two four", "ready"], ["r3", "three", "todo"]]);
  cycleRowStatus("r2");
  caretIn("r2", 3);
  document.dispatchEvent(new window.Event("selectionchange"));
  cell("r2").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true, cancelable: true }));
  const lower = currentDocument().rows[2].id;
  caretIn(lower, 0);
  await settled();
  assert.equal(shown(), "r1 [r2] " + lower + " r3");
  undo();
  assert.equal(shown(), "r1 r2 r3");
  assert.equal(document.activeElement, cell("r2"));
  await settled();
  assert.equal(shown(), "r1 r2 r3");
  assert.deepEqual(audio(), ["one", "two four", "three"]);
});

for (const [kind, absorb] of [["a changed file on disk", doc => noteDiskUpdate(doc)], ["reloading a changed file", doc => noteReload({ title: doc.title, rows: doc.rows })]]) {
  testOnBothEditors("Hide filmed: " + kind + " that removes your beat leaves the caret in a beat that is shown", async t => {
    openRows(t, [["r0", "zero", "todo"], ["r1", "one", "shot"], ["r2", "two", "todo"], ["r3", "three", "todo"]]);
    caretIn("r2", 1);
    document.dispatchEvent(new window.Event("selectionchange"));
    assert.equal(shown(), "r0 [r1] r2 r3");
    const doc = structuredClone(currentDocument());
    absorb(migrateRows({ ...doc, rows: doc.rows.filter(row => row.id !== "r2") }));
    assert.equal(shown(), "r0 r1 r3");
    assert.equal(document.activeElement, cell("r1"));
    await settled();
    assert.equal(shown(), "r0 r1 r3");
    if (projectedSession()) {
      typeNative("X");
      assert.deepEqual(audio(), ["zero", "oneX", "three"]);
    }
  });
}

for (const [name, action, presses] of [["Delete", "delete-row", 2], ["Archive", "archive-row", 1]]) {
  testOnBothEditors("Hide filmed: " + name + " from a beat's menu leaves the hidden filmed beat above it closed", async t => {
    openRows(t, [["r0", "zero", "todo"], ["r1", "one", "shot"], ["r2", "two", "todo"], ["r3", "three", "todo"]]);
    caretIn("r2", 1);
    setHideShotBeats(false);
    setHideShotBeats(true);
    for (let i = 0; i < presses; i++) {
      const item = menuItem("r2", action);
      item.focus();
      item.click();
    }
    assert.equal(cell("r2"), null);
    assert.equal(shown(), "r0 [r1] r3");
  });
}

testOnBothEditors("Hide filmed: a filmed beat archived while you are in it is hidden when it is restored", async t => {
  openRows(t, [["r1", "one", "todo"], ["r2", "two", "ready"], ["r3", "three", "todo"]]);
  cycleRowStatus("r2");
  caretIn("r2", 1);
  await settled();
  assert.equal(shown(), "r1 r2 r3");
  archiveBeat("r2");
  assert.equal(shown(), "r1 r3");
  caretIn("r3", 0);
  await settled();
  showArchive();
  document.querySelector(".beat-archive .btn-outline").click();
  assert.deepEqual(audio(), ["one", "two", "three"]);
  assert.equal(shown(), "r1 [r2] r3");
});

test("Hide filmed: undoing and redoing a join at once keeps the caret's beat open each time", async t => {
  openRows(t, [["r1", "one", "shot"], ["r2", "two", "ready"], ["r3", "three", "todo"]]);
  cycleRowStatus("r2");
  caretIn("r2", 0);
  document.dispatchEvent(new window.Event("selectionchange"));
  await settled();
  assert.equal(shown(), "[r1] r2 r3");
  input("deleteContentBackward");
  assert.equal(shown(), "r1 r3");
  undo();
  assert.equal(document.activeElement, cell("r2"));
  await settled();
  assert.equal(shown(), "[r1] r2 r3");
  sharedUndoRoute().replay("redo");
  assert.equal(document.activeElement, cell("r1"));
  await settled();
  assert.equal(shown(), "r1 r3");
});
