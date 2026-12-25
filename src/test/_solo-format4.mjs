import assert from "node:assert/strict";
import { createSessionCapabilities } from "../application/session/capabilities.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { setHome } from "../bootstrap/wiring/location-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { confirmSavedNow, setAutoSaveEnabled } from "../bootstrap/wiring/save-owners.ts";
import { adoptReplacement, currentDocument, projectedSession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { forceLeaveSharedSession, nativeEditorActive } from "../bootstrap/wiring/shared-session.ts";
import { setSoloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { breakUndoGroup, sharedUndoRoute, undoOwner } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

const allowed = () => ({ allowed: true });

export function standaloneCapabilities(edit = allowed) {
  return createSessionCapabilities("standalone", { edit, comment: allowed });
}

function reset() {
  writerControls().closeWriter();
  setSoloFormat4Enabled(false);
  if (sharedSession()) forceLeaveSharedSession();
  adoptReplacement(migrateRows({ title: "Standby", rows: [] }), standaloneCapabilities());
  setSoloFormat4Enabled(null);
  setHome("none");
  undoOwner().flush();
  confirmSavedNow();
}

export function openSolo(t, source, { capability = standaloneCapabilities(), format4 = true } = {}) {
  reset();
  setAutoSaveEnabled(false);
  t.after(reset);
  setSoloFormat4Enabled(format4);
  adoptReplacement(migrateRows(source), capability);
  assert.deepEqual([projectedSession(), sharedSession(), nativeEditorActive()], [format4, false, format4]);
  confirmSavedNow();
}

export async function settle() {
  for (let i = 0; i < 3; i++) { settleBeforeCapture(); await new Promise(resolve => setImmediate(resolve)); }
}

export async function openEditor(t, mode, source, { beforeLeave } = {}) {
  if (mode !== "shared") {
    openSolo(t, source, { format4: mode !== "legacy" });
    return;
  }
  adoptReplacement(migrateRows(source));
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  t.after(() => {
    beforeLeave?.();
    assert.deepEqual(window.__sharedTest.leave(), { ok: true });
  });
}

export function captureNotices(t) {
  const told = [];
  t.mock.method(notices, "show", (...args) => { told.push(args); });
  return told;
}

export const textOf = (id = "r1", field = "audioText") => currentDocument().rows.find(row => row.id === id)[field];

export function splitCell(id = "r1", field = "audioText") {
  const cell = document.querySelector(`#rows .cell-editable[data-id="${id}"][data-field="${field}"]`);
  assert.ok(cell);
  return cell;
}

export function typeAt(cell, at, text) {
  cell.focus();
  setCellSelection(cell, at, at);
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: text });
  Object.defineProperty(event, "getTargetRanges", { value: () => [range.cloneRange()] });
  if (!cell.dispatchEvent(event)) return;
  const node = document.createTextNode(text);
  range.insertNode(node);
  document.getSelection().setBaseAndExtent(node, text.length, node, text.length);
  cell.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
}

export function put(text) {
  const range = document.getSelection().getRangeAt(0);
  if (range.startContainer.nodeType === 3) {
    const node = range.startContainer, at = range.startOffset;
    node.insertData(at, text);
    document.getSelection().collapse(node, at + text.length);
    return;
  }
  const node = document.createTextNode(text);
  range.insertNode(node);
  document.getSelection().collapse(node, text.length);
}

export function compose(target, text) {
  target.focus();
  setCellSelection(target, target.textContent.length, target.textContent.length);
  target.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, cancelable: true, data: "" }));
  target.dispatchEvent(new window.CompositionEvent("compositionupdate", { bubbles: true, data: text }));
  target.dispatchEvent(new window.InputEvent("beforeinput", {
    bubbles: true, cancelable: true, inputType: "insertCompositionText", isComposing: true, data: text
  }));
  target.lastChild.data += text;
  target.dispatchEvent(new window.InputEvent("input", {
    bubbles: true, inputType: "insertCompositionText", isComposing: true, data: text
  }));
  return () => target.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: text }));
}

export function assertLegacyEditing(id = "r1") {
  assert.deepEqual([projectedSession(), nativeEditorActive(), sharedUndoRoute()], [false, false, null]);
  const before = textOf(id);
  undoOwner().flush();
  breakUndoGroup();
  const steps = undoOwner().sizes().undo;
  typeAt(splitCell(id), 0, "Z");
  undoOwner().flush();
  assert.equal(textOf(id), "Z" + before);
  assert.equal(undoOwner().sizes().undo, steps + 1);
  assert.equal(undoOwner().undo().ok, true);
  assert.equal(textOf(id), before);
}

export function assertFormat4Editing(flush, id = "r1") {
  assert.deepEqual([projectedSession(), sharedSession(), nativeEditorActive()], [true, false, true]);
  const before = textOf(id);
  flush();
  breakUndoGroup();
  typeAt(splitCell(id), 0, "Z");
  flush();
  assert.equal(textOf(id), "Z" + before);
  assert.equal(sharedUndoRoute().actions.undo().ok, true);
  assert.equal(textOf(id), before);
}
