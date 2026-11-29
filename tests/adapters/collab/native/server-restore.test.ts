import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import * as Y from "yjs";
import { DB_NAME } from "../../../../collab-server/storage.ts";
import type { HistoryWorkerReply, HistoryWorkerRequest } from "../../../../src/adapters/collab/native/history-worker-entry.ts";
import { buildNativeRestoreUpdate } from "../../../../src/adapters/collab/native/restore.ts";
import { open, seed, written } from "./restore-harness.ts";
import { serverHarness } from "./server-harness.ts";

const statusField = { kind: "beat", id: "A", field: "status" } as const;

async function setup(t: TestContext) {
  const kit = serverHarness(t);
  const run = kit.launch();
  const port = await run.port();
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), seed({}, 1));
  assert.ok(owner && guest);
  const ownerToken = owner.token;
  const url = `scripts/${scriptId}/history/v1`;
  const writer = kit.copy(port, { kind: "empty" }, scriptId, owner.token);
  const peer = kit.copy(port, { kind: "empty" }, scriptId, guest.token);
  await kit.until(() => writer.text() === "alpha" && peer.text() === "alpha" || undefined);
  writer.session.ydoc.clientID = 1025;
  peer.session.ydoc.clientID = 1024;
  const original = writer.session.document();
  written(writer.session.commands.setField(statusField, "shot"));
  const tag = written(writer.session.commands.changeRegistry({
    kind: "create", collection: "tags", fields: { name: "Lamp", cat: "prop" }
  }));
  assert.ok("created" in tag);
  const tagId = String(tag.created);
  await kit.until(() => run.messages.includes(`stored:${scriptId}`) || undefined);
  await kit.until(() => peer.session.document().productionTags[0]?.id === tagId || undefined);
  const before = writer.session.document();
  const expected = Y.snapshot(writer.session.ydoc);
  async function marker(sequence: number) {
    const response = await run.owner(`${url}/${sequence}`, {}, ownerToken);
    assert.equal(response.status, 200);
    return new Uint8Array(await response.arrayBuffer());
  }
  const old = Y.createDocFromSnapshot(writer.session.ydoc, Y.decodeSnapshotV2(await marker(1)));
  t.after(() => old.destroy());
  const prepared = buildNativeRestoreUpdate(writer.session.ydoc, old);
  assert.ok(prepared);
  const update = prepared;
  function inspect<T>(read: (db: DatabaseSync) => T): T {
    using db = new DatabaseSync(join(kit.directory, DB_NAME), { timeout: 5000 });
    return read(db);
  }
  const stored = () => inspect(db => db.prepare("SELECT state, version_generation FROM documents WHERE name = ?").get(scriptId));
  function commit({ snapshot = expected, bytes = update, token = ownerToken, target = 1 } = {}) {
    const encoded = Buffer.from(Y.encodeSnapshotV2(snapshot));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(encoded.length);
    return run.owner(`${url}/${target}/restore`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", "Splitpage-Restored-By": "Ada" },
      body: Buffer.concat([length, encoded, bytes])
    }, token);
  }
  const list = async () => (await run.owner(url, {}, guest.token)).json() as Promise<{
    cuts: { sequence: number; beforeRestore?: { targetSequence: number; targetName: string | null; restoredBy: string; prominent: boolean } }[];
  }>;
  return { kit, run, scriptId, writer, peer, owner, guest, original, before, tagId, expected, url, update, commit, marker, list, stored, inspect };
}

