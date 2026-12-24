import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo } from "./_solo-format4.mjs";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { sanitizeHtml } from "../bootstrap/richtext.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { sharedCommandRefusalNotice } from "../bootstrap/wiring/ports/shared-command-notices.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { enterSharedSession, forceLeaveSharedSession, leaveRunningSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { beatPos, headingPos } from "../core/flow/flow.ts";
import { nativeEntrySwitchFixture as entrySwitchFixture } from "../../tests/bootstrap/native-entry-switch-support.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const MUG = '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Mug">mug</span>';
const NOTE = '<span class="cmt-anchor" data-cmt="c1">Four</span>';
const SOURCE = {
  schema: 2, title: "Across beats", paragraphsDecided: true,
  rows: [
    { id: "r1", audioText: "One two three", visualText: "Wide" },
    { id: "r2", audioText: "Four five six", visualText: "Close" },
    { id: "r3", audioText: "Seven eight", visualText: "Hands", paragraphStart: true },
    { id: "r4", audioText: "Nine ten", visualText: "", paragraphStart: true },
    { id: "r5", audioText: "Last words", visualText: "", paragraphStart: true }
  ],
  sections: [{ id: "s1", name: "Kitchen", firstSceneId: "r4" }]
};
const withText = (id, audioText, more = {}) => ({ ...SOURCE, ...more, rows: SOURCE.rows.map(row => row.id === id ? { ...row, audioText } : row) });
const ACROSS = [beatPos("r1", 4), beatPos("r2", 5)];
const COMMENT = { comments: [{ id: "c1", rowId: "r2", field: "audioText", body: "Why?", author: "Ann", createdAt: "2026-01-01T00:00:00.000Z" }] };
const CASES = {
  "two beats in one paragraph": [SOURCE, ...ACROSS],
  "two paragraphs": [SOURCE, beatPos("r2", 5), beatPos("r3", 6)],
  "three beats": [SOURCE, beatPos("r1", 4), beatPos("r3", 6)],
  "four beats and a heading": [SOURCE, beatPos("r1", 4), beatPos("r4", 5)],
  "two whole beats": [SOURCE, beatPos("r1", 0), beatPos("r2", 13)],
  "only the gap between two beats": [SOURCE, beatPos("r1", 13), beatPos("r2", 0)],
  "a heading at the start": [SOURCE, headingPos("s1", 4), beatPos("r4", 5)],
  "a heading at the end": [SOURCE, beatPos("r3", 6), headingPos("s1", 4)],
  "a whole heading at the start": [SOURCE, headingPos("s1", 0), beatPos("r4", 5)],
  "a tag at its start": [withText("r1", `One ${MUG} three`), beatPos("r1", 4), beatPos("r2", 5)],
  "a tag at its end": [withText("r2", `${MUG} five six`), beatPos("r1", 4), beatPos("r2", 3)],
  "a commented word at its end": [withText("r2", `${NOTE} five six`, COMMENT), beatPos("r1", 4), beatPos("r2", 4)],
  "a direction at its end": [withText("r2", "<em class=\"dir\">Softly</em> five six"), beatPos("r1", 4), beatPos("r2", 6)],
  "bold words": [withText("r1", "One <strong>two</strong> three"), beatPos("r1", 5), beatPos("r2", 5)]
};

const BACKWARDS = new Set(["two beats in one paragraph", "four beats and a heading", "a heading at the start", "a heading at the end", "a tag at its end"]);

const root = () => document.getElementById("writer-doc");
const flow = () => writerControls().writerFlowControl();
const tick = () => new Promise(resolve => { setTimeout(resolve, 0); });
const plain = html => { const box = document.createElement("div"); box.innerHTML = html; return box.textContent.replace(/\u200b/g, ""); };
const texts = (doc = currentDocument()) => doc.rows.map(row => plain(row.audioText));

function shape(doc = currentDocument()) {
  const { rows, sections, comments, productionTags } = structuredClone(doc);
  for (const row of rows) { delete row.updatedAt; delete row.updatedBy; }
  return { rows, sections, comments, productionTags };
}

// why: a beat replaced whole gets a new id each time, so two runs are compared by place
function placed(value) {
  let text = JSON.stringify(value);
  currentDocument().rows.forEach(({ id }, index) => { text = text.replaceAll(JSON.stringify(id), `"beat ${index}"`); });
  return JSON.parse(text);
}

function painted() {
  const shown = Array.from(root().querySelectorAll(".wr-beat"), beat => beat.textContent.replace(/\u200b/g, ""));
  assert.deepEqual(shown, texts());
  assert.deepEqual(Array.from(root().querySelectorAll(".wr-heading"), item => item.textContent), (currentDocument().sections ?? []).map(({ name }) => name));
}

function select(anchor, head = anchor) {
  root().focus();
  flow().place({ anchor, head });
  document.dispatchEvent(new window.Event("selectionchange"));
}

function fire(Kind, type, init) {
  const event = new window[Kind](type, { bubbles: true, ...init });
  root().dispatchEvent(event);
  return event;
}

function type(text) {
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: text });
  Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  root().dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
}

