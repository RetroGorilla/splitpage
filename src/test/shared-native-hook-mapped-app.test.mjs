import assert from "node:assert/strict";
import { after, test } from "node:test";
import { decodeStateVector, encodeStateAsUpdate, encodeStateVector } from "yjs";
import { bootApp, closeApp, rewireApp } from "./_app-boot.mjs";
import { startApp, stopApp } from "../bootstrap/app.ts";
import { startupReady } from "../application/startup-signal.ts";
import { createSessionCapabilities } from "../application/session/capabilities.ts";
import { adoptReplacement, currentDocument, noteSessionEdit, runCommand, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { appActions } from "../bootstrap/wiring/ports/actions.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { flushDraftNow } from "../bootstrap/wiring/recovery-owners.ts";
import { useDesktopForTest, restoreDesktop } from "../adapters/desktop/desktop-port.ts";
import { setHome } from "../bootstrap/wiring/location-owner.ts";
import { confirmSavedNow } from "../bootstrap/wiring/save-owners.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { enterSharedSession, forceLeaveSharedSession, leaveRunningSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { createNativeTestPeer } from "../bootstrap/wiring/shared-native-test-peer.ts";
import { sanitizeHtml } from "../bootstrap/richtext.ts";
import { nativeEntrySwitchFixture as entrySwitchFixture } from "../../tests/bootstrap/native-entry-switch-support.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { posToDom } from "../features/common/cell-dom.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));

const registrations = new Map();
const events = window.EventTarget.prototype;
const add = events.addEventListener, remove = events.removeEventListener;
const inventory = () => [...registrations].flatMap(([slot, listeners]) => listeners.size ? [[slot, listeners.size]] : []).sort();
function observeListener(target, type, listener, options, adding) {
  if ((target !== window && target !== document) || !listener) return;
  const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
  const slot = JSON.stringify([target === window ? "window" : "document", type, capture]);
  if (!registrations.has(slot)) registrations.set(slot, new Set());
  if (adding) registrations.get(slot).add(listener);
  else registrations.get(slot).delete(listener);
}
events.addEventListener = function (type, listener, options) {
  observeListener(this, type, listener, options, true);
  return add.call(this, type, listener, options);
};
events.removeEventListener = function (type, listener, options) {
  observeListener(this, type, listener, options, false);
  return remove.call(this, type, listener, options);
};

await bootApp();
after(() => {
  closeApp();
  events.addEventListener = add;
  events.removeEventListener = remove;
});

const hook = () => window.__sharedTest;
const rows = doc => doc.rows.map(row => [row.id, row.audioText, row.visualText ?? ""]);
const snapshot = doc => JSON.parse(JSON.stringify(doc));
const script = [{ id: "r1", audioText: "Hello", visualText: "Look" }, { id: "r2", audioText: "World", visualText: "" }];
const initial = [["r1", "Hello", "Look"], ["r2", "World", ""]];
const root = () => document.getElementById("writer-doc");
const beat = id => root().querySelector(`.wr-beat[data-id="${id}"]`);
const painted = id => beat(id)?.textContent.replaceAll("\u200b", "");
const warnings = () => [...document.querySelectorAll("#toast-host .toast.warn")].map(toast => toast.textContent);
const tick = async () => { await Promise.resolve(); await Promise.resolve(); };

function installScript(given) {
  adoptReplacement(migrateRows({ title: "Mapped script", rows: structuredClone(given) }));
  setHome("none");
  confirmSavedNow();
}

function openWriter(t) {
  const writer = writerControls();
  writer.openWriter();
  t.after(() => writerControls().closeWriter());
}

function cleanup() {
  if (!sharedSession() || leaveRunningSharedSession().ok) return;
  forceLeaveSharedSession();
  if (!sharedSession()) return;
  const allowed = () => ({ allowed: true });
  adoptReplacement(migrateRows({ title: "Standby", rows: [] }),
    createSessionCapabilities("standalone", { edit: allowed, comment: allowed }));
}

async function enterHook(t, given = script, writer = false) {
  installScript(given);
  t.after(cleanup);
  if (writer) openWriter(t);
  assert.deepEqual(await hook().enter(), { ok: true });
}

async function enterNative(t, given = script, writer = false, now = () => 0) {
  const fixture = entrySwitchFixture(), ports = { ...fixture.ports, now };
  installScript(given);
  t.after(() => {
    cleanup();
    assert.deepEqual(fixture.errors, []);
  });
  if (writer) openWriter(t);
  let native;
  assert.deepEqual(await enterSharedSession(ports, (doc, failed) => {
    const opened = openNativeEditor(ports, doc, failed);
    native = opened.native;
    return opened.backend;
  }), { ok: true });
  return native;
}

function replica(t, source) {
  const native = openNativeSession({ kind: "state", state: source.encodeState() }, { actor: "Peer", sanitize: sanitizeHtml });
  t.after(() => native.close());
  return native;
}

function stream(native) {
  const updates = [];
  native.subscribeLocalUpdates(bytes => updates.push(bytes));
  return updates;
}

function deliver(target, ...updates) {
  for (const update of updates) assert.equal(applyNativePeerUpdate(target, update), true);
}

function anchor(native, beat, from, to = from, cell = "narration") {
  const anchored = native.commands.anchorText({ beat, cell }, from, to);
  assert.equal(anchored.kind, "anchored");
  return anchored.range;
}

function type(native, beat, offset, text, cell) {
  return native.commands.typeText(anchor(native, beat, offset, offset, cell), text, {});
}

