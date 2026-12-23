import { bootApp, closeApp } from "./_app-boot.mjs";
import { after } from "node:test";
import test from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { closeWorkspace } from "../bootstrap/wiring/ports/workspace.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { openSoloDocument, replaceNarration, testOnBothEditors } from "./_m4-solo.mjs";
import { rowSlots } from "../core/document/gallery.ts";
import { intern } from "../adapters/storage/02c-blobs.ts";
import { posToDom } from "../features/common/cell-dom.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const settled = () => new Promise(setImmediate);
const need = selector => { const el = document.querySelector(selector); assert.ok(el, selector); return el; };
const cellOf = (field, rowId = "r1") => need(`#rows .cell-editable[data-id="${rowId}"][data-field="${field}"]`);
const picture = salt => intern(new Uint8Array([0xFF, 0xD8, 0xFF, 0xC0, 0, 17, 8, 0, 20, 0, 20, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, salt, 0xFF, 0xD9]));

function scripted(visualText = "Wide") {
  const [first, ...more] = [1, 2, 3].map(picture);
  return migrateRows({ schema: 5, title: "Held gallery", paragraphsDecided: true, rows: [
    { id: "r1", audioText: "Pour the coffee", visualText, imageRef: first, moreImages: more.map(imageRef => ({ imageRef })) },
    { id: "r2", audioText: "Other", visualText: "Cup" }
  ] });
}

const pictures = () => rowSlots(currentDocument().rows[0]).length;
const gallery = () => need("#gallery-modal");

async function key(name, extra = {}) {
  const event = new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...extra });
  document.activeElement.dispatchEvent(event);
  await settled();
}
const undo = () => key("z", { ctrlKey: true });
const redo = () => key("y", { ctrlKey: true });

async function openGallery(t) {
  need('#rows .row[data-id="r1"] .scene-gallery-tile').click();
  await settled();
  assert.equal(gallery().hidden, false);
  t.after(() => { if (!gallery().hidden) need("#gallery-close").click(); });
}

async function closeGallery() {
  need("#gallery-close").click();
  await settled();
}

const clearToasts = () => document.querySelectorAll("#toast-host .toast").forEach(toast => toast.remove());

async function toastUndo() {
  need("#toast-host .toast:not(.is-leaving) .toast-action").click();
  await settled();
}

testOnBothEditors("Undo in the gallery takes back what was changed in it and nothing typed before", async t => {
  openSoloDocument(scripted());
  replaceNarration("Typed before", 1);
  await openGallery(t);
  await undo();
  assert.equal(currentDocument().rows[1].audioText, "Typed before");
  await key("Delete");
  assert.equal(pictures(), 2);
  await undo();
  assert.equal(pictures(), 3);
  await undo();
  assert.equal(currentDocument().rows[1].audioText, "Typed before");
});

testOnBothEditors("Undo still answers after an older message's Undo and a Redo in the gallery", async t => {
  openSoloDocument(scripted());
  replaceNarration("Typed before", 1);
  clearToasts();
  await openGallery(t);
  await key("Delete");
  await closeGallery();
  await openGallery(t);
  await toastUndo();
  assert.equal(pictures(), 3);
  await redo();
  assert.equal(pictures(), 2);
  await undo();
  assert.equal(pictures(), 3);
  await undo();
  assert.equal(currentDocument().rows[1].audioText, "Typed before");
});

test("a gallery left open while sharing starts can undo what is changed in it", async t => {
  adoptReplacement(scripted());
  await openGallery(t);
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true }); });
  await settled();
  assert.equal(gallery().hidden, false);
  need('#gallery-modal .scene-gallery-grid-tile.is-selected').focus();
  await key("Delete");
  assert.equal(pictures(), 2);
  await undo();
  assert.equal(pictures(), 3);
});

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

async function leaveCell() {
  cellOf("audioText", "r2").focus();
  await settled();
}

async function tickAndNote(t, text) {
  t.after(closeWorkspace);
  const press = async selector => { need(selector).focus(); await settled(); need(selector).click(); await settled(); };
  await press("#btn-production");
  await press('#workspace .sheet-tab[data-view-id="broll"]');
  await press("#workspace .broll-sheet-filmed");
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

test("Undo in the gallery keeps a shot whose name was deleted by hand, with its tick and note", async t => {
  adoptReplacement(scripted(""));
  type(cellOf("visualText"), 0, "B-roll: ");
  await leaveCell();
  type(cellOf("visualText"), 2, "drone");
  await leaveCell();
  await tickAndNote(t, "Dawn");
  const cell = cellOf("visualText");
  cell.focus();
  const from = posToDom(cell, 1), to = posToDom(cell, cell.textContent.length - "B-roll:".length + 1);
  document.getSelection().setBaseAndExtent(from.node, from.offset, to.node, to.offset);
  const event = new window.InputEvent("beforeinput", { inputType: "deleteContentBackward", bubbles: true, cancelable: true });
  Object.defineProperty(event, "getTargetRanges", { value: () => [document.getSelection().getRangeAt(0).cloneRange()] });
  assert.equal(cell.dispatchEvent(event), false);
  settleBeforeCapture();
  await leaveCell();
  const shots = () => currentDocument().brollShots.map(shot => [shot.name, shot.status, shot.notes]);
  assert.deepEqual(shots(), [["drone", "shot", "Dawn"]]);
  await openGallery(t);
  await key("Delete");
  await undo();
  assert.equal(pictures(), 3);
  assert.deepEqual(shots(), [["drone", "shot", "Dawn"]]);
});
