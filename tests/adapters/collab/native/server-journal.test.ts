import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { zstdCompressSync } from "node:zlib";
import { writeVarUint } from "lib0/encoding";
import { messageYjsSyncStep2 } from "y-protocols/sync";
import * as Y from "yjs";
import { scriptAccess } from "../../../../collab-server/access.ts";
import { backupRelay, restoreRelay, verifyCopy } from "../../../../collab-server/backup.ts";
import { scriptUsageKey } from "../../../../collab-server/diagnostics.ts";
import type { RelayStatusSnapshot } from "../../../../collab-server/status.ts";
import { DB_NAME, openWriter, verifyDatabase } from "../../../../collab-server/storage.ts";
import { DURABLE_ACKS, STORAGE_UNAVAILABLE } from "../../../../shared/collaboration-durability.ts";
import { NAME, removeAccountSchema, serverHarness, storedState, storedText } from "./server-harness.ts";
import { journalProbe } from "./server-journal-probe.ts";

const PROCESS = new URL("./server-process.ts", import.meta.url);
const DEFER_STORE = { SPLITPAGE_STORE_DEBOUNCE_MS: "60000", SPLITPAGE_STORE_MAX_DEBOUNCE_MS: "60000" };

function updateRows(db: DatabaseSync) {
  return db.prepare("SELECT seq, payload, editor, returning_sync FROM update_journal ORDER BY seq").all();
}

function incompleteParentUpdate() {
  const encoder = new Y.UpdateEncoderV1();
  const id = Y.createID(1234, 0);
  writeVarUint(encoder.restEncoder, 1);
  writeVarUint(encoder.restEncoder, 1);
  encoder.writeClient(id.client);
  writeVarUint(encoder.restEncoder, id.clock);
  new Y.Item(id, null, Y.createID(id.client, 5), null, null, null, null, new Y.ContentAny(["unreplayable"]))
    .write(encoder, 0);
  writeVarUint(encoder.restEncoder, 0);
  return encoder.toUint8Array();
}

test("viewer writes and undecodable bytes never enter the journal", { timeout: 15_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const ownerToken = kit.provision(NAME).token;
  let viewerToken: string;
  {
    using db = openWriter(kit.directory);
    viewerToken = scriptAccess(db).issue(NAME, "screening", "viewer").token;
  }
  const port = await kit.launch(DEFER_STORE).port();
  const viewer = await journalProbe(t, port, viewerToken);
  const writer = await journalProbe(t, port, ownerToken);
  const source = new Y.Doc();
  t.after(() => source.destroy());
  source.getMap("fixture").set("viewer", "must stay local");
  const update = Y.encodeStateAsUpdate(source);
  viewer.update(update);
  viewer.update(update, messageYjsSyncStep2);
  await viewer.until(() => viewer.statuses.length === 2 || undefined);
  assert.deepEqual(viewer.statuses, [false, false]);
  assert.equal(viewer.stateless.includes(DURABLE_ACKS), false);
  writer.update(Uint8Array.of(1));
  assert.equal(await writer.closed(), "invalid-update");
  using db = new DatabaseSync(join(kit.directory, DB_NAME));
  assert.deepEqual(updateRows(db), []);
});

test("write authority is rechecked after waiting for a different connection's journaled update", { timeout: 15_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const owner = kit.provision(NAME);
  let editor;
  {
    using db = openWriter(kit.directory);
    editor = scriptAccess(db).issue(NAME, "other writer", "guest");
  }
  const run = kit.launch(DEFER_STORE);
  const port = await run.port();
  const holder = await journalProbe(t, port, owner.token);
  const queued = await journalProbe(t, port, editor.token);
  const source = new Y.Doc();
  t.after(() => source.destroy());
  source.getText("fixture").insert(0, "committed");
  const first = Y.encodeStateAsUpdate(source);
  const vector = Y.encodeStateVector(source);
  source.getText("fixture").insert(9, " refused");
  const second = Y.encodeStateAsUpdate(source, vector);
  run.send("hold-after-commit");
  await kit.until(() => run.messages.includes("commit-armed") || undefined);
  holder.update(first);
  await kit.until(() => run.messages.includes("commit-held") || undefined);
  queued.update(second);
  await kit.until(() => run.messages.includes("queued-behind-commit") || undefined);
  run.send(`revoke:${editor.id}`);
  await kit.until(() => run.messages.includes("revoked") || undefined);
  run.send("release-commit");
  await holder.until(() => holder.statuses[0] === true || undefined);
  await queued.closed();
  holder.barrier("only-first", first);
  await holder.until(() => holder.confirmed("only-first") || undefined);
  using db = new DatabaseSync(join(kit.directory, DB_NAME));
  assert.deepEqual(updateRows(db).map(row => row.payload), [first]);
});

