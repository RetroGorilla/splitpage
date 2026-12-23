import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo, splitCell } from "./_solo-format4.mjs";
import { beatPos } from "../core/flow/flow.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { adoptReplacement, currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 4, top: 0, bottom: 10, width: 4, height: 10 });
window.scrollTo = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const shared = window.__sharedTest;
const MODES = ["solo", "shared"];
const FIELDS = ["audioText", "visualText"];
const texts = field => currentDocument().rows.map(row => row[field]);

async function settle() {
  for (let i = 0; i < 3; i++) {
    settleBeforeCapture();
    await new Promise(resolve => setImmediate(resolve));
  }
}

async function open(t, mode, field, cells) {
  const source = { schema: 5, title: "Split editing", paragraphsDecided: true, rows: cells.map((text, i) =>
    ({ id: "r" + (i + 1), status: "todo", paragraphStart: true, audioText: "", visualText: "", [field]: text })) };
  if (mode === "solo") openSolo(t, source, { format4: true });
  else {
    adoptReplacement(migrateRows(source));
    assert.deepEqual(await shared.enter(), { ok: true });
    t.after(() => {
      const { app, peer } = shared.read();
      assert.deepEqual(shared.leave(), { ok: true });
      assert.deepEqual(app, peer);
    });
  }
  await settle();
  const told = [];
  t.mock.method(notices, "show", (...args) => { if (args[1] !== "ok") told.push(args[0]); });
  return told;
}

function caretIn(id, field, from, to = from) {
  const cell = splitCell(id, field);
  cell.focus();
  setCellSelection(cell, from, to);
  document.dispatchEvent(new window.Event("selectionchange"));
  return cell;
}

function input(inputType, data = null) {
  const cell = document.activeElement;
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
  Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  cell.dispatchEvent(event);
  return event;
}

function press(key, init = {}) {
  const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  document.activeElement.dispatchEvent(event);
  return event;
}

async function type(words) {
  for (const data of words) input("insertText", data);
  await settle();
}

const shownLines = cell => {
  const last = cell.lastChild;
  return last?.nodeType === 3 && last.data === "\u200b" && last.previousSibling?.nodeName === "BR";
};

for (const mode of MODES) for (const field of FIELDS) {
  test(`${mode} Split ${field}: Enter at the end of a cell stores one break and paints a caret spot`, async t => {
    const told = await open(t, mode, field, ["One", "Two"]);
    caretIn("r1", field, 3);
    input("insertLineBreak");
    await settle();
    assert.deepEqual(texts(field), ["One<br>", "Two"]);
    assert.ok(shownLines(splitCell("r1", field)), "the new line has a caret spot");
    assert.deepEqual(cellSelection(splitCell("r1", field)), { from: 4, to: 4 });
    await type("abc");
    assert.deepEqual(texts(field), ["One<br>abc", "Two"]);
    assert.deepEqual(told, []);
  });

  test(`${mode} Split ${field}: Backspace on the new line removes it and nothing else`, async t => {
    const told = await open(t, mode, field, ["One<br>", "Two"]);
    assert.ok(shownLines(splitCell("r1", field)));
    caretIn("r1", field, 4);
    input("deleteContentBackward");
    await settle();
    assert.deepEqual(texts(field), ["One", "Two"]);
    assert.deepEqual(told, []);
  });

  test(`${mode} Split ${field}: an old cell that ends in two breaks keeps both`, async t => {
    const told = await open(t, mode, field, ["One<br><br>", "Two"]);
    assert.ok(shownLines(splitCell("r1", field)));
    caretIn("r1", field, 4);
    await type("x");
    assert.deepEqual(texts(field), ["One<br>x<br>", "Two"]);
    caretIn("r1", field, 6);
    input("deleteContentBackward");
    await settle();
    assert.deepEqual(texts(field), ["One<br>x", "Two"]);
    assert.deepEqual(told, []);
  });

  test(`${mode} Split ${field}: Undo and Redo of a break at the end keep the caret spot out of the script`, async t => {
    await open(t, mode, field, ["One"]);
    caretIn("r1", field, 3);
    input("insertLineBreak");
    await settle();
    const route = sharedUndoRoute();
    assert.equal(route.actions.undo().ok, true);
    await settle();
    assert.deepEqual(texts(field), ["One"]);
    assert.equal(route.actions.redo().ok, true);
    await settle();
    assert.deepEqual(texts(field), ["One<br>"]);
    assert.ok(shownLines(splitCell("r1", field)));
  });
}

