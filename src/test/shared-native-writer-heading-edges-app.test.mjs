import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { trackGlobalListeners } from "./_global-listener-inventory.mjs";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { createSessionCapabilities } from "../application/session/capabilities.ts";
import { VIEWER_READ_ONLY } from "../application/collaboration/state.ts";
import { backspaceAt, beatPos, headingPos } from "../core/flow/flow.ts";
import { cellLength } from "../core/text/runs.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { posToDom } from "../features/common/cell-dom.ts";
import { BEATS_MIME, buildBeatPayload } from "../features/clipboard/beat-clip.ts";
import { pasteBeatsAt } from "../features/clipboard/beat-select.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { sanitizeHtml, scriptCellOf } from "../bootstrap/richtext.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { writerEditPlan } from "../bootstrap/wiring/native-writer-edit.ts";
import { setSoloFormat4Enabled, soloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { sharedCommandRefusalNotice } from "../bootstrap/wiring/ports/shared-command-notices.ts";
import { adoptReplacement, currentDocument, projectedSession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { enterSharedSession, forceLeaveSharedSession, leaveRunningSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { nativeEntrySwitchFixture as entrySwitchFixture } from "../../tests/bootstrap/native-entry-switch-support.ts";
import { createFlowLoadRuntime } from "../../tests/core/flow/load.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
const listenerInventory = trackGlobalListeners();
await bootApp();
after(closeApp);

const app = () => currentDocument();

const SOURCE = {
  schema: 2, title: "Writer headings", paragraphsDecided: true,
  rows: [
    { id: "r1", audioText: "Alpha <strong>one</strong>.", visualText: "Wide shot", status: "ready" },
    { id: "r2", audioText: "Beta two.", visualText: "Close up", status: "shot", paragraphStart: true },
    { id: "r3", audioText: "Gamma three.", visualText: "", status: "todo" }
  ],
  sections: [{ id: "s1", name: "Two", firstSceneId: "r2" }]
};
const OPENING = { ...SOURCE, sections: [{ id: "s0", name: "Open", firstSceneId: "r1" }, ...SOURCE.sections] };

function shape(doc) {
  return structuredClone({
    rows: doc.rows.map(row => {
      const fields = { ...row };
      delete fields.updatedAt;
      delete fields.updatedBy;
      return fields;
    }),
    sections: doc.sections ?? []
  });
}

const root = () => document.getElementById("writer-doc");
const flow = () => writerControls().writerFlowControl();

function select(anchor, head = anchor) {
  root().focus();
  flow().place({ anchor, head });
  document.dispatchEvent(new window.Event("selectionchange"));
}

function caret() {
  const range = flow().selection();
  return range && [range.anchor.kind, range.anchor.rowId ?? range.anchor.sceneId, range.anchor.offset, range.head.offset];
}

function keydown(key, modifiers = {}) {
  const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers });
  root().dispatchEvent(event);
  return event.defaultPrevented;
}

function beforeinput(inputType, data = null) {
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
  const range = document.getSelection().getRangeAt(0).cloneRange();
  Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  root().dispatchEvent(event);
  return event.defaultPrevented;
}

function press(key, inputType) {
  if (!keydown(key)) beforeinput(inputType);
}

function standalone(source, run) {
  const writer = writerControls();
  writer.closeWriter();
  adoptReplacement(migrateRows(structuredClone(source)));
  writer.openWriter();
  const show = [];
  const actual = notices.show;
  notices.show = (...args) => { show.push(args); };
  try {
    const before = shape(app());
    run();
    return { before, after: shape(app()), caret: caret(), notices: show };
  } finally {
    notices.show = actual;
    writer.closeWriter();
  }
}

async function enter(t, source = SOURCE, { edit = true, comment = true } = {}) {
  const writer = writerControls();
  writer.closeWriter();
  const fixture = entrySwitchFixture();
  adoptReplacement(migrateRows(structuredClone(source)));
  const show = t.mock.method(notices, "show", () => {});
  const ports = { ...fixture.ports, common: { ...fixture.ports.common,
    edit: () => edit ? fixture.ports.common.edit() : { allowed: false, reason: comment ? "Editing is paused." : VIEWER_READ_ONLY },
    comment: () => comment ? fixture.ports.common.comment() : { allowed: false, reason: VIEWER_READ_ONLY }
  }, commandRefused: sharedCommandRefusalNotice(notices) };
  let native;
  const baseline = listenerInventory();
  assert.deepEqual(await enterSharedSession(ports, (script, failed) => {
    const opened = openNativeEditor(ports, script, failed);
    native = opened.native;
    return opened.backend;
  }), { ok: true });
  t.after(() => {
    try {
      assert.deepEqual(fixture.errors, []);
    } finally {
      if (sharedSession() && !leaveRunningSharedSession().ok) {
        forceLeaveSharedSession();
        const allowed = () => ({ allowed: true });
        adoptReplacement(migrateRows({ title: "Standby", rows: [] }),
          createSessionCapabilities("standalone", { edit: allowed, comment: allowed }));
      }
      writer.closeWriter();
    }
  });
  const peer = openNativeSession({ kind: "state", state: native.encodeState() }, { actor: "Peer", sanitize: sanitizeHtml });
  t.after(peer.close);
  writer.openWriter();
  return { native, peer, writer, baseline, source, notices: () => show.mock.calls.map(call => call.arguments) };
}

for (const comment of [false, true]) {
  test(`a shared ${comment ? "Commenter" : "Viewer"} sees the right comment controls in Write and Split`, async t => {
    const f = await enter(t, SOURCE, { edit: false, comment });
    const writer = document.querySelector("#writer-doc");
    writer.focus();
    f.writer.writerFlowControl().place({ anchor: beatPos("r1", 0), head: beatPos("r1", 5) });
    document.dispatchEvent(new window.Event("selectionchange"));
    const button = document.querySelector('#writer .wr-fmt[data-cmd="comment"]');
    assert.equal(button.disabled, !comment);
    button.click();
    const modal = document.querySelector("#comment-modal");
    assert.equal(modal.hidden, !comment);
    if (!comment) {
      assert.equal(button.title, VIEWER_READ_ONLY);
      writer.dispatchEvent(new window.KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true }));
      assert.match(document.querySelector("#toast-host").textContent, /You have read-only access to this shared script/);
    } else {
      document.querySelector("#comment-body-editable").textContent = "A Writer comment";
      document.querySelector("#comment-post").click();
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(app().comments.map(c => [c.rowId, c.body]), [["r1", "A Writer comment"]]);
    }
    f.writer.closeWriter();
    const audio = document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]');
    audio.focus();
    window.getSelection().selectAllChildren(audio);
    const cellButton = audio.parentElement.querySelector('button[data-cmd="comment"]');
    assert.equal(cellButton.disabled, !comment);
    if (!comment) assert.equal(cellButton.title, VIEWER_READ_ONLY);
    cellButton.click();
    assert.equal(modal.hidden, !comment);
    if (comment) {
      document.querySelector("#comment-body-editable").textContent = "A Split comment";
      document.querySelector("#comment-post").click();
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(app().comments.map(c => [c.rowId, c.body]), [["r1", "A Writer comment"], ["r1", "A Split comment"]]);
    }
  });
}

