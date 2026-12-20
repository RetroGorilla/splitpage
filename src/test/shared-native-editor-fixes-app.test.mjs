import "./_legacy-solo.mjs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { adoptReplacement, currentCapabilities, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { createSessionCapabilities } from "../application/session/capabilities.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { buildExportDocument } from "../core/document/export-document.ts";
import { buildSplitpageFile, parseProjectFileState } from "../adapters/formats/project-file.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const peer = hook.nativePeer;
const wait = (ms = 45) => new Promise(resolve => setTimeout(resolve, ms));
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

const docTitle = () => document.getElementById("doc-title");
const writerTitle = () => document.getElementById("writer-title");
const emptyInput = () => document.querySelector(".empty-script-input");
const addBarBtn = () => document.querySelector('.add-row-bar [data-action="add-row"]');
const firstRowBtn = () => document.querySelector('.empty-state [data-action="add-row"]');
const audioCell = id => document.querySelector(`#rows .cell-editable[data-id="${id}"][data-field="audioText"]`);

function beforeInput(target, inputType, data = null, options = {}) {
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data, ...options });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function pressKey(target, key, options = {}) {
  const event = new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...options });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

async function enter(t, { title = "Draft", rows = [{ id: "r1", audioText: "Alpha" }, { id: "r2", audioText: "Beta" }], writer = false } = {}) {
  adoptReplacement(migrateRows({ schema: 2, title, paragraphsDecided: true, rows }));
  const show = t.mock.method(notices, "show", () => {});
  if (writer) writerControls().openWriter();
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => {
    writerControls().closeWriter();
    if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true });
  });
  return { show, notices: () => show.mock.calls.map(call => call.arguments) };
}

test("a shared title with literal brackets survives leaving and reopening the saved file", async t => {
  await enter(t, { title: "Lesson" });
  const input = docTitle(), title = "Understanding <div> tags";
  input.focus();
  input.setSelectionRange(0, input.value.length);
  assert.equal(beforeInput(input, "insertText", title), true);
  await wait();
  assert.equal(hook.read().peer.title, title);
  assert.deepEqual(hook.leave(), { ok: true });
  assert.equal(currentDocument().title, title);
  const doc = buildExportDocument(currentDocument(), "2026-12-12T12:00:00Z", { production: [], commentNumbers: {}, broll: [] });
  const saved = buildSplitpageFile(doc);
  const reopened = await parseProjectFileState({ name: "Lesson.splitpage", text: async () => saved }, null);
  assert.equal(reopened.state.title, title);
});

