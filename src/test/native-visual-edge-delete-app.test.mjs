import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo, splitCell } from "./_solo-format4.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { adoptReplacement, currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { undoOwner } from "../bootstrap/wiring/undo.ts";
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
const pairs = () => currentDocument().rows.map(row => [row.audioText, row.visualText]);
const ROWS = [
  { id: "r1", audioText: "One", visualText: "Wide" },
  { id: "r2", audioText: "Two", visualText: "Close" },
  { id: "r3", audioText: "Three", visualText: "" }
];

async function settle(mode) {
  for (let i = 0; i < 3; i++) {
    if (mode === "legacy") undoOwner().flush();
    else settleBeforeCapture();
    await tick();
  }
}

async function open(t, mode) {
  const source = { schema: 5, title: "Edges", paragraphsDecided: true, rows: ROWS.map(row => ({ status: "todo", paragraphStart: true, ...row })) };
  if (mode !== "shared") openSolo(t, source, { format4: mode === "solo" });
  else {
    adoptReplacement(migrateRows(source));
    assert.deepEqual(await shared.enter(), { ok: true });
    t.after(() => assert.deepEqual(shared.leave(), { ok: true }));
  }
  await settle(mode);
  const told = [];
  t.mock.method(notices, "show", (...args) => { told.push(args); });
  return told;
}

function deleteAt(id, at, key, inputType, targets) {
  const cell = splitCell(id, "visualText");
  cell.focus();
  setCellSelection(cell, at, at);
  const caret = document.getSelection().getRangeAt(0).cloneRange();
  cell.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const input = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType });
  if (targets) Object.defineProperty(input, "getTargetRanges", { value: () => targets === "caret" ? [caret] : [] });
  cell.dispatchEvent(input);
}

const GESTURES = [
  ["Backspace at the start of a Visual cell", "r2", 0, "Backspace", "deleteContentBackward"],
  ["Backspace at the start of an empty Visual cell", "r3", 0, "Backspace", "deleteContentBackward"],
  ["Ctrl+Backspace at the start of a Visual cell", "r2", 0, "Backspace", "deleteWordBackward"],
  ["Delete at the end of a Visual cell", "r1", 4, "Delete", "deleteContentForward"]
];

for (const mode of ["legacy", "solo", "shared"]) for (const [name, id, at, key, inputType] of GESTURES) {
  for (const targets of [null, "none", "caret"]) {
    test(`${mode}: ${name} changes nothing and says nothing (target ranges: ${targets ?? "unsupported"})`, async t => {
      const told = await open(t, mode);
      const before = pairs();
      deleteAt(id, at, key, inputType, targets);
      await settle(mode);
      assert.deepEqual(pairs(), before);
      assert.deepEqual(told, []);
    });
  }
}