function land(f) {
  const snapshot = structuredClone(app());
  assert.deepEqual(leaveRunningSharedSession(), { ok: true });
  assert.equal(sharedSession(), false);
  assert.deepEqual(app(), migrateRows({ ...snapshot, docId: app().docId }));
  if (document.body.hasAttribute("data-native-caret-unplaced")) {
    root().querySelector(".wr-beat").dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true }));
    assert.equal(document.body.hasAttribute("data-native-caret-unplaced"), false);
  }
  f.writer.closeWriter();
  const landed = app();
  adoptReplacement(migrateRows(structuredClone(f.source)));
  assert.deepEqual(listenerInventory(), f.baseline);
  adoptReplacement(landed);
}

const MOVES = [
  { name: "Backspace at the start of a scene's first beat", source: SOURCE,
    run: () => { select(beatPos("r2", 0)); press("Backspace", "deleteContentBackward"); } },
  { name: "Backspace at the start of the opening scene's first beat", source: OPENING,
    run: () => { select(beatPos("r1", 0)); press("Backspace", "deleteContentBackward"); } },
  { name: "Delete at the end of the beat before a heading", source: SOURCE,
    run: () => { select(beatPos("r1", 10)); press("Delete", "deleteContentForward"); } }
];

for (const move of MOVES) {
  test(`Writer: ${move.name} moves the caret to the heading and changes nothing, as in standalone`, async t => {
    const expected = standalone(move.source, move.run);
    assert.deepEqual(expected.after, expected.before);
    assert.equal(expected.caret[0], "heading");
    const f = await enter(t, move.source);
    const bytes = f.native.encodeState();
    move.run();
    assert.deepEqual(shape(app()), expected.before);
    assert.deepEqual(f.native.encodeState(), bytes);
    assert.deepEqual(caret(), expected.caret);
    assert.deepEqual(f.notices(), expected.notices);
    land(f);
  });

  test(`Writer: ${move.name} writes nothing for a viewer`, async t => {
    const f = await enter(t, move.source, { edit: false });
    const bytes = f.native.encodeState(), before = shape(app());
    move.run();
    assert.deepEqual(f.native.encodeState(), bytes);
    assert.deepEqual(shape(app()), before);
    land(f);
  });
}

