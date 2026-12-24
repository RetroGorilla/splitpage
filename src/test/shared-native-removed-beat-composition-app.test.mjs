import { legacyNativeState } from "./_legacy-native-state.mjs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import * as Y from "yjs";
import { prepareNativeHistoryRestore } from "../adapters/collab/native/restore.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { createSessionCapabilities } from "../application/session/capabilities.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { sanitizeHtml } from "../bootstrap/richtext.ts";
import { readCellSelection } from "../bootstrap/wiring/native-input-range.ts";
import { collaborationState } from "../bootstrap/wiring/collaboration-owner.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { sharedCommandRefusalNotice } from "../bootstrap/wiring/ports/shared-command-notices.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { enterSharedSession, forceLeaveSharedSession, leaveRunningSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { nativeEntrySwitchFixture as entrySwitchFixture } from "../../tests/bootstrap/native-entry-switch-support.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const REMOVED = "Typing was discarded because a peer removed this beat.";
const PENDING = "An edit is still in progress. Finish it before trying again.";
const source = [["r1", "abcdef", ""], ["r2", "Gone words", "Scene"], ["r3", "Last", ""]];
const remaining = [source[0], source[2]];
const kept = word => [source[0], ["r2", word, ""], source[2]];
const keptWithVisual = word => [source[0], ["r2", word, "Scene"], source[2]];
const text = node => node?.textContent.replace(/\u200b/g, "");
const shape = doc => doc.rows.map(row => [row.id, row.audioText, row.visualText]);
const tick = () => new Promise(resolve => { setTimeout(resolve, 0); });
const written = outcome => { assert.equal(outcome.kind, "written"); };
const send = (from, to) => { assert.equal(applyNativePeerUpdate(to, from.encodeState()), true); };
const flush = () => window.dispatchEvent(new window.Event("pagehide"));

async function enter(t, view, legacy = false, rows = source) {
  const fixture = entrySwitchFixture(), show = t.mock.method(notices, "show", () => {});
  const ports = { ...fixture.ports, commandRefused: sharedCommandRefusalNotice(notices) }, writer = writerControls();
  adoptReplacement(migrateRows({ schema: 2, title: "Title", paragraphsDecided: true,
    rows: rows.map(([id, audioText, visualText]) => ({ id, audioText, visualText })) }));
  let local;
  assert.deepEqual(await enterSharedSession(ports, (doc, failed) => {
    const opened = openNativeEditor(ports, doc, failed, legacy ? legacyNativeState(doc) : undefined);
    local = opened.native;
    return opened.backend;
  }), { ok: true });
  const peer = openNativeSession({ kind: "state", state: local.encodeState() }, { actor: "Peer", sanitize: sanitizeHtml });
  t.after(() => {
    if (sharedSession() && !leaveRunningSharedSession().ok) {
      forceLeaveSharedSession();
      const allowed = () => ({ allowed: true });
      adoptReplacement(migrateRows({ title: "Standby", rows: [] }), createSessionCapabilities("standalone", { edit: allowed, comment: allowed }));
    }
    peer.close();
    writer.closeWriter();
    assert.deepEqual(fixture.errors, []);
  });
  if (view === "Writer") writer.openWriter();
  const cell = (id, field = "audioText") => document.querySelector(view === "Split"
    ? `#rows .cell-editable[data-id="${id}"][data-field="${field}"]`
    : field === "audioText" ? `#writer-doc .wr-beat[data-id="${id}"]` : `#writer .wr-flow-visual-text[data-id="${id}"]`);
  const host = (id, field) => view === "Writer" && field !== "visualText" ? document.getElementById("writer-doc") : cell(id, field);
  function place(id, from, to = from, field = "audioText") {
    if (view === "Writer" && field === "visualText" && !cell(id, field)) writer.writerFlowControl().openVisual(id);
    host(id, field).focus();
    setCellSelection(cell(id, field), from, to);
    document.dispatchEvent(new window.Event("selectionchange"));
  }
  function type(id, at, data) {
    place(id, at);
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data });
    host(id).dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  }
  function typeOn(id, data) {
    assert.equal(document.activeElement, host(id));
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data });
    host(id).dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  }
  function compose(id, from, to, word, { field = "audioText", back = "" } = {}) {
    place(id, from, to, field);
    const shown = cell(id, field), target = host(id, field);
    const fire = (kind, data) => target.dispatchEvent(new window.CompositionEvent("composition" + kind, { bubbles: true, cancelable: true, data }));
    assert.equal(fire("start", ""), true);
    if (back) fire("update", back);
    const change = (data, start, end) => {
      fire("update", data);
      setCellSelection(shown, start, end);
      const range = document.getSelection().getRangeAt(0), node = document.createTextNode(data);
      range.deleteContents();
      range.insertNode(node);
      document.getSelection().collapse(node, data.length);
      target.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", data, isComposing: true }));
    };
    change(word, from - back.length, to);
    return { target, change, end: (data = word) => fire("end", data) };
  }
  const receive = change => { written(change); send(peer, local); };
  const addBeat = () => {
    const before = Y.encodeSnapshotV2(Y.snapshot(peer.ydoc));
    const added = peer.commands.insertAdjacentBeat("r1", "below");
    written(added);
    send(peer, local);
    return { id: added.created, restore() {
      assert.equal(applyNativePeerUpdate(peer, prepareNativeHistoryRestore(peer.encodeState(), before).update), true);
      send(peer, local);
    } };
  };
  const said = () => show.mock.calls.map(call => call.arguments[0]);
  async function agree(expected) {
    await tick();
    send(local, peer);
    assert.deepEqual(shape(local.document()), expected, "writer's copy");
    assert.deepEqual(shape(peer.document()), expected, "co-writer's copy");
    assert.deepEqual(shape(currentDocument()), expected, "published script");
    for (const [id] of source) assert.equal(text(cell(id)), expected.find(row => row[0] === id)?.[1], `${view} ${id}`);
  }
  async function carriesOn(expected) {
    await agree(expected);
    const at = peer.commands.anchorText({ beat: "r1", cell: "narration" }, 0);
    receive(peer.commands.typeText(at.range, "Q", {}));
    await tick();
    const grown = value => expected.map(row => row[0] === "r1" ? row.with(1, value + row[1]) : row);
    await agree(grown("Q"));
    type("r1", 1, "!");
    flush();
    await agree(grown("Q!"));
    assert.deepEqual(leaveRunningSharedSession(), { ok: true });
    assert.deepEqual(shape(currentDocument()), grown("Q!"));
  }
  return { local, peer, cell, place, type, typeOn, caret: id => readCellSelection(cell(id)), compose, receive, addBeat, said, agree, carriesOn };
}

