import { legacyNativeState } from "./_legacy-native-state.mjs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { trackGlobalListeners } from "./_global-listener-inventory.mjs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { menuItem } from "./_row-menu.mjs";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { createSessionCapabilities } from "../application/session/capabilities.ts";
import { SHARED_ADMISSION_ANNOUNCED } from "../application/session/shared-session.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { sanitizeHtml } from "../bootstrap/richtext.ts";
import { createNativeEditorFind } from "../bootstrap/wiring/native-shared-find.ts";
import { beatPos } from "../core/flow/flow.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { appActions } from "../bootstrap/wiring/ports/actions.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { setBeatFilmed } from "../bootstrap/wiring/beat-status.ts";
import { promptForTarget, promptForWpm } from "../bootstrap/wiring/title-chrome.ts";
import { setTargetLength } from "../features/rundown/target.ts";
import { selectBeats } from "../features/clipboard/beat-select.ts";
import { openProductionPanel } from "../features/tags/panels.ts";
import { setBeatLength } from "../features/rows/read-time.ts";
import { undoOwner } from "../bootstrap/wiring/undo.ts";
import { sharedRecordCommands } from "../bootstrap/wiring/ports/shared-commands.ts";
import { sharedCommandRefusalNotice } from "../bootstrap/wiring/ports/shared-command-notices.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { enterSharedSession, forceLeaveSharedSession, leaveRunningSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { currentWhoList } from "../bootstrap/wiring/who-list.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { BEATS_MIME, buildBeatPayload, parseBeatPayload } from "../features/clipboard/beat-clip.ts";
import { nativeEntrySwitchFixture as entrySwitchFixture } from "../../tests/bootstrap/native-entry-switch-support.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
const listenerInventory = trackGlobalListeners();
await bootApp();
after(closeApp);

const warning = ["This is not available in a shared session yet.", "warn"];
const stale = ["The editor lost your place. Click where you want to edit and try again.", "warn"];
const pending = ["An edit is still in progress. Finish it before trying again.", "warn"];
const source = [
  { id: "r1", audioText: "abcdef", visualText: "Wide", paragraphStart: true },
  { id: "r2", audioText: "Other", visualText: "Scene" },
  { id: "r3", audioText: "Third", visualText: "Final" }
];
const orders = ["forward", "reverse"];
const app = () => currentDocument();
const audio = doc => doc.rows.map(row => row.audioText);
const cells = doc => doc.rows.map(({ id, audioText, visualText }) => [id, audioText, visualText]);
const text = node => node.textContent.replace(/\u200b/g, "");
const flush = () => window.dispatchEvent(new window.Event("pagehide"));

function written(result) {
  assert.equal(result.kind, "written");
  return result;
}

function openCopy(t, state, actor = "Peer") {
  const copy = openNativeSession({ kind: "state", state }, { actor, sanitize: sanitizeHtml });
  t.after(copy.close);
  return copy;
}

function send(from, to) {
  assert.equal(applyNativePeerUpdate(to, from.encodeState()), true);
}

function delivery(to, order, ...updates) {
  const packet = order === "reverse" ? updates.toReversed() : order === "duplicate" ? updates.flatMap(update => [update, update]) : updates;
  for (const update of packet) assert.equal(applyNativePeerUpdate(to, update), true);
}

function packets(peer, run) {
  const updates = [];
  const capture = update => updates.push(update);
  peer.ydoc.on("update", capture);
  try { run(); } finally { peer.ydoc.off("update", capture); }
  return updates;
}

function edit(peer, beat, from, to, value, cell = "narration") {
  const at = peer.commands.anchorText({ beat, cell }, from, to);
  assert.equal(at.kind, "anchored");
  return written(value === null ? peer.commands.deleteText(at.range) : peer.commands.typeText(at.range, value, {}));
}