test("shared Split and Writer title editing supports buffered typing, deletes, paste, cut, IME, and undo/redo", async t => {
  const f = await enter(t, { title: "Hello" });
  const input = docTitle();
  input.focus();
  input.setSelectionRange(5, 5);
  assert.equal(beforeInput(input, "insertText", " "), true);
  assert.equal(beforeInput(input, "insertText", "W"), true);
  assert.equal(beforeInput(input, "insertText", "o"), true);
  assert.equal(input.value, "Hello Wo");
  assert.equal(hook.read().app.title, "Hello ");
  await wait();
  assert.equal(hook.read().app.title, "Hello Wo");
  assert.equal(hook.read().peer.title, "Hello Wo");
  assert.equal(document.title.includes("Hello Wo"), true);
  assert.equal(input.selectionStart, 8);

  input.setSelectionRange(0, 0);
  assert.equal(beforeInput(input, "deleteContentBackward"), true);
  input.setSelectionRange(8, 8);
  assert.equal(beforeInput(input, "deleteContentForward"), true);
  assert.deepEqual(f.notices(), []);

  assert.equal(beforeInput(input, "deleteContentBackward"), true);
  await wait();
  assert.equal(hook.read().app.title, "Hello W");
  assert.equal(hook.read().peer.title, "Hello W");

  const paste = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: {
      types: ["text/plain", "text/html"],
      getData: type => type === "text/plain" ? "orld" : type === "text/html" ? "<b>orld</b>" : ""
    }
  });
  input.dispatchEvent(paste);
  assert.equal(paste.defaultPrevented, true);
  await tick();
  assert.equal(hook.read().app.title, "Hello World");
  assert.equal(hook.read().peer.title, "Hello World");

  let cutText = "";
  input.setSelectionRange(5, 11);
  const cut = new window.Event("cut", { bubbles: true, cancelable: true });
  Object.defineProperty(cut, "clipboardData", { value: { setData: (_type, value) => { cutText = value; } } });
  input.dispatchEvent(cut);
  assert.equal(cut.defaultPrevented, true);
  assert.equal(cutText, " World");
  await tick();
  assert.equal(hook.read().app.title, "Hello");
  assert.equal(hook.read().peer.title, "Hello");

  assert.equal(pressKey(input, "z", { ctrlKey: true }), true);
  await tick();
  assert.equal(hook.read().app.title, "Hello World");
  assert.equal(hook.read().peer.title, "Hello World");
  assert.equal(input.value, "Hello World");
  assert.equal(input.selectionStart, 5);
  assert.equal(input.selectionEnd, 11);

  writerControls().openWriter();
  const wt = writerTitle();
  assert.equal(wt.value, "Hello World");
  wt.focus();
  wt.setSelectionRange(11, 11);
  wt.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, cancelable: true, data: "" }));
  wt.value = "Hello World案";
  wt.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", isComposing: true, data: "案" }));
  assert.equal(hook.read().app.title, "Hello World");
  wt.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: "" }));
  assert.equal(wt.value, "Hello World");
  assert.equal(hook.read().app.title, "Hello World");

  wt.setSelectionRange(11, 11);
  wt.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, cancelable: true, data: "" }));
  wt.value = "Hello World!";
  wt.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: "!" }));
  await tick();
  assert.equal(hook.read().app.title, "Hello World!");
  assert.equal(hook.read().peer.title, "Hello World!");
  assert.equal(docTitle().value, "Hello World!");

  assert.equal(pressKey(wt, "z", { ctrlKey: true }), true);
  await tick();
  assert.equal(hook.read().app.title, "Hello World");
  assert.equal(document.activeElement, wt);
  assert.equal(pressKey(wt, "y", { ctrlKey: true }), true);
  await tick();
  assert.equal(hook.read().app.title, "Hello World!");
  assert.deepEqual(f.notices(), []);
});

function pasteText(target, text) {
  const paste = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", { value: { types: ["text/plain"], getData: type => type === "text/plain" ? text : "" } });
  target.dispatchEvent(paste);
  return paste.defaultPrevented;
}

test("shared Split title typing counts UTF-16 units and keeps surrogate pairs whole", async t => {
  const full = "a".repeat(300);
  const f = await enter(t, { title: full });
  const input = docTitle();
  input.focus();
  input.setSelectionRange(300, 300);
  assert.equal(beforeInput(input, "insertText", "x"), true);
  await wait();
  assert.equal(input.value, full);
  assert.equal(hook.read().app.title, full);
  assert.equal(hook.read().peer.title, full);

  input.setSelectionRange(299, 300);
  assert.equal(beforeInput(input, "insertText", "\u{1F3AC}"), true);
  await wait();
  assert.equal(input.value, full);
  assert.equal(hook.read().app.title, full);
  assert.equal(hook.read().peer.title, full);

  input.setSelectionRange(298, 300);
  assert.equal(beforeInput(input, "insertText", "\u{1F3AC}b"), true);
  await wait();
  const emoji = "a".repeat(298) + "\u{1F3AC}";
  assert.equal(hook.read().app.title, emoji);
  assert.equal(hook.read().peer.title, emoji);
  assert.deepEqual(f.notices(), []);
});

test("shared Writer title paste cuts the inserted text and preserves a space that fits", async t => {
  const prefix = "a".repeat(294);
  const f = await enter(t, { title: prefix + "END" });
  writerControls().openWriter();
  const wt = writerTitle();
  wt.focus();
  wt.setSelectionRange(294, 294);
  assert.equal(pasteText(wt, "go more"), true);
  await tick();
  assert.equal(wt.value, prefix + "go END");
  assert.equal(hook.read().app.title, wt.value);
  assert.equal(hook.read().peer.title, wt.value);
  assert.equal(wt.selectionStart, 297);

  wt.setSelectionRange(0, 300);
  assert.equal(pasteText(wt, "b".repeat(350) + "END"), true);
  await tick();
  assert.equal(wt.value, "b".repeat(300));
  assert.equal(hook.read().app.title, wt.value);
  assert.equal(hook.read().peer.title, wt.value);
  assert.deepEqual(f.notices(), []);
});

