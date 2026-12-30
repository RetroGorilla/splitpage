import { bootApp, closeApp, need } from "./_app-boot.mjs";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { closeWorkspace } from "../bootstrap/wiring/ports/workspace.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { currentBrollRecords } from "../bootstrap/wiring/broll.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { applyMarkdownProject, buildMarkdownProject, buildSplitpageFile, parseMarkdownProject } from "../adapters/formats/project-file.ts";
import { parseSplitpageFile } from "../adapters/formats/splitpage-file.ts";
import { posToDom } from "../features/common/cell-dom.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);

const hook = window.__sharedTest;
const settled = () => new Promise(setImmediate);
const cellOf = (field, rowId = "r1") => need(`#rows .cell-editable[data-id="${rowId}"][data-field="${field}"]`);
const click = async cell => { cell.focus(); await settled(); };

function input(cell, from, to, inputType, data) {
  cell.focus();
  const start = posToDom(cell, from), end = posToDom(cell, to);
  document.getSelection().setBaseAndExtent(start.node, start.offset, end.node, end.offset);
  const event = new window.InputEvent("beforeinput", { inputType, data, bubbles: true, cancelable: true });
  Object.defineProperty(event, "getTargetRanges", { value: () => [document.getSelection().getRangeAt(0).cloneRange()] });
  assert.equal(cell.dispatchEvent(event), false);
  settleBeforeCapture();
}
const type = (cell, at, text) => Array.from(text).forEach((character, index) => input(cell, at + index, at + index, "insertText", character));

async function note(text) {
  await click(need("#btn-production"));
  need("#btn-production").click();
  await settled();
  need('#workspace .sheet-tab[data-view-id="broll"]').click();
  await settled();
  const box = need("#workspace .broll-sheet-notes-input");
  box.focus();
  box.value = text;
  box.dispatchEvent(new window.Event("input", { bubbles: true }));
  box.dispatchEvent(new window.Event("change", { bubbles: true }));
  box.blur();
  await settled();
  closeWorkspace();
  await settled();
}

const lines = () => currentBrollRecords().brollEntries().map(({ name, notes }) => [name, notes]);

test("deleting a line that two people closed leaves an empty cell, and the shot keeps its last description", async t => {
  adoptReplacement(migrateRows({ schema: 2, title: "Closed twice, deleted", paragraphsDecided: true, rows: [
    { id: "r1", audioText: "Pour the coffee", visualText: "" }, { id: "r2", audioText: "Other", visualText: "Wide" }
  ] }));
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { closeWorkspace(); if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true }); });
  type(cellOf("visualText"), 0, "B-roll: pier");
  await settled();
  hook.nativePeer.hold();
  await click(cellOf("audioText", "r2"));
  assert.equal(hook.nativePeer.closeBroll("r1").kind, "written");
  hook.nativePeer.deliver();
  await settled();
  input(cellOf("visualText"), cellOf("visualText").textContent.length, cellOf("visualText").textContent.length, "insertText", "s");
  await settled();
  input(cellOf("visualText"), 0, cellOf("visualText").textContent.length, "deleteContentBackward");
  await settled();
  assert.equal(cellOf("visualText").querySelector(".broll-key"), null);
  assert.equal(currentDocument().rows[0].visualText, "");
  assert.deepEqual(currentDocument().brollShots.map(shot => shot.name), ["piers"]);
  type(cellOf("visualText"), 0, "Rain");
  await settled();
  assert.equal(currentDocument().rows[0].visualText, "Rain");
  assert.deepEqual(hook.leave(), { ok: true });
});

test("notes on a line that two people closed are still there after saving and opening the script", async t => {
  adoptReplacement(migrateRows({ schema: 2, title: "Closed twice", paragraphsDecided: true, rows: [
    { id: "r1", audioText: "Pour the coffee", visualText: "" }, { id: "r2", audioText: "Other", visualText: "Wide" }
  ] }));
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { closeWorkspace(); if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true }); });
  type(cellOf("visualText"), 0, "B-roll: pier");
  await settled();
  hook.nativePeer.hold();
  await click(cellOf("audioText", "r2"));
  assert.equal(hook.nativePeer.closeBroll("r1").kind, "written");
  hook.nativePeer.deliver();
  await settled();
  assert.deepEqual(lines().map(([name]) => name), ["pier"]);
  input(cellOf("visualText"), 0, 1, "deleteContentBackward");
  await settled();
  input(cellOf("visualText"), 1, cellOf("visualText").textContent.length, "deleteContentBackward");
  await settled();
  type(cellOf("visualText"), cellOf("visualText").textContent.length, " quay");
  await settled();
  await note("Keep it low");
  type(cellOf("visualText"), cellOf("visualText").textContent.length, "side");
  await settled();
  const shown = lines(), saved = exportDocumentOf(currentDocument());
  assert.deepEqual(shown, [["quayside", "Keep it low"]]);
  const files = [
    migrateRows(parseSplitpageFile(buildSplitpageFile(saved))),
    await applyMarkdownProject(parseMarkdownProject(buildMarkdownProject(saved)), { noAsk: true })
  ];
  assert.deepEqual(hook.leave(), { ok: true });
  for (const file of files) {
    assert.equal(file.brollShots.length, 1);
    adoptReplacement(file);
    assert.deepEqual(lines(), shown);
  }
});