function key(target, name, modifiers = {}) {
  const event = new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...modifiers });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function input(target, inputType, data = null) {
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
  const selection = document.getSelection();
  if (selection.rangeCount) {
    const range = selection.getRangeAt(0).cloneRange();
    Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  }
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function compose(target, stage, data = "") {
  const event = new window.CompositionEvent("composition" + stage, { bubbles: true, cancelable: true, data });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function composePreview(target, value) {
  compose(target, "update", value);
  const selection = document.getSelection(), range = selection.getRangeAt(0);
  range.deleteContents();
  const node = document.createTextNode(value);
  range.insertNode(node);
  selection.setBaseAndExtent(node, value.length, node, value.length);
  target.dispatchEvent(new window.InputEvent("input", {
    bubbles: true, inputType: "insertCompositionText", data: value, isComposing: true
  }));
}

function selectionSnapshot(node) {
  const { anchorNode, anchorOffset, focusNode, focusOffset } = document.getSelection();
  return [node.innerHTML, document.activeElement, anchorNode, anchorOffset, focusNode, focusOffset];
}

async function enter(t, { rows = source, people = [], sections = [], comments = [], brollShots = [], wordsPerMinute, targetSeconds, view = "Split", renderNotices = false, legacy = false } = {}) {
  const fixture = entrySwitchFixture();
  const doc = migrateRows({ schema: 2, title: "Shared callers", paragraphsDecided: true, people, sections, comments, brollShots, wordsPerMinute, targetSeconds, rows });
  adoptReplacement(doc);
  const toastHost = document.getElementById("toast-host");
  if (renderNotices) toastHost.replaceChildren();
  const show = renderNotices ? t.mock.method(notices, "show") : t.mock.method(notices, "show", () => {});
  const showAction = t.mock.method(notices, "showAction");
  let editRefused = false;
  const ports = { ...fixture.ports, common: { ...fixture.ports.common,
    edit: () => editRefused ? { allowed: false, reason: "Editing is paused." } : fixture.ports.common.edit()
  }, commandRefused: sharedCommandRefusalNotice(notices) };
  const writer = writerControls();
  let native, commandSession;
  const root = () => document.getElementById("writer-doc");
  const cell = (id = "r1", field = "audioText") => document.querySelector(view === "Split"
    ? `#rows .cell-editable[data-id="${id}"][data-field="${field}"]`
    : field === "audioText" ? `#writer-doc .wr-beat[data-id="${id}"]` : `#writer .wr-flow-visual-text[data-id="${id}"]`);
  const place = (id, from, to = from, field = "audioText") => {
    const host = cell(id, field), target = view === "Writer" && field === "audioText" ? root() : host;
    assert.ok(host, id + "/" + field);
    target.focus();
    setCellSelection(host, from, to);
    document.dispatchEvent(new window.Event("selectionchange"));
    return target;
  };
  const baseline = listenerInventory();
  assert.deepEqual(await enterSharedSession(ports, (script, failed) => {
    const opened = openNativeEditor(ports, script, failed, legacy ? legacyNativeState(script) : undefined);
    native = opened.native;
    return { ...opened.backend, bind: session => {
      commandSession = session;
      opened.backend.bind(session);
    } };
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
  const peer = openCopy(t, native.encodeState());
  if (view === "Writer") writer.openWriter();
  const readNotices = () => {
    const calls = show.mock.calls.map(call => call.arguments);
    if (renderNotices) {
      const warnings = [...toastHost.querySelectorAll(".toast.warn")].map(toast => toast.firstChild.textContent);
      assert.deepEqual(warnings, calls.filter(([, level]) => level === "warn").map(([message]) => message));
    }
    return calls;
  };
  const actions = () => showAction.mock.calls.map(call => call.arguments.slice(0, 3));
  const runAction = index => { showAction.mock.calls[index].arguments[3](); };
  return { native, peer, cell, place, root, writer, baseline, errors: fixture.errors, notices: readNotices, actions, runAction,
    beforeCommand: listener => commandSession.beforeCommand(listener), hold: () => commandSession.hold("test-held"),
    refuseEdit: () => { editRefused = true; return () => { editRefused = false; }; } };
}

function agree(f, expected) {
  send(f.native, f.peer);
  assert.deepEqual(audio(app()), expected);
  assert.deepEqual(f.native.document(), app());
  assert.deepEqual(f.peer.document(), app());
}

function caret(f, id, from, to = from, field = "audioText") {
  assert.deepEqual(cellSelection(f.cell(id, field)), { from, to });
  assert.equal(document.activeElement, f.cell(id, field).closest("#writer-doc") ?? f.cell(id, field));
}

function history(target, redo = false) {
  assert.equal(key(target, "z", { ctrlKey: true, shiftKey: redo }), true);
}

function land(f, expected) {
  const sharedId = app().docId;
  assert.deepEqual(leaveRunningSharedSession(), { ok: true });
  assert.notEqual(app().docId, sharedId);
  assert.deepEqual(audio(app()), expected);
  assert.equal(sharedSession(), false);
  assert.equal(f.native.isClosingOrClosed(), true);
}

for (const order of orders) {
  test(`Split: Alt+Enter includes an unpainted peer character inside cXd, ${order}`, async t => {
    const f = await enter(t);
    assert.equal(input(f.place("r1", 3), "insertText", "X"), true);
    assert.equal(text(f.cell()), "abcXdef");
    f.place("r1", 2, 5);
    delivery(f.native, order, ...packets(f.peer, () => {
      edit(f.peer, "r1", 3, 3, "Z");
      edit(f.peer, "r3", 5, 5, "!");
    }));
    await Promise.resolve();
    assert.deepEqual(audio(app()), ["abcdef", "Other", "Third"]);
    assert.equal(text(f.cell()), "abcXdef");
    assert.deepEqual(audio(f.native.document()), ["abcZdef", "Other", "Third!"]);
    assert.equal(key(f.cell(), "Enter", { altKey: true }), true);
    agree(f, ["ab", "ef", "Other", "Third!"]);
    const id = app().rows[1].id;
    assert.deepEqual(cells(app()), [["r1", "ab", "Wide"], [id, "ef", ""], ["r2", "Other", "Scene"], ["r3", "Third!", "Final"]]);
    caret(f, id, 0);
    const late = openCopy(t, f.native.encodeState(), "Reader");
    assert.deepEqual(late.document(), app());
    history(f.cell(id));
    agree(f, ["abcZXdef", "Other", "Third!"]);
    assert.deepEqual(f.notices(), []);
  });
}

const boundaryRows = [
  { id: "r1", audioText: "abcdef", visualText: "Wide", status: "todo" },
  { id: "r2", audioText: "Other", visualText: "", status: "todo" },
  { id: "r3", audioText: "Third", visualText: "", status: "todo" }
];
const boundarySections = [{ id: "s1", name: "Scene", firstSceneId: "r3" }];
const boundaries = [
  { name: "first selected character", erase: [[2, 3]], peer: "abZdef", cut: ["ab", "efX"] },
  { name: "last selected character", erase: [[4, 5]], peer: "abcZef", cut: ["ab", "efX"] },
  { name: "all selected characters", erase: [[2, 3], [3, 4]], peer: "abZef", cut: ["ab", "efX"] },
  { name: "character before selection", erase: [[1, 2]], peer: "acZdef", cut: ["a", "efX"] },
  { name: "character after selection", erase: [[5, 6]], peer: "abcZdf", cut: ["ab", "fX"] }
];
const insertion = { name: "insertion inside cXd", erase: [], peer: "abcZdef", cut: ["ab", "ef"] };

for (const order of ["local-first", "remote-first"]) for (const boundary of [insertion, ...boundaries]) {
  for (const caller of boundary === insertion ? ["Alt+Enter"] : ["Alt+Enter", "Ctrl+Enter"]) {
    test(`Split boundary mapping: ${caller}, ${boundary.name}, ${order}`, async t => {
      const f = await enter(t, { rows: boundaryRows, sections: boundarySections, wordsPerMinute: 150, targetSeconds: null });
      const shape = doc => ({
        ...doc,
        rows: doc.rows.map(row => {
          const fields = { status: "todo", imageRef: null, ...row };
          delete fields.updatedAt;
          delete fields.updatedBy;
          return fields;
        })
      });
      const initial = structuredClone(app());
      const original = shape(initial);
      assert.equal(original.wordsPerMinute, 150);
      assert.equal(original.targetSeconds ?? null, null);
      assert.deepEqual(original.sections, boundarySections);
      const expected = (audioText, inserted = []) => ({
        ...original, rows: [{ ...original.rows[0], audioText }, ...inserted, ...original.rows.slice(1)]
      });
      const agreeAtStep = doc => {
        if (order === "local-first") {
          send(f.native, f.peer);
          send(f.peer, f.native);
        } else {
          send(f.peer, f.native);
          send(f.native, f.peer);
        }
        assert.deepEqual(shape(app()), doc);
        assert.deepEqual(app().rows.slice(-2), initial.rows.slice(-2));
        assert.deepEqual(f.errors, []);
        assert.deepEqual(f.native.document(), app());
        assert.deepEqual(f.peer.document(), app());
        const reader = openNativeSession({ kind: "state", state: f.native.encodeState() }, { actor: "Reader", sanitize: sanitizeHtml });
        try { assert.deepEqual(reader.document(), app()); } finally { reader.close(); }
      };
      const inside = boundary === insertion;
      assert.equal(input(f.place("r1", inside ? 3 : 6), "insertText", "X"), true);
      f.place("r1", 2, inside ? 5 : 4);
      edit(f.peer, "r1", 3, 3, "Z");
      for (const [from, to] of boundary.erase) edit(f.peer, "r1", from, to, null);
      const remote = expected(boundary.peer);
      assert.deepEqual(shape(f.peer.document()), remote);
      send(f.peer, f.native);
      await Promise.resolve();
      assert.deepEqual(shape(f.native.document()), remote);
      assert.deepEqual(shape(app()), original);
      assert.equal(text(f.cell()), inside ? "abcXdef" : "abcdefX");
      const blank = caller === "Ctrl+Enter";
      assert.equal(key(f.cell(), "Enter", blank ? { ctrlKey: true } : { altKey: true }), true);
      const id = app().rows[1].id;
      assert.match(id, new RegExp("^r" + f.native.ydoc.clientID.toString(36) + "-[0-9a-z]+$"));
      assert.ok(original.rows.every(row => row.id !== id));
      const typed = expected(inside ? "abcZXdef" : boundary.peer + "X");
      const [first, second] = blank ? [boundary.peer + "X", ""] : boundary.cut;
      const newRow = migrateRows({ rows: [{ id, audioText: second }] }).rows[0];
      const split = shape(expected(first, [newRow]));
      agreeAtStep(split);
      history(f.cell("r3"));
      agreeAtStep(typed);
      history(f.cell("r3"));
      agreeAtStep(remote);
      assert.deepEqual(f.native.commands.undo(), { kind: "unchanged" });
      agreeAtStep(remote);
      history(f.cell("r3"), true);
      agreeAtStep(typed);
      history(f.cell("r3"), true);
      agreeAtStep(split);
      assert.deepEqual(f.notices(), []);
      const sharedDocument = structuredClone(f.native.document());
      land(f, audio(split));
      assert.deepEqual(app(), migrateRows({ ...sharedDocument, docId: app().docId }));
      assert.deepEqual(listenerInventory(), f.baseline);
    });
  }
}

for (const field of ["audioText", "visualText"]) for (const order of orders) {
  test(`Split ${field}: synthetic composing keys preserve paint and selection, ${order}`, async t => {
    const f = await enter(t);
    delivery(f.native, order, ...packets(f.peer, () => {
      edit(f.peer, "r2", 0, 0, "P");
      edit(f.peer, "r2", 1, 1, "Q");
    }));
    await Promise.resolve();
    const node = f.place("r1", 3, 3, field);
    assert.equal(compose(node, "start"), false);
    composePreview(node, "X");
    const before = selectionSnapshot(node), bytes = f.native.encodeState();
    const reached = t.mock.fn();
    node.addEventListener("keydown", reached);
    for (const name of ["Enter", "Backspace", "Escape", "ArrowLeft"]) {
      for (const signal of [{ isComposing: true }, { keyCode: 229 }]) {
        assert.equal(key(node, name, signal), name === "Enter", name);
        assert.deepEqual(selectionSnapshot(node), before, name);
        assert.deepEqual(f.native.encodeState(), bytes, name);
        assert.deepEqual(cells(app()), [["r1", "abcdef", "Wide"], ["r2", "PQOther", "Scene"], ["r3", "Third", "Final"]]);
      }
    }
    assert.equal(reached.mock.callCount(), 0);
    assert.deepEqual(f.notices(), []);
    compose(node, "end", "X");
    agree(f, [field === "audioText" ? "abcXdef" : "abcdef", "PQOther", "Third"]);
    assert.equal(app().rows[0].visualText, field === "visualText" ? "WidXe" : "Wide");
    assert.deepEqual(f.notices(), []);
  });

  test(`Split ${field}: 229 bypasses keydown before paragraph and line-break refusals, ${order}`, async t => {
    const f = await enter(t);
    delivery(f.native, order, ...packets(f.peer, () => {
      edit(f.peer, "r2", 0, 0, "P");
      edit(f.peer, "r2", 1, 1, "Q");
    }));
    await Promise.resolve();
    const node = f.place("r1", 3, 3, field), before = selectionSnapshot(node), bytes = f.native.encodeState();
    const reached = t.mock.fn();
    node.addEventListener("keydown", reached);
    let refusals = 0;
    for (const name of ["Enter", "Backspace", "Escape", "ArrowLeft"]) {
      for (const type of ["insertParagraph", "insertLineBreak"]) {
        assert.equal(key(node, name, { keyCode: 229 }), false, name);
        assert.deepEqual(f.notices(), Array(refusals).fill(warning));
        assert.deepEqual(selectionSnapshot(node), before);
        assert.deepEqual(f.native.encodeState(), bytes);
        assert.equal(input(node, type), true, type);
        assert.deepEqual(f.notices(), Array(++refusals).fill(warning));
        assert.deepEqual(selectionSnapshot(node), before);
        assert.deepEqual(f.native.encodeState(), bytes);
        agree(f, ["abcdef", "PQOther", "Third"]);
      }
    }
    assert.equal(reached.mock.callCount(), 0);
  });
}

test("Writer: composing over bc removes an unpainted peer insertion and undo restores it", async t => {
  const f = await enter(t, { view: "Writer", rows: [{ id: "r1", audioText: "abcd" }, { id: "r2", audioText: "ef" }] });
  const root = f.place("r1", 1, 3);
  assert.equal(compose(root, "start"), false);
  composePreview(root, "β");
  assert.equal(text(f.cell()), "aβd");
  edit(f.peer, "r1", 2, 2, "X");
  send(f.peer, f.native);
  await Promise.resolve();
  assert.deepEqual(audio(f.native.document()), ["abXcd", "ef"]);
  assert.deepEqual(audio(f.peer.document()), ["abXcd", "ef"]);
  assert.deepEqual(audio(app()), ["abcd", "ef"]);
  assert.equal(text(f.cell()), "aβd");
  compose(root, "end", "β");
  agree(f, ["aβd", "ef"]);
  assert.equal(text(f.cell()), "aβd");
  caret(f, "r1", 2);
  history(root);
  agree(f, ["abXcd", "ef"]);
  assert.equal(text(f.cell()), "abXcd");
  caret(f, "r1", 1, 4);
  assert.deepEqual(f.notices(), []);
});

for (const order of ["forward", "duplicate"]) {
  test(`Writer: replacement in repeated text follows a held peer suffix, ${order}`, async t => {
    for (const composing of [false, true]) {
      await t.test(composing ? "composition" : "typing", async sub => {
        const f = await enter(sub, { view: "Writer", rows: [{ id: "r1", audioText: "the the" }, { id: "r2", audioText: "end" }] });
        const root = f.place("r1", 4, 7);
        if (composing) {
          assert.equal(compose(root, "start"), false);
          composePreview(root, "a");
        } else assert.equal(input(root, "insertText", "a"), true);
        assert.equal(text(f.cell()), "the a");
        edit(f.peer, "r1", 7, 7, "n");
        delivery(f.native, order, f.peer.encodeState());
        await Promise.resolve();
        if (composing) compose(root, "end", "a");
        else flush();
        agree(f, ["the an", "end"]);
        caret(f, "r1", 5);
        history(root);
        agree(f, ["the then", "end"]);
        caret(f, "r1", 4, 7);
        history(root, true);
        agree(f, ["the an", "end"]);
        caret(f, "r1", 5);
        assert.deepEqual(f.notices(), []);
        land(f, ["the an", "end"]);
      });
    }
  });
}

test("Split: a peer cannot invoke recovery for a removed beat during or after sharing", async t => {
  const f = await enter(t);
  const check = () => {
    assert.notEqual(appActions.invoke("recovery", "command-menu").kind, "ran");
    assert.equal(document.getElementById("shared-recovery-panel"), null);
  };
  check();
  written(f.peer.commands.removeRows(["r2"]));
  send(f.peer, f.native);
  await Promise.resolve();
  agree(f, ["abcdef", "Third"]);
  assert.equal(f.cell("r2"), null);
  check();
  written(f.peer.commands.undo());
  send(f.peer, f.native);
  await Promise.resolve();
  agree(f, ["abcdef", "Other", "Third"]);
  assert.equal(text(f.cell("r2")), "Other");
  land(f, ["abcdef", "Other", "Third"]);
  check();
});

function pasteHtml(node, html, plain) {
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    types: ["text/plain", "text/html"], getData: type => type === "text/html" ? html : type === "text/plain" ? plain : ""
  } });
  node.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
}

for (const [view, field] of [["Split", "audioText"], ["Split", "visualText"], ["Writer", "visualText"]]) {
  test(view + ": pasted tag words follow the Production item without changing a sound cue in " + field, async t => {
    const f = await enter(t, { view });
    if (view === "Writer") f.writer.writerFlowControl().openVisual("r1");
    const node = f.place("r1", 1, 3, field);
    const tag = (cat, name, words) => '<span class="tag-anchor" data-tag-cat="' + cat + '" data-tag-name="' + name + '" contenteditable="false">' + words + '</span>';
    const html = tag("prop", "blue mug", "cup") + " " + tag("sound", "rain", "drizzle");
    pasteHtml(node, html, "cup drizzle");
    const before = source[0][field];
    const expected = before.slice(0, 1) + html.replace(">cup<", ">blue mug<") + before.slice(3);
    assert.equal(app().rows[0][field], expected);
    const words = [field === "audioText" ? expected : "abcdef", "Other", "Third"];
    agree(f, words);
    assert.deepEqual(app().productionTags.map(tag => tag.name).sort(), ["blue mug", "rain"]);
    caret(f, "r1", 17, 17, field);
    history(document.activeElement);
    agree(f, ["abcdef", "Other", "Third"]);
    assert.equal(app().rows[0][field], before);
    caret(f, "r1", 1, 3, field);
    history(document.activeElement, true);
    agree(f, words);
    assert.equal(app().rows[0][field], expected);
    caret(f, "r1", 17, 17, field);
    assert.deepEqual(f.notices(), []);
  });

  test(view + ": a pasted Location holding a Cast tag reads both items' names in " + field, async t => {
    const f = await enter(t, { view });
    if (view === "Writer") f.writer.writerFlowControl().openVisual("r1");
    const tag = (cat, name, words) => '<span class="tag-anchor" data-tag-cat="' + cat + '" data-tag-name="' + name + '" contenteditable="false">' + words + '</span>';
    const place = (person, rest) => tag("location", "Maya's kitchen", tag("cast", "Maya", person) + rest);
    pasteHtml(f.place("r1", 1, 3, field), place("she", "'s place"), "she's place");
    const before = source[0][field];
    const expected = before.slice(0, 1) + place("Maya", "'s kitchen") + before.slice(3);
    assert.equal(app().rows[0][field], expected);
    agree(f, [field === "audioText" ? expected : "abcdef", "Other", "Third"]);
    assert.deepEqual(app().productionTags.map(tag => tag.name).sort(), ["Maya", "Maya's kitchen"]);
    assert.deepEqual(f.notices(), []);
  });

  for (const [label, html, plain, at, to, content, end] of [
    ["heading", "<h2>Scene</h2>", "Scene", 1, 3, "<br>Scene<br>", 7],
    ["list", "<ul><li>a</li><li>b</li></ul>", "a\nb", 0, 0, "\u2022 a<br>\u2022 b<br>", 7],
    ["table", "<table><tr><td>A</td><td>B</td></tr></table>", "A\tB", 4, 4, field === "audioText" ? "<br>A\tB<br>" : "<br>A\tB", 8]
  ]) test(view + ": pasted " + label + " gets its own line in " + field, async t => {
    const f = await enter(t, { view });
    if (view === "Writer") f.writer.writerFlowControl().openVisual("r1");
    const before = source[0][field];
    const expected = before.slice(0, at) + content + before.slice(to);
    const words = [field === "audioText" ? expected : "abcdef", "Other", "Third"];
    pasteHtml(f.place("r1", at, to, field), html, plain);
    assert.equal(app().rows[0][field], expected);
    agree(f, words);
    caret(f, "r1", end, end, field);
    history(document.activeElement);
    agree(f, ["abcdef", "Other", "Third"]);
    assert.equal(app().rows[0][field], before);
    caret(f, "r1", at, to, field);
    history(document.activeElement, true);
    agree(f, words);
    assert.equal(app().rows[0][field], expected);
    caret(f, "r1", end, end, field);
    assert.deepEqual(f.notices(), []);
  });
}

test("Split: a heading pasted across joined words gets its own line with the caret before the trailing break", async t => {
  const f = await enter(t);
  written(f.peer.commands.joinRow("r2", "r1", " "));
  send(f.peer, f.native);
  await Promise.resolve();
  pasteHtml(f.place("r1", 5, 8), "<h2>Scene</h2>", "Scene");
  agree(f, ["abcde<br>Scene<br>ther", "Third"]);
  caret(f, "r1", 11);
  history(document.activeElement);
  agree(f, ["abcdef Other", "Third"]);
  caret(f, "r1", 5, 8);
  history(document.activeElement, true);
  agree(f, ["abcde<br>Scene<br>ther", "Third"]);
  caret(f, "r1", 11);
  assert.deepEqual(f.notices(), []);
});

function pasteClippedBeats(target, payload, htmlOnly = false) {
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  const parts = new Map([["text/plain", payload.text], ["text/html", payload.html]]);
  if (!htmlOnly) parts.set(BEATS_MIME, payload.json);
  Object.defineProperty(event, "clipboardData", { value: { types: Array.from(parts.keys()), getData: type => parts.get(type) || "" } });
  target.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
}

for (const mode of ["beats", "flow"]) test("Writer: whole beat paste copies threads, owner, Production items and B-roll in one step via " + mode, async t => {
  const f = await enter(t, { view: "Writer" });
  const payload = buildBeatPayload(app(), ["r3"], {});
  const raw = JSON.parse(payload.json);
  raw.rows[0].audioText = '<span class="cmt-anchor" data-cmt="c1">Third</span>';
  raw.comments = [{ id: "c1", anchorId: "c1", body: "Check", rowId: "r3", field: "audioText", author: "Pat",
    replies: [{ id: "rp1", body: "Ready", author: "Chris" }] }];
  raw.rows[0].visualText = '<span class="broll-key" data-broll-id="bsA" contenteditable="false">B-roll:</span> gulls';
  raw.people = [{ id: "person", name: "Pat" }];
  raw.productionTags = [{ id: "t_mug", cat: "prop", name: "Mug", owner: "person", notes: "On shelf", status: "have" }];
  raw.brollShots = [{ id: "bsA", name: "gulls", origin: "script", notes: "Dusk", owner: "person", props: [{ id: "t_mug", name: "Mug" }] }];
  const target = f.place("r2", 0);
  if (mode === "flow") {
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    const wire = { format: "splitpage-flow", version: 1, text: "Third", beats: raw, wholeIds: ["r3"], headers: [] };
    const mime = "application/x-splitpage-flow";
    Object.defineProperty(event, "clipboardData", { value: {
      types: [mime, "text/plain"], getData: type => type === mime ? JSON.stringify(wire) : type === "text/plain" ? wire.text : ""
    } });
    target.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  } else pasteClippedBeats(target, { ...payload, json: JSON.stringify(raw) });
  const pasted = structuredClone(app());
  assert.equal(pasted.rows.length, 4);
  const comment = pasted.comments[0], shot = pasted.brollShots[0], tag = pasted.productionTags[0];
  const expected = ["abcdef", '<span class="cmt-anchor" data-cmt="' + comment.id + '">Third</span>', "Other", "Third"];
  agree(f, expected);
  assert.notEqual(comment.id, "c1");
  assert.equal(comment.rowId, pasted.rows[1].id);
  assert.equal(comment.replies[0].body, "Ready");
  assert.equal(pasted.rows[1].visualText, raw.rows[0].visualText.replace("bsA", shot.id));
  assert.equal(shot.notes, "Dusk");
  assert.equal(shot.owner, pasted.people[0].id);
  assert.equal(tag.owner, shot.owner);
  assert.equal(tag.notes, "On shelf");
  assert.deepEqual(shot.props, [{ id: tag.id, name: "Mug" }]);
  assert.deepEqual(openCopy(t, f.native.encodeState(), "Reader").document(), pasted);
  history(f.root());
  agree(f, ["abcdef", "Other", "Third"]);
  assert.equal(app().comments.length + app().people.length + app().brollShots.length, 0);
  assert.equal(app().productionTags[0].id, tag.id);
  history(f.root(), true);
  agree(f, expected);
  assert.deepEqual(app(), pasted);
  pasteClippedBeats(f.place("r2", 0), { ...payload, json: JSON.stringify(raw) });
  assert.equal(app().rows.length, 5);
  assert.equal(app().brollShots.length, 2);
  assert.equal(app().comments.length, 2);
  assert.deepEqual(app().people, pasted.people);
  assert.deepEqual(app().productionTags, pasted.productionTags);
  assert.deepEqual(app().brollShots[1].props, shot.props);
  assert.notEqual(app().comments[1].id, comment.id);
  assert.equal(app().rows[2].id, app().comments[1].rowId);
  agree(f, ["abcdef", expected[1], expected[1].replace(comment.id, app().comments[1].id), "Other", "Third"]);
  assert.deepEqual(f.notices(), []);
});

test("Writer: whole beat paste after Split Cut moves the live thread once", async t => {
  const words = '<span class="cmt-anchor" data-cmt="c1">Other</span>';
  const f = await enter(t, { rows: [source[0], { ...source[1], audioText: words }, source[2]],
    comments: [{ id: "c1", anchorId: "c1", body: "Note", rowId: "r2", field: "audioText", author: "Pat" }] });
  const clipboard = captureCopy(t);
  document.activeElement?.blur();
  selectBeats("r2");
  cutBeats(f, "keyboard");
  agree(f, ["abcdef", "Third"]);
  written(f.peer.commands.createReply("c1", { body: "After cut", author: "Chris", createdAt: "2026-12-02T00:00:00.000Z" }));
  send(f.peer, f.native);
  await Promise.resolve();
  const payload = { json: clipboard.get(BEATS_MIME), text: clipboard.get("text/plain"), html: clipboard.get("text/html") };
  f.writer.openWriter();
  const paste = () => {
    f.root().focus();
    setCellSelection(f.root().querySelector('.wr-beat[data-id="r3"]'), 0, 0);
    document.dispatchEvent(new window.Event("selectionchange"));
    pasteClippedBeats(f.root(), payload);
  };
  paste();
  agree(f, ["abcdef", words, "Third"]);
  assert.notEqual(app().rows[1].id, "r2");
  assert.equal(app().comments[0].rowId, app().rows[1].id);
  assert.equal(app().comments[0].replies[0].body, "After cut");
  paste();
  assert.equal(app().comments.length, 2);
  const second = app().comments[1];
  assert.notEqual(second.id, "c1");
  assert.equal(second.rowId, app().rows[2].id);
  agree(f, ["abcdef", words, words.replace("c1", second.id), "Third"]);
  history(f.root());
  agree(f, ["abcdef", words, "Third"]);
  history(f.root());
  agree(f, ["abcdef", "Third"]);
});

for (const route of ["Audio", "Visual", "selection", "HTML"]) test("Split: whole beat paste after " + route + " copies both columns in one step", async t => {
  const f = await enter(t);
  const before = structuredClone(app());
  const payload = buildBeatPayload(app(), ["r2", "r3"], {});
  if (route === "selection") {
    document.activeElement?.blur();
    selectBeats("r1");
    pasteClippedBeats(document.body, payload);
  } else {
    pasteClippedBeats(f.place("r1", 1, 2, route === "Visual" ? "visualText" : "audioText"), payload, route === "HTML");
  }
  agree(f, ["abcdef", "Other", "Third", "Other", "Third"]);
  const pasted = structuredClone(app());
  assert.deepEqual(pasted.rows.map(r => r.visualText), ["Wide", "Scene", "Final", "Scene", "Final"]);
  assert.equal(new Set(pasted.rows.map(r => r.id)).size, 5);
  assert.deepEqual(selectedIds(), pasted.rows.slice(1, 3).map(r => r.id));
  assert.deepEqual(f.notices(), []);
  assert.deepEqual(f.actions(), [["2 beats pasted.", "ok", "Undo"]]);
  history(document.body);
  agree(f, ["abcdef", "Other", "Third"]);
  assert.deepEqual(app(), before);
  history(document.body, true);
  agree(f, ["abcdef", "Other", "Third", "Other", "Third"]);
  assert.deepEqual(app(), pasted);
});

for (const field of ["audioText", "visualText"]) for (const backward of [false, true]) {
  test("Split: whole beat paste restores " + field + (backward ? " backward" : " forward") + " selection on Undo", async t => {
    const f = await enter(t);
    const cell = f.place("r1", 1, 3, field);
    const [anchor, head] = backward ? [3, 1] : [1, 3];
    document.getSelection().setBaseAndExtent(cell.firstChild, anchor, cell.firstChild, head);
    pasteClippedBeats(cell, buildBeatPayload(app(), ["r2"], {}));
    agree(f, ["abcdef", "Other", "Other", "Third"]);
    const inserted = app().rows[1].id;
    history(document.body);
    agree(f, ["abcdef", "Other", "Third"]);
    caret(f, "r1", 1, 3, field);
    const selection = document.getSelection();
    assert.deepEqual([selection.anchorOffset, selection.focusOffset], [anchor, head]);
    history(document.activeElement, true);
    agree(f, ["abcdef", "Other", "Other", "Third"]);
    caret(f, inserted, 0);
  });
}

test("Split: whole beat paste replaces an empty destination and preserves the scene on Undo", async t => {
  const f = await enter(t, { rows: [source[0], { id: "r2", audioText: "", visualText: "" }, source[2]],
    sections: [{ id: "s1", name: "Here", firstSceneId: "r2" }] });
  const before = structuredClone(app());
  pasteClippedBeats(f.place("r2", 0), buildBeatPayload(app(), ["r3"], {}));
  agree(f, ["abcdef", "Third", "Third"]);
  assert.equal(app().sections[0].firstSceneId, app().rows[1].id);
  assert.notEqual(app().rows[1].id, "r2");
  history(document.body);
  agree(f, ["abcdef", "", "Third"]);
  assert.deepEqual(app(), before);
});

test("Split: whole beat paste after Cut uses a new record and both steps undo independently", async t => {
  const f = await enter(t);
  const before = structuredClone(app());
  const clipboard = captureCopy(t);
  document.activeElement?.blur();
  selectBeats("r2");
  cutBeats(f, "keyboard");
  agree(f, ["abcdef", "Third"]);
  pasteClippedBeats(f.place("r3", 0), { json: clipboard.get(BEATS_MIME), text: clipboard.get("text/plain"), html: clipboard.get("text/html") });
  agree(f, ["abcdef", "Third", "Other"]);
  assert.notEqual(app().rows[2].id, "r2");
  assert.equal(app().rows[2].visualText, "Scene");
  assert.deepEqual(openCopy(t, f.native.encodeState(), "Reader").document(), app());
  history(document.body);
  agree(f, ["abcdef", "Third"]);
  history(document.body);
  agree(f, ["abcdef", "Other", "Third"]);
  assert.deepEqual(app(), before);
});

test("Split: whole beat paste after a join preserves both pictures, text styling and the next scene", async t => {
  const picture = { sha256: "d".repeat(64), width: 1, height: 1, mime: "image/png" };
  const f = await enter(t, { rows: [source[0], source[1], { ...source[2], imageRef: picture, audioText: "<strong>Third</strong>" }],
    sections: [{ id: "s3", name: "Cut", firstSceneId: "r3" }] });
  written(f.peer.commands.joinRow("r2", "r1", " "));
  send(f.peer, f.native);
  await Promise.resolve();
  const before = structuredClone(app());
  pasteClippedBeats(f.place("r1", 3), buildBeatPayload(app(), ["r3"], {}));
  agree(f, ["abcdef Other", "<strong>Third</strong>", "<strong>Third</strong>"]);
  assert.deepEqual(app().sections, before.sections);
  assert.deepEqual(app().rows.map(r => r.imageRef?.sha256), [undefined, picture.sha256, picture.sha256]);
  history(document.body);
  assert.deepEqual(app(), before);
});

for (const field of ["audioText", "visualText"]) test("Split: whole beat paste copies the " + field + " comment thread in one Undo step", async t => {
  const f = await enter(t);
  const payload = buildBeatPayload(app(), ["r3"], {});
  const raw = JSON.parse(payload.json);
  const word = field === "audioText" ? "Third" : "Final";
  raw.rows[0][field] = '<span class="cmt-anchor" data-cmt="c1">' + word + '</span>';
  raw.comments = [{ id: "c1", anchorId: "c1", body: "Note", rowId: "r3", field, quotedText: word, author: "Pat",
    createdAt: "2026-12-01T00:00:00.000Z", replies: [{ id: "rp1", body: "<strong>Yes</strong>", author: "Chris",
      createdAt: "2026-12-02T00:00:00.000Z" }, { id: "rp2", body: "Done", author: "Pat" }] }];
  payload.json = JSON.stringify(raw);
  const before = structuredClone(app());
  pasteClippedBeats(f.place("r1", 2), payload);
  const pasted = structuredClone(app());
  assert.equal(pasted.comments.length, 1);
  const comment = pasted.comments[0];
  assert.equal(comment.rowId, pasted.rows[1].id);
  assert.equal(comment.field, field);
  assert.notEqual(comment.id, "c1");
  assert.equal(comment.anchorId, comment.id);
  assert.equal(comment.author, "Pat");
  assert.equal(comment.body, "Note");
  assert.equal(comment.quotedText, word);
  assert.equal(pasted.rows[1][field], '<span class="cmt-anchor" data-cmt="' + comment.id + '">' + word + '</span>');
  assert.deepEqual(comment.replies.map(r => [r.body, r.author]), [["<strong>Yes</strong>", "Chris"], ["Done", "Pat"]]);
  assert.equal(new Set(comment.replies.map(r => r.id)).size, 2);
  for (const reply of comment.replies) assert.ok(!["rp1", "rp2"].includes(reply.id));
  const expected = pasted.rows.map(r => r.audioText);
  agree(f, expected);
  assert.deepEqual(openCopy(t, f.native.encodeState(), "Reader").document(), pasted);
  history(document.body);
  agree(f, ["abcdef", "Other", "Third"]);
  assert.deepEqual(app(), before);
  history(document.body, true);
  agree(f, expected);
  assert.deepEqual(app(), pasted);
  assert.deepEqual(f.notices(), []);
});

for (const marked of [true, false]) test("Split: whole beat paste after Cut keeps the " + (marked ? "highlighted" : "unmarked") + " thread and a new peer reply", async t => {
  const words = marked ? '<span class="cmt-anchor" data-cmt="c1">Other</span>' : "Other";
  const f = await enter(t, { rows: [source[0], { ...source[1], audioText: words }, source[2]],
    comments: [{ id: "c1", anchorId: "c1", body: "Note", rowId: "r2", field: "audioText", author: "Pat" }] });
  const clipboard = captureCopy(t);
  document.activeElement?.blur();
  selectBeats("r2");
  cutBeats(f, "keyboard");
  agree(f, ["abcdef", "Third"]);
  written(f.peer.commands.createReply("c1", { body: "After cut", author: "Chris", createdAt: "2026-12-02T00:00:00.000Z" }));
  send(f.peer, f.native);
  await Promise.resolve();
  const cut = structuredClone(app());
  assert.equal(cut.comments[0].replies[0].body, "After cut");
  pasteClippedBeats(f.place("r3", 0), { json: clipboard.get(BEATS_MIME), text: clipboard.get("text/plain"), html: clipboard.get("text/html") });
  agree(f, ["abcdef", "Third", words]);
  const moved = structuredClone(app());
  assert.notEqual(moved.rows[2].id, "r2");
  assert.deepEqual(moved.comments, [{ ...cut.comments[0], rowId: moved.rows[2].id }]);
  history(document.body);
  agree(f, ["abcdef", "Third"]);
  assert.deepEqual(app(), cut);
  history(document.body);
  agree(f, ["abcdef", words, "Third"]);
  assert.deepEqual(app().comments, cut.comments);
  history(document.body, true);
  history(document.body, true);
  agree(f, ["abcdef", "Third", words]);
  assert.deepEqual(app(), moved);
});

for (const earlier of [true, false]) test("Split: whole beat paste reuses a cut thread once then copies it " + (earlier ? "above" : "below"), async t => {
  const words = '<span class="cmt-anchor" data-cmt="c1">Other</span>';
  const f = await enter(t, { rows: [source[0], { ...source[1], audioText: words }, source[2]],
    comments: [{ id: "c1", body: "Note", rowId: "r2", field: "audioText", author: "Pat" }] });
  const clipboard = captureCopy(t);
  document.activeElement?.blur();
  selectBeats("r2");
  cutBeats(f, "keyboard");
  agree(f, ["abcdef", "Third"]);
  const payload = { json: clipboard.get(BEATS_MIME), text: clipboard.get("text/plain"), html: clipboard.get("text/html") };
  const release = f.hold();
  try { pasteClippedBeats(f.place("r3", 0), payload); } finally { release(); }
  agree(f, ["abcdef", "Third"]);
  pasteClippedBeats(f.place("r3", 0), payload);
  agree(f, ["abcdef", "Third", words]);
  const moved = structuredClone(app());
  assert.equal(moved.comments[0].id, "c1");
  pasteClippedBeats(f.place(earlier ? "r1" : moved.rows[2].id, 0), payload);
  const copied = structuredClone(app());
  assert.equal(copied.rows.length, 4);
  assert.equal(copied.comments.length, 2);
  const other = copied.comments[1];
  assert.notEqual(other.id, "c1");
  assert.equal(other.rowId, copied.rows[earlier ? 1 : 3].id);
  assert.deepEqual(copied.comments[0], moved.comments[0]);
  const duplicate = words.replace("c1", other.id);
  agree(f, earlier ? ["abcdef", duplicate, "Third", words] : ["abcdef", "Third", words, duplicate]);
  history(document.body);
  assert.deepEqual(app(), moved);
  history(document.body);
  agree(f, ["abcdef", "Third"]);
  pasteClippedBeats(f.place("r3", 0), payload);
  agree(f, ["abcdef", "Third", words]);
  assert.equal(app().comments.length, 1);
  assert.equal(app().comments[0].rowId, app().rows[2].id);
});

for (const earlier of [true, false]) test("Split: whole beat paste copies the thread again " + (earlier ? "above" : "below") + " a joined move", async t => {
  const words = '<span class="cmt-anchor" data-cmt="c1">Other</span>';
  const f = await enter(t, { rows: [source[0], { ...source[1], audioText: words }, source[2]],
    comments: [{ id: "c1", body: "Note", rowId: "r2", field: "audioText", author: "Pat" }] });
  const clipboard = captureCopy(t);
  document.activeElement?.blur();
  selectBeats("r2");
  cutBeats(f, "keyboard");
  const payload = { json: clipboard.get(BEATS_MIME), text: clipboard.get("text/plain"), html: clipboard.get("text/html") };
  pasteClippedBeats(f.place("r3", 0), payload);
  agree(f, ["abcdef", "Third", words]);
  const movedId = app().rows[2].id;
  written(f.peer.commands.joinRow(movedId, "r3", " "));
  send(f.peer, f.native);
  await Promise.resolve();
  agree(f, ["abcdef", "Third " + words]);
  const joined = structuredClone(app());
  pasteClippedBeats(f.place(earlier ? "r1" : "r3", 0), payload);
  const copied = structuredClone(app());
  assert.equal(copied.rows.length, 3);
  assert.equal(copied.comments.length, 2);
  const other = copied.comments[1];
  assert.notEqual(other.id, "c1");
  assert.deepEqual(copied.comments[0], joined.comments[0]);
  assert.equal(other.rowId, copied.rows[earlier ? 1 : 2].id);
  const duplicate = words.replace("c1", other.id);
  agree(f, earlier ? ["abcdef", duplicate, "Third " + words] : ["abcdef", "Third " + words, duplicate]);
  history(document.body);
  assert.deepEqual(app(), joined);
  history(document.body, true);
  assert.deepEqual(app(), copied);
});

test("Split: whole beat paste reconnects a thread that moved with a split before Cut", async t => {
  const words = '<span class="cmt-anchor" data-cmt="c1">Other</span>';
  const f = await enter(t, { rows: [source[0], { ...source[1], audioText: "ab" + words }, source[2]],
    comments: [{ id: "c1", body: "Note", rowId: "r2", field: "audioText", author: "Pat" }] });
  const child = splitPeer(f.peer, "r2", 2);
  send(f.peer, f.native);
  await Promise.resolve();
  agree(f, ["abcdef", "ab", words, "Third"]);
  assert.equal(app().comments[0].rowId, child);
  const clipboard = captureCopy(t);
  document.activeElement?.blur();
  selectBeats(child);
  cutBeats(f, "keyboard");
  agree(f, ["abcdef", "ab", "Third"]);
  const cut = structuredClone(app());
  assert.equal(cut.comments[0].rowId, "r2");
  pasteClippedBeats(f.place("r3", 0), { json: clipboard.get(BEATS_MIME), text: clipboard.get("text/plain"), html: clipboard.get("text/html") });
  agree(f, ["abcdef", "ab", "Third", words]);
  const moved = structuredClone(app());
  assert.deepEqual(moved.comments, [{ ...cut.comments[0], rowId: moved.rows[3].id }]);
  assert.deepEqual(openCopy(t, f.native.encodeState(), "Reader").document(), moved);
  history(document.body);
  assert.deepEqual(app(), cut);
  history(document.body, true);
  agree(f, ["abcdef", "ab", "Third", words]);
  assert.deepEqual(app(), moved);
});

for (const cut of [false, true]) test("Split: whole beat paste " + (cut ? "moves" : "copies") + " a B-roll shot without aliasing copies", async t => {
  const line = '<span class="broll-key" data-broll-id="bsA" contenteditable="false">B-roll:</span> gulls';
  const f = await enter(t, { rows: [source[0], { ...source[1], visualText: line }, source[2]],
    brollShots: [{ id: "bsA", name: "gulls", origin: "script", notes: "Dusk", status: "shot" }] });
  const original = structuredClone(app().brollShots);
  const clipboard = captureCopy(t);
  document.activeElement?.blur();
  selectBeats("r2");
  if (cut) cutBeats(f, "keyboard");
  const payload = cut ? { json: clipboard.get(BEATS_MIME), text: clipboard.get("text/plain"), html: clipboard.get("text/html") }
    : buildBeatPayload(app(), ["r2"], {});
  const before = structuredClone(app());
  pasteClippedBeats(f.place("r3", 0), payload);
  agree(f, cut ? ["abcdef", "Third", "Other"] : ["abcdef", "Other", "Third", "Other"]);
  const pasted = structuredClone(app());
  assert.deepEqual(pasted.brollShots[0], original[0]);
  if (cut) {
    assert.equal(pasted.rows.at(-1).visualText, line);
    assert.equal(pasted.brollShots.length, 1);
  } else {
    assert.equal(pasted.brollShots.length, 2);
    const shot = pasted.brollShots[1];
    assert.notEqual(shot.id, "bsA");
    assert.equal(pasted.rows.at(-1).visualText, line.replace("bsA", shot.id));
    assert.equal(shot.name, "gulls");
    assert.equal(shot.audioRef, "Other");
  }
  history(document.body);
  assert.deepEqual(app(), before);
  history(document.body, true);
  assert.deepEqual(app(), pasted);
  pasteClippedBeats(f.place("r3", 0), payload);
  assert.equal(app().brollShots.length, pasted.brollShots.length + 1);
  assert.equal(new Set(app().brollShots.map(shot => shot.id)).size, app().brollShots.length);
  assert.deepEqual(openCopy(t, f.native.encodeState(), "Reader").document(), app());
});

for (const owned of [false, true]) test("Split: whole beat paste imports Production items" + (owned ? " with a shared owner" : ""), async t => {
  const f = await enter(t);
  const tag = (cat, name, words) => '<span class="tag-anchor" data-tag-cat="' + cat + '" data-tag-name="' + name + '" contenteditable="false">' + words + '</span>';
  const payload = buildBeatPayload(app(), ["r3"], {});
  const raw = JSON.parse(payload.json);
  raw.rows[0].visualText = "On the " + tag("prop", "blue mug", "cup");
  raw.rows[0].audioText = tag("sound", "rain", "drizzle");
  const owner = owned ? "person" : "";
  raw.people = owned ? [{ id: owner, name: "Pat" }] : [];
  raw.productionTags = [
    { id: "t_mug", name: "blue mug", cat: "prop", notes: "On shelf", status: "have", owner },
    { id: "t_rain", name: "rain", cat: "sound", notes: "Evening", status: "needed", owner }
  ];
  payload.json = JSON.stringify(raw);
  pasteClippedBeats(f.place("r1", 1), payload);
  agree(f, ["abcdef", raw.rows[0].audioText, "Other", "Third"]);
  const pasted = structuredClone(app());
  assert.equal(pasted.rows[1].visualText, "On the " + tag("prop", "blue mug", "blue mug"));
  assert.equal(pasted.people.length, owned ? 1 : 0);
  if (owned) {
    assert.equal(pasted.people[0].name, "Pat");
    assert.notEqual(pasted.people[0].id, owner);
  }
  const person = owned ? pasted.people[0].id : "";
  assert.deepEqual(pasted.productionTags.map(item => [item.name, item.cat, item.notes, item.status, item.owner]).sort(),
    [["blue mug", "prop", "On shelf", "have", person], ["rain", "sound", "Evening", "needed", person]]);
  assert.equal(new Set(pasted.productionTags.map(item => item.id)).size, 2);
  assert.deepEqual(openCopy(t, f.native.encodeState(), "Reader").document(), pasted);
  history(document.body);
  agree(f, ["abcdef", "Other", "Third"]);
  assert.equal(app().people.length, 0);
  assert.deepEqual(app().productionTags.map(item => item.id), pasted.productionTags.map(item => item.id));
  for (const item of app().productionTags) assert.deepEqual([item.owner, item.notes, item.status], ["", "", "needed"]);
  history(document.body, true);
  agree(f, ["abcdef", raw.rows[0].audioText, "Other", "Third"]);
  assert.deepEqual(app(), pasted);
  pasteClippedBeats(f.place("r3", 1), payload);
  assert.equal(app().rows.length, 5);
  assert.deepEqual(app().productionTags, pasted.productionTags);
  assert.deepEqual(app().people, pasted.people);
});

test("Split: whole beat paste resolves the B-roll owner and prop once and keeps peer notes on Undo", async t => {
  const f = await enter(t);
  const payload = buildBeatPayload(app(), ["r3"], {});
  const raw = JSON.parse(payload.json);
  raw.rows[0].visualText = '<span class="broll-key" data-broll-id="bsA" contenteditable="false">B-roll:</span> gulls';
  raw.people = [{ id: "person", name: "Pat" }];
  raw.productionTags = [{ id: "t_mug", cat: "prop", name: "Mug", owner: "person", notes: "On shelf", status: "have" }];
  raw.brollShots = [{ id: "bsA", name: "gulls", origin: "script", notes: "Dusk", owner: "person", props: [{ id: "t_mug", name: "Mug" }] }];
  payload.json = JSON.stringify(raw);
  pasteClippedBeats(f.place("r1", 1), payload);
  agree(f, ["abcdef", "Third", "Other", "Third"]);
  const pasted = structuredClone(app());
  const prop = pasted.productionTags[0], owner = pasted.people[0].id;
  assert.notEqual(prop.id, "t_mug");
  assert.equal(prop.owner, owner);
  assert.equal(pasted.brollShots[0].owner, owner);
  assert.deepEqual(pasted.brollShots[0].props, [{ id: prop.id, name: "Mug" }]);
  assert.equal(f.peer.commands.changeRegistry({ kind: "set", collection: "tags", ids: [prop.id], fields: { notes: "From peer" } }).kind, "written");
  send(f.peer, f.native);
  await Promise.resolve();
  history(document.body);
  agree(f, ["abcdef", "Other", "Third"]);
  assert.equal(app().people.length, 0);
  assert.equal(app().brollShots.length, 0);
  assert.equal(app().productionTags[0].notes, "From peer");
  history(document.body, true);
  agree(f, ["abcdef", "Third", "Other", "Third"]);
  assert.deepEqual(app().brollShots, pasted.brollShots);
  pasteClippedBeats(f.place("r3", 1), payload);
  agree(f, ["abcdef", "Third", "Other", "Third", "Third"]);
  assert.deepEqual(app().people, pasted.people);
  assert.equal(app().productionTags.length, 1);
  assert.equal(app().productionTags[0].notes, "From peer");
  assert.equal(app().brollShots.length, 2);
  assert.deepEqual(app().brollShots[1].props, pasted.brollShots[0].props);
  assert.equal(app().brollShots[1].owner, owner);
  assert.deepEqual(openCopy(t, f.native.encodeState(), "Reader").document(), app());
});

test("Split: whole beat paste can import a person whose source ID was retired in this script", async t => {
  const f = await enter(t);
  const created = f.peer.commands.changeRegistry({ kind: "create", collection: "people", fields: { name: "Pat" } });
  assert.equal(created.kind, "written");
  const id = created.created;
  assert.ok(id);
  assert.equal(f.peer.commands.changeRegistry({ kind: "remove", collection: "people", ids: [id] }).kind, "written");
  send(f.peer, f.native);
  await Promise.resolve();
  const payload = buildBeatPayload(app(), ["r3"], {});
  const raw = JSON.parse(payload.json);
  raw.rows[0].visualText = '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Mug" contenteditable="false">Mug</span>';
  raw.people = [{ id, name: "Pat" }];
  raw.productionTags = [{ id: "t_mug", cat: "prop", name: "Mug", owner: id }];
  payload.json = JSON.stringify(raw);
  pasteClippedBeats(f.place("r1", 1), payload);
  agree(f, ["abcdef", "Third", "Other", "Third"]);
  assert.equal(app().people.length, 1);
  assert.notEqual(app().people[0].id, id);
  assert.equal(app().productionTags[0].owner, app().people[0].id);
  history(document.body);
  agree(f, ["abcdef", "Other", "Third"]);
  assert.equal(app().people.length, 0);
});

test("Split: a copied shot can be pasted after its beat and shot record were removed", async t => {
  const line = '<span class="broll-key" data-broll-id="bsA" contenteditable="false">B-roll:</span> gulls';
  const f = await enter(t, { rows: [source[0], { ...source[1], visualText: line }, source[2]],
    brollShots: [{ id: "bsA", name: "gulls", origin: "script", notes: "Dusk", status: "shot" }] });
  const payload = buildBeatPayload(app(), ["r2"], {});
  written(f.peer.commands.removeRows(["r2"]));
  written(f.peer.commands.changeRegistry({ kind: "remove", collection: "shots", ids: ["bsA"] }));
  send(f.peer, f.native);
  await Promise.resolve();
  agree(f, ["abcdef", "Third"]);
  assert.deepEqual(app().brollShots, []);
  const before = structuredClone(app());
  pasteClippedBeats(f.place("r3", 0), payload);
  agree(f, ["abcdef", "Third", "Other"]);
  const pasted = structuredClone(app());
  assert.equal(pasted.brollShots.length, 1);
  const shot = pasted.brollShots[0];
  assert.notEqual(shot.id, "bsA");
  assert.equal(shot.notes, "Dusk");
  assert.equal(pasted.rows.at(-1).visualText, line.replace("bsA", shot.id));
  history(document.body);
  agree(f, ["abcdef", "Third"]);
  assert.deepEqual(app(), before);
  history(document.body, true);
  agree(f, ["abcdef", "Third", "Other"]);
  assert.deepEqual(app(), pasted);
  assert.deepEqual(openCopy(t, f.native.encodeState(), "Reader").document(), pasted);
});

test("Split: whole beat paste brings an outside B-roll shot and its details into the shared list", async t => {
  const f = await enter(t);
  const payload = buildBeatPayload(app(), ["r3"], {});
  const raw = JSON.parse(payload.json);
  const line = '<span class="broll-key" data-broll-id="bsA" contenteditable="false">B-roll:</span> gulls';
  raw.rows[0].visualText = line;
  raw.brollShots = [{ id: "bsA", name: "gulls", origin: "script", notes: "Dusk", location: "Pier",
    status: "shot", reshoot: true, audioRef: "Sky", props: [] }];
  payload.json = JSON.stringify(raw);
  const before = structuredClone(app());
  pasteClippedBeats(f.place("r1", 1), payload);
  agree(f, ["abcdef", "Third", "Other", "Third"]);
  const pasted = structuredClone(app());
  assert.equal(pasted.brollShots.length, 1);
  const shot = pasted.brollShots[0];
  assert.notEqual(shot.id, "bsA");
  assert.equal(pasted.rows[1].visualText, line.replace("bsA", shot.id));
  assert.equal(shot.name, "gulls");
  assert.equal(shot.origin, "script");
  assert.equal(shot.notes, "Dusk");
  assert.equal(shot.location, "Pier");
  assert.equal(shot.status, "shot");
  assert.equal(shot.reshoot, true);
  assert.equal(shot.audioRef, "Sky");
  assert.deepEqual(openCopy(t, f.native.encodeState(), "Reader").document(), pasted);
  history(document.body);
  agree(f, ["abcdef", "Other", "Third"]);
  assert.deepEqual(app(), before);
  history(document.body, true);
  agree(f, ["abcdef", "Third", "Other", "Third"]);
  assert.deepEqual(app(), pasted);
});

for (const mode of ["hold", "capability", "changed", "conflict"]) test("Split: whole beat paste refuses atomically on " + mode, async t => {
  const f = await enter(t);
  const payload = buildBeatPayload(app(), ["r3"], {});
  if (mode === "conflict") {
    const raw = JSON.parse(payload.json);
    raw.comments = [{ id: "c1", kind: "conflict", body: "Note", rowId: "r3", field: "audioText", author: "Pat", createdAt: "2026-12-01T00:00:00.000Z" }];
    payload.json = JSON.stringify(raw);
  }
  const before = f.native.encodeState();
  const release = mode === "hold" ? f.hold() : mode === "capability" ? f.refuseEdit() : mode === "changed"
    ? f.beforeCommand(() => { edit(f.peer, "r1", 0, 0, "!"); send(f.peer, f.native); return true; }) : () => {};
  try { pasteClippedBeats(f.place("r1", 1), payload); } finally { release(); }
  await Promise.resolve();
  if (mode !== "changed") assert.deepEqual(f.native.encodeState(), before);
  agree(f, [mode === "changed" ? "!abcdef" : "abcdef", "Other", "Third"]);
  assert.equal(f.notices().length, 1, JSON.stringify(f.notices()));
  assert.deepEqual(f.actions(), []);
  assert.deepEqual(f.native.commands.undo(), { kind: "unchanged" });
});

for (const field of ["audioText", "visualText"]) for (const backward of [false, true]) {
  test("Split: script beat paste immediately after typing in " + field + (backward ? " with a backward selection" : ""), async t => {
    const f = await enter(t);
    const payload = buildBeatPayload(app(), ["r2"], {});
    const node = f.place("r1", 2, 2, field);
    assert.equal(input(node, "insertText", "X"), true);
    assert.equal(node.textContent, field === "audioText" ? "abXcdef" : "WiXde");
    if (backward) document.getSelection().setBaseAndExtent(node.firstChild, 4, node.firstChild, 1);
    const expected = field === "audioText" ? "abXcdef" : "abcdef";
    pasteClippedBeats(node, payload);
    agree(f, [expected, "Other", "Other", "Third"]);
    assert.equal(app().rows[0].visualText, field === "visualText" ? "WiXde" : "Wide");
    assert.equal(app().rows[1].visualText, "Scene");
    assert.deepEqual(f.notices(), []);
    history(document.body);
    agree(f, [expected, "Other", "Third"]);
    caret(f, "r1", backward ? 1 : 3, backward ? 4 : 3, field);
    const selection = document.getSelection();
    assert.deepEqual([selection.anchorOffset, selection.focusOffset], backward ? [4, 1] : [3, 3]);
    history(document.activeElement);
    agree(f, ["abcdef", "Other", "Third"]);
    assert.equal(app().rows[0].visualText, "Wide");
    history(document.activeElement, true);
    history(document.activeElement, true);
    agree(f, [expected, "Other", "Other", "Third"]);
    assert.equal(app().rows[0].visualText, field === "visualText" ? "WiXde" : "Wide");
  });
}

for (const mode of ["hold", "capability", "at admission", "at final typing admission", "composition"]) {
  test("Split: script beat paste keeps pending input, " + mode, async t => {
    const f = await enter(t);
    const payload = buildBeatPayload(app(), ["r2"], {});
    const node = f.place("r1", 2);
    if (mode === "composition") {
      compose(node, "start");
      composePreview(node, "X");
    } else assert.equal(input(node, "insertText", "X"), true);
    const before = selectionSnapshot(node), bytes = f.native.encodeState();
    let calls = 0;
    const duringAdmission = mode === "at admission" || mode === "at final typing admission";
    const release = mode === "hold" ? f.hold() : mode === "capability" ? f.refuseEdit() : duringAdmission
      ? f.beforeCommand(() => {
        if (++calls === (mode === "at admission" ? 1 : 2)) {
          edit(f.peer, "r1", 4, 4, "Z");
          send(f.peer, f.native);
        }
        return true;
      }) : () => {};
    try { pasteClippedBeats(node, payload); } finally { release(); }
    assert.deepEqual(selectionSnapshot(node), before);
    if (!duringAdmission) assert.deepEqual(f.native.encodeState(), bytes);
    assert.deepEqual(audio(app()), ["abcdef", "Other", "Third"]);
    assert.equal(f.notices().length, 1);
    assert.deepEqual(f.actions(), []);
    if (mode === "composition") compose(node, "end", "X");
    flush();
    agree(f, [duringAdmission ? "abXcdZef" : "abXcdef", "Other", "Third"]);
  });
}

test("Split: script beat paste refuses without consuming pending text", async t => {
  const f = await enter(t);
  const { json, text: payload } = buildBeatPayload(app(), ["r2"], {});
  const node = f.place("r1", 3);
  assert.equal(input(node, "insertText", "X"), true);
  f.place("r1", 2, 6);
  const before = selectionSnapshot(node);
  edit(f.peer, "r1", 4, 4, "Z");
  send(f.peer, f.native);
  const bytes = f.native.encodeState();
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    types: [BEATS_MIME, "text/plain"],
    getData: type => type === BEATS_MIME ? json : type === "text/plain" ? payload : ""
  } });
  node.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(f.notices(), [warning]);
  assert.deepEqual(selectionSnapshot(node), before);
  assert.deepEqual(f.native.encodeState(), bytes);
  assert.deepEqual(audio(app()), ["abcdef", "Other", "Third"]);
  flush();
  agree(f, ["abcXdZef", "Other", "Third"]);
});

