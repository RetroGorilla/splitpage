import "./_legacy-solo.mjs";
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
const names = doc => (doc.sections ?? []).map(scene => scene.name);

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

// why: in an emptied heading the browser's forward delete targets the range up to the start of the next beat
function deleteForward() {
  if (keydown("Delete")) return;
  if (!heading("s1")) { beforeinput("deleteContentForward"); return; }
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "deleteContentForward" });
  const range = document.createRange();
  range.setStart(heading("s1"), 0);
  range.setEnd(root().querySelector('.wr-beat[data-id="r2"]'), 0);
  Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  root().dispatchEvent(event);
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

function view() {
  return { doc: shape(app()), caret: caret(), shown: heading("s1")?.textContent ?? null };
}

function standalone(run, source = SOURCE) {
  const writer = writerControls();
  writer.closeWriter();
  adoptReplacement(migrateRows(structuredClone(source)));
  writer.openWriter();
  const show = [];
  const actual = notices.show;
  notices.show = (...args) => { show.push(args); };
  try {
    const states = run(solo, writer);
    return { states, notices: show };
  } finally {
    notices.show = actual;
    writer.closeWriter();
  }
}

async function enter(t, { edit = true, source = SOURCE } = {}) {
  const writer = writerControls();
  writer.closeWriter();
  const fixture = entrySwitchFixture();
  adoptReplacement(migrateRows(structuredClone(source)));
  const show = t.mock.method(notices, "show", () => {});
  const ports = { ...fixture.ports, common: { ...fixture.ports.common,
    edit: () => edit ? fixture.ports.common.edit() : { allowed: false, reason: "Editing is paused." }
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
  return { native, peer, writer, baseline, notices: () => show.mock.calls.map(call => call.arguments) };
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
  closeLanded(f);
}

function closeLanded(f) {
  if (document.body.hasAttribute("data-native-caret-unplaced")) {
    root().querySelector(".wr-beat").dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true }));
    assert.equal(document.body.hasAttribute("data-native-caret-unplaced"), false);
  }
  f.writer.closeWriter();
  const landed = app();
  adoptReplacement(migrateRows(structuredClone(SOURCE)));
  assert.deepEqual(listenerInventory(), f.baseline);
  adoptReplacement(landed);
}

function rename(copy, name) {
  const range = copy.commands.anchorText({ beat: "s1", cell: "name" }, 0, storedName(copy).length);
  assert.equal(range.kind, "anchored");
  assert.equal(copy.commands.renameHeading(range.range, name).kind, "written");
}

const storedName = copy => copy.document().sections?.find(scene => scene.id === "s1")?.name ?? "";

const LEAVES = [
  { name: "clicking into another beat", run: () => select(beatPos("r1", 2)) },
  { name: "Backspace", run: () => press("Backspace", "deleteContentBackward") },
  { name: "Enter", run: () => press("Enter", "insertParagraph") },
  { name: "Delete", run: deleteForward }
];

for (const leave of LEAVES) {
  test(`Writer: emptying a heading then ${leave.name} removes it as in standalone, in one undo step`, async t => {
    const script = (mode, undo) => {
      mode.empty("s1");
      assert.equal(heading("s1").textContent, "");
      leave.run();
      const done = view();
      undo();
      const undone = view();
      undo(true);
      return [done, undone, view()];
    };
    const expected = standalone(mode => script(mode, undoKey));
    assert.deepEqual(expected.states[0].doc.sections, []);
    assert.deepEqual(expected.states[1].doc.sections.map(scene => scene.name), ["Two"]);
    const f = await enter(t);
    const states = script(shared, redo => { undoKey(redo); });
    assert.deepEqual(states, expected.states);
    await agree(f);
    assert.deepEqual(f.notices(), expected.notices);
    land(f);
  });
}

test("Writer: Undo and Redo after naming an emptied heading put the caret where standalone does", async t => {
  const script = () => {
    const mode = sharedSession() ? shared : solo;
    mode.empty("s1");
    mode.type("s1", "X");
    const done = view();
    undoKey();
    const undone = view();
    undoKey(true);
    return [done, undone, view()];
  };
  const expected = standalone(script);
  assert.deepEqual(expected.states.map(state => [state.shown, state.caret]),
    [["X", ["heading", "s1", 1, 1]], ["Two", ["heading", "s1", 1, 1]], ["X", ["heading", "s1", 1, 1]]]);
  const f = await enter(t);
  assert.deepEqual(script(), expected.states);
  await agree(f);
  assert.deepEqual(f.notices(), expected.notices);
  land(f);
});

function paste(text) {
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { types: ["text/plain"], getData: type => type === "text/plain" ? text : "" } });
  root().dispatchEvent(event);
}