function input(target, inputType, data, range) {
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
  if (range) Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function writerEnd(id) {
  root().focus();
  setCellSelection(beat(id), beat(id).textContent.length);
  document.dispatchEvent(new window.Event("selectionchange"));
  return beat(id);
}

function assertCopies(expected, ...copies) {
  assert.deepEqual(rows(currentDocument()), expected);
  for (const copy of copies) assert.deepEqual(rows(copy.document()), expected);
}

test("native test peer delivers the standing writer's original packets and closes both owned sessions", async t => {
  const app = await enterNative(t);
  const peer = replica(t, app);
  let reader;
  const applied = [];
  const testPeer = createNativeTestPeer(app, {
    peer,
    applyUpdate: (target, bytes) => {
      if (target !== app && target !== peer) reader = target;
      applied.push({ target, bytes: Array.from(bytes) });
      return applyNativePeerUpdate(target, bytes);
    }
  });
  try {
    assert.deepEqual(snapshot(testPeer.seedReader()), snapshot(app.document()));
    assert.equal(testPeer.deliverToReader("app"), true);
    assert.equal(reader.acceptsPeerUpdate(), true);
    const updates = stream(reader);
    const before = snapshot(app.document());
    applied.length = 0;
    assert.equal(testPeer.typeReader("r1", 0, "!").kind, "written");
    assert.deepEqual(snapshot(app.document()), before);
    assert.deepEqual(snapshot(peer.document()), before);
    assert.deepEqual(testPeer.queuedReaderUpdates(), updates.map(bytes => Array.from(bytes)));
    assert.equal(updates.length, 1);
    const bytes = Array.from(updates[0]);
    assert.deepEqual(testPeer.deliverReaderUpdates(), [{ to: "app", bytes }, { to: "peer", bytes }]);
    assert.deepEqual(applied, [{ target: app, bytes }, { target: peer, bytes }]);
    assert.deepEqual(testPeer.queuedUpdates(), []);
    assert.deepEqual(testPeer.queuedReaderUpdates(), []);
    assert.deepEqual(snapshot(app.document()), snapshot(reader.document()));
    assert.deepEqual(snapshot(peer.document()), snapshot(reader.document()));
    testPeer.hold("updates");
    assert.equal(testPeer.undoReader().kind, "written");
    assert.equal(testPeer.queuedReaderUpdates().length, 1);
    assert.equal(testPeer.deliverReaderUpdates().length, 2);
    assert.equal(testPeer.typeReader("r1", 0, "!").kind, "written");
    assert.equal(testPeer.queuedReaderUpdates().length, 1);
    assert.equal(type(app, "r1", 0, "?").kind, "written");
    assert.deepEqual(testPeer.queuedUpdates().map(packet => packet.to), ["peer"]);
    assert.deepEqual(snapshot(peer.document()).rows, before.rows);
  } finally {
    testPeer.dispose();
  }
  assert.equal(reader.acceptsPeerUpdate(), false);
  assert.equal(peer.acceptsPeerUpdate(), false);
  assert.equal(testPeer.readLateReader(), null);
  assert.equal(testPeer.deliverToReader("app"), false);
  assert.equal(testPeer.typeReader("r1", 0, "!"), null);
  assert.equal(testPeer.undoReader(), undefined);
  assert.deepEqual(testPeer.queuedReaderUpdates(), []);
  assert.deepEqual(testPeer.deliverReaderUpdates(), []);
  assert.equal(app.acceptsPeerUpdate(), true);
});

test("native Writer paints reversed and duplicate peer updates and lands a fresh copy", async t => {
  const app = await enterNative(t, script, true), peer = replica(t, app), updates = stream(peer);
  const sourceId = currentDocument().docId;
  assert.equal(type(peer, "r1", 0, "Y").kind, "written");
  assert.equal(type(peer, "r2", 5, "!").kind, "written");
  assert.equal(updates.length, 2);
  assert.deepEqual(rows(currentDocument()), initial);
  deliver(app, updates[1], updates[0]);
  await tick();
  const expectPaint = (first, second) => {
    assertCopies([["r1", first, "Look"], ["r2", second, ""]], app, peer);
    assert.deepEqual(snapshot(currentDocument()), snapshot(peer.document()));
    assert.deepEqual([painted("r1"), painted("r2")], [first, second]);
  };
  expectPaint("YHello", "World!");
  assert.equal(type(peer, "r1", 6, "?").kind, "written");
  deliver(app, updates[2], updates[2]);
  await tick();
  expectPaint("YHello?", "World!");
  const forward = peer.subscribe(event => {
    if (event.kind === "changed") deliver(app, updates.at(-1));
  });
  t.after(forward);
  assert.equal(type(peer, "r1", 7, "!").kind, "written");
  await tick();
  expectPaint("YHello?!", "World!");
  const { docId: shared, ...sharedContent } = snapshot(currentDocument());
  assert.deepEqual(leaveRunningSharedSession(), { ok: true });
  assert.notEqual(currentDocument().docId, sourceId);
  const { docId: landed, ...landedContent } = snapshot(currentDocument());
  assert.notEqual(landed, shared);
  assert.deepEqual(landedContent, sharedContent);
  assert.deepEqual(rows(currentDocument()), [["r1", "YHello?!", "Look"], ["r2", "World!", ""]]);
  assert.equal(app.acceptsPeerUpdate(), false);
});

test("native test peer applies every original packet to its destination in exact replay order", async t => {
  const app = await enterNative(t);
  const peerDoc = openNativeSession({ kind: "state", state: app.encodeState() }, { actor: "Peer", sanitize: sanitizeHtml });
  const originals = [];
  const fromApp = app.subscribeLocalUpdates(bytes => originals.push({ target: peerDoc, bytes }));
  const fromPeer = peerDoc.subscribeLocalUpdates(bytes => originals.push({ target: app, bytes }));
  const deliveries = [];
  const peer = createNativeTestPeer(app, {
    peer: peerDoc,
    applyUpdate(target, bytes) {
      deliveries.push({ target, bytes: bytes.slice() });
      return applyNativePeerUpdate(target, bytes);
    }
  });
  try {
    for (const order of ["reverse", "duplicate"]) {
      originals.length = 0;
      deliveries.length = 0;
      peer.hold("updates");
      assert.equal(type(app, "r1", 0, "x").kind, "written");
      assert.equal(peer.type("r1", 0, "Y").kind, "written");
      assert.equal(peer.type("r2", 0, "!").kind, "written");
      assert.equal(deliveries.length, 0, `${order}: no apply while held`);
      assert.equal(originals.length, 3);
      assert.equal(originals[0].target, peerDoc);
      assert.equal(originals[1].target, app);
      assert.equal(originals[2].target, app);
      const expected = order === "reverse"
        ? originals.slice().reverse()
        : originals.flatMap(packet => [packet, packet]);
      const receipt = peer.release(order);
      assert.deepEqual(receipt, expected.map(({ target, bytes }) => ({
        to: target === app ? "app" : "peer", bytes: Array.from(bytes)
      })), `${order}: receipt`);
      assert.equal(deliveries.length, expected.length, `${order}: apply count`);
      expected.forEach(({ target, bytes }, index) => {
        assert.equal(deliveries[index].target, target, `${order}: apply ${index} target`);
        assert.deepEqual(deliveries[index].bytes, bytes, `${order}: apply ${index} bytes`);
      });
      assert.deepEqual(peer.queuedUpdates(), []);
      assert.deepEqual(snapshot(app.document()), snapshot(peer.read()));
    }
    originals.length = 0;
    deliveries.length = 0;
    peer.hold("updates");
    assert.equal(type(app, "r1", 0, "q").kind, "written");
    assert.equal(peer.type("r2", 0, "P").kind, "written");
    peer.drain("duplicate", "app");
    assert.equal(deliveries.length, 2);
    for (const delivery of deliveries) {
      assert.equal(delivery.target, app);
      assert.deepEqual(delivery.bytes, originals[1].bytes);
    }
    assert.equal(type(app, "r1", 0, "z").kind, "written");
    assert.equal(peer.type("r2", 0, "Q").kind, "written");
    assert.equal(deliveries.length, 2);
    peer.drain("forward", "app");
    assert.equal(deliveries.length, 3);
    assert.equal(deliveries[2].target, app);
    assert.deepEqual(deliveries[2].bytes, originals[3].bytes);
    peer.drain("forward");
    assert.equal(deliveries.length, 5);
    for (const [index, original] of [originals[0], originals[2]].entries()) {
      assert.equal(deliveries[index + 3].target, peerDoc);
      assert.deepEqual(deliveries[index + 3].bytes, original.bytes);
    }
    assert.deepEqual(snapshot(app.document()), snapshot(peer.read()));
    assert.equal(type(app, "r1", 0, "w").kind, "written");
    assert.equal(peer.queuedUpdates().length, 1);
  } finally {
    fromApp();
    fromPeer();
    peer.dispose();
  }
  assert.equal(type(app, "r1", 0, "v").kind, "written");
  assert.deepEqual(peer.queuedUpdates(), []);
});

test("native test peer types and deletes in visualText with exact held replay and hook forwarding", async t => {
  const app = await enterNative(t);
  const peerDoc = openNativeSession({ kind: "state", state: app.encodeState() }, { actor: "Peer", sanitize: sanitizeHtml });
  const originals = [];
  const fromPeer = peerDoc.subscribeLocalUpdates(bytes => originals.push(bytes));
  const deliveries = [];
  const peer = createNativeTestPeer(app, {
    peer: peerDoc,
    applyUpdate(target, bytes) {
      deliveries.push({ target, bytes: bytes.slice() });
      return applyNativePeerUpdate(target, bytes);
    }
  });
  try {
    peer.hold("updates");
    assert.equal(peer.type("r1", 0, "B", "visualText").kind, "written");
    assert.equal(peer.delete("r1", 4, 5, "visualText").kind, "written");
    assert.equal(deliveries.length, 0);
    assert.equal(originals.length, 2);
    assert.deepEqual(rows(app.document()), initial);
    assert.deepEqual(rows(peer.read()), [["r1", "Hello", "BLoo"], ["r2", "World", ""]]);
    const replayed = peer.drain("forward", "app");
    assert.deepEqual(replayed, originals.map(bytes => ({ to: "app", bytes: Array.from(bytes) })));
    assert.equal(deliveries.length, 2);
    originals.forEach((bytes, index) => {
      assert.equal(deliveries[index].target, app);
      assert.deepEqual(deliveries[index].bytes, bytes);
    });
    assert.deepEqual(peer.release("forward"), []);
    assert.deepEqual(rows(app.document()), [["r1", "Hello", "BLoo"], ["r2", "World", ""]]);
    assert.deepEqual(snapshot(app.document()), snapshot(peer.read()));
  } finally {
    fromPeer();
    peer.dispose();
  }
  assert.deepEqual(leaveRunningSharedSession(), { ok: true });
  await enterHook(t, script);
  const active = hook();
  assert.equal(active.nativePeer.type("r1", 0, "B", "visualText").kind, "written");
  assert.equal(active.nativePeer.delete("r1", 4, 5, "visualText").kind, "written");
  await tick();
  assert.deepEqual(rows(active.read().app), [["r1", "Hello", "BLoo"], ["r2", "World", ""]]);
  assert.deepEqual(active.read().app, snapshot(active.read().peer));
  assert.deepEqual(active.leave(), { ok: true });
});

test("leaving the native hook withdraws its peer and keeps the peer edit", async t => {
  await enterHook(t, script, true);
  const active = hook();
  assert.equal(active.nativePeer.type("r1", 0, "Y").kind, "written");
  await tick();
  const { app, peer } = active.read();
  assert.deepEqual(rows(app), [["r1", "YHello", "Look"], ["r2", "World", ""]]);
  assert.deepEqual(app, snapshot(peer));
  assert.deepEqual(active.leave(), { ok: true });
  assert.equal(active.read().peer, null);
  assert.equal(active.nativePeer.type("r1", 0, "X"), undefined);
});

test("a native refused command renders one warning and writes nothing", async t => {
  await enterHook(t);
  const count = warnings().length;
  assert.deepEqual(runCommand({ label: "unsupported", plan: () => ({ refused: "unsupported-checkpoint-command" }) }),
    { kind: "rejected", reason: "native-command-unavailable", notified: true });
  assert.deepEqual(warnings().slice(count), ["This is not available in a shared session yet."]);
  assert.deepEqual(rows(hook().read().app), initial);
  assert.deepEqual(rows(hook().read().peer), initial);
});

test("a native Writer edit with missing paint renders one warning and writes nothing", async t => {
  await enterHook(t, script, true);
  const target = writerEnd("r1"), shown = t.mock.method(notices, "show");
  target.dataset.id = "missing";
  try { assert.equal(input(target, "insertParagraph", null), true); }
  finally { target.dataset.id = "r1"; }
  const message = "This is not available in a shared session yet.";
  assert.deepEqual(shown.mock.calls.map(call => call.arguments), [[message, "warn"]]);
  assert.ok(warnings().includes(message));
  assert.deepEqual(rows(hook().read().app), initial);
  assert.deepEqual(rows(hook().read().peer), initial);
  assert.deepEqual(hook().leave(), { ok: true });
});

test("ArrowRight on missing native Writer paint leaves both copies unchanged without a warning", async t => {
  await enterHook(t, script, true);
  const target = writerEnd("r1"), shown = t.mock.method(notices, "show"), before = warnings();
  target.dataset.id = "missing";
  target.textContent = "Unowned text";
  try {
    target.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    await tick();
    assert.deepEqual(rows(hook().read().app), initial);
    assert.deepEqual(rows(hook().read().peer), initial);
    assert.equal(shown.mock.callCount(), 0);
    assert.deepEqual(warnings(), before);
  } finally {
    target.dataset.id = "r1";
    target.textContent = "Hello";
  }
});

test("an empty native Writer shows the first-beat input and places the caret after committed text", async t => {
  await enterHook(t, [], true);
  assert.equal(document.getElementById("writer").hidden, false);
  assert.equal(root().querySelector(".wr-beat"), null);
  const input = document.querySelector(".empty-script-input");
  assert.ok(input);
  assert.equal(input.closest(".empty-script").hidden, false);
  assert.deepEqual(rows(hook().read().app), []);
  assert.deepEqual(rows(hook().read().peer), []);
  input.focus();
  input.value = "First line";
  input.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "First line" }));
  await tick();
  assert.equal(input.closest(".empty-script").hidden, true);
  assert.equal(rows(hook().read().app).length, 1);
  assert.equal(rows(hook().read().app)[0][1], "First line");
  assert.deepEqual(rows(hook().read().peer), rows(hook().read().app));
  const sel = writerControls().writerFlowControl().selection();
  assert.equal(sel?.head.kind, "beat");
  assert.equal(sel?.head.rowId, hook().read().app.rows[0].id);
  assert.equal(sel?.head.offset, "First line".length);
  assert.deepEqual(hook().leave(), { ok: true });
  assert.equal(document.querySelector(".empty-script-input"), null);
  assert.equal(rows(currentDocument()).length, 1);
  assert.equal(rows(currentDocument())[0][1], "First line");
});