function splitPeer(peer, id, offset) {
  const at = peer.commands.anchorText({ beat: id, cell: "narration" }, offset);
  assert.equal(at.kind, "anchored");
  return written(peer.commands.splitRow(at.range)).created;
}

const removeButton = id => menuItem(id, "delete-row");

for (const command of ["delete", "cut"]) for (const route of ["keyboard", "menu"]) {
  for (const mode of ["allowed", "capability", "hold", "silent", "announced"]) {
    test(`Split: selected beat ${command} through ${route} admits the shared removal, ${mode}`, async t => {
      const f = await enter(t);
      const before = structuredClone(app()), native = f.native.encodeState(), peer = f.peer.encodeState();
      const standalone = undoOwner().sizes(), action = t.mock.method(notices, "showAction");
      const clipboard = new Map();
      const exec = Object.getOwnPropertyDescriptor(document, "execCommand");
      Object.defineProperty(document, "execCommand", { configurable: true, value: name => {
        assert.equal(name, "copy");
        const event = new window.Event("copy", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", { value: { setData: (type, content) => clipboard.set(type, content) } });
        document.body.dispatchEvent(event);
        return event.defaultPrevented;
      } });
      t.after(() => { if (exec) Object.defineProperty(document, "execCommand", exec); else delete document.execCommand; });
      document.activeElement?.blur();
      selectBeats("r2", "r3");
      assert.equal(document.body.classList.contains("has-scene-selection"), true);
      const selection = document.getElementById("scene-selection-style").textContent;
      assert.match(selection, /data-id="r2"/);
      assert.match(selection, /data-id="r3"/);
      let calls = 0;
      const stop = f.beforeCommand(() => {
        calls++;
        if (mode === "silent") return false;
        if (mode !== "announced") return true;
        notices.show("Held by the listener.", "warn");
        return SHARED_ADMISSION_ANNOUNCED;
      });
      const release = mode === "capability" ? f.refuseEdit() : mode === "hold" ? f.hold() : () => {};
      const errors = [];
      const observe = event => { errors.push(event.error?.message); event.preventDefault(); };
      window.addEventListener("error", observe);
      try {
        if (route === "keyboard") {
          assert.equal(key(document.body, command === "cut" ? "x" : "Delete", command === "cut" ? { ctrlKey: true } : {}), true);
        } else {
          const menu = new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true });
          f.cell("r2").dispatchEvent(menu);
          assert.equal(menu.defaultPrevented, true);
          document.querySelector(`#scene-menu [data-scene-action="${command}"]`).click();
          assert.equal(document.querySelector("#scene-menu").hidden, true);
        }
        assert.deepEqual(errors, []);
        assert.deepEqual(undoOwner().sizes(), standalone);
        assert.equal(calls, mode === "hold" ? 0 : 1);
        if (mode === "allowed") {
          assert.equal(document.body.classList.contains("has-scene-selection"), false);
          assert.equal(document.getElementById("scene-selection-style").textContent, "");
          if (command === "cut") {
            const clip = parseBeatPayload(clipboard.get(BEATS_MIME));
            assert.deepEqual(clip.rows.map(({ audioText, visualText }) => [audioText, visualText]), [["Other", "Scene"], ["Third", "Final"]]);
            assert.ok(clip.cut);
            assert.match(clipboard.get("text/plain"), /Other[\s\S]*Third/);
            assert.match(clipboard.get("text/html"), /Other[\s\S]*Third/);
          } else assert.equal(clipboard.size, 0);
          assert.deepEqual(f.notices(), []);
          assert.equal(action.mock.callCount(), 1);
          const [message, tone, label, undo] = action.mock.calls[0].arguments;
          assert.deepEqual([message, tone, label], [command === "cut" ? "2 beats cut." : "2 beats deleted.", "ok", "Undo"]);
          agree(f, ["abcdef"]);
          assert.deepEqual(openCopy(t, f.native.encodeState(), "Reader").document(), app());
          assert.deepEqual(f.peer.commands.undo(), { kind: "unchanged" });
          undo();
          agree(f, ["abcdef", "Other", "Third"]);
          assert.deepEqual(cells(app()), cells(before));
          history(document.body, true);
          agree(f, ["abcdef"]);
          assert.deepEqual(f.notices(), []);
          return;
        }
        assert.equal(action.mock.callCount(), 0);
        assert.equal(document.body.classList.contains("has-scene-selection"), true);
        assert.equal(document.getElementById("scene-selection-style").textContent, selection);
        assert.deepEqual(app(), before);
        assert.deepEqual(f.native.document(), before);
        assert.deepEqual(f.peer.document(), before);
        assert.deepEqual(f.native.encodeState(), native);
        assert.deepEqual(f.peer.encodeState(), peer);
        assert.equal(clipboard.size, 0);
        assert.deepEqual(f.notices(), [mode === "announced" ? ["Held by the listener.", "warn"] : warning]);
      } finally {
        window.removeEventListener("error", observe);
        release();
        stop();
      }
      for (const copy of [f.native, f.peer]) {
        assert.deepEqual(copy.commands.undo(), { kind: "unchanged" });
        assert.deepEqual(copy.commands.redo(), { kind: "unchanged" });
      }
    });
  }
}

