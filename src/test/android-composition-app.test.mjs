import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { legacyNativeState } from "./_legacy-native-state.mjs";
import { openSolo, splitCell, textOf } from "./_solo-format4.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { forceLeaveSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });
const plain = html => { const box = document.createElement("div"); box.innerHTML = html; return box.textContent; };
const source = (text = "Say hello today") => ({ schema: 2, title: "Two hello", paragraphsDecided: true, rows: [
  { id: "r1", audioText: text, visualText: text }, { id: "r2", audioText: "There", visualText: "", paragraphStart: true }
], sections: [{ id: "s1", name: "Two hello", firstSceneId: "r2" }], tags: [{ id: "t1", name: "Sword", cat: "prop" }] });

function fire(target, Kind, type, init) {
  const event = new window[Kind](type, { bubbles: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function wordIn(cell, word, nth) {
  const walker = document.createTreeWalker(cell, window.NodeFilter.SHOW_TEXT);
  for (let node; (node = walker.nextNode());) {
    for (let at = node.data.indexOf(word); at >= 0; at = node.data.indexOf(word, at + 1)) if (!nth--) return { node, at };
  }
  return assert.fail(`${word} is not in one text node of ${cell.innerHTML}`);
}

// why: an Android keyboard takes a word back into a composition without selecting it or changing the page
function takeWord(cell, word, { nth = 0, caret = word.length } = {}) {
  const input = cell instanceof window.HTMLInputElement;
  const { node, at } = input ? { node: null, at: cell.value.indexOf(word) } : wordIn(cell, word, nth);
  const place = offset => { if (input) cell.setSelectionRange(offset, offset); else document.getSelection().collapse(node, offset); };
  place(at + caret);
  document.dispatchEvent(new window.Event("selectionchange"));
  fire(cell, "CompositionEvent", "compositionstart", { cancelable: true, data: "" });
  fire(cell, "CompositionEvent", "compositionupdate", { data: word });
  let now = word;
  return {
    change(next) {
      fire(cell, "KeyboardEvent", "keydown", { key: "Unidentified", keyCode: 229, isComposing: true });
      fire(cell, "InputEvent", "beforeinput", { inputType: "insertCompositionText", isComposing: true, data: next });
      fire(cell, "CompositionEvent", "compositionupdate", { data: next });
      if (input) cell.value = cell.value.slice(0, at) + next + cell.value.slice(at + now.length);
      else node.replaceData(at, now.length, next);
      now = next;
      place(at + next.length);
      fire(cell, "InputEvent", "input", { inputType: "insertCompositionText", isComposing: true, data: next });
      return this;
    },
    async end() {
      fire(cell, "CompositionEvent", "compositionend", { data: now });
      await settle();
    }
  };
}

// why: a word is typed where the page shows the caret, so a caret left in the wrong place spoils the text
function typeOn(text) {
  const active = document.activeElement, input = active instanceof window.HTMLInputElement, selection = document.getSelection();
  const range = input ? null : selection.getRangeAt(0).cloneRange();
  const near = range && (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement);
  const target = input ? active : near.closest(".wr-beat, .wr-heading, .cell-editable");
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: text });
  Object.defineProperty(event, "getTargetRanges", { value: () => range ? [range] : [] });
  if (!target.dispatchEvent(event)) return;
  if (input) active.setRangeText(text, active.selectionStart, active.selectionEnd, "end");
  else {
    const node = document.createTextNode(text);
    range.insertNode(node);
    selection.collapse(node, text.length);
  }
  fire(target, "InputEvent", "input", { inputType: "insertText", data: text });
}

function paste(cell) {
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { files: [], types: ["text/plain"], getData: type => type === "text/plain" ? "PASTE" : "" } });
  cell.dispatchEvent(event);
  return event.defaultPrevented;
}

const caretIn = cell => cell instanceof window.HTMLInputElement ? cell.selectionStart : cellSelection(cell)?.from;

async function settle() {
  await wait(5);
  settleBeforeCapture();
  await wait(5);
}

const undo = () => sharedUndoRoute().actions.undo();
const SURFACES = {
  "Split narration": { cell: () => splitCell("r1", "audioText"), read: () => textOf("r1", "audioText"), before: "Say hello today" },
  "Split visual": { cell: () => splitCell("r1", "visualText"), read: () => textOf("r1", "visualText"), before: "Say hello today" },
  "Writer narration": { writer: true, cell: () => document.querySelector('#writer-doc .wr-beat[data-id="r1"]'), read: () => textOf("r1", "audioText"), before: "Say hello today" },
  "a scene heading": { writer: true, cell: () => document.querySelector('#writer-doc .wr-heading[data-scene="s1"]'), read: () => currentDocument().sections[0].name, before: "Two hello" },
  "the title": { cell: () => document.getElementById("doc-title"), read: () => currentDocument().title, before: "Two hello" }
};