for (const buffered of [false, true]) {
  test(`shared title composition is capped ${buffered ? "inside a typing draft" : "on its own"}`, async t => {
    const prefix = "a".repeat(buffered ? 298 : 299);
    const f = await enter(t, { title: prefix });
    const input = docTitle();
    input.focus();
    input.setSelectionRange(prefix.length, prefix.length);
    if (buffered) assert.equal(beforeInput(input, "insertText", "b"), true);
    const original = input.value;
    input.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, cancelable: true }));
    input.value = original + "日本";
    input.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", isComposing: true, data: "日本" }));
    input.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: "日本" }));
    await tick();
    assert.equal(input.value, original + "日");
    assert.equal(hook.read().app.title, input.value);
    assert.equal(hook.read().peer.title, input.value);
    assert.deepEqual(f.notices(), []);
  });
}

for (const writer of [false, true]) for (const selected of [false, true]) {
  test(`shared title composition tracks a peer prefix after deletion, Writer ${writer}, selection ${selected}`, async t => {
    const f = await enter(t, { title: "abcdef", writer });
    const input = writer ? writerTitle() : docTitle();
    input.focus();
    input.setSelectionRange(3, 3);
    assert.equal(beforeInput(input, "deleteContentBackward"), true);
    assert.equal(input.value, "abdef");
    if (selected) input.setSelectionRange(3, 4, "backward");
    assert.equal(peer.titleType(0, "Pre ").kind, "written");
    assert.equal(input.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, cancelable: true })), true);
    const position = () => [input.selectionStart, input.selectionEnd];
    const start = position(), direction = input.selectionDirection;
    input.setRangeText("Q", input.selectionStart, input.selectionEnd, "end");
    input.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", isComposing: true, data: "Q" }));
    input.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: "Q" }));
    const check = async expected => {
      await tick();
      assert.deepEqual([input.value, hook.read().app.title, hook.read().peer.title], [expected, expected, expected]);
    };
    assert.deepEqual(start, selected ? [7, 8] : [6, 6]);
    if (selected) assert.equal(direction, "backward");
    const result = selected ? "Pre abdQf" : "Pre abQdef";
    await check(result);
    assert.deepEqual(position(), selected ? [8, 8] : [7, 7]);
    assert.equal(pressKey(input, "z", { ctrlKey: true }), true);
    await check("Pre abdef");
    assert.deepEqual(position(), selected ? [7, 8] : [6, 6]);
    if (selected) assert.equal(input.selectionDirection, "backward");
    assert.equal(pressKey(input, "z", { ctrlKey: true }), true);
    await check("Pre abcdef");
    assert.equal(pressKey(input, "y", { ctrlKey: true }), true);
    assert.equal(pressKey(input, "y", { ctrlKey: true }), true);
    await check(result);
    assert.deepEqual(position(), selected ? [8, 8] : [7, 7]);
    assert.deepEqual(f.notices(), []);
  });
}

for (const writer of [false, true]) {
  test(`shared title composition refuses changed selected letters after a pending deletion, Writer ${writer}`, async t => {
    const f = await enter(t, { title: "abcdef", writer });
    const input = writer ? writerTitle() : docTitle();
    input.focus();
    input.setSelectionRange(3, 3);
    assert.equal(beforeInput(input, "deleteContentBackward"), true);
    input.setSelectionRange(2, 4, "backward");
    assert.equal(peer.titleReplace(4, 5, "X").kind, "written");
    const started = input.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, cancelable: true }));
    if (started) input.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: "Q" }));
    await tick();
    assert.deepEqual([input.value, hook.read().app.title, hook.read().peer.title], ["abdXf", "abdXf", "abdXf"]);
    assert.equal(started, false);
    assert.equal(f.notices().length, 1);
    assert.equal(pressKey(input, "z", { ctrlKey: true }), true);
    await tick();
    assert.deepEqual([input.value, hook.read().app.title, hook.read().peer.title], ["abcdXf", "abcdXf", "abcdXf"]);
  });
}

