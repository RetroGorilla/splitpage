import assert from "node:assert/strict";
import { after } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSoloDocument, replay, testOnBothEditors } from "./_m4-solo.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { scriptCellOf } from "../bootstrap/richtext.ts";
import { appActions } from "../bootstrap/wiring/ports/actions.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { beatPos, logicalText } from "../core/flow/flow.ts";
import { cellLength } from "../core/text/runs.ts";

window.scrollTo = () => {};
window.Element.prototype.getClientRects = () => [{ left: 0, right: 4, top: 0, bottom: 10, width: 4, height: 10 }];
window.Range.prototype.getClientRects = window.Element.prototype.getClientRects;
await bootApp(undefined, { onboarded: true });
after(closeApp);

const get = id => document.getElementById(id);
const texts = () => currentDocument().rows.map(row => row.audioText);
const ports = { cells: scriptCellOf, newId: () => "unused", hasVisual: () => false };

function open(t, rows, comments = []) {
  openSoloDocument(migrateRows({ schema: 5, title: "Replace across beats", paragraphsDecided: true, rows, comments }));
  writerControls().openWriter();
  t.after(() => { get("find-close").click(); writerControls().closeWriter(); });
  assert.equal(appActions.invoke("find", "shortcut").kind, "ran");
}

function find(words) {
  const input = get("find-input");
  input.value = words;
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  return get("find-count").textContent;
}

function copied() {
  const doc = currentDocument(), first = doc.rows[0], last = doc.rows.at(-1);
  return logicalText({ rows: doc.rows, sections: doc.sections, comments: [] },
    { anchor: beatPos(first.id, 0), head: beatPos(last.id, cellLength(scriptCellOf(last.audioText))) }, ports);
}

function metadata() {
  return currentDocument().rows.map(({ id, visualText, status, paragraphStart }) => ({ id, visualText, status, paragraphStart }));
}

for (const button of ["find-replace", "find-replace-all"]) {
  for (const [end, text, expected] of [["fox.", "cat", "The cat."], ["foxes", "box", "The boxes"], ["fox, he said", "cat", "The cat, he said"]]) {
    testOnBothEditors(`${button} across beats reads and copies as ${expected}`, t => {
      open(t, [
        { id: "r1", audioText: "The red", visualText: "Wide", status: "shot" },
        { id: "r2", audioText: end, visualText: "Close", status: "ready" }
      ]);
      const before = metadata();
      assert.equal(find("red fox"), "1 of 1");
      get("replace-input").value = text;
      get(button).click();
      const after = texts();
      assert.equal(copied(), expected);
      assert.equal(find(expected), "1 of 1");
      assert.equal(find(`The ${text} ${end.slice(3)}`), "No matches");
      assert.deepEqual(metadata(), before);
      replay("undo");
      assert.deepEqual(texts(), ["The red", end]);
      assert.deepEqual(metadata(), before);
      replay("redo");
      assert.deepEqual(texts(), after);
    });
  }
}

testOnBothEditors("a comment on the text beside a replaced phrase stays on that text, through undo", t => {
  open(t, [
    { id: "r1", audioText: "The red", visualText: "" },
    { id: "r2", audioText: 'fox<span class="cmt-anchor" data-cmt="c1">es</span> ran', visualText: "" }
  ], [{ id: "c1", rowId: "r2", field: "audioText", body: "Why?", author: "Ann", createdAt: "2026-01-01T00:00:00.000Z" }]);
  const comment = () => currentDocument().comments.map(({ id, rowId, body }) => ({ id, rowId, body }));
  assert.equal(find("red fox"), "1 of 1");
  get("replace-input").value = "box";
  get("find-replace").click();
  assert.deepEqual(texts().map(html => html.replace(/<span[^>]*>/g, "[").replace(/<\/span>/g, "]")), ["The box[es]", " ran"]);
  assert.deepEqual(comment(), [{ id: "c1", rowId: "r1", body: "Why?" }]);
  replay("undo");
  assert.equal(copied(), "The red foxes ran");
  assert.deepEqual(comment(), [{ id: "c1", rowId: "r2", body: "Why?" }]);
});