const remove = f => { f.receive(f.peer.commands.removeRows(["r2"])); };

for (const view of ["Split", "Writer"]) {
  for (const how of ["composed", "typed"]) test(`${view}: a word being ${how} when a restore removes its beat is offered back once`, async t => {
    const f = await enter(t, view), newer = f.addBeat();
    await tick();
    collaborationState().enter();
    t.after(() => collaborationState().leave());
    const word = how === "composed" ? f.compose(newer.id, 0, 0, "Zebra") : null;
    if (!word) f.type(newer.id, 0, "Zebra");
    newer.restore();
    collaborationState().noteRestore(1);
    await tick();
    if (word) word.end();
    else flush();
    await f.agree(source);
    assert.deepEqual(collaborationState().snapshot().offlineClashes.map(clash => [clash.mine.narration.map(run => run.text).join(""), clash.restore]),
      [["Zebra", true]]);
    assert.deepEqual(f.said(), [REMOVED]);
    f.type("r1", 0, "?");
    flush();
    await f.agree(source.map(row => row[0] === "r1" ? row.with(1, "?" + row[1]) : row));
    assert.equal(collaborationState().snapshot().offlineClashes.length, 1);
  });

  for (const [label, from, to] of [["at the start", 0, 0], ["in the middle", 4, 4], ["at the end", 10, 10], ["over selected words", 0, 4]]) {
    test(`${view}: a word composed ${label} of a beat the co-writer removes is kept once`, async t => {
      const f = await enter(t, view), word = f.compose("r2", from, to, "Zebra");
      remove(f);
      await tick();
      word.end();
      await f.carriesOn(kept("Zebra"));
      assert.deepEqual(f.said(), []);
    });
  }

  for (const [label, at] of [["at the start", 0], ["in the middle", 4], ["at the end", 10]]) {
    for (const how of ["composed", "typed"]) {
      test(`${view}: typing goes on after a word ${how} ${label} of a removed beat`, async t => {
        const f = await enter(t, view);
        const word = how === "composed" ? f.compose("r2", at, at, "Zebra") : null;
        if (!word) f.type("r2", at, "Zebra");
        remove(f);
        await tick();
        if (word) word.end();
        else flush();
        await f.agree(kept("Zebra"));
        assert.deepEqual(f.caret("r2"), { from: 5, to: 5 });
        f.typeOn("r2", "-");
        flush();
        await f.carriesOn(kept("Zebra-"));
        assert.deepEqual(f.said(), []);
      });
    }
  }

  test(`${view}: typing goes on after a word composed in an empty beat the co-writer removes`, async t => {
    const f = await enter(t, view, false, [source[0], ["r2", "", ""], source[2]]), word = f.compose("r2", 0, 0, "Zebra");
    remove(f);
    await tick();
    word.end();
    await f.agree(kept("Zebra"));
    f.typeOn("r2", "-");
    flush();
    await f.carriesOn(kept("Zebra-"));
    assert.deepEqual(f.said(), []);
  });

  if (view === "Writer") for (const at of [0, 4]) test(`${view}: a paste made while composing at ${at} in a removed beat lands after the kept word`, async t => {
    const f = await enter(t, view), word = f.compose("r2", at, at, "Zebra");
    remove(f);
    await tick();
    const paste = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { types: ["text/plain"], files: [], getData: type => type === "text/plain" ? "PASTE" : "" } });
    word.target.dispatchEvent(paste);
    word.end();
    await tick();
    await tick();
    flush();
    await f.carriesOn(kept("ZebraPASTE"));
    assert.deepEqual(f.said(), []);
  });

  test(`${view}: a word kept after moving to another field leaves the caret there`, async t => {
    const f = await enter(t, view), title = document.getElementById(view === "Writer" ? "writer-title" : "doc-title");
    f.compose("r2", 0, 0, "Zebra");
    remove(f);
    title.focus();
    await f.agree(kept("Zebra"));
    assert.equal(document.activeElement, title);
  });

  test(`${view}: one Undo takes back a word kept from a removed beat and nothing else`, async t => {
    const f = await enter(t, view);
    f.type("r1", 6, "?");
    flush();
    const word = f.compose("r2", 10, 10, "Zebra");
    remove(f);
    word.end();
    await tick();
    f.type("r3", 4, "!");
    flush();
    const undo = () => { assert.equal(sharedUndoRoute().actions.undo().ok, true); };
    undo();
    await f.agree([["r1", "abcdef?", ""], ["r2", "Zebra", ""], source[2]]);
    undo();
    await f.agree([["r1", "abcdef?", ""], source[2]]);
    undo();
    await f.agree(remaining);
    assert.deepEqual(f.said(), []);
  });

  test(`${view}: a word kept from a removed beat is back in the beat when the co-writer undoes the removal`, async t => {
    const f = await enter(t, view), word = f.compose("r2", 4, 4, "Zebra");
    remove(f);
    word.end();
    await f.agree(kept("Zebra"));
    f.receive(f.peer.commands.undo());
    await tick();
    const [[, words]] = shape(currentDocument()).filter(row => row[0] === "r2");
    assert.equal(words.split("Zebra").length, 2);
    assert.equal(words.replace("Zebra", ""), "Gone words");
    await f.carriesOn(keptWithVisual(words));
    assert.deepEqual(f.said(), []);
  });

  test(`${view}: a beat removed and brought back during the composition takes the word`, async t => {
    const f = await enter(t, view), word = f.compose("r2", 10, 10, "Zebra");
    remove(f);
    await tick();
    f.receive(f.peer.commands.undo());
    await tick();
    word.end();
    await f.carriesOn(keptWithVisual("Gone wordsZebra"));
    assert.deepEqual(f.said(), []);
  });

  for (const [from, to] of [[5, 5], [0, 5]]) {
    test(`${view}: a word composed in Visual at ${from}-${to} of a removed beat is discarded with one notice`, async t => {
      const f = await enter(t, view), word = f.compose("r2", from, to, "Zebra", { field: "visualText" });
      remove(f);
      word.end();
      await f.carriesOn(remaining);
      assert.deepEqual(f.said(), [REMOVED]);
    });
  }

  test(`${view}: a script without stray beats discards the composed word with one notice`, async t => {
    const f = await enter(t, view, true), word = f.compose("r2", 4, 4, "Zebra");
    f.receive(f.peer.commands.removeRows(["r2", "r3"]));
    word.end();
    await f.carriesOn([source[0]]);
    assert.deepEqual(f.said(), [REMOVED]);
  });

  test(`${view}: a phone keyboard that goes on from the last word keeps the words added to it`, async t => {
    const f = await enter(t, view), word = f.compose("r2", 10, 10, "words", { back: "words" });
    word.change("words and", 5, 10);
    remove(f);
    await tick();
    word.change("words and more", 5, 14);
    word.end("words and more");
    await f.carriesOn(kept(" and more"));
    assert.deepEqual(f.said(), []);
  });

  test(`${view}: a phone keyboard's correction inside a removed word is discarded with one notice`, async t => {
    const f = await enter(t, view), word = f.compose("r2", 10, 10, "wards", { back: "words" });
    remove(f);
    word.end();
    await f.carriesOn(remaining);
    assert.deepEqual(f.said(), [REMOVED]);
  });

  test(`${view}: a word composed inside waiting letters is kept with them`, async t => {
    const f = await enter(t, view);
    f.type("r2", 10, "x");
    const word = f.compose("r2", 11, 11, "Zebra");
    remove(f);
    word.end();
    await f.carriesOn(kept("xZebra"));
    assert.deepEqual(f.said(), []);
  });

  test(`${view}: a cancelled composition in a removed beat writes nothing and says nothing`, async t => {
    const f = await enter(t, view), word = f.compose("r2", 4, 4, "Zebra");
    remove(f);
    word.change("", 4, 9);
    word.end("");
    await f.carriesOn(remaining);
    assert.deepEqual(f.said(), []);
  });

  test(`${view}: a phone keyboard's added words follow a beat the co-writer joins`, async t => {
    const f = await enter(t, view), word = f.compose("r2", 10, 10, "words", { back: "words" });
    word.change("words more", 5, 10);
    f.receive(f.peer.commands.joinRow("r2", "r1", " "));
    word.end("words more");
    await tick();
    send(f.local, f.peer);
    assert.deepEqual(shape(f.peer.document()).map(row => row[1]), ["abcdef Gone words more", "Last"]);
    assert.deepEqual(shape(currentDocument()), shape(f.peer.document()));
    assert.deepEqual(f.said(), []);
    assert.deepEqual(leaveRunningSharedSession(), { ok: true });
  });

  test(`${view}: moving to another field ends the composition and keeps the word`, async t => {
    const f = await enter(t, view);
    f.compose("r2", 10, 10, "Zebra");
    remove(f);
    document.getElementById(view === "Writer" ? "writer-title" : "doc-title").focus();
    await f.carriesOn(kept("Zebra"));
    assert.deepEqual(f.said(), []);
  });

  test(`${view}: Leave and closing the tab wait for the word, then work`, async t => {
    const f = await enter(t, view), word = f.compose("r2", 10, 10, "Zebra");
    remove(f);
    await tick();
    assert.deepEqual(leaveRunningSharedSession(), { ok: false, reason: "native-input-pending" });
    flush();
    const closing = new window.Event("beforeunload", { cancelable: true });
    window.dispatchEvent(closing);
    assert.equal(closing.defaultPrevented, true);
    assert.deepEqual(shape(f.local.document()), remaining);
    word.end();
    assert.deepEqual(leaveRunningSharedSession(), { ok: true });
    assert.deepEqual(shape(currentDocument()), kept("Zebra"));
  });

  test(`${view}: a split command pressed during the composition leaves the word to be kept`, async t => {
    const f = await enter(t, view), word = f.compose("r2", 10, 10, "Zebra");
    remove(f);
    await tick();
    word.target.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter", altKey: view === "Split" }));
    word.end();
    await f.carriesOn(kept("Zebra"));
    assert.deepEqual(f.said().filter(message => message !== PENDING), []);
  });

  test(`${view}: a title being composed while a beat is removed keeps its word`, async t => {
    const f = await enter(t, view), title = document.getElementById(view === "Writer" ? "writer-title" : "doc-title");
    title.focus();
    title.setSelectionRange(5, 5);
    const fire = (kind, data) => title.dispatchEvent(new window.CompositionEvent("composition" + kind, { bubbles: true, cancelable: true, data }));
    fire("start", "");
    title.value = "TitleZebra";
    title.setSelectionRange(10, 10);
    remove(f);
    fire("end", "Zebra");
    await f.agree(remaining);
    for (const doc of [f.local.document(), f.peer.document(), currentDocument()]) assert.equal(doc.title, "TitleZebra");
    assert.deepEqual(f.said(), []);
    await f.carriesOn(remaining);
  });
}