function captureCopy(t) {
  const clipboard = new Map();
  const exec = Object.getOwnPropertyDescriptor(document, "execCommand");
  Object.defineProperty(document, "execCommand", { configurable: true, value: name => {
    assert.equal(name, "copy");
    const event = new window.Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { setData: (type, content) => clipboard.set(type, content) } });
    document.body.dispatchEvent(event);
    return event.defaultPrevented;
  } });
  t.after(() => { if (exec) Object.defineProperty(document, "execCommand", exec); else delete document.execCommand; });
  return clipboard;
}

const clipCells = clipboard => parseBeatPayload(clipboard.get(BEATS_MIME)).rows.map(({ audioText, visualText }) => [audioText, visualText]);
const selectedIds = () => window.__sceneSelectTest.ids();

test("Split: cutting a selected joined row copies and removes the whole visible beat", async t => {
  const f = await enter(t);
  written(f.peer.commands.joinRow("r3", "r2", " "));
  send(f.peer, f.native);
  await Promise.resolve();
  assert.deepEqual(audio(app()), ["abcdef", "Other Third"]);
  const joined = structuredClone(app());
  const clipboard = captureCopy(t);
  document.activeElement?.blur();
  selectBeats("r2");
  assert.equal(key(document.body, "x", { ctrlKey: true }), true);
  assert.deepEqual(clipCells(clipboard), [["Other Third", "Scene<br>Final"]]);
  assert.match(clipboard.get("text/plain"), /Other Third/);
  assert.match(clipboard.get("text/html"), /Other Third/);
  assert.match(clipboard.get("text/html"), /Final/);
  agree(f, ["abcdef"]);
  assert.deepEqual(f.notices(), []);
  assert.deepEqual(f.actions(), [["1 beat cut.", "ok", "Undo"]]);
  history(document.body);
  agree(f, ["abcdef", "Other Third"]);
  assert.deepEqual(app(), joined);
  history(document.body, true);
  agree(f, ["abcdef"]);
});