function mergeBlocks(range) {
  const blockOf = node => { while (node && node.parentNode !== root()) node = node.parentNode; return node; };
  const first = blockOf(range.startContainer), last = blockOf(range.endContainer);
  const node = document.createTextNode("");
  range.deleteContents();
  range.insertNode(node);
  if (!first || !last || first === last) return node;
  while (first.nextSibling !== last) first.nextSibling.remove();
  first.append(...last.childNodes);
  last.remove();
  return node;
}

// why: Android sends beforeinput that cannot be cancelled, and its input arrives with the page already changed
function keyboard() {
  let node = null, word = "";
  const change = (inputType, data) => {
    fire("KeyboardEvent", "keydown", { key: "Unidentified", keyCode: 229, isComposing: true, cancelable: true });
    fire("InputEvent", "beforeinput", { inputType, isComposing: true, data });
    fire("CompositionEvent", "compositionupdate", { data: data ?? "" });
    node ??= mergeBlocks(document.getSelection().getRangeAt(0));
    node.data = word = data ?? "";
    document.getSelection().collapse(node, node.length);
    document.dispatchEvent(new window.Event("selectionchange"));
    fire("InputEvent", "input", { inputType, isComposing: true, data });
  };
  fire("KeyboardEvent", "keydown", { key: "Unidentified", keyCode: 229, cancelable: true });
  fire("CompositionEvent", "compositionstart", { cancelable: true, data: "" });
  return {
    write(text) { for (let at = 1; at <= text.length; at++) change("insertCompositionText", text.slice(0, at)); return this; },
    clear() { change("deleteCompositionText", null); return this; },
    async end() { fire("CompositionEvent", "compositionend", { data: word }); await tick(); }
  };
}

async function open(t, mode, source) {
  const show = t.mock.method(notices, "show", () => {});
  if (mode === "solo") {
    openSolo(t, structuredClone(source));
    writerControls().openWriter();
    return { show };
  }
  writerControls().closeWriter();
  const fixture = entrySwitchFixture();
  adoptReplacement(migrateRows(structuredClone(source)));
  const ports = { ...fixture.ports, commandRefused: sharedCommandRefusalNotice(notices) };
  let local;
  assert.deepEqual(await enterSharedSession(ports, (doc, failed) => {
    const opened = openNativeEditor(ports, doc, failed);
    local = opened.native;
    return opened.backend;
  }), { ok: true });
  const peer = openNativeSession({ kind: "state", state: local.encodeState() }, { actor: "Bob", sanitize: sanitizeHtml });
  t.after(() => {
    writerControls().closeWriter();
    if (sharedSession() && !leaveRunningSharedSession().ok) forceLeaveSharedSession();
    peer.close();
    assert.deepEqual(fixture.errors, []);
  });
  writerControls().openWriter();
  const send = (from, to) => assert.equal(applyNativePeerUpdate(to, from.encodeState()), true);
  return {
    show, local, peer,
    peerEdits(change) { assert.equal(change(peer).kind, "written"); send(peer, local); },
    agree() {
      send(local, peer);
      assert.deepEqual(peer.document(), local.document());
      assert.deepEqual(shape(), shape(local.document()));
      painted();
    }
  };
}

const peerTypes = (beat, offset, text) => peer =>
  peer.commands.typeText(peer.commands.anchorText({ beat, cell: "narration" }, offset).range, text, {});

