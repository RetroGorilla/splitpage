import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo, splitCell } from "./_solo-format4.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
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
const shownText = () => currentDocument().rows.find(row => row.id === "r2")?.audioText;

async function open(t, at) {
  openSolo(t, { title: "Standby", rows: [] }, { format4: false });
  adoptReplacement(migrateRows({ title: "S", rows: [{ id: "r1", audioText: "Lead", visualText: "" }, { id: "r2", audioText: "Gone soon", visualText: "" }] }));
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { if (sharedSession()) hook.leave(); });
  t.mock.method(notices, "show", () => {});
  const cell = splitCell("r2");
  cell.focus();
  await wait();
  setCellSelection(cell, at, at);
  fire(document, "Event", "selectionchange", {});
  return cell;
}

function typeLetter(letter) {
  const active = document.activeElement, range = document.getSelection().getRangeAt(0).cloneRange();
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: letter });
  Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  if (!active.dispatchEvent(event)) return;
  const node = document.createTextNode(letter);
  range.insertNode(node);
  document.getSelection().collapse(node, 1);
  fire(active, "InputEvent", "input", { inputType: "insertText", data: letter });
}

function removeBeat() {
  hook.nativePeer.hold();
  assert.equal(hook.nativePeer.removeBeat("r2")?.kind, "written");
  hook.nativePeer.deliver();
}

test("ordinary typing at the start of a removed beat keeps the letters in order", async t => {
  await open(t, 0);
  typeLetter("a");
  removeBeat();
  typeLetter("b");
  await wait();
  typeLetter("c");
  await wait();
  assert.equal(shownText(), "abc");
});

for (const [word, at] of [["word", 0], ["moon", 2], ["moon", 5]]) {
  test(`a letter typed after "${word}" composed at ${at} in a removed beat lands after the word`, async t => {
    const cell = await open(t, at);
    const selection = document.getSelection(), range = selection.getRangeAt(0);
    fire(cell, "CompositionEvent", "compositionstart", { cancelable: true, data: "" });
    let node = range.startContainer, from = range.startOffset;
    if (node.nodeType !== 3) { node = document.createTextNode(""); range.insertNode(node); from = 0; }
    fire(cell, "InputEvent", "beforeinput", { inputType: "insertCompositionText", isComposing: true, data: word });
    fire(cell, "CompositionEvent", "compositionupdate", { data: word });
    node.insertData(from, word);
    selection.collapse(node, from + word.length);
    fire(cell, "InputEvent", "input", { inputType: "insertCompositionText", isComposing: true, data: word });
    removeBeat();
    fire(cell, "CompositionEvent", "compositionend", { data: word });
    await wait();
    assert.equal(shownText(), word, "the composed word is kept");
    typeLetter("X");
    await wait();
    assert.equal(shownText(), word + "X");
  });
}