test("a shared composition that does not fit leaves the selected title text intact", async t => {
  const full = "a".repeat(300);
  const f = await enter(t, { title: full });
  const input = docTitle();
  input.focus();
  input.setSelectionRange(299, 300);
  const film = "\u{1F3AC}";
  input.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, cancelable: true }));
  input.value = full.slice(0, 299) + film;
  input.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", isComposing: true, data: film }));
  input.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: film }));
  await tick();
  assert.equal(input.value, full);
  assert.equal(hook.read().app.title, full);
  assert.equal(hook.read().peer.title, full);
  assert.deepEqual(f.notices(), []);
});

for (const writer of [false, true]) for (const [description, inputType, title, offset, expected, caret] of [
  ["an accented word", "deleteWordBackward", "My Café", 7, "My ", 3],
  ["a contraction", "deleteWordBackward", "My don't", 8, "My ", 3],
  ["a contraction ahead of the caret", "deleteWordForward", "My don’t go", 3, "My go", 3],
  ["a flag", "deleteContentBackward", "Trip 🇺🇸", 9, "Trip ", 5],
  ["an emoji with a skin tone ahead of the caret", "deleteContentForward", "Trip 👍🏽 soon", 5, "Trip  soon", 5],
  ["a combining accent", "deleteContentBackward", "Cafe\u0301", 5, "Cafe", 4]
]) test(`${writer ? "Writer" : "Split"} title deletion removes ${description} as the browser does`, { timeout: 10000 }, async t => {
  const f = await enter(t, { title, writer });
  const input = writer ? writerTitle() : docTitle();
  input.focus();
  input.setSelectionRange(offset, offset);
  assert.equal(beforeInput(input, inputType), true);
  await wait();
  assert.deepEqual([input.value, hook.read().app.title, hook.read().peer.title], [expected, expected, expected]);
  assert.equal(input.selectionStart, caret);
  assert.deepEqual(f.notices(), []);
});

const titleDeletions = [
  ["My Café  don't 42.5 ...!?  go👍🏽👨‍👩‍👧‍👦🇺🇸 end", [[0,0,3,0],[1,0,3,0],[2,0,3,1],[3,0,9,2],[4,3,9,3],[5,3,9,4],[6,3,9,5],[7,3,9,6],[8,3,9,7],[9,3,15,8],[10,9,15,9],[11,9,15,10],[12,9,15,11],[13,9,15,12],[14,9,15,13],[15,9,20,14],[16,15,20,15],[17,15,20,16],[18,15,20,17],[19,15,20,18],[20,15,27,19],[21,20,27,20],[22,20,27,21],[23,20,27,22],[24,20,27,23],[25,20,27,24],[26,20,27,25],[27,20,29,26],[28,27,29,27],[29,27,49,28],[33,29,49,29],[44,29,49,33],[48,29,49,44],[49,29,52,48],[50,49,52,49],[51,49,52,50],[52,49,52,51]]],
  ["Hello, world. It's 3.14 now!", [[0,0,5,0],[1,0,5,0],[2,0,5,1],[3,0,5,2],[4,0,5,3],[5,0,7,4],[6,5,7,5],[7,5,12,6],[8,7,12,7],[9,7,12,8],[10,7,12,9],[11,7,12,10],[12,7,14,11],[13,12,14,12],[14,12,19,13],[15,14,19,14],[16,14,19,15],[17,14,19,16],[18,14,19,17],[19,14,24,18],[20,19,24,19],[21,19,24,20],[22,19,24,21],[23,19,24,22],[24,19,27,23],[25,24,27,24],[26,24,27,25],[27,24,28,26],[28,27,28,27]]],
  ["go👍🏽 x (Pilot) — draft #2: v1.5", [[0,0,2,0],[1,0,2,0],[2,0,7,1],[6,2,7,2],[7,2,9,6],[8,7,9,7],[9,7,10,8],[10,9,15,9],[11,10,15,10],[12,10,15,11],[13,10,15,12],[14,10,15,13],[15,10,17,14],[16,15,17,15],[17,15,19,16],[18,17,19,17],[19,17,25,18],[20,19,25,19],[21,19,25,20],[22,19,25,21],[23,19,25,22],[24,19,25,23],[25,19,26,24],[26,25,27,25],[27,26,29,26],[28,27,29,27],[29,27,33,28],[30,29,33,29],[31,29,33,30],[32,29,33,31],[33,29,33,32]]],
  ["foo_bar baz-qux   naïve résumé", [[0,0,8,0],[1,0,8,0],[2,0,8,1],[3,0,8,2],[4,0,8,3],[5,0,8,4],[6,0,8,5],[7,0,8,6],[8,0,11,7],[9,8,11,8],[10,8,11,9],[11,8,12,10],[12,11,18,11],[13,12,18,12],[14,12,18,13],[15,12,18,14],[16,12,18,15],[17,12,18,16],[18,12,24,17],[19,18,24,18],[20,18,24,19],[21,18,24,20],[22,18,24,21],[23,18,24,22],[24,18,30,23],[25,24,30,24],[26,24,30,25],[27,24,30,26],[28,24,30,27],[29,24,30,28],[30,24,30,29]]],
  [" lead…trail  ", [[0,0,1,0],[1,0,5,0],[2,1,5,1],[3,1,5,2],[4,1,5,3],[5,1,6,4],[6,5,11,5],[7,6,11,6],[8,6,11,7],[9,6,11,8],[10,6,11,9],[11,6,13,10],[12,6,13,11],[13,6,13,12]]],
  ["Café don’t 1,000.50", [[0,0,6,0],[1,0,6,0],[2,0,6,1],[3,0,6,2],[5,0,6,4],[6,0,12,5],[7,6,12,6],[8,6,12,7],[9,6,12,8],[10,6,12,9],[11,6,12,10],[12,6,20,11],[13,12,20,12],[14,12,20,13],[15,12,20,14],[16,12,20,15],[17,12,20,16],[18,12,20,17],[19,12,20,18],[20,12,20,19]]]
];

