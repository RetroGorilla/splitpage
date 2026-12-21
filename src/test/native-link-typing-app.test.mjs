import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo, splitCell } from "./_solo-format4.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { beatPos } from "../core/flow/flow.ts";
import { breakUndoGroup, sharedUndoRoute, undoOwner } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
window.scrollTo = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const shared = window.__sharedTest;
const link = text => '<a href="https://e.test/" target="_blank" rel="noopener">' + text + "</a>";
const MID = "Gamma " + link("three") + " end";
const tick = () => new Promise(resolve => setImmediate(resolve));
const shown = html => html.replace(/&nbsp;|\u00a0/g, " ");
const audio = () => currentDocument().rows.find(row => row.id === "r1").audioText;

async function settle() {
  for (let i = 0; i < 3; i++) { settleBeforeCapture(); await tick(); }
}

async function open(t, mode, audioText) {
  const source = { schema: 5, title: "Links", paragraphsDecided: true,
    rows: [{ id: "r1", audioText, visualText: "Wide", status: "todo", paragraphStart: true }, { id: "r2", audioText: "Next", status: "todo" }] };
  if (mode === "solo") openSolo(t, source);
  else {
    adoptReplacement(migrateRows(source));
    assert.deepEqual(await shared.enter(), { ok: true });
    t.after(() => {
      writerControls().closeWriter();
      assert.deepEqual(shared.leave(), { ok: true });
    });
  }
  await settle();
  breakUndoGroup();
}

function type(from, to, data) {
  const cell = splitCell("r1");
  cell.focus();
  setCellSelection(cell, from, to);
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data });
  Object.defineProperty(event, "getTargetRanges", { value: () => [range.cloneRange()] });
  assert.equal(cell.dispatchEvent(event), false, "the native editor takes the keystroke");
}

async function expectAudio(mode, expected) {
  await settle();
  assert.equal(shown(audio()), expected);
  if (mode === "shared") {
    const read = shared.read();
    assert.deepEqual(read.peer, read.app);
  }
}

const CASES = [
  ["a letter typed inside a link joins it", MID, 9, 9, "c", "Gamma " + link("thrcee") + " end"],
  ["a space typed inside a link joins it", MID, 8, 8, " ", "Gamma " + link("th ree") + " end"],
  ["a letter typed at a link's start stays outside it", MID, 6, 6, "c", "Gamma c" + link("three") + " end"],
  ["a letter typed at a link's end stays outside it", MID, 11, 11, "c", "Gamma " + link("three") + "c end"],
  ["a letter typed before a link at the start of the cell stays outside it", link("three") + " end", 0, 0, "c", "c" + link("three") + " end"],
  ["typing over a selection inside a link joins it", MID, 7, 9, "x", "Gamma " + link("txee") + " end"],
  ["typing over the whole link keeps it", MID, 6, 11, "x", "Gamma " + link("x") + " end"],
  ["typing over a selection from a link's start keeps it", MID, 6, 8, "x", "Gamma " + link("xree") + " end"],
  ["typing over a selection that runs past a link's end stays outside it", MID, 8, 13, "x", "Gamma " + link("th") + "xnd"],
  ["typing over a selection from before a link stays outside it", MID, 2, 8, "x", "Gax" + link("ree") + " end"]
];

for (const mode of ["solo", "shared"]) {
  for (const [name, audioText, from, to, data, expected] of CASES) {
    test(`${mode}: ${name}`, async t => {
      await open(t, mode, audioText);
      type(from, to, data);
      await expectAudio(mode, expected);
    });
  }

  test(`${mode}: words typed inside a link stay one link and undo in one step`, async t => {
    await open(t, mode, MID);
    type(9, 9, "c");
    type(10, 10, "k");
    await expectAudio(mode, "Gamma " + link("thrckee") + " end");
    assert.equal(sharedUndoRoute().actions.undo().ok, true);
    await expectAudio(mode, MID);
  });

  test(`${mode}: a letter typed inside a link in the Writer joins it`, async t => {
    await open(t, mode, MID);
    const controls = writerControls();
    controls.openWriter();
    controls.writerFlowControl().caret("r1", 9);
    const beat = document.querySelector('#writer-doc .wr-beat[data-id="r1"]');
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "c" });
    assert.equal(beat.dispatchEvent(event), false);
    await expectAudio(mode, "Gamma " + link("thrcee") + " end");
  });
}

for (const mode of ["solo", "shared", "legacy"]) {
  test(`${mode}: typing over a Writer selection from inside a link into the next beat stays outside the link`, async t => {
    if (mode === "legacy") {
      openSolo(t, { schema: 5, title: "Links", paragraphsDecided: true,
        rows: [{ id: "r1", audioText: MID, visualText: "Wide", status: "todo", paragraphStart: true }, { id: "r2", audioText: "Next", status: "todo" }] }, { format4: false });
      t.after(() => writerControls().closeWriter());
    } else await open(t, mode, MID);
    const controls = writerControls();
    controls.openWriter();
    controls.writerFlowControl().place({ anchor: beatPos("r1", 8), head: beatPos("r2", 2) });
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "x" });
    Object.defineProperty(event, "getTargetRanges", { value: () => [] });
    assert.equal(document.getElementById("writer-doc").dispatchEvent(event), false);
    await settle();
    if (mode === "legacy") undoOwner().flush();
    assert.deepEqual(currentDocument().rows.map(row => shown(row.audioText)), ["Gamma " + link("th") + "x", "xt"]);
    if (mode === "shared") assert.deepEqual(shared.read().peer, shared.read().app);
  });
}