const undo = () => sharedUndoRoute().replay("undo");
const redo = () => sharedUndoRoute().replay("redo");

async function outcome(mode, t, [source, ...range], edit) {
  let seen;
  await t.test(edit === type ? "plain keyboard" : "composing keyboard", async t => {
    const { show } = await open(t, mode, source), before = shape();
    select(...range);
    await edit("new");
    painted();
    seen = { after: placed(shape()), caret: placed(flow().selection()) };
    const written = shape();
    assert.notDeepEqual(written, before);
    undo();
    assert.deepEqual(shape(), before);
    seen.undone = flow().selection();
    redo();
    assert.deepEqual(shape(), written);
    seen.redone = placed(flow().selection());
    undo();
    undo();
    assert.deepEqual(shape(), before);
    seen.notices = show.mock.calls.map(call => call.arguments);
  });
  return seen;
}

for (const mode of ["solo", "shared"]) {
  for (const [name, [source, from, to]] of Object.entries(CASES)) for (const backward of BACKWARDS.has(name) ? [false, true] : [false]) {
    test(`${mode}: composing over ${name}${backward ? ", selected backwards," : ""} does what plain typing does`, async t => {
      const picked = backward ? [source, to, from] : [source, from, to];
      const expected = await outcome(mode, t, picked, type);
      assert.ok(expected);
      assert.deepEqual(await outcome(mode, t, picked, text => keyboard().write(text).end()), expected);
    });
  }

  for (const [how, cancel] of [["before any letter", keys => keys], ["after some letters", keys => keys.write("ne").clear()]]) {
    test(`${mode}: a composition cancelled ${how} leaves the script, the selection and Undo as they were`, async t => {
      const { show } = await open(t, mode, SOURCE), before = shape();
      select(beatPos("r5", 10));
      type("!");
      window.dispatchEvent(new window.Event("pagehide"));
      const typed = shape();
      select(...ACROSS);
      await cancel(keyboard()).end();
      assert.deepEqual(shape(), typed);
      painted();
      assert.deepEqual(flow().selection(), { anchor: ACROSS[0], head: ACROSS[1] });
      undo();
      assert.deepEqual(shape(), before);
      assert.equal(show.mock.callCount(), 0);
    });
  }

  test(`${mode}: letters typed just before are kept, and composing is its own undo step`, async t => {
    const { show } = await open(t, mode, SOURCE);
    select(beatPos("r1", 13));
    type("!");
    select(...ACROSS);
    await keyboard().write("new").end();
    painted();
    assert.equal(texts()[0], "One new");
    assert.equal(texts()[1], "five six");
    undo();
    assert.equal(texts()[0], "One two three!");
    undo();
    assert.deepEqual(texts(), texts(SOURCE));
    assert.equal(show.mock.callCount(), 0);
  });

  test(`${mode}: typing goes on after the composed word`, async t => {
    await open(t, mode, SOURCE);
    select(...ACROSS);
    await keyboard().write("new").end();
    type("X");
    window.dispatchEvent(new window.Event("pagehide"));
    assert.equal(texts()[0], "One newX");
    await keyboard().write("er").end();
    assert.equal(texts()[0], "One newXer");
    painted();
  });

  test(`${mode}: a tap in another beat that ends the word keeps the caret there`, async t => {
    await open(t, mode, SOURCE);
    select(...ACROSS);
    const keys = keyboard().write("new");
    document.getSelection().collapse(root().querySelector('.wr-beat[data-id="r5"]').firstChild, 4);
    await keys.end();
    assert.equal(texts()[0], "One new");
    assert.deepEqual(flow().selection(), { anchor: beatPos("r5", 4), head: beatPos("r5", 4) });
  });

  test(`${mode}: leaving the Writer's text keeps the word and does not take the focus back`, async t => {
    await open(t, mode, SOURCE);
    select(...ACROSS);
    keyboard().write("new");
    const title = document.getElementById("writer-title");
    title.focus();
    await tick();
    assert.equal(texts()[0], "One new");
    assert.equal(document.activeElement, title);
    painted();
  });

  test(`${mode}: a tap on Bold keeps the word first`, async t => {
    await open(t, mode, SOURCE);
    select(...ACROSS);
    keyboard().write("new");
    document.querySelector('#writer .wr-fmt[data-cmd="bold"]').dispatchEvent(new window.Event("pointerdown", { bubbles: true, cancelable: true }));
    assert.equal(texts()[0], "One new");
    painted();
  });

  test(`${mode}: only the late end of a word that a tap on Bold finished passes quietly`, async t => {
    const { show } = await open(t, mode, SOURCE);
    select(headingPos("s1", 4), beatPos("r4", 5));
    const keys = keyboard().write("new");
    document.querySelector('#writer .wr-fmt[data-cmd="bold"]').dispatchEvent(new window.Event("pointerdown", { bubbles: true, cancelable: true }));
    const written = shape();
    assert.equal(currentDocument().sections[0].name, "Kitcnew");
    await keys.end();
    assert.deepEqual(shape(), written);
    assert.equal(show.mock.callCount(), 0);
    await keys.end();
    assert.equal(show.mock.callCount(), 1);
    assert.deepEqual(shape(), written);
  });

  test(`${mode}: Enter right after the composed word splits the beat there`, async t => {
    const { show } = await open(t, mode, SOURCE);
    select(...ACROSS);
    await keyboard().write("new").end();
    const event = fire("InputEvent", "beforeinput", { cancelable: true, inputType: "insertParagraph" });
    assert.equal(event.defaultPrevented, true);
    assert.deepEqual([texts().length, texts()[0], texts()[1]], [6, "One new", ""]);
    assert.equal(show.mock.callCount(), 0);
  });

  test(`${mode}: Undo waits for the word`, async t => {
    await open(t, mode, SOURCE);
    const before = shape();
    select(...ACROSS);
    const keys = keyboard().write("new");
    undo();
    assert.deepEqual(shape(), before);
    await keys.end();
    assert.equal(texts()[0], "One new");
    painted();
  });

  test(`${mode}: a "# " line in the selection becomes a heading first, as with plain typing`, async t => {
    const seen = [];
    for (const edit of [type, text => keyboard().write(text).end()]) await t.test(edit === type ? "plain" : "composing", async t => {
      const { show } = await open(t, mode, SOURCE);
      select(beatPos("r3", 0));
      type("# ");
      window.dispatchEvent(new window.Event("pagehide"));
      select(beatPos("r3", 5), beatPos("r5", 5));
      await edit("new");
      painted();
      seen.push([texts(), currentDocument().sections.map(({ name }) => name), show.mock.calls.map(call => call.arguments)]);
    });
    assert.equal(seen.length, 2);
    assert.deepEqual(seen[1], seen[0]);
  });
}