test("a barrier waits for the other writer's lane and answers the original request", { timeout: 8_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch(DEFER_STORE);
  const port = await run.port();
  const { token } = kit.invitation();
  const writer = await journalProbe(t, port, token);
  const holder = await journalProbe(t, port, token);
  const source = new Y.Doc();
  t.after(() => source.destroy());
  const text = source.getText("barrier");
  text.insert(0, "A");
  const applied = Y.encodeStateAsUpdate(source);
  const vector = Y.encodeStateVector(source);
  writer.update(applied);
  await writer.until(() => writer.statuses[0] === true || undefined);

  run.send("hold-after-commit");
  await kit.until(() => run.messages.includes("commit-armed") || undefined);
  text.insert(1, "B");
  holder.update(Y.encodeStateAsUpdate(source, vector));
  await kit.until(() => run.messages.includes("commit-held") || undefined);
  writer.barrier("original-request", applied);
  await writer.load();
  assert.equal(writer.confirmed("original-request"), false);

  run.send("release-commit");
  await holder.until(() => holder.statuses[0] === true || undefined);
  await writer.until(() => writer.confirmed("original-request") || undefined);
});

test("SQLite full leaves the writer connected and withholds its receipts", { timeout: 15_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch(DEFER_STORE);
  const writer = await journalProbe(t, await run.port(), kit.invitation().token);
  using db = new DatabaseSync(join(kit.directory, DB_NAME));
  run.send("fill-disk");
  await kit.until(() => run.messages.includes("disk-full") || undefined);
  const source = new Y.Doc();
  t.after(() => source.destroy());
  source.getText("fixture").insert(0, "retry".repeat(10_000));
  const update = Y.encodeStateAsUpdate(source);
  writer.update(update);
  await writer.until(() => writer.statuses.length === 1 || undefined);
  assert.deepEqual(writer.statuses, [false]);
  assert.ok(writer.stateless.includes(STORAGE_UNAVAILABLE));
  writer.barrier("refused");
  await writer.load();
  assert.equal(writer.confirmed("refused"), false);
  assert.equal(writer.doc.getText("fixture").toString(), "");
  assert.deepEqual(updateRows(db), []);
  const status = await (await run.owner("status")).json() as RelayStatusSnapshot;
  assert.equal(status.lastStorageFailure?.reason, STORAGE_UNAVAILABLE);
  run.send("free-disk");
  await kit.until(() => run.messages.includes("disk-available") || undefined);
  writer.update(update);
  await writer.until(() => writer.statuses.length === 2 || undefined);
  assert.deepEqual(writer.statuses, [false, true]);
  assert.deepEqual(updateRows(db).map(row => row.payload), [update]);
  writer.close();
  const fresh = await journalProbe(t, await run.port(), kit.invitation().token);
  fresh.barrier("retried", update);
  await fresh.until(() => fresh.confirmed("retried") || undefined);
});

test("a returning sync journals an offline burst before its receipt survives restart", { timeout: 15_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch(DEFER_STORE);
  const port = await run.port();
  const { token } = kit.invitation();
  const initial = await journalProbe(t, port, token);
  const vector = Y.encodeStateVector(initial.doc);
  initial.close();
  await initial.closed();
  const text = initial.doc.getText("burst");
  for (let i = 0; i < 100; i++) text.insert(i, String(i % 10));
  const update = Y.encodeStateAsUpdate(initial.doc, vector);
  const returning = await journalProbe(t, port, token);
  returning.update(update, messageYjsSyncStep2);
  returning.barrier("burst", update);
  await returning.until(() => returning.confirmed("burst") || undefined);
  {
    using persisted = new DatabaseSync(join(kit.directory, DB_NAME), { readOnly: true });
    assert.deepEqual(updateRows(persisted).map(row => [row.payload, row.returning_sync]), [[update, 1]]);
  }
  assert.equal((await run.stop("kill")).exitSignal, "SIGKILL");
  await returning.closed();
  const fresh = await journalProbe(t, await kit.launch().port(), token);
  assert.equal(fresh.doc.getText("burst").toString(), "0123456789".repeat(10));
  assert.equal(Y.snapshotContainsUpdate(Y.snapshot(fresh.doc), update), true);
});