test("explicit draft flush after native leave writes the peer text and fresh identity at the next sequence", async t => {
  const writes = [], discards = [];
  useDesktopForTest({
    writeDraft: async payload => {
      const doc = JSON.parse(payload.stateJson);
      writes.push([payload.seq, doc.docId, doc.rows[0].audioText, sharedSession()]);
      return { ok: true, seq: payload.seq };
    },
    discardDraft: async seq => { discards.push(seq); return { ok: true }; },
    setDocumentState: () => {},
    draftRestoreDone: () => {}
  });
  t.after(restoreDesktop);
  t.after(cleanup);
  installScript(script);
  const original = currentDocument().docId;
  currentDocument().rows[0].audioText = "Stored";
  noteSessionEdit();
  assert.equal((await flushDraftNow()).ok, true);
  const [[sequence]] = writes;
  assert.deepEqual(await hook().enter(), { ok: true });
  const shared = currentDocument().docId;
  assert.equal(hook().nativePeer.type("r1", 0, "Shared ").kind, "written");
  await tick();
  assert.equal(currentDocument().rows[0].audioText, "Shared Stored");
  assert.equal(document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]').textContent, "Shared Stored");
  assert.deepEqual(hook().leave(), { ok: true });
  const landed = currentDocument().docId;
  assert.notEqual(landed, original);
  assert.notEqual(landed, shared);
  assert.equal((await flushDraftNow()).ok, true);
  assert.deepEqual(writes, [[sequence, original, "Stored", false], [sequence + 1, landed, "Shared Stored", false]]);
  assert.deepEqual(discards, []);
});