async function open(t, shared, doc) {
  if (!shared) { openSolo(t, doc); return; }
  openSolo(t, { title: "Standby", rows: [] }, { format4: false });
  adoptReplacement(migrateRows(doc));
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { if (sharedSession() && !hook.leave().ok) forceLeaveSharedSession(); });
}

function focus(surface) {
  if (surface.writer) {
    writerControls().openWriter();
    document.getElementById("writer-doc").focus();
  } else surface.cell().focus();
  return surface.cell();
}

for (const shared of [false, true]) for (const [name, surface] of Object.entries(SURFACES)) {
  const where = `${shared ? "shared" : "solo"} ${name}`;
  const { before } = surface;

  test(`${where}: a tap on a word writes nothing and adds no undo step`, async t => {
    await open(t, shared, source());
    const cell = focus(surface);
    await takeWord(cell, "hello", { caret: 2 }).end();
    assert.equal(plain(surface.read()), before);
    assert.notEqual(undo()?.ok, true);
    assert.equal(plain(surface.read()), before);
  });

  for (const [what, next, caret] of [["one more letter", "hellos", 5], ["a suggestion", "yellow", 3], ["a letter fewer", "hell", 5], ["a letter in the middle", "heillo", 2]]) {
    test(`${where}: ${what} changes the word in place, and one Undo takes it back`, async t => {
      await open(t, shared, source());
      const cell = focus(surface);
      await takeWord(cell, "hello", { caret }).change(next).end();
      assert.equal(plain(surface.read()), before.replace("hello", next));
      assert.equal(undo().ok, true);
      assert.equal(plain(surface.read()), before);
    });
  }

  for (const [word, next, back] of [["recieve", "receive", 0], ["recieve", "receive", 3], ["bang", "clang", 0], ["hellos", "hello", 0], ["cat", "cut", 3]]) {
    test(`${where}: "${word}" corrected to "${next}" keeps a caret ${back} from its end, and typing goes on there`, async t => {
      const doc = source(`I ${word} it`);
      await open(t, shared, { ...doc, title: `I ${word} it`, sections: [{ ...doc.sections[0], name: `I ${word} it` }] });
      const cell = focus(surface), taken = takeWord(cell, word).change(next), at = 2 + next.length - back;
      if (cell instanceof window.HTMLInputElement) cell.setSelectionRange(at, at);
      else setCellSelection(cell, at, at);
      await taken.end();
      assert.equal(plain(surface.read()), `I ${next} it`);
      assert.equal(caretIn(surface.cell()), at);
      typeOn("X");
      await settle();
      const cut = next.length - back;
      assert.equal(plain(surface.read()), `I ${next.slice(0, cut)}X${next.slice(cut)} it`);
    });
  }

  test(`${where}: a word deleted letter by letter is gone`, async t => {
    await open(t, shared, source());
    const cell = focus(surface);
    await takeWord(cell, "hello").change("he").change("").end();
    assert.equal(plain(surface.read()).trim(), before.replace("hello", "").trim());
  });
}

test("a second tap on the same word still writes nothing", async t => {
  openSolo(t, source());
  for (const caret of [1, 5]) {
    const cell = focus(SURFACES["Split narration"]);
    await takeWord(cell, "hello", { caret }).end();
  }
  assert.equal(textOf(), "Say hello today");
});

test("a tap elsewhere in the cell that ends the composition keeps its caret", async t => {
  openSolo(t, source());
  const cell = focus(SURFACES["Split narration"]), word = takeWord(cell, "hello");
  setCellSelection(cell, 1, 1);
  await word.end();
  assert.deepEqual(cellSelection(splitCell()), { from: 1, to: 1 });
});

for (const [text, word, options, next, expected] of [
  ["the the end", "the", { nth: 0 }, "them", "them the end"],
  ["the the end", "the", { nth: 1, caret: 0 }, "them", "the them end"],
  ["hello hello", "hello", { nth: 0, caret: 5 }, "hellos", "hellos hello"],
  ["hello hello", "hello", { nth: 1, caret: 0 }, "yellow", "hello yellow"],
  ["haha", "ha", { nth: 0 }, "hat", "hatha"],
  ["haha", "ha", { nth: 1, caret: 0 }, "hat", "hahat"]
]) for (const field of ["audioText", "visualText"]) {
  test(`${field} "${text}": the composed one of two equal words changes to "${expected}"`, async t => {
    openSolo(t, source(text));
    const cell = splitCell("r1", field);
    cell.focus();
    await takeWord(cell, word, options).change(next).end();
    assert.equal(textOf("r1", field), expected);
  });
}

