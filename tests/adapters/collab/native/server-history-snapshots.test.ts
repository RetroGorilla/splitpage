import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import * as Y from "yjs";
import { backupRelay, restoreRelay, verifyCopy } from "../../../../collab-server/backup.ts";
import type { RelayStatusSnapshot } from "../../../../collab-server/status.ts";
import { DB_NAME, openWriter, verifyDatabase } from "../../../../collab-server/storage.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import { appendText, NAME, removeAccountSchema, serverHarness, storedState, storedText } from "./server-harness.ts";

const options = { actor: "writer", sanitize: (value: unknown) => typeof value === "string" ? value : "" };

test("guests see the stored cuts and frozen versions for their script only", async t => {
  const kit = serverHarness(t);
  const seed = kit.seed();
  const run = kit.launch();
  const { scriptId, guest } = await run.createScriptWithCredentials(randomUUID(), seed);
  assert.ok(guest);
  const { id } = kit.seedLegacyVersion(scriptId, seed, 1, ["Ada"]);
  const copy = kit.copy(await run.port(), { kind: "empty" }, scriptId, guest.token);
  await kit.until(() => copy.text() === "word" || undefined);
  appendText(copy.session, " edited", 4);
  await kit.until(() => run.messages.includes(`stored:${scriptId}`) || undefined);
  using db = new DatabaseSync(join(kit.directory, DB_NAME));
  db.prepare("UPDATE history_snapshots SET created_at = sequence + 1, editors = ?, kind = 'reconnect' WHERE script = ? AND sequence = 2")
    .run('["Bea","Cam"]', scriptId);
  db.prepare("UPDATE history_snapshots SET created_at = 2 WHERE script = ? AND sequence = 1").run(scriptId);
  db.prepare("INSERT INTO history_markers (script, sequence, kind, name) VALUES (?, 2, 'named', 'Draft')").run(scriptId);
  const url = `scripts/${scriptId}/history/v1`;
  const list = await run.owner(url, {}, guest.token);
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), { canName: false, canRestore: false, restoreProtocol: 1, cuts: [
    { sequence: 2, createdAt: 3, editors: ["Bea", "Cam"], kind: "reconnect", name: "Draft" },
    { sequence: 1, createdAt: 2, editors: [], kind: "store", name: null },
    { id, createdAt: 1, editors: ["Ada"], kind: "legacy", name: null }
  ] });
  const cut = await run.owner(url + "/2", {}, guest.token);
  assert.equal(cut.status, 200);
  assert.ok(Y.equalSnapshots(Y.decodeSnapshotV2(new Uint8Array(await cut.arrayBuffer())), Y.snapshot(copy.session.ydoc)));
  assert.equal((await run.owner(url + "/3", {}, guest.token)).status, 404);
  assert.deepEqual(new Uint8Array(await (await run.owner(`scripts/${scriptId}/versions/${id}`, {}, guest.token)).arrayBuffer()), seed);
  assert.equal((await run.owner(`scripts/${NAME}/history/v1`, {}, guest.token)).status, 403);
  assert.equal((await run.owner(`scripts/${NAME}/history/v1/2`, {}, guest.token)).status, 403);
  run.send(`revoke:${guest.id}`);
  await kit.until(() => run.messages.includes("revoked") || undefined);
  assert.equal((await run.owner(url, {}, guest.token)).status, 403);
  assert.equal((await run.owner(url + "/2", {}, guest.token)).status, 403);
});

