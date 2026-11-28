import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import type { Document } from "@hocuspocus/server";
import { applyUpdate, Doc, encodeStateAsUpdate, mergeUpdates } from "yjs";
import { scriptAccess } from "../../../../collab-server/access.ts";
import { backupRelay, restoreRelay, verifyCopy } from "../../../../collab-server/backup.ts";
import { historyCapture } from "../../../../collab-server/history-capture.ts";
import { decodePackets, encodePackets, packetGroups, packetRuns } from "../../../../collab-server/history-format.ts";
import type { ReceivedPacket } from "../../../../collab-server/history-format.ts";
import { historyMaintenance } from "../../../../collab-server/history-maintenance.ts";
import {
  CHECKPOINT_SPAN_BYTES, HISTORY_BLOCK_BYTES, historyStorage, NO_CHECKPOINT_LIMIT
} from "../../../../collab-server/history-storage.ts";
import type { CutTarget } from "../../../../collab-server/history-storage.ts";
import { readHistory } from "../../../../collab-server/history-worker.ts";
import { DB_NAME, HISTORY_CHUNK_BYTES, openWriter, verifyDatabase } from "../../../../collab-server/storage.ts";
import { readInWorker } from "../../../../collab-server/version-http.ts";
import { versionStorage } from "../../../../collab-server/version-storage.ts";

const SCRIPT = "history-script";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z7cAAAAASUVORK5CYII=";
const CREATOR = 7000;
const DAY = 86_400_000;
const fixture = JSON.parse(readFileSync(new URL("./fixtures/relay-v8.json", import.meta.url), "utf8")) as {
  database: string; script: string; deletedScript: string;
};

const cleanups = new WeakMap<TestContext, (() => void)[]>();

function cleanup(t: TestContext, step: () => void): void {
  let steps = cleanups.get(t);
  if (!steps) {
    const registered: (() => void)[] = steps = [];
    cleanups.set(t, registered);
    t.after(() => { for (const run of registered.reverse()) run(); });
  }
  steps.push(step);
}

function directory(t: TestContext): string {
  const path = mkdtempSync(join(tmpdir(), "splitpage-history-"));
  cleanup(t, () => rmSync(path, { recursive: true, force: true, maxRetries: 4 }));
  return path;
}

function writable(t: TestContext, checkpointStores = 1000) {
  const dir = directory(t);
  const db = openWriter(dir);
  cleanup(t, () => db.close());
  scriptAccess(db).register(SCRIPT, "active");
  return { dir, db, history: historyStorage(db, { checkpointStores }) };
}

function v8Directory(t: TestContext): string {
  const dir = directory(t);
  writeFileSync(join(dir, DB_NAME), zstdDecompressSync(Buffer.from(fixture.database, "base64")));
  return dir;
}

function packet(update: Uint8Array, at: number, actor = "", label = ""): ReceivedPacket {
  return { update, at, actor, label, kind: actor ? "edit" : "relay" };
}

function texts(state: Uint8Array): { narration: string; visual: string } {
  const doc = new Doc();
  try {
    applyUpdate(doc, state);
    return { narration: doc.getText("narration").toString(), visual: doc.getText("visual").toString() };
  } finally {
    doc.destroy();
  }
}

async function read(db: DatabaseSync, script: string, target: CutTarget | number) {
  const history = historyStorage(db, { checkpointStores: 1000 });
  let below = NO_CHECKPOINT_LIMIT;
  for (;;) {
    const plan = history.planRead(script, typeof target === "number" ? { seq: target } : target, below);
    if (typeof plan === "string") return { kind: plan };
    const result = await readHistory(db, script, plan.source, plan.cost);
    if (result.kind !== "damaged-checkpoint" || plan.source.kind !== "replay") return result;
    below = plan.source.through;
  }
}

async function cut(db: DatabaseSync, seq: number, script = SCRIPT): Promise<Uint8Array> {
  const result = await read(db, script, seq);
  assert.equal(result.kind, "bytes");
  return result.bytes;
}

async function legacyBytes(db: DatabaseSync, script: string, id: string, limit = 15_000_000) {
  const plan = versionStorage(db).plan(script, id, limit);
  assert.ok(plan);
  return readHistory(db, script, plan.source, plan.cost);
}

function baseDoc(): Doc {
  const doc = new Doc();
  doc.clientID = CREATOR;
  doc.getText("narration").insert(0, "A");
  doc.getText("visual").insert(0, "B");
  return doc;
}

function replica(base: Doc, clientID: number): { doc: Doc; updates: Uint8Array[] } {
  const doc = new Doc();
  doc.clientID = clientID;
  applyUpdate(doc, encodeStateAsUpdate(base));
  const updates: Uint8Array[] = [];
  doc.on("update", (update: Uint8Array) => { updates.push(update); });
  return { doc, updates };
}