test("Split: cutting a selected joined row carries both members' pictures", async t => {
  const own = { sha256: "d".repeat(64), width: 1, height: 1, mime: "image/png" };
  const picture = { sha256: "e".repeat(64), width: 1, height: 1, mime: "image/png" };
  const f = await enter(t, { rows: [source[0], { ...source[1], imageRef: own }, { ...source[2], imageRef: picture }] });
  written(f.peer.commands.joinRow("r3", "r2", " "));
  send(f.peer, f.native);
  await Promise.resolve();
  assert.match(JSON.stringify(app().rows[1]), /e{64}/);
  const clipboard = captureCopy(t);
  document.activeElement?.blur();
  selectBeats("r2");
  assert.equal(key(document.body, "x", { ctrlKey: true }), true);
  const clip = parseBeatPayload(clipboard.get(BEATS_MIME));
  assert.deepEqual(clip.rows.map(row => [row.audioText, row.visualText, row.imageRef?.sha256, row.moreImages?.[0]?.imageRef?.sha256]),
    [["Other Third", "Scene<br>Final", own.sha256, picture.sha256]]);
  agree(f, ["abcdef"]);
  history(document.body);
  agree(f, ["abcdef", "Other Third"]);
  assert.deepEqual(app().rows[1].imageRef, own);
  assert.deepEqual(app().rows[1].moreImages[0].imageRef, picture);
});

test("Split: deleting a selected joined row removes the chain in one step", async t => {
  const f = await enter(t, { rows: [...source, { id: "r4", audioText: "Fourth" }] });
  written(f.peer.commands.joinRow("r4", "r3", " / "));
  written(f.peer.commands.joinRow("r3", "r2", " "));
  send(f.peer, f.native);
  await Promise.resolve();
  const joined = structuredClone(app());
  assert.deepEqual(audio(joined), ["abcdef", "Other Third / Fourth"]);
  document.activeElement?.blur();
  selectBeats("r2");
  assert.equal(key(document.body, "Delete"), true);
  agree(f, ["abcdef"]);
  history(document.body);
  agree(f, ["abcdef", "Other Third / Fourth"]);
  assert.deepEqual(app(), joined);
  history(document.body, true);
  agree(f, ["abcdef"]);
});

for (const cut of [false, true]) test("Split: a peer join during selected beat " + (cut ? "Cut" : "Delete") + " preserves both beats", async t => {
  const f = await enter(t);
  const clipboard = captureCopy(t);
  document.activeElement?.blur();
  selectBeats("r2");
  const update = packets(f.peer, () => written(f.peer.commands.joinRow("r3", "r2", " ")));
  const stop = f.beforeCommand(() => {
    delivery(f.native, "forward", ...update);
    return true;
  });
  try {
    assert.equal(key(document.body, cut ? "x" : "Delete", cut ? { ctrlKey: true } : {}), true);
  } finally { stop(); }
  await Promise.resolve();
  assert.equal(clipboard.size, 0);
  agree(f, ["abcdef", "Other Third"]);
  assert.deepEqual(selectedIds(), ["r2"]);
  assert.deepEqual(f.actions(), []);
  assert.equal(f.notices().length, 1);
});

for (const cut of [false, true]) for (const pending of [false, true]) {
  test("Split: an unseen join before selected beat " + (cut ? "Cut" : "Delete") + " keeps the unselected beat, pending typing " + pending, async t => {
    const f = await enter(t);
    const clipboard = captureCopy(t);
    if (pending) assert.equal(input(f.place("r1", 6), "insertText", "!"), true);
    if (!pending) document.activeElement?.blur();
    selectBeats("r2");
    written(f.peer.commands.joinRow("r3", "r2", " "));
    send(f.peer, f.native);
    if (pending) { await Promise.resolve(); document.activeElement?.blur(); }
    assert.deepEqual(audio(app()).slice(1), ["Other", "Third"]);
    assert.equal(key(document.body, cut ? "x" : "Delete", cut ? { ctrlKey: true } : {}), true);
    await Promise.resolve();
    assert.equal(clipboard.size, 0);
    agree(f, [pending ? "abcdef!" : "abcdef", "Other Third"]);
    assert.deepEqual(selectedIds(), ["r2"]);
    assert.deepEqual(f.actions(), []);
    assert.equal(f.notices().length, 1);
  });
}

test("Split: a selected beat cut copies in the live order a peer move gives at admission", async t => {
  const f = await enter(t);
  const clipboard = captureCopy(t);
  document.activeElement?.blur();
  selectBeats("r2", "r3");
  const update = packets(f.peer, () => written(f.peer.commands.moveBlocks([{ kind: "beat", id: "r3" }], { kind: "beat", id: "r2" })));
  let calls = 0;
  const stop = f.beforeCommand(() => {
    if (!calls++) delivery(f.native, "forward", ...update);
    return true;
  });
  try {
    assert.equal(key(document.body, "x", { ctrlKey: true }), true);
  } finally { stop(); }
  assert.deepEqual(clipCells(clipboard), [["Third", "Final"], ["Other", "Scene"]]);
  agree(f, ["abcdef"]);
  history(document.body);
  agree(f, ["abcdef", "Third", "Other"]);
});

for (const failing of ["text/html", BEATS_MIME]) {
  test(`Split: a selected beat cut whose ${failing} clipboard write fails keeps the beats and the selection`, async t => {
    const f = await enter(t);
    const before = structuredClone(app()), native = f.native.encodeState(), peer = f.peer.encodeState();
    const exec = Object.getOwnPropertyDescriptor(document, "execCommand");
    Object.defineProperty(document, "execCommand", { configurable: true, value: () => {
      const event = new window.Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { setData: type => {
        if (type === failing) throw new Error("clipboard write failed");
      } } });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    } });
    t.after(() => { if (exec) Object.defineProperty(document, "execCommand", exec); else delete document.execCommand; });
    document.activeElement?.blur();
    selectBeats("r2", "r3");
    const errors = [];
    const observe = event => { errors.push(event.error?.message); event.preventDefault(); };
    window.addEventListener("error", observe);
    try {
      assert.equal(key(document.body, "x", { ctrlKey: true }), true);
    } finally { window.removeEventListener("error", observe); }
    assert.deepEqual(errors, ["clipboard write failed"]);
    assert.deepEqual(f.notices(), []);
    assert.deepEqual(selectedIds(), ["r2", "r3"]);
    assert.deepEqual(app(), before);
    assert.deepEqual(f.native.encodeState(), native);
    send(f.native, f.peer);
    assert.deepEqual(f.peer.encodeState(), peer);
    assert.deepEqual(f.native.commands.undo(), { kind: "unchanged" });
  });
}

for (const where of ["focused heading", "text selected with the page focused"]) {
  test(`Split: beat shortcuts and clipboard events leave a read-only version preview alone, ${where}`, async t => {
    const f = await enter(t);
    const before = structuredClone(app()), native = f.native.encodeState();
    const pasted = buildBeatPayload(app(), ["r1"]);
    const panel = document.getElementById("history-panel"), list = document.getElementById("history-list");
    panel.hidden = false;
    list.innerHTML = '<section class="shared-history-preview" contenteditable="false"><h3 tabindex="-1">Earlier</h3>' +
      "<p>Old narration</p></section>";
    t.after(() => { document.getSelection().removeAllRanges(); list.innerHTML = ""; panel.hidden = true; });
    const heading = list.querySelector("h3"), text = list.querySelector("p").firstChild;
    const press = () => {
      if (where === "focused heading") { heading.focus(); return heading; }
      document.activeElement?.blur();
      document.getSelection().setBaseAndExtent(text, 0, text, 3);
      return document.body;
    };
    if (where !== "focused heading") list.querySelector("p").dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    let target = press();
    assert.equal(key(target, "a", { ctrlKey: true }), false);
    assert.deepEqual(selectedIds(), []);
    selectBeats("r2", "r3");
    target = press();
    assert.equal(key(target, "Delete"), false);
    assert.equal(key(target, "x", { ctrlKey: true }), false);
    for (const type of ["copy", "cut", "paste"]) {
      const written = new Map();
      const event = new window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: {
        setData: (kind, value) => written.set(kind, value),
        getData: kind => kind === BEATS_MIME ? pasted.json : kind === "text/plain" ? pasted.text : ""
      } });
      target.dispatchEvent(event);
      assert.equal(event.defaultPrevented, false, type);
      assert.equal(written.size, 0, type);
    }
    await Promise.resolve();
    assert.deepEqual(selectedIds(), ["r2", "r3"]);
    assert.deepEqual(app(), before);
    assert.deepEqual(f.native.encodeState(), native);
    assert.deepEqual(f.notices(), []);
  });
}

test("Split: clipboard events aimed at a read-only version preview leave the beats alone while a Split button has focus", async t => {
  const f = await enter(t);
  const before = structuredClone(app()), native = f.native.encodeState();
  const pasted = buildBeatPayload(app(), ["r1"]);
  const panel = document.getElementById("history-panel"), list = document.getElementById("history-list");
  panel.hidden = false;
  list.innerHTML = '<section class="shared-history-preview" contenteditable="false"><p>Old narration</p></section>';
  t.after(() => { list.innerHTML = ""; panel.hidden = true; });
  const text = list.querySelector("p");
  selectBeats("r2", "r3");
  const button = document.querySelector('[data-action="cycle-status"][data-id="r1"]');
  button.focus();
  assert.equal(document.activeElement, button);
  for (const type of ["copy", "cut", "paste"]) {
    const written = new Map();
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {
      setData: (kind, value) => written.set(kind, value),
      getData: kind => kind === BEATS_MIME ? pasted.json : kind === "text/plain" ? pasted.text : ""
    } });
    text.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false, type);
    assert.equal(written.size, 0, type);
  }
  await Promise.resolve();
  assert.deepEqual(selectedIds(), ["r2", "r3"]);
  assert.deepEqual(app(), before);
  assert.deepEqual(f.native.encodeState(), native);
  assert.deepEqual(f.notices(), []);
});

test("Split: Ctrl+A from a Split button makes Split the origin for keys after a peer removes the focused beat", async t => {
  const f = await enter(t);
  document.getElementById("toast-host").dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
  const button = document.querySelector('[data-action="cycle-status"][data-id="r2"]');
  button.focus();
  assert.equal(key(button, "a", { ctrlKey: true }), true);
  assert.deepEqual(selectedIds(), ["r1", "r2", "r3"]);
  delivery(f.native, "forward", ...packets(f.peer, () => written(f.peer.commands.removeRows(["r2"]))));
  await Promise.resolve();
  assert.equal(document.activeElement, document.body);
  assert.deepEqual(selectedIds(), ["r1", "r3"]);
  assert.equal(key(document.body, "Delete"), true);
  agree(f, []);
  assert.deepEqual(f.notices(), []);
  assert.deepEqual(f.actions(), [["2 beats deleted.", "ok", "Undo"]]);
});

test("Split: a selected beat cut copies no paragraph break a peer's heading removal at admission took away", async t => {
  const f = await enter(t, { sections: [{ id: "s1", name: "Scene", firstSceneId: "r2" }] });
  const clipboard = captureCopy(t);
  document.activeElement?.blur();
  selectBeats("r1", "r2");
  const update = packets(f.peer, () => written(f.peer.commands.removeHeading("s1")));
  let calls = 0, live = null;
  const stop = f.beforeCommand(() => {
    if (!calls++) {
      delivery(f.native, "forward", ...update);
      live = f.native.document();
    }
    return true;
  });
  try {
    assert.equal(key(document.body, "x", { ctrlKey: true }), true);
  } finally { stop(); }
  assert.equal(live.sections?.length ?? 0, 0);
  assert.equal(live.rows[1].paragraphStart === true, false);
  const clip = parseBeatPayload(clipboard.get(BEATS_MIME));
  assert.deepEqual(clip.rows.map(row => [row.audioText, row.paragraphStart === true]), [["abcdef", true], ["Other", false]]);
  agree(f, ["Third"]);
});

test("Split: peer text edits beside a large beat selection leave its paint alone", async t => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ id: "b" + i, audioText: "Beat " + i, visualText: "", ...i === 0 ? { paragraphStart: true } : {} }));
  const f = await enter(t, { rows });
  document.activeElement?.blur();
  selectBeats("b1", "b99");
  const style = document.getElementById("scene-selection-style");
  const painted = style.textContent;
  const records = [];
  const watcher = new window.MutationObserver(found => { records.push(...found); });
  watcher.observe(style, { childList: true, characterData: true, subtree: true });
  for (let i = 0; i < 5; i++) {
    delivery(f.native, "forward", ...packets(f.peer, () => edit(f.peer, "b0", 0, 0, "x")));
    await Promise.resolve();
  }
  assert.equal(audio(app())[0], "xxxxxBeat 0");
  assert.equal(selectedIds().length, 99);
  await new Promise(resolve => setImmediate(resolve));
  records.push(...watcher.takeRecords());
  watcher.disconnect();
  assert.equal(records.length, 0);
  assert.equal(style.textContent, painted);
  delivery(f.native, "forward", ...packets(f.peer, () => written(f.peer.commands.removeRows(["b99"]))));
  await Promise.resolve();
  assert.equal(selectedIds().length, 98);
  assert.doesNotMatch(style.textContent, /data-id="b99"/);
});

test("Split: a peer removal of the selection's anchor repaints at once and Shift-click extends from a surviving beat", async t => {
  const f = await enter(t);
  document.activeElement?.blur();
  selectBeats("r2", "r3");
  delivery(f.native, "forward", ...packets(f.peer, () => written(f.peer.commands.removeRows(["r2"]))));
  await Promise.resolve();
  assert.deepEqual(audio(app()), ["abcdef", "Third"]);
  const painted = document.getElementById("scene-selection-style").textContent;
  assert.doesNotMatch(painted, /data-id="r2"/);
  assert.match(painted, /data-id="r3"/);
  for (const type of ["mousedown", "mouseup", "click"]) {
    f.cell("r1").dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, shiftKey: true }));
  }
  assert.deepEqual(selectedIds(), ["r1", "r3"]);
});

