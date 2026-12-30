import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { trackGlobalListeners } from "./_global-listener-inventory.mjs";
import { adoptReplacement, currentDocument, liveSession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { archiveBeatCommand, deleteBeatCommand } from "../application/commands/rows.ts";
import { moveSceneCommand, removeSceneCommand } from "../application/commands/scenes.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { sanitizeHtml } from "../bootstrap/richtext.ts";
import { sharedCommandRefusalNotice } from "../bootstrap/wiring/ports/shared-command-notices.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { leaveRunningSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { cellEditing } from "../bootstrap/wiring/editor-owners.ts";
import { breakUndoGroup } from "../bootstrap/wiring/undo.ts";
import { enterNativeShared, nativeEntrySwitchFixture as entrySwitchFixture } from "../../tests/bootstrap/native-entry-switch-support.ts";
import { HELD, THREE, WIDE, fixture, sceneMoveDriver } from "./_scene-selection-move.mjs";

const listeners = trackGlobalListeners();
await bootApp(undefined, { onboarded: true });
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
  const native = await enterNativeShared(ports);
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

test("shared: a peer moving a beat into the scene someone empties keeps every beat and the scene's name, and the copies agree", async t => {
  const { peer, agree } = await shared(t);
  const before = await agree();
  assert.equal(peer.commands.moveBlocks([{ kind: "beat", id: "r1" }], { kind: "beat", id: "r3" }).kind, "written");
  d.select("r3");
  d.alt("ArrowUp");
  d.alt("ArrowUp");
  const merged = await agree();
  assert.deepEqual(merged.rows.map(row => row[0]).sort(), ["r1", "r2", "r3", "r4"]);
  assert.deepEqual(merged.rows.map(row => row[1]).sort(), before.rows.map(row => row[1]).sort());
  assert.deepEqual(merged.sections.find(scene => scene.id === "SB"), { id: "SB", name: "Bravo", firstSceneId: "r1" });
  assert.equal(peer.commands.moveBlocks([{ kind: "beat", id: "r1" }], null).kind, "written");
  assert.deepEqual((await agree()).sections.map(scene => scene.name), ["Alpha", "Charlie"]);
});

test("shared: removing a header puts its beats in the visible scene above, not in one whose beat was deleted, and Undo brings each back", async t => {
  const { agree } = await shared(t);
  const before = await agree();
  assert.equal(liveSession().run(deleteBeatCommand("r3")).kind, "applied");
  const emptied = await agree();
  assert.deepEqual(emptied.sections.map(scene => scene.name), ["Alpha", "Charlie"]);
  breakUndoGroup();
  assert.equal(liveSession().run(removeSceneCommand("SC")).kind, "applied");
  assert.deepEqual((await agree()).sections, [{ id: "SA", name: "Alpha", firstSceneId: "r1" }]);
  d.undo();
  assert.deepEqual(await agree(), emptied);
  d.undo();
  assert.deepEqual(await agree(), before);
});

for (const [what, hide] of [["deleting", deleteBeatCommand], ["archiving", archiveBeatCommand]]) test("shared: Undo of " + what + " a scene's only beat brings its scene back after a co-writer removed the header below", async t => {
  const { peer, agree } = await shared(t);
  await agree();
  assert.equal(liveSession().run(hide("r3")).kind, "applied");
  await agree();
  assert.equal(peer.commands.removeHeading("SC").kind, "written");
  assert.deepEqual((await agree()).sections.map(scene => scene.name + ":" + scene.firstSceneId), ["Alpha:r1"]);
  d.undo();
  const restored = await agree();
  assert.deepEqual(restored.rows.map(row => row[0]), ["r1", "r2", "r4", "r3"]);
  assert.deepEqual(restored.sections.map(scene => scene.name + ":" + scene.firstSceneId), ["Alpha:r1", "Bravo:r3"]);
});

test("shared: a scene keeps its name when a co-writer adds a beat to it while its only beat is deleted", async t => {
  const { peer, agree } = await shared(t);
  await agree();
  const added = peer.commands.insertAdjacentBeat("r3", "below", undefined, undefined, "New words");
  assert.equal(added.kind, "written");
  assert.equal(liveSession().run(deleteBeatCommand("r3")).kind, "applied");
  assert.deepEqual((await agree()).sections.map(scene => scene.name + ":" + scene.firstSceneId), ["Alpha:r1", "Bravo:" + added.created, "Charlie:r4"]);
});

test("shared: a deleted scene's beat put back from history returns to its scene after the header below was removed", async t => {
  const { native, peer, agree } = await shared(t);
  await agree();
  const saved = native.historyOutline().find(entry => entry.beat?.id === "r3").beat;
  assert.equal(liveSession().run(deleteBeatCommand("r3")).kind, "applied");
  await agree();
  assert.equal(peer.commands.removeHeading("SC").kind, "written");
  await agree();
  const back = native.commands.putBack(saved);
  assert.equal(back.kind, "written");
  assert.deepEqual((await agree()).sections.map(scene => scene.name + ":" + scene.firstSceneId), ["Alpha:r1", "Bravo:" + back.created]);
});

test("shared: a scene keeps its name for a beat that returns after its last shown beat was moved out", async t => {
  const { native, peer, agree } = await shared(t);
  await agree();
  const saved = native.historyOutline().find(entry => entry.beat?.id === "r3").beat;
  const added = peer.commands.insertAdjacentBeat("r3", "below", undefined, undefined, "New words");
  assert.equal(added.kind, "written");
  d.moveRow("r3", "r4", true);
  assert.deepEqual((await agree()).sections.map(scene => scene.name + ":" + scene.firstSceneId), ["Alpha:r1", "Bravo:" + added.created, "Charlie:r4"]);
  assert.equal(liveSession().run(archiveBeatCommand(added.created)).kind, "applied");
  assert.deepEqual((await agree()).sections.map(scene => scene.name), ["Alpha", "Charlie"]);
  const back = native.commands.putBack(saved);
  assert.equal(back.kind, "written");
  assert.deepEqual((await agree()).sections.map(scene => scene.name + ":" + scene.firstSceneId), ["Alpha:r1", "Bravo:" + back.created, "Charlie:r4"]);
});

test("shared: a scene whose last two beats are deleted by two people at once does not come back when the header below goes", async t => {
  const { peer, agree } = await shared(t, fixture(5, WIDE));
  await agree();
  assert.equal(peer.commands.removeRows(["r4"]).kind, "written");
  assert.equal(liveSession().run(deleteBeatCommand("r3")).kind, "applied");
  assert.deepEqual((await agree()).sections.map(scene => scene.name), ["Alpha", "Charlie"]);
  assert.equal(liveSession().run(removeSceneCommand("SC")).kind, "applied");
  assert.deepEqual((await agree()).sections.map(scene => scene.name + ":" + scene.firstSceneId), ["Alpha:r1"]);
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
