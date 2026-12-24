import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo, splitCell } from "./_solo-format4.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);
const hook = window.__sharedTest;
const wait = () => new Promise(resolve => { setTimeout(resolve, 40); });
const fire = (target, Kind, type, init) => target.dispatchEvent(new window[Kind](type, { bubbles: true, ...init }));

async function open(t, document) {
  openSolo(t, { title: "Standby", rows: [] }, { format4: false });
  adoptReplacement(migrateRows(document));
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { if (sharedSession()) hook.leave(); });
  t.mock.method(notices, "show", () => {});
}

function typeLetter(letter) {
  const active = document.activeElement;
  const input = active instanceof window.HTMLInputElement;
  const range = input ? null : document.getSelection().getRangeAt(0).cloneRange();
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: letter });
  Object.defineProperty(event, "getTargetRanges", { value: () => range ? [range] : [] });
  if (!active.dispatchEvent(event)) return;
  active.setRangeText(letter, active.selectionStart, active.selectionEnd, "end");
  fire(active, "InputEvent", "input", { inputType: "insertText", data: letter });
}

for (const where of ["title", "heading"]) test(`${where}: typing the selected letter over itself keeps it`, async t => {
  await open(t, { title: "Middle part", rows: [{ id: "r1", audioText: "One", visualText: "" }], sections: [{ id: "s1", name: "Middle part", firstSceneId: "r1" }] });
  if (where === "title") {
    const input = document.getElementById("doc-title");
    input.focus();
    input.setSelectionRange(10, 11);
  } else {
    writerControls().openWriter();
    t.after(() => writerControls().closeWriter());
    document.getElementById("writer-doc").focus();
    await wait();
    const point = offset => ({ kind: "heading", sceneId: "s1", offset });
    writerControls().writerFlowControl().place({ anchor: point(10), head: point(11) });
  }
  fire(document, "Event", "selectionchange", {});
  for (const letter of "tXY") {
    typeLetter(letter);
    await wait();
  }
  assert.equal(where === "title" ? currentDocument().title : currentDocument().sections[0].name, "Middle partXY");
});

test("Alt+Enter in a Visual while a co-writer's join is on its way keeps one copy of the text", async t => {
  await open(t, { title: "S", rows: [{ id: "r1", audioText: "One", visualText: "Wide" }, { id: "r2", audioText: "Alpha", visualText: "See the mug now" }] });
  const cell = splitCell("r2", "visualText");
  cell.focus();
  await wait();
  setCellSelection(cell, 0, 0);
  hook.nativePeer.hold();
  hook.nativePeer.join("r2", "r1", " ");
  fire(cell, "KeyboardEvent", "keydown", { key: "Enter", altKey: true, cancelable: true });
  await wait();
  hook.nativePeer.deliver();
  await wait();
  const visuals = currentDocument().rows.map(row => row.visualText).join("|");
  assert.equal(visuals.split("mug now").length - 1, 1, visuals);
});