test("Split: a selected beat cut copies a peer edit that arrives at admission", async t => {
  const f = await enter(t);
  const clipboard = captureCopy(t);
  document.activeElement?.blur();
  selectBeats("r2", "r3");
  const update = packets(f.peer, () => edit(f.peer, "r2", 5, 5, "!"));
  let calls = 0;
  const stop = f.beforeCommand(() => {
    if (!calls++) delivery(f.native, "forward", ...update);
    return true;
  });
  try {
    assert.equal(key(document.body, "x", { ctrlKey: true }), true);
  } finally { stop(); }
  assert.equal(calls, 1);
  assert.deepEqual(clipCells(clipboard), [["Other!", "Scene"], ["Third", "Final"]]);
  agree(f, ["abcdef"]);
  history(document.body);
  agree(f, ["abcdef", "Other!", "Third"]);
  assert.deepEqual(f.notices(), []);
  assert.deepEqual(f.actions(), [["2 beats cut.", "ok", "Undo"]]);
});

function asyncClipboard(t, outcome = "written") {
  const exec = Object.getOwnPropertyDescriptor(document, "execCommand");
  Object.defineProperty(document, "execCommand", { configurable: true, value: () => false });
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const item = Object.getOwnPropertyDescriptor(window, "ClipboardItem");
  delete window.ClipboardItem;
  const texts = [];
  let finish = () => {};
  const write = text => new Promise((resolve, reject) => {
    texts.push(text);
    finish = () => { if (outcome === "written") resolve(); else reject(new Error("denied")); };
  });
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write: () => write(null), writeText: write } });
  t.after(() => {
    if (exec) Object.defineProperty(document, "execCommand", exec); else delete document.execCommand;
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard); else delete navigator.clipboard;
    if (item) Object.defineProperty(window, "ClipboardItem", item);
  });
  return { texts, finish: async () => { finish(); await new Promise(resolve => setImmediate(resolve)); } };
}

function cutBeats(f, route) {
  if (route === "keyboard") { assert.equal(key(document.body, "x", { ctrlKey: true }), true); return; }
  f.cell("r2").dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  document.querySelector('#scene-menu [data-scene-action="cut"]').click();
}

for (const route of ["keyboard", "menu"]) {
  test(`Split: a selected beat cut through ${route} writes the async clipboard and removes the beats when copy is unavailable`, async t => {
    const f = await enter(t);
    const before = structuredClone(app());
    const clip = asyncClipboard(t);
    document.activeElement?.blur();
    selectBeats("r2", "r3");
    let calls = 0;
    const stop = f.beforeCommand(() => { calls++; return true; });
    try {
      cutBeats(f, route);
      assert.equal(clip.texts.length, 1);
      assert.match(clip.texts[0], /Other[\s\S]*Third/);
      agree(f, ["abcdef", "Other", "Third"]);
      await clip.finish();
    } finally { stop(); }
    assert.equal(calls, 2);
    assert.deepEqual(f.notices(), []);
    assert.deepEqual(f.actions(), [["2 beats cut.", "ok", "Undo"]]);
    assert.deepEqual(selectedIds(), []);
    agree(f, ["abcdef"]);
    assert.deepEqual(openCopy(t, f.native.encodeState(), "Reader").document(), app());
    assert.deepEqual(f.peer.commands.undo(), { kind: "unchanged" });
    history(document.body);
    agree(f, ["abcdef", "Other", "Third"]);
    assert.deepEqual(cells(app()), cells(before));
    history(document.body, true);
    agree(f, ["abcdef"]);
    assert.deepEqual(f.notices(), []);
  });
}

test("Split: async Cut keeps a peer's newly joined empty beat even when the clipboard text is unchanged", async t => {
  const f = await enter(t, { legacy: true, rows: [...source, { id: "r4", audioText: "", visualText: "" }] });
  written(f.peer.commands.joinRow("r3", "r2", " "));
  send(f.peer, f.native);
  await Promise.resolve();
  const clip = asyncClipboard(t);
  document.activeElement?.blur();
  selectBeats("r2");
  cutBeats(f, "keyboard");
  delivery(f.native, "forward", ...packets(f.peer, () => written(f.peer.commands.joinRow("r4", "r3", ""))));
  await clip.finish();
  assert.match(clip.texts[0], /Other/);
  assert.deepEqual(f.notices(), [["1 beat copied but not cut, because someone changed them meanwhile.", "warn"]]);
  assert.deepEqual(f.actions(), []);
  assert.deepEqual(selectedIds(), ["r2"]);
  agree(f, ["abcdef", "Other Third"]);
  assert.deepEqual(f.native.readRow("r2").members, ["r2", "r3", "r4"]);
  assert.deepEqual(f.native.commands.undo(), { kind: "unchanged" });
});

test("Split: an async clipboard cut leaves the beats when a peer changes one before the write finishes", async t => {
  const f = await enter(t);
  const clip = asyncClipboard(t);
  document.activeElement?.blur();
  selectBeats("r2", "r3");
  cutBeats(f, "keyboard");
  delivery(f.native, "forward", ...packets(f.peer, () => edit(f.peer, "r2", 5, 5, "!")));
  await clip.finish();
  assert.doesNotMatch(clip.texts[0], /Other!/);
  assert.deepEqual(f.notices(), [["2 beats copied but not cut, because someone changed them meanwhile.", "warn"]]);
  assert.deepEqual(f.actions(), []);
  assert.deepEqual(selectedIds(), ["r2", "r3"]);
  agree(f, ["abcdef", "Other!", "Third"]);
  assert.deepEqual(f.native.commands.undo(), { kind: "unchanged" });
});

test("Split: an async clipboard cut goes ahead past a peer edit to another beat, and its Undo keeps that edit", async t => {
  const f = await enter(t);
  const clip = asyncClipboard(t);
  document.activeElement?.blur();
  selectBeats("r2", "r3");
  cutBeats(f, "menu");
  delivery(f.native, "forward", ...packets(f.peer, () => edit(f.peer, "r1", 0, 0, "Y")));
  await clip.finish();
  assert.deepEqual(f.actions(), [["2 beats cut.", "ok", "Undo"]]);
  agree(f, ["Yabcdef"]);
  f.runAction(0);
  agree(f, ["Yabcdef", "Other", "Third"]);
  assert.deepEqual(f.notices(), []);
});

for (const mode of ["capability", "hold", "denied"]) {
  test(`Split: an async clipboard cut changes nothing when ${mode === "denied" ? "the write is denied" : "the removal is refused, " + mode}`, async t => {
    const f = await enter(t);
    const before = structuredClone(app()), native = f.native.encodeState();
    const clip = asyncClipboard(t, mode === "denied" ? "denied" : "written");
    document.activeElement?.blur();
    selectBeats("r2", "r3");
    const release = mode === "capability" ? f.refuseEdit() : mode === "hold" ? f.hold() : () => {};
    try {
      cutBeats(f, "keyboard");
      await clip.finish();
    } finally { release(); }
    assert.equal(clip.texts.length, mode === "denied" ? 1 : 0);
    assert.deepEqual(f.notices(), [mode === "denied" ? ["Could not reach the clipboard.", "warn"] : warning]);
    assert.deepEqual(f.actions(), []);
    assert.deepEqual(selectedIds(), ["r2", "r3"]);
    assert.deepEqual(app(), before);
    assert.deepEqual(f.native.encodeState(), native);
  });
}

test("Split: the shared delete notice's Undo refuses once a later local step is made, as standalone does", async t => {
  const f = await enter(t);
  document.activeElement?.blur();
  selectBeats("r2", "r3");
  assert.equal(key(document.body, "Delete"), true);
  agree(f, ["abcdef"]);
  assert.equal(input(f.place("r1", 0), "insertText", "X"), true);
  f.runAction(0);
  assert.deepEqual(f.notices(), [["Something else has changed since — Ctrl+Z undoes one step at a time.", "warn"]]);
  agree(f, ["Xabcdef"]);
  history(f.cell("r1"));
  agree(f, ["abcdef"]);
  history(f.cell("r1"));
  agree(f, ["abcdef", "Other", "Third"]);
});

test("Split: the shared delete notice's Undo takes back only that removal past a peer edit and after undo and redo", async t => {
  const f = await enter(t);
  document.activeElement?.blur();
  selectBeats("r2");
  assert.equal(key(document.body, "Delete"), true);
  selectBeats("r3");
  assert.equal(key(document.body, "Delete"), true);
  agree(f, ["abcdef"]);
  assert.deepEqual(f.actions(), [["1 beat deleted.", "ok", "Undo"], ["1 beat deleted.", "ok", "Undo"]]);
  history(document.body);
  agree(f, ["abcdef", "Third"]);
  history(document.body, true);
  agree(f, ["abcdef"]);
  delivery(f.native, "forward", ...packets(f.peer, () => edit(f.peer, "r1", 0, 0, "Y")));
  await Promise.resolve();
  f.runAction(1);
  agree(f, ["Yabcdef", "Third"]);
  f.runAction(0);
  agree(f, ["Yabcdef", "Other", "Third"]);
  assert.deepEqual(f.notices(), []);
});

for (const order of ["at admission", "before the press"]) {
  test(`Split: a peer removal of one selected beat ${order} keeps the surviving beat selected`, async t => {
    const f = await enter(t);
    document.activeElement?.blur();
    selectBeats("r2", "r3");
    const update = packets(f.peer, () => written(f.peer.commands.removeRows(["r3"])));
    if (order === "before the press") {
      delivery(f.native, "forward", ...update);
      await Promise.resolve();
      assert.deepEqual(audio(app()), ["abcdef", "Other"]);
      assert.deepEqual(selectedIds(), ["r2"]);
      assert.equal(document.body.classList.contains("has-scene-selection"), true);
      assert.equal(key(document.body, "Delete"), true);
      agree(f, ["abcdef"]);
      assert.deepEqual(f.notices(), []);
      assert.deepEqual(f.actions(), [["1 beat deleted.", "ok", "Undo"]]);
    } else {
      let calls = 0;
      const stop = f.beforeCommand(() => {
        if (!calls++) delivery(f.native, "forward", ...update);
        return true;
      });
      try {
        assert.equal(key(document.body, "Delete"), true);
      } finally { stop(); }
      assert.deepEqual(f.notices(), [warning]);
      await Promise.resolve();
      agree(f, ["abcdef", "Other"]);
      assert.deepEqual(selectedIds(), ["r2"]);
      assert.equal(document.body.classList.contains("has-scene-selection"), true);
      assert.equal(key(document.body, "Delete"), true);
      agree(f, ["abcdef"]);
      assert.deepEqual(f.notices(), [warning]);
      assert.deepEqual(f.actions(), [["1 beat deleted.", "ok", "Undo"]]);
    }
    history(document.body);
    agree(f, ["abcdef", "Other"]);
  });
}

const refusalGestures = [
  ["Ctrl+Enter", f => () => assert.equal(key(f.place("r1", 3), "Enter", { ctrlKey: true }), true)],
  ["Alt+Enter", f => () => assert.equal(key(f.place("r1", 3), "Enter", { altKey: true }), true)],
  ["add bar", () => () => document.querySelector(".add-row-bar [data-action=add-row]").click()],
  ["scene menu", () => () => document.querySelector('[data-section-id="s1"] [data-section-action="remove"]').click()],
  ["status chip", () => () => document.querySelector('[data-action="cycle-status"][data-id="r1"]').click()],
  ["Filmed", () => () => setBeatFilmed("r1", true)],
  ["Filmed box", (_f, t) => {
    openProductionPanel();
    document.querySelector('#production-modes [data-group="cat"]').click();
    document.querySelector('#production-modes [data-group="prep"]').click();
    t.after(() => document.getElementById("production-close").click());
    const selector = '.prep-film-input[data-row="r1"]';
    if (!document.querySelector(selector)) document.querySelector(".prep-scene-head").click();
    const filmed = document.querySelector(selector);
    assert.ok(filmed);
    assert.equal(filmed.checked, false);
    return () => filmed.click();
  }],
  ["read-time", () => {
    document.querySelector('.row-read[data-id="r1"]').click();
    const box = document.querySelector(".row-read-input");
    box.value = "42";
    return () => assert.equal(key(box, "Enter"), true);
  }],
  ["rundown target", () => () => setTargetLength(90)],
  ["title target", () => {
    promptForTarget();
    const box = document.getElementById("target-input");
    box.value = "2:00";
    return () => assert.equal(key(box, "Enter"), true);
  }],
  ["title WPM", () => {
    promptForWpm();
    document.getElementById("wpm-input").value = "180";
    return () => document.getElementById("wpm-save").click();
  }]
];

const nativeCallerWrites = new Map([
  ["Ctrl+Enter", () => assert.deepEqual(audio(app()), ["abcdef", "", "Other", "Third"])],
  ["Alt+Enter", () => assert.deepEqual(audio(app()), ["abc", "def", "Other", "Third"])],
  ["add bar", () => assert.deepEqual(audio(app()), ["abcdef", "Other", "Third", ""])],
  ["scene menu", () => assert.equal(app().sections, undefined)],
  ["status chip", () => assert.equal(app().rows[0].status, "ready")],
  ["Filmed", () => assert.equal(app().rows[0].status, "shot")],
  ["Filmed box", () => assert.equal(app().rows[0].status, "shot")],
  ["read-time", () => assert.equal(app().rows[0].lengthSeconds, 42)],
  ["rundown target", () => assert.equal(app().targetSeconds, 90)],
  ["title target", () => assert.equal(app().targetSeconds, 120)],
  ["title WPM", () => assert.equal(app().wordsPerMinute, 180)]
]);
const listenerWarning = ["Held by the listener.", "warn"];

for (const [name, prepare] of refusalGestures) for (const mode of ["allowed", "capability", "hold", "silent", "announced"]) {
  test(`Native caller admission: ${name}, ${mode}`, async t => {
    const f = await enter(t, { sections: [{ id: "s1", name: "Scene", firstSceneId: "r2" }], wordsPerMinute: 150 });
    const action = t.mock.method(notices, "showAction");
    const act = prepare(f, t);
    let calls = 0;
    const stop = f.beforeCommand(() => {
      calls++;
      if (mode === "silent") return false;
      if (mode !== "announced") return true;
      notices.show(...listenerWarning);
      return SHARED_ADMISSION_ANNOUNCED;
    });
    const release = mode === "capability" ? f.refuseEdit() : mode === "hold" ? f.hold() : () => {};
    const before = structuredClone(app()), native = f.native.encodeState(), peer = f.peer.encodeState();
    const sizes = undoOwner().sizes();
    try {
      act();
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(undoOwner().sizes(), sizes);
      assert.equal(action.mock.callCount(), 0);
      const verifyWrite = nativeCallerWrites.get(name);
      const preflight = name === "scene menu" && mode === "capability";
      const filmedNotice = name === "Filmed box" ? [["Beat marked as Filmed", "ok"]] : [];
      assert.equal(calls, mode === "hold" || preflight ? 0 : 1);
      if (mode === "allowed" && verifyWrite) {
        verifyWrite();
        assert.deepEqual(f.notices(), filmedNotice);
        send(f.native, f.peer);
        assert.deepEqual(f.native.document(), app());
        assert.deepEqual(f.peer.document(), app());
        return;
      }
      const expected = mode === "announced" ? name === "Alt+Enter" ? [listenerWarning, warning] : [listenerWarning]
        : preflight || (!verifyWrite && (mode === "hold" || mode === "silent")) ? [] : [warning];
      assert.deepEqual(f.notices(), [...expected, ...filmedNotice]);
      assert.deepEqual(app(), before);
      assert.deepEqual(f.native.document(), before);
      assert.deepEqual(f.peer.document(), before);
      assert.deepEqual(f.native.encodeState(), native);
      assert.deepEqual(f.peer.encodeState(), peer);
    } finally { release(); stop(); }
    for (const copy of [f.native, f.peer]) {
      assert.deepEqual(copy.commands.undo(), { kind: "unchanged" });
      assert.deepEqual(copy.commands.redo(), { kind: "unchanged" });
    }
  });
}

for (const alreadyAnnounced of [false, true]) {
  test(`Split: Remove confirmation admits the command once and warns once, already announced=${alreadyAnnounced}`, async t => {
    const f = await enter(t, { renderNotices: true });
    const before = structuredClone(app()), nativeBefore = f.native.encodeState(), peerBefore = f.peer.encodeState();
    const standaloneHistory = undoOwner().sizes();
    const button = removeButton("r2");
    assert.deepEqual(cells(app())[1], ["r2", "Other", "Scene"]);
    button.click();
    assert.equal(button.classList.contains("armed"), true);
    assert.deepEqual(f.notices(), []);
    let admitted = 0;
    const stop = f.beforeCommand(() => {
      admitted++;
      if (!alreadyAnnounced) return false;
      notices.show(...warning);
      return SHARED_ADMISSION_ANNOUNCED;
    });
    try {
      button.click();
      await Promise.resolve();
      assert.equal(admitted, 1);
      assert.deepEqual(f.notices(), [warning]);
      assert.deepEqual(app(), before);
      assert.deepEqual(f.native.document(), before);
      assert.deepEqual(f.peer.document(), before);
      assert.deepEqual(f.native.encodeState(), nativeBefore);
      assert.deepEqual(f.peer.encodeState(), peerBefore);
      assert.deepEqual(undoOwner().sizes(), standaloneHistory);
    } finally { stop(); }
    for (const copy of [f.native, f.peer]) {
      assert.deepEqual(copy.commands.undo(), { kind: "unchanged" });
      assert.deepEqual(copy.commands.redo(), { kind: "unchanged" });
    }
  });
}