test("only the authenticated owner can name, rename and unname a cut", async t => {
  const kit = serverHarness(t);
  const seed = kit.seed();
  const run = kit.launch();
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), seed);
  assert.ok(owner && guest);
  const copy = kit.copy(await run.port(), { kind: "empty" }, scriptId, owner.token);
  await kit.until(() => copy.text() === "word" || undefined);
  appendText(copy.session, " edited", 4);
  await kit.until(() => run.messages.includes(`stored:${scriptId}`) || undefined);
  const url = `scripts/${scriptId}/history/v1`;
  const name = (token: string, value: string | null, sequence = 2) => run.owner(url + `/${sequence}/name`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value)
  }, token);
  const list = async (token: string) => (await run.owner(url, {}, token)).json() as Promise<{
    canName: boolean; cuts: [{ name: string | null }];
  }>;
  assert.equal((await list(owner.token)).canName, true);
  assert.equal((await name(guest.token, "Guest draft")).status, 403);
  assert.equal((await list(guest.token)).cuts[0].name, null);
  assert.equal((await name(owner.token, "  Draft  ")).status, 204);
  assert.equal((await list(guest.token)).cuts[0].name, "Draft");
  assert.equal((await name(owner.token, "  ")).status, 400);
  assert.equal((await name(owner.token, "Final", 3)).status, 404);
  assert.equal((await name(owner.token, "Final")).status, 204);
  assert.equal((await list(guest.token)).cuts[0].name, "Final");
  assert.equal((await name(guest.token, null)).status, 403);
  assert.equal((await name(owner.token, null)).status, 204);
  assert.equal((await list(guest.token)).cuts[0].name, null);
});

function cutDocument(source: Y.Doc, marker: Y.Snapshot) {
  const cut = Y.createDocFromSnapshot(source, marker, new Y.Doc({ gc: false }));
  const session = openNativeSession({ kind: "state", state: Y.encodeStateAsUpdate(cut) }, options);
  try {
    assert.ok(Y.equalSnapshots(Y.snapshot(cut), marker));
    return session.document();
  } finally {
    session.close();
    cut.destroy();
  }
}

test("a new share's first edit keeps a cut of the original share", async t => {
  const kit = serverHarness(t);
  const seed = kit.seed();
  const run = kit.launch();
  const { scriptId, owner } = await run.createScriptWithCredentials(randomUUID(), seed);
  assert.ok(owner);
  const copy = kit.copy(await run.port(), { kind: "empty" }, scriptId, owner.token);
  await kit.until(() => copy.text() === "word" || undefined);
  const original = copy.session.document();
  appendText(copy.session, " edited", 4);
  await kit.until(() => run.messages.includes(`stored:${scriptId}`) || undefined);
  using db = new DatabaseSync(join(kit.directory, DB_NAME), { readOnly: true });
  const rows = db.prepare("SELECT * FROM history_snapshots WHERE script = ? ORDER BY sequence").all(scriptId);
  assert.deepEqual(rows.map(row => row.sequence), [1, 2]);
  const [baseline, edited] = rows;
  assert.ok(baseline && edited);
  assert.equal(baseline.kind, "store");
  assert.equal(baseline.editors, "[]");
  assert.deepEqual(cutDocument(copy.session.ydoc,
    Y.decodeSnapshotV2(zstdDecompressSync(baseline.encoded_snapshot as Uint8Array))), original);
  assert.deepEqual(cutDocument(copy.session.ydoc,
    Y.decodeSnapshotV2(zstdDecompressSync(edited.encoded_snapshot as Uint8Array))), copy.session.document());
});

test("each changed relay store keeps its exact native cut across room unload, including a delete-only change", async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch();
  const port = await run.port();
  using db = new DatabaseSync(join(kit.directory, DB_NAME));
  const rows = () => db.prepare("SELECT * FROM history_snapshots ORDER BY sequence").all();
  async function forceStore() {
    const before = run.messages.length;
    run.send("force-store");
    await kit.until(() => run.messages.slice(before).find(message => String(message).startsWith("forced-store:")));
    assert.ok(run.messages.slice(before).includes("forced-store:false"));
  }
  await forceStore();
  assert.deepEqual(rows(), []);

  const copy = kit.copy(port);
  const observer = kit.copy(port);
  await kit.until(() => copy.text() === "word" || undefined);
  assert.equal(copy.session.ydoc.gc, false);
  appendText(copy.session, " retained", 4);
  const expected = [copy.session.document()];
  await kit.until(() => observer.text() === "word retained" || undefined);
  await forceStore();
  assert.equal(rows().length, 2);
  const [, first] = rows();
  assert.ok(first);
  assert.equal(first.format, "yjs-v2+zstd");
  const firstCut = Y.decodeSnapshotV2(zstdDecompressSync(first.encoded_snapshot as Uint8Array));

  const beforeDelete = Y.encodeStateVector(copy.session.ydoc);
  const range = copy.session.commands.anchorText({ beat: "R", cell: "narration" }, 4, 13);
  assert.equal(range.kind, "anchored");
  assert.equal(copy.session.commands.deleteText(range.range).kind, "written");
  assert.deepEqual(Y.encodeStateVector(copy.session.ydoc), beforeDelete);
  expected.push(copy.session.document());
  await kit.until(() => observer.text() === "word" || undefined);
  await forceStore();
  assert.equal(rows().length, 3);
  const beforeClose = run.messages.length;
  observer.close();
  copy.close();
  await kit.until(() => run.messages.slice(beforeClose).includes(`unloaded:${NAME}`) || undefined);
  await forceStore();
  const reloaded = kit.copy(port);
  await kit.until(() => reloaded.text() === "word" || undefined);
  const saved = rows();
  assert.deepEqual(saved.map(row => row.sequence), [1, 2, 3]);
  const second = saved[2];
  assert.ok(second);
  assert.deepEqual(cutDocument(reloaded.session.ydoc, firstCut), expected[0]);
  assert.deepEqual(cutDocument(reloaded.session.ydoc, Y.decodeSnapshotV2(zstdDecompressSync(second.encoded_snapshot as Uint8Array))), expected[1]);
});

