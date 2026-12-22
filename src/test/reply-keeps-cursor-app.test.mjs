import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument, projectedSession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { setSoloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { getEditorName } from "../bootstrap/wiring/preferences-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { openCommentsPanel, postReply, toggleReplyComposer, toggleResolve } from "../features/comments/comments.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);
after(() => { setSoloFormat4Enabled(null); });

const hook = window.__sharedTest;
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
const need = selector => { const el = document.querySelector(selector); assert.ok(el, selector); return el; };
const anchor = (id, text) => `<span class="cmt-anchor" data-cmt="${id}">${text}</span>`;
const thread = (id, rowId, body, replies = []) => ({ id, author: getEditorName(), createdAt: "2026-11-13T10:00:00.000Z", rowId, field: "audioText", anchorId: id, body,
  quotedText: "bc", resolved: false, resolvedAt: null, resolvedBy: null, replies });
const script = title => ({ schema: 2, title, paragraphsDecided: true,
  rows: [{ id: "r1", audioText: "a" + anchor("C1", "bc") + "def", visualText: "Look", status: "todo" },
    { id: "r2", audioText: "x" + anchor("C2", "bc"), visualText: "Wide", status: "todo" }],
  comments: [thread("C1", "r1", "First note", [{ id: "R1", author: getEditorName(), createdAt: "2026-11-13T10:01:00.000Z", body: "First answer" }]), thread("C2", "r2", "Second note")]
});

const ENGINES = [
  { name: "a shared script", native: true, shared: true, start: () => { setSoloFormat4Enabled(true); }, check: () => { assert.ok(sharedSession()); },
    edit: () => { assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written"); } },
  { name: "a solo script", native: true, start: () => { setSoloFormat4Enabled(true); }, check: () => { assert.ok(projectedSession() && !sharedSession()); },
    edit: () => { toggleResolve("C2"); } },
  { name: "a solo script on the old engine", start: () => { setSoloFormat4Enabled(false); }, check: () => { assert.ok(!projectedSession()); },
    edit: () => { toggleResolve("C2"); } }
];

const BODY = '#comments-list .reply-composer[data-for="C1"] .cell-editable';
const NAME = '#comments-list .reply-composer[data-for="C1"] .reply-name-input';
const LINK = '#comments-list .reply-composer[data-for="C1"] .link-popover input';
const EDITOR = "#comments-list .comment-body-editor";

async function open(t, engine) {
  engine.start();
  adoptReplacement(migrateRows(script("Reply cursor")));
  t.mock.method(notices, "show", () => {});
  if (engine.shared) assert.deepEqual(await hook.enter(), { ok: true });
  engine.check();
  openCommentsPanel();
  document.querySelector('#comments-filter-seg [data-filter="all"]')?.click();
  t.after(() => {
    if (!document.querySelector(BODY)) toggleReplyComposer("C1");
    toggleReplyComposer("C1");
    document.querySelector('[data-action="cancel-comment-body"]')?.click();
    document.activeElement?.blur?.();
    if (sharedSession()) hook.leave();
  });
}

// why: a browser tells the page that the focused box is leaving when a redraw takes it out, and jsdom does not
const markup = Object.getOwnPropertyDescriptor(window.Element.prototype, "innerHTML");
Object.defineProperty(document.getElementById("comments-list"), "innerHTML", {
  get() { return markup.get.call(this); },
  set(html) {
    const active = document.activeElement;
    if (this.contains(active)) active.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
    markup.set.call(this, html);
  }
});

function press(letter) {
  const box = document.activeElement;
  box?.dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: letter }));
  if (box?.matches("input")) box.setRangeText(letter, box.selectionStart, box.selectionEnd, "end");
  else {
    const selection = window.getSelection();
    if (!box?.matches('[contenteditable="true"]') || !box.contains(selection.anchorNode)) return;
    const range = selection.getRangeAt(0);
    range.deleteContents();
    let node = range.startContainer, at = range.startOffset;
    if (node.nodeType !== 3) { node = document.createTextNode(""); range.insertNode(node); at = 0; }
    node.insertData(at, letter);
    selection.collapse(node, at + 1);
  }
  box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: letter }));
}