test("Split: a peer picture before a local deletion stays in the original beat through Undo and Redo", async t => {
  const f = await enter(t, { rows: [{ id: "R1", audioText: "abcdef" }] });
  const ref = { sha256: "c".repeat(64), width: 3, height: 3, mime: "image/png" };
  const at = f.peer.commands.anchorText({ beat: "R1", cell: "narration" }, 2);
  assert.equal(at.kind, "anchored");
  written(f.peer.commands.replaceText(at.range, [{ atom: "image", ref, text: "", marks: {} }]));
  send(f.peer, f.native);
  await Promise.resolve();
  const picture = f.cell("R1").querySelector("img");
  assert.ok(picture);
  const original = app().rows[0].audioText;
  assert.equal(text(f.cell("R1")), "abcdef");
  assert.equal(input(f.place("R1", 4, 5), "deleteContentBackward"), true);
  flush();
  const deleted = app().rows[0].audioText;
  assert.equal(text(f.cell("R1")), "abcef");
  history(f.cell("R1"));
  agree(f, [original]);
  assert.ok(f.cell("R1").querySelector("img"));
  caret(f, "R1", 4, 5);
  history(f.cell("R1"), true);
  agree(f, [deleted]);
  assert.ok(f.cell("R1").querySelector("img"));
  caret(f, "R1", 4);
  assert.deepEqual(f.notices(), []);
});

for (const operation of ["insert", "join"]) {
  test(`Split: Remove arms before draining a held peer ${operation} and checks the beat on confirmation`, async t => {
    const f = await enter(t);
    assert.equal(input(f.place("r1", 6), "insertText", "X"), true);
    const id = operation === "insert" ? written(f.peer.commands.insertAdjacentBeat("r1", "below")).created : null;
    if (operation === "join") written(f.peer.commands.joinRow("r2", "r1", " "));
    send(f.peer, f.native);
    await Promise.resolve();
    const button = removeButton("r2");
    button.click();
    assert.equal(text(f.cell()), "abcdefX");
    assert.equal(button.isConnected, true);
    assert.equal(button.classList.contains("armed"), true);
    assert.equal(document.querySelectorAll("#rows .armed").length, 1);
    assert.deepEqual(audio(app()), ["abcdef", "Other", "Third"]);
    assert.deepEqual(f.notices(), []);
    button.click();
    await Promise.resolve();
    if (operation === "insert") {
      agree(f, ["abcdefX", "", "Third"]);
      assert.deepEqual(app().rows.map(row => row.id), ["r1", id, "r3"]);
      assert.deepEqual(f.notices(), []);
      history(f.cell());
      agree(f, ["abcdefX", "", "Other", "Third"]);
      history(f.cell());
      agree(f, ["abcdef", "", "Other", "Third"]);
    } else {
      agree(f, ["abcdefX Other", "Third"]);
      assert.deepEqual(f.notices(), [warning]);
      history(f.cell());
      agree(f, ["abcdef Other", "Third"]);
    }
    assert.equal(document.querySelectorAll("#rows .armed").length, 0);
  });
}

test("Split: a peer split before the selection requires a new selection for Alt+Enter and Ctrl+Enter", async t => {
  for (const modifiers of [{ altKey: true }, { ctrlKey: true }]) await t.test(JSON.stringify(modifiers), async sub => {
    const f = await enter(sub, { rows: [{ id: "r1", audioText: "abcdefgh" }, ...source.slice(1)] });
    assert.equal(input(f.place("r1", 1), "insertText", "X"), true);
    f.place("r1", 6, 8);
    const id = splitPeer(f.peer, "r1", 4);
    send(f.peer, f.native);
    await Promise.resolve();
    assert.deepEqual(audio(app()), ["abcdefgh", "Other", "Third"]);
    assert.equal(key(f.cell(), "Enter", modifiers), true);
    agree(f, ["aXbcd", "efgh", "Other", "Third"]);
    assert.deepEqual(f.notices(), [stale]);
    assert.equal(key(f.place(id, 1), "Enter", modifiers), true);
    agree(f, modifiers.altKey ? ["aXbcd", "e", "fgh", "Other", "Third"] : ["aXbcd", "efgh", "", "Other", "Third"]);
    history(document.activeElement);
    agree(f, ["aXbcd", "efgh", "Other", "Third"]);
    history(document.activeElement);
    agree(f, ["abcd", "efgh", "Other", "Third"]);
    assert.deepEqual(f.notices(), [stale]);
  });
});

test("Split: Narration and Visual keep focus and local history around peer typing", async t => {
  const f = await enter(t, { rows: [{ id: "r1", audioText: "Hello", visualText: "Look" },
    { id: "r2", audioText: "World", visualText: "Wide" }] });
  const state = expected => {
    agree(f, expected.map(row => row[0]));
    assert.deepEqual(cells(app()), expected.map(([audioText, visualText], i) => ["r" + (i + 1), audioText, visualText]));
  };
  assert.equal(input(f.place("r1", 5), "insertText", "x"), true);
  edit(f.peer, "r1", 0, 0, "Y");
  send(f.peer, f.native);
  await Promise.resolve();
  flush();
  state([["YHellox", "Look"], ["World", "Wide"]]);
  caret(f, "r1", 7);
  assert.equal(input(f.cell(), "insertText", "z"), true);
  flush();
  state([["YHelloxz", "Look"], ["World", "Wide"]]);
  caret(f, "r1", 8);
  history(f.cell());
  state([["YHello", "Look"], ["World", "Wide"]]);
  history(f.cell(), true);
  state([["YHelloxz", "Look"], ["World", "Wide"]]);
  history(f.cell());
  state([["YHello", "Look"], ["World", "Wide"]]);
  assert.equal(input(f.cell(), "insertText", "x"), true);
  flush();
  state([["YHellox", "Look"], ["World", "Wide"]]);

  const visual = () => f.cell("r1", "visualText");
  assert.equal(input(f.place("r1", 4, 4, "visualText"), "insertText", "s"), true);
  state([["YHellox", "Looks"], ["World", "Wide"]]);
  delivery(f.native, "duplicate", ...packets(f.peer, () => edit(f.peer, "r1", 0, 0, "B", "visual")));
  await Promise.resolve();
  state([["YHellox", "BLooks"], ["World", "Wide"]]);
  caret(f, "r1", 6, 6, "visualText");
  assert.equal(input(visual(), "insertText", "!"), true);
  state([["YHellox", "BLooks!"], ["World", "Wide"]]);
  history(visual());
  state([["YHellox", "BLook"], ["World", "Wide"]]);
  assert.equal(input(f.place("r2", 5), "insertText", "a"), true);
  delivery(f.native, "duplicate", ...packets(f.peer, () => edit(f.peer, "r2", 2, 2, "Q")));
  await Promise.resolve();
  flush();
  state([["YHellox", "BLook"], ["WoQrlda", "Wide"]]);
  caret(f, "r2", 7);
  history(f.cell("r2"));
  state([["YHellox", "BLook"], ["WoQrld", "Wide"]]);
  edit(f.peer, "r2", 0, 0, "Z", "visual");
  send(f.peer, f.native);
  await Promise.resolve();
  assert.equal(input(f.place("r2", 5, 5, "visualText"), "insertText", "k"), true);
  state([["YHellox", "BLook"], ["WoQrld", "ZWidek"]]);
  caret(f, "r2", 6, 6, "visualText");
  history(f.cell("r2", "visualText"));
  state([["YHellox", "BLook"], ["WoQrld", "ZWide"]]);
  assert.deepEqual(f.notices(), []);
  land(f, ["YHellox", "WoQrld"]);
  assert.equal(text(visual()), "BLook");
  assert.equal(text(f.cell("r2", "visualText")), "ZWide");
});

test("Writer: leaving Visual by Escape, Close or view switch keys B-roll on all copies", async t => {
  const f = await enter(t, { view: "Writer", rows: source.map(row => ({ ...row, visualText: "" })) });
  const visual = id => {
    f.writer.writerFlowControl().openVisual(id);
    return f.place(id, 0, 0, "visualText");
  };
  const visualText = (expected, names = []) => {
    agree(f, ["abcdef", "Other", "Third"]);
    assert.deepEqual(app().brollShots.map(shot => shot.name).sort(), [...names].sort());
    assert.deepEqual(app().rows.map(row => row.visualText), expected);
  };
  const keyed = name => {
    const shot = app().brollShots.find(shot => shot.name === name);
    assert.ok(shot?.id);
    return `<span class="broll-key" data-broll-id="${shot.id}" contenteditable="false">B-roll:</span> ${name}`;
  };
  const first = visual("r1");
  assert.equal(input(first, "insertText", "B-roll: Close up"), true);
  visualText(["B-roll: Close up", "", ""]);
  key(first, "Escape");
  assert.equal(document.querySelector(".wr-flow-visual-box").hidden, true);
  await new Promise(setImmediate);
  const firstKey = keyed("Close up");
  visualText([firstKey, "", ""], ["Close up"]);
  const late = openCopy(t, f.native.encodeState(), "Reader");
  assert.deepEqual(late.document(), app());
  history(f.root());
  visualText(["B-roll: Close up", "", ""]);
  history(f.root());
  visualText(["", "", ""]);
  history(document.activeElement, true);
  visualText(["B-roll: Close up", "", ""]);
  history(document.activeElement, true);
  visualText([firstKey, "", ""], ["Close up"]);

  assert.equal(input(visual("r2"), "insertText", "B-roll: Mug"), true);
  document.getElementById("wr-close").click();
  assert.equal(document.getElementById("writer").hidden, true);
  await new Promise(setImmediate);
  const secondKey = keyed("Mug");
  visualText([firstKey, secondKey, ""], ["Close up", "Mug"]);
  f.writer.openWriter();
  assert.equal(input(visual("r3"), "insertText", "B-roll: Pour"), true);
  f.writer.closeWriter();
  assert.equal(document.getElementById("writer").hidden, true);
  await new Promise(setImmediate);
  const expected = [firstKey, secondKey, keyed("Pour")];
  visualText(expected, ["Close up", "Mug", "Pour"]);
  assert.deepEqual(f.notices(), []);
  land(f, ["abcdef", "Other", "Third"]);
  assert.deepEqual(app().rows.map(row => row.visualText), expected);
});

for (const order of orders) {
  test(`Split Visual: Tab accepts a person at the caret without consuming following words, ${order}`, async t => {
    const f = await enter(t, {
      rows: [{ ...source[0], visualText: "@Presenter" }, ...source.slice(1)],
      people: [{ id: "p1", name: "Presenter" }]
    });
    const updates = packets(f.peer, () => {
      edit(f.peer, "r2", 0, 0, "P");
      edit(f.peer, "r2", 1, 1, "Q");
    });
    assert.equal(updates.length, 2);
    delivery(f.native, order, ...updates);
    await Promise.resolve();
    assert.deepEqual(f.native.document(), f.peer.document());
    assert.deepEqual(app(), f.peer.document());
    const node = f.place("r1", 1, 1, "visualText");
    const who = currentWhoList();
    t.after(() => who.cancel());
    who.maybeOpen({ inputType: "insertText", data: "@" }, node);
    assert.equal(who.isOpen(node), true);
    assert.equal(document.querySelector("#who-list .who-option").textContent, "Presenter");
    assert.equal(text(node), "@Presenter");
    caret(f, "r1", 1, 1, "visualText");
    const before = app();
    assert.equal(key(node, "Tab"), true);
    assert.equal(who.isOpen(), false);
    const marked = '<span class="who-anchor" data-who="Presenter" contenteditable="false">@Presenter</span>Presenter';
    agree(f, audio(before));
    assert.deepEqual(app(), { ...before, rows: [{ ...before.rows[0], visualText: marked }, ...before.rows.slice(1)] });
    caret(f, "r1", 1, 1, "visualText");
    history(document.activeElement);
    agree(f, audio(before));
    assert.deepEqual(app(), before);
    caret(f, "r1", 1, 1, "visualText");
    assert.deepEqual(f.notices(), []);
  });
}

function transfer(target, type, types) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, type === "drop" ? "dataTransfer" : "clipboardData", { value: {
    files: [], types, getData: format => format === "text/plain" ? "pasted" : "",
    setData: () => assert.fail("Shared transfer unexpectedly wrote to the clipboard")
  } });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

for (const field of ["audioText", "visualText"]) {
  test(`Split ${field}: composing transfers warn per gesture and keep the draft and selection`, async t => {
    const f = await enter(t);
    const node = f.place("r1", 3, 3, field);
    assert.equal(compose(node, "start"), false);
    composePreview(node, "X");
    const before = selectionSnapshot(node), state = f.native.encodeState();
    const plain = ["text/plain"], rich = ["text/plain", "text/html"];
    const refuse = (gesture, expected) => {
      const beforeCount = f.notices().length;
      assert.equal(gesture(), true);
      assert.deepEqual(f.notices().slice(beforeCount), expected ? [expected] : []);
      assert.deepEqual(selectionSnapshot(node), before);
      assert.deepEqual(f.native.encodeState(), state);
    };
    refuse(() => transfer(node, "paste", plain), pending);
    refuse(() => transfer(node, "paste", plain), null);
    refuse(() => input(node, "insertFromPaste"), null);
    refuse(() => transfer(node, "paste", rich), warning);
    refuse(() => transfer(node, "cut", plain), warning);
    refuse(() => transfer(node, "drop", plain), warning);
    refuse(() => transfer(f.cell("r2", field), "drop", plain), warning);
    compose(node, "end", "X");
    agree(f, [field === "audioText" ? "abcXdef" : "abcdef", "Other", "Third"]);
    assert.equal(app().rows[0].visualText, field === "visualText" ? "WidXe" : "Wide");
  });
}

test("Split: Alt+Arrow moves a live beat and replays its caret", async t => {
  const f = await enter(t);
  const node = f.place("r2", 2);
  assert.equal(key(node, "ArrowUp", { altKey: true }), true);
  agree(f, ["Other", "abcdef", "Third"]);
  assert.deepEqual(cells(app()), [["r2", "Other", "Scene"], ["r1", "abcdef", "Wide"], ["r3", "Third", "Final"]]);
  caret(f, "r2", 2);
  assert.equal(key(f.cell("r2"), "ArrowDown", { altKey: true }), true);
  agree(f, ["abcdef", "Other", "Third"]);
  caret(f, "r2", 2);
  assert.deepEqual(f.notices(), []);
});

test("Split: a prefix before the displayed Find match leaves both fields usable and replaces on the first click", async t => {
  const f = await enter(t, { rows: [{ id: "r1", audioText: "green tea" }] });
  assert.equal(appActions.invoke("find", "menu").kind, "ran");
  t.after(() => document.getElementById("find-close").click());
  const find = document.getElementById("find-input"), replace = document.getElementById("replace-input");
  const fields = () => [find.value, replace.value, find.disabled, replace.disabled, document.activeElement];
  const matchCount = () => document.getElementById("find-count").textContent;
  assert.equal(document.activeElement, find);
  find.value = "tea";
  find.dispatchEvent(new window.Event("input", { bubbles: true }));
  replace.value = "pot";
  replace.focus();
  assert.equal(matchCount(), "1 of 1");
  edit(f.peer, "r1", 0, 0, "X");
  send(f.peer, f.native);
  await Promise.resolve();
  agree(f, ["Xgreen tea"]);
  document.getElementById("find-replace").click();
  agree(f, ["Xgreen pot"]);
  assert.deepEqual(fields(), ["tea", "pot", false, false, replace]);
  assert.equal(text(f.cell()), "Xgreen pot");
  assert.deepEqual(f.notices(), []);
  land(f, ["Xgreen pot"]);
  assert.equal(text(f.cell()), "Xgreen pot");
});

const teas = [{ id: "r1", audioText: "tea one" }, { id: "r2", audioText: "tea two" }, { id: "r3", audioText: "tea six" }];

async function findTea(t) {
  const f = await enter(t, { rows: teas });
  assert.equal(appActions.invoke("find", "menu").kind, "ran");
  t.after(() => document.getElementById("find-close").click());
  const find = document.getElementById("find-input");
  find.value = "tea";
  find.dispatchEvent(new window.Event("input", { bubbles: true }));
  document.getElementById("replace-input").value = "pot";
  const count = () => document.getElementById("find-count").textContent;
  return { ...f, count };
}

test("Split: a captured Find search anchors no match until one is held", async t => {
  const f = await enter(t, { rows: teas });
  const anchored = new Set();
  const native = { ...f.native, projectedCaret: (beat, ...rest) => {
    anchored.add(beat);
    return f.native.projectedCaret(beat, ...rest);
  } };
  const find = createNativeEditorFind({ native, session: () => null, input: () => null,
    editAttribution: () => ({}), publish: () => {}, report: assert.fail });
  const matches = teas.map(row => ({ kind: "narration", range: { anchor: beatPos(row.id, 0), head: beatPos(row.id, 3) } }));
  const replace = find.capture(matches, "tea", false);
  assert.deepEqual([...anchored], []);
  replace.hold(1);
  assert.deepEqual([...anchored], ["r2"]);
  assert.equal(replace.indexIn(1, matches), 1);
  assert.deepEqual([...anchored], ["r2"]);
});