test("a failed SQLite commit exposes neither the new head nor its snapshot", { timeout: 15_000 }, async t => {
  const kit = serverHarness(t);
  const seed = kit.seed();
  const run = kit.launch();
  const copy = kit.copy(await run.port());
  await kit.until(() => copy.text() === "word" || undefined);
  using db = new DatabaseSync(join(kit.directory, DB_NAME), { timeout: 5000 });
  db.exec(`CREATE TABLE missing_parent (id INTEGER PRIMARY KEY);
    CREATE TABLE commit_failure (id INTEGER REFERENCES missing_parent(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TRIGGER fail_commit AFTER INSERT ON history_snapshots
    BEGIN INSERT INTO commit_failure VALUES (1); END`);
  appendText(copy.session, " unsaved", 4);
  let failure: RelayStatusSnapshot["lastStorageFailure"];
  do {
    const response = await run.owner("status");
    const raw = await response.text();
    for (const detail of [kit.invitation().token, kit.directory, NAME]) {
      assert.equal(raw.includes(detail), false);
      assert.equal((run.output() + run.errors()).includes(detail), false);
    }
    failure = (JSON.parse(raw) as RelayStatusSnapshot).lastStorageFailure;
    if (failure) break;
    await delay(15, undefined, { signal: t.signal });
  } while (!t.signal.aborted);
  assert.equal(failure?.reason, "document-store-failed");
  assert.deepEqual(storedState(kit.directory), seed);
  assert.deepEqual(db.prepare("SELECT sequence FROM history_snapshots").all(), []);
  db.exec("DROP TRIGGER fail_commit");
  appendText(copy.session, " recovered", 12);
  await kit.until(() => run.messages.includes(`stored:${NAME}`) || undefined);
  assert.equal(storedText(kit.directory), "word unsaved recovered");
  assert.deepEqual(db.prepare("SELECT sequence FROM history_snapshots ORDER BY sequence").all().map(row => row.sequence), [1, 2]);
});

test("a failed version notification leaves the edit stored without reporting a storage failure", async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch({ SPLITPAGE_TEST_FAIL_HISTORY_NOTIFICATION: "1" });
  const copy = kit.copy(await run.port());
  await kit.until(() => copy.text() === "word" || undefined);
  appendText(copy.session, " saved", 4);
  await kit.until(() => run.messages.includes("history-notification-thrown") || undefined);
  const status = await (await run.owner("status")).json() as RelayStatusSnapshot;
  assert.equal(status.lastStorageFailure, null);
  await kit.until(() => run.errors().includes("Could not send a version history notification.") || undefined);
  assert.equal(storedText(kit.directory), "word saved");
  using db = new DatabaseSync(join(kit.directory, DB_NAME), { readOnly: true });
  assert.deepEqual(db.prepare("SELECT sequence FROM history_snapshots ORDER BY sequence").all().map(row => row.sequence), [1, 2]);
});

