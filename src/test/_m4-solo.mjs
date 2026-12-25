import test from "node:test";
import assert from "node:assert/strict";
import { setSoloFormat4Enabled, soloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { adoptReplacement, currentDocument, noteSessionEdit, projectedSession } from "../bootstrap/wiring/session-owner.ts";
import { activeBackend } from "../bootstrap/wiring/shared-session.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { confirmSavedNow } from "../bootstrap/wiring/save-owners.ts";
import { sharedUndoRoute, undoOwner } from "../bootstrap/wiring/undo.ts";
import { undoControl } from "../bootstrap/wiring/ports/editing.ts";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { splitCell } from "./_solo-format4.mjs";
import { createHeldDesktop, rightToday } from "./_m4-matrix.mjs";

export function script(title, extra) {
  return migrateRows(Object.assign({
    schema: 5, title: title, docId: "d" + "4".repeat(32),
    rows: [
      { id: "r1", visualText: "Wide", audioText: "One.", status: "todo" },
      { id: "r2", visualText: "Close", audioText: "Two.", status: "todo" }
    ]
  }, extra || {}));
}

export function splitpageFile(doc, name) {
  return new File([buildSplitpageFile(exportDocumentOf(doc))], name || "m4.splitpage", { lastModified: 1 });
}

export function useDocument(doc) {
  openSoloDocument(doc);
  undoOwner().flush();
  confirmSavedNow();
  return doc;
}

export function withHeldDesktop() {
  const fake = window.__desktopTest.makeFakeBackend();
  const held = createHeldDesktop(fake);
  window.__desktopTest.setBackend(held.desktop);
  return { fake: fake, held: held, restore: () => window.__desktopTest.restoreBackend() };
}

export function testOnBothEditors(title, run) {
  test(title, runOnBothEditors(run));
}

export function openSoloDocument(doc) {
  adoptReplacement(doc);
  assert.equal(projectedSession(), soloFormat4Enabled());
}

export function replay(direction = "undo") {
  const native = sharedUndoRoute();
  if (native) native.replay(direction);
  else undoControl[direction]();
}

export function holdDigest(t, count = 1) {
  const subtle = globalThis.crypto.subtle;
  const digest = subtle.digest.bind(subtle);
  const gates = Array.from({ length: count }, () => {
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    const { promise: released, resolve: release } = Promise.withResolvers();
    t.after(release);
    return { arrive, arrived, release, released };
  });
  let next = 0;
  t.mock.method(subtle, "digest", async (...args) => {
    if (args[1].byteLength === 68) {
      const gate = gates[next++];
      if (gate) { gate.arrive(); await gate.released; }
    }
    return digest(...args);
  });
  return gates;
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