test("owner restore reaches connected and reopened copies, keeps hidden Production records and marks the exact pre-image once", async t => {
  const f = await setup(t);
  assert.equal((await f.run.owner(f.url + "/1/name", { method: "PUT", body: '"First draft"' }, f.owner.token)).status, 204);
  const generation = Number(f.stored()?.version_generation);
  const response = await f.commit();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { kind: "restored" });
  await f.kit.until(() => [f.writer, f.peer].every(copy => copy.session.document().rows[0]?.status === "todo") || undefined);
  for (const { session } of [f.writer, f.peer]) {
    assert.deepEqual(session.document(), f.original);
    assert.equal(session.ydoc.getMap<Y.Map<unknown>>("tags").get(f.tagId)?.get("removed"), true);
  }

  const { cuts } = await f.list();
  assert.deepEqual(cuts.map(cut => cut.sequence), [3, 2, 1]);
  const marked = cuts.filter(cut => cut.beforeRestore);
  assert.deepEqual(marked.map(cut => [cut.sequence, cut.beforeRestore]), [[2, {
    targetSequence: 1, targetName: "First draft", restoredBy: "Ada", prominent: true
  }]]);
  const storedMarker = f.inspect(db => db.prepare("SELECT protected_until FROM history_markers WHERE kind = 'before-restore'").get());
  assert.ok(Math.abs(Number(storedMarker?.protected_until) - Date.now() - 7 * 86_400_000) < 5000);
  f.inspect(db => db.exec("UPDATE history_markers SET protected_until = 1 WHERE kind = 'before-restore'"));
  assert.equal((await f.list()).cuts.find(cut => cut.sequence === 2)?.beforeRestore?.prominent, false);

  const messages: HistoryWorkerReply[] = [];
  Reflect.set(globalThis, "postMessage", (reply: HistoryWorkerReply) => { messages.push(reply); });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "postMessage");
    Reflect.deleteProperty(globalThis, "onmessage");
  });
  await import("../../../../src/adapters/collab/native/history-worker-entry.ts");
  const openPreview = Reflect.get(globalThis, "onmessage") as (event: { data: HistoryWorkerRequest }) => void;
  openPreview({ data: {
    kind: "snapshot", marker: await f.marker(2), base: await f.peer.relay.readHistoryBase(t.signal)
  } });
  const reply = messages.pop();
  assert.equal(reply?.kind, "opened");
  assert.deepEqual(reply.projection.state, f.before);
  f.writer.close();
  f.peer.close();
  await f.run.stop("clean");
  assert.equal(f.stored()?.version_generation, generation + 1);
  const fresh = f.kit.copy(await f.kit.launch().port(), { kind: "empty" }, f.scriptId, f.guest.token);
  await f.kit.until(() => fresh.text() === "alpha" || undefined);
  assert.deepEqual(fresh.session.document(), f.original);
});

test("guest and revoked owner credentials cannot commit a restore", async t => {
  const f = await setup(t);
  const stored = f.stored();
  assert.equal((await f.commit({ token: f.guest.token })).status, 403);
  f.run.send(`revoke:${f.owner.id}`);
  await f.kit.until(() => f.run.messages.includes("revoked") || undefined);
  assert.equal((await f.commit()).status, 403);
  assert.deepEqual(f.stored(), stored);
  assert.deepEqual(f.peer.session.document(), f.before);
  assert.equal((await f.list()).cuts.some(cut => cut.beforeRestore), false);
});

test("a delete-only edit makes a proposal stale and the refusal leaves storage and the room intact", async t => {
  const f = await setup(t);
  const vector = Y.encodeStateVector(f.writer.session.ydoc);
  const selection = f.writer.session.commands.anchorText({ beat: "A", cell: "narration" }, 0, 1);
  assert.equal(selection.kind, "anchored");
  written(f.writer.session.commands.deleteText(selection.range));
  assert.deepEqual(Y.encodeStateVector(f.writer.session.ydoc), vector);
  await f.kit.until(() => f.run.messages.filter(message => message === `stored:${f.scriptId}`).length === 2 || undefined);
  const stored = f.stored(), list = await f.list();
  const response = await f.commit();
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { kind: "stale" });
  await f.kit.until(() => f.peer.text() === "lpha" || undefined);
  assert.equal(f.peer.session.document().rows[0]?.status, "shot");
  assert.deepEqual(await f.list(), list);
  assert.deepEqual(f.stored(), stored);
});

test("an engine no-op writes no head or history, including after the room unloads", async t => {
  const f = await setup(t);
  assert.equal((await f.commit()).status, 200);
  await f.kit.until(() => f.writer.session.document().rows[0]?.status === "todo" || undefined);
  const original = Y.createDocFromSnapshot(f.writer.session.ydoc, Y.decodeSnapshotV2(await f.marker(1)));
  t.after(() => original.destroy());
  const snapshot = Y.snapshot(f.writer.session.ydoc);
  assert.equal(Y.equalSnapshots(snapshot, Y.snapshot(original)), false);
  const proposal = buildNativeRestoreUpdate(f.writer.session.ydoc, original);
  assert.equal(proposal, null);
  const before = f.stored(), list = await f.list();
  f.peer.close();
  f.writer.close();
  await f.kit.until(() => f.run.messages.includes(`unloaded:${f.scriptId}`) || undefined);
  const response = await f.commit({ snapshot, bytes: proposal ?? new Uint8Array() });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { kind: "noop" });
  await f.run.stop("clean");
  assert.deepEqual(f.stored(), before);
  const restarted = f.kit.launch();
  assert.deepEqual(await (await restarted.owner(f.url, {}, f.guest.token)).json(), list);
});

