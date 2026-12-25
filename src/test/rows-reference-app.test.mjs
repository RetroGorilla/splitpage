import assert from "node:assert/strict";
import test, { after } from "node:test";
import { deleteBeatCommand } from "../application/commands/rows.ts";
import { standaloneFlowCommand } from "../application/commands/flow.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { setHideShotBeats } from "../bootstrap/wiring/hide-shot.ts";
import { moveRow } from "../bootstrap/wiring/rows.ts";
import { currentDocument, liveSession, projectedSession, sessionStamps, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { sharedUndoRoute, undoOwner } from "../bootstrap/wiring/undo.ts";
import { writerFlowPorts } from "../bootstrap/wiring/writer.ts";
import { joinWithPrevious } from "../core/flow/flow.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { fillCellToolbar } from "../features/common/editable-cell.ts";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { checkRowsReference } from "./_rows-reference.mjs";
import { splitCell } from "./_solo-format4.mjs";
import { soloUndo } from "./_solo-undo.mjs";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
document.elementFromPoint = () => null;
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const rows = count => Array.from({ length: count }, (_, i) => ({
  id: "r" + (i + 1), audioText: "Two spoken words", visualText: "Wide shot", status: "todo"
}));
const row = id => document.querySelector('#rows > .row[data-id="' + id + '"]');
const header = id => document.querySelector('#rows > .section-header[data-section-id="' + id + '"]');
const order = () => currentDocument().rows.map(beat => beat.id);

function open(beats) {
  document.activeElement?.blur();
  openSoloDocument(migrateRows({ schema: 5, title: "Reference", paragraphsDecided: true, rows: beats }));
  soloUndo.flush();
}

const FAULTS = [
  ["stale cell", '.cell-editable[data-id="r1"][data-field="visualText"]', text("Old shot"), ["row:r1", "Visual"]],
  ["stale beat number", '.row[data-id="r2"] .row-num', text("A9"), ["row:r2", "number"]],
  ["stale filmed strip", ".hidden-shot-label", text("2 filmed beats hidden"), ["strip:r3", "content"]],
  ["missing closed Link popover", ".visual-cell .link-popover", remove, ["row:r1", "Visual"]],
  ["visible empty beat menu", ".row-menu", attribute("hidden", null), ["row:r1", "actions and labels"]],
  ["closed menu announced as open", ".row-more", attribute("aria-expanded", "true"), ["row:r1", "actions and labels"]],
  ["idle draggable row", ".row", attribute("draggable", "true"), ["row:r1", "beat shell"]]
];

function text(stale) {
  return node => {
    const old = node.textContent;
    node.textContent = stale;
    return () => { node.textContent = old; };
  };
}

function attribute(name, value) {
  return node => {
    const old = node.getAttribute(name);
    const set = v => v === null ? node.removeAttribute(name) : node.setAttribute(name, v);
    set(value);
    return () => set(old);
  };
}

function remove(node) {
  const parent = node.parentNode, next = node.nextSibling;
  node.remove();
  return () => parent.insertBefore(node, next);
}

for (const [name, selector, damage, expected] of FAULTS) {
  test(name + " is reported without changing the live rows", async t => {
    setHideShotBeats(true);
    t.after(() => setHideShotBeats(false));
    open(rows(3).map(beat => beat.id === "r3" ? { ...beat, status: "shot" } : beat));
    await checkRowsReference("before fault");
    const live = document.querySelector("#rows");
    const cell = splitCell("r1");
    cell.focus();
    setCellSelection(cell, 2);
    const restore = damage(live.querySelector(selector));
    t.after(restore);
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

function startDrag(id) {
  const from = row(id);
  from.querySelector(".row-grip").dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, button: 0 }));
  from.dispatchEvent(new window.MouseEvent("dragstart", { bubbles: true, cancelable: true }));
  return from;
}

function drop() {
  startDrag("r50");
  const to = row("r52");
  for (const type of ["dragover", "drop"]) {
    to.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientY: 1 }));
  }
}

test("open controls and an active drag coexist with an exact reference for idle beats", async t => {
  open(rows(3));
  const first = row("r1");
  const more = first.querySelector(".row-more");
  more.click();
  assert.ok(first.querySelector(".row-menu:not([hidden]) .row-menu-item"));
  await checkRowsReference("open beat menu");
  more.click();

  const cell = splitCell("r1", "visualText");
  cell.focus();
  setCellSelection(cell, 0, 4);
  fillCellToolbar(cell);
  first.querySelector('.visual-cell [data-cmd="link"]').click();
  assert.ok(first.querySelector(".link-popover:not([hidden]) input"));
  await checkRowsReference("open Link popover");
  first.querySelector('[data-action="link-cancel"]').click();
  await checkRowsReference("closed Link popover");

  const dragged = startDrag("r1");
  assert.ok(dragged.matches('.is-dragging[draggable="true"]'));
  t.after(() => dragged.dispatchEvent(new window.Event("dragend", { bubbles: true })));
  await checkRowsReference("during drag");
  const restore = attribute("draggable", "true")(row("r2"));
  t.after(restore);
  assert.deepEqual(window.__renderTest.compareRows().map(({ entry, part }) => [entry, part]), [["row:r2", "beat shell"]]);
});