test("Split: the current Find match follows a co-writer's edit on both sides of it, then Replace takes that one", async t => {
  const f = await findTea(t);
  document.getElementById("find-next").click();
  assert.equal(f.count(), "2 of 3");
  edit(f.peer, "r2", 0, 0, "tea ");
  edit(f.peer, "r2", 11, 11, " end");
  send(f.peer, f.native);
  await new Promise(resolve => { setTimeout(resolve); });
  assert.equal(f.count(), "3 of 4");
  document.getElementById("find-replace").click();
  agree(f, ["tea one", "tea pot two end", "tea six"]);
});

test("Split: Replace all after a co-writer's edit replaces the matches counted after it", async t => {
  const f = await findTea(t);
  edit(f.peer, "r3", 0, 3, "cup");
  edit(f.peer, "r2", 0, 0, "X");
  send(f.peer, f.native);
  await new Promise(resolve => { setTimeout(resolve); });
  assert.equal(f.count(), "1 of 2");
  document.getElementById("find-replace-all").click();
  agree(f, ["pot one", "Xpot two", "cup six"]);
});

const settledRows = [
  { id: "r1", audioText: "abcdef", visualText: "Wide", status: "todo" },
  { id: "r2", audioText: "Other", visualText: "", status: "todo" },
  { id: "r3", audioText: "Third", visualText: "", status: "todo" }
];
const settledSections = [{ id: "s1", name: "Scene", firstSceneId: "r3" }];
const exchanges = ["local-first", "remote-first"];

function withoutEditStamps(doc) {
  const copy = structuredClone(doc);
  for (const row of copy.rows) {
    delete row.updatedAt;
    delete row.updatedBy;
  }
  return copy;
}

async function enterSettled(t, narration = "abcdef") {
  const f = await enter(t, {
    rows: [{ ...settledRows[0], audioText: narration }, ...settledRows.slice(1)],
    sections: settledSections,
    wordsPerMinute: 150,
    renderNotices: true
  });
  const before = structuredClone(app());
  assert.deepEqual(before.sections, settledSections);
  assert.equal(before.wordsPerMinute, 150);
  assert.equal(before.targetSeconds ?? null, null);
  assert.deepEqual(f.peer.document(), before);
  return { ...f, before };
}

function freshAgreement(f) {
  const fresh = openNativeSession({ kind: "state", state: f.native.encodeState() }, { actor: "Reader", sanitize: sanitizeHtml });
  try {
    assert.deepEqual(f.peer.document(), f.native.document());
    assert.deepEqual(fresh.document(), f.native.document());
  } finally { fresh.close(); }
}

function exchangeSettled(f, order) {
  if (order === "local-first") {
    send(f.native, f.peer);
    send(f.peer, f.native);
  } else {
    send(f.peer, f.native);
    send(f.native, f.peer);
  }
}

for (const order of exchanges) {
  test(`Writer: Redo of a trailing member deletion restores the caret in the joined row, ${order}`, async t => {
    const rows = ["Lead", "aa", "a"].map((audioText, index) => ({ id: "r" + (index + 1), audioText }));
    const f = await enter(t, { rows, view: "Writer" });
    const root = f.place("r3", 0, 1);
    assert.equal(input(root, "deleteContentBackward"), true);
    flush();
    assert.deepEqual(audio(app()), ["Lead", "aa", ""]);
    written(f.peer.commands.joinRow("r3", "r2", " "));
    exchangeSettled(f, order);
    await Promise.resolve();
    agree(f, ["Lead", "aa "]);

    history(root);
    agree(f, ["Lead", "aa a"]);
    caret(f, "r2", 3, 4);
    history(root, true);
    agree(f, ["Lead", "aa "]);
    caret(f, "r2", 3);

    assert.equal(input(root, "insertText", "x"), true);
    flush();
    agree(f, ["Lead", "aa x"]);
    caret(f, "r2", 4);
    history(root);
    agree(f, ["Lead", "aa "]);
    land(f, ["Lead", "aa "]);
  });
}

function settledAgreement(f, order, rows) {
  exchangeSettled(f, order);
  const expected = withoutEditStamps({ ...f.before, rows });
  assert.deepEqual(withoutEditStamps(app()), expected);
  assert.deepEqual(f.native.document(), app());
  freshAgreement(f);
}

function leaveSettled(f) {
  const expected = withoutEditStamps(migrateRows(structuredClone(app())));
  f.place("r3", 0);
  assert.deepEqual(leaveRunningSharedSession(), { ok: true });
  assert.equal(sharedSession(), false);
  assert.equal(f.native.isClosingOrClosed(), true);
  assert.notEqual(app().docId, expected.docId);
  const landed = withoutEditStamps(app());
  assert.deepEqual({ ...landed, docId: expected.docId }, expected);
  f.cell("r3").dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
  assert.deepEqual(listenerInventory(), f.baseline);
}

function draftTyping(f, offset, from = offset + 1, to = from) {
  assert.equal(input(f.place("r1", offset), "insertText", "X"), true);
  const original = f.before.rows[0].audioText;
  const draft = original.slice(0, offset) + "X" + original.slice(offset);
  assert.equal(text(f.cell()), draft);
  assert.deepEqual(app(), f.before);
  f.place("r1", from, to);
  return draft;
}

const narrationOf = (row, audioText) => ({ ...row, audioText });

function freshBeat(f, author, id, audioText, blank = false) {
  assert.ok(id && !f.before.rows.some(row => row.id === id));
  assert.match(id, new RegExp("^r" + author.ydoc.clientID.toString(36) + "-[0-9a-z]+$"));
  return { id, audioText, visualText: "", ...(blank ? { status: "todo" } : {}) };
}

for (const order of exchanges) for (const action of ["arm only", "confirm insert", "confirm join"]) {
  test(`Split settled Remove: ${action}, ${order}`, async t => {
    const f = await enterSettled(t);
    const [first, target, last] = f.before.rows;
    draftTyping(f, 6);
    const joined = action === "confirm join";
    const inserted = joined ? null : freshBeat(f, f.peer, written(f.peer.commands.insertAdjacentBeat("r1", "below")).created, "", true);
    if (joined) written(f.peer.commands.joinRow("r2", "r1", " "));
    const remoteRows = joined ? [narrationOf(first, "abcdef Other"), last] : [first, inserted, target, last];
    send(f.peer, f.native);
    await Promise.resolve();
    assert.deepEqual(app(), f.before);
    const button = removeButton("r2");
    button.click();
    assert.equal(button.isConnected, true);
    assert.equal(removeButton("r2"), button);
    assert.equal(button.classList.contains("armed"), true);
    assert.equal(document.querySelectorAll("#rows .armed").length, 1);
    assert.equal(text(f.cell()), "abcdefX");
    assert.deepEqual(app(), f.before);
    exchangeSettled(f, order);
    assert.deepEqual(withoutEditStamps(f.native.document()), withoutEditStamps({ ...f.before, rows: remoteRows }));
    freshAgreement(f);
    assert.deepEqual(f.notices(), []);
    const typed = narrationOf(first, joined ? "abcdefX Other" : "abcdefX");
    if (action === "arm only") {
      flush();
      settledAgreement(f, order, [typed, inserted, target, last]);
      assert.deepEqual(f.notices(), []);
    } else {
      button.click();
      await Promise.resolve();
      settledAgreement(f, order, joined ? [typed, last] : [typed, inserted, last]);
      assert.equal(removeButton("r2"), null);
      assert.equal(document.querySelectorAll("#rows .armed").length, 0);
      assert.deepEqual(f.notices(), joined ? [warning] : []);
      if (!joined) {
        history(f.cell("r3"));
        settledAgreement(f, order, [typed, inserted, target, last]);
      }
      history(f.cell("r3"));
      settledAgreement(f, order, remoteRows);
      history(f.cell("r3"));
      settledAgreement(f, order, remoteRows);
      assert.deepEqual(f.notices(), joined ? [warning] : []);
    }
    leaveSettled(f);
  });
}

const typedOffsets = { before: [1, 3, 7], inside: [4, 2, 7], after: [7, 2, 6] };
const peerOffsets = { before: 0, inside: 3, after: 8 };
const untypedText = { before: "Zabcdefgh", inside: "abcZdefgh", after: "abcdefghZ" };
const mergedText = {
  before: ["ZaXbcdefgh", "aXbcZdefgh", "aXbcdefghZ"],
  inside: ["ZabcdXefgh", "abcZdXefgh", "abcdXefghZ"],
  after: ["ZabcdefgXh", "abcZdefgXh", "abcdefgXhZ"]
};
const splitText = { before: ["aXb", "gh"], inside: ["ab", "gh"], after: ["ab", "gXh"] };

function pasteSettled(f, payload) {
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    types: [BEATS_MIME, "text/plain"],
    getData: type => type === BEATS_MIME ? payload.json : type === "text/plain" ? payload.text : ""
  } });
  f.cell().dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
}

for (const order of exchanges) for (const [typed, offsets] of Object.entries(typedOffsets)) {
  for (const [index, [peer, offset]] of Object.entries(peerOffsets).entries()) for (const caller of ["Alt+Enter", "Ctrl+Enter", "beat paste"]) {
    test(`Split settled offsets: ${caller}, typing ${typed}, peer ${peer}, ${order}`, async t => {
      const f = await enterSettled(t, "abcdefgh");
      const [first, other, last] = f.before.rows;
      const payload = buildBeatPayload(f.before, ["r2"], {});
      const draft = draftTyping(f, ...offsets);
      edit(f.peer, "r1", offset, offset, "Z");
      send(f.peer, f.native);
      await Promise.resolve();
      assert.deepEqual(app(), f.before);
      assert.deepEqual(withoutEditStamps(f.native.document()), withoutEditStamps({
        ...f.before, rows: [narrationOf(first, untypedText[peer]), other, last]
      }));
      const refused = caller === "beat paste";
      if (refused) {
        const selection = selectionSnapshot(f.cell());
        const bytes = f.native.encodeState();
        pasteSettled(f, payload);
        assert.deepEqual(f.notices(), [warning]);
        assert.deepEqual(selectionSnapshot(f.cell()), selection);
        assert.equal(text(f.cell()), draft);
        assert.deepEqual(app(), f.before);
        assert.deepEqual(f.native.encodeState(), bytes);
        flush();
      } else {
        assert.equal(key(f.cell(), "Enter", caller === "Alt+Enter" ? { altKey: true } : { ctrlKey: true }), true);
        assert.deepEqual(f.notices(), []);
      }
      const typedRows = [narrationOf(first, mergedText[typed][index]), other, last];
      let finalRows = typedRows;
      if (!refused) {
        const [head, tail] = splitText[typed];
        const left = caller === "Ctrl+Enter" ? mergedText[typed][index] : peer === "before" ? "Z" + head : head;
        const right = caller === "Ctrl+Enter" ? "" : peer === "after" ? tail + "Z" : tail;
        finalRows = [narrationOf(first, left), freshBeat(f, f.native, app().rows[1].id, right, caller === "Ctrl+Enter"), other, last];
      }
      settledAgreement(f, order, finalRows);
      if (!refused) {
        history(f.cell("r3"));
        settledAgreement(f, order, typedRows);
      }
      const remoteRows = [narrationOf(first, untypedText[peer]), other, last];
      history(f.cell("r3"));
      settledAgreement(f, order, remoteRows);
      history(f.cell("r3"));
      settledAgreement(f, order, remoteRows);
      history(f.cell("r3"), true);
      settledAgreement(f, order, typedRows);
      if (!refused) {
        history(f.cell("r3"), true);
        settledAgreement(f, order, finalRows);
      }
      history(f.cell("r3"), true);
      settledAgreement(f, order, finalRows);
      assert.deepEqual(f.notices(), refused ? [warning] : []);
      leaveSettled(f);
    });
  }
}

for (const order of exchanges) test(`Split settled prefix: Alt+Enter leaves Zab and ef, ${order}`, async t => {
  const f = await enterSettled(t);
  const [first, other, last] = f.before.rows;
  draftTyping(f, 3, 2, 5);
  edit(f.peer, "r1", 0, 0, "Z");
  send(f.peer, f.native);
  assert.deepEqual(app(), f.before);
  assert.equal(key(f.cell(), "Enter", { altKey: true }), true);
  settledAgreement(f, order, [narrationOf(first, "Zab"), freshBeat(f, f.native, app().rows[1].id, "ef"), other, last]);
  assert.deepEqual(f.notices(), []);
  leaveSettled(f);
});

test("Read-time Ctrl+Z undoes a native length edit and leaves standalone history alone", async t => {
  const f = await enter(t);
  const length = doc => doc.rows.find(row => row.id === "r1").lengthSeconds;
  const before = length(app());
  const standalone = undoOwner().sizes();
  assert.equal(setBeatLength("r1", 42), true);
  await Promise.resolve();
  assert.equal(length(app()), 42);
  const button = document.querySelector('#rows .row-read[data-id="r1"]');
  assert.ok(button);
  button.focus();
  assert.equal(key(button, "z", { ctrlKey: true }), true);
  await Promise.resolve();
  send(f.native, f.peer);
  assert.deepEqual([length(app()), length(f.peer.document())], [before, before]);
  assert.deepEqual(undoOwner().sizes(), standalone);
  assert.deepEqual(f.notices(), []);
});

test("Command refusal notices distinguish silent, previously announced and no-op outcomes", async t => {
  const f = await enter(t);
  const before = f.notices().length;
  sharedRecordCommands.refused({ kind: "rejected", reason: "buffer-pending", notified: true });
  sharedRecordCommands.refused({ kind: "noop" });
  assert.deepEqual(f.notices().slice(before), []);
  sharedRecordCommands.refused({ kind: "rejected", reason: "buffer-pending" });
  assert.deepEqual(f.notices().slice(before), [warning]);
});

test("Split: moving non-contiguous selected beats via keyboard and drag agrees across peers, reopen, and Undo/Redo", async t => {
  const f = await enter(t);
  agree(f, ["abcdef", "Other", "Third"]);
  document.activeElement?.blur();
  document.querySelector('#rows .row[data-id="r1"] .cell-editable[data-field="audioText"]')
    .dispatchEvent(new window.MouseEvent("mousedown", { button: 0, ctrlKey: true, bubbles: true, cancelable: true }));
  document.querySelector('#rows .row[data-id="r3"] .cell-editable[data-field="audioText"]')
    .dispatchEvent(new window.MouseEvent("mousedown", { button: 0, ctrlKey: true, bubbles: true, cancelable: true }));
  assert.deepEqual(selectedIds(), ["r1", "r3"]);

  assert.equal(key(document.body, "ArrowDown", { altKey: true }), true);
  agree(f, ["Other", "abcdef", "Third"]);
  assert.deepEqual(openCopy(t, f.native.encodeState(), "Reader").document(), app());
  assert.deepEqual(selectedIds(), ["r1", "r3"]);

  assert.equal(key(document.body, "ArrowUp", { altKey: true }), true);
  agree(f, ["abcdef", "Third", "Other"]);
  assert.deepEqual(openCopy(t, f.native.encodeState(), "Reader").document(), app());
  assert.deepEqual(selectedIds(), ["r1", "r3"]);

  history(document.body);
  agree(f, ["Other", "abcdef", "Third"]);
  history(document.body);
  agree(f, ["abcdef", "Other", "Third"]);

  document.activeElement?.blur();
  document.querySelector('#rows .row[data-id="r1"] .cell-editable[data-field="audioText"]')
    .dispatchEvent(new window.MouseEvent("mousedown", { button: 0, ctrlKey: true, bubbles: true, cancelable: true }));
  document.querySelector('#rows .row[data-id="r3"] .cell-editable[data-field="audioText"]')
    .dispatchEvent(new window.MouseEvent("mousedown", { button: 0, ctrlKey: true, bubbles: true, cancelable: true }));
  const grip = document.querySelector('#rows .row[data-id="r1"] [data-action="drag-grip"]');
  grip.dispatchEvent(new window.MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true }));
  assert.deepEqual(selectedIds(), ["r1", "r3"]);
  const row1 = document.querySelector('#rows .row[data-id="r1"]');
  const row2 = document.querySelector('#rows .row[data-id="r2"]');
  row1.dispatchEvent(new window.Event("dragstart", { bubbles: true, cancelable: true }));
  row2.classList.add("drop-after");
  row2.dispatchEvent(new window.Event("drop", { bubbles: true, cancelable: true }));
  agree(f, ["Other", "abcdef", "Third"]);
  assert.deepEqual(openCopy(t, f.native.encodeState(), "Reader").document(), app());
  history(document.body);
  agree(f, ["abcdef", "Other", "Third"]);
  history(document.body, true);
  agree(f, ["Other", "abcdef", "Third"]);
  assert.deepEqual(f.notices(), []);
});
