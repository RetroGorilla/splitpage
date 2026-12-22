import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { trackGlobalListeners } from "./_global-listener-inventory.mjs";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { createSessionCapabilities } from "../application/session/capabilities.ts";
import { VIEWER_READ_ONLY } from "../application/collaboration/state.ts";
import { beatPos } from "../core/flow/flow.ts";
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