for (const text of ["New", "Two", "New\nA beat"]) {
  test("Writer: standalone paste into an emptied heading replaces the old name and survives leaving: " + JSON.stringify(text), () => {
    standalone(mode => {
      const before = shape(app());
      mode.empty("s1");
      paste(text);
      assert.equal(view().shown, text.split("\n")[0]);
      select(beatPos("r1", 2));
      assert.deepEqual(names(app()), [text.split("\n")[0]]);
      if (text.includes("\n")) assert.ok(app().rows.some(row => row.audioText === "A beat"));
      if (text !== "Two") {
        undoKey();
        assert.deepEqual(shape(app()), before);
      }
    });
  });
}

const RETYPED = [
  { name: "the same one-letter name", heading: "A", text: "A" },
  { name: "a name that starts with the old one-letter name", heading: "A", text: "AB" },
  { name: "the old name letter by letter", heading: "Two", text: "Two" },
  { name: "the same one-letter name by paste", heading: "A", text: "A", paste: true },
  { name: "the old name by paste", heading: "Two", text: "Two", paste: true }
];

for (const retyped of RETYPED) {
  test(`Writer: ${retyped.name} in an emptied heading ends the empty state at once, as typing does in standalone`, async t => {
    const source = { ...SOURCE, sections: [{ id: "s1", name: retyped.heading, firstSceneId: "r2" }] };
    const oneStep = retyped.text.length === 1;
    const script = (mode, pasted = false) => {
      select(beatPos("r3", 0), beatPos("r3", 5));
      assert.equal(keydown("b", { ctrlKey: true }), true);
      mode.empty("s1");
      if (pasted) paste(retyped.text);
      else mode.type("s1", retyped.text.slice(0, 1));
      const first = view();
      if (!pasted) mode.type("s1", retyped.text.slice(1));
      const typed = view();
      select(beatPos("r1", 2));
      const left = view();
      if (!oneStep) return { states: [typed, left] };
      undoKey();
      const undone = view();
      undoKey(true);
      return { states: [first, typed, left, undone, view()] };
    };
    const expected = standalone(mode => script(mode), source).states;
    const f = await enter(t, { source });
    const actual = script(shared, retyped.paste);
    assert.deepEqual(actual.states, expected.states);
    assert.equal(flow().heldEmptyHeadings().size, 0);
    await agree(f);
    if (retyped.paste && !oneStep) {
      undoKey();
      assert.deepEqual(names(app()), [retyped.heading]);
      assert.equal(view().shown, retyped.heading);
      undoKey(true);
      assert.deepEqual(view().doc, expected.states[1].doc);
      await agree(f);
    }
    land(f);
  });
}

test("Writer: an emptied heading stays while the caret is in it and takes a new name, as in standalone", async t => {
  const script = mode => { mode.empty("s1"); mode.type("s1", "New"); select(beatPos("r1", 0)); return [view()]; };
  const expected = standalone(script);
  assert.deepEqual(names(expected.states[0].doc), ["New"]);
  const f = await enter(t);
  shared.empty("s1");
  assert.deepEqual(names(app()), ["Two"]);
  assert.deepEqual(caret(), ["heading", "s1", 0, 0]);
  assert.equal(heading("s1").textContent, "");
  assert.deepEqual(script({ empty: () => {}, type: shared.type }), expected.states);
  await agree(f);
  land(f);
});

for (const redo of [false, true]) {
  test(`Writer: ${redo ? "Redo" : "Undo"} while a heading is emptied shows the live heading and leaving keeps it, as in standalone`, async t => {
    const script = mode => {
      select(headingPos("s1", 3));
      mode.type("s1", "X");
      mode.empty("s1");
      undoKey();
      if (redo) undoKey(true);
      const replayed = view();
      select(beatPos("r1", 2));
      return [replayed, view()];
    };
    const expected = standalone(script);
    assert.deepEqual(expected.states.map(state => state.shown), redo ? ["TwoX", "TwoX"] : ["Two", "Two"]);
    const f = await enter(t);
    assert.deepEqual(script(shared), expected.states);
    await agree(f);
    assert.deepEqual(f.notices(), expected.notices);
    land(f);
  });
}

test("Writer: closing Writer while a heading is emptied removes it on both copies, as in standalone", async t => {
  const script = (mode, writer) => { mode.empty("s1"); writer.closeWriter(); return [shape(app())]; };
  const expected = standalone(script);
  assert.deepEqual(expected.states[0].sections, []);
  const f = await enter(t);
  assert.deepEqual(script(shared, f.writer), expected.states);
  await agree(f);
  f.writer.openWriter();
  land(f);
});

test("Writer: leaving the shared session while a heading is emptied removes it for everyone, as closing Writer does", async t => {
  const expected = standalone((mode, writer) => { mode.empty("s1"); writer.closeWriter(); return [shape(app())]; });
  const f = await enter(t);
  shared.empty("s1");
  assert.deepEqual(leaveRunningSharedSession(), { ok: true });
  assert.equal(sharedSession(), false);
  assert.deepEqual(shape(app()), expected.states[0]);
  send(f.native, f.peer);
  assert.deepEqual(names(f.peer.document()), []);
  assert.equal(heading("s1"), null);
  closeLanded(f);
});