test("pending deletes block receipts and survive stores until their dependency integrates", { timeout: 15_000 }, async t => {
  const kit = serverHarness(t);
  const head = kit.seed();
  const run = kit.launch(DEFER_STORE);
  const writer = await journalProbe(t, await run.port(), kit.invitation().token);
  assert.ok(writer.stateless.includes(DURABLE_ACKS));
  const source = new Y.Doc();
  t.after(() => source.destroy());
  source.getText("fixture").insert(0, "delete me");
  const insert = Y.encodeStateAsUpdate(source);
  const vector = Y.encodeStateVector(source);
  source.getText("fixture").delete(0, 9);
  const deletion = Y.encodeStateAsUpdate(source, vector);
  assert.deepEqual(Y.decodeUpdate(deletion).structs, []);
  writer.update(deletion);
  await writer.until(() => writer.statuses.length === 1 || undefined);
  assert.deepEqual(writer.statuses, [true]);
  writer.barrier("pending");
  await writer.load();
  assert.equal(writer.confirmed("pending"), false);
  run.send("force-store");
  await kit.until(() => run.messages.includes("forced-store:false") || undefined);
  using db = new DatabaseSync(join(kit.directory, DB_NAME));
  assert.deepEqual(updateRows(db).map(row => row.payload), [deletion]);
  assert.deepEqual(storedState(kit.directory), head);

  writer.update(insert, messageYjsSyncStep2);
  writer.update(insert);
  writer.barrier("integrated", deletion);
  await writer.until(() => writer.confirmed("integrated") || undefined);
  assert.deepEqual(writer.statuses, [true, true, true]);
  assert.deepEqual(updateRows(db).map(row => row.returning_sync), [0, 1, 0]);
  const peer = await journalProbe(t, await run.port(), kit.invitation().token);
  assert.equal(peer.doc.getText("fixture").toString(), "");
  assert.equal(Y.snapshotContainsUpdate(Y.snapshot(peer.doc), deletion), true);
  run.send("force-store");
  await kit.until(() => run.messages.filter(message => message === "forced-store:false").length === 2 || undefined);
  assert.deepEqual(updateRows(db), []);
  const status = await (await run.owner("status")).json() as RelayStatusSnapshot;
  assert.deepEqual(status.updateQuarantine, []);
  writer.update(deletion);
  await writer.until(() => writer.statuses.length === 4 || undefined);
  assert.deepEqual(updateRows(db).map(row => row.seq), [4]);
  run.send("force-store");
  await kit.until(() => run.messages.filter(message => message === "forced-store:false").length === 3 || undefined);
  assert.deepEqual(updateRows(db), []);
  assert.equal(db.prepare("SELECT version_generation FROM documents").get()?.version_generation, 1);
});