for (const [where, change, expected] of [
  ["before the selection in its first beat", peerTypes("r1", 0, "Oh "), ["Oh One new", "five six"]],
  ["after the selection in its last beat", peerTypes("r2", 13, " more"), ["One new", "five six more"]],
  ["in another beat", peerTypes("r5", 0, "The "), ["One new", "five six"]]
]) for (const backward of [false, true]) {
  test(`shared: a co-writer types ${where} during the composition and both keep their words${backward ? ", selected backwards" : ""}`, async t => {
    const f = await open(t, "shared", SOURCE);
    select(...(backward ? ACROSS.toReversed() : ACROSS));
    const keys = keyboard().write("ne");
    f.peerEdits(change);
    await keys.write("new").end();
    f.agree();
    assert.deepEqual(texts().slice(0, 2), expected);
    const at = beatPos("r1", expected[0].length);
    assert.deepEqual(flow().selection(), { anchor: at, head: at });
    undo();
    f.agree();
    assert.deepEqual(texts(), texts(f.peer.document()));
    assert.match(texts().join("|"), /One two three\|Four five six/);
    assert.equal(f.show.mock.callCount(), 0);
  });
}

for (const [what, range, change] of [
  ["types inside the first selected words", ACROSS, peerTypes("r1", 7, " and")],
  ["types at the end of the first beat", ACROSS, peerTypes("r1", 13, " more")],
  ["types at the start of the last beat", ACROSS, peerTypes("r2", 0, "So ")],
  ["types in a beat between", [beatPos("r1", 4), beatPos("r3", 6)], peerTypes("r2", 4, " or")],
  ["changes the Visual of a beat between", [beatPos("r1", 4), beatPos("r3", 6)], peer =>
    peer.commands.typeText(peer.commands.anchorText({ beat: "r2", cell: "visual" }, 5).range, " up", {})],
  ["changes the Visual of a beat selected whole", [beatPos("r1", 4), beatPos("r2", 13)], peer =>
    peer.commands.typeText(peer.commands.anchorText({ beat: "r2", cell: "visual" }, 5).range, " up", {})],
  ["renames a heading in it", [beatPos("r3", 6), beatPos("r4", 5)], peer =>
    peer.commands.renameHeading(peer.commands.anchorText({ beat: "s1", cell: "name" }, 7).range, " two")],
  ["splits its first beat", ACROSS, peer => peer.commands.splitRow(peer.commands.anchorText({ beat: "r1", cell: "narration" }, 7).range)],
  ["joins its two beats", ACROSS, peer => peer.commands.joinRow("r2", "r1", " ")],
  ["removes its last beat", ACROSS, peer => peer.commands.removeRows(["r2"])]
]) {
  test(`shared: a co-writer ${what} during the composition, and their edit is kept`, async t => {
    const f = await open(t, "shared", SOURCE);
    select(...range);
    const keys = keyboard().write("ne");
    f.peerEdits(change);
    const theirs = shape(f.peer.document());
    await keys.write("new").end();
    f.agree();
    assert.deepEqual(shape(), theirs);
    assert.equal(f.show.mock.callCount(), 1);
    const left = flow().selection();
    assert.deepEqual(left?.anchor, left?.head);
    type("X");
    window.dispatchEvent(new window.Event("pagehide"));
    f.agree();
    assert.match(texts().join("|"), /X/);
  });
}