test("native peer removal offers no Recovery action and the removing author's undo restores the words", async t => {
  const app = await enterNative(t, script, true), peer = replica(t, app), updates = stream(peer);
  assert.equal(appActions.has("recovery"), false);
  assert.equal(peer.commands.removeRows(["r2"]).kind, "written");
  deliver(app, ...updates.splice(0));
  await tick();
  assertCopies([["r1", "Hello", "Look"]], app, peer);
  assert.equal(beat("r2"), null);
  assert.equal(appActions.has("recovery"), false);
  assert.equal(document.getElementById("shared-recovery-panel"), null);
  assert.equal(app.commands.undo().kind, "unchanged");
  assert.equal(peer.commands.undo().kind, "written");
  deliver(app, ...updates.splice(0));
  await tick();
  assertCopies(initial, app, peer);
  assert.deepEqual(snapshot(currentDocument()), snapshot(peer.document()));
  assert.equal(painted("r2"), "World");
});

test("native stop and restart restore the full standalone listener inventory", async t => {
  installScript(script);
  const standalone = inventory(), original = hook();
  assert.ok(standalone.length);
  t.after(cleanup);
  assert.deepEqual(await original.enter(), { ok: true });
  assert.equal(original.nativePeer.type("r1", 0, "Shared ").kind, "written");
  const id = currentDocument().docId;
  let atRelease, compositionListener;
  const release = t.mock.method(document, "removeEventListener", (type, listener, options) => {
    if (type === "compositionstart" && options === true && listener.name === "composition") {
      atRelease = [sharedSession(), currentDocument().docId, rows(currentDocument()), original.read().peer];
      compositionListener = listener;
    }
    return events.removeEventListener.call(document, type, listener, options);
  });
  try {
    stopApp();
    assert.equal(hook(), undefined);
    const [shared, landed, scriptRows, peer] = atRelease;
    assert.equal(shared, false);
    assert.equal(peer, null);
    assert.notEqual(landed, id);
    assert.deepEqual(scriptRows, [["r1", "Shared Hello", "Look"], ["r2", "World", ""]]);
    for (const type of ["compositionstart", "compositionend"]) {
      const listeners = registrations.get(JSON.stringify(["document", type, true]));
      assert.equal(listeners?.has(compositionListener) ?? false, false);
    }
  } finally {
    release.mock.restore();
    startApp(await rewireApp({}));
    await startupReady();
  }
  assert.deepEqual(inventory(), standalone);
  installScript(script);
  assert.deepEqual(await hook().enter(), { ok: true });
  assert.deepEqual(hook().leave(), { ok: true });
  assert.deepEqual(inventory(), standalone);
});

