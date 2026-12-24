import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo, splitCell, textOf } from "./_solo-format4.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { forceLeaveSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const label = words => '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Mug" contenteditable="false">' + words + "</span>";
const MUG = "On " + label("Mug") + " now";
const ANN = 'On <span class="who-anchor" data-who="Ann" contenteditable="false">@Ann</span> now';
const BROLL = '<span class="broll-key" data-broll-id="bs1" contenteditable="false">B-roll:</span> Wide';

const PRESSES = {
  typing: () => ["beforeinput", "InputEvent", { inputType: "insertText", data: "x" }],
  deleting: () => ["beforeinput", "InputEvent", { inputType: "deleteContentBackward" }],
  "a line break": () => ["beforeinput", "InputEvent", { inputType: "insertLineBreak" }],
  "splitting the beat": () => ["keydown", "KeyboardEvent", { key: "Enter", altKey: true }],
  bold: () => ["keydown", "KeyboardEvent", { key: "b", ctrlKey: true }]
};

async function open(t, mode, field, html) {
  const source = {
    schema: 5, title: "Labels", paragraphsDecided: true,
    rows: [{ id: "r1", audioText: field === "audioText" ? html : "Hello", visualText: field === "visualText" ? html : "" }],
    people: [{ id: "p1", name: "Ann" }],
    productionTags: [{ id: "t1", cat: "prop", name: "Mug", owner: "", notes: "", status: "needed" }],
    brollShots: html === BROLL ? [{ id: "bs1", name: "Wide", desc: "", status: "unshot", origin: "script", props: [] }] : []
  };
  if (mode === "solo") openSolo(t, source);
  else {
    adoptReplacement(migrateRows(source));
    assert.deepEqual(await hook.enter(), { ok: true });
    t.after(() => { if (sharedSession() && !hook.leave().ok) forceLeaveSharedSession(); });
  }
  return t.mock.method(notices, "show", () => {});
}

async function press(field, name, from, to) {
  const cell = splitCell("r1", field);
  cell.focus();
  setCellSelection(cell, from, to);
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const [type, kind, init] = PRESSES[name]();
  const event = new window[kind](type, { bubbles: true, cancelable: true, ...init });
  if (type === "beforeinput") Object.defineProperty(event, "getTargetRanges", { value: () => [range.cloneRange()] });
  cell.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  await delay(60);
}

async function replaced(mode, field, before, expected, name, show) {
  assert.equal(textOf("r1", field), expected);
  if (mode === "shared") assert.equal(hook.read().peer.rows[0][field], expected);
  assert.equal(currentDocument().productionTags.length, 1);
  assert.equal(currentDocument().rows.length, name === "splitting the beat" ? 2 : 1);
  assert.equal(show.mock.callCount(), 0);
  assert.equal(sharedUndoRoute().actions.undo().ok, true);
  assert.equal(textOf("r1", field), before);
  assert.equal(currentDocument().rows.length, 1);
}

const OVER_TAG = {
  typing: "On x now", deleting: "On  now", "a line break": "On <br> now", "splitting the beat": "On ",
  bold: "On " + label("<strong>Mug</strong>") + " now"
};

for (const mode of ["solo", "shared"]) {
  for (const field of ["audioText", "visualText"]) for (const [name, expected] of Object.entries(OVER_TAG)) {
    test(`${mode}: ${name} over a whole tag in ${field} applies and undoes in one step`, async t => {
      const show = await open(t, mode, field, MUG);
      await press(field, name, 3, 6);
      await replaced(mode, field, MUG, expected, name, show);
    });
  }

  for (const [holds, html] of [["names a person", ANN], ["has a B-roll label", BROLL]]) for (const [name, expected] of [["typing", "x"], ["deleting", ""]]) {
    test(`${mode}: ${name} over a whole Visual cell that ${holds} applies and undoes in one step`, async t => {
      const show = await open(t, mode, "visualText", html);
      const shots = JSON.stringify(currentDocument().brollShots);
      await press("visualText", name, 0, splitCell("r1", "visualText").textContent.length);
      await replaced(mode, "visualText", html, expected, name, show);
      assert.equal(JSON.stringify(currentDocument().brollShots), shots);
    });
  }
}

const writerBeat = () => document.querySelector('#writer-doc .wr-beat[data-id="r1"]');
const SURFACES = {
  "Split narration": { field: "audioText", cell: () => splitCell("r1", "audioText") },
  "Split visual": { field: "visualText", cell: () => splitCell("r1", "visualText") },
  "Writer narration": { field: "audioText", writer: true, cell: writerBeat }
};

function typeAtEnd(target, cell, text) {
  setCellSelection(cell, cell.textContent.length, cell.textContent.length);
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: text });
  Object.defineProperty(event, "getTargetRanges", { value: () => [range.cloneRange()] });
  assert.equal(target.dispatchEvent(event), false);
}

// why: a keyboard that composes replaces the selection itself, and no key press says which letters it wrote
async function composeOver(target, text) {
  const fire = (kind, type, init) => target.dispatchEvent(new window[kind](type, { bubbles: true, ...init }));
  if (!fire("CompositionEvent", "compositionstart", { cancelable: true, data: "" })) return;
  fire("CompositionEvent", "compositionupdate", { data: text });
  fire("InputEvent", "beforeinput", { inputType: "insertCompositionText", isComposing: true, data: text });
  const selection = document.getSelection(), range = selection.getRangeAt(0), node = document.createTextNode(text);
  range.deleteContents();
  range.insertNode(node);
  selection.collapse(node, text.length);
  fire("InputEvent", "input", { inputType: "insertCompositionText", isComposing: true, data: text });
  fire("CompositionEvent", "compositionend", { data: text });
  await delay(60);
}

for (const mode of ["solo", "shared"]) for (const [name, { field, writer, cell }] of Object.entries(SURFACES)) {
  // why: the Visual field saves each key at once, so it never holds typing back
  for (const typed of field === "visualText" ? [""] : ["", "!"]) {
    test(`${mode}: composing over a whole tag in ${name}${typed ? " after unsaved typing" : ""} replaces it`, async t => {
      const show = await open(t, mode, field, MUG);
      if (writer) writerControls().openWriter();
      const target = writer ? document.getElementById("writer-doc") : cell();
      target.focus();
      if (typed) typeAtEnd(target, cell(), typed);
      setCellSelection(cell(), 3, 6);
      await composeOver(target, "x");
      await replaced(mode, field, MUG + typed, OVER_TAG.typing + typed, "typing", show);
    });
  }
}