function seedDocument(db: DatabaseSync, state: Uint8Array, script = SCRIPT): void {
  db.prepare("INSERT INTO documents (name, state) VALUES (?, ?)").run(script, state);
}

function count(db: DatabaseSync, table: string): number {
  return Number(db.prepare(`SELECT count(*) AS count FROM ${table}`).get()?.count);
}

test("a block frames every packet with its length, time, actor and kind, and refuses damaged frames", () => {
  const packets: ReceivedPacket[] = [
    { update: Uint8Array.of(1, 2, 3), at: 1_700_000_000_000, actor: "invite-a", label: "Ada", kind: "edit" },
    { update: new Uint8Array(70_000).fill(9), at: 1_700_000_000_250, actor: "invite-a", label: "Ada", kind: "edit" },
    { update: Uint8Array.of(4), at: 1_700_000_000_250, actor: "invite-b", label: "Bea ✓", kind: "reconnect" },
    { update: Uint8Array.of(5, 6), at: 1_700_000_009_000, actor: "", label: "", kind: "relay" }
  ];
  const raw = encodePackets(packets);
  assert.deepEqual(decodePackets(raw, packets.length), packets);
  assert.throws(() => decodePackets(raw, packets.length + 1), /wrong packet count/);
  assert.throws(() => decodePackets(raw.subarray(0, raw.length - 1), packets.length), /truncated/);
  assert.throws(() => decodePackets(Buffer.concat([raw, Buffer.of(0)]), packets.length), /trailing/);
  const unknownActor = Buffer.from(raw);
  unknownActor.writeUInt16BE(9, raw.length - 2 - 4 - 1 - 2);
  assert.throws(() => decodePackets(unknownActor, packets.length), /unknown actor/);
  assert.throws(() => encodePackets([]), /at least one packet/);
  assert.deepEqual(packetRuns(packets, 11), [
    { firstSeq: 11, lastSeq: 12, firstAt: 1_700_000_000_000, lastAt: 1_700_000_000_250, actor: "invite-a", label: "Ada", kind: "edit" },
    { firstSeq: 13, lastSeq: 13, firstAt: 1_700_000_000_250, lastAt: 1_700_000_000_250, actor: "invite-b", label: "Bea ✓", kind: "reconnect" },
    { firstSeq: 14, lastSeq: 14, firstAt: 1_700_000_009_000, lastAt: 1_700_000_009_000, actor: "", label: "", kind: "relay" }
  ]);
});

test("each store appends one hashed block, and every sequence cut replays from cut zero", async t => {
  const { db, history } = writable(t);
  const base = baseDoc();
  seedDocument(db, encodeStateAsUpdate(base));
  const writer = replica(base, 11);
  const states: Uint8Array[] = [encodeStateAsUpdate(base)];
  let at = 1000;
  for (const store of [["one", "two"], ["three"], ["four", "five", "six"]]) {
    const before = writer.updates.length;
    for (const word of store) {
      writer.doc.getText("narration").insert(writer.doc.getText("narration").length, " " + word);
      states.push(encodeStateAsUpdate(writer.doc));
    }
    const fresh = writer.updates.slice(before).map(update => packet(update, at++, "invite-w", "Writer"));
    history.append(SCRIPT, encodeStateAsUpdate(writer.doc), fresh, at);
  }
  assert.deepEqual(db.prepare("SELECT first_seq, last_seq FROM history_blocks ORDER BY first_seq").all().map(row => [row.first_seq, row.last_seq]),
    [[1, 2], [3, 3], [4, 6]]);
  assert.equal(db.prepare("SELECT history_seq FROM documents").get()?.history_seq, 6);
  assert.deepEqual(texts(await cut(db, 0)), { narration: "A", visual: "B" });
  for (const [seq, state] of states.entries()) assert.deepEqual(texts(await cut(db, seq)), texts(state));
  assert.deepEqual(await read(db, SCRIPT, 7), { kind: "missing" });
  assert.deepEqual(await read(db, "unknown", 0), { kind: "missing" });
  const plan = historyStorage(db, { checkpointStores: 1000 }).planRead(SCRIPT, { seq: 6 });
  assert.ok(typeof plan === "object");
  assert.deepEqual(await readHistory(db, SCRIPT, plan.source, plan.cost - 1), { kind: "damaged" });

  const raw = zstdDecompressSync(Buffer.concat(db.prepare("SELECT payload FROM history_block_chunks WHERE first_seq = 4 ORDER BY part").all()
    .map(row => row.payload as Uint8Array)));
  assert.deepEqual(decodePackets(raw, 3).map(entry => entry.update), writer.updates.slice(3));
  db.prepare("UPDATE history_block_chunks SET payload = ? WHERE first_seq = 3").run(Buffer.from("not zstd"));
  assert.equal((await read(db, SCRIPT, 2)).kind, "bytes");
  assert.deepEqual(await read(db, SCRIPT, 3), { kind: "damaged" });
});

