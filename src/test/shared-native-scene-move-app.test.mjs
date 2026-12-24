import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { trackGlobalListeners } from "./_global-listener-inventory.mjs";
import { adoptReplacement, currentDocument, liveSession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { archiveBeatCommand } from "../application/commands/rows.ts";
import { moveSceneCommand } from "../application/commands/scenes.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { sanitizeHtml } from "../bootstrap/richtext.ts";
import { sharedCommandRefusalNotice } from "../bootstrap/wiring/ports/shared-command-notices.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { enterSharedSession, leaveRunningSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { cellEditing } from "../bootstrap/wiring/editor-owners.ts";
import { breakUndoGroup } from "../bootstrap/wiring/undo.ts";
import { nativeEntrySwitchFixture as entrySwitchFixture } from "../../tests/bootstrap/native-entry-switch-support.ts";
import { HELD, THREE, fixture, sceneMoveDriver } from "./_scene-selection-move.mjs";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
const listeners = trackGlobalListeners();
await bootApp();
after(closeApp);

const d = sceneMoveDriver({ currentDocument, cellEditing, breakUndoGroup });
const snapshot = doc => JSON.parse(JSON.stringify(doc));
const replica = source => openNativeSession({ kind: "state", state: source.encodeState() }, { actor: "Reader", sanitize: sanitizeHtml });
const deliver = (target, source) => assert.equal(applyNativePeerUpdate(target, source.encodeState()), true);
const shape = doc => ({ rows: doc.rows.map(row => [row.id, row.audioText, row.visualText]), sections: doc.sections ?? [] });

async function shared(t, source = fixture(4, THREE)) {
  const entry = entrySwitchFixture();
  const ports = { ...entry.ports, commandRefused: sharedCommandRefusalNotice(notices) };
  adoptReplacement(migrateRows(source));
  const baseline = listeners();
  let native;
  assert.deepEqual(await enterSharedSession(ports, (doc, failed) => {
    const opened = openNativeEditor(ports, doc, failed);
    native = opened.native;
    return opened.backend;
  }), { ok: true });
  const peer = replica(native);
  t.after(() => {
    peer.close();
    window.__sceneSelectTest.clear();
    assert.deepEqual(leaveRunningSharedSession(), { ok: true });
    assert.equal(sharedSession(), false);
    assert.deepEqual(listeners(), baseline);
    assert.deepEqual(entry.errors, []);
  });
  const agree = async () => {
    deliver(peer, native);
    deliver(native, peer);
    await new Promise(resolve => setImmediate(resolve));
    const shown = shape(currentDocument());
    assert.deepEqual(shape(snapshot(peer.document())), shown);
    const fresh = replica(native);
    try { assert.deepEqual(shape(snapshot(fresh.document())), shown); }
    finally { fresh.close(); }
    return shown;
  };
  return { native, peer, agree };
}

test("shared: moving a selected scene's only beat waits for a second press, the emptied scene stays gone, and Undo restores it on both copies", async t => {
  const { agree } = await shared(t);
  const before = await agree();
  d.select("r3");
  d.alt("ArrowUp");
  assert.deepEqual(await agree(), before);
  assert.equal(d.hint("SB"), HELD);
  d.alt("ArrowUp");
  assert.deepEqual(d.view(), { rows: ["r1", "r3", "r2", "r4"], scenes: ["Alpha:r1", "Charlie:r4"] });
  const moved = await agree();
  window.__sceneSelectTest.clear();
  d.moveRow("r3", "r4", false);
  assert.deepEqual(d.view(), { rows: ["r1", "r2", "r3", "r4"], scenes: ["Alpha:r1", "Charlie:r4"] });
  await agree();
  d.undo();
  assert.deepEqual(await agree(), moved);
  d.undo();
  assert.deepEqual(await agree(), before);
});

test("shared: a peer moving a beat into the scene someone empties keeps every beat, and the copies agree", async t => {
  const { peer, agree } = await shared(t);
  const before = await agree();
  assert.equal(peer.commands.moveBlocks([{ kind: "beat", id: "r1" }], { kind: "beat", id: "r3" }).kind, "written");
  d.select("r3");
  d.alt("ArrowUp");
  d.alt("ArrowUp");
  const merged = await agree();
  assert.deepEqual(merged.rows.map(row => row[0]).sort(), ["r1", "r2", "r3", "r4"]);
  assert.deepEqual(merged.rows.map(row => row[1]).sort(), before.rows.map(row => row[1]).sort());
  assert.deepEqual(merged.sections.map(scene => scene.id).includes("SB"), false);
});

test("shared: a peer restores a moved scene's archived opening beat", async t => {
  const { peer, agree } = await shared(t, fixture(5, [
    { id: "hall", name: "Hall", firstSceneId: "r2" },
    { id: "yard", name: "Yard", firstSceneId: "r5" }
  ]));
  assert.equal(liveSession().run(archiveBeatCommand("r2")).kind, "applied");
  assert.equal(liveSession().run(moveSceneCommand("hall", "yard", true)).kind, "applied");
  assert.deepEqual((await agree()).rows.map(row => row[0]), ["r1", "r5", "r3", "r4"]);
  assert.equal(peer.commands.clearField({ kind: "editor-beat", id: "r2", field: "beatArchived" }).kind, "written");
  const restored = await agree();
  assert.deepEqual(restored.rows.map(row => row[0]), ["r1", "r5", "r2", "r3", "r4"]);
  assert.equal(restored.sections.find(scene => scene.id === "hall")?.firstSceneId, "r2");
});