async function type(engine, text) {
  for (const letter of text) {
    press(letter);
    const before = document.querySelector("#comments-list .comment-card");
    engine.edit();
    await settle();
    assert.notEqual(document.querySelector("#comments-list .comment-card"), before, "the other edit drew the list again");
  }
}

const words = box => box.textContent.replace(/\u00a0/g, " ");

for (const engine of ENGINES) {
  test(`a reply typed while the list is drawn again keeps the cursor in ${engine.name}`, async t => {
    await open(t, engine);
    toggleReplyComposer("C1");
    assert.equal(document.activeElement, need(BODY));
    setCellSelection(need(BODY), 0);
    await type(engine, "abcd");
    assert.equal(words(need(BODY)), "abcd");
    assert.equal(document.activeElement, need(BODY));
    assert.deepEqual(cellSelection(need(BODY)), { from: 4, to: 4 });

    setCellSelection(need(BODY), 2);
    await type(engine, "XY");
    assert.equal(words(need(BODY)), "abXYcd", "letters land in the middle, where the cursor is");
    assert.deepEqual(cellSelection(need(BODY)), { from: 4, to: 4 });

    setCellSelection(need(BODY), 1, 3);
    engine.edit();
    await settle();
    assert.deepEqual(cellSelection(need(BODY)), { from: 1, to: 3 }, "a selection stays selected");
    await type(engine, "q");
    assert.equal(words(need(BODY)), "aqYcd");
    postReply("C1");
    await settle();
    assert.equal(currentDocument().comments[0].replies.at(-1).body, "aqYcd");
    assert.equal(document.querySelector(BODY), null);
  });

  test(`Undo takes a reply back one pause at a time while the list keeps being drawn again in ${engine.name}`, async t => {
    await open(t, engine);
    toggleReplyComposer("C1");
    setCellSelection(need(BODY), 0);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    await type(engine, "ab");
    for (let passed = 0; passed < 1000; passed += 100) {
      t.mock.timers.tick(100);
      engine.edit();
      await settle();
    }
    await type(engine, "cd");
    const undo = () => need(BODY).dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "historyUndo" }));
    undo();
    assert.equal(words(need(BODY)), "ab");
    assert.deepEqual(cellSelection(need(BODY)), { from: 2, to: 2 });
    undo();
    assert.equal(words(need(BODY)), "");
  });

  test(`two open replies keep their own text, and the cursor stays in the one being typed in, in ${engine.name}`, async t => {
    await open(t, engine);
    const second = '#comments-list .reply-composer[data-for="C2"] .cell-editable';
    toggleReplyComposer("C2");
    t.after(() => { if (document.querySelector(second)) toggleReplyComposer("C2"); });
    setCellSelection(need(second), 0);
    await type(engine, "wide");
    toggleReplyComposer("C1");
    need(BODY).focus();
    setCellSelection(need(BODY), 0);
    await type(engine, "near");
    assert.deepEqual([words(need(BODY)), words(need(second))], ["near", "wide"]);
    assert.equal(document.activeElement, need(BODY));
    assert.deepEqual(cellSelection(need(BODY)), { from: 4, to: 4 });
    need(second).focus();
    setCellSelection(need(second), 2);
    await type(engine, "-");
    assert.deepEqual([words(need(BODY)), words(need(second))], ["near", "wi-de"]);
    assert.equal(document.activeElement, need(second));
    assert.deepEqual(cellSelection(need(second)), { from: 3, to: 3 });
  });

  test(`the reply's link box keeps its address and cursor, and the link lands on the selected words in ${engine.name}`, async t => {
    await open(t, engine);
    toggleReplyComposer("C1");
    setCellSelection(need(BODY), 0);
    await type(engine, "see here now");
    setCellSelection(need(BODY), 4, 8);
    need('#comments-list .reply-composer [data-cmd="link"]').click();
    assert.equal(document.activeElement, need(LINK));
    await type(engine, "example.test");
    assert.equal(need(LINK).value, "example.test");
    assert.equal(document.activeElement, need(LINK));
    need('#comments-list .reply-composer [data-action="link-confirm"]').click();
    const link = need(BODY + " a");
    assert.deepEqual([link.textContent, link.getAttribute("href")], ["here", "https://example.test"]);
    assert.equal(words(need(BODY)), "see here now");
  });

  test(`the list does not take the cursor back from a writer who left the reply in ${engine.name}`, async t => {
    await open(t, engine);
    toggleReplyComposer("C1");
    setCellSelection(need(BODY), 0);
    await type(engine, "ab");
    const cell = need('#rows .cell-editable[data-id="r2"][data-field="visualText"]');
    cell.focus();
    setCellSelection(cell, 2);
    engine.edit();
    await settle();
    const active = document.activeElement;
    assert.deepEqual([active.getAttribute("data-id"), active.getAttribute("data-field")], ["r2", "visualText"]);
    assert.deepEqual(cellSelection(active), { from: 2, to: 2 });
    assert.equal(words(need(BODY)), "ab");
  });
}

