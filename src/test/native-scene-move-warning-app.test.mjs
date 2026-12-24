import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo, splitCell, typeAt } from "./_solo-format4.mjs";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { fixture, HELD, sceneMoveDriver, THREE } from "./_scene-selection-move.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { cellEditing } from "../bootstrap/wiring/editor-owners.ts";
import { adoptReplacement, currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { breakUndoGroup, sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
window.scrollTo = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const shared = window.__sharedTest;
const tick = () => new Promise(resolve => setImmediate(resolve));
const d = sceneMoveDriver({ currentDocument, cellEditing, breakUndoGroup });
const BEFORE = { rows: ["r1", "r2", "r3", "r4"], scenes: ["Alpha:r1", "Bravo:r3", "Charlie:r4"] };
const UP = { rows: ["r1", "r3", "r2", "r4"], scenes: ["Alpha:r1", "Charlie:r4"] };
const DOWN = { rows: ["r1", "r2", "r4", "r3"], scenes: ["Alpha:r1", "Charlie:r4"] };

async function settle() {
  for (let i = 0; i < 3; i++) { settleBeforeCapture(); await tick(); }
}

async function open(t, mode) {
  window.__sceneSelectTest.clear();
  const source = fixture(4, THREE);
  if (mode === "solo") openSolo(t, source);
  else {
    adoptReplacement(migrateRows(source));
    assert.deepEqual(await shared.enter(), { ok: true });
    t.after(() => assert.deepEqual(shared.leave(), { ok: true }));
  }
  await settle();
  breakUndoGroup();
}

function focus(id = "r3", field = "audioText") {
  const cell = splitCell(id, field);
  cell.focus();
  setCellSelection(cell, 0, 0);
  return cell;
}

function press(key, options = { altKey: true }) {
  document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
}

function menu(action, id = "r3") {
  const more = document.querySelector(`#rows .row[data-id="${id}"] .row-more`);
  if (more.parentNode.querySelector(".row-menu").hidden) click(more);
  click(more.parentNode.querySelector(`[data-action="${action}"]`));
}

function click(target) {
  target.focus();
  for (const type of ["pointerdown", "mousedown", "mouseup", "click"]) {
    target.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, detail: 1 }));
  }
}

async function twoStep(first, second, moved) {
  first();
  await settle();
  assert.deepEqual(d.view(), BEFORE);
  assert.equal(d.hint("SB"), HELD);
  second();
  await settle();
  assert.deepEqual(d.view(), moved);
  assert.equal(sharedUndoRoute().actions.undo().ok, true);
  await settle();
  assert.deepEqual(d.view(), BEFORE);
}

const ROUTES = [
  ["Alt+Up", () => focus(), () => press("ArrowUp"), UP],
  ["Alt+Down", () => focus(), () => press("ArrowDown"), DOWN],
  ["Alt+Shift+Down", () => focus(), () => press("ArrowDown", { altKey: true, shiftKey: true }), DOWN],
  ["the row menu's Move up", () => {}, () => menu("move-up"), UP],
  ["the row menu's Move down", () => {}, () => menu("move-down"), DOWN],
  ["Alt+Up on a selection", () => d.select("r3"), () => d.alt("ArrowUp"), UP],
  ["Alt+Down on a selection of two beats", () => d.select("r2", "r3"), () => d.alt("ArrowDown"),
    { rows: ["r1", "r4", "r2", "r3"], scenes: ["Alpha:r1", "Charlie:r4"] }]
];

for (const mode of ["solo", "shared"]) {
  for (const [name, ready, act, moved] of ROUTES) {
    test(`${mode}: ${name} waits for a second press before a scene header goes`, async t => {
      await open(t, mode);
      ready();
      await twoStep(act, act, moved);
    });
  }

  test(`${mode}: Alt+Down in Visual never removes a header without a second press`, async t => {
    await open(t, mode);
    focus("r3", "visualText");
    press("ArrowDown");
    await settle();
    assert.deepEqual(d.view(), BEFORE);
    assert.equal(d.hint("SB"), HELD);
    press("ArrowDown");
    await settle();
    assert.deepEqual(d.view(), DOWN);
  });

  test(`${mode}: words still being typed do not use up the first press`, async t => {
    await open(t, mode);
    typeAt(focus(), 0, "x");
    press("ArrowDown");
    await settle();
    assert.deepEqual(d.view(), BEFORE);
    assert.equal(d.hint("SB"), HELD);
    press("ArrowDown");
    await settle();
    assert.deepEqual(d.view(), DOWN);
    assert.equal(currentDocument().rows.find(row => row.id === "r3").audioText, "xWords 2.");
  });

  test(`${mode}: a held Alt+Down or another key between the presses does not move the beat`, async t => {
    await open(t, mode);
    focus();
    press("ArrowDown");
    press("ArrowDown", { altKey: true, repeat: true });
    await settle();
    assert.deepEqual(d.view(), BEFORE);
    press("b", { ctrlKey: true });
    press("ArrowDown");
    await settle();
    assert.deepEqual(d.view(), BEFORE);
    assert.equal(d.hint("SB"), HELD);
  });

  test(`${mode}: a move that removes no header happens on the first press`, async t => {
    await open(t, mode);
    focus("r2");
    press("ArrowDown");
    await settle();
    assert.deepEqual(d.view(), { rows: ["r1", "r3", "r2", "r4"], scenes: BEFORE.scenes });
  });
}

async function checkCaretConfirmation(t, surface) {
  const writer = writerControls();
  if (surface === "writer") {
    writer.openWriter();
    t.after(writer.closeWriter);
  }
  const at = offset => {
    if (surface === "writer") {
      const point = { kind: "beat", rowId: "r3", offset };
      writer.writerFlowControl().place({ anchor: point, head: point });
    } else {
      setCellSelection(focus("r3", surface), offset, offset);
    }
  };
  const hint = () => surface === "writer"
    ? document.querySelector('#writer-doc [data-scene="SB"]').getAttribute("data-move-hint")
    : d.hint("SB");
  at(0);
  press("ArrowDown");
  await settle();
  assert.deepEqual(d.view(), BEFORE);
  assert.equal(hint(), HELD);
  press("ArrowDown", { altKey: true, repeat: true });
  await settle();
  assert.deepEqual(d.view(), BEFORE);
  at(1);
  press("ArrowDown");
  await settle();
  assert.deepEqual(d.view(), BEFORE);
  assert.equal(hint(), HELD);
  press("ArrowDown");
  await settle();
  assert.deepEqual(d.view(), DOWN);
}

for (const surface of ["audioText", "visualText", "writer"]) {
  testOnBothEditors(`solo: ${surface} requires two separate presses at the same caret`, async t => {
    openSoloDocument(migrateRows(fixture(4, THREE)));
    await settle();
    await checkCaretConfirmation(t, surface);
  });
  test(`shared: ${surface} requires two separate presses at the same caret`, async t => {
    await open(t, "shared");
    await checkCaretConfirmation(t, surface);
  });
}

for (const [name, ready, act] of ROUTES.filter(([name]) => name === "Alt+Down" || name.startsWith("the row menu's Move up"))) {
  test(`shared: a co-writer's edit between two presses of ${name} starts them again`, async t => {
    await open(t, "shared");
    ready();
    act();
    assert.equal(d.hint("SB"), HELD);
    assert.equal(shared.nativePeer.type("r1", 0, "Peer ").kind, "written");
    await settle();
    act();
    await settle();
    assert.deepEqual(d.view(), BEFORE);
    assert.equal(d.hint("SB"), HELD);
  });
}