test("a replay failure quarantines the bad row and uncovered suffix with the script still writable", { timeout: 15_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const { token } = kit.provision(NAME);
  const bad = incompleteParentUpdate();
  const source = new Y.Doc();
  const trial = new Y.Doc();
  t.after(() => { source.destroy(); trial.destroy(); });
  assert.doesNotThrow(() => Y.decodeUpdate(bad));
  assert.throws(() => Y.applyUpdate(trial, bad));
  source.getMap("fixture").set("before", "kept");
  const prefix = Y.encodeStateAsUpdate(source);
  const vector = Y.encodeStateVector(source);
  source.getMap("fixture").set("after", "quarantined");
  const suffix = Y.encodeStateAsUpdate(source, vector);
  {
    using db = openWriter(kit.directory);
    const journal = db.prepare("INSERT INTO update_journal VALUES (?, ?, ?, 1, ?, ?)");
    journal.run(NAME, 1, prefix, "writer", 1);
    journal.run(NAME, 2, bad, "private-editor", 0);
    journal.run(NAME, 3, suffix, null, 0);
    journal.run(NAME, 4, prefix, null, 0);
  }
  const run = kit.launch(DEFER_STORE);
  const writer = await journalProbe(t, await run.port(), token);
  assert.equal(writer.stateless.includes(DURABLE_ACKS), false);
  assert.deepEqual(writer.doc.getMap("fixture").toJSON(), { before: "kept" });
  using db = new DatabaseSync(join(kit.directory, DB_NAME));
  assert.deepEqual(updateRows(db), []);
  const quarantine = () => db.prepare("SELECT seq, payload, reason FROM update_quarantine ORDER BY seq").all()
    .map(row => [row.seq, row.payload, row.reason]);
  const preserved = [[2, bad, "apply-failed"], [3, suffix, "uncovered-suffix"]];
  assert.deepEqual(quarantine(), preserved);
  const reply = await (await run.owner("status")).text();
  const status = JSON.parse(reply) as RelayStatusSnapshot;
  assert.deepEqual(status.updateQuarantine, [{ key: scriptUsageKey(NAME), rows: 2, bytes: bad.length + suffix.length }]);
  for (const value of [NAME, token, "private-editor", "unreplayable", "uncovered-suffix"]) assert.equal(reply.includes(value), false);
  writer.update(suffix);
  await writer.until(() => writer.statuses[0] === true || undefined);
  writer.barrier("quarantined");
  await writer.load();
  assert.equal(writer.confirmed("quarantined"), false);
  assert.equal(writer.doc.getMap("fixture").get("after"), "quarantined");
  assert.deepEqual(quarantine(), preserved);
});

test("a stock applied status after a failed apply neither confirms nor trims that row", { timeout: 15_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch(DEFER_STORE);
  const port = await run.port();
  const { token } = kit.invitation();
  const writer = await journalProbe(t, port, token);
  const bad = incompleteParentUpdate();
  writer.update(bad);
  await writer.until(() => writer.statuses.length === 1 || undefined);
  assert.deepEqual(writer.statuses, [true]);
  writer.barrier("failed-apply");
  await writer.load();
  assert.equal(writer.confirmed("failed-apply"), false);

  const source = new Y.Doc();
  t.after(() => source.destroy());
  source.getText("healthy").insert(0, "safe");
  const valid = Y.encodeStateAsUpdate(source);
  const healthy = await journalProbe(t, port, token);
  healthy.update(valid);
  await healthy.until(() => healthy.statuses[0] === true || undefined);
  healthy.barrier("behind-failed-row");
  await healthy.load();
  assert.equal(healthy.confirmed("behind-failed-row"), false);
  run.send("force-store");
  await kit.until(() => run.messages.includes("forced-store:false") || undefined);
  using db = new DatabaseSync(join(kit.directory, DB_NAME));
  assert.deepEqual(updateRows(db).map(row => row.payload), [bad]);
  healthy.barrier("covered-by-head");
  await healthy.load();
  assert.equal(healthy.confirmed("covered-by-head"), false);
});

test("a returning copy restores receipts after its recovered quarantine bytes are covered by the stored head", { timeout: 15_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const { token } = kit.provision(NAME);
  const source = new Y.Doc();
  t.after(() => source.destroy());
  const text = source.getText("recovered");
  text.insert(0, "first");
  const vector = Y.encodeStateVector(source);
  text.insert(5, " second");
  const pending = Y.encodeStateAsUpdate(source, vector);
  using db = new DatabaseSync(join(kit.directory, DB_NAME));
  db.prepare("INSERT INTO update_journal VALUES (?, 1, ?, 1, NULL, 0)").run(NAME, pending);
  const run = kit.launch(DEFER_STORE);
  const port = await run.port();
  const returning = await journalProbe(t, port, token);
  assert.equal(returning.stateless.includes(DURABLE_ACKS), false);
  assert.equal(returning.doc.getText("recovered").toString(), "");
  const quarantined = db.prepare("SELECT payload, reason, verified_at FROM update_quarantine").get();
  assert.deepEqual(quarantined?.payload, pending);
  assert.equal(quarantined?.reason, "uncovered");
  assert.equal(quarantined?.verified_at, null);
  returning.update(Y.encodeStateAsUpdate(source), messageYjsSyncStep2);
  await returning.until(() => returning.statuses[0] === true || undefined);
  returning.barrier("before-store", pending);
  await returning.load();
  assert.equal(returning.confirmed("before-store"), false);
  run.send("force-store");
  await kit.until(() => run.messages.includes("forced-store:false") || undefined);
  const recovered = db.prepare("SELECT payload, verified_at FROM update_quarantine").get();
  assert.deepEqual(recovered?.payload, pending);
  assert.equal(typeof recovered?.verified_at, "number");
  const fresh = await journalProbe(t, port, token);
  assert.ok(fresh.stateless.includes(DURABLE_ACKS));
  assert.equal(fresh.doc.getText("recovered").toString(), "first second");
  fresh.barrier("verified", pending);
  await fresh.until(() => fresh.confirmed("verified") || undefined);
  const status = await (await run.owner("status")).json() as RelayStatusSnapshot;
  assert.deepEqual(status.updateQuarantine, []);
});