for (const [title, carets] of titleDeletions) test(`shared title deletion matches the unshared title in ${JSON.stringify(title)}`, { timeout: 30000 }, async t => {
  const f = await enter(t, { title });
  const input = docTitle();
  input.focus();
  const actual = [], expected = [];
  for (const [caret, back, forward, previous] of carets) for (const [inputType, from, to] of [["deleteWordBackward", back, caret], ["deleteWordForward", caret, forward], ["deleteContentBackward", previous, caret]]) {
    if (hook.read().peer.title !== title) peer.titleReplace(0, hook.read().peer.title.length, title);
    await tick();
    input.setSelectionRange(caret, caret);
    beforeInput(input, inputType);
    await wait();
    const after = title.slice(0, from) + title.slice(to);
    actual.push([inputType, caret, input.value, input.selectionStart, hook.read().app.title, hook.read().peer.title]);
    expected.push([inputType, caret, after, from, after, after]);
  }
  assert.deepEqual(actual, expected);
  assert.deepEqual(f.notices(), []);
});

test("two copies editing the title at once converge and undo/redo independently", async t => {
  const f = await enter(t, { title: "Pilot" });
  const input = docTitle();
  input.focus();
  input.setSelectionRange(5, 5);
  peer.hold();
  assert.equal(peer.titleType(0, "S1: ").kind, "written");
  assert.equal(beforeInput(input, "insertText", " "), true);
  assert.equal(beforeInput(input, "insertText", "v2"), true);
  await wait();
  assert.equal(hook.read().app.title, "Pilot v2");
  assert.equal(hook.read().peer.title, "S1: Pilot");
  peer.deliver();
  await tick();
  assert.equal(hook.read().app.title, "S1: Pilot v2");
  assert.equal(hook.read().peer.title, "S1: Pilot v2");
  assert.equal(input.value, "S1: Pilot v2");

  assert.equal(pressKey(input, "z", { ctrlKey: true }), true);
  await tick();
  assert.equal(hook.read().app.title, "S1: Pilot ");
  assert.equal(hook.read().peer.title, "S1: Pilot ");

  assert.equal(peer.undoPeer().kind, "written");
  await tick();
  assert.equal(hook.read().app.title, "Pilot ");
  assert.equal(hook.read().peer.title, "Pilot ");

  assert.equal(pressKey(input, "y", { ctrlKey: true }), true);
  await tick();
  assert.equal(hook.read().app.title, "Pilot v2");
  assert.equal(hook.read().peer.title, "Pilot v2");

  assert.equal(peer.redoPeer().kind, "written");
  await tick();
  assert.equal(hook.read().app.title, "S1: Pilot v2");
  assert.equal(hook.read().peer.title, "S1: Pilot v2");
  assert.deepEqual(f.notices(), []);
});