test("the same merged bytes from two delete orders in one store keep their distinct interior cut", async t => {
  const results = await Promise.all((["narration", "visual"] as const).map(async firstDeleted => {
    const { db, history } = writable(t);
    const base = baseDoc();
    seedDocument(db, encodeStateAsUpdate(base));
    const writer = replica(base, 21);
    for (const name of firstDeleted === "narration" ? ["narration", "visual"] : ["visual", "narration"]) writer.doc.getText(name).delete(0, 1);
    history.append(SCRIPT, encodeStateAsUpdate(writer.doc), writer.updates.map((update, index) => packet(update, index + 1, "w", "Writer")), 9);
    return { merged: mergeUpdates(writer.updates), interior: texts(await cut(db, 1)), final: texts(await cut(db, 2)) };
  }));
  const [narrationFirst, visualFirst] = results;
  assert.ok(narrationFirst && visualFirst);
  assert.deepEqual(narrationFirst.merged, visualFirst.merged);
  assert.deepEqual(narrationFirst.final, { narration: "", visual: "" });
  assert.deepEqual(visualFirst.final, narrationFirst.final);
  assert.deepEqual(narrationFirst.interior, { narration: "", visual: "B" });
  assert.deepEqual(visualFirst.interior, { narration: "A", visual: "" });
});

test("two writers deleting in one store keep the right deleter per packet although the merged bytes match", async t => {
  const results = await Promise.all((["ann-narration", "ann-visual"] as const).map(async assignment => {
    const { db, history } = writable(t);
    const base = baseDoc();
    seedDocument(db, encodeStateAsUpdate(base));
    const relay = new Doc();
    applyUpdate(relay, encodeStateAsUpdate(base));
    const ann = replica(base, 31), bo = replica(base, 32);
    ann.doc.getText(assignment === "ann-narration" ? "narration" : "visual").delete(0, 1);
    bo.doc.getText(assignment === "ann-narration" ? "visual" : "narration").delete(0, 1);
    const [annUpdate] = ann.updates, [boUpdate] = bo.updates;
    assert.ok(annUpdate && boUpdate);
    applyUpdate(relay, annUpdate);
    applyUpdate(relay, boUpdate);
    history.append(SCRIPT, encodeStateAsUpdate(relay), [packet(annUpdate, 5, "invite-ann", "Ann"), packet(boUpdate, 6, "invite-bo", "Bo")], 7);
    const labels = db.prepare("SELECT first_seq, actor_key, label FROM history_activity ORDER BY first_seq").all()
      .map(row => [row.first_seq, row.actor_key, row.label]);
    return { merged: mergeUpdates([annUpdate, boUpdate]), afterAnn: texts(await cut(db, 1)), final: texts(await cut(db, 2)), labels };
  }));
  const [annNarration, annVisual] = results;
  assert.ok(annNarration && annVisual);
  assert.deepEqual(annNarration.merged, annVisual.merged);
  assert.deepEqual(annNarration.final, annVisual.final);
  assert.deepEqual(annNarration.labels, [[1, "invite-ann", "Ann"], [2, "invite-bo", "Bo"]]);
  assert.deepEqual(annVisual.labels, annNarration.labels);
  assert.deepEqual(annNarration.afterAnn, { narration: "", visual: "B" });
  assert.deepEqual(annVisual.afterAnn, { narration: "A", visual: "" });
});

test("replay starts at the newest verified checkpoint and falls back past a damaged one", async t => {
  const { db, history } = writable(t, 2);
  const base = baseDoc();
  seedDocument(db, encodeStateAsUpdate(base));
  const writer = replica(base, 41);
  const due: boolean[] = [];
  for (let store = 1; store <= 3; store++) {
    writer.doc.getText("visual").insert(0, String(store));
    const state = encodeStateAsUpdate(writer.doc);
    const update = writer.updates.at(-1);
    assert.ok(update);
    const result = history.append(SCRIPT, state, [packet(update, store, "w", "W")], store);
    due.push(result.checkpoint);
    if (!result.checkpoint) continue;
    const hash = createHash("sha256").update(state).digest();
    assert.equal(history.publishCheckpoint(SCRIPT, result.seq, state.length, hash, zstdCompressSync(state), store), true);
    assert.equal(history.publishCheckpoint(SCRIPT, result.seq, state.length, hash, zstdCompressSync(state), store), false);
  }
  assert.deepEqual(due, [false, true, false]);
  assert.deepEqual(texts(await cut(db, 3)), { narration: "A", visual: "321B" });
  db.prepare("DELETE FROM history_block_chunks WHERE first_seq = 1").run();
  assert.deepEqual(texts(await cut(db, 3)), { narration: "A", visual: "321B" });
  assert.deepEqual(texts(await cut(db, 2)), { narration: "A", visual: "21B" });
  assert.deepEqual(await read(db, SCRIPT, 1), { kind: "damaged" });
  db.prepare("UPDATE history_checkpoint_chunks SET payload = zeroblob(length(payload)) WHERE purpose = 'periodic'").run();
  assert.deepEqual(await read(db, SCRIPT, 3), { kind: "damaged" });
});