test("a duplicate returning sync verifies quarantined content already in the stored head", { timeout: 15_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const { token } = kit.provision(NAME);
  const source = new Y.Doc();
  t.after(() => source.destroy());
  const text = source.getText("recovered");
  text.insert(0, "A");
  const vector = Y.encodeStateVector(source);
  text.insert(1, "B");
  const pending = Y.encodeStateAsUpdate(source, vector);
  const recovered = Y.encodeStateAsUpdate(source);
  using db = new DatabaseSync(join(kit.directory, DB_NAME));
  db.prepare("INSERT INTO update_journal VALUES (?, 1, ?, 1, NULL, 0)").run(NAME, pending);
  const run = kit.launch(DEFER_STORE);
  const port = await run.port();
  const writer = await journalProbe(t, port, token);
  writer.update(recovered);
  await writer.until(() => writer.statuses[0] === true || undefined);
  run.send("force-store");
  await kit.until(() => run.messages.includes("forced-store:false") || undefined);
  const verification = () => db.prepare("SELECT verified_at FROM update_quarantine").get()?.verified_at;
  assert.equal(verification(), null);

  const returning = await journalProbe(t, port, token);
  assert.equal(returning.stateless.includes(DURABLE_ACKS), false);
  assert.equal(returning.doc.getText("recovered").toString(), "AB");
  returning.update(recovered, messageYjsSyncStep2);
  await returning.until(() => returning.statuses[0] === true || undefined);
  returning.barrier("duplicate-recovery", pending);
  await returning.until(() => returning.confirmed("duplicate-recovery") || undefined);
  assert.equal(typeof verification(), "number");
  run.send("force-store");
  await kit.until(() => run.messages.filter(message => message === "forced-store:false").length === 2 || undefined);
  assert.deepEqual(updateRows(db), []);
  assert.equal(typeof verification(), "number");
  const fresh = await journalProbe(t, port, token);
  assert.ok(fresh.stateless.includes(DURABLE_ACKS));
});

test("an unrelated returning update cannot verify quarantine bytes already in the stored head", { timeout: 15_000 }, async t => {
  const kit = serverHarness(t);
  const seed = kit.seed();
  const { token } = kit.provision(NAME);
  const source = new Y.Doc();
  const unrelated = new Y.Doc();
  t.after(() => { source.destroy(); unrelated.destroy(); });
  const text = source.getText("recovered");
  text.insert(0, "A");
  const vector = Y.encodeStateVector(source);
  text.insert(1, "B");
  const pending = Y.encodeStateAsUpdate(source, vector);
  const recovered = Y.encodeStateAsUpdate(source);
  unrelated.getText("unrelated").insert(0, "X");
  const update = Y.encodeStateAsUpdate(unrelated);
  using db = new DatabaseSync(join(kit.directory, DB_NAME));
  db.prepare("UPDATE documents SET state = ? WHERE name = ?").run(Y.mergeUpdates([seed, recovered]), NAME);
  db.prepare("INSERT INTO update_quarantine VALUES (?, 1, ?, 1, NULL, 0, 'uncovered', 2, NULL)").run(NAME, pending);
  const verification = () => db.prepare("SELECT verified_at FROM update_quarantine").get()?.verified_at;

  const run = kit.launch(DEFER_STORE);
  const port = await run.port();
  const returning = await journalProbe(t, port, token);
  assert.equal(returning.doc.getText("recovered").toString(), "AB");
  assert.equal(returning.stateless.includes(DURABLE_ACKS), false);
  returning.update(update, messageYjsSyncStep2);
  await returning.until(() => returning.statuses[0] === true || undefined);
  returning.barrier("unrelated", update);
  await returning.load();
  assert.equal(verification(), null);
  assert.equal(returning.confirmed("unrelated"), false);

  run.send("force-store");
  await kit.until(() => run.messages.includes("forced-store:false") || undefined);
  assert.equal(verification(), null);
  const fresh = await journalProbe(t, port, token);
  assert.equal(fresh.doc.getText("unrelated").toString(), "X");
  assert.equal(fresh.stateless.includes(DURABLE_ACKS), false);
  fresh.barrier("still-quarantined", pending);
  await fresh.load();
  assert.equal(fresh.confirmed("still-quarantined"), false);

  fresh.update(recovered, messageYjsSyncStep2);
  await fresh.until(() => fresh.statuses[0] === true || undefined);
  fresh.barrier("verified", pending);
  await fresh.until(() => fresh.confirmed("verified") || undefined);
  assert.equal(typeof verification(), "number");
});