test("typing the letter that stands before the caret still adds it", async t => {
  openSolo(t, source("Say hall"));
  const cell = splitCell();
  cell.focus();
  const { node } = wordIn(cell, "hall", 0);
  document.getSelection().collapse(node, 8);
  fire(cell, "CompositionEvent", "compositionstart", { cancelable: true, data: "" });
  fire(cell, "InputEvent", "beforeinput", { inputType: "insertCompositionText", isComposing: true, data: "l" });
  fire(cell, "CompositionEvent", "compositionupdate", { data: "l" });
  node.insertData(8, "l");
  document.getSelection().collapse(node, 9);
  fire(cell, "InputEvent", "input", { inputType: "insertCompositionText", isComposing: true, data: "l" });
  fire(cell, "CompositionEvent", "compositionend", { data: "l" });
  await settle();
  assert.equal(textOf(), "Say halll");
});

for (const [name, html, word, next, expected] of [
  ["bold", "Say <b>hello</b> today", "hello", "hellos", "Say <strong>hellos</strong> today"],
  ["a link", 'Say <a href="https://example.com/">hello</a> today', "hello", "hullo", /<a [^>]*href="https:\/\/example\.com\/"[^>]*>hullo<\/a>/],
  ["a comment", 'Say <span class="cmt-anchor" data-cmt="c1">hello</span> today', "hello", "hullo", /data-cmt="c1"[^>]*>hullo<\/span>/]
]) {
  test(`${name} stays on the whole of a changed word`, async t => {
    openSolo(t, { ...source(html), comments: [{ id: "c1", rowId: "r1", field: "audioText", body: "Why?", author: "Ann", createdAt: "2026-01-01T00:00:00.000Z" }] });
    const cell = splitCell();
    cell.focus();
    await takeWord(cell, word).change(next).end();
    if (typeof expected === "string") assert.equal(textOf(), expected);
    else assert.match(textOf(), expected);
    assert.equal(plain(textOf()), `Say ${next} today`);
  });
}

test("a word that touches a tag changes without touching the tag", async t => {
  openSolo(t, source('A <span class="tag-anchor" data-tag-cat="prop" data-tag-name="Sword">sword</span>fish here'));
  const stored = textOf("r1", "visualText"), cell = () => splitCell("r1", "visualText");
  assert.match(stored, /tag-anchor/);
  cell().focus();
  await takeWord(cell(), "fish", { caret: 0 }).end();
  assert.equal(textOf("r1", "visualText"), stored);
  await takeWord(cell(), "fish").change("fishes").end();
  assert.equal(textOf("r1", "visualText"), stored.replace("fish", "fishes"));
  await takeWord(cell(), "fishes", { caret: 0 }).change("").end();
  assert.equal(textOf("r1", "visualText"), stored.replace("fish", ""));
});

test("a word that starts in bold and ends outside it keeps the bold where it was", async t => {
  openSolo(t, source("Say <strong>hel</strong>lo today"));
  const cell = splitCell();
  cell.focus();
  const bold = cell.querySelector("strong").firstChild, tail = cell.querySelector("strong").nextSibling;
  document.getSelection().collapse(tail, 2);
  fire(cell, "CompositionEvent", "compositionstart", { cancelable: true, data: "" });
  fire(cell, "CompositionEvent", "compositionupdate", { data: "hello" });
  bold.data = "hellos";
  tail.deleteData(0, 2);
  document.getSelection().collapse(bold, 6);
  fire(cell, "InputEvent", "input", { inputType: "insertCompositionText", isComposing: true, data: "hellos" });
  fire(cell, "CompositionEvent", "compositionend", { data: "hellos" });
  await settle();
  assert.equal(textOf(), "Say <strong>hel</strong>los today");
});

test("a tap elsewhere that ends a changed word keeps its caret beside a co-writer's edit", async t => {
  await open(t, true, source());
  const cell = focus(SURFACES["Split narration"]), word = takeWord(cell, "hello").change("yellow");
  hook.nativePeer.type("r1", 0, "Now ");
  setCellSelection(cell, 1, 1);
  await word.end();
  assert.equal(textOf(), "Now Say yellow today");
  assert.deepEqual(cellSelection(splitCell()), { from: 5, to: 5 });
});

test("Redo puts the caret back after a corrected word", async t => {
  openSolo(t, source("I recieve it"));
  const cell = focus(SURFACES["Split narration"]);
  await takeWord(cell, "recieve").change("receive").end();
  assert.equal(undo().ok, true);
  assert.equal(sharedUndoRoute().actions.redo().ok, true);
  assert.equal(textOf(), "I receive it");
  sharedUndoRoute().replay("undo");
  sharedUndoRoute().replay("redo");
  assert.deepEqual(cellSelection(splitCell()), { from: 9, to: 9 });
});