test("a failed commit keeps the queue for the next store, and an empty queue writes the head without a cut", async t => {
  const { db, history } = writable(t);
  const base = baseDoc();
  seedDocument(db, encodeStateAsUpdate(base));
  const room = new Doc();
  applyUpdate(room, encodeStateAsUpdate(base));
  const due: number[] = [];
  const capture = historyCapture(history, (_script, through) => { due.push(through); });
  const document = room as unknown as Document;
  capture.attach(document);
  const writer = replica(base, 51);
  const send = (text: string) => {
    writer.doc.getText("narration").insert(1, text);
    const update = writer.updates.at(-1);
    assert.ok(update);
    applyUpdate(room, update);
  };
  capture.store(SCRIPT, document, encodeStateAsUpdate(room));
  assert.equal(count(db, "history_blocks"), 0);
  assert.equal(count(db, "history_checkpoints"), 0);
  send("x");
  db.exec("CREATE TRIGGER refuse_activity BEFORE INSERT ON history_activity BEGIN SELECT RAISE(ABORT, 'injected archive failure'); END");
  assert.throws(() => capture.store(SCRIPT, document, encodeStateAsUpdate(room)), /injected archive failure/);
  assert.deepEqual(texts(db.prepare("SELECT state FROM documents").get()?.state as Uint8Array), { narration: "A", visual: "B" });
  assert.equal(count(db, "history_blocks") + count(db, "history_checkpoints") + count(db, "history_block_chunks"), 0);
  db.exec("DROP TRIGGER refuse_activity");
  send("y");
  capture.store(SCRIPT, document, encodeStateAsUpdate(room));
  assert.deepEqual(db.prepare("SELECT first_seq, last_seq FROM history_blocks").all().map(row => [row.first_seq, row.last_seq]), [[1, 2]]);
  assert.deepEqual(db.prepare("SELECT kind, label FROM history_activity").all().map(row => [row.kind, row.label]), [["relay", ""]]);
  assert.deepEqual(texts(await cut(db, 1)), { narration: "Ax", visual: "B" });
  assert.deepEqual(texts(await cut(db, 2)), texts(encodeStateAsUpdate(room)));
  capture.store(SCRIPT, document, encodeStateAsUpdate(room));
  assert.equal(count(db, "history_blocks"), 1);
  assert.deepEqual(due, []);
});

test("migration from a real v8 relay keeps published versions and turns pending editor names into cut-zero metadata", async t => {
  const dir = v8Directory(t);
  {
    using v8 = new DatabaseSync(join(dir, DB_NAME), { readOnly: true });
    assert.equal(verifyDatabase(v8), 8);
  }
  const before = Date.now();
  using db = openWriter(dir);
  assert.equal(verifyDatabase(db), 9);
  const meta = db.prepare("SELECT schema, upgraded_at, upgraded_from FROM relay_meta").get();
  assert.equal(meta?.schema, 9);
  assert.equal(meta?.upgraded_from, 8);
  assert.ok(Number(meta?.upgraded_at) >= before);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'version_editors'").get(), undefined);
  const origins = db.prepare("SELECT script, kind, target_seq, editors, created_at FROM history_markers ORDER BY script").all();
  assert.deepEqual(origins.map(row => [row.script, row.kind, row.target_seq, row.editors]).sort(),
    [[fixture.deletedScript, "origin", 0, "[]"], [fixture.script, "origin", 0, '["Bea","Cy"]']].sort());
  assert.ok(origins.every(row => Number(row.created_at) === Number(meta?.upgraded_at)));
  assert.equal(db.prepare("SELECT max(history_seq) + max(restore_epoch) AS total FROM documents").get()?.total, 0);
  const legacy = versionStorage(db);
  const listed = legacy.list(fixture.script);
  assert.deepEqual(listed.map(entry => entry.names), [["Ada"], []]);
  assert.ok(listed.every(entry => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(entry.id)));
  const newest = listed[0];
  assert.ok(newest);
  const opened = await legacyBytes(db, fixture.script, newest.id);
  assert.equal(opened.kind, "bytes");
  const published = opened.bytes;
  const stored = db.prepare("SELECT content_hash FROM versions WHERE id = ?").get(newest.id)?.content_hash as Uint8Array;
  assert.ok(createHash("sha256").update(published).digest().equals(stored));
  assert.deepEqual(await legacyBytes(db, fixture.script, newest.id, published.length - 1), { kind: "damaged" });
  const history = historyStorage(db, { checkpointStores: 256 });
  const overview = history.overview(fixture.script);
  assert.equal(overview.length, 1);
  assert.deepEqual(overview[0]?.names, ["Bea", "Cy"]);
  const head = db.prepare("SELECT state FROM documents WHERE name = ?").get(fixture.script)?.state as Uint8Array;
  assert.deepEqual(await cut(db, history.findCut(fixture.script, overview[0]?.id ?? "")?.seq ?? -1, fixture.script), head);
  assert.notDeepEqual(published, head);
  assert.equal(legacy.reclaim(), true);

  db.exec("PRAGMA user_version = 8");
  assert.throws(() => verifyDatabase(db), /unrecognized identity or schema/);
  db.exec("PRAGMA user_version = 10");
  assert.throws(() => verifyDatabase(db), /unrecognized identity or schema/);
  db.exec("PRAGMA user_version = 9");
  db.exec("CREATE TABLE stray (id INTEGER) STRICT");
  assert.throws(() => verifyDatabase(db), /unrecognized identity or schema/);
});

