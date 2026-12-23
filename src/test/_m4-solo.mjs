import test from "node:test";
import assert from "node:assert/strict";
import { setSoloFormat4Enabled, soloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { adoptReplacement, currentDocument, noteSessionEdit, projectedSession } from "../bootstrap/wiring/session-owner.ts";
import { activeBackend } from "../bootstrap/wiring/shared-session.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { splitCell } from "./_solo-format4.mjs";
import { rightToday } from "./_m4-matrix.mjs";

export function testOnBothEditors(title, run) {
  test(title, runOnBothEditors(run));
}

export function openSoloDocument(doc) {
  adoptReplacement(doc);
  assert.equal(projectedSession(), soloFormat4Enabled());
}

export function bothEditors(id, title, run) {
  rightToday(id, title, runOnBothEditors(run));
}

export function runOnBothEditors(run) {
  return async parent => {
    const previous = soloFormat4Enabled();
    for (const format4 of [false, true]) await parent.test(format4 ? "Format 4" : "legacy", async t => {
      setSoloFormat4Enabled(format4);
      t.after(() => setSoloFormat4Enabled(previous));
      await run(t);
      assert.equal(projectedSession(), format4, "the case finished on the requested editor");
    });
  };
}

export function replaceNarration(text, index = 0) {
  const row = currentDocument().rows[index];
  assert.equal(projectedSession(), soloFormat4Enabled());
  if (!soloFormat4Enabled()) {
    row.audioText = text;
    noteSessionEdit();
    return;
  }
  const cell = splitCell(row.id);
  cell.focus();
  setCellSelection(cell, 0, cell.textContent.length);
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: text });
  Object.defineProperty(event, "getTargetRanges", { value: () => [range.cloneRange()] });
  assert.equal(cell.dispatchEvent(event), false);
  assert.equal(activeBackend().flushForCapture(), null);
  assert.equal(currentDocument().rows[index].audioText, text);
}

export function renameScript(text) {
  if (!soloFormat4Enabled()) {
    currentDocument().title = text;
    noteSessionEdit();
    return;
  }
  const title = document.getElementById("doc-title");
  title.focus();
  title.select();
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: text });
  assert.equal(title.dispatchEvent(event), false);
  assert.equal(activeBackend().flushForCapture(), null);
  assert.equal(currentDocument().title, text);
}