test("a mark is allowed just where its drag, caret, menu or hint is live now", async t => {
  openSoloDocument(migrateRows({
    schema: 5, title: "Marks", paragraphsDecided: true, rows: rows(6),
    sections: [1, 3, 5].map(n => ({ id: "s" + n, firstSceneId: "r" + n, name: "Scene " + n }))
  }));
  const at = (id, selector) => (id[0] === "s" ? header(id) : row(id)).querySelector(selector);
  const reports = (node, damage, expected) => {
    const restore = damage(node);
    assert.deepEqual(window.__renderTest.compareRows().map(({ entry, part }) => [entry, part]), [expected]);
    restore();
  };
  const over = node => node.dispatchEvent(new window.MouseEvent("dragover", { bubbles: true, cancelable: true, clientY: 1 }));

  const dragged = startDrag("r1");
  over(row("r2"));
  assert.ok(row("r2").matches(".drop-before, .drop-after"));
  await checkRowsReference("beat drag");
  reports(row("r4"), mark("drop-before"), ["row:r4", "beat shell"]);
  dragged.dispatchEvent(new window.Event("dragend", { bubbles: true }));

  const grip = at("s1", ".section-grip");
  grip.dispatchEvent(new window.MouseEvent("dragstart", { bubbles: true, cancelable: true }));
  t.after(() => grip.dispatchEvent(new window.Event("dragend", { bubbles: true })));
  document.elementFromPoint = () => header("s5");
  t.after(() => { document.elementFromPoint = () => null; });
  over(header("s5"));
  assert.ok(header("s5").matches(".section-drop-before"));
  await checkRowsReference("scene drag");
  reports(header("s3"), mark("section-drop-before"), ["section:s3", "header"]);
  grip.dispatchEvent(new window.Event("dragend", { bubbles: true }));
  await checkRowsReference("after both drags");

  splitCell("r1").focus();
  setCellSelection(splitCell("r1"), 1);
  reports(at("r2", ".audio-cell .mini-toolbar"), attribute("data-typing", ""), ["row:r2", "Audio"]);
  reports(at("r2", ".audio-cell .mini-toolbar"), attribute("data-tags-open", "true"), ["row:r2", "Audio"]);
  reports(at("s3", ".section-more"), attribute("open", ""), ["section:s3", "header"]);
  reports(at("s3", ".section-hint"), attribute("hidden", null), ["section:s3", "header"]);
});

function mark(name) {
  return node => {
    node.classList.add(name);
    return () => { node.classList.remove(name); };
  };
}

function join() {
  if (projectedSession()) {
    key("r50", 0, "Backspace");
  } else {
    const result = liveSession().run(standaloneFlowCommand("flow-join", current => joinWithPrevious(current, "r50", writerFlowPorts), sessionStamps));
    assert.equal(result.kind, "applied");
  }
}

const OPERATIONS = [
  ["split", () => key("r50", 4, "Enter", { altKey: true }), 101, work(1, 1, 1)],
  ["join", join, 99, work(0, 1, 1)],
  ["add", () => key("r50", 4, "Enter", { ctrlKey: true }), 101, work(1, 0, 1)],
  ["drop", drop, 100, work(0, 0, 1)],
  ["move", () => moveRow("r50", 1), 100, work(0, 0, 1)]
];

function work(beatsBuilt, beatsInspected, orderChanges, reason) {
  return { beatsBuilt, beatsInspected, beatPartsBuilt: 4 * (beatsBuilt + beatsInspected), orderChanges, fullPaints: reason ? { [reason]: 1 } : {} };
}

testOnBothEditors("100 beats match the reference after structural edits, undo and redo", async t => {
  for (const [name, act, size, expected] of OPERATIONS) {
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
    assert.deepEqual(measured, expected, name + " build and commit counts");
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

test("deleting a beat and rebuilding a table count the work they do", async () => {
  open(rows(3));
  const hook = window.__renderTest;
  hook.reset();
  assert.equal(liveSession().run(deleteBeatCommand("r2")).kind, "applied");
  await checkRowsReference("after delete");
  assert.deepEqual(order(), ["r1", "r3"]);
  assert.deepEqual(hook.work(), work(0, 0, 1));
  document.getElementById("rows").replaceChildren();
  hook.reset();
  hook.render();
  await checkRowsReference("after rebuilding");
  assert.deepEqual(hook.work(), work(2, 0, 3, "explicit"));
});

testOnBothEditors("Edit tag excludes just the live draft and compares both settled outcomes", async t => {
  open(rows(3).map(beat => beat.id === "r1" ? {
    ...beat, visualText: 'Wide <span class="tag-anchor" data-tag-cat="prop" data-tag-name="Hat" contenteditable="false">Hat</span> shot'
  } : beat));
  const anchor = () => splitCell("r1", "visualText").querySelector(".tag-anchor");
  const edit = document.getElementById("tag-edit-action");
  for (const [cancel, draft, expected] of [[false, "Tent", "Tent"], [true, "Draft", "Tent"]]) {
    anchor().dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    edit.click();
    const tag = anchor();
    assert.ok(tag.matches("[data-tag-editing]"));
    await checkRowsReference("open Edit tag");
    tag.textContent = draft;
    tag.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: draft }));
    await checkRowsReference("pending tag text");
    if (cancel) tag.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    else edit.click();
    await checkRowsReference(cancel ? "cancelled tag" : "committed tag");
    assert.equal(anchor().textContent, expected);
    assert.equal(anchor().getAttribute("contenteditable"), "false");
    const restore = text("Stale")(anchor());
    t.after(restore);
    assert.deepEqual(window.__renderTest.compareRows().map(({ entry, part }) => [entry, part]), [["row:r1", "Visual"]]);
    restore();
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
  const measured = window.__renderTest.work();
  assert.deepEqual(measured, work(0, 100, 0, "peer:fields"));
  t.diagnostic("co-writer letter " + JSON.stringify(measured));
  for (const [name, edit] of [
    ["co-writer split", () => shared.nativePeer.split("r50", 3)],
    ["co-writer join", () => shared.nativePeer.join(currentDocument().rows[50].id, "r50")]
  ]) {
    assert.equal(edit().kind, "written");
    await checkRowsReference(name);
  }
});