test("a failed v9 step leaves the v8 relay untouched", t => {
  const dir = v8Directory(t);
  {
    using v8 = new DatabaseSync(join(dir, DB_NAME));
    v8.exec("CREATE TABLE history_blocks (conflict TEXT)");
  }
  assert.throws(() => openWriter(dir).close(), /could not be opened or initialized|unrecognized/);
  using v8 = new DatabaseSync(join(dir, DB_NAME), { readOnly: true });
  assert.equal(v8.prepare("PRAGMA user_version").get()?.user_version, 8);
  assert.equal(count(v8, "version_editors"), 2);
});

test("v8 backup, v9 upgrade, v9 backup and isolated restore keep legacy, interior, named and before-restore cuts", async t => {
  const original = v8Directory(t);
  const v8Backup = await backupRelay({ SPLITPAGE_DATA_DIR: original });
  const upgraded = join(directory(t), "upgraded");
  await restoreRelay(join(original, "backups", v8Backup), upgraded);
  const states: Uint8Array[] = [];
  let legacyId: string;
  let namedId: string;
  let markerId: string;
  let preimage: Buffer;
  const picture = Buffer.from(PNG, "base64");
  const pictureSha = createHash("sha256").update(picture).digest("hex");
  {
    using db = openWriter(upgraded);
    const history = historyStorage(db, { checkpointStores: 256 });
    const head = db.prepare("SELECT state FROM documents WHERE name = ?").get(fixture.script)?.state as Uint8Array;
    const room = new Doc();
    applyUpdate(room, head);
    states.push(encodeStateAsUpdate(room));
    const updates: Uint8Array[] = [];
    room.on("update", (update: Uint8Array) => { updates.push(update); });
    const map = room.getMap("drill");
    for (let store = 0; store < 3; store++) {
      const first = updates.length;
      map.set("store", store);
      states.push(encodeStateAsUpdate(room));
      map.set("payload", new Uint8Array(randomBytes(store === 2 ? HISTORY_CHUNK_BYTES + 4096 : 8)));
      states.push(encodeStateAsUpdate(room));
      history.append(fixture.script, encodeStateAsUpdate(room),
        updates.slice(first).map((update, index) => packet(update, Date.now() + index, "drill", "Drill")), Date.now());
    }
    assert.ok(count(db, "history_block_chunks") > count(db, "history_blocks"));
    namedId = randomUUID();
    db.prepare(`INSERT INTO history_markers (script, id, kind, target_seq, label, actor_label, created_at)
      VALUES (?, ?, 'named', 3, 'Table read', 'Owner', ?)`).run(fixture.script, namedId, Date.now());
    const before = new Doc();
    applyUpdate(before, head);
    before.getMap("drill").set("note", "kept before the restore");
    before.getMap("pictures").set("beat", { sha256: pictureSha, mime: "image/png" });
    preimage = Buffer.from(encodeStateAsUpdate(before));
    before.destroy();
    assert.ok(states.every(state => !Buffer.from(state).equals(preimage)));
    mkdirSync(join(upgraded, "pictures"), { recursive: true });
    writeFileSync(join(upgraded, "pictures", pictureSha), picture);
    db.prepare("INSERT INTO script_pictures (script, sha, bytes, mime) VALUES (?, ?, ?, 'image/png')").run(fixture.script, pictureSha, picture.length);
    const packed = zstdCompressSync(preimage);
    db.prepare(`INSERT INTO history_checkpoints (script, through_seq, purpose, created_at, format, raw_bytes, compressed_bytes, sha256)
      VALUES (?, 6, 'before-restore', ?, 1, ?, ?, ?)`)
      .run(fixture.script, Date.now(), preimage.length, packed.length, createHash("sha256").update(preimage).digest());
    for (let offset = 0; offset < packed.length; offset += HISTORY_CHUNK_BYTES) {
      db.prepare("INSERT INTO history_checkpoint_chunks (script, through_seq, purpose, part, payload) VALUES (?, 6, 'before-restore', ?, ?)")
        .run(fixture.script, offset / HISTORY_CHUNK_BYTES, packed.subarray(offset, offset + HISTORY_CHUNK_BYTES));
    }
    markerId = randomUUID();
    db.prepare(`INSERT INTO history_markers (script, id, kind, target_seq, checkpoint_seq, checkpoint_purpose, label, created_at, protected_until,
      source_label, operation_id, epoch) VALUES (?, ?, 'before-restore', 6, 6, 'before-restore', 'Before restore', ?, ?, 'Table read', ?, 1)`)
      .run(fixture.script, markerId, Date.now(), Date.now() + 7 * DAY, randomUUID());
    legacyId = versionStorage(db).list(fixture.script)[0]?.id ?? "";
    const owners = scriptAccess(db).listScripts().find(entry => entry.id === fixture.script);
    assert.equal(owners?.liveBytes, db.prepare("SELECT length(state) AS bytes FROM documents WHERE name = ?").get(fixture.script)?.bytes);
    assert.ok(Number(owners?.historyBytes) > HISTORY_CHUNK_BYTES);
    assert.equal(owners?.beforeRestoreBytes, packed.length);
  }
  const v9Backup = await backupRelay({ SPLITPAGE_DATA_DIR: upgraded });
  const restored = join(directory(t), "restored");
  await restoreRelay(join(upgraded, "backups", v9Backup), restored);
  using db = new DatabaseSync(join(restored, DB_NAME), { readOnly: true });
  assert.equal(verifyDatabase(db), 9);
  assert.equal(db.prepare("SELECT count(*) AS count FROM invitations WHERE revoked = 0").get()?.count, 0);
  const history = historyStorage(db, { checkpointStores: 256 });
  assert.deepEqual(history.findCut(fixture.script, namedId), { seq: 3 });
  for (const [seq, state] of states.entries()) assert.deepEqual(await cut(db, seq, fixture.script), state);
  assert.equal((await legacyBytes(db, fixture.script, legacyId)).kind, "bytes");
  const target = history.findCut(fixture.script, markerId);
  assert.deepEqual(target, { seq: 6, checkpoint: { through: 6, purpose: "before-restore" } });
  const pinned = await read(db, fixture.script, target);
  assert.equal(pinned.kind, "bytes");
  assert.ok(Buffer.from(pinned.bytes).equals(preimage));
  assert.ok(readFileSync(join(restored, "pictures", pictureSha)).equals(picture));
  const pin = db.prepare(`SELECT protected_until - created_at AS window FROM history_markers WHERE kind = 'before-restore'`).get();
  assert.equal(pin?.window, 7 * DAY);
});