const bold = { kind: "plain", mark: "b", on: true };
const italic = { kind: "plain", mark: "i", on: true };

test("native peer undo and redo publish two independent steps and empty history publishes nothing", async t => {
  const app = await enterNative(t), peer = replica(t, app), updates = stream(peer);
  const check = async (audio, second) => {
    deliver(app, ...updates.splice(0));
    await tick();
    assertCopies([["r1", audio, "Look"], ["r2", second, ""]], app, peer);
  };
  const starting = snapshot(currentDocument());
  assert.equal(peer.commands.undo().kind, "unchanged");
  assert.equal(updates.length, 0);
  assert.deepEqual(snapshot(peer.document()), starting);
  await check("Hello", "World");
  assert.equal(type(peer, "r1", 5, "?").kind, "written");
  assert.equal(peer.commands.formatText(anchor(peer, "r2", 0, 5), italic).kind, "written");
  await check("Hello?", "<em>World</em>");
  for (const [press, first, second] of [
    ["undo", "Hello?", "World"], ["undo", "Hello", "World"],
    ["redo", "Hello?", "World"], ["redo", "Hello?", "<em>World</em>"]
  ]) {
    assert.equal(peer.commands[press]().kind, "written");
    assert.equal(updates.length, 1);
    await check(first, second);
  }
  assert.deepEqual(snapshot(currentDocument()), snapshot(peer.document()));
  assert.equal(app.commands.undo().kind, "unchanged");
});

