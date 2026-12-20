import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSolo, splitCell, textOf, typeAt } from "./_solo-format4.mjs";
import { beatPos, caretAt } from "../core/flow/flow.ts";
import { toHtml } from "../core/text/html.ts";
import { scriptCellOf } from "../bootstrap/richtext.ts";
import { setHome } from "../bootstrap/wiring/location-owner.ts";
import { saveChanges, saveDoc, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument, liveSession } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const STAMP = "2020-01-01T00:00:00.000Z";
const cases = {
  "a comment inside a tag": { changes: true, html: 'Pour the <span class="tag-anchor" data-tag-cat="prop" data-tag-name="Camera" contenteditable="false">' +
    'Ca<span class="cmt-anchor" data-cmt="c1">mer</span>a</span> slowly' },
  "a literal angle bracket in a tag name": { changes: true,
    html: 'Pour the <span class="tag-anchor" data-tag-cat="prop" data-tag-name="Cam < 2" contenteditable="false">cam</span> slowly' },
  "a quoted tag name": { changes: false,
    html: 'Pour the <span class="tag-anchor" data-tag-cat="prop" data-tag-name="The &quot;big&quot; cam" contenteditable="false">big cam</span> slowly' },
  "a quoted person with a literal angle bracket": { changes: true,
    html: 'Pour the <span class="who-anchor" data-who="Ann &quot;<3&quot; Lee" contenteditable="false">@Ann "&lt;3" Lee</span> slowly' }
};

function load(t, html, field) {
  const other = field === "audioText" ? "visualText" : "audioText";
  openSolo(t, {
    schema: 2, title: "Leave untouched", paragraphsDecided: true,
    rows: [
      { id: "r1", [field]: html, [other]: "Plain", status: "todo", updatedAt: STAMP },
      { id: "r2", audioText: "Other", visualText: "Wide", status: "todo", updatedAt: STAMP }
    ],
    comments: html.includes("data-cmt") ? [{ id: "c1", rowId: "r1", field, anchorId: "c1", quotedText: "mer", kind: "anchor", text: "note", replies: [] }] : []
  });
  assert.equal(textOf("r1", field), html, "the fixture loads with its own markup");
  return { changes: saveChanges(), generation: liveSession().generation(), comments: JSON.stringify(currentDocument().comments) };
}

async function untouched(html, field, before) {
  settleBeforeCapture();
  assert.equal(textOf("r1", field), html);
  assert.equal(currentDocument().rows[0].updatedAt, STAMP);
  assert.deepEqual([saveChanges(), unsavedChanges(), liveSession().generation()], [before.changes, false, before.generation]);
  assert.equal(JSON.stringify(currentDocument().comments), before.comments);
  assert.equal(sharedUndoRoute().actions.undo().empty, true);
  const file = createHeldFileHandle({ name: "Untouched.splitpage", text: "" });
  setHome("file", { handle: file.handle, format: "splitpage", name: "Untouched.splitpage" });
  await saveDoc({ force: true });
  const saved = JSON.parse(file.text()).rows[0];
  assert.equal(saved[field], html);
  assert.equal(saved.updatedAt, STAMP);
  assert.equal(textOf("r1", field), html);
  assert.equal(sharedUndoRoute().actions.undo().empty, true);
}

const flow = () => writerControls().writerFlowControl();
const leaving = {
  "leaving its Split cell": ["audioText", () => {
    const cell = splitCell();
    cell.focus();
    setCellSelection(cell, 12, 12);
    splitCell("r2").focus();
  }],
  "leaving its Split visual cell": ["visualText", () => {
    const cell = splitCell("r1", "visualText");
    cell.focus();
    setCellSelection(cell, 12, 12);
    splitCell("r2").focus();
  }],
  "moving the Writer caret to another beat": ["audioText", () => {
    writerControls().openWriter();
    flow().place(caretAt(beatPos("r1", 12)));
    flow().place(caretAt(beatPos("r2", 2)));
  }],
  "opening and closing the Writer": ["audioText", () => {
    writerControls().openWriter();
    flow().place(caretAt(beatPos("r1", 12)));
    writerControls().closeWriter();
  }],
  "opening and closing the Visual box": ["visualText", () => {
    writerControls().openWriter();
    flow().openVisual("r1");
    const box = document.querySelector(".wr-flow-visual-box");
    assert.equal(box.hidden, false);
    document.querySelector(".wr-flow-visual-close").click();
    assert.equal(box.hidden, true);
  }]
};

for (const [name, { html, changes }] of Object.entries(cases)) {
  for (const [way, [field, leave]] of Object.entries(leaving)) {
    test(`solo Format 4: ${way} changes nothing in a cell with ${name}`, async t => {
      assert.equal(toHtml(scriptCellOf(html)) !== html, changes, "the case is stored as described");
      const before = load(t, html, field);
      leave();
      await untouched(html, field, before);
    });
  }

  test(`solo Format 4: a real edit of a cell with ${name} stores canonical markup, dirties the script and can be undone`, async t => {
    const before = load(t, html, "audioText");
    const canonical = toHtml(scriptCellOf(html));
    typeAt(splitCell(), 0, "X");
    settleBeforeCapture();
    assert.equal(textOf(), "X" + canonical);
    assert.notEqual(currentDocument().rows[0].updatedAt, STAMP);
    assert.equal(saveChanges(), before.changes + 1);
    assert.equal(unsavedChanges(), true);
    assert.equal(textOf("r2"), "Other");
    const file = createHeldFileHandle({ name: "Edited.splitpage", text: "" });
    setHome("file", { handle: file.handle, format: "splitpage", name: "Edited.splitpage" });
    await saveDoc({ force: true });
    assert.equal(JSON.parse(file.text()).rows[0].audioText, "X" + canonical);
    assert.equal(sharedUndoRoute().actions.undo().ok, true);
    assert.equal(textOf(), canonical);
    assert.equal(unsavedChanges(), true);
    assert.equal(sharedUndoRoute().actions.undo().empty, true);
  });
}

test("solo Format 4: an edit to one cell leaves the other cell's untouched markup alone", t => {
  const { html } = cases["a comment inside a tag"];
  load(t, html, "visualText");
  typeAt(splitCell(), 0, "X");
  settleBeforeCapture();
  assert.equal(textOf(), "XPlain");
  assert.equal(textOf("r1", "visualText"), html);
});
