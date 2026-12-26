import "./_dom.mjs";
import { IDBDatabase, IDBFactory } from "fake-indexeddb";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createHistoryBackends } from "../adapters/storage/history-backends.ts";
import { createHistoryOwner } from "../application/recovery/history.ts";
import { createHistoryStore, projectHistoryBucket } from "../../shared/history-store.ts";

const { createHistoryFsBackend } = createRequire(import.meta.url)("../../desktop/history-fs-backend.ts");
const docId = "d" + "1".repeat(32);
const script = (title) => ({ docId, title, rows: [{ id: "r1", audioText: title }] });
const idle = async () => { for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve)); };

function start(t, bridge) {
  let serial = 0;
  const clock = { t: 1000 };
  const storage = createHistoryBackends({ now: () => clock.t, holds: () => [], desktop: () => bridge, runningOnDesktop: () => !!bridge });
  const owner = createHistoryOwner();
  const stop = owner.startHistory({
    capability: { history: () => ({ allowed: true }) }, document: { current: () => script("Current") },
    location: { home: () => ({ kind: "none" }) }, preferences: { editorName: () => "Ann" },
    saving: { changes: () => 0, unsaved: () => false }, recovery: { readRaw: () => null, remove: () => true },
    effects: { show() {} },
    pictures: { intern: () => null, persist: async () => [], ensureBytes: async () => [], recordFor: () => null, dataUrlFor: () => null },
    inlinePictures: (json) => json, ids: { id: (prefix) => prefix + crypto.randomUUID().slice(0, 8) + ++serial, docId: () => docId },
    seed: { passes: () => true }, logger: { error() {}, warn() {} }, now: () => clock.t, decodeBase64: atob, yield: async () => {},
    desktop: { history: () => bridge, running: () => !!bridge }, storage: () => storage
  });
  t.after(async () => { await stop(); await storage.close(); });
  return { owner, storage, clock, stop };
}

async function desktop(t, maxBodyBytes) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "splitpage-history-read-"));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const locked = { file: null };
  const busy = new Proxy(fsp, {
    get: (target, name) => name !== "readFile" ? target[name] : (file, ...rest) =>
      locked.file?.(String(file)) ? Promise.reject(Object.assign(new Error("busy"), { code: "EBUSY" })) : target.readFile(file, ...rest)
  });
  const launch = () => {
    const backend = createHistoryFsBackend({ dir, fs, fsp: busy, path, crypto, projectHistoryBucket });
    const store = createHistoryStore({ backend, maxBodyBytes, now: () => 1000, hashText: (text) => crypto.createHash("sha256").update(text).digest("hex") });
    const calls = { put: 0 };
    return start(t, {
      calls,
      historyPut: async (id, meta, stateJson) => { calls.put++; const r = await store.put(id, meta, stateJson); return r.stored ? { ok: true } : { ok: false, code: r.code }; },
      historyList: async (id) => ({ ...await store.list(id), usage: await store.usage() }),
      historyGet: (query, id) => store.get(query.older ? "_older" : query.docId, id),
      historyListDocs: () => store.listDocs()
    });
  };
  const first = launch();
  const kept = first.owner.captureSnapshot("Kept", script("Earlier"));
  assert.equal((await kept.done).stored, true);
  return { launch, locked, kept };
}

