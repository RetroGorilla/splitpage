import "./_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { createHistoryBackendProbe, createIdbHistoryTestBackend, createMemoryHistoryTestBackend } from "../adapters/storage/history-backend-testing.ts";
import { createHistoryBackends } from "../adapters/storage/history-backends.ts";
import { createHistoryOwnerInstrumentation } from "../adapters/storage/history-owner-testing.ts";
import { createHistoryOwner } from "../application/recovery/history.ts";
import { createHistoryStore } from "../../shared/history-store.ts";

const hashText = (text) => crypto.createHash("sha256").update(text).digest("hex");
const docIdOf = (i) => "d" + i.toString(16).padStart(32, "0");

function seedOf(scripts, versions) {
  const buckets = {}, bodies = {};
  const add = (bucket, id, atMs, text) => {
    const stateJson = JSON.stringify({ docId: bucket, rows: [{ id: "r1", audioText: text }] }), sha = hashText(stateJson);
    bodies[sha] = stateJson;
    buckets[bucket].snapshots.push({ id, atMs, sha, sizeBytes: stateJson.length, label: text });
  };
  for (let i = 0; i < scripts; i++) {
    buckets[docIdOf(i)] = { title: "Script " + i, lastOpenedAt: 10 + i, snapshots: [] };
    for (let j = 0; j < versions; j++) add(docIdOf(i), "snap" + j, 1000 + j, `Script ${i} line ${j}`);
  }
  buckets._older = { title: "", lastOpenedAt: 0, expiresAt: 1e9, snapshots: [] };
  add("_older", "old", 5, "Older line");
  return { buckets, bodies };
}

async function start(t, kind, seed) {
  const probe = createHistoryBackendProbe();
  const factory = new IDBFactory();
  probe.idb = (options) => createIdbHistoryTestBackend({ ...options, indexedDB: factory });
  const calls = { listDocs: 0, list: [], protect: [], live: 0, peak: 0 };
  let bridge = null;
  if (kind === "desktop") {
    const backend = createMemoryHistoryTestBackend({ persistent: true });
    await backend.seed(seed.buckets, seed.bodies);
    const store = createHistoryStore({ backend, now: () => 2000, hashText });
    bridge = {
      historyPut: async () => ({ ok: false }),
      historyListDocs: () => { calls.listDocs++; return store.listDocs(); },
      historyList: (id) => { calls.list.push(id); return store.list(id); },
      historyGet: (query, id) => {
        calls.protect.push(query.protect);
        calls.peak = Math.max(calls.peak, ++calls.live);
        return store.get(query.older ? "_older" : query.docId, id).finally(() => { calls.live--; });
      }
    };
  }
  const holds = [{ docId: docIdOf(0), id: "snap0" }];
  const storage = createHistoryBackends({ now: () => 2000, holds: () => holds, desktop: () => bridge, runningOnDesktop: () => !!bridge }, probe);
  if (!bridge) await storage.controls.forceBackend(kind);
  const backend = await storage.resolveHistoryBackend();
  if (!bridge) await backend.store.backend.seed(seed.buckets, seed.bodies);
  const owner = createHistoryOwner(createHistoryOwnerInstrumentation);
  const stop = owner.startHistory({
    capability: { history: () => ({ allowed: true }) }, document: { current: () => null }, location: { home: () => ({ kind: "none" }) },
    preferences: { editorName: () => "Ann" }, saving: { changes: () => 0, unsaved: () => false }, recovery: { readRaw: () => null, remove: () => true },
    effects: { show() {} }, pictures: { intern: () => null, persist: async () => [], ensureBytes: async () => [], recordFor: () => null, dataUrlFor: () => null },
    inlinePictures: (json) => json, ids: { id: () => "s1", docId: () => docIdOf(0) }, seed: { passes: () => true }, logger: { error() {}, warn() {} },
    now: () => 2000, decodeBase64: atob, yield: async () => {}, desktop: { history: () => bridge, running: () => !!bridge }, storage: () => storage
  });
  t.after(async () => { await stop(); await storage.close(); });
  return { owner, backend, calls, holds };
}

function countReads(t) {
  const { getAll } = IDBObjectStore.prototype;
  const reads = { index: 0 };
  t.after(() => { IDBObjectStore.prototype.getAll = getAll; });
  IDBObjectStore.prototype.getAll = function (...args) { if (this.name === "index") reads.index++; return getAll.apply(this, args); };
  return reads;
}