test("restore captures edits that are already live while their normal store is still pending", async t => {
  const f = await setup(t);
  const original = Y.createDocFromSnapshot(f.writer.session.ydoc, Y.decodeSnapshotV2(await f.marker(1)));
  t.after(() => original.destroy());
  f.run.send("hold");
  await f.kit.until(() => f.run.messages.includes("armed") || undefined);
  written(f.writer.session.commands.setField(statusField, "ready"));
  await f.kit.until(() => f.peer.session.document().rows[0]?.status === "ready" || undefined);
  assert.deepEqual((await f.list()).cuts.map(cut => cut.sequence), [2, 1]);
  const snapshot = Y.snapshot(f.writer.session.ydoc);
  const bytes = buildNativeRestoreUpdate(f.writer.session.ydoc, original);
  assert.ok(bytes);
  assert.deepEqual(await (await f.commit({ snapshot, bytes })).json(), { kind: "restored" });
  f.run.send("release");
  const { cuts } = await f.list();
  assert.deepEqual(cuts.map(cut => cut.sequence), [4, 3, 2, 1]);
  assert.equal(cuts.find(cut => cut.beforeRestore)?.sequence, 3);
  assert.ok(Y.equalSnapshots(Y.decodeSnapshotV2(await f.marker(3)), snapshot));
});

test("a failed commit rolls back the restored head, before marker and post-restore cut", async t => {
  const f = await setup(t);
  const before = f.stored(), list = await f.list();
  f.inspect(db => db.exec(`CREATE TABLE missing_parent (id INTEGER PRIMARY KEY);
    CREATE TABLE commit_failure (id INTEGER REFERENCES missing_parent(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TRIGGER fail_commit AFTER INSERT ON history_markers
    BEGIN INSERT INTO commit_failure VALUES (1); END`));
  assert.equal((await f.commit()).status, 500);
  assert.deepEqual(f.stored(), before);
  assert.deepEqual(await f.list(), list);
  assert.deepEqual(f.writer.session.document(), f.before);
  f.inspect(db => db.exec("DROP TRIGGER fail_commit"));
  assert.equal((await f.commit()).status, 200);
  await f.kit.until(() => f.writer.session.document().rows[0]?.status === "todo" || undefined);
});

test("a clean restore after room unload serves the restored cut to the next person", async t => {
  const f = await setup(t);
  f.peer.close();
  f.writer.close();
  await f.kit.until(() => f.run.messages.includes(`unloaded:${f.scriptId}`) || undefined);
  assert.deepEqual(await (await f.commit()).json(), { kind: "restored" });
  const fresh = f.kit.copy(await f.run.port(), { kind: "empty" }, f.scriptId, f.guest.token);
  await f.kit.until(() => fresh.text() === "alpha" || undefined);
  assert.deepEqual(fresh.session.document(), f.original);
});

test("an unseen collaborator at ID 1024 wins the same field when reconnecting after the restore", async t => {
  const f = await setup(t);
  assert.ok(Y.decodeUpdate(f.update).structs.every(struct => struct.id.client === 2));
  const offline = f.peer.session.encodeState();
  f.peer.close();
  const detached = open(offline, 1024);
  t.after(detached.close);
  written(detached.commands.setField(statusField, "ready"));
  assert.deepEqual(await (await f.commit()).json(), { kind: "restored" });
  await f.kit.until(() => f.writer.session.document().rows[0]?.status === "todo" || undefined);
  const returned = f.kit.copy(await f.run.port(), { kind: "stored-script", state: detached.encodeState() }, f.scriptId, f.guest.token);
  await f.kit.until(() => f.writer.session.document().rows[0]?.status === "ready" && returned.pending() === 0 || undefined);
  assert.equal(returned.session.document().rows[0]?.status, "ready");
  assert.deepEqual(returned.session.document(), f.writer.session.document());
});

test("a crash during live apply reloads the committed restore and the earlier copies converge", async t => {
  const f = await setup(t);
  const staleCopies = [f.writer.session.encodeState(), f.peer.session.encodeState()];
  f.run.send("fail-restore-apply");
  await f.kit.until(() => f.run.messages.includes("restore-apply-armed") || undefined);
  await assert.rejects(f.commit());
  assert.deepEqual(await f.run.exit, { code: 1, exitSignal: null });
  assert.match(f.run.errors(), /committed state will load on restart/);
  f.writer.close();
  f.peer.close();
  const restarted = f.kit.launch();
  const port = await restarted.port();
  const fresh = f.kit.copy(port, { kind: "empty" }, f.scriptId, f.guest.token);
  const copies = staleCopies.map(state => f.kit.copy(port, { kind: "stored-script", state }, f.scriptId, f.guest.token));
  await f.kit.until(() => [fresh, ...copies].every(copy => copy.session.document().rows[0]?.status === "todo") || undefined);
  for (const copy of [fresh, ...copies]) assert.deepEqual(copy.session.document(), f.original);
  const { cuts } = await (await restarted.owner(f.url, {}, f.guest.token)).json();
  assert.deepEqual(cuts.map((cut: { sequence: number }) => cut.sequence), [3, 2, 1]);
});