test("[desktop] a list read while the index is locked says so, and works again without a restart", async (t) => {
  const d = await desktop(t);
  const h = d.launch();
  d.locked.file = (file) => file.endsWith("index.json");
  const failed = await h.owner.listDocHistory(docId);
  assert.equal(failed.unreadable, true);
  assert.deepEqual(failed.entries, []);
  assert.equal(failed.persistent, true);
  const meanwhile = h.owner.captureSnapshot("Meanwhile", script("Typed since"));
  assert.equal((await meanwhile.done).stored, false);
  assert.deepEqual((await h.owner.listDocHistory(docId)).entries.map((entry) => [entry.id, entry.status]), [[meanwhile.id, "pending"]]);
  d.locked.file = null;
  const again = await h.owner.listDocHistory(docId);
  assert.equal("unreadable" in again, false);
  assert.deepEqual(again.entries.map((entry) => entry.id).sort(), [d.kept.id, meanwhile.id].sort());
  const waiting = async () => (await h.owner.listDocHistory(docId)).entries.some((entry) => entry.status !== "stored");
  for (let i = 0; i < 300 && await waiting(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  const next = await d.launch().owner.listDocHistory(docId);
  assert.deepEqual(next.entries.map((entry) => entry.label), ["Meanwhile", "Kept"], "the version held in the window reached the disk");
});

test("[desktop] an oversized version stays readable without blocking another script's retry after the index unlocks", async (t) => {
  const d = await desktop(t, 1024);
  const h = d.launch();
  const large = { ...script("x".repeat(1200)), docId: "d" + "2".repeat(32) };
  const oversized = h.owner.captureSnapshot("Oversized", large);
  assert.equal((await oversized.done).code, "too-large");
  d.locked.file = (file) => file.endsWith("index.json");
  const pending = h.owner.captureSnapshot("Pending", script("During the lock"));
  assert.equal((await pending.done).code, "io");
  d.locked.file = null;
  assert.equal((await h.owner.captureSnapshot("Next", script("After the lock")).done).stored, true);
  const listed = await h.owner.listDocHistory(large.docId);
  assert.deepEqual(listed.entries.map((entry) => entry.id), [oversized.id]);
  const local = await h.owner.getHistorySnapshot({ docId: large.docId, id: oversized.id });
  assert.deepEqual(JSON.parse(local.stateJson), large);
  await h.stop();
  const reopened = await d.launch().owner.getHistorySnapshot({ docId, id: pending.id });
  assert.equal(reopened?.stateJson, JSON.stringify(script("During the lock")));
});

test("[desktop] one locked version is unreadable, and only a version that is gone answers null", async (t) => {
  const d = await desktop(t);
  const h = d.launch();
  const read = (id) => h.owner.getHistorySnapshot({ docId, id });
  d.locked.file = (file) => file.includes("bodies");
  assert.equal(await read(d.kept.id), "unreadable");
  d.locked.file = null;
  assert.equal(JSON.parse((await read(d.kept.id)).stateJson).title, "Earlier");
  assert.equal(await read("s-never-stored"), null);
});

test("[desktop] reads that work do not keep retrying a version that cannot be written", async (t) => {
  const puts = [];
  const h = start(t, {
    historyPut: async (id, meta) => { puts.push(meta.id); return { ok: false, code: "io" }; },
    historyList: async () => ({ entries: [], older: [], olderExpiresAt: null, usage: null }),
    historyGet: async () => null
  });
  h.owner.onHistoryChange(() => { void h.owner.listDocHistory(docId); });
  await h.owner.captureSnapshot("Refused", script("Kept here")).done;
  await idle();
  assert.equal(puts.length, 2, "the write, and one retry after the first read");
  h.clock.t += 60000;
  await h.owner.listDocHistory(docId);
  await idle();
  assert.equal(puts.length, 3);
});

function browser(t, indexedDB) {
  const previous = Object.getOwnPropertyDescriptor(window, "indexedDB");
  Object.defineProperty(window, "indexedDB", { configurable: true, value: indexedDB });
  t.after(() => { if (previous) Object.defineProperty(window, "indexedDB", previous); else Reflect.deleteProperty(window, "indexedDB"); });
  return start(t, null);
}

test("[browser] a database that will not open is unreadable, while versions of this page still open", async (t) => {
  const h = browser(t, { open() { throw new Error("locked"); } });
  assert.equal((await h.owner.listDocHistory(docId)).unreadable, true);
  assert.equal(await h.owner.getHistorySnapshot({ docId, id: "s-from-before" }), "unreadable");
  const kept = h.owner.captureSnapshot("Here", script("This page"));
  assert.equal((await kept.done).stored, true);
  const listed = await h.owner.listDocHistory(docId);
  assert.equal(listed.unreadable, true);
  assert.deepEqual(listed.entries.map((entry) => entry.id), [kept.id]);
  assert.equal(JSON.parse((await h.owner.getHistorySnapshot({ docId, id: kept.id })).stateJson).title, "This page");
});

test("[browser] a failed read of an open database is unreadable, and the next one works", async (t) => {
  const h = browser(t, new IDBFactory());
  const kept = h.owner.captureSnapshot("Kept", script("Earlier"));
  assert.equal((await kept.done).stored, true);
  const real = IDBDatabase.prototype.transaction;
  t.after(() => { IDBDatabase.prototype.transaction = real; });
  IDBDatabase.prototype.transaction = () => { throw new DOMException("busy", "UnknownError"); };
  assert.equal((await h.owner.listDocHistory(docId)).unreadable, true);
  assert.equal(await h.owner.getHistorySnapshot({ docId, id: kept.id }), "unreadable");
  IDBDatabase.prototype.transaction = real;
  assert.deepEqual((await h.owner.listDocHistory(docId)).entries.map((entry) => entry.id), [kept.id]);
  assert.equal(await h.owner.getHistorySnapshot({ docId, id: "s-never-stored" }), null);
});

test("[browser] without IndexedDB there is nothing stored to miss", async (t) => {
  const h = browser(t, undefined);
  assert.equal("unreadable" in await h.owner.listDocHistory(docId), false);
  assert.equal(await h.owner.getHistorySnapshot({ docId, id: "s-from-before" }), null);
});