test("Writer: Edit tag is offered to a writer, not to a viewer", async t => {
  t.mock.method(window.Element.prototype, "getClientRects", () => [new window.DOMRect(0, 0, 4, 10)]);
  const tagged = { schema: 2, title: "Tagged", paragraphsDecided: true, productionTags: [{ id: "t1", cat: "prop", name: "cup" }],
    rows: [{ id: "r1", audioText: 'One <span class="tag-anchor" data-tag-cat="prop" data-tag-name="cup">cup</span> two', visualText: "" }] };
  for (const edit of [true, false]) await t.test(edit ? "writer" : "viewer", async t => {
    const f = await enter(t, tagged, { edit });
    assert.equal(root().getAttribute("contenteditable"), String(edit));
    select(beatPos("r1", 4), beatPos("r1", 7));
    const button = document.getElementById("tag-edit-action");
    assert.equal(button.hidden, !edit);
    button.click();
    assert.equal(!!root().querySelector("[data-tag-editing]"), edit);
    land(f);
  });
});

for (const [label, plain, html] of [
  ["one formatted line", "X", "<b>X</b>"],
  ["formatted paragraphs", "One\n\nTwo", "<p><b>One</b></p><p>Two</p>"],
  ["words with a picture", "X", '<b>X</b><img src="https://example.com/a.png">']
]) {
  test(`Writer: pasting ${label} writes nothing for a viewer`, async t => {
    const f = await enter(t, SOURCE, { edit: false });
    const bytes = f.native.encodeState(), before = shape(app());
    select(beatPos("r1", 3));
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files: [], types: ["text/plain", "text/html"],
      getData: type => type === "text/html" ? html : type === "text/plain" ? plain : "" } });
    root().dispatchEvent(event);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(event.defaultPrevented, true);
    assert.deepEqual(f.native.encodeState(), bytes);
    assert.deepEqual(shape(app()), before);
    assert.ok(f.notices().length);
    land(f);
  });
}

const HEADING_REFUSALS = [
  { name: "a name that is too long", html: "x".repeat(201), notice: "A scene name can be up to 200 characters, so this stays as narration." },
  { name: "a link", html: 'See <a href="https://example.com/">this</a>', notice: "A scene header can't hold mentions, links or B-roll." },
  { name: "a comment", html: 'See <span class="cmt-anchor" data-cmt="c1">this</span>', notice: "A scene header can't hold tags or comments." }
];
const typingSource = html => ({ schema: 2, title: "Typed headings", paragraphsDecided: true, rows: [
  { id: "r1", audioText: html, visualText: "", paragraphStart: true },
  { id: "r2", audioText: "Body", visualText: "", paragraphStart: true }
], comments: [{ id: "c1", rowId: "r1", field: "audioText", body: "Note", author: "Ann", createdAt: 1 }] });

