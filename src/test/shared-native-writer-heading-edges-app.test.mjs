import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { trackGlobalListeners } from "./_global-listener-inventory.mjs";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { createSessionCapabilities } from "../application/session/capabilities.ts";
import { beatPos, headingPos } from "../core/flow/flow.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { sanitizeHtml } from "../bootstrap/richtext.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { sharedCommandRefusalNotice } from "../bootstrap/wiring/ports/shared-command-notices.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { enterSharedSession, forceLeaveSharedSession, leaveRunningSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { nativeEntrySwitchFixture as entrySwitchFixture } from "../../tests/bootstrap/native-entry-switch-support.ts";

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

function send(from, to) {
  assert.equal(applyNativePeerUpdate(to, from.encodeState()), true);
}

const root = () => document.getElementById("writer-doc");
const heading = id => root().querySelector(`.wr-heading[data-scene="${id}"]`);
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

function undoKey(redo = false) {
  assert.equal(keydown(redo ? "y" : "z", { ctrlKey: true }), true);
}

const shared = {
  empty(id) {
    select(headingPos(id, 0), headingPos(id, heading(id).textContent.length));
    assert.equal(beforeinput("deleteContentBackward"), true);
  },
  type(id, text) {
    for (const key of text) assert.equal(beforeinput("insertText", key), true);
  }
};

// why: a standalone heading takes its text edits from the browser, so the test edits the heading and reports the input
const solo = {
  empty(id) {
    select(headingPos(id, 0), headingPos(id, heading(id).textContent.length));
    assert.equal(beforeinput("deleteContentBackward"), false);
    heading(id).textContent = "";
    select(headingPos(id, 0));
    root().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
  },
  type(id, text) {
    for (const key of text) {
      assert.equal(beforeinput("insertText", key), false);
      const name = heading(id).textContent + key;
      heading(id).textContent = name;
      select(headingPos(id, name.length));
      root().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: key }));
    }
  }
};

function standalone(source, run, history = true) {
  const writer = writerControls();
  writer.closeWriter();
  adoptReplacement(migrateRows(structuredClone(source)));
  writer.openWriter();
  const show = [];
  const actual = notices.show;
  notices.show = (...args) => { show.push(args); };
  try {
    const before = shape(app());
    run(solo);
    const done = { after: shape(app()), caret: caret() };
    if (!history) return { before, ...done, notices: show };
    undoKey();
    const undone = { doc: shape(app()), caret: caret() };
    undoKey(true);
    return { before, ...done, undone, redone: { doc: shape(app()), caret: caret() }, notices: show };
  } finally {
    notices.show = actual;
    writer.closeWriter();
  }
}

async function enter(t, source = SOURCE) {
  const writer = writerControls();
  writer.closeWriter();
  const fixture = entrySwitchFixture();
  adoptReplacement(migrateRows(structuredClone(source)));
  const show = t.mock.method(notices, "show", () => {});
  let editRefused = false;
  const ports = { ...fixture.ports, common: { ...fixture.ports.common,
    edit: () => editRefused ? { allowed: false, reason: "Editing is paused." } : fixture.ports.common.edit()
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
  return { native, peer, writer, baseline, source, notices: () => show.mock.calls.map(call => call.arguments),
    refuseEdit: () => { editRefused = true; return () => { editRefused = false; }; } };
}

async function agree(f) {
  send(f.peer, f.native);
  send(f.native, f.peer);
  await Promise.resolve();
  assert.deepEqual(f.native.document(), app());
  assert.deepEqual(f.peer.document(), app());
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
    const expected = standalone(move.source, move.run, false);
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
}

const LEAVES = [
  { name: "clicking into another beat", run: () => select(beatPos("r1", 2)) },
  { name: "Backspace", run: () => press("Backspace", "deleteContentBackward") },
  { name: "Enter", run: () => press("Enter", "insertParagraph") }
];

for (const leave of LEAVES) {
  test(`Writer: emptying a heading then ${leave.name} removes it as in standalone, in one undo step`, async t => {
    const script = mode => { mode.empty("s1"); assert.equal(heading("s1").textContent, ""); leave.run(); };
    const expected = standalone(SOURCE, script);
    assert.deepEqual(expected.after.sections, []);
    assert.deepEqual(expected.undone.doc, expected.before);
    const f = await enter(t);
    script(shared);
    assert.deepEqual(shape(app()), expected.after);
    assert.deepEqual(caret(), expected.caret);
    assert.equal(heading("s1"), null);
    await agree(f);
    undoKey();
    assert.deepEqual(shape(app()), expected.undone.doc);
    assert.equal(heading("s1").textContent, "Two");
    await agree(f);
    undoKey(true);
    assert.deepEqual(shape(app()), expected.redone.doc);
    await agree(f);
    assert.deepEqual(f.notices(), expected.notices);
    land(f);
    assert.deepEqual(shape(app()), expected.redone.doc);
  });
}

test("Writer: an emptied heading stays while the caret is in it and takes a new name, as in standalone", async t => {
  const script = mode => { mode.empty("s1"); mode.type("s1", "New"); select(beatPos("r1", 0)); };
  const expected = standalone(SOURCE, script);
  assert.deepEqual(expected.after.sections.map(scene => scene.name), ["New"]);
  const f = await enter(t);
  shared.empty("s1");
  assert.deepEqual(shape(app()), expected.before);
  assert.deepEqual(caret(), ["heading", "s1", 0, 0]);
  select(headingPos("s1", 0));
  assert.equal(heading("s1").textContent, "");
  shared.type("s1", "New");
  select(beatPos("r1", 0));
  assert.deepEqual(shape(app()), expected.after);
  assert.equal(heading("s1").textContent, "New");
  await agree(f);
  undoKey();
  assert.deepEqual(shape(app()), expected.undone.doc);
  await agree(f);
  assert.deepEqual(f.notices(), expected.notices);
  land(f);
});

test("Writer: a co-writer's edits while a heading is emptied keep their beat text, and the removal reaches both copies", async t => {
  const f = await enter(t);
  shared.empty("s1");
  const at = f.peer.commands.anchorText({ beat: "r2", cell: "narration" }, 0);
  assert.equal(at.kind, "anchored");
  assert.equal(f.peer.commands.typeText(at.range, "X", {}).kind, "written");
  send(f.peer, f.native);
  await Promise.resolve();
  assert.equal(heading("s1").textContent, "");
  select(beatPos("r1", 2));
  await agree(f);
  assert.deepEqual(shape(app()).sections, []);
  assert.equal(app().rows[1].audioText, "XBeta two.");
  undoKey();
  await agree(f);
  assert.deepEqual(app().sections.map(scene => [scene.id, scene.name]), [["s1", "Two"]]);
  assert.equal(app().rows[1].audioText, "XBeta two.");
  land(f);
});

test("Writer: without edit permission emptying a heading writes nothing and the heading stays", async t => {
  const f = await enter(t);
  const bytes = f.native.encodeState(), before = shape(app());
  const allow = f.refuseEdit();
  select(headingPos("s1", 0), headingPos("s1", 3));
  beforeinput("deleteContentBackward");
  select(beatPos("r1", 2));
  assert.deepEqual(f.native.encodeState(), bytes);
  assert.deepEqual(shape(app()), before);
  assert.equal(heading("s1").textContent, "Two");
  allow();
  land(f);
});
