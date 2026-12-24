import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo, splitCell, textOf } from "./_solo-format4.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { readCellSelection } from "../bootstrap/wiring/native-input-range.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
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
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });
const source = { schema: 2, title: "Say hello", paragraphsDecided: true, rows: [
  { id: "r1", audioText: "Say hello", visualText: "Say hello" }, { id: "r2", audioText: "There", visualText: "", paragraphStart: true }
], sections: [{ id: "s1", name: "Say hello", firstSceneId: "r2" }] };
const longer = { ...source, title: "Say hello more", rows: [{ ...source.rows[0], audioText: "Say hello more", visualText: "Say hello more" }, source.rows[1]],
  sections: [{ ...source.sections[0], name: "Say hello more" }] };
const SURFACES = {
  "Split narration": { cell: () => splitCell("r1", "audioText"), read: () => textOf("r1", "audioText") },
  "Split Visual": { cell: () => splitCell("r1", "visualText"), read: () => textOf("r1", "visualText") },
  "the title": { cell: () => document.getElementById("doc-title"), read: () => currentDocument().title },
  "Writer narration": { writer: true, cell: () => document.querySelector('#writer-doc .wr-beat[data-id="r1"]'), read: () => textOf("r1", "audioText") },
  "Writer Visual": { writer: true, visual: true, cell: () => document.querySelector('#writer .wr-flow-visual-text[data-id="r1"]'), read: () => textOf("r1", "visualText") },
  "a scene heading": { writer: true, cell: () => document.querySelector('#writer-doc .wr-heading[data-scene="s1"]'), read: () => currentDocument().sections[0].name }
};

function fire(target, Kind, type, init) {
  const event = new window[Kind](type, { bubbles: true, ...init });
  target.dispatchEvent(event);
  return event;
}

async function settle() {
  await wait(5);
  const refused = settleBeforeCapture();
  await wait(5);
  return refused;
}

async function open(t, shared, doc = source) {
  if (shared) {
    openSolo(t, { title: "Standby", rows: [] }, { format4: false });
    adoptReplacement(migrateRows(doc));
    assert.deepEqual(await hook.enter(), { ok: true });
    t.after(() => { if (sharedSession() && !hook.leave().ok) forceLeaveSharedSession(); });
  } else openSolo(t, doc);
  const show = t.mock.method(notices, "show", () => ({ dismiss() {} }));
  return () => show.mock.calls.map(call => call.arguments[0]);
}

function place(surface, from, to = from) {
  if (surface.writer) writerControls().openWriter();
  if (surface.visual && !surface.cell()) writerControls().writerFlowControl().openVisual("r1");
  const cell = surface.cell(), input = cell instanceof window.HTMLInputElement;
  (surface.writer && !surface.visual ? document.getElementById("writer-doc") : cell).focus();
  if (input) cell.setSelectionRange(from, to);
  else setCellSelection(cell, from, to);
  document.dispatchEvent(new window.Event("selectionchange"));
  return cell;
}

function compose(cell, word, taken = "") {
  fire(cell, "CompositionEvent", "compositionstart", { cancelable: true, data: "" });
  if (taken) fire(cell, "CompositionEvent", "compositionupdate", { data: taken });
  fire(cell, "CompositionEvent", "compositionupdate", { data: word });
  if (cell instanceof window.HTMLInputElement) {
    cell.setRangeText(word, cell.selectionStart - taken.length, cell.selectionEnd, "end");
  } else {
    const range = document.getSelection().getRangeAt(0), node = document.createTextNode(word);
    if (taken) range.setStart(range.startContainer, range.startOffset - taken.length);
    range.deleteContents();
    range.insertNode(node);
    document.getSelection().collapse(node, word.length);
  }
  fire(cell, "InputEvent", "input", { inputType: "insertCompositionText", isComposing: true, data: word });
  return () => fire(cell, "CompositionEvent", "compositionend", { data: word });
}

