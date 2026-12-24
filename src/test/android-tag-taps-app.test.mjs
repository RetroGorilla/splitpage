import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo, splitCell, textOf } from "./_solo-format4.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { adoptReplacement, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { forceLeaveSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [{ top: 100, bottom: 120, left: 50, right: 60, width: 10, height: 20 }];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });
const plain = html => { const box = document.createElement("div"); box.innerHTML = html; return box.textContent.replace(/\u200b/g, ""); };
const source = () => ({ schema: 2, title: "Taps", paragraphsDecided: true, rows: [
  { id: "r1", audioText: "", visualText: "" }, { id: "r2", audioText: "There Anna goes",
    visualText: '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Sword">sword</span>', paragraphStart: true }
], sections: [], tags: [{ id: "t1", name: "Sword", cat: "prop" }], cast: ["Anna"] });
const CELLS = {
  "Split narration": { field: "audioText", cell: () => splitCell("r1", "audioText") },
  "Split visual": { field: "visualText", cell: () => splitCell("r1", "visualText") },
  "Writer narration": { field: "audioText", writer: true, cell: () => document.querySelector('#writer-doc .wr-beat[data-id="r1"]') }
};

async function open(t, shared, { cell, writer }) {
  if (shared) {
    openSolo(t, { title: "Standby", rows: [] }, { format4: false });
    adoptReplacement(migrateRows(source()));
    assert.deepEqual(await hook.enter(), { ok: true });
    t.after(() => { if (sharedSession() && !hook.leave().ok) forceLeaveSharedSession(); });
  } else openSolo(t, source());
  if (writer) {
    writerControls().openWriter();
    document.getElementById("writer-doc").focus();
  } else cell().focus();
  setCellSelection(cell(), 0, 0);
  document.dispatchEvent(new window.Event("selectionchange"));
  return t.mock.method(notices, "show", () => {});
}

function fire(cell, Kind, type, init) {
  const event = new window[Kind](type, { bubbles: true, ...init });
  if (type === "beforeinput") {
    const range = document.getSelection().getRangeAt(0).cloneRange();
    Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  }
  cell.dispatchEvent(event);
  return event;
}

function put(text) {
  const range = document.getSelection().getRangeAt(0);
  if (range.startContainer.nodeType === 3) {
    const node = range.startContainer, at = range.startOffset;
    node.insertData(at, text);
    document.getSelection().collapse(node, at + text.length);
    return;
  }
  const node = document.createTextNode(text);
  range.insertNode(node);
  document.getSelection().collapse(node, text.length);
}

async function type(cell, text) {
  for (const data of text) {
    if (!fire(cell(), "InputEvent", "beforeinput", { cancelable: true, inputType: "insertText", data }).defaultPrevented) {
      put(data);
      fire(cell(), "InputEvent", "input", { inputType: "insertText", data });
    }
    await wait(2);
  }
}

function compose(cell, word) {
  fire(cell(), "CompositionEvent", "compositionstart", { cancelable: true, data: "" });
  for (let i = 1; i <= word.length; i++) {
    const data = word.slice(0, i);
    fire(cell(), "InputEvent", "beforeinput", { inputType: "insertCompositionText", isComposing: true, data });
    fire(cell(), "CompositionEvent", "compositionupdate", { data });
    put(word[i - 1]);
    fire(cell(), "InputEvent", "input", { inputType: "insertCompositionText", isComposing: true, data });
  }
}

function tap(find) {
  assert.ok(find(), "nothing to tap");
  for (const type of ["pointerdown", "mousedown", "mouseup", "click"]) {
    (find() ?? document.body).dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, detail: 1 }));
  }
}

async function settle(cell, word) {
  fire(cell(), "CompositionEvent", "compositionend", { data: word });
  await wait(5);
  settleBeforeCapture();
  await wait(5);
}

const listRow = () => document.querySelector("#tag-ghost.is-visible .tag-field-row");
const hint = () => document.querySelector("#tag-open-hint.is-visible");
const person = () => [...document.querySelectorAll(".who-option")].find(option => !option.closest("[hidden]"));

for (const shared of [false, true]) for (const [name, surface] of Object.entries(CELLS)) {
  const { cell, field, writer } = surface;

  test(`${shared ? "shared" : "solo"} ${name}: the tag list shows while a word is composed, and a tap on it tags the word`, async t => {
    const said = await open(t, shared, surface);
    await type(cell, "a [");
    compose(cell, "swo");
    assert.equal(listRow()?.textContent.includes("Sword"), true);
    tap(listRow);
    await settle(cell, "swo");
    assert.match(textOf("r1", field), /^a <span class="tag-anchor" data-tag-cat="prop" data-tag-name="Sword"[^>]*>[^<]*<\/span>$/);
    assert.equal(said.mock.callCount(), 0);
  });

  test(`${shared ? "shared" : "solo"} ${name}: a formatting button keeps the composed word and does its work`, async t => {
    const said = await open(t, shared, surface);
    await type(cell, "hello ");
    compose(cell, "wor");
    tap(() => writer ? document.querySelector('#writer .wr-fmt[data-cmd="bold"]')
      : cell().closest(".field-wrap").querySelector('.mini-toolbar button[data-cmd="bold"]'));
    await settle(cell, "wor");
    assert.equal(textOf("r1", field), "hello wor");
    assert.equal(said.mock.callCount(), 0);
    await type(cell, "k");
    await settle(cell, "");
    assert.equal(plain(textOf("r1", field)), "hello work");
    assert.match(textOf("r1", field), /<(b|strong)>k<\/(b|strong)>$/);
  });
}

for (const shared of [false, true]) {
  const surface = CELLS["Split visual"], { cell } = surface;

  test(`${shared ? "shared" : "solo"}: a tap on the open tag's hint tags the word being composed`, async t => {
    const said = await open(t, shared, surface);
    await type(cell, "prop: ");
    compose(cell, "swo");
    tap(hint);
    await settle(cell, "swo");
    assert.match(textOf("r1", "visualText"), /^<span class="tag-anchor" data-tag-cat="prop"[^>]*>Sword<\/span>$/);
    assert.equal(said.mock.callCount(), 0);
  });

  test(`${shared ? "shared" : "solo"}: a tap in the @ list picks the person being composed`, async t => {
    const said = await open(t, shared, surface);
    await type(cell, "@");
    compose(cell, "An");
    tap(person);
    await settle(cell, "An");
    assert.match(textOf("r1", "visualText"), /^<span class="who-anchor"[^>]*>@An/);
    assert.equal(said.mock.callCount(), 0);
  });
}

test("Undo after a tapped list entry takes off the tag first and leaves the composed word", async t => {
  await open(t, false, CELLS["Split narration"]);
  const { cell } = CELLS["Split narration"];
  await type(cell, "a [");
  compose(cell, "swo");
  tap(listRow);
  await settle(cell, "swo");
  assert.equal(sharedUndoRoute().actions.undo().ok, true);
  assert.equal(textOf(), "a [swo");
});

test("a tap elsewhere still leaves the composition to the keyboard", async t => {
  await open(t, false, CELLS["Split narration"]);
  const { cell } = CELLS["Split narration"];
  compose(cell, "wor");
  document.body.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
  assert.equal(textOf(), "");
  await settle(cell, "word");
  assert.equal(textOf(), "word");
});
