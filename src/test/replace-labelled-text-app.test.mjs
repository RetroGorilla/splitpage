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

  for (const [name, expected] of [["typing", "x"], ["deleting", ""]]) {
    test(`${mode}: ${name} over a whole Visual cell that names a person applies and undoes in one step`, async t => {
      const show = await open(t, mode, "visualText", ANN);
      await press("visualText", name, 0, splitCell("r1", "visualText").textContent.length);
      await replaced(mode, "visualText", ANN, expected, name, show);
    });
  }
}

for (const name of ["typing", "deleting"]) {
  test(`solo: ${name} over a whole Visual cell with a B-roll label applies and undoes in one step`, async t => {
    const show = await open(t, "solo", "visualText", BROLL);
    await press("visualText", name, 0, splitCell("r1", "visualText").textContent.length);
    await replaced("solo", "visualText", BROLL, name === "typing" ? "x" : "", name, show);
  });

  test(`shared: ${name} over a B-roll label is refused with one message`, async t => {
    const show = await open(t, "shared", "visualText", BROLL);
    await press("visualText", name, 0, splitCell("r1", "visualText").textContent.length);
    assert.equal(textOf("r1", "visualText"), BROLL);
    assert.equal(hook.read().peer.rows[0].visualText, BROLL);
    assert.equal(show.mock.callCount(), 1);
  });
}