function typeOn(surface, text) {
  const cell = surface.cell(), input = cell instanceof window.HTMLInputElement;
  const range = input ? null : document.getSelection().getRangeAt(0).cloneRange();
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: text });
  Object.defineProperty(event, "getTargetRanges", { value: () => range ? [range] : [] });
  assert.equal(cell.dispatchEvent(event), false);
}

// why: the app keeps empty caret spots of its own around the text, but none may stand inside it
const painted = surface => {
  const cell = surface.cell();
  return cell instanceof window.HTMLInputElement ? cell.value : cell.textContent.replace(/^\u200b+|\u200b+$/g, "");
};
const undo = () => { assert.equal(sharedUndoRoute().actions.undo().ok, true); };
const HIDDEN = [["a zero-width space", "\u200b"], ["a control character", "\u0007"], ["an object placeholder", "\ufffc"], ["half an emoji", "\ud83d"]];

for (const shared of [false, true]) for (const [name, surface] of Object.entries(SURFACES)) {
  const where = `${shared ? "shared" : "solo"} ${name}`;

  for (const [what, hidden] of HIDDEN) {
    test(`${where}: a composed word with ${what} is kept without it, and typing goes on`, async t => {
      const said = await open(t, shared);
      compose(place(surface, 4), `ze${hidden}bra${hidden}`)();
      assert.equal(await settle(), null);
      assert.equal(surface.read(), "Say zebrahello");
      assert.equal(readCellSelection(surface.cell()).from, 9);
      typeOn(surface, "!");
      assert.equal(await settle(), null);
      assert.equal(surface.read(), "Say zebra!hello");
      undo();
      undo();
      assert.equal(surface.read(), "Say hello");
      assert.deepEqual(said(), []);
      if (shared) assert.deepEqual(hook.leave(), { ok: true });
      assert.equal(surface.read(), "Say hello");
    });
  }

  test(`${where}: composing only a zero-width space writes nothing and leaves the editor working`, async t => {
    const said = await open(t, shared);
    compose(place(surface, 4), "\u200b")();
    assert.equal(await settle(), null);
    assert.equal(surface.read(), "Say hello");
    place(surface, 4);
    typeOn(surface, "!");
    assert.equal(await settle(), null);
    assert.equal(surface.read(), "Say !hello");
    assert.deepEqual(said(), []);
  });

  test(`${where}: a composed word with a zero-width space replaces selected words`, async t => {
    const said = await open(t, shared);
    compose(place(surface, 4, 9), "ze\u200bbra")();
    assert.equal(await settle(), null);
    assert.equal(surface.read(), "Say zebra");
    undo();
    assert.equal(surface.read(), "Say hello");
    assert.deepEqual(said(), []);
  });

  for (const [what, hidden] of HIDDEN.slice(0, 2)) test(`${where}: a word a phone keyboard takes back is changed without ${what}`, async t => {
    const said = await open(t, shared);
    compose(place(surface, 9), `hello${hidden}s`, "hello")();
    assert.equal(await settle(), null);
    assert.equal(surface.read(), "Say hellos");
    assert.equal(readCellSelection(surface.cell()).from, 10);
    typeOn(surface, "!");
    assert.equal(await settle(), null);
    assert.equal(surface.read(), "Say hellos!");
    assert.deepEqual(said(), []);
  });

  for (const [what, hidden] of HIDDEN) {
    test(`${where}: a word taken back that gains only ${what} stays as it was, and typing goes on after it`, async t => {
      const said = await open(t, shared, longer);
      compose(place(surface, 9), "hello" + hidden, "hello")();
      assert.equal(await settle(), null);
      assert.equal(surface.read(), "Say hello more");
      assert.equal(painted(surface), "Say hello more");
      assert.deepEqual(readCellSelection(surface.cell()), { from: 9, to: 9 });
      typeOn(surface, "!");
      assert.equal(await settle(), null);
      assert.equal(surface.read(), "Say hello! more");
      assert.equal(painted(surface), "Say hello! more");
      assert.deepEqual(readCellSelection(surface.cell()), { from: 10, to: 10 });
      undo();
      assert.equal(surface.read(), "Say hello more");
      assert.deepEqual(said(), []);
    });
  }

  test(`${where}: words selected as a taken back word gains only a control character stay selected`, async t => {
    await open(t, shared, longer);
    const cell = place(surface, 9), end = compose(cell, "hello\u0007", "hello");
    if (cell instanceof window.HTMLInputElement) cell.setSelectionRange(4, 15);
    else setCellSelection(cell, 4, 15);
    end();
    assert.equal(await settle(), null);
    assert.equal(painted(surface), "Say hello more");
    assert.deepEqual(readCellSelection(surface.cell()), { from: 4, to: 14 });
  });

  test(`${where}: joiners that shape letters stay in a composed word`, async t => {
    await open(t, shared);
    compose(place(surface, 4), "ze\u200cbra\u200d")();
    assert.equal(await settle(), null);
    assert.equal(surface.read(), "Say ze\u200cbra\u200dhello");
  });
}