test("native history warns once for each press that passes a spent step, and an all-spent press writes nothing", async t => {
  const app = await enterNative(t), peer = replica(t, app), local = stream(app), remote = stream(peer);
  const shown = t.mock.method(notices, "show");
  assert.equal(type(app, "r2", 5, "!").kind, "written");
  for (const text of ["x", "y"]) {
    assert.equal(type(app, "r1", 5, text).kind, "written");
    deliver(peer, ...local.splice(0));
    assert.equal(peer.commands.deleteText(anchor(peer, "r1", 5, 6)).kind, "written");
    deliver(app, ...remote.splice(0));
    await tick();
    sharedUndoRoute().replay("undo");
    if (text === "x") assert.equal(local.length, 1);
    else assert.equal(local.length, 0);
    deliver(peer, ...local.splice(0));
    await tick();
    assertCopies(initial, app, peer);
  }
  const length = { kind: "beat", id: "r2", field: "lengthSeconds" };
  assert.equal(app.commands.setField(length, 10).kind, "written");
  sharedUndoRoute().replay("undo");
  deliver(peer, ...local.splice(0));
  assert.equal(peer.commands.setField(length, 20).kind, "written");
  deliver(app, ...remote.splice(0));
  await tick();
  sharedUndoRoute().replay("redo");
  assert.equal(local.length, 0);
  assertCopies(initial, app, peer);
  assert.deepEqual([currentDocument(), app.document(), peer.document()].map(doc => doc.rows[1].lengthSeconds), [20, 20, 20]);
  assert.deepEqual(shown.mock.calls.map(call => call.arguments), [
    ["That step could not be undone because someone else changed it.", "warn"],
    ["That step could not be undone because someone else changed it.", "warn"],
    ["That step could not be redone because someone else changed it.", "warn"]
  ]);
});

test("native peer format attempts end typing capture even when refused or unchanged", async t => {
  const app = await enterNative(t), peer = replica(t, app), updates = stream(peer);
  for (const result of ["refused", "unchanged", "written"]) {
    assert.equal(type(peer, "r1", 5, "a").kind, "written");
    const range = anchor(peer, "r1", 0, 1);
    const mark = result === "refused" ? { ...bold, mark: "unsupported" } : result === "unchanged" ? { ...bold, on: false } : bold;
    assert.equal(peer.commands.formatText(range, mark).kind, result);
    assert.equal(type(peer, "r1", 6, "b").kind, "written");
    const prefix = result === "written" ? "<strong>H</strong>ello" : "Hello";
    const check = async first => {
      deliver(app, ...updates.splice(0));
      await tick();
      assertCopies([["r1", first, "Look"], ["r2", "World", ""]], app, peer);
    };
    await check(prefix + "ab");
    assert.equal(peer.commands.undo().kind, "written");
    await check(prefix + "a");
    if (result === "written") {
      assert.equal(peer.commands.undo().kind, "written");
      await check("Helloa");
    }
    assert.equal(peer.commands.undo().kind, "written");
    await check("Hello");
    assert.equal(peer.commands.undo().kind, "unchanged");
  }
});

test("native peer Visual edits and a late joiner's own undo travel independently of held updates", async t => {
  const app = await enterNative(t), peer = replica(t, app), remote = stream(peer);
  assert.equal(type(peer, "r1", 0, "B", "visual").kind, "written");
  assert.equal(peer.commands.deleteText(anchor(peer, "r1", 4, 5, "visual")).kind, "written");
  deliver(app, ...remote.splice(0));
  await tick();
  assertCopies([["r1", "Hello", "BLoo"], ["r2", "World", ""]], app, peer);
  const joiner = replica(t, app), joined = stream(joiner);
  assert.equal(type(peer, "r2", 5, "!").kind, "written");
  assert.equal(type(joiner, "r1", 4, "s", "visual").kind, "written");
  assert.equal(type(joiner, "r2", 0, "J").kind, "written");
  const exchangeJoiner = () => {
    deliver(joiner, ...remote);
    deliver(app, ...joined);
    deliver(peer, ...joined.splice(0));
  };
  exchangeJoiner();
  await tick();
  const merged = [["r1", "Hello", "BLoos"], ["r2", "JWorld!", ""]];
  assertCopies([["r1", "Hello", "BLoos"], ["r2", "JWorld", ""]], app);
  assert.deepEqual(rows(peer.document()), merged);
  assert.deepEqual(rows(joiner.document()), merged);
  deliver(app, ...remote.splice(0));
  await tick();
  assertCopies(merged, app, peer, joiner);
  assert.deepEqual(snapshot(currentDocument()), snapshot(peer.document()));
  assert.deepEqual(snapshot(joiner.document()), snapshot(peer.document()));
  for (const [visual, audio] of [["BLoos", "World!"], ["BLoo", "World!"]]) {
    assert.equal(joiner.commands.undo().kind, "written");
    exchangeJoiner();
    await tick();
    assertCopies([["r1", "Hello", visual], ["r2", audio, ""]], app, peer, joiner);
  }
  assert.equal(joiner.commands.undo().kind, "unchanged");
  assert.equal(joined.length, 0);
  assert.deepEqual(snapshot(currentDocument()), snapshot(peer.document()));
  assert.deepEqual(snapshot(joiner.document()), snapshot(peer.document()));
});

test("a native late replica holds its chosen snapshot until delivery and stays live across app leave", async t => {
  const app = await enterNative(t), source = replica(t, app), remote = stream(source);
  assert.equal(type(source, "r2", 5, "!").kind, "written");
  deliver(app, ...remote.splice(0));
  const joiner = replica(t, source), updates = stream(joiner);
  const held = [["r1", "Hello", "Look"], ["r2", "World!", ""]];
  assert.deepEqual(rows(joiner.document()), held);
  assert.equal(source.commands.removeRows(["r1"]).kind, "written");
  deliver(app, ...remote);
  await tick();
  assert.deepEqual(rows(currentDocument()), [["r2", "World!", ""]]);
  assert.deepEqual(rows(joiner.document()), held);
  deliver(joiner, ...remote);
  assert.deepEqual(rows(joiner.document()), [["r2", "World!", ""]]);
  assert.equal(updates.length, 0);
  assert.deepEqual(leaveRunningSharedSession(), { ok: true });
  assert.equal(app.acceptsPeerUpdate(), false);
  assert.equal(type(source, "r2", 6, "?").kind, "written");
  assert.equal(applyNativePeerUpdate(joiner, remote.at(-1)), true);
  assert.deepEqual(rows(joiner.document()), [["r2", "World!?", ""]]);
  assert.deepEqual(rows(currentDocument()), [["r2", "World!", ""]]);
});