test("backup verification rejects changed, missing or uncovered history", async t => {
  const { dir, db, history } = writable(t);
  const base = baseDoc();
  seedDocument(db, encodeStateAsUpdate(base));
  const writer = replica(base, 61);
  for (const word of ["one", "two"]) {
    writer.doc.getText("visual").insert(0, word);
    const update = writer.updates.at(-1);
    assert.ok(update);
    history.append(SCRIPT, encodeStateAsUpdate(writer.doc), [packet(update, 1, "w", "W")], 2);
  }
  const copyPath = join(dir, "copy.sqlite");
  await backup(db, copyPath);
  using copy = new DatabaseSync(copyPath);
  verifyCopy(db, copy);
  copy.exec("UPDATE history_activity SET label = 'Someone else' WHERE first_seq = 1");
  assert.throws(() => verifyCopy(db, copy), /history activity differ/);
  copy.exec("UPDATE history_activity SET label = 'W'; DELETE FROM history_block_chunks WHERE first_seq = 2");
  assert.throws(() => verifyCopy(db, copy), /missing history block chunks/);
  assert.throws(() => verifyCopy(copy, copy), /unreadable history payload|fails its hash/);
  copy.exec("DELETE FROM history_activity WHERE first_seq = 2; DELETE FROM history_blocks WHERE first_seq = 2");
  assert.throws(() => verifyCopy(copy, copy), /does not cover every stored change/);
  copy.exec("UPDATE documents SET history_seq = 1");
  verifyCopy(copy, copy);
  copy.exec("UPDATE history_checkpoint_chunks SET payload = zeroblob(length(payload))");
  assert.throws(() => verifyCopy(copy, copy), /unreadable history payload|fails its hash/);
});

