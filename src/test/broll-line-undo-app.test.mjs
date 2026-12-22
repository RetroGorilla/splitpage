import { bootApp, closeApp } from "./_app-boot.mjs";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { posToDom } from "../features/common/cell-dom.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const settled = () => new Promise(setImmediate);
const cellOf = (field, rowId = "r1") => {
  const cell = document.querySelector(`#rows .cell-editable[data-id="${rowId}"][data-field="${field}"]`);
  assert.ok(cell);
  return cell;
};

const KEYED = '<span class="broll-key" data-broll-id="bs1" contenteditable="false">B-roll:</span> drone';

async function open(t, shared, visualText = "") {
  writerControls().closeWriter();
  adoptReplacement(migrateRows({ schema: 2, title: "B-roll line", paragraphsDecided: true, rows: [
    { id: "r1", audioText: "Pour the coffee", visualText }, { id: "r2", audioText: "Other", visualText: "Wide" }
  ], brollShots: visualText === KEYED ? [{ id: "bs1", name: "drone", status: "shot", notes: "Dawn", origin: "script" }] : [] }));
  if (!shared) return;
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true }); });
}

function type(cell, at, characters) {
  cell.focus();
  const point = posToDom(cell, at);
  document.getSelection().setBaseAndExtent(point.node, point.offset, point.node, point.offset);
  for (const character of characters) {
    const event = new window.InputEvent("beforeinput", { inputType: "insertText", data: character, bubbles: true, cancelable: true });
    Object.defineProperty(event, "getTargetRanges", { value: () => [document.getSelection().getRangeAt(0).cloneRange()] });
    assert.equal(document.activeElement.dispatchEvent(event), false);
  }
  settleBeforeCapture();
}

async function press(key, extra = {}) {
  const event = new window.KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true, ...extra });
  document.activeElement.dispatchEvent(event);
  await settled();
}
const undo = () => press("z");
const redo = () => press("Z", { shiftKey: true });

const plain = html => html.replace(/<[^>]+>/g, "");
const script = () => currentDocument().rows.map(row => [plain(row.visualText ?? ""), plain(row.audioText)]);
const shots = () => currentDocument().brollShots.map(shot => [shot.id, shot.name]);

async function pressUntil(step, done) {
  for (let count = 1; count <= 20; count++) {
    await step();
    if (done()) return count;
  }
  assert.fail("still not there after 20 presses: " + JSON.stringify(script()));
}

for (const shared of [false, true]) {
  const mode = shared ? "shared" : "own script";

  test(`${mode}: redo after undoing past a B-roll line brings back what was written after it`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll: drone");
    await press("Enter");
    const added = currentDocument().rows[1].id;
    type(cellOf("visualText", added), 0, "New picture");
    const written = script(), named = shots();
    assert.deepEqual(written, [["B-roll: drone", "Pour the coffee"], ["New picture", ""], ["Wide", "Other"]]);
    assert.deepEqual(named.map(([, name]) => name), ["drone"]);

    const presses = await pressUntil(undo, () => script()[0][0] === "");
    assert.deepEqual(script(), [["", "Pour the coffee"], ["Wide", "Other"]]);
    for (let i = 0; i < presses; i++) await redo();
    assert.deepEqual([script(), shots()], [written, named]);
  });

  test(`${mode}: a click elsewhere after undoing past a B-roll line keeps the redo steps`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll: drone");
    cellOf("audioText", "r2").focus();
    await settled();
    type(cellOf("audioText", "r2"), 5, " words");
    await settled();
    const written = script(), named = shots();
    assert.deepEqual(written, [["B-roll: drone", "Pour the coffee"], ["Wide", "Other words"]]);
    assert.deepEqual(named.map(([, name]) => name), ["drone"]);

    const presses = await pressUntil(undo, () => shots().length === 0);
    assert.deepEqual(script(), [["B-roll: drone", "Pour the coffee"], ["Wide", "Other"]]);
    cellOf("visualText").focus();
    await settled();
    cellOf("audioText", "r2").focus();
    await settled();
    assert.deepEqual(shots(), []);
    for (let i = 0; i < presses; i++) await redo();
    assert.deepEqual([script(), shots()], [written, named]);
  });

  test(`${mode}: a B-roll line cut short by undo still gets its shot when the cell is left`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll: drone shot");
    await undo();
    assert.deepEqual([script()[0][0].trim(), shots()], ["B-roll: drone", []]);
    cellOf("audioText", "r2").focus();
    await settled();
    assert.deepEqual(shots().map(([, name]) => name), ["drone"]);
  });

  test(`${mode}: one undo takes a letter out of a B-roll line that was left, and one redo brings it back`, async t => {
    await open(t, shared, KEYED);
    const before = shots();
    type(cellOf("visualText"), 7, "s");
    cellOf("audioText", "r2").focus();
    await settled();
    const edited = shots();
    if (!shared) assert.deepEqual(edited, [[before[0][0], "drones"]]);
    type(cellOf("audioText", "r2"), 5, "!");
    await undo();
    assert.deepEqual([script(), shots()], [[["B-roll: drones", "Pour the coffee"], ["Wide", "Other"]], edited]);
    await undo();
    assert.deepEqual([script(), shots()], [[["B-roll: drone", "Pour the coffee"], ["Wide", "Other"]], before]);
    await redo();
    assert.deepEqual([script(), shots()], [[["B-roll: drones", "Pour the coffee"], ["Wide", "Other"]], edited]);
    await redo();
    assert.deepEqual([script(), shots()], [[["B-roll: drones", "Pour the coffee"], ["Wide", "Other!"]], edited]);
  });

  test(`${mode}: a click elsewhere after undoing one word of a B-roll line keeps the redo step`, async t => {
    await open(t, shared, KEYED);
    type(cellOf("visualText"), 7, " over town");
    cellOf("audioText", "r2").focus();
    await settled();
    await undo();
    assert.equal(script()[0][0].trim(), "B-roll: drone over");
    cellOf("visualText").focus();
    await settled();
    cellOf("audioText", "r2").focus();
    await settled();
    if (!shared) assert.deepEqual(shots().map(([, name]) => name), ["drone over"]);
    await redo();
    assert.equal(script()[0][0], "B-roll: drone over town");
    if (!shared) assert.deepEqual(shots().map(([, name]) => name), ["drone over town"]);
  });

  test(`${mode}: a B-roll line left plain by redo keeps later redo steps and gets its shot when the cell is next left`, async t => {
    await open(t, shared);
    type(cellOf("visualText"), 0, "B-roll: drone");
    await press("Enter");
    type(cellOf("visualText", currentDocument().rows[1].id), 0, "New picture");
    await pressUntil(undo, () => script()[0][0] === "");
    await pressUntil(redo, () => script().length === 3);
    assert.deepEqual(shots(), []);

    type(cellOf("visualText", currentDocument().rows[1].id), 0, "Other picture");
    const written = script();
    assert.deepEqual(written, [["B-roll: drone", "Pour the coffee"], ["Other picture", ""], ["Wide", "Other"]]);
    const presses = await pressUntil(undo, () => script().length === 2);
    assert.equal(document.activeElement, cellOf("visualText"));
    for (let i = 0; i < presses; i++) await redo();
    assert.deepEqual([script(), shots()], [written, []]);

    cellOf("visualText").focus();
    await settled();
    cellOf("audioText", "r2").focus();
    await settled();
    assert.deepEqual(shots().map(([, name]) => name), ["drone"]);
  });
}