const resolves = peer => peer.commands.resolveComment({ comment: "c1" }, { by: "Bob", at: "2026-01-02T00:00:00.000Z" });
const replies = peer => peer.commands.createReply("c1", { body: "Because.", author: "Bob", createdAt: "2026-01-02T00:00:00.000Z" });
const noted = word => `<span class="cmt-anchor" data-cmt="c1">${word}</span>`;
for (const [what, change] of [["resolves", resolves], ["replies to", replies]]) for (const [where, row, text, range, kept] of [
  ["before the selection", "r1", `${noted("One")} two three`, ACROSS, true],
  ["after the selection", "r2", `Four five ${noted("six")}`, ACROSS, true],
  ["that reaches into the selection", "r1", `${noted("One two")} three`, ACROSS, true],
  ["inside the selected end of the first beat", "r1", `One two ${noted("three")}`, ACROSS, false],
  ["inside the selected start of the last beat", "r2", `${noted("Four")} five six`, ACROSS, false],
  ["on a beat between", "r2", `Four ${noted("five")} six`, [beatPos("r1", 4), beatPos("r3", 6)], false]
]) {
  test(`shared: a co-writer ${what} a comment ${where}, and the word is ${kept ? "written" : "refused"}`, async t => {
    const comments = [{ ...COMMENT.comments[0], rowId: row }];
    const f = await open(t, "shared", withText(row, text, { comments }));
    select(...range);
    const keys = keyboard().write("ne");
    f.peerEdits(change);
    const theirs = shape(f.peer.document());
    await keys.write("new").end();
    f.agree();
    assert.equal(texts()[0], kept ? "One new" : "One two three");
    assert.equal(f.show.mock.callCount(), kept ? 0 : 1);
    assert.deepEqual(shape().comments, theirs.comments);
    if (!kept) assert.deepEqual(shape(), theirs);
  });
}

test("shared: a composition cancelled after a co-writer's edit shows that edit", async t => {
  const f = await open(t, "shared", SOURCE);
  select(...ACROSS);
  const keys = keyboard().write("ne");
  f.peerEdits(peerTypes("r1", 0, "Oh "));
  await keys.clear().end();
  f.agree();
  assert.equal(texts()[0], "Oh One two three");
  assert.deepEqual(flow().selection(), { anchor: beatPos("r1", 7), head: beatPos("r2", 5) });
  assert.equal(f.show.mock.callCount(), 0);
});
