import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { saveChanges } from "../bootstrap/wiring/save-owners.ts";
import { undoOwner } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { beatPos, caretAt } from "../core/flow/flow.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const TAGGED = 'Pour the <span class="tag-anchor" data-tag-cat="prop" data-tag-name="Camera" contenteditable="false">' +
  'Ca<span class="cmt-anchor" data-cmt="c1">mer</span>a</span> slowly';
const STAMP = "2020-01-01T00:00:00.000Z";

function load(field) {
  writerControls().closeWriter();
  const other = field === "audioText" ? "visualText" : "audioText";
  adoptReplacement(migrateRows({ schema: 2, title: "Leave untouched", paragraphsDecided: true, rows: [
    { id: "r1", [field]: TAGGED, [other]: "Plain", status: "todo", updatedAt: STAMP },
    { id: "r2", audioText: "Other", visualText: "Wide", status: "todo", updatedAt: STAMP }
  ], comments: [{ id: "c1", rowId: "r1", field, anchorId: "c1", quotedText: "mer", kind: "anchor", text: "note", replies: [] }] }));
  undoOwner().flush();
  assert.equal(currentDocument().rows[0][field], TAGGED, "the fixture loads with its comment inside the tag");
  return { changes: saveChanges(), undo: undoOwner().sizes() };
}

function untouched(field, before) {
  undoOwner().flush();
  const row = currentDocument().rows[0];
  assert.equal(row[field], TAGGED, "the stored text is unchanged");
  assert.equal(row.updatedAt, STAMP, "the row is not stamped");
  assert.equal(saveChanges(), before.changes, "the script is not marked as changed");
  assert.deepEqual(undoOwner().sizes(), before.undo, "no undo step is added");
  assert.deepEqual(currentDocument().comments.map(c => [c.id, c.rowId, c.field]), [["c1", "r1", field]]);
}

function typeAt(cell, at, value) {
  cell.focus(); setCellSelection(cell, at, at);
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const before = new window.InputEvent("beforeinput", { inputType: "insertText", data: value, bubbles: true, cancelable: true });
  Object.defineProperty(before, "getTargetRanges", { value: () => [range.cloneRange()] });
  if (!cell.dispatchEvent(before)) return;
  range.deleteContents();
  const text = document.createTextNode(value); range.insertNode(text);
  document.getSelection().setBaseAndExtent(text, value.length, text, value.length);
  cell.dispatchEvent(new window.InputEvent("input", { inputType: "insertText", data: value, bubbles: true }));
}

test("Writer: moving the caret away from an untouched beat with a comment inside a tag changes nothing", () => {
  const before = load("audioText");
  writerControls().openWriter();
  const flow = writerControls().writerFlowControl();
  flow.place(caretAt(beatPos("r1", 12)));
  flow.place(caretAt(beatPos("r2", 2)));
  untouched("audioText", before);
  const mark = document.querySelector('.wr-beat[data-id="r1"] .cmt-anchor[data-cmt="c1"]');
  assert.ok(mark, "the comment still shows in the beat");
  assert.match(mark.textContent, /mer/);
});

test("Writer: closing the Writer from an untouched beat with a comment inside a tag changes nothing", () => {
  const before = load("audioText");
  writerControls().openWriter();
  writerControls().writerFlowControl().place(caretAt(beatPos("r1", 12)));
  writerControls().closeWriter();
  untouched("audioText", before);
});

test("Writer: closing an untouched visual box with a comment inside a tag changes nothing", () => {
  const before = load("visualText");
  writerControls().openWriter();
  writerControls().writerFlowControl().openVisual("r1");
  assert.ok(document.querySelector(".wr-flow-visual-text"));
  document.querySelector(".wr-flow-visual-close").click();
  untouched("visualText", before);
});

test("split view: leaving an untouched cell with a comment inside a tag changes nothing", () => {
  const before = load("audioText");
  const cell = document.querySelector('.cell-editable[data-id="r1"][data-field="audioText"]');
  assert.ok(cell);
  cell.focus();
  setCellSelection(cell, 12, 12);
  document.querySelector('.cell-editable[data-id="r2"][data-field="audioText"]').focus();
  untouched("audioText", before);
  const mark = cell.querySelector('.cmt-anchor[data-cmt="c1"]');
  assert.ok(mark, "the comment still shows in the cell");
});

test("split view: a real edit of that cell still stores its text, with the comment kept", () => {
  const before = load("audioText");
  const cell = document.querySelector('.cell-editable[data-id="r1"][data-field="audioText"]');
  typeAt(cell, 0, "X");
  document.querySelector('.cell-editable[data-id="r2"][data-field="audioText"]').focus();
  settleBeforeCapture();
  const row = currentDocument().rows[0];
  assert.match(row.audioText, /^XPour the /);
  assert.match(row.audioText, /data-cmt="c1"/);
  assert.notEqual(row.updatedAt, STAMP);
  assert.ok(saveChanges() > before.changes);
});