function typeAndTakeBack(t, keys) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  select(beatPos("r1", 0));
  for (const key of keys) assert.equal(beforeinput("insertText", key), true);
  const at = caret()[2];
  const cell = root().querySelector('.wr-beat[data-id="r1"]');
  const start = posToDom(cell, at - 1), end = posToDom(cell, at), range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "deleteContentBackward" });
  Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  root().dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
}

function typingBatchEnds(t) {
  t.mock.timers.tick(32);
  t.mock.timers.reset();
}

async function soloAndShared(t, source, run, check) {
  await t.test("Format 4 solo", t => {
    const seen = standalone(source, () => {
      assert.equal(projectedSession(), true);
      run(t);
    });
    check(seen);
  });
  await t.test("shared", async t => {
    const f = await enter(t, source);
    run(t);
    check({ after: shape(app()), notices: f.notices() });
  });
}

async function onEveryEditor(t, source, run, check) {
  await t.test("legacy solo", t => {
    const previous = soloFormat4Enabled();
    setSoloFormat4Enabled(false);
    try {
      check(standalone(source, () => { assert.equal(projectedSession(), false); run(t); }));
    } finally { setSoloFormat4Enabled(previous); }
  });
  await soloAndShared(t, source, run, check);
}

for (const { name, html, notice } of HEADING_REFUSALS) {
  test("Writer: Enter says why a line stays narration after the caret moves within a typing batch, for " + name, t =>
    soloAndShared(t, typingSource(html), t => {
      typeAndTakeBack(t, "# X");
      select(beatPos("r1", cellLength(scriptCellOf(app().rows[0].audioText))));
      typingBatchEnds(t);
      press("Enter", "insertParagraph");
    }, ({ after, notices }) => {
      assert.deepEqual(notices, [[notice, "warn"]]);
      assert.equal(after.rows[0].audioText, migrateRows(typingSource(html)).rows[0].audioText);
      assert.deepEqual(after.sections, []);
    }));
}

const EMPTY_BATCH_SOURCE = { ...typingSource("Alpha one"), sections: [{ id: "s1", name: "Two", firstSceneId: "r2" }] };
const BEAT_TO_HEADER = [beatPos("r1", 4), headingPos("s1", 2)];
const HEADER_TO_BEAT = BEAT_TO_HEADER.toReversed();

for (const [name, anchor, head = anchor] of [
  ["a caret in another beat", beatPos("r2", 2)],
  ["a caret further along the beat", beatPos("r1", 4)],
  ["a backward selection in the beat", beatPos("r1", 4), beatPos("r1", 1)],
  ["a selection across beats", beatPos("r1", 1), beatPos("r2", 2)],
  ["a caret in a scene header", headingPos("s1", 2)],
  ["a selection from a beat to a scene header", ...BEAT_TO_HEADER],
  ["a selection from a scene header to a beat", ...HEADER_TO_BEAT]
]) {
  test("Writer: a typing batch that ends with nothing typed keeps " + name, t =>
    soloAndShared(t, EMPTY_BATCH_SOURCE, t => {
      typeAndTakeBack(t, "X");
      select(anchor, head);
      assert.deepEqual(flow().selection(), { anchor, head });
      typingBatchEnds(t);
      assert.deepEqual(flow().selection(), { anchor, head });
    }, ({ after, notices }) => {
      assert.equal(after.rows[0].audioText, "Alpha one");
      assert.deepEqual(notices, []);
    }));
}

for (const [name, selected] of [["beat to header", BEAT_TO_HEADER], ["header to beat", HEADER_TO_BEAT]]) {
  test("Writer: Delete after an empty typing batch removes only what was selected, " + name, t => {
    const expected = standalone(EMPTY_BATCH_SOURCE, () => { select(...selected); press("Delete", "deleteContentForward"); });
    assert.match(expected.after.rows[0].audioText, /^Alph/);
    assert.notDeepEqual(expected.after, expected.before);
    return soloAndShared(t, EMPTY_BATCH_SOURCE, t => {
      typeAndTakeBack(t, "X");
      select(...selected);
      typingBatchEnds(t);
      press("Delete", "deleteContentForward");
    }, ({ after, notices }) => {
      assert.deepEqual(after, expected.after);
      assert.deepEqual(notices, expected.notices);
    });
  });
}

