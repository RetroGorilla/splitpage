import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { applyMarkdownProject, buildMarkdownProject, buildSplitpageFile, parseMarkdownProject } from "../adapters/formats/project-file.ts";
import { parseSplitpageFile } from "../adapters/formats/splitpage-file.ts";
import { projectFileServices } from "../application/formats/project-file-services.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { openSolo, splitCell } from "./_solo-format4.mjs";
import { beatPos } from "../core/flow/flow.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { adoptReplacement, currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { domToPos } from "../features/common/cell-dom.ts";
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

async function drag(t, source, target, at, keys = {}, during = () => {}) {
  const [sourceId, sourceField, from, to] = source, [targetId, targetField] = target;
  const cell = caretIn(sourceId, sourceField, Math.min(from, to), Math.max(from, to));
  if (from > to) {
    const { startContainer, startOffset, endContainer, endOffset } = document.getSelection().getRangeAt(0).cloneRange();
    document.getSelection().setBaseAndExtent(endContainer, endOffset, startContainer, startOffset);
  }
  cell.dispatchEvent(new window.Event("dragstart", { bubbles: true, cancelable: true }));
  await during();
  const under = splitCell(targetId, targetField), before = document.caretRangeFromPoint;
  document.caretRangeFromPoint = () => {
    if (typeof at === "function") return at(under);
    const held = document.getSelection().getRangeAt(0).cloneRange();
    setCellSelection(under, at, at);
    const point = document.getSelection().getRangeAt(0).cloneRange();
    document.getSelection().removeAllRanges();
    document.getSelection().addRange(held);
    return point;
  };
  t.after(() => { document.caretRangeFromPoint = before; });
  const event = new window.Event("drop", { bubbles: true, cancelable: true });
  const tinted = '<span style="background-color: color(srgb 0.09 0.086 0.075 / 0.05);">two </span>';
  Object.defineProperties(event, { dataTransfer: { value: { files: [], types: ["text/plain", "text/html"],
    getData: type => type === "text/html" ? tinted : "two " } }, ctrlKey: { value: !!keys.ctrlKey }, altKey: { value: false } });
  under.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  cell.dispatchEvent(new window.Event("dragend", { bubbles: true }));
}

for (const mode of MODES) for (const field of FIELDS) for (const [name, at, expected, landed] of [
  ["before a later word", 14, "One three two four", { from: 10, to: 14 }],
  ["before an earlier word", 0, "two One three four", { from: 0, to: 4 }]
]) test(`${mode} Split ${field}: dragging words ${name} moves them, and one Undo puts them back`, async t => {
  const told = await open(t, mode, field, ["One two three four"]);
  await drag(t, ["r1", field, 4, 8], ["r1", field], at);
  await settle();
  assert.deepEqual(texts(field), [expected]);
  assert.deepEqual(cellSelection(splitCell("r1", field)), landed);
  assert.equal(sharedUndoRoute().actions.undo().ok, true);
  await settle();
  assert.deepEqual(texts(field), ["One two three four"]);
  assert.deepEqual(told, []);
});

for (const mode of MODES) for (const field of FIELDS) for (const [way, from, to] of [["left to right", 4, 8], ["right to left", 8, 4]]) {
  test(`${mode} Split ${field}: Undo after a drag brings back a selection made ${way}`, async t => {
    const told = await open(t, mode, field, ["One two three", "After"]);
    await drag(t, ["r1", field, from, to], ["r2", field], 5);
    await settle();
    assert.deepEqual(texts(field), ["One three", "Aftertwo "]);
    if (mode === "shared") assert.equal(shared.nativePeer.type("r1", 0, "Peer ", field).kind, "written");
    await settle();
    press("z", { ctrlKey: true });
    await settle();
    const typed = mode === "shared" ? 5 : 0, cell = splitCell("r1", field), selection = document.getSelection();
    assert.deepEqual(texts(field), [(typed ? "Peer " : "") + "One two three", "After"]);
    assert.equal(selection.toString(), "two ");
    assert.deepEqual([domToPos(cell, selection.anchorNode, selection.anchorOffset), domToPos(cell, selection.focusNode, selection.focusOffset)],
      [from + typed, to + typed]);
    assert.deepEqual(told, []);
  });
}

for (const mode of MODES) test(`${mode} Split: Ctrl+drag copies the words without the row's tint`, async t => {
  await open(t, mode, "audioText", ["One two three four"]);
  await drag(t, ["r1", "audioText", 4, 8], ["r1", "audioText"], 14, { ctrlKey: true });
  await settle();
  assert.deepEqual(texts("audioText"), ["One two three two four"]);
});