function backspaceAt(id, from, to) {
  const target = beat(id);
  root().focus();
  setCellSelection(target, to);
  const start = posToDom(target, from), end = posToDom(target, to), range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  assert.equal(input(target, "deleteContentBackward", null, range), true);
}

for (const [name, elapsed, typing, edited, undos] of [
  ["same-direction deletions within the window", 100, false, "Hel", ["Hello"]],
  ["same-direction deletions across the window", 1100, false, "Hel", ["Hell", "Hello"]],
  ["typing followed by a deletion", 100, true, "ello!", ["Hello!", "Hello"]]
]) test(`native Writer and peer history group ${name}`, async t => {
  let time = 0;
  const separatesParagraphs = [script[0], { ...script[1], paragraphStart: true }];
  const app = await enterNative(t, separatesParagraphs, true, () => time), peer = replica(t, app);
  const local = stream(app), remote = stream(peer);
  if (typing) {
    assert.equal(input(writerEnd("r1"), "insertText", "!"), true);
    assert.equal(type(peer, "r2", 5, "!").kind, "written");
  } else {
    backspaceAt("r1", 4, 5);
    assert.equal(peer.commands.deleteTextInRun(anchor(peer, "r2", 4, 5), -1, time).kind, "written");
  }
  time += elapsed;
  const edge = typing ? 1 : 4;
  backspaceAt("r1", edge - 1, edge);
  assert.equal(peer.commands.deleteTextInRun(anchor(peer, "r2", edge - 1, edge), -1, time).kind, "written");
  assert.equal(painted("r1"), edited);
  window.dispatchEvent(new window.Event("pagehide"));
  await tick();
  const exchange = async () => {
    deliver(app, ...remote.splice(0));
    deliver(peer, ...local.splice(0));
    await tick();
  };
  const other = { Hello: "World", "Hello!": "World!", Hell: "Worl", Hel: "Wor", "ello!": "orld!" };
  const check = text => assertCopies([["r1", text, "Look"], ["r2", other[text], ""]], app, peer);
  await exchange();
  check(edited);
  for (const expected of undos) {
    sharedUndoRoute().replay("undo");
    assert.equal(peer.commands.undo().kind, "written");
    await exchange();
    check(expected);
  }
  sharedUndoRoute().replay("undo");
  assert.equal(local.length, 0);
  assert.equal(peer.commands.undo().kind, "unchanged");
  check("Hello");
});

test("native Writer deletes a range from Hello to World in either direction and restores it with undo", async t => {
  const standalone = inventory();
  await enterHook(t, script, true);
  const active = hook(), before = snapshot(currentDocument());
  const shown = t.mock.method(notices, "show");
  const selection = {
    anchor: { kind: "beat", rowId: "r1", offset: 3 },
    head: { kind: "beat", rowId: "r2", offset: 2 }
  };
  root().focus();
  writerControls().writerFlowControl().place(selection);
  document.dispatchEvent(new window.Event("selectionchange"));
  for (const direction of ["Backward", "Forward"]) {
    const range = document.getSelection().getRangeAt(0).cloneRange();
    assert.equal(input(root(), `deleteContent${direction}`, null, range), true);
    await tick();
    assert.deepEqual(currentDocument().rows.map(row => [row.id, row.audioText, row.visualText]), [["r1", "Hel", "Look"], ["r2", "rld", ""]]);
    assert.deepEqual(snapshot(active.read().peer), snapshot(currentDocument()));
    currentDocument().rows.forEach(({ updatedAt, updatedBy }, index) => {
      assert.ok(Number.isFinite(Date.parse(updatedAt)));
      assert.equal(updatedBy, "Anonymous");
      Object.assign(before.rows[index], { updatedAt, updatedBy });
    });
    sharedUndoRoute().replay("undo");
    await tick();
    assert.deepEqual(snapshot(currentDocument()), before);
    assert.deepEqual(snapshot(active.read().peer), before);
    assert.deepEqual(writerControls().writerFlowControl().selection(), selection);
  }
  assert.deepEqual(shown.mock.calls.map(call => call.arguments), []);
  assert.equal(active.nativePeer.step("undo").kind, "unchanged");
  assert.deepEqual(active.leave(), { ok: true });
  assert.notEqual(currentDocument().docId, before.docId);
  assert.deepEqual(snapshot(currentDocument()), { ...before, docId: currentDocument().docId });
  writerControls().closeWriter();
  assert.deepEqual(inventory(), standalone);
});