for (const [name, html] of [["an empty beat", ""], ["bold words", "<strong>Alpha</strong> one"], ["a line break", "<br>Alpha"]]) {
  test("Writer: an empty typing batch in " + name + " leaves the caret in the next beat", t =>
    soloAndShared(t, typingSource(html), t => {
      typeAndTakeBack(t, "X");
      select(beatPos("r2", 2));
      typingBatchEnds(t);
      assert.deepEqual(caret(), ["beat", "r2", 2, 2]);
    }, ({ after, notices }) => {
      assert.equal(after.rows[0].audioText, migrateRows(typingSource(html)).rows[0].audioText);
      assert.deepEqual(notices, []);
    }));
}

const CONVERT = [["Backspace", () => press("Backspace", "deleteContentBackward")],
  ["Ctrl+Backspace", () => { if (!keydown("Backspace", { ctrlKey: true })) beforeinput("deleteWordBackward"); }]];
const undoKey = redo => assert.equal(keydown(redo ? "y" : "z", { ctrlKey: true }), true);
const words = doc => doc.rows.map(row => [row.audioText, !!row.paragraphStart]);

for (const [key, run] of CONVERT) for (const [where, source, scene, expected] of [
  ["a scene", SOURCE, "s1", [["Alpha <strong>one</strong>.", false], ["Two", false], ["Beta two.", true], ["Gamma three.", false]]],
  ["the opening scene", OPENING, "s0", [["Open", false], ["Alpha <strong>one</strong>.", true], ["Beta two.", true], ["Gamma three.", false]]]
]) {
  test(`Writer: ${key} at the start of ${where}'s heading turns its words into a beat above, in one undo step`, t =>
    onEveryEditor(t, source, () => {
      const before = shape(app());
      select(headingPos(scene, 0));
      run();
      const after = shape(app()), fresh = after.rows.find(row => !before.rows.some(old => old.id === row.id));
      assert.deepEqual(words(after), expected);
      assert.deepEqual(after.sections, before.sections.filter(section => section.id !== scene));
      assert.deepEqual(caret(), ["beat", fresh.id, 0, 0]);
      undoKey();
      assert.deepEqual(shape(app()), before);
      assert.deepEqual(caret(), ["heading", scene, 0, 0]);
      undoKey(true);
      assert.deepEqual(shape(app()), after);
      assert.deepEqual(caret(), ["beat", fresh.id, 0, 0]);
    }, ({ notices }) => assert.deepEqual(notices, [])));
}

for (const [key, inputType] of [["Delete", "deleteContentForward"], ["Ctrl+Delete", "deleteWordForward"]]) {
  test(`Writer: ${key} at the end of a heading moves to the scene's first beat and changes nothing`, t =>
    soloAndShared(t, SOURCE, () => {
      const before = shape(app());
      select(headingPos("s1", 3));
      assert.equal(keydown("Delete", { ctrlKey: key !== "Delete" }), false);
      const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType });
      const range = document.createRange();
      range.setStart(root().querySelector('.wr-heading[data-scene="s1"]').firstChild, 3);
      range.setEnd(root().querySelector('.wr-beat[data-id="r2"]').firstChild, 0);
      Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
      root().dispatchEvent(event);
      assert.equal(event.defaultPrevented, true);
      assert.deepEqual(shape(app()), before);
      assert.deepEqual(caret(), ["beat", "r2", 0, 0]);
    }, ({ notices }) => assert.deepEqual(notices, [])));
}

async function agree(f) {
  applyNativePeerUpdate(f.native, f.peer.encodeState());
  applyNativePeerUpdate(f.peer, f.native.encodeState());
  await Promise.resolve();
  assert.deepEqual(f.native.document(), app());
  assert.deepEqual(f.peer.document(), app());
}

const texts = () => app().rows.map(row => row.audioText);
const names = () => (app().sections ?? []).map(section => section.name);
const SOURCE_TEXTS = SOURCE.rows.map(row => row.audioText);
const CONVERTED = ["Alpha <strong>one</strong>.", "Two", "Beta two.", "Gamma three."];