for (const mode of MODES) for (const target of FIELDS) test(`${mode} Split: a drag to another beat's ${target} keeps the tag and the comment`, async t => {
  const tag = '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="mug" contenteditable="false">mug</span>';
  const told = await open(t, mode, "audioText", ["Lift the " + tag + " now", "Then "]);
  caretIn("r1", "audioText", 0, 4);
  splitCell("r1", "audioText").closest(".field-wrap").querySelector('.mini-toolbar button[data-cmd="comment"]').click();
  await new Promise(resolve => setTimeout(resolve, 0));
  commentBox().textContent = "Check";
  document.getElementById("comment-post").click();
  await settle();
  await drag(t, ["r1", "audioText", 0, 12], ["r2", target], target === "audioText" ? 5 : 0);
  await settle();
  const rows = currentDocument().rows;
  assert.equal(rows[0].audioText, " now");
  assert.match(rows[1][target], /data-tag-name="mug"/);
  assert.match(rows[1][target], /data-cmt=/);
  assert.equal(currentDocument().comments[0].rowId, "r2");
  assert.equal(sharedUndoRoute().actions.undo().ok, true);
  await settle();
  assert.match(currentDocument().rows[0].audioText, /data-cmt=.*data-tag-name="mug"/);
  assert.equal(currentDocument().rows[1].audioText, "Then ");
  assert.equal(currentDocument().comments[0].rowId, "r1");
  assert.deepEqual(told, []);
});

test("shared Split: a co-writer's letters typed while words are dragged stay, and the words still move", async t => {
  const told = await open(t, "shared", "audioText", ["One two three four"]);
  await drag(t, ["r1", "audioText", 4, 8], ["r1", "audioText"], 15, {}, async () => {
    assert.equal(shared.nativePeer.type("r1", 0, "X", "audioText").kind, "written");
    await settle();
  });
  await settle();
  assert.deepEqual(texts("audioText"), ["XOne three two four"]);
  assert.deepEqual(told, []);
});

const commentBox = () => document.getElementById("comment-body-editable");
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

for (const field of FIELDS) test(`shared Split ${field}: the link box and its address stay while a co-writer types in the cell`, async t => {
  const told = await open(t, "shared", field, ["One two three"]);
  caretIn("r1", field, 4, 7);
  splitCell("r1", field).closest(".field-wrap").querySelector('.mini-toolbar button[data-cmd="link"]').click();
  await settle();
  const box = () => splitCell("r1", field).closest(".field-wrap").querySelector(".link-popover");
  const address = box().querySelector("input");
  address.focus();
  address.value = "example.com";
  assert.equal(shared.nativePeer.type("r1", 0, "X", field).kind, "written");
  await settle();
  assert.equal(box().hidden, false);
  assert.equal(box().querySelector("input"), address);
  assert.equal(document.activeElement, address);
  assert.equal(address.value, "example.com");
  address.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await settle();
  assert.deepEqual(texts(field), ['XOne <a href="https://example.com" target="_blank" rel="noopener">two</a> three']);
  assert.deepEqual(told, []);
});

for (const change of ["types", "removes a later beat"]) test(`shared Writer: the beat number menu stays while a co-writer ${change}`, async t => {
  await open(t, "shared", "audioText", ["One", "Two", "Three"]);
  openWriter(t, "r1", 0);
  const beat = root().querySelector('.wr-beat[data-id="r2"]'), menu = () => document.querySelector(".wr-flow-beat-menu");
  t.mock.method(beat, "getClientRects", () => [{ left: 40, right: 400, top: 10, bottom: 30 }]);
  const before = window.Range.prototype.getBoundingClientRect;
  window.Range.prototype.getBoundingClientRect = () => ({ left: 60, right: 60, top: 10, bottom: 30, width: 0, height: 20 });
  t.after(() => { window.Range.prototype.getBoundingClientRect = before; });
  beat.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: 45, clientY: 20 }));
  assert.equal(menu().hidden, false);
  if (change === "types") assert.equal(shared.nativePeer.type("r1", 0, "X").kind, "written");
  else assert.equal(shared.nativePeer.removeBeat("r3").kind, "written");
  await settle();
  assert.equal(menu().hidden, false);
  assert.equal(menu().querySelector('[data-action="next"]').disabled, change !== "types");
  press("a");
  assert.equal(menu().hidden, true);
});

test("a cell ending in one break keeps exactly that through .splitpage and .md projects", async () => {
  const doc = migrateRows({ title: "Breaks", rows: [{ id: "r1", audioText: "One<br>", visualText: "Shot<br>" }] });
  const split = migrateRows(parseSplitpageFile(buildSplitpageFile(exportDocumentOf(doc))));
  const project = parseMarkdownProject(buildMarkdownProject(exportDocumentOf(doc)));
  const md = await applyMarkdownProject(project, null, projectFileServices());
  for (const back of [split, md]) {
    assert.equal(back.rows[0].audioText, "One<br>");
    assert.equal(back.rows[0].visualText, "Shot<br>");
  }
});