test("backup verification of an upgraded v8 relay compares its upgrade record and legacy versions with their chunks", async t => {
  const dir = v8Directory(t);
  openWriter(dir).close();
  using source = new DatabaseSync(join(dir, DB_NAME), { readOnly: true });
  const copyPath = join(dir, "copy.sqlite");
  await backup(source, copyPath);
  using changed = new DatabaseSync(copyPath);
  verifyCopy(source, changed);
  changed.exec("UPDATE relay_meta SET upgraded_at = upgraded_at + 1");
  assert.throws(() => verifyCopy(source, changed), /storage metadata differ/);
  changed.exec("UPDATE relay_meta SET upgraded_at = upgraded_at - 1");
  verifyCopy(source, changed);
  const names = changed.prepare("SELECT id, names FROM versions").all();
  changed.exec(`UPDATE versions SET names = '["other"]'`);
  assert.throws(() => verifyCopy(source, changed), /versions differ/);
  for (const row of names) changed.prepare("UPDATE versions SET names = ? WHERE id = ?").run(String(row.names), String(row.id));
  verifyCopy(source, changed);
  changed.exec("DELETE FROM version_chunks");
  assert.throws(() => verifyCopy(source, changed), /missing version chunks/);
  assert.throws(() => verifyCopy(changed, changed), /incomplete published version/);
});

test("a due checkpoint keeps its first committed image and publishes while stores continue", async t => {
  const dir = directory(t);
  const published: number[] = [];
  const maintenance = historyMaintenance({
    publishCheckpoint: (_script, through) => { published.push(through); return true; },
    reclaim: () => false
  }, { reclaim: () => false }, dir);
  cleanup(t, () => maintenance.close());
  const state = new Uint8Array(randomBytes(14_400_000));
  let through = 256;
  while (published.length === 0 && through < 2000) {
    maintenance.checkpoint(SCRIPT, through++, state);
    await delay(1);
  }
  assert.deepEqual(published, [256]);
});

test("a real reader worker returns the in-process cut and stops when its request is cancelled", async t => {
  const { dir, db, history } = writable(t);
  const base = baseDoc();
  seedDocument(db, encodeStateAsUpdate(base));
  const writer = replica(base, 81);
  const store = (bytes: number) => {
    writer.doc.getMap("fixture").set("payload", new Uint8Array(randomBytes(bytes)));
    const update = writer.updates.at(-1);
    assert.ok(update);
    history.append(SCRIPT, encodeStateAsUpdate(writer.doc), [packet(update, writer.updates.length, "w", "W")], writer.updates.length);
  };
  for (const bytes of [8, HISTORY_CHUNK_BYTES * 3, 8]) store(bytes);
  const path = join(dir, DB_NAME);
  const expected = await cut(db, 3);
  const plan = history.planRead(SCRIPT, { seq: 3 });
  assert.ok(typeof plan === "object");
  const request = { path, script: SCRIPT, source: plan.source, allowance: plan.cost };
  assert.deepEqual(await readInWorker(request, new AbortController().signal), { kind: "bytes", bytes: expected });
  assert.deepEqual(await readInWorker({ ...request, allowance: plan.cost - 1 }, new AbortController().signal), { kind: "damaged" });
  const cancelled = new AbortController();
  const pending = readInWorker(request, cancelled.signal);
  cancelled.abort();
  await assert.rejects(pending, /History read stopped/);
  store(8);
  assert.equal(Number(db.prepare("SELECT history_seq FROM documents").get()?.history_seq), 4);
});

test("legacy v8 versions open in the reader worker with a streamed, capped and cancellable read", async t => {
  const dir = v8Directory(t);
  openWriter(dir).close();
  using db = new DatabaseSync(join(dir, DB_NAME), { readOnly: true });
  const [newest] = versionStorage(db).list(fixture.script);
  assert.ok(newest);
  const expected = await legacyBytes(db, fixture.script, newest.id);
  assert.equal(expected.kind, "bytes");
  const plan = versionStorage(db).plan(fixture.script, newest.id, 15_000_000);
  assert.ok(plan);
  const request = { path: join(dir, DB_NAME), script: fixture.script, source: plan.source, allowance: plan.cost };
  assert.deepEqual(await readInWorker(request, new AbortController().signal), { kind: "bytes", bytes: new Uint8Array(expected.bytes) });
  const capped = versionStorage(db).plan(fixture.script, newest.id, expected.bytes.length - 1);
  assert.ok(capped);
  assert.deepEqual(await readInWorker({ ...request, source: capped.source, allowance: capped.cost }, new AbortController().signal),
    { kind: "damaged" });
  assert.equal(versionStorage(db).plan(fixture.script, randomUUID(), 15_000_000), undefined);
  const cancelled = new AbortController();
  const pending = readInWorker(request, cancelled.signal);
  cancelled.abort();
  await assert.rejects(pending, /History read stopped/);
});