for (const scripts of [2, 8]) test(`[idb] exporting ${scripts} scripts reads the index once and the bodies in batches`, async (t) => {
  const h = await start(t, "idb", seedOf(scripts, 25));
  const reads = countReads(t), counts = h.backend.store.backend.counts, before = counts.exclusive;
  const out = await h.owner.exportHistoryAll();
  assert.equal(out.docs.flatMap((doc) => doc.snapshots).length, scripts * 25);
  assert.equal(reads.index, 1);
  assert.equal(counts.exclusive - before, 1 + Math.ceil((scripts * 25 + 1) / 25));
});

for (const kind of ["memory", "idb", "desktop"]) test(`[${kind}] each exported version equals the version read on its own`, async (t) => {
  const h = await start(t, kind, seedOf(3, 30));
  const out = await h.owner.exportHistoryAll();
  assert.deepEqual(out.docs.map((doc) => [doc.docId, doc.title, doc.lastOpenedAt]), [0, 1, 2].map((i) => [docIdOf(i), "Script " + i, 10 + i]));
  assert.deepEqual([out.truncated, out.omittedSnapshots], [false, undefined]);
  for (const doc of out.docs) {
    assert.deepEqual(doc.snapshots.map((snap) => snap.meta.id), Array.from({ length: 30 }, (_, i) => "snap" + (29 - i)));
    for (const snap of doc.snapshots) assert.deepEqual(snap, await h.owner.getHistorySnapshot({ docId: doc.docId, id: snap.meta.id }));
  }
  assert.deepEqual(out.older, [await h.owner.getHistorySnapshot({ older: true, id: "old" })]);
});

for (const kind of ["memory", "idb", "desktop"]) test(`[${kind}] the export cap keeps the newest versions across batches`, async (t) => {
  const seed = seedOf(1, 60);
  const sizes = seed.buckets[docIdOf(0)].snapshots.map((snap) => snap.sizeBytes).reverse();
  const h = await start(t, kind, seed);
  h.owner.testControls().setExportCap(sizes.slice(0, 40).reduce((sum, size) => sum + size, 0));
  const out = await h.owner.exportHistoryAll();
  assert.deepEqual(out.docs[0].snapshots.map((snap) => snap.meta.id), Array.from({ length: 40 }, (_, i) => "snap" + (59 - i)));
  assert.equal(out.truncated, true);
  assert.equal(out.omittedSnapshots, undefined);
});

test("[idb] one unreadable body leaves the rest of its batch in the export", async (t) => {
  const seed = seedOf(1, 10), broken = seed.buckets[docIdOf(0)].snapshots[4].sha;
  const h = await start(t, "idb", seed);
  const { get } = IDBObjectStore.prototype;
  t.after(() => { IDBObjectStore.prototype.get = get; });
  IDBObjectStore.prototype.get = function (key) { if (key === broken) throw new Error("locked"); return get.call(this, key); };
  await assert.rejects(h.owner.exportHistoryAll(), (error) => error.code === "read-failed" && error.canExportRest === true);
  const out = await h.owner.exportHistoryAll({ allowOmissions: true });
  assert.deepEqual(out.docs[0].snapshots.map((snap) => snap.meta.id), [9, 8, 7, 6, 5, 3, 2, 1, 0].map((i) => "snap" + i));
  assert.equal(out.older.length, 1);
  assert.equal(out.omittedSnapshots, 1);
});

test("[idb] a version evicted after the index was read is reported as omitted", async (t) => {
  const h = await start(t, "idb", seedOf(1, 30));
  const source = await h.backend.exportSource();
  h.backend.exportSource = async () => source;
  assert.equal((await h.backend.evict(0)).evicted > 0, true);
  const kept = (await h.owner.listDocHistory(docIdOf(0))).entries.map((entry) => entry.id);
  assert.equal(kept.includes("snap0"), true, "the held version stays");
  const out = await h.owner.exportHistoryAll();
  assert.deepEqual(out.docs[0].snapshots.map((snap) => snap.meta.id), kept);
  assert.equal(out.omittedSnapshots, 31 - kept.length - out.older.length);
});

test("[desktop] an export lists each script once, bounds its reads and passes the held versions", async (t) => {
  const h = await start(t, "desktop", seedOf(4, 25));
  await h.owner.exportHistoryAll();
  assert.equal(h.calls.listDocs, 1);
  assert.deepEqual([...h.calls.list].sort(), [docIdOf(0), docIdOf(1), docIdOf(2), docIdOf(3), null].sort());
  assert.equal(h.calls.protect.length, 101);
  assert.equal(h.calls.peak <= 25, true);
  for (const protect of h.calls.protect) assert.deepEqual(protect, h.holds);
});
