import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo, splitCell } from "./_solo-format4.mjs";
import { beatPos } from "../core/flow/flow.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { paintGuard } from "../bootstrap/wiring/editor-owners.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { adoptReplacement, currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
window.scrollTo = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const shared = window.__sharedTest;
const MODES = ["solo", "shared"];
const MUG = '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="mug" contenteditable="false">mug</span>';
const html = text => text.replaceAll("/", "<br>").replaceAll("[mug]", MUG);
const plain = stored => stored.replaceAll(MUG, "[mug]").replaceAll("<br>", "/").replaceAll("&nbsp;", " ");
const words = field => currentDocument().rows.map(row => plain(row[field]));

async function settle() {
  for (let i = 0; i < 3; i++) {
    settleBeforeCapture();
    await new Promise(resolve => setImmediate(resolve));
  }
}

async function open(t, mode, field, texts, runOn = false) {
  const source = { schema: 5, title: "Tag edges", paragraphsDecided: true, rows: texts.map((text, i) =>
    ({ id: "r" + (i + 1), status: "todo", paragraphStart: !runOn || !i, audioText: "", visualText: "", [field]: html(text) })) };
  if (mode === "solo") openSolo(t, source, { format4: true });
  else {
    adoptReplacement(migrateRows(source));
    assert.deepEqual(await shared.enter(), { ok: true });
    t.after(() => assert.deepEqual(shared.leave(), { ok: true }));
  }
  await settle();
  const told = [];
  t.mock.method(notices, "show", (...args) => { told.push(args); });
  return told;
}

function input(target, inputType, range, data = null) {
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
  Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  target.dispatchEvent(event);
}

function span(from, to = from) {
  const range = document.createRange();
  range.setStart(...from);
  range.setEnd(...to);
  return range;
}

const tagAt = cell => [cell, Array.prototype.indexOf.call(cell.childNodes, cell.querySelector(".tag-anchor"))];
const pastTag = cell => [cell, tagAt(cell)[1] + 1];
const firstLine = cell => [cell.firstChild, cell.firstChild.data.length];

// why: each target is the range Edge gives for that key, which beside a tag is empty or holds two things
const KEYS = [
  { name: "Backspace after a tag that ends the text", text: "Say [mug]", at: 7, type: "deleteContentBackward", target: cell => span(pastTag(cell)), left: "Say ", caret: 4 },
  { name: "Backspace after a tag that starts a line", text: "one/[mug] two", at: 7, type: "deleteContentBackward", target: cell => span(firstLine(cell), pastTag(cell)), left: "one/ two", caret: 4 },
  { name: "Delete at the end of the line above a tag", text: "one/[mug] two", at: 3, type: "deleteContentForward", target: cell => span(firstLine(cell), pastTag(cell)), left: "one[mug] two", caret: 3 },
  { name: "Delete before a tag that starts a line", text: "one/[mug] two", at: 4, type: "deleteContentForward", target: cell => span(tagAt(cell)), left: "one/ two", caret: 4 },
  { name: "Backspace before a tag that starts a line", text: "one/[mug] two", at: 4, type: "deleteContentBackward", target: cell => span(tagAt(cell)), left: "one[mug] two", caret: 3 },
  { name: "a letter before a tag that starts a line", text: "one/[mug] two", at: 4, type: "insertText", data: "x", target: cell => span(firstLine(cell)), left: "one/x[mug] two", caret: 5 }
];

for (const mode of MODES) for (const field of ["audioText", "visualText"]) for (const key of KEYS) {
  test(`${mode} Split ${field}: ${key.name}`, async t => {
    const told = await open(t, mode, field, [key.text]);
    const cell = splitCell("r1", field);
    cell.focus();
    setCellSelection(cell, key.at, key.at);
    input(cell, key.type, key.target(cell), key.data);
    await settle();
    assert.deepEqual(words(field), [key.left]);
    assert.deepEqual(cellSelection(splitCell("r1", field)), { from: key.caret, to: key.caret });
    assert.deepEqual(told, []);
    if (mode === "shared") assert.deepEqual(shared.read().app, shared.read().peer);
  });
}

const PAST_BREAK = [
  { name: "a letter goes before it", type: "insertText", data: "x", target: cell => span(firstLine(cell)), left: "Say morex/", caret: 9 },
  { name: "Backspace takes the last letter shown", type: "deleteContentBackward", target: cell => span([cell.firstChild, 7], [cell.firstChild, 8]), left: "Say mor/", caret: 7 },
  { name: "a letter the browser puts after it stays there", type: "insertText", data: "x", target: cell => span([cell, cell.childNodes.length]), left: "Say more/x", caret: 10 }
];

for (const mode of MODES) for (const field of ["audioText", "visualText"]) for (const key of PAST_BREAK) {
  test(`${mode} Split ${field}: with the caret past a closing break, ${key.name}`, async t => {
    const told = await open(t, mode, field, ["Say more/"]);
    const cell = splitCell("r1", field);
    cell.focus();
    cell.ownerDocument.getSelection().collapse(cell, cell.childNodes.length);
    assert.deepEqual(cellSelection(cell), { from: 9, to: 9 });
    input(cell, key.type, key.target(cell), key.data);
    await settle();
    assert.deepEqual(words(field), [key.left]);
    assert.deepEqual(cellSelection(splitCell("r1", field)), { from: key.caret, to: key.caret });
    assert.deepEqual(told, []);
    if (mode === "shared") assert.deepEqual(shared.read().app, shared.read().peer);
  });
}

const root = () => document.getElementById("writer-doc");
const beat = id => root().querySelector(`.wr-beat[data-id="${id}"]`);
const flow = () => writerControls().writerFlowControl();

function openWriter(t, id, at) {
  writerControls().openWriter();
  t.after(() => writerControls().closeWriter());
  root().focus();
  flow().place({ anchor: beatPos(id, at), head: beatPos(id, at) });
  document.dispatchEvent(new window.Event("selectionchange"));
}

for (const mode of MODES) for (const key of KEYS) test(`${mode} Writer: ${key.name}`, async t => {
  const told = await open(t, mode, "audioText", [key.text, "Then go."]);
  openWriter(t, "r1", key.at);
  const cell = beat("r1"), line = [...cell.childNodes].find(node => node.nodeType === 3 && node.data.replaceAll("\u200b", ""));
  const range = key.target(cell);
  if (range.startContainer.nodeType === 3) range.setStart(line, line.data.length);
  if (key.data) range.collapse(true);
  input(root(), key.type, range, key.data);
  await settle();
  assert.deepEqual(words("audioText"), [key.left, "Then go."]);
  assert.deepEqual(flow().selection(), { anchor: beatPos("r1", key.caret), head: beatPos("r1", key.caret) });
  assert.deepEqual(told, []);
});

for (const mode of MODES) for (const [name, key, id, at, texts, left, joined] of [
  ["Backspace at the start of a beat", "Backspace", "r2", 0, ["Hold [mug]", "Go."], ["Hold ", "Go."], "Hold [mug] Go."],
  ["Delete at the end of a beat", "Delete", "r1", 5, ["Hold.", "[mug] go."], ["Hold.", " go."], "Hold. [mug] go."]
]) test(`${mode} Writer: ${name} never cuts the tag of the beat beside it`, async t => {
  const told = await open(t, mode, "audioText", texts, true);
  openWriter(t, id, at);
  if (root().dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))) {
    input(root(), key === "Delete" ? "deleteContentForward" : "deleteContentBackward", document.getSelection().getRangeAt(0).cloneRange());
  }
  await settle();
  assert.deepEqual(words("audioText"), mode === "shared" ? [joined] : left);
  assert.deepEqual(told, []);
});