for (const engine of ENGINES.filter(engine => !engine.shared)) test(`the name beside a reply keeps its text and cursor in ${engine.name}`, async t => {
  await open(t, engine);
  toggleReplyComposer("C1");
  const box = need(NAME);
  box.focus();
  box.setSelectionRange(0, box.value.length);
  await type(engine, "Ada");
  need(NAME).setSelectionRange(1, 1);
  await type(engine, "gg");
  assert.equal(need(NAME).value, "Aggda");
  assert.equal(document.activeElement, need(NAME));
  assert.deepEqual([need(NAME).selectionStart, need(NAME).selectionEnd], [3, 3]);
});

for (const engine of ENGINES.filter(engine => engine.native)) for (const reply of [false, true]) {
  test(`an edit of ${reply ? "a reply's" : "a comment's"} own text keeps the cursor in ${engine.name}`, async t => {
    await open(t, engine);
    need(`#comments-list .comment-card[data-id="C1"] [data-action="edit-comment-body"]${reply ? '[data-reply="R1"]' : ":not([data-reply])"}`).click();
    assert.equal(document.activeElement, need(EDITOR));
    setCellSelection(need(EDITOR), 5);
    await type(engine, "ly");
    assert.equal(words(need(EDITOR)), reply ? "Firstly answer" : "Firstly note");
    assert.equal(document.activeElement, need(EDITOR));
    assert.deepEqual(cellSelection(need(EDITOR)), { from: 7, to: 7 });
    need('[data-action="save-comment-body"]').click();
    await settle();
    const comment = currentDocument().comments.find(c => c.id === "C1");
    assert.equal(reply ? comment.replies[0].body : comment.body, reply ? "Firstly answer" : "Firstly note");
  });
}

test("a reply whose comment a co-writer deletes gives up the cursor and keeps the text at the top of the list", async t => {
  await open(t, ENGINES[0]);
  toggleReplyComposer("C1");
  setCellSelection(need(BODY), 0);
  await type(ENGINES[0], "ab");
  hook.nativePeer.removeComment("C1");
  await settle();
  assert.equal(document.querySelector(BODY), null);
  assert.equal(document.activeElement, document.body);
  assert.equal(need("#comments-list .typed-unsaved-text").value, "ab");
});

for (const engine of ENGINES.filter(engine => !engine.shared)) test(`the next script's list does not get the last one's reply or its cursor in ${engine.name}`, async t => {
  await open(t, engine);
  toggleReplyComposer("C1");
  setCellSelection(need(BODY), 0);
  await type(engine, "ab");
  const last = need(BODY);
  press("c");
  adoptReplacement(migrateRows(script("Next script")));
  await settle();
  assert.equal(last.isConnected, false);
  if (engine.native) assert.equal(document.querySelector(BODY), null);
  assert.equal(document.activeElement, document.body);
});