for (const shared of [false, true]) for (const [next, expected] of [["hello", "Say helloPASTE today"], ["hellos", "Say hellosPASTE today"], ["jello", "Say jelloPASTE today"]]) {
  test(`${shared ? "shared" : "solo"} Writer: text pasted while "hello" is composed into "${next}" lands after the word`, async t => {
    await open(t, shared, source());
    const said = t.mock.method(notices, "show", () => {});
    const cell = focus(SURFACES["Writer narration"]), word = takeWord(cell, "hello");
    if (next !== "hello") word.change(next);
    assert.equal(paste(cell), true);
    await word.end();
    assert.equal(plain(textOf()), expected);
    assert.equal(said.mock.callCount(), 0);
  });
}

for (const shared of [false, true]) for (const next of ["hello", "yellow"]) for (const [what, select] of [
  ["a tap before the word", cell => { setCellSelection(cell, 1, 1); }],
  ["a tap after the word", (cell, end) => { setCellSelection(cell, end + 3, end + 3); }],
  ["a selection after the word", (cell, end) => { setCellSelection(cell, end + 1, end + 6); }],
  ["a selection of the word", (cell, end) => { setCellSelection(cell, 4, end); }],
  ["a tap inside the word", cell => { setCellSelection(cell, 6, 6); }]
]) {
  test(`${shared ? "shared" : "solo"} Writer: ${what} after a paste into "${next}" replaces nothing`, async t => {
    await open(t, shared, source());
    const said = t.mock.method(notices, "show", () => {});
    const cell = focus(SURFACES["Writer narration"]), word = takeWord(cell, "hello"), end = 4 + next.length;
    if (next !== "hello") word.change(next);
    assert.equal(paste(cell), true);
    select(cell, end);
    await word.end();
    const at = what === "a tap inside the word" ? 6 : end, text = `Say ${next} today`;
    assert.equal(plain(textOf()), `${text.slice(0, at)}PASTE${text.slice(at)}`);
    assert.equal(textOf("r2"), "There");
    assert.equal(said.mock.callCount(), 0);
    assert.equal(caretIn(SURFACES["Writer narration"].cell()), at + 5);
  });
}

for (const [what, next, move] of [
  ["an unchanged word", "hello"], ["a changed word", "yellow"], ["a changed word and a tap elsewhere", "yellow", 1]
]) {
  test(`shared Writer: a paste waiting on ${what} lands there after a co-writer types before it`, async t => {
    await open(t, true, source());
    const said = t.mock.method(notices, "show", () => {});
    const cell = focus(SURFACES["Writer narration"]), word = takeWord(cell, "hello");
    if (next !== "hello") word.change(next);
    assert.equal(paste(cell), true);
    hook.nativePeer.type("r1", 0, "Now ");
    if (move) setCellSelection(cell, move, move);
    await word.end();
    assert.equal(plain(textOf()), `Now Say ${next}PASTE today`);
    assert.equal(caretIn(SURFACES["Writer narration"].cell()), `Now Say ${next}PASTE`.length);
    assert.equal(said.mock.callCount(), 0);
  });
}

for (const shared of [false, true]) for (const peer of shared ? [false, true] : [false]) {
  test(`${shared ? "shared" : "solo"} Writer: a paste waiting on a new word lands after it${peer ? " beside a co-writer's typing" : ""}`, async t => {
    await open(t, shared, source("Say today"));
    const said = t.mock.method(notices, "show", () => {});
    const cell = focus(SURFACES["Writer narration"]), { node } = wordIn(cell, "today", 0);
    document.getSelection().collapse(node, 4);
    fire(cell, "CompositionEvent", "compositionstart", { cancelable: true, data: "" });
    fire(cell, "CompositionEvent", "compositionupdate", { data: "it" });
    node.insertData(4, "it");
    document.getSelection().collapse(node, 6);
    fire(cell, "InputEvent", "input", { inputType: "insertCompositionText", isComposing: true, data: "it" });
    assert.equal(paste(cell), true);
    if (peer) hook.nativePeer.type("r1", 0, "Now ");
    fire(cell, "CompositionEvent", "compositionend", { data: "it" });
    await settle();
    assert.equal(plain(textOf()), `${peer ? "Now " : ""}Say itPASTEtoday`);
    assert.equal(said.mock.callCount(), 0);
  });
}

for (const [what, at, letters, expected] of [
  ["before the word", 0, "Now ", "Now Say hellos today"], ["after the word", 15, " only", "Say hellos today only"]
]) {
  test(`a co-writer typing ${what} during the composition keeps both edits`, async t => {
    await open(t, true, source());
    const cell = focus(SURFACES["Split narration"]), word = takeWord(cell, "hello").change("hellos");
    hook.nativePeer.type("r1", at, letters);
    await word.end();
    assert.equal(textOf(), expected);
    assert.equal(undo().ok, true);
    assert.equal(textOf(), expected.replace("hellos", "hello"));
  });
}