test("a store splits at packet boundaries so no block passes the block size unless one update alone does", () => {
  const sized = (bytes: number, at: number) => packet(new Uint8Array(bytes), at, "w", "W");
  const packets = [sized(10, 1), sized(40, 2), sized(30, 3), sized(200, 4), sized(5, 5)];
  const groups = packetGroups(packets, 120);
  assert.deepEqual(groups.map(group => group.map(entry => entry.at)), [[1, 2], [3], [4], [5]]);
  for (const group of groups) {
    const raw = encodePackets(group);
    assert.ok(raw.length <= 120 || group.length === 1, `block of ${raw.length} bytes`);
  }
  assert.deepEqual(groups.flat(), packets);
});

test("four 8 MB replacements in one store stay readable as separate blocks and bring a checkpoint due by bytes", async t => {
  const { dir, db, history } = writable(t);
  const base = baseDoc();
  seedDocument(db, encodeStateAsUpdate(base));
  const writer = replica(base, 91);
  const states: Uint8Array[] = [];
  for (let index = 0; index < 4; index++) {
    writer.doc.getMap("fixture").set("payload", new Uint8Array(randomBytes(8_000_000)));
    states.push(encodeStateAsUpdate(writer.doc));
  }
  const first = history.append(SCRIPT, encodeStateAsUpdate(writer.doc), writer.updates.map((update, index) => packet(update, index + 1, "w", "W")), 9);
  assert.deepEqual(first, { seq: 4, checkpoint: false });
  const blocks = db.prepare("SELECT first_seq, last_seq, raw_bytes FROM history_blocks ORDER BY first_seq").all();
  assert.deepEqual(blocks.map(row => [row.first_seq, row.last_seq]), [[1, 1], [2, 2], [3, 3], [4, 4]]);
  assert.ok(blocks.every(row => Number(row.raw_bytes) <= HISTORY_BLOCK_BYTES));
  assert.deepEqual(db.prepare("SELECT first_seq, block_seq FROM history_activity ORDER BY first_seq").all().map(row => [row.first_seq, row.block_seq]),
    [[1, 1], [2, 2], [3, 3], [4, 4]]);
  for (const [index, state] of states.entries()) assert.deepEqual(await cut(db, index + 1), state);
  const path = join(dir, DB_NAME);
  const [listed] = history.overview(SCRIPT);
  const target = history.findCut(SCRIPT, listed?.id ?? "");
  assert.deepEqual(target, { seq: 4 });
  for (const wanted of [{ seq: 1 }, target]) {
    const plan = history.planRead(SCRIPT, wanted);
    assert.ok(typeof plan === "object");
    const result = await readInWorker({ path, script: SCRIPT, source: plan.source, allowance: plan.cost }, new AbortController().signal);
    assert.deepEqual(result, { kind: "bytes", bytes: states[wanted.seq - 1] });
  }
  writer.doc.getMap("fixture").set("payload", new Uint8Array(randomBytes(8_000_000)));
  const update = writer.updates.at(-1);
  assert.ok(update);
  const second = history.append(SCRIPT, encodeStateAsUpdate(writer.doc), [packet(update, 10, "w", "W")], 10);
  assert.ok(5 * 8_000_000 >= CHECKPOINT_SPAN_BYTES);
  assert.deepEqual(second, { seq: 5, checkpoint: true });
});

test("deleted scripts lose their history in small batches while active scripts keep theirs", async t => {
  const { db, history } = writable(t);
  const access = scriptAccess(db);
  access.register("other-script", "active");
  const base = baseDoc();
  for (const script of [SCRIPT, "other-script"]) {
    seedDocument(db, encodeStateAsUpdate(base), script);
    const writer = replica(base, 71);
    for (let store = 0; store < 40; store++) {
      writer.doc.getText("visual").insert(0, "x");
      const update = writer.updates.at(-1);
      assert.ok(update);
      history.append(script, encodeStateAsUpdate(writer.doc), [packet(update, store, "w", "W")], store);
    }
  }
  assert.equal(access.deleteScript(SCRIPT), true);
  let batches = 0;
  while (history.reclaim()) batches += 1;
  assert.ok(batches > 6);
  const remaining = (table: string) => Number(db.prepare(`SELECT count(*) AS count FROM ${table} WHERE script = ?`).get(SCRIPT)?.count);
  for (const table of ["history_blocks", "history_block_chunks", "history_activity", "history_checkpoints", "history_checkpoint_chunks", "history_markers"]) {
    assert.equal(remaining(table), 0);
  }
  assert.equal(Number(db.prepare("SELECT count(*) AS count FROM history_blocks WHERE script = 'other-script'").get()?.count), 40);
  assert.deepEqual(await read(db, SCRIPT, 1), { kind: "missing" });
  assert.equal((await read(db, "other-script", 40)).kind, "bytes");
});