for (const field of FIELDS) test(`shared Split ${field}: a co-writer types on the line above the new one`, async t => {
  await open(t, "shared", field, ["One"]);
  caretIn("r1", field, 3);
  input("insertLineBreak");
  await settle();
  assert.equal(shared.nativePeer.type("r1", 3, "!", field).kind, "written");
  await settle();
  assert.ok(shownLines(splitCell("r1", field)));
  await type("ab");
  assert.deepEqual(texts(field), ["One!<br>ab"]);
});

const WORD_KEYS = [["Backspace", "r2", 0, "deleteWordBackward"], ["Delete", "r1", 3, "deleteWordForward"]];

for (const mode of MODES) for (const view of ["Split", "Writer"]) for (const [key, id, at, inputType] of WORD_KEYS) {
  test(`${mode} ${view}: Ctrl+${key} at a beat's edge joins as ${key} does`, async t => {
    const results = [];
    for (const ctrlKey of [false, true]) await t.test(ctrlKey ? "Ctrl" : "plain", async sub => {
      const told = await open(sub, mode, "audioText", ["One", "Two"]);
      if (view === "Split") caretIn(id, "audioText", at);
      else openWriter(sub, id, at);
      if (!press(key, { ctrlKey }).defaultPrevented) input(ctrlKey ? inputType : inputType.replace("Word", "Content"));
      await settle();
      results.push([currentDocument().rows.map(row => [row.audioText, !!row.paragraphStart]), view === "Writer" ? flow().selection() : null]);
      assert.deepEqual(told, []);
    });
    assert.notDeepEqual(results[0], [[["One", true], ["Two", true]], view === "Writer" ? { anchor: beatPos(id, at), head: beatPos(id, at) } : null]);
    assert.deepEqual(results[1], results[0]);
  });
}

const commentBox =() => document.getElementById("comment-body-editable");
const posted = {
  Post: () => { commentBox().textContent = "Nice"; document.getElementById("comment-post").click(); },
  Cancel: () => document.getElementById("comment-cancel").click(),
  Esc: () => commentBox().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
};

for (const mode of MODES) for (const field of FIELDS) for (const [name, close] of Object.entries(posted)) {
  test(`${mode} Split ${field}: after ${name} in the comment box typing goes on where it was`, async t => {
    const told = await open(t, mode, field, ["One two three"]);
    caretIn("r1", field, 4, 7);
    splitCell("r1", field).closest(".field-wrap").querySelector('.mini-toolbar button[data-cmd="comment"]').click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(document.getElementById("comment-modal").hidden, false);
    commentBox().focus();
    close();
    await settle();
    assert.equal(document.getElementById("comment-modal").hidden, true);
    assert.equal(document.activeElement, splitCell("r1", field));
    assert.deepEqual(cellSelection(splitCell("r1", field)), { from: 4, to: 7 });
    assert.deepEqual(told, []);
  });
}

const root = () => document.getElementById("writer-doc");
const flow = () => writerControls().writerFlowControl();

function openWriter(t, id, at) {
  writerControls().openWriter();
  t.after(() => writerControls().closeWriter());
  root().focus();
  flow().place({ anchor: beatPos(id, at), head: beatPos(id, at) });
  document.dispatchEvent(new window.Event("selectionchange"));
}

for (const mode of MODES) test(`${mode} Writer: Shift+Enter at the end of a beat leaves no line behind once its words go`, async t => {
  const told = await open(t, mode, "audioText", ["One", "Two"]);
  openWriter(t, "r1", 3);
  press("Enter", { shiftKey: true });
  await settle();
  assert.deepEqual(texts("audioText"), ["One<br>", "Two"]);
  for (const data of "ab") {
    const range = document.getSelection().getRangeAt(0).cloneRange();
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data });
    Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
    root().dispatchEvent(event);
  }
  await settle();
  assert.deepEqual(texts("audioText"), ["One<br>ab", "Two"]);
  assert.deepEqual(told, []);
});
