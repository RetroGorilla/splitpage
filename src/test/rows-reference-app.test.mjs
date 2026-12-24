import assert from "node:assert/strict";
import test, { after } from "node:test";
import { joinBeatsCommand } from "../application/commands/split-join.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { inertBody, scriptCellOf } from "../bootstrap/richtext.ts";
import { setHideShotBeats } from "../bootstrap/wiring/hide-shot.ts";
import { moveRow } from "../bootstrap/wiring/rows.ts";
import { currentDocument, liveSession, projectedSession, sessionStamps, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { sharedUndoRoute, undoOwner } from "../bootstrap/wiring/undo.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { checkRowsReference } from "./_rows-reference.mjs";
import { splitCell } from "./_solo-format4.mjs";
import { soloUndo } from "./_solo-undo.mjs";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const rows = count => Array.from({ length: count }, (_, i) => ({
  id: "r" + (i + 1), audioText: "Two spoken words", visualText: "Wide shot", status: "todo"
}));
const row = id => document.querySelector('#rows > .row[data-id="' + id + '"]');
const order = () => currentDocument().rows.map(beat => beat.id);

function open(beats) {
  document.activeElement?.blur();
  openSoloDocument(migrateRows({ schema: 5, title: "Reference", paragraphsDecided: true, rows: beats }));
  soloUndo.flush();
}

const FAULTS = [
  ["stale cell", '.cell-editable[data-id="r1"][data-field="visualText"]', "Old shot", ["row:r1", "Visual"]],
  ["stale beat number", '.row[data-id="r2"] .row-num', "A9", ["row:r2", "number"]],
  ["stale filmed strip", ".hidden-shot-label", "2 filmed beats hidden", ["strip:r3", "content"]]
];

for (const [name, selector, stale, expected] of FAULTS) {
  test(name + " is reported without changing the live rows", async t => {
    setHideShotBeats(true);
    t.after(() => setHideShotBeats(false));
    open(rows(3).map(beat => beat.id === "r3" ? { ...beat, status: "shot" } : beat));
    await checkRowsReference("before fault");
    const live = document.querySelector("#rows");
    const cell = splitCell("r1");
    cell.focus();
    setCellSelection(cell, 2);
    const changed = live.querySelector(selector);
    const original = changed.textContent;
    t.after(() => { changed.textContent = original; });
    changed.textContent = stale;
    const before = live.innerHTML, work = window.__renderTest.work(), counts = window.__renderTest.counts();
    const report = window.__renderTest.compareRows();
    assert.deepEqual(report.map(({ entry, part }) => [entry, part]), [expected], JSON.stringify(report));
    assert.notEqual(report[0].expected, report[0].actual);
    assert.equal(live.innerHTML, before);
    assert.equal(document.activeElement, cell);
    assert.equal(document.getSelection().anchorOffset, 2);
    assert.deepEqual(window.__renderTest.work(), work);
    assert.deepEqual(window.__renderTest.counts(), counts);
  });
}

function key(id, offset, name, modifiers = {}) {
  const cell = splitCell(id);
  cell.focus();
  setCellSelection(cell, offset, offset);
  const event = new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...modifiers });
  assert.equal(cell.dispatchEvent(event), false);
}

function drop() {
  const from = row("r50");
  const to = row("r52");
  from.querySelector(".row-grip").dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, button: 0 }));
  for (const [node, type] of [[from, "dragstart"], [to, "dragover"], [to, "drop"]]) {
    node.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientY: 1 }));
  }
}

function join() {
  if (projectedSession()) {
    key("r50", 0, "Backspace");
  } else {
    const result = liveSession().run(joinBeatsCommand("r49", {
      ...sessionStamps, cells: scriptCellOf, plainText: html => inertBody(html).textContent
    }));
    assert.equal(result.kind, "applied");
  }
}

const OPERATIONS = [
  ["split", () => key("r50", 4, "Enter", { altKey: true }), 101],
  ["join", join, 99],
  ["add", () => key("r50", 4, "Enter", { ctrlKey: true }), 101],
  ["drop", drop, 100],
  ["move", () => moveRow("r50", 1), 100]
];

testOnBothEditors("100 beats match the reference after structural edits, undo and redo", async t => {
  for (const [name, act, size] of OPERATIONS) {
    open(rows(100).map(beat => name === "join" && beat.id === "r50" ? { ...beat, visualText: "" } : beat));
    await checkRowsReference(name + " setup");
    const before = order();
    window.__renderTest.reset();
    act();
    soloUndo.flush();
    const changed = order();
    assert.equal(changed.length, size, name);
    assert.notDeepEqual(changed, before, name);
    const measured = window.__renderTest.work();
    await checkRowsReference(name);
    assert.deepEqual(window.__renderTest.work(), measured);
    t.diagnostic(name + " " + JSON.stringify(measured));
    const undo = sharedUndoRoute()?.actions ?? undoOwner();
    assert.equal(undo.undo().ok, true, "undo " + name);
    await checkRowsReference("undo " + name);
    assert.deepEqual(order(), before);
    assert.equal(undo.redo().ok, true, "redo " + name);
    await checkRowsReference("redo " + name);
    assert.deepEqual(order(), changed);
  }
});

test("one co-writer letter in 100 beats matches the detached reference", async t => {
  open(rows(100));
  const shared = window.__sharedTest;
  assert.deepEqual(await shared.enter(), { ok: true });
  t.after(() => { if (sharedSession()) shared.leave(); });
  await checkRowsReference("after joining");
  window.__renderTest.reset();
  assert.equal(shared.nativePeer.type("r50", 3, "X").kind, "written");
  await checkRowsReference("co-writer letter");
  assert.equal(currentDocument().rows[49].audioText, "TwoX spoken words");
  t.diagnostic("co-writer letter " + JSON.stringify(window.__renderTest.work()));
  for (const [name, edit] of [
    ["co-writer split", () => shared.nativePeer.split("r50", 3)],
    ["co-writer join", () => shared.nativePeer.join(currentDocument().rows[50].id, "r50")]
  ]) {
    assert.equal(edit().kind, "written");
    await checkRowsReference(name);
  }
});