for (const [change, from, to, text, undone] of [
  ["adding to the name", 3, 3, " more", ["Two more"]],
  ["replacing the name", 0, 3, "Night", ["Night"]],
  ["deleting a letter", 2, 3, "", ["Tw"]]
]) {
  test(`Writer: Backspace at a heading's start while a co-writer is ${change} hides the rename, and Undo shows it`, async t => {
    const f = await enter(t);
    const range = f.peer.commands.anchorText({ beat: "s1", cell: "name" }, from, to);
    assert.equal(range.kind, "anchored");
    assert.equal(f.peer.commands.renameHeading(range.range, text).kind, "written");
    select(headingPos("s1", 0));
    press("Backspace", "deleteContentBackward");
    await agree(f);
    assert.deepEqual(texts(), CONVERTED);
    assert.deepEqual(names(), []);
    undoKey();
    await agree(f);
    assert.deepEqual(texts(), SOURCE_TEXTS);
    assert.deepEqual(names(), undone);
    assert.deepEqual(f.notices(), []);
  });
}

function peerConverts(f) {
  const { ports } = createFlowLoadRuntime(), doc = f.peer.document(), at = headingPos("s1", 0), range = { anchor: at, head: at };
  const outcome = backspaceAt(doc, at, { ...ports, newId: () => "peerbeat", operations: { id: "peer", by: "peer" } }, { tick: "delete" });
  const before = f.peer.commands.anchorText({ beat: "s1", cell: "name" }, 0);
  assert.equal(before.kind, "anchored");
  const step = f.peer.commands.writerEdit.withSelection(before.range, writerEditPlan(doc, outcome, range, ports),
    { by: "Peer", at: "2026-01-01T00:00:00.000Z" });
  assert.equal(step.result.kind, "written");
}

const CLIENTS = [["the co-writer's id is higher", 3101, 3102], ["the co-writer's id is lower", 3102, 3101]];

for (const [order, mine, theirs] of CLIENTS) for (const first of ["mine", "theirs"]) {
  test(`Writer: two people turning one heading into a beat at once get one heading back, ${order}, ${first} undone first`, async t => {
    const f = await enter(t);
    f.native.ydoc.clientID = mine;
    f.peer.ydoc.clientID = theirs;
    peerConverts(f);
    select(headingPos("s1", 0));
    press("Backspace", "deleteContentBackward");
    await agree(f);
    assert.deepEqual(texts(), [CONVERTED[0], "Two", "Two", ...CONVERTED.slice(2)]);
    assert.deepEqual(names(), []);
    const undo = { mine: () => undoKey(), theirs: () => assert.equal(f.peer.commands.undo().kind, "written") };
    undo[first]();
    await agree(f);
    undo[first === "mine" ? "theirs" : "mine"]();
    await agree(f);
    assert.deepEqual(texts(), SOURCE_TEXTS);
    assert.deepEqual(names(), ["Two"]);
  });
}

for (const [order, mine, theirs] of CLIENTS) {
  test(`Writer: a heading a co-writer renames and removes stays removed when it is turned into a beat at once, ${order}`, async t => {
    const f = await enter(t);
    f.native.ydoc.clientID = mine;
    f.peer.ydoc.clientID = theirs;
    const range = f.peer.commands.anchorText({ beat: "s1", cell: "name" }, 0, 3);
    assert.equal(f.peer.commands.renameHeading(range.range, "Night").kind, "written");
    assert.equal(f.peer.commands.removeHeading("s1").kind, "written");
    select(headingPos("s1", 0));
    press("Backspace", "deleteContentBackward");
    await agree(f);
    assert.deepEqual(texts(), CONVERTED);
    assert.deepEqual(names(), []);
  });
}

test("Writer: a heading turned into a beat keeps its stored name, so restoring it gives the name back", async t => {
  const f = await enter(t);
  select(headingPos("s1", 0));
  press("Backspace", "deleteContentBackward");
  assert.equal(f.native.commands.restoreHeading("s1").kind, "written");
  assert.deepEqual(f.native.document().sections.map(section => section.name), ["Two"]);
});