for (const mode of MODES) test(`${mode} Writer: a click on a tag selects it, and the next key replaces nothing else`, async t => {
  await open(t, mode, "audioText", ["one [mug] two"]);
  openWriter(t, "r1", 0);
  const tag = beat("r1").querySelector(".tag-anchor");
  tag.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, detail: 1 }));
  document.getSelection().collapse(tag.firstChild, 1);
  tag.dispatchEvent(new window.MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, detail: 1 }));
  assert.deepEqual(flow().selection(), { anchor: beatPos("r1", 4), head: beatPos("r1", 7) });
  input(root(), "deleteContentBackward", document.getSelection().getRangeAt(0).cloneRange());
  await settle();
  assert.deepEqual(words("audioText"), ["one  two"]);
});

for (const mode of MODES) for (const field of ["audioText", "visualText"]) {
  test(`${mode} Split ${field}: typing in a cell with a tag after a break keeps the displayed edit`, async t => {
    const told = await open(t, mode, field, ["one/[mug] two"]);
    const cell = splitCell("r1", field);
    cell.focus();
    setCellSelection(cell, 1, 1);
    const tag = cell.querySelector(".tag-anchor");
    const shown = t.mock.method(paintGuard(), "whileShown");
    input(cell, "insertText", span([cell.firstChild, 1]), "x");
    await settle();
    assert.deepEqual(words(field), ["oxne/[mug] two"]);
    assert.equal(shown.mock.callCount(), 1);
    assert.equal(splitCell("r1", field).querySelector(".tag-anchor"), tag);
    assert.deepEqual(told, []);
    if (mode === "shared") assert.deepEqual(shared.read().app, shared.read().peer);
  });
}