const peerEdits = [
  ["types", peer => type(peer, "r1", 0, "Y"), [["r1", "YHello!", "Look"], ["r2", "World", ""]]],
  ["types astral text", peer => type(peer, "r1", 0, "😀"), [["r1", "😀Hello!", "Look"], ["r2", "World", ""]]],
  ["deletes text", peer => peer.commands.deleteText(anchor(peer, "r1", 1, 3)), [["r1", "Hlo!", "Look"], ["r2", "World", ""]]],
  ["formats text", peer => peer.commands.formatText(anchor(peer, "r1", 0, 5), bold),
    [["r1", "<strong>Hello</strong>!", "Look"], ["r2", "World", ""]]],
  ["deletes across beats", peer => peer.commands.replaceAll([
    { row: "r1", cell: "narration", start: 3, end: 5 },
    { row: "r2", cell: "narration", start: 0, end: 2 }
  ], ""), [["r1", "Hel!", "Look"], ["r2", "rld", ""]]],
  ["removes the edited beat", peer => peer.commands.removeRows(["r1"]), [["r2", "!World", ""]]],
  ["removes the other beat", peer => peer.commands.removeRows(["r2"]), [["r1", "Hello!", "Look"]]]
];
const afterTyping = [["r1", "Hello!", "Look"], ["r2", "World", ""]];
for (const [name, edit, expected] of peerEdits) {
  const orders = ["forward", "reverse", "duplicate", "buffered"];
  for (const order of orders) {
    const variants = name === "formats text" && order !== "buffered" ? [" (app first client ID)", " (peer first client ID)"] : [""];
    for (const variant of variants) test(`native peer ${name} with ${order} delivery${variant} and only its undo changes the replicas`, async t => {
      const standalone = inventory();
      const app = await enterNative(t, script, true), peer = replica(t, app), joiner = replica(t, app);
      if (variant) {
        const stored = decodeStateVector(encodeStateVector(app.ydoc));
        const clients = [1, 2, 3, 4].filter(id => !stored.has(id) && id !== joiner.ydoc.clientID).slice(0, 2);
        if (variant.includes("peer first")) clients.reverse();
        [app.ydoc.clientID, peer.ydoc.clientID] = clients;
        assert.equal(app.ydoc.clientID < peer.ydoc.clientID, variant.includes("app first"));
        assert.equal(stored.has(app.ydoc.clientID), false);
        assert.equal(stored.has(peer.ydoc.clientID), false);
      }
      const local = stream(app), remote = stream(peer);
      const initialWarnings = warnings();
      const start = snapshot(app.document());
      assert.deepEqual(snapshot(joiner.document()), start);
      assert.equal(edit(peer).kind, "written");
      assert.deepEqual(rows(peer.document()), expected.map(([id, audio, visual]) =>
        [id, id === "r1" ? audio.slice(0, -1) : audio.replace(/^!/, ""), visual]));
      assert.equal(remote.length, 1);
      assert.equal(input(writerEnd("r1"), "insertText", "!"), true);
      assert.equal(painted("r1"), "Hello!");
      assert.equal(local.length, 0);
      if (order === "buffered") deliver(app, remote[0]);
      await tick();
      assert.deepEqual(snapshot(currentDocument()), start);
      assert.deepEqual(snapshot(app.document()), order === "buffered" ? snapshot(peer.document()) : start);
      assert.equal(painted("r1"), "Hello!");
      window.dispatchEvent(new window.Event("pagehide"));
      await tick();
      assert.equal(local.length, 1);
      assert.deepEqual(rows(currentDocument()), order === "buffered" ? expected : afterTyping);
      const exchange = order === "buffered" ? [[peer, local[0]]] : [[app, remote[0]], [peer, local[0]]];
      if (order === "reverse") exchange.reverse();
      for (const [target, update] of exchange) {
        deliver(target, update);
        if (order === "duplicate") deliver(target, update);
      }
      assert.deepEqual(snapshot(joiner.document()), start);
      const catchUp = () => {
        for (const source of [app, peer]) {
          deliver(joiner, encodeStateAsUpdate(source.ydoc, encodeStateVector(joiner.ydoc)));
        }
      };
      catchUp();
      const agree = async expectedRows => {
        await tick();
        assert.deepEqual(rows(currentDocument()), expectedRows);
        const projection = snapshot(currentDocument());
        for (const copy of [app, peer, joiner, replica(t, app), replica(t, peer)]) {
          assert.deepEqual(snapshot(copy.document()), projection);
        }
        return projection;
      };
      const merged = variant.includes("app first")
        ? [["r1", "<strong>Hello!</strong>", "Look"], ["r2", "World", ""]]
        : expected;
      await agree(merged);
      if (name === "formats text") {
        assert.equal(painted("r1"), "Hello!");
        const boldRuns = [...beat("r1").querySelectorAll("strong, b")].map(mark => mark.textContent);
        assert.deepEqual(boldRuns, [variant.includes("app first") ? "Hello!" : "Hello"]);
      }
      assert.equal(appActions.has("recovery"), false);
      remote.length = 0;
      assert.equal(peer.commands.undo().kind, "written");
      assert.equal(remote.length, 1);
      deliver(app, ...remote);
      catchUp();
      const restored = name === "removes the other beat" && order === "buffered"
        ? [["r1", "Hello", "Look"], ["r2", "World!", ""]]
        : afterTyping;
      const landed = await agree(restored);
      if (name === "formats text") {
        assert.equal(painted("r1"), "Hello!");
        assert.equal(beat("r1").querySelector("strong, b"), null);
        assert.equal(peer.commands.undo().kind, "unchanged");
      }
      assert.deepEqual(warnings(), initialWarnings);
      assert.deepEqual(leaveRunningSharedSession(), { ok: true });
      assert.notEqual(currentDocument().docId, landed.docId);
      assert.deepEqual(snapshot(currentDocument()), { ...landed, docId: currentDocument().docId });
      writerControls().closeWriter();
      assert.deepEqual(inventory(), standalone);
    });
  }
}