for (const shared of [false, true]) {
  const where = shared ? "shared" : "solo";

  test(`${where}: a paste made while composing a word with a zero-width space lands after it`, async t => {
    const said = await open(t, shared), surface = SURFACES["Writer narration"], cell = place(surface, 4), end = compose(cell, "ze\u200bbra");
    const paste = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { files: [], types: ["text/plain"], getData: type => type === "text/plain" ? "PASTE" : "" } });
    cell.dispatchEvent(paste);
    end();
    assert.equal(await settle(), null);
    assert.equal(surface.read(), "Say zebraPASTEhello");
    assert.deepEqual(said(), []);
  });

  for (const [word, rows] of [["ze\u200bbra", ["zebra"]], ["\u200b", []]]) {
    test(`${where}: ${rows.length ? "a word with" : "only"} a zero-width space composed in an empty script does not hold the editor`, async t => {
      const said = await open(t, shared, { ...source, rows: [], sections: [] });
      writerControls().openWriter();
      const input = document.querySelector(".empty-script-input");
      input.focus();
      fire(input, "CompositionEvent", "compositionstart", { cancelable: true, data: "" });
      input.value = word;
      fire(input, "InputEvent", "input", { inputType: "insertCompositionText", isComposing: true, data: word });
      fire(input, "CompositionEvent", "compositionend", { data: word });
      assert.equal(await settle(), null);
      assert.deepEqual(currentDocument().rows.map(row => row.audioText), rows);
      assert.equal(input.value, "");
      assert.deepEqual(said(), []);
      if (shared) assert.deepEqual(hook.leave(), { ok: true });
    });
  }
}

test("a line break inside a word composed in the title becomes a space", async t => {
  const said = await open(t, true), surface = SURFACES["the title"];
  compose(place(surface, 4), "ze\nbra")();
  assert.equal(await settle(), null);
  assert.equal(surface.read(), "Say ze brahello");
  assert.deepEqual(said(), []);
});

for (const shared of [false, true]) test(`${shared ? "shared" : "solo"} scene heading: a tap in a beat that ends a taken back word keeps its caret there`, async t => {
  const said = await open(t, shared, longer), surface = SURFACES["a scene heading"], beat = SURFACES["Writer narration"];
  const end = compose(place(surface, 9), "hello\u0007", "hello");
  setCellSelection(beat.cell(), 3, 3);
  end();
  assert.equal(await settle(), null);
  assert.equal(painted(surface), "Say hello more");
  assert.deepEqual(readCellSelection(beat.cell()), { from: 3, to: 3 });
  typeOn(beat, "!");
  assert.equal(await settle(), null);
  assert.equal(beat.read(), "Say! hello more");
  assert.deepEqual(said(), []);
});