for (const [what, first, second, glue, next, expected] of [
  ["in the joined part", "Say", "hello today", " ", "yellow", "Say yellow today"],
  ["at the seam, with a letter added", "Say hel", "lo today", "", "hellos", "Say hellos today"],
  ["across the seam, replaced", "Say hel", "lo today", "", "yacht", "Say yacht today"],
  ["across the seam, deleted", "Say hel", "lo today", "", "", "Say  today"]
]) {
  test(`a word ${what} in a joined beat changes in place, and one Undo takes it back`, async t => {
    openSolo(t, { title: "Standby", rows: [] }, { format4: false });
    adoptReplacement(migrateRows({ title: "Script", rows: [{ id: "r1", audioText: first, visualText: "" }, { id: "r2", audioText: second, visualText: "" }] }));
    assert.deepEqual(await hook.enterFrom(legacyNativeState()), { ok: true });
    t.after(() => { if (sharedSession() && !hook.leave().ok) forceLeaveSharedSession(); });
    assert.equal(hook.nativePeer.join("r2", "r1", glue).kind, "written");
    await wait(5);
    const cell = splitCell(), before = textOf();
    assert.equal(plain(before), `${first}${glue}${second}`);
    cell.focus();
    await takeWord(cell, "hello").change(next).end();
    assert.equal(plain(textOf()), expected);
    assert.equal(undo().ok, true);
    assert.equal(textOf(), before);
  });
}

test("a co-writer's letters inside the composed word are kept, and the writer is told", async t => {
  await open(t, true, source());
  const said = t.mock.method(notices, "show", () => {});
  const cell = focus(SURFACES["Split narration"]), word = takeWord(cell, "hello").change("yellow");
  hook.nativePeer.type("r1", 6, "XY");
  await word.end();
  assert.equal(textOf(), "Say heXYllo today");
  assert.equal(plain(splitCell().innerHTML), "Say heXYllo today");
  assert.equal(said.mock.callCount(), 1);
});

test("an unchanged composition still lets a co-writer's held edit onto the page", async t => {
  await open(t, true, source());
  const cell = focus(SURFACES["Split narration"]), word = takeWord(cell, "hello");
  hook.nativePeer.type("r1", 0, "Now ");
  await word.end();
  assert.equal(textOf(), "Now Say hello today");
  assert.equal(plain(splitCell().innerHTML), "Now Say hello today");
});

test("a word taken into a composition straight after typing changes in place", async t => {
  openSolo(t, source());
  const cell = splitCell();
  cell.focus();
  setCellSelection(cell, 9, 9);
  const { node } = wordIn(cell, "hello", 0);
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const typed = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "s" });
  Object.defineProperty(typed, "getTargetRanges", { value: () => [range] });
  if (cell.dispatchEvent(typed)) {
    node.insertData(9, "s");
    document.getSelection().collapse(node, 10);
    fire(cell, "InputEvent", "input", { inputType: "insertText", data: "s" });
  }
  await takeWord(cell, "hellos").change("yellows").end();
  assert.equal(textOf(), "Say yellows today");
});

function typeWord(cell, before, word, selected = 0) {
  const { node } = wordIn(cell, before, 0), at = before.length;
  document.getSelection().setBaseAndExtent(node, at, node, at + selected);
  document.dispatchEvent(new window.Event("selectionchange"));
  fire(cell, "CompositionEvent", "compositionstart", { cancelable: true, data: "" });
  node.deleteData(at, selected);
  for (let i = 1; i <= word.length; i++) {
    const data = word.slice(0, i);
    fire(cell, "CompositionEvent", "compositionupdate", { data });
    node.insertData(at + i - 1, word[i - 1]);
    document.getSelection().collapse(node, at + i);
    fire(cell, "InputEvent", "input", { inputType: "insertCompositionText", isComposing: true, data });
  }
  return { async end() {
    fire(document.getElementById("writer-doc"), "CompositionEvent", "compositionend", { data: word });
    await settle();
  } };
}

const beatCell = id => document.querySelector(`#writer-doc .wr-beat[data-id="${id}"]`);
function tapBeat(id, at) {
  setCellSelection(beatCell(id), at, at);
  document.dispatchEvent(new window.Event("selectionchange"));
}

