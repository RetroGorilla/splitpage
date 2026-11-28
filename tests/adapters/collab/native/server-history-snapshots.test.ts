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
import { appendText, NAME, serverHarness, storedState, storedText } from "./server-harness.ts";

const options = { actor: "writer", sanitize: (value: unknown) => typeof value === "string" ? value : "" };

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
  assert.equal(rows().length, 1);
  const [first] = rows();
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
  assert.equal(rows().length, 2);
  const beforeClose = run.messages.length;
  observer.close();
  copy.close();
  await kit.until(() => run.messages.slice(beforeClose).includes(`unloaded:${NAME}`) || undefined);
  await forceStore();
  const reloaded = kit.copy(port);
  await kit.until(() => reloaded.text() === "word" || undefined);
  const saved = rows();
  assert.deepEqual(saved.map(row => row.sequence), [1, 2]);
  const second = saved[1];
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
    for (const detail of ["test attribution write failure", kit.invitation().token, kit.directory, NAME]) {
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
  assert.equal(db.prepare("SELECT sequence FROM history_snapshots").get()?.sequence, 1);
});

test("opening a v8 relay first backs up the v8 tables and keeps the published list and bytes", async t => {
  const kit = serverHarness(t);
  const seed = kit.seed();
  const { token } = kit.provision(NAME);
  const encoded = zstdCompressSync(seed);
  const id = randomUUID(), at = 1;
  const path = join(kit.directory, DB_NAME);
  {
    using v8 = new DatabaseSync(path);
    v8.exec("DROP TABLE IF EXISTS history_markers; DROP TABLE IF EXISTS history_snapshots; PRAGMA user_version = 8");
    v8.prepare("INSERT INTO versions VALUES (?, ?, 1, ?, ?, ?, '[\"Ada\"]', 'published')")
      .run(id, NAME, at, encoded.length, createHash("sha256").update(seed).digest());
    v8.prepare("INSERT INTO version_chunks VALUES (?, 0, ?)").run(id, encoded);
  }
  assert.throws(() => openWriter(kit.directory).close(), /must be backed up/);
  const env = { SPLITPAGE_DATA_DIR: kit.directory };
  const run = kit.launch({ SPLITPAGE_VERSION_THIN_INTERVAL_MS: "1", SPLITPAGE_VERSION_INTERVAL_MS: "1" },
    new URL("./server-process.ts", import.meta.url));
  const copy = kit.copy(await run.port());
  using db = new DatabaseSync(path, { readOnly: true });
  assert.equal(verifyDatabase(db), 9);
  const [archive, ...others] = readdirSync(join(kit.directory, "backups"));
  assert.ok(archive);
  assert.deepEqual(others, []);
  using before = new DatabaseSync(join(kit.directory, "backups", archive, DB_NAME), { readOnly: true });
  assert.equal(verifyDatabase(before), 8);
  assert.deepEqual(before.prepare("SELECT * FROM version_chunks").all(), db.prepare("SELECT * FROM version_chunks").all());

  await kit.until(() => copy.text() === "word" || undefined);
  appendText(copy.session, " after upgrade", 4);
  await kit.until(() => run.messages.includes(`stored:${NAME}`) || undefined);
  const url = `scripts/${NAME}/versions`;
  assert.deepEqual(await (await run.owner(url, {}, token)).json(), [{ id, createdAt: at, bytes: encoded.length, names: ["Ada"] }]);
  assert.deepEqual(new Uint8Array(await (await run.owner(`${url}/${id}`, {}, token)).arrayBuffer()), seed);
  assert.equal(db.prepare("SELECT count(*) AS count FROM history_snapshots").get()?.count, 1);
  {
    using writer = new DatabaseSync(path);
    writer.prepare("INSERT INTO history_markers (script, sequence, kind, name) VALUES (?, 1, 'named', 'Draft')").run(NAME);
  }
  const after = await backupRelay(env);
  const backup = join(kit.directory, "backups", after);
  const target = join(kit.directory, "restored");
  await restoreRelay(backup, target);
  using restored = new DatabaseSync(join(target, DB_NAME));
  assert.equal(verifyDatabase(restored), 9);
  for (const table of ["history_snapshots", "history_markers"]) {
    assert.deepEqual(restored.prepare(`SELECT * FROM ${table}`).all(), db.prepare(`SELECT * FROM ${table}`).all());
  }
  const status = await (await run.owner("status")).json();
  assert.equal(status.headBytes, storedState(kit.directory).length);
  assert.equal(status.markerBytes, db.prepare("SELECT length(encoded_snapshot) AS bytes FROM history_snapshots").get()?.bytes);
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
  assert.deepEqual(rows.map(row => row.kind), ["store", "store", "reconnect"]);
  const [first] = rows;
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