test("focused shared Split and Writer title caret and selection follow unheld peer edits", async t => {
  const f = await enter(t, { title: "Pilot" });
  const splitInput = docTitle();
  splitInput.focus();
  splitInput.setSelectionRange(5, 5);
  assert.equal(peer.titleType(0, "S1: ").kind, "written");
  await tick();
  assert.equal(splitInput.value, "S1: Pilot");
  assert.equal(splitInput.selectionStart, 9);
  assert.equal(splitInput.selectionEnd, 9);
  assert.equal(beforeInput(splitInput, "insertText", "?"), true);
  await wait();
  assert.equal(hook.read().app.title, "S1: Pilot?");
  assert.equal(hook.read().peer.title, "S1: Pilot?");

  assert.equal(peer.titleDelete(0, 4).kind, "written");
  assert.equal(peer.titleDelete(5, 6).kind, "written");
  await tick();
  assert.equal(splitInput.value, "Pilot");
  splitInput.setSelectionRange(2, 5);
  assert.equal(peer.titleType(0, "S1: ").kind, "written");
  await tick();
  assert.equal(splitInput.value, "S1: Pilot");
  assert.equal(splitInput.selectionStart, 6);
  assert.equal(splitInput.selectionEnd, 9);
  assert.equal(beforeInput(splitInput, "insertText", "X"), true);
  await wait();
  assert.equal(hook.read().app.title, "S1: PiX");
  assert.equal(hook.read().peer.title, "S1: PiX");

  writerControls().openWriter();
  const wt = writerTitle();
  wt.focus();
  assert.equal(peer.titleReplace(0, 7, "Pilot").kind, "written");
  await tick();
  assert.equal(wt.value, "Pilot");
  wt.setSelectionRange(5, 5);
  assert.equal(peer.titleType(0, "S1: ").kind, "written");
  await tick();
  assert.equal(wt.value, "S1: Pilot");
  assert.equal(wt.selectionStart, 9);
  assert.equal(wt.selectionEnd, 9);
  assert.equal(beforeInput(wt, "insertText", "?"), true);
  await wait();
  assert.equal(hook.read().app.title, "S1: Pilot?");
  assert.equal(hook.read().peer.title, "S1: Pilot?");

  assert.equal(peer.titleDelete(0, 4).kind, "written");
  assert.equal(peer.titleDelete(5, 6).kind, "written");
  await tick();
  wt.setSelectionRange(2, 5);
  assert.equal(peer.titleType(0, "S1: ").kind, "written");
  await tick();
  assert.equal(wt.value, "S1: Pilot");
  assert.equal(wt.selectionStart, 6);
  assert.equal(wt.selectionEnd, 9);
  assert.equal(beforeInput(wt, "insertText", "X"), true);
  await wait();
  assert.equal(hook.read().app.title, "S1: PiX");
  assert.equal(hook.read().peer.title, "S1: PiX");
  assert.deepEqual(f.notices(), []);
});

test("shared Split add bar adds after the last visible beat beside peer edits, joins, and removals", async t => {
  const f = await enter(t);
  assert.equal(peer.type("r2", 4, " updated").kind, "written");
  await tick();
  addBarBtn().click();
  await tick();
  assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Alpha", "Beta updated", ""]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  const firstAdded = hook.read().app.rows[2].id;

  assert.equal(peer.removeBeat(firstAdded).kind, "written");
  assert.equal(peer.removeBeat("r2").kind, "written");
  await tick();
  assert.deepEqual(hook.read().app.rows.map(row => row.id), ["r1"]);

  addBarBtn().click();
  await tick();
  assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Alpha", ""]);
  assert.deepEqual(hook.read().peer, hook.read().app);

  assert.equal(peer.step("undo").kind, "written");
  await tick();
  assert.deepEqual(hook.read().app.rows.map(row => row.id), ["r1"]);
  assert.deepEqual(hook.read().peer, hook.read().app);

  assert.equal(peer.step("redo").kind, "written");
  await tick();
  assert.equal(hook.read().app.rows.length, 2);
  assert.deepEqual(hook.read().peer, hook.read().app);

  const cell = audioCell("r1");
  cell.focus();
  setCellSelection(cell, 5);
  assert.equal(beforeInput(cell, "insertText", "!"), true);
  peer.hold();
  assert.equal(peer.removeBeat(hook.read().app.rows[1].id).kind, "written");
  assert.equal(peer.removeBeat("r1").kind, "written");
  peer.deliver();
  addBarBtn().click();
  await tick();
  assert.equal(hook.read().app.rows.length, 1);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.deepEqual(f.notices(), []);
});