for (const shared of [false, true]) for (const [what, compose, stored] of [
  ["a new word", cell => typeWord(cell, "Say ", "oh "), "Say oh hello today"],
  ["a new word at the end", cell => typeWord(cell, "Say hello today", " ok"), "Say hello today ok"],
  ["a word that replaces a selected one", cell => typeWord(cell, "Say ", "yellow", 5), "Say yellow today"],
  ["a selected word composed again", cell => typeWord(cell, "Say ", "hello", 5), "Say hello today"],
  ["a corrected word", cell => takeWord(cell, "hello").change("yellow"), "Say yellow today"],
  ["a deleted word", cell => takeWord(cell, "hello").change(""), "Say  today"],
  ["an unchanged word", cell => takeWord(cell, "hello"), "Say hello today"]
]) for (const pasted of [false, true]) for (const peer of shared ? [false, true] : [false]) {
  const name = `${shared ? "shared" : "solo"} Writer: ${what}${pasted ? " and a waiting paste" : ""}`;
  test(`${name} is stored when the caret is already in another beat${peer ? ", beside a co-writer's typing" : ""}`, async t => {
    await open(t, shared, source());
    const said = t.mock.method(notices, "show", () => {});
    const word = compose(focus(SURFACES["Writer narration"]));
    if (pasted) assert.equal(paste(beatCell("r1")), true);
    if (peer) { hook.nativePeer.type("r1", 0, "Now "); hook.nativePeer.type("r2", 0, "And "); }
    tapBeat("r2", 2);
    await word.end();
    const end = { "a new word": 7, "a new word at the end": 18, "a word that replaces a selected one": 10, "a selected word composed again": 9, "a corrected word": 10, "a deleted word": 4, "an unchanged word": 9 }[what];
    const first = (peer ? "Now " : "") + (pasted ? stored.slice(0, end) + "PASTE" + stored.slice(end) : stored);
    assert.equal(plain(textOf()), first);
    assert.equal(textOf("r2"), peer ? "And There" : "There");
    assert.equal(plain(beatCell("r1").innerHTML), first);
    assert.equal(caretIn(beatCell("r2")), peer ? 6 : 2);
    typeOn("X");
    await settle();
    assert.equal(textOf("r2"), peer ? "And ThXere" : "ThXere");
    assert.equal(plain(textOf()), first);
    assert.equal(said.mock.callCount(), 0);
  });
}

for (const shared of [false, true]) {
  test(`${shared ? "shared" : "solo"} Writer: a word behind an invisible character is stored when each step reaches the page on its own`, async t => {
    await open(t, shared, source("hello wor<strong>k</strong>"));
    const said = t.mock.method(notices, "show", () => {});
    const cell = focus(SURFACES["Writer narration"]), { node } = wordIn(cell, "hello", 0);
    if (!node.data.startsWith("\u200b")) node.insertData(0, "\u200b");
    const passed = async () => {
      document.dispatchEvent(new window.Event("selectionchange"));
      await wait(20);
    };
    const word = takeWord(cell, "hello");
    await passed();
    word.change("yellow");
    await passed();
    setCellSelection(beatCell("r2"), 2, 2);
    await passed();
    await word.end();
    await passed();
    assert.equal(textOf(), "yellow wor<strong>k</strong>");
    assert.equal(plain(beatCell("r1").innerHTML).replace(/\u200b/g, ""), "yellow work");
    assert.equal(caretIn(beatCell("r2")), 2);
    typeOn("X");
    await settle();
    assert.equal(textOf("r2"), "ThXere");
    assert.equal(said.mock.callCount(), 0);
  });
}

for (const shared of [false, true]) for (const [what, select] of [
  ["a scene heading", () => {
    const heading = SURFACES["a scene heading"].cell();
    document.getSelection().collapse(wordIn(heading, "Two", 0).node, 3);
  }],
  ["a selection across two beats", () => {
    const from = wordIn(beatCell("r1"), "Say", 0), to = wordIn(beatCell("r2"), "There", 0);
    document.getSelection().setBaseAndExtent(from.node, 1, to.node, 3);
  }]
]) for (const [word, compose, stored] of [
  ["a new word", cell => typeWord(cell, "Say ", "oh "), "Say oh hello today"],
  ["a corrected word", cell => takeWord(cell, "hello").change("yellow"), "Say yellow today"]
]) {
  test(`${shared ? "shared" : "solo"} Writer: ${word} is stored when the caret has left for ${what}`, async t => {
    await open(t, shared, source());
    const said = t.mock.method(notices, "show", () => {});
    const composed = compose(focus(SURFACES["Writer narration"]));
    select();
    const places = () => {
      const { anchor, head } = writerControls().writerFlowControl().selection();
      return [anchor, head];
    };
    const before = places();
    document.dispatchEvent(new window.Event("selectionchange"));
    await composed.end();
    assert.equal(plain(textOf()), stored);
    assert.deepEqual(places(), before);
    assert.equal(said.mock.callCount(), 0);
  });
}