const typeSpace = (scene, at) => {
  select(headingPos(scene, at));
  if (!beforeinput("insertText", " ")) assert.fail("the space was not handled");
};

for (const [where, at] of [["before", 0], ["after", 3]]) {
  test(`Writer: Backspace at the start of a heading with a space ${where} its name takes the whole heading`, t =>
    soloAndShared(t, SOURCE, () => {
      typeSpace("s1", at);
      const before = shape(app());
      assert.equal(before.sections[0].name, at ? "Two " : " Two");
      select(headingPos("s1", 0));
      press("Backspace", "deleteContentBackward");
      assert.deepEqual(names(), []);
      assert.deepEqual(texts().map(text => text.replace(/&nbsp;|\u00a0/g, " ").trim()), CONVERTED);
      undoKey();
      assert.deepEqual(shape(app()), before);
    }, ({ notices }) => assert.deepEqual(notices, [])));
}

test("Writer: turning one heading into a beat leaves another heading's spaces alone", t =>
  soloAndShared(t, OPENING, () => {
    typeSpace("s0", 0);
    select(headingPos("s1", 0));
    press("Backspace", "deleteContentBackward");
    assert.deepEqual(names(), [" Open"]);
  }, ({ after }) => assert.deepEqual(after.sections.map(section => section.name), [" Open"])));

test("Split: pasting a copied beat leaves the spaces of the headings alone", t =>
  soloAndShared(t, OPENING, () => {
    typeSpace("s0", 0);
    writerControls().closeWriter();
    const count = app().rows.length, copied = buildBeatPayload(app(), ["r3"]);
    const cell = document.querySelector('#rows .cell-editable[data-id="r3"][data-field="audioText"]');
    assert.equal(pasteBeatsAt({ getData: type => type === BEATS_MIME ? copied.json : "" }, cell), true);
    assert.equal(app().rows.length, count + 1);
    writerControls().openWriter();
  }, ({ after }) => assert.deepEqual(after.sections.map(section => section.name), [" Open", "Two"])));

for (const inputType of ["deleteContentForward", "deleteWordForward"]) {
  test(`Writer: ${inputType} in a heading whose whole name was just deleted removes the heading`, t =>
    soloAndShared(t, SOURCE, () => {
      select(headingPos("s1", 0), headingPos("s1", 3));
      beforeinput("deleteContentBackward");
      assert.deepEqual(names(), ["Two"]);
      assert.equal(root().querySelector('.wr-heading[data-scene="s1"]').textContent, "");
      beforeinput(inputType);
      assert.deepEqual(names(), []);
      assert.deepEqual(texts(), SOURCE_TEXTS);
      assert.deepEqual(caret(), ["beat", "r2", 0, 0]);
    }, ({ notices }) => assert.deepEqual(notices, [])));
}
test("Split and the title: a typing batch that ends with nothing typed keeps the caret where it was moved", t =>
  soloAndShared(t, typingSource("Alpha one"), t => {
    writerControls().closeWriter();
    const audio = document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]');
    const title = document.getElementById("doc-title");
    for (const { field, place, at } of [
      { field: audio, place: (from, to) => setCellSelection(audio, from, to), at: () => cellSelection(audio) },
      { field: title, place: (from, to) => title.setSelectionRange(from, to), at: () => ({ from: title.selectionStart, to: title.selectionEnd }) }
    ]) {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      field.focus();
      place(0, 0);
      for (const [inputType, data] of [["insertText", "X"], ["deleteContentBackward", null]]) {
        if (!data) place(0, 1);
        const range = field === audio ? [document.getSelection().getRangeAt(0).cloneRange()] : [];
        const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
        Object.defineProperty(event, "getTargetRanges", { value: () => range });
        assert.equal(field.dispatchEvent(event), false);
      }
      place(4, 6);
      typingBatchEnds(t);
      assert.deepEqual(at(), { from: 4, to: 6 }, field.id || "narration");
    }
    writerControls().openWriter();
  }, ({ after, notices }) => {
    assert.equal(after.rows[0].audioText, "Alpha one");
    assert.deepEqual(notices, []);
  }));