test("shared Split add bar after a joined last row keeps its members together", async t => {
  const f = await enter(t);
  assert.equal(peer.join("r2", "r1").kind, "written");
  await tick();
  assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Alpha Beta"]);
  addBarBtn().click();
  await tick();
  assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Alpha Beta", ""]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.deepEqual(f.notices(), []);
});

test("empty shared Split + Add your first row creates the first beat on both copies with undo and redo", async t => {
  const f = await enter(t, { rows: [] });
  assert.ok(firstRowBtn());
  assert.deepEqual(hook.read().app.rows, []);
  assert.deepEqual(hook.read().peer.rows, []);

  firstRowBtn().click();
  await tick();
  assert.equal(hook.read().app.rows.length, 1);
  assert.equal(hook.read().app.rows[0].audioText, "");
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(firstRowBtn(), null);

  assert.equal(peer.step("undo").kind, "written");
  await tick();
  assert.deepEqual(hook.read().app.rows, []);
  assert.deepEqual(hook.read().peer.rows, []);
  assert.ok(firstRowBtn());

  assert.equal(peer.step("redo").kind, "written");
  await tick();
  assert.equal(hook.read().app.rows.length, 1);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.deepEqual(f.notices(), []);
});

test("shared Split add bar converges with held peer removal of r2 and all beats, and peer undo converges", async t => {
  const f = await enter(t);
  peer.hold();
  assert.equal(peer.removeBeat("r2").kind, "written");
  addBarBtn().click();
  await tick();
  assert.equal(hook.read().app.rows.length, 3);
  assert.equal(hook.read().peer.rows.length, 1);

  peer.deliver();
  await tick();
  assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Alpha", ""]);
  assert.deepEqual(hook.read().peer, hook.read().app);

  assert.equal(peer.undoPeer().kind, "written");
  await tick();
  assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Alpha", "Beta", ""]);
  assert.deepEqual(hook.read().peer, hook.read().app);

  peer.hold();
  const addedId = hook.read().app.rows[2].id;
  assert.equal(peer.removeBeat(addedId).kind, "written");
  assert.equal(peer.removeBeat("r2").kind, "written");
  assert.equal(peer.removeBeat("r1").kind, "written");
  addBarBtn().click();
  await tick();
  peer.deliver();
  await tick();
  assert.deepEqual(hook.read().app.rows.map(row => row.audioText), [""]);
  assert.deepEqual(hook.read().peer, hook.read().app);

  assert.equal(peer.undoPeer().kind, "written");
  await tick();
  assert.equal(hook.read().app.rows.length, 2);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.deepEqual(f.notices(), []);
});

test("empty shared Split + Add your first row concurrently from both copies converges and undoes independently", async t => {
  const f = await enter(t, { rows: [] });
  peer.hold();
  assert.equal(peer.createFirstBeat("Peer first").kind, "written");
  firstRowBtn().click();
  await tick();
  assert.equal(hook.read().app.rows.length, 1);
  assert.equal(hook.read().peer.rows.length, 1);

  peer.deliver();
  await tick();
  assert.equal(hook.read().app.rows.length, 2);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(hook.read().app.rows.some(row => row.audioText === "Peer first"), true);
  assert.equal(hook.read().app.rows.some(row => row.audioText === ""), true);

  assert.equal(peer.step("undo").kind, "written");
  await tick();
  assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Peer first"]);
  assert.deepEqual(hook.read().peer, hook.read().app);

  assert.equal(peer.undoPeer().kind, "written");
  await tick();
  assert.deepEqual(hook.read().app.rows, []);
  assert.deepEqual(hook.read().peer.rows, []);
  assert.ok(firstRowBtn());
  assert.deepEqual(f.notices(), []);
});