for (const [what, compose, expected] of [
  ["a corrected word across the seam", cell => takeWord(cell, "hello").change("yacht"), "Say yacht today"],
  ["a word that replaces a selection across the seam", cell => {
    const from = wordIn(cell, "hello", 0);
    document.getSelection().setBaseAndExtent(from.node, from.at, from.node, from.at + 5);
    fire(cell, "CompositionEvent", "compositionstart", { cancelable: true, data: "" });
    fire(cell, "CompositionEvent", "compositionupdate", { data: "yacht" });
    from.node.replaceData(from.at, 5, "yacht");
    return { async end() { fire(cell, "CompositionEvent", "compositionend", { data: "yacht" }); await settle(); } };
  }, "Say yacht today"]
]) {
  test(`${what} of a joined beat is stored when the caret has left for the next beat`, async t => {
    openSolo(t, { title: "Standby", rows: [] }, { format4: false });
    adoptReplacement(migrateRows({ title: "Script", rows: [{ id: "r1", audioText: "Say hel", visualText: "" },
      { id: "r2", audioText: "lo today", visualText: "" }, { id: "r3", audioText: "There", visualText: "" }] }));
    assert.deepEqual(await hook.enterFrom(legacyNativeState()), { ok: true });
    t.after(() => { if (sharedSession() && !hook.leave().ok) forceLeaveSharedSession(); });
    assert.equal(hook.nativePeer.join("r2", "r1", "").kind, "written");
    await wait(5);
    const before = textOf(), word = compose(focus(SURFACES["Writer narration"]));
    tapBeat("r3", 2);
    await word.end();
    assert.equal(plain(textOf()), expected);
    assert.equal(caretIn(beatCell("r3")), 2);
    assert.equal(undo().ok, true);
    assert.equal(textOf(), before);
  });
}

for (const shared of [false, true]) for (const peer of shared ? [false, true] : [false]) {
  test(`${shared ? "shared" : "solo"} Writer: a paste waiting on a word composed inside typed letters lands after it once the caret has left${peer ? ", beside a co-writer's typing" : ""}`, async t => {
    await open(t, shared, source());
    const said = t.mock.method(notices, "show", () => {});
    const cell = focus(SURFACES["Writer narration"]);
    document.getSelection().collapse(wordIn(cell, "hello", 0).node, 9);
    typeOn("s");
    const word = typeWord(cell, "Say hello", "q");
    assert.equal(paste(cell), true);
    if (peer) hook.nativePeer.type("r1", 0, "Now ");
    tapBeat("r2", 2);
    await word.end();
    assert.equal(plain(textOf()), `${peer ? "Now " : ""}Say helloqPASTEs today`);
    assert.equal(caretIn(beatCell("r2")), 2);
    assert.equal(said.mock.callCount(), 0);
  });
}

for (const nested of [false, true]) for (const [what, next, edits, kept] of [
  ["nothing", "hello", [], "Say helloPASTE today"],
  ["nothing", "yellow", [], "Say yellowPASTE today"],
  ["letters inside the word", "hello", [peer => peer.type("r1", 6, "XX")], "Say heXXllo today"],
  ["a deletion of the word", "hello", [peer => peer.delete("r1", 4, 9)], "Say  today"],
  ["letters inside and before the word", "hello", [peer => peer.type("r1", 6, "XX"), peer => peer.type("r1", 0, "Now then ")], "Now then Say heXXllo today"],
  ...nested ? [["letters before the word", "hello", [peer => peer.type("r1", 0, "Now then ")], "Now then Say hello today"],
    ["letters before the word", "yellow", [peer => peer.type("r1", 0, "Now then ")], "Now then Say yellow today"]] : []
]) {
  test(`shared Writer: a paste waiting on "hello" composed into "${next}"${nested ? " straight after typing" : ""}, with ${what} from a co-writer`, async t => {
    await open(t, true, source());
    const said = t.mock.method(notices, "show", () => {});
    const cell = focus(SURFACES["Writer narration"]);
    if (nested) {
      const { node } = wordIn(cell, "hello", 0);
      document.getSelection().collapse(node, 9);
      typeOn("!");
    }
    const word = takeWord(cell, "hello");
    if (next !== "hello") word.change(next);
    assert.equal(paste(cell), true);
    for (const edit of edits) edit(hook.nativePeer);
    await word.end();
    const typed = nested ? what.startsWith("a deletion") ? "Say ! today" : kept.replace(/ today$/, "! today") : kept;
    assert.equal(plain(textOf()), typed);
    assert.equal(plain(SURFACES["Writer narration"].cell().innerHTML), typed);
    assert.equal(said.mock.callCount(), edits.length ? 1 : 0);
  });
}