for (const save of ["store", "restore", "replay"] as const) {
  test(`a ${save} after v11 migration preserves pending bytes owned by the old head`, { timeout: 15_000 }, async t => {
    const kit = serverHarness(t);
    const seed = kit.seed();
    const { token } = kit.provision(NAME);
    const source = new Y.Doc({ gc: false });
    const legacy = new Y.Doc({ gc: false });
    const unrelated = new Y.Doc({ gc: false });
    t.after(() => { source.destroy(); legacy.destroy(); unrelated.destroy(); });
    const text = source.getText("legacy");
    text.insert(0, "A");
    const first = Y.encodeStateAsUpdate(source);
    const vector = Y.encodeStateVector(source);
    text.insert(1, "B");
    Y.applyUpdate(legacy, seed);
    Y.applyUpdate(legacy, Y.encodeStateAsUpdate(source, vector));
    assert.ok(legacy.store.pendingStructs);
    const cut = Y.encodeSnapshotV2(Y.snapshot(legacy));
    unrelated.getMap("fixture").set("edited", true);
    const edit = Y.encodeStateAsUpdate(unrelated);
    using db = new DatabaseSync(join(kit.directory, DB_NAME));
    db.prepare("UPDATE documents SET state = ? WHERE name = ?").run(Y.encodeStateAsUpdate(legacy), NAME);
    db.prepare("INSERT INTO history_snapshots VALUES (?, 1, 1, 'yjs-v2+zstd', ?, '[]', 'store')")
      .run(NAME, zstdCompressSync(cut));
    removeAccountSchema(db);
    db.exec("ALTER TABLE scripts DROP COLUMN deleted_at; DROP TABLE update_journal; DROP TABLE update_quarantine; PRAGMA user_version = 11");
    assert.equal(verifyDatabase(db), 11);
    const run = kit.launch(DEFER_STORE, PROCESS);
    const port = await run.port();
    assert.equal(verifyDatabase(db), 15);
    if (save === "replay") {
      db.prepare("INSERT INTO update_journal VALUES (?, 1, ?, 1, NULL, 0)").run(NAME, edit);
    }
    const writer = await journalProbe(t, port, token);
    assert.equal(writer.doc.getText("legacy").toString(), "");
    if (save === "store") {
      writer.update(edit);
      await writer.until(() => writer.statuses[0] === true || undefined);
      run.send("force-store");
      await kit.until(() => run.messages.includes("forced-store:false") || undefined);
    } else if (save === "restore") {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(cut.length);
      const response = await run.owner(`scripts/${NAME}/history/v1/1/restore`, {
        method: "POST", headers: { "Content-Type": "application/octet-stream", "Splitpage-Restored-By": "Writer" },
        body: Buffer.concat([length, cut, edit])
      }, token);
      assert.deepEqual(await response.json(), { kind: "restored" });
    }
    assert.deepEqual(updateRows(db), []);
    assert.equal(db.prepare("SELECT count(*) AS rows FROM update_quarantine").get()?.rows, 0);
    assert.equal((await run.stop("kill")).exitSignal, "SIGKILL");
    await writer.closed();
    const fresh = await journalProbe(t, await kit.launch(DEFER_STORE).port(), token);
    assert.equal(fresh.doc.getMap("fixture").get("edited"), true);
    fresh.update(first);
    await fresh.until(() => fresh.statuses[0] === true || undefined);
    await fresh.load();
    assert.equal(fresh.doc.getText("legacy").toString(), "AB");
  });
}