test("empty shared Writer IME composition while a peer creates a beat keeps both beats on both copies", async t => {
  const f = await enter(t, { rows: [] });
  writerControls().openWriter();
  const box = emptyInput();
  assert.ok(box);
  box.focus();
  box.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, cancelable: true, data: "" }));
  box.value = "かな";
  box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", isComposing: true, data: "かな" }));

  assert.equal(peer.createFirstBeat("Peer arrived").kind, "written");
  await tick();
  assert.deepEqual(hook.read().peer.rows.map(row => row.audioText), ["Peer arrived"]);
  assert.equal(box.closest(".empty-script").hidden, false);

  box.value = "先に書いた";
  box.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: "先に書いた" }));
  await tick();
  assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["先に書いた", "Peer arrived"]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(writerControls().writerFlowControl().selection()?.head.offset, "先に書いた".length);

  assert.equal(pressKey(document.getElementById("writer-doc"), "z", { ctrlKey: true }), true);
  await tick();
  assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Peer arrived"]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.deepEqual(f.notices(), []);
});

test("empty shared Writer supports typing, IME composition, peer race, undo/redo, and leaves standalone unchanged", async t => {
  adoptReplacement(migrateRows({ schema: 2, title: "Standalone empty", paragraphsDecided: true, rows: [] }));
  writerControls().openWriter();
  assert.equal(emptyInput(), null);
  writerControls().closeWriter();

  const f = await enter(t, { rows: [], writer: false });
  writerControls().openWriter();
  const box = emptyInput();
  assert.ok(box);
  assert.equal(box.closest(".empty-script").hidden, false);

  box.focus();
  box.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, cancelable: true, data: "" }));
  box.value = "かな";
  box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", isComposing: true, data: "かな" }));
  assert.deepEqual(hook.read().app.rows, []);
  assert.deepEqual(hook.leave(), { ok: false, reason: "native-input-pending" });

  box.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: "" }));
  assert.equal(box.value, "");
  assert.deepEqual(hook.read().app.rows, []);
  assert.equal(box.closest(".empty-script").hidden, false);

  box.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, cancelable: true, data: "" }));
  box.value = "日本語";
  box.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: "日本語" }));
  await tick();
  assert.equal(box.closest(".empty-script").hidden, true);
  assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["日本語"]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(writerControls().writerFlowControl().selection()?.head.offset, 3);

  assert.equal(pressKey(document.getElementById("writer-doc"), "z", { ctrlKey: true }), true);
  await tick();
  assert.deepEqual(hook.read().app.rows, []);
  assert.deepEqual(hook.read().peer.rows, []);
  assert.equal(box.closest(".empty-script").hidden, false);

  box.focus();
  assert.equal(pressKey(box, "y", { ctrlKey: true }), true);
  await tick();
  assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["日本語"]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(box.closest(".empty-script").hidden, true);

  assert.equal(pressKey(document.getElementById("writer-doc"), "z", { ctrlKey: true }), true);
  await tick();
  assert.deepEqual(hook.read().app.rows, []);
  assert.equal(box.closest(".empty-script").hidden, false);

  box.focus();
  box.value = "Typed first";
  box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "Typed first" }));
  await tick();
  assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Typed first"]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(writerControls().writerFlowControl().selection()?.head.offset, "Typed first".length);

  assert.deepEqual(hook.leave(), { ok: true });
  assert.equal(emptyInput(), null);
  assert.deepEqual(currentDocument().rows.map(row => row.audioText), ["Typed first"]);
  assert.equal(f.notices().length, 1);
});

test("read-only shared session refuses title edits and disables empty Writer input", async t => {
  adoptReplacement(migrateRows({ schema: 2, title: "Locked", paragraphsDecided: true, rows: [] }),
    createSessionCapabilities("standalone", { edit: () => ({ allowed: false, reason: "locked" }), comment: () => ({ allowed: true }) }));
  const show = t.mock.method(notices, "show", () => {});
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => {
    writerControls().closeWriter();
    if (sharedSession()) hook.leave();
    adoptReplacement(migrateRows({ schema: 2, title: "Unlocked", paragraphsDecided: true, rows: [{ id: "r1", audioText: "A" }] }),
      createSessionCapabilities("standalone", { edit: () => ({ allowed: true }), comment: () => ({ allowed: true }) }));
  });
  assert.equal(currentCapabilities().edit().allowed, false);
  const input = docTitle();
  input.focus();
  input.setSelectionRange(6, 6);
  assert.equal(beforeInput(input, "insertText", "!"), true);
  assert.equal(hook.read().app.title, "Locked");
  assert.equal(show.mock.callCount(), 1);
  writerControls().openWriter();
  assert.equal(emptyInput().disabled, true);
});