for (const shared of [false, true]) for (const [what, compose, first] of [
  ["a new word", cell => typeWord(cell, "Say hello today", " oh"), "Say hello today oh"],
  ["a corrected word", cell => takeWord(cell, "hello").change("yellow"), "Say yellow today"]
]) for (const [where, select, read, second] of [
  ["another beat", () => { tapBeat("r2", 5); }, () => textOf("r2"), "There zz"],
  ["a scene heading", () => {
    const { node } = wordIn(SURFACES["a scene heading"].cell(), "Two hello", 0);
    document.getSelection().collapse(node, 9);
    document.dispatchEvent(new window.Event("selectionchange"));
  }, () => currentDocument().sections[0].name, "Two hello zz"]
]) {
  test(`${shared ? "shared" : "solo"} Writer: ${what} that is never ended is stored when a word starts in ${where}`, async t => {
    await open(t, shared, source());
    const said = t.mock.method(notices, "show", () => {});
    compose(focus(SURFACES["Writer narration"]));
    select();
    const next = where === "another beat" ? beatCell("r2") : SURFACES["a scene heading"].cell(), before = next.textContent.replace(/\u200b/g, "");
    await typeWord(next, before, " zz").end();
    assert.equal(plain(textOf()), first);
    assert.equal(plain(read()), second);
    assert.equal(plain(beatCell("r1").innerHTML), first);
    const shown = where === "another beat" ? beatCell("r2") : SURFACES["a scene heading"].cell();
    assert.equal(plain(shown.innerHTML), second);
    assert.equal(said.mock.callCount(), 0);
  });
}

for (const shared of [false, true]) for (const [what, compose, stored] of [
  ["a new word", cell => typeWord(cell, "Say hello today", " oh"), "Say hello today oh"],
  ["a corrected word", cell => takeWord(cell, "hello").change("yellow"), "Say yellow today"],
  ["a word composed inside typed letters", cell => {
    document.getSelection().collapse(wordIn(cell, "hello", 0).node, 9);
    typeOn("s");
    return typeWord(cell, "Say hello", "q");
  }, "Say helloqs today"]
]) for (const left of [true, false]) {
  test(`${shared ? "shared" : "solo"} Writer: ${what} off the screen ${left ? "does not scroll the page once the caret has left" : "is still scrolled to while the caret is in it"}`, async t => {
    await open(t, shared, source());
    const word = compose(focus(SURFACES["Writer narration"])), scrolls = [];
    if (left) tapBeat("r2", 2);
    const box = node => {
      const beat = (node.nodeType === 1 ? node : node.parentElement).closest(".wr-beat"), top = beat?.dataset.id === "r1" ? -1500 : 400;
      return { top, bottom: top + 20, left: 50, right: 60, width: 10, height: 20, x: 50, y: top };
    };
    t.mock.method(window.Element.prototype, "scrollBy", options => { scrolls.push(options.top); });
    t.mock.method(window.Element.prototype, "getBoundingClientRect", function () { return box(this); });
    t.mock.method(window.Range.prototype, "getBoundingClientRect", function () { return box(this.startContainer); });
    await word.end();
    await wait(40);
    assert.equal(plain(textOf()), stored);
    if (left) assert.deepEqual(scrolls, []);
    else assert.ok(scrolls.length > 0 && scrolls.every(top => top < 0));
  });
}

test("typing on after a tag keyword keeps the letters in order and the tag open", async t => {
  openSolo(t, source(""));
  const cell = () => splitCell("r1", "visualText");
  cell().focus();
  setCellSelection(cell(), 0, 0);
  document.dispatchEvent(new window.Event("selectionchange"));
  const put = text => {
    const range = document.getSelection().getRangeAt(0);
    if (range.startContainer.nodeType === 3) {
      const node = range.startContainer, at = range.startOffset;
      node.insertData(at, text);
      document.getSelection().collapse(node, at + text.length);
    } else {
      const node = document.createTextNode(text);
      range.insertNode(node);
      document.getSelection().collapse(node, text.length);
    }
  };
  const compose = async word => {
    fire(cell(), "CompositionEvent", "compositionstart", { cancelable: true, data: "" });
    for (let i = 1; i <= word.length; i++) {
      const data = word.slice(0, i);
      fire(cell(), "InputEvent", "beforeinput", { inputType: "insertCompositionText", isComposing: true, data });
      fire(cell(), "CompositionEvent", "compositionupdate", { data });
      put(word[i - 1]);
      fire(cell(), "InputEvent", "input", { inputType: "insertCompositionText", isComposing: true, data });
    }
    fire(cell(), "CompositionEvent", "compositionend", { data: word });
    await wait(2);
  };
  const key = async data => {
    const range = document.getSelection().getRangeAt(0).cloneRange();
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data });
    Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
    if (cell().dispatchEvent(event)) { put(data); fire(cell(), "InputEvent", "input", { inputType: "insertText", data }); }
    await wait(2);
  };
  await compose("sfx");
  await key(":");
  await key(" ");
  await compose("bang");
  assert.equal(cellSelection(cell()).from, "sfx: bang".length);
  assert.ok(cell().querySelector(".plain-tag-keyword"));
  const shown = () => plain(cell().innerHTML).replace(/\u200b/g, "");
  await takeWord(cell(), "bang").change("clang").end();
  assert.equal(shown(), "sfx: clang");
  assert.equal(cellSelection(cell()).from, "sfx: clang".length);
  assert.ok(cell().querySelector(".plain-tag-keyword"));
  await key(" ");
  await compose("ok");
  await settle();
  assert.equal(shown(), "sfx: clang ok");
});