test("Writer: a stopped shared session with a heading emptied lands a copy without it", async t => {
  const expected = standalone((mode, writer) => { mode.empty("s1"); writer.closeWriter(); return [shape(app())]; });
  const f = await enter(t);
  shared.empty("s1");
  f.native.closeStopped();
  for (let wait = 0; wait < 50 && sharedSession(); wait++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(sharedSession(), false);
  assert.deepEqual(shape(app()), expected.states[0]);
  assert.equal(heading("s1"), null);
  closeLanded(f);
});

test("Writer: a co-writer's rename of an emptied heading shows at once and typing keeps it", async t => {
  const f = await enter(t);
  shared.empty("s1");
  rename(f.peer, "REMOTE");
  send(f.peer, f.native);
  await Promise.resolve();
  assert.equal(heading("s1").textContent, "REMOTE");
  assert.equal(flow().heldEmptyHeadings().size, 0);
  assert.deepEqual(caret(), ["heading", "s1", 6, 6]);
  shared.type("s1", "X");
  assert.deepEqual(names(app()), ["REMOTEX"]);
  await agree(f);
  select(beatPos("r1", 2));
  assert.deepEqual(names(app()), ["REMOTEX"]);
  land(f);
});

test("Writer: naming an emptied heading while a co-writer renames it keeps both names' letters", async t => {
  const f = await enter(t);
  shared.empty("s1");
  rename(f.peer, "REMOTE");
  shared.type("s1", "X");
  await agree(f);
  const [name] = names(app());
  assert.ok(name.includes("X") && name.includes("REMOTE"), name);
  land(f);
});

test("Writer: without edit permission emptying a heading writes nothing and the heading stays", async t => {
  const f = await enter(t, { edit: false });
  const bytes = f.native.encodeState(), before = shape(app());
  select(headingPos("s1", 0), headingPos("s1", 3));
  beforeinput("deleteContentBackward");
  press("Delete", "deleteContentForward");
  select(beatPos("r1", 2));
  assert.deepEqual(f.native.encodeState(), bytes);
  assert.deepEqual(shape(app()), before);
  assert.equal(heading("s1").textContent, "Two");
  land(f);
});

const AUTHOR = [
  { name: "clicks into another beat", run: () => select(beatPos("r1", 2)) },
  { name: "presses Backspace", run: () => press("Backspace", "deleteContentBackward") },
  { name: "presses Enter", run: () => press("Enter", "insertParagraph") },
  { name: "presses Delete", run: deleteForward },
  { name: "types a name", run: () => shared.type("s1", "X"), typed: true },
  { name: "presses Undo", run: () => undoKey() },
  { name: "closes Writer", run: f => f.writer.closeWriter(), reopen: true }
];

const PEER = [
  { name: "renames the heading", run: peer => rename(peer, "REMOTE"), resolves: "REMOTE" },
  { name: "removes the heading", run: peer => assert.equal(peer.commands.removeHeading("s1").kind, "written"), resolves: null },
  { name: "moves the heading", run: peer => assert.equal(peer.commands.moveHeading("s1", { kind: "beat", id: "r1" }).kind, "written"), resolves: "TwoQ" },
  { name: "types in the scene's first beat", run: peer => {
    const at = peer.commands.anchorText({ beat: "r2", cell: "narration" }, 0);
    assert.equal(at.kind, "anchored");
    assert.equal(peer.commands.typeText(at.range, "Z", {}).kind, "written");
  }, keeps: true }
];

for (const author of AUTHOR) {
  for (const peer of PEER) {
    for (const peerFirst of [true, false]) {
      test(`Writer: emptied heading, the author ${author.name} and a co-writer ${peer.name}, ${peerFirst ? "co-writer first" : "author first"}`, async t => {
        const f = await enter(t);
        select(headingPos("s1", 3));
        shared.type("s1", "Q");
        await agree(f);
        shared.empty("s1");
        peer.run(f.peer);
        if (peerFirst) {
          send(f.peer, f.native);
          await Promise.resolve();
          if (peer.keeps) {
            assert.equal(heading("s1").textContent, "");
            assert.equal(flow().heldEmptyHeadings().has("s1"), true);
          } else {
            assert.equal(heading("s1")?.textContent ?? null, peer.resolves);
            assert.equal(flow().heldEmptyHeadings().size, 0);
          }
        }
        author.run(f);
        if (!author.reopen) keydown("End");
        await agree(f);
        const text = app().rows.map(row => row.audioText).join("|");
        assert.ok(text.includes(peer.keeps ? "ZBeta two." : "Beta two.") && text.includes("Alpha") && text.includes("Gamma three."), text);
        const [name] = names(app());
        if (name !== undefined && peer.resolves === "REMOTE") assert.ok(name.includes("REMOTE"), name);
        if (name !== undefined && author.typed && peer.resolves !== null) assert.ok(name.includes("X"), name);
        if (author.reopen) f.writer.openWriter();
        assert.equal(flow().heldEmptyHeadings().size, 0);
        land(f);
      });
    }
  }
}