function caretAtEnd(box) {
  box.focus();
  const range = document.createRange();
  range.selectNodeContents(box);
  range.collapse(false);
  document.getSelection().removeAllRanges();
  document.getSelection().addRange(range);
}

function typeIntoBox(box, words) {
  const range = document.getSelection().getRangeAt(0);
  const node = document.createTextNode(words);
  range.insertNode(node);
  range.setStartAfter(node);
  range.collapse(true);
  document.getSelection().removeAllRanges();
  document.getSelection().addRange(range);
  box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: words }));
}

function enterThenType(box) {
  box.textContent = "Line";
  caretAtEnd(box);
  press("Enter");
  assert.equal(box.innerHTML, "Line<br><br>");
  typeIntoBox(box, "two");
  assert.equal(box.innerHTML.replace(/<br>$/, ""), "Line<br>two");
}

for (const mode of MODES) test(`${mode}: Enter at the end of a comment and of a reply starts a new line`, async t => {
  const told = await open(t, mode, "audioText", ["One two three"]);
  caretIn("r1", "audioText", 4, 7);
  splitCell("r1", "audioText").closest(".field-wrap").querySelector('.mini-toolbar button[data-cmd="comment"]').click();
  await new Promise(resolve => setTimeout(resolve, 0));
  enterThenType(commentBox());
  document.getElementById("comment-post").click();
  await settle();
  assert.equal(currentDocument().comments[0].body.replace(/<br>$/, ""), "Line<br>two");
  document.getElementById("btn-comments").click();
  document.querySelector('[data-action="toggle-reply"]').click();
  enterThenType(document.querySelector(".reply-composer .cell-editable"));
  document.querySelector('[data-action="reply-post"]').click();
  await settle();
  assert.equal(currentDocument().comments[0].replies[0].body.replace(/<br>$/, ""), "Line<br>two");
  document.getElementById("btn-comments").click();
  assert.deepEqual(told, []);
});

function insideTag(cell, offset) {
  const range = document.createRange();
  range.setStart(cell.querySelector(".tag-anchor").firstChild, offset);
  range.collapse(true);
  return range;
}

const mug = '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="mug" contenteditable="false">mug</span>';

for (const mode of MODES) for (const [how, keys] of [["moved", {}], ["copied", { ctrlKey: true }]]) {
  for (const [at, expected] of [[1, "Use the Lift " + mug], [2, "Use the " + mug + "Lift "]]) {
    test(`${mode} Split: words ${how} onto a tag at ${at} land beside it and leave it whole`, async t => {
      const told = await open(t, mode, "audioText", ["Lift ", "Use the " + mug]);
      await drag(t, ["r1", "audioText", 0, 5], ["r2", "audioText"], under => insideTag(under, at), keys);
      await settle();
      assert.equal(currentDocument().rows[1].audioText.replace("&nbsp;", " "), expected);
      assert.deepEqual(told, []);
    });
  }
}

test("shared Writer: a co-writer's typing adds no nodes to a beat whose closing break is bold", async t => {
  await open(t, "shared", "audioText", ["<strong>One<br></strong>", "Two"]);
  openWriter(t, "r2", 3);
  await settle();
  const count = () => {
    const walker = document.createTreeWalker(root().querySelector('.wr-beat[data-id="r1"]'), window.NodeFilter.SHOW_TEXT);
    let nodes = 0;
    while (walker.nextNode()) nodes++;
    return nodes;
  };
  const before = count();
  for (let i = 0; i < 4; i++) {
    assert.equal(shared.nativePeer.type("r2", 0, "x", "audioText").kind, "written");
    await settle();
  }
  assert.equal(count(), before);
});

test("the drag listeners leave with the editor they belong to, over scripts and shared sessions", async t => {
  const live = { dragstart: new Set(), dragend: new Set() };
  const add = window.addEventListener.bind(window), remove = window.removeEventListener.bind(window);
  t.mock.method(window, "addEventListener", (type, listener, options) => { live[type]?.add(listener); add(type, listener, options); });
  t.mock.method(window, "removeEventListener", (type, listener, options) => { live[type]?.delete(listener); remove(type, listener, options); });
  for (let round = 0; round < 3; round++) {
    openSolo(t, { schema: 5, title: "Round " + round, rows: [{ id: "r1", status: "todo", audioText: "One" }] }, { format4: true });
    await settle();
    assert.deepEqual(await shared.enter(), { ok: true });
    assert.deepEqual(shared.leave(), { ok: true });
    await settle();
  }
  assert.ok(live.dragstart.size <= 1 && live.dragend.size <= 1, live.dragstart.size + " dragstart, " + live.dragend.size + " dragend");
});