test("an unreadable latest snapshot leaves the next live head and cut durable", async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch();
  const copy = kit.copy(await run.port());
  await kit.until(() => copy.text() === "word" || undefined);
  appendText(copy.session, " one", 4);
  await kit.until(() => run.messages.includes(`stored:${NAME}`) || undefined);
  using db = new DatabaseSync(join(kit.directory, DB_NAME), { timeout: 5000 });
  db.exec("UPDATE history_snapshots SET encoded_snapshot = X'00' WHERE sequence = (SELECT max(sequence) FROM history_snapshots)");
  run.send("hold");
  await kit.until(() => run.messages.includes("armed") || undefined);
  const before = run.messages.length;
  appendText(copy.session, " two", 8);
  await kit.until(() => run.messages.slice(before).includes(`store-started:${NAME}`) || undefined);
  run.requestStop();
  await kit.until(() => run.messages.includes("stopping") || undefined);
  run.send("release");
  assert.deepEqual(await run.exit, { code: 0, exitSignal: null });
  assert.equal(storedText(kit.directory), "word one two");
  const rows = db.prepare("SELECT sequence, encoded_snapshot FROM history_snapshots ORDER BY sequence").all();
  assert.deepEqual(rows.map(row => row.sequence), [1, 2, 3]);
  assert.deepEqual(rows[1]?.encoded_snapshot, Uint8Array.of(0));
  const latest = rows.at(-1);
  assert.ok(latest);
  assert.equal(cutDocument(copy.session.ydoc,
    Y.decodeSnapshotV2(zstdDecompressSync(latest.encoded_snapshot as Uint8Array))).rows[0]?.audioText, "word one two");
});

test("opening a v8 relay first backs up the v8 tables and keeps the published list and bytes", async t => {
  const kit = serverHarness(t);
  const seed = kit.seed();
  const { token } = kit.provision(NAME);
  const encoded = zstdCompressSync(seed);
  const id = randomUUID(), at = 1;
  const path = join(kit.directory, DB_NAME);
  const v8Head = openNativeSession({ kind: "state", state: seed }, options);
  t.after(v8Head.close);
  appendText(v8Head, " before upgrade", 4);
  const preUpgrade = v8Head.document();
  {
    using v8 = new DatabaseSync(path);
    removeAccountSchema(v8);
    v8.exec(`ALTER TABLE scripts DROP COLUMN deleted_at; DROP TABLE update_journal; DROP TABLE update_quarantine;
      DROP TABLE IF EXISTS history_markers; DROP TABLE IF EXISTS history_snapshots;
      ALTER TABLE invitations DROP COLUMN access_level;
      ALTER TABLE scripts DROP COLUMN editors_can_name; PRAGMA user_version = 8`);
    v8.prepare("INSERT INTO versions VALUES (?, ?, 1, ?, ?, ?, '[\"Ada\"]', 'published')")
      .run(id, NAME, at, encoded.length, createHash("sha256").update(seed).digest());
    v8.prepare("INSERT INTO version_chunks VALUES (?, 0, ?)").run(id, encoded);
    v8.prepare("UPDATE documents SET state = ? WHERE name = ?").run(v8Head.encodeState(), NAME);
  }
  assert.throws(() => openWriter(kit.directory).close(), /must be backed up/);
  const env = { SPLITPAGE_DATA_DIR: kit.directory };
  const run = kit.launch({}, new URL("./server-process.ts", import.meta.url));
  const copy = kit.copy(await run.port());
  using db = new DatabaseSync(path, { readOnly: true });
  assert.equal(verifyDatabase(db), 18);
  const [archive, ...others] = readdirSync(join(kit.directory, "backups"));
  assert.ok(archive);
  assert.deepEqual(others, []);
  using before = new DatabaseSync(join(kit.directory, "backups", archive, DB_NAME), { readOnly: true });
  assert.equal(verifyDatabase(before), 8);
  assert.deepEqual(before.prepare("SELECT * FROM version_chunks").all(), db.prepare("SELECT * FROM version_chunks").all());

  await kit.until(() => copy.text() === "word before upgrade" || undefined);
  appendText(copy.session, " after upgrade", 19);
  await kit.until(() => run.messages.includes(`stored:${NAME}`) || undefined);
  const url = `scripts/${NAME}/versions`;
  assert.deepEqual(await (await run.owner(url, {}, token)).json(), [{ id, createdAt: at, bytes: encoded.length, names: ["Ada"] }]);
  assert.deepEqual(new Uint8Array(await (await run.owner(`${url}/${id}`, {}, token)).arrayBuffer()), seed);
  const cuts = db.prepare("SELECT * FROM history_snapshots ORDER BY sequence").all();
  assert.deepEqual(cuts.map(row => row.sequence), [1, 2]);
  const [baseline] = cuts;
  assert.ok(baseline);
  assert.deepEqual(cutDocument(copy.session.ydoc,
    Y.decodeSnapshotV2(zstdDecompressSync(baseline.encoded_snapshot as Uint8Array))), preUpgrade);
  {
    using writer = new DatabaseSync(path);
    writer.prepare("INSERT INTO history_markers (script, sequence, kind, name) VALUES (?, 1, 'named', 'Draft')").run(NAME);
  }
  const after = await backupRelay(env);
  const backup = join(kit.directory, "backups", after);
  const target = join(kit.directory, "restored");
  await restoreRelay(backup, target);
  using restored = new DatabaseSync(join(target, DB_NAME));
  assert.equal(verifyDatabase(restored), 18);
  for (const table of ["history_snapshots", "history_markers"]) {
    assert.deepEqual(restored.prepare(`SELECT * FROM ${table}`).all(), db.prepare(`SELECT * FROM ${table}`).all());
  }
  const status = await (await run.owner("status")).json();
  assert.equal(status.headBytes, storedState(kit.directory).length);
  assert.equal(status.snapshotBytes, db.prepare("SELECT sum(length(encoded_snapshot)) AS bytes FROM history_snapshots").get()?.bytes);
  assert.equal(status.backupGrowthBytes,
    statSync(join(backup, DB_NAME)).size - statSync(join(kit.directory, "backups", archive, DB_NAME)).size);
  using original = new DatabaseSync(join(backup, DB_NAME));
  original.exec("UPDATE invitations SET revoked = 1");
  restored.exec("DELETE FROM history_markers");
  assert.throws(() => verifyCopy(original, restored), /missing history markers/);
  restored.exec("DELETE FROM history_snapshots");
  assert.throws(() => verifyCopy(original, restored), /missing history snapshots/);
});