test("v11 upgrade backs up the source and rolls back both tables if migration is interrupted", { timeout: 15_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  kit.provision(NAME);
  using db = new DatabaseSync(join(kit.directory, DB_NAME));
  removeAccountSchema(db);
  db.exec("ALTER TABLE scripts DROP COLUMN deleted_at; DROP TABLE update_journal; DROP TABLE update_quarantine; PRAGMA user_version = 11");
  assert.equal(verifyDatabase(db), 11);
  db.exec("CREATE TABLE update_quarantine (conflict TEXT)");
  assert.throws(() => openWriter(kit.directory, 11).close(), /could not be opened or initialized/);
  assert.equal(verifyDatabase(db), 11);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'update_journal'").get(), undefined);
  db.exec("DROP TABLE update_quarantine");
  await kit.launch({}, PROCESS).port();
  assert.equal(verifyDatabase(db), 15);
  const [archive] = readdirSync(join(kit.directory, "backups"));
  assert.ok(archive);
  using before = new DatabaseSync(join(kit.directory, "backups", archive, DB_NAME), { readOnly: true });
  assert.equal(verifyDatabase(before), 11);
  assert.equal(storedText(kit.directory), "word");
});

test("backup verifies journal and quarantine bytes and an isolated restore replays the committed edit", { timeout: 15_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const { token } = kit.provision(NAME);
  const run = kit.launch(DEFER_STORE);
  const writer = await journalProbe(t, await run.port(), token);
  const source = new Y.Doc();
  t.after(() => source.destroy());
  source.getText("fixture").insert(0, "archived");
  const edit = Y.encodeStateAsUpdate(source);
  writer.update(edit);
  await writer.until(() => writer.statuses[0] === true || undefined);
  const bad = incompleteParentUpdate();
  {
    using live = new DatabaseSync(join(kit.directory, DB_NAME));
    live.prepare("INSERT INTO update_quarantine VALUES (?, 2, ?, 1, NULL, 0, 'apply-failed', 2, NULL)").run(NAME, bad);
  }
  const archive = join(kit.directory, "backups", await backupRelay({ SPLITPAGE_DATA_DIR: kit.directory }));
  const target = join(kit.directory, "isolated");
  await restoreRelay(archive, target);
  {
    using saved = new DatabaseSync(join(archive, DB_NAME), { readOnly: true });
    using restored = new DatabaseSync(join(target, DB_NAME));
    assert.deepEqual(updateRows(restored), updateRows(saved));
    assert.equal(restored.prepare("SELECT revoked FROM invitations").get()?.revoked, 1);
    restored.exec("UPDATE invitations SET revoked = 0");
    verifyCopy(saved, restored);
    restored.exec("UPDATE update_journal SET editor = 'different'");
    assert.throws(() => verifyCopy(saved, restored), /update_journal differ/);
    restored.exec("UPDATE update_journal SET editor = NULL; UPDATE update_quarantine SET reason = 'uncovered'");
    assert.throws(() => verifyCopy(saved, restored), /update_quarantine differ/);
    restored.exec("UPDATE update_quarantine SET reason = 'apply-failed'; UPDATE invitations SET revoked = 1");
  }
  const isolated = kit.launch({ SPLITPAGE_DATA_DIR: target }, PROCESS);
  const port = await isolated.port();
  const reset = await isolated.owner(`scripts/${NAME}/reset`, { method: "POST" });
  const freshToken = (await reset.json() as { token: string }).token;
  const fresh = await journalProbe(t, port, freshToken);
  assert.equal(fresh.doc.getText("fixture").toString(), "archived");
  assert.equal(fresh.stateless.includes(DURABLE_ACKS), false);
  using restored = new DatabaseSync(join(target, DB_NAME), { readOnly: true });
  assert.deepEqual(updateRows(restored), []);
  assert.deepEqual(restored.prepare("SELECT payload FROM update_quarantine").get()?.payload, bad);
});
