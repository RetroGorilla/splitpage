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
import { ORIGIN, serverHarness } from "./server-harness.ts";
import { journalProbe } from "./server-journal-probe.ts";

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
  const historyRows = () => inspect(db => ({
    snapshots: db.prepare("SELECT * FROM history_snapshots WHERE script = ? ORDER BY sequence").all(scriptId),
    markers: db.prepare("SELECT * FROM history_markers WHERE script = ? ORDER BY id").all(scriptId)
  }));
  const journalRows = () => inspect(db => db.prepare("SELECT seq, payload FROM update_journal WHERE script = ? ORDER BY seq").all(scriptId));
  function commit({ snapshot = expected, bytes = update, token = ownerToken, target = 1, trailing = new Uint8Array() } = {}) {
    const encoded = Buffer.concat([Y.encodeSnapshotV2(snapshot), trailing]);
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
  return {
    kit, run, scriptId, writer, peer, owner, guest, original, before, tagId, expected, url, update,
    commit, marker, list, stored, historyRows, journalRows, inspect
  };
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

test("an account-backed owner stamps the verified name into the restore marker", async t => {
  const f = await setup(t);
  const request = (path: string, method: string, data?: object, token?: string) =>
    f.run.owner(path, { method, headers: { Origin: ORIGIN }, ...(data && { body: JSON.stringify(data) }) }, token);
  const { accountId } = await (await request("accounts", "POST", { displayName: "Verified Owner" })).json() as { accountId: string };
  const { code } = await (await request(`accounts/${accountId}/enrolments`, "POST")).json() as { code: string };
  f.kit.redact(code);
  const device = await (await request("accounts/enrol", "POST", { code }, "")).json() as { token: string };
  f.kit.redact(device.token);
  const issued = await request(`scripts/${f.scriptId}/account-credential`, "POST", { proof: f.owner.token }, device.token);
  assert.equal(issued.status, 201);
  const { token } = await issued.json() as { token: string };
  f.kit.redact(token);
  const response = await f.commit({ token });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { kind: "restored" });
  assert.equal((await f.list()).cuts.find(cut => cut.beforeRestore)?.beforeRestore?.restoredBy, "Verified Owner");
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

test("a stale restore does not store the room even when the latest cut is unreadable", async t => {
  const f = await setup(t);
  f.inspect(db => db.prepare("UPDATE history_snapshots SET encoded_snapshot = X'00' WHERE script = ? AND sequence = 2").run(f.scriptId));
  const before = f.stored(), history = f.historyRows();
  const original = Y.decodeSnapshotV2(await f.marker(1));
  assert.equal((await f.commit({ snapshot: original })).status, 409);
  assert.equal((await f.run.stop("clean")).code, 0);
  assert.deepEqual(f.stored(), before);
  assert.deepEqual(f.historyRows(), history);
});

test("a no-op restore does not persist an out-of-order update waiting for its dependency", { timeout: 15_000 }, async t => {
  const f = await setup(t);
  const before = f.stored(), history = f.historyRows();
  const writer = await journalProbe(t, await f.run.port(), f.guest.token, f.scriptId);
  const detached = new Y.Doc();
  t.after(() => detached.destroy());
  const text = detached.getText("fixture");
  text.insert(0, "first");
  const vector = Y.encodeStateVector(detached);
  text.insert(5, "second");
  const pending = Y.encodeStateAsUpdate(detached, vector);
  writer.update(pending);
  await writer.until(() => writer.statuses[0] === true || undefined);
  const journal = f.journalRows();
  assert.deepEqual(journal.map(row => row.payload), [pending]);
  const response = await f.commit({ target: 2, bytes: new Uint8Array() });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { kind: "noop" });
  writer.close();
  assert.equal((await f.run.stop("clean")).code, 0);
  assert.deepEqual(f.stored(), before);
  assert.deepEqual(f.historyRows(), history);
  assert.deepEqual(f.journalRows(), journal);
});

test("a stale restore and a no-op leave a collaborator's pending store intact", async t => {
  const f = await setup(t);
  const before = f.stored(), history = f.historyRows();
  f.run.send("hold");
  await f.kit.until(() => f.run.messages.includes("armed") || undefined);
  written(f.peer.session.commands.setField(statusField, "ready"));
  await f.kit.until(() => f.writer.session.document().rows[0]?.status === "ready" || undefined);
  const journal = f.journalRows();
  assert.equal(journal.length, 1);
  assert.equal((await f.commit()).status, 409);
  const snapshot = Y.snapshot(f.writer.session.ydoc);
  const response = await f.commit({ target: 2, snapshot, bytes: new Uint8Array() });
  assert.deepEqual(await response.json(), { kind: "noop" });
  assert.deepEqual(f.stored(), before);
  assert.deepEqual(f.historyRows(), history);
  assert.deepEqual(f.journalRows(), journal);
  f.run.send("release");
  await f.kit.until(() => f.run.messages.filter(message => message === `stored:${f.scriptId}`).length >= 2 || undefined);
  assert.equal(f.stored()?.version_generation, Number(before?.version_generation) + 1);
  const state = f.stored()?.state;
  assert.ok(state instanceof Uint8Array);
  const reopened = open(state);
  t.after(reopened.close);
  assert.equal(reopened.document().rows[0]?.status, "ready");
  assert.deepEqual((await f.list()).cuts.map(cut => cut.sequence), [3, 2, 1]);
});

test("the restore endpoint rejects extra bytes in the length-delimited expected snapshot", async t => {
  const f = await setup(t);
  const before = f.stored(), cuts = await f.list();
  assert.equal((await f.commit({ trailing: Uint8Array.of(0) })).status, 400);
  assert.deepEqual(f.stored(), before);
  assert.deepEqual(await f.list(), cuts);
});

test("restore requires exactly one complete v1 update", async t => {
  const f = await setup(t);
  const before = f.stored(), history = f.historyRows();
  for (const bytes of [
    Y.convertUpdateFormatV1ToV2(f.update),
    Uint8Array.of(0, 0, 1),
    Buffer.concat([f.update, Uint8Array.of(1)])
  ]) {
    assert.equal((await f.commit({ bytes })).status, 400);
    assert.deepEqual(f.stored(), before);
    assert.deepEqual(f.historyRows(), history);
    assert.deepEqual(f.peer.session.document(), f.before);
  }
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
  assert.equal(f.journalRows().length, 1);
  assert.deepEqual(await (await f.commit({ snapshot, bytes })).json(), { kind: "restored" });
  assert.deepEqual(f.journalRows(), []);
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