test("a former GC-on cache syncs its unsent edits in one cut and reads history from fresh relay bytes", async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch();
  const port = await run.port();
  const copy = kit.copy(port);
  await kit.until(() => copy.text() === "word" || undefined);
  appendText(copy.session, " retained", 4);
  await kit.until(() => run.messages.includes(`stored:${NAME}`) || undefined);
  const range = copy.session.commands.anchorText({ beat: "R", cell: "narration" }, 4, 13);
  assert.equal(range.kind, "anchored");
  assert.equal(copy.session.commands.deleteText(range.range).kind, "written");
  await kit.until(() => run.messages.filter(message => message === `stored:${NAME}`).length === 2 || undefined);
  const old = new Y.Doc();
  Y.applyUpdate(old, storedState(kit.directory));
  const legacyCache = Y.encodeStateAsUpdate(old);
  assert.equal(Buffer.from(legacyCache).includes(" retained"), false);
  const offline = openNativeSession({ kind: "stored-script", state: legacyCache }, options);
  old.destroy();
  appendText(offline, " offline", 4);
  appendText(offline, " edits", 12);
  const returned = kit.copy(port, { kind: "stored-script", state: offline.encodeState() });
  offline.close();
  await kit.until(() => run.messages.filter(message => message === `stored:${NAME}`).length === 3 || undefined);
  assert.equal(storedText(kit.directory), "word offline edits");
  using db = new DatabaseSync(join(kit.directory, DB_NAME), { readOnly: true });
  const rows = db.prepare("SELECT kind, encoded_snapshot FROM history_snapshots ORDER BY sequence").all();
  assert.deepEqual(rows.map(row => row.kind), ["store", "store", "store", "reconnect"]);
  const [, first] = rows;
  assert.ok(first);
  const marker = Y.decodeSnapshotV2(zstdDecompressSync(first.encoded_snapshot as Uint8Array));
  const fresh = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(fresh, await returned.relay.readHistoryBase(t.signal));
    assert.equal(cutDocument(fresh, marker).rows[0]?.audioText, "word retained");
  } finally {
    fresh.destroy();
  }
});
