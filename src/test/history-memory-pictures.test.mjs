import "./_dom.mjs";
import { IDBFactory } from "fake-indexeddb";
import test from "node:test";
import assert from "node:assert/strict";
import { Blob as NodeBlob } from "node:buffer";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createBlobStore, createIdbBlobBackend, createMemoryBlobBackend } from "../adapters/storage/blob-store.ts";
import { inlineStateImages } from "../adapters/storage/02c-blobs.ts";
import { createHistoryBackends } from "../adapters/storage/history-backends.ts";
import { createHistoryOwner } from "../application/recovery/history.ts";
import { createHistoryStore, projectHistoryBucket } from "../../shared/history-store.ts";
import { createHistoryBackendProbe } from "../adapters/storage/history-backend-testing.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { refsIn } from "../../shared/blob-policy.ts";
import { image } from "./golden-helpers.mjs";

globalThis.Blob = NodeBlob;

const { createHistoryFsBackend } = createRequire(import.meta.url)("../../desktop/history-fs-backend.ts");

const docId = "d" + "1".repeat(32);

function openPage(t, { picturesOpen = true, probe, bridge = null } = {}) {
  const pictures = createBlobStore({
    preferred: {
      ...createIdbBlobBackend(() => window.indexedDB, () => 1000),
      ...(picturesOpen ? {} : { open: () => Promise.reject(new Error("idb-blocked")) })
    },
    fallback: createMemoryBlobBackend, objectUrl: () => "blob:test", revokeObjectUrl() {}, later: (run) => run(), warn() {}
  });
  const storage = createHistoryBackends({ now: () => 1000, holds: () => [], desktop: () => bridge, runningOnDesktop: () => !!bridge }, probe);
  const owner = createHistoryOwner();
  const stop = owner.startHistory({
    capability: { history: () => ({ allowed: true }) }, document: { current: () => null },
    location: { home: () => ({ kind: "none" }) }, preferences: { editorName: () => "Ann" },
    saving: { changes: () => 1, unsaved: () => true }, recovery: { readRaw: () => null, remove: () => true },
    effects: { show() {} },
    pictures: { intern: pictures.intern, persist: pictures.persist, ensureBytes: pictures.ensureBytes, recordFor: pictures.recordFor, dataUrlFor: pictures.dataUrlFor },
    inlinePictures: (json, only) => { const state = JSON.parse(json); inlineStateImages(state, only, pictures.dataUrlFor); return JSON.stringify(state); },
    ids: { id: (prefix) => prefix + crypto.randomUUID().slice(0, 8), docId: () => docId },
    seed: { passes: () => false }, logger: { error() {}, warn() {} }, now: () => 1000, decodeBase64: atob, yield: async () => {},
    desktop: { history: () => bridge, running: () => !!bridge }, storage: () => storage
  });
  const close = async () => { await stop(); await storage.close(); };
  t.after(close);
  return { owner, pictures, storage, close };
}

function browserStorage(t, value = new IDBFactory()) {
  const previous = Object.getOwnPropertyDescriptor(window, "indexedDB");
  Object.defineProperty(window, "indexedDB", { configurable: true, value });
  t.after(() => { if (previous) Object.defineProperty(window, "indexedDB", previous); else Reflect.deleteProperty(window, "indexedDB"); });
}

async function versionAfterReload(t, first) {
  browserStorage(t);
  const picture = image("png", 14, 9);
  const page = openPage(t, first);
  const imageRef = page.pictures.intern(picture.bytes);
  const kept = page.owner.captureSnapshot("With a picture", { docId, title: "Pilot", rows: [{ id: "r1", audioText: "One.", imageRef }] });
  assert.equal((await kept.done).stored, true);
  await page.close();
  const next = openPage(t);
  const { stateJson } = await next.owner.getHistorySnapshot({ docId, id: kept.id });
  const state = JSON.parse(stateJson);
  assert.deepEqual(await next.pictures.ensureBytes(refsIn(state)), [], "every picture the version names can be read");
  return { next, picture, row: state.rows[0] };
}

test("a version saved while the picture storage would not open keeps its picture after a reload", async (t) => {
  const { row, picture } = await versionAfterReload(t, { picturesOpen: false });
  assert.equal(row.visualImage, "data:image/png;base64," + Buffer.from(picture.bytes).toString("base64"));
  assert.equal(migrateRows({ docId, title: "Pilot", rows: [row] }).rows[0].imageRef.sha256, picture.sha256, "opening it finds the same picture");
});

test("with no browser storage at all, picture-heavy versions all stay listed and the first one opens", async (t) => {
  browserStorage(t, null);
  const page = openPage(t);
  const small = image("png", 14, 9).bytes;
  const bytes = new Uint8Array(10 * 1024 * 1024);
  bytes.set(small);
  const imageRef = page.pictures.intern(bytes);
  const ids = [];
  for (let n = 1; n <= 8; n++) {
    const kept = page.owner.captureSnapshot("Version " + n, { docId, title: "Pilot", rows: [{ id: "r1", audioText: "Take " + n, imageRef }] });
    assert.equal((await kept.done).stored, true);
    ids.push(kept.id);
  }
  const listed = await page.owner.listDocHistory(docId);
  assert.equal(listed.persistent, false);
  assert.deepEqual(listed.entries.map((entry) => entry.id).reverse(), ids);
  const state = JSON.parse((await page.owner.getHistorySnapshot({ docId, id: ids[0] })).stateJson);
  assert.equal(state.rows[0].audioText, "Take 1");
  assert.equal(state.rows[0].imageRef.sha256, imageRef.sha256);
  assert.deepEqual(await page.pictures.ensureBytes(refsIn(state)), []);
  assert.deepEqual(page.pictures.bytesFor(imageRef.sha256), bytes);
});

test("a version saved with working picture storage names its picture, and a reload reads it", async (t) => {
  const { next, row, picture } = await versionAfterReload(t);
  assert.equal(row.visualImage, undefined);
  assert.equal(row.imageRef.sha256, picture.sha256);
  assert.deepEqual(next.pictures.recordFor(picture.sha256), picture.record);
});

const otherId = "d" + "2".repeat(32);

function exportedFile(picture) {
  const version = (id, atMs) => ({
    meta: { id, label: id, at: new Date(atMs).toISOString(), atMs, by: "Ann", rows: 1, title: "Pilot", kind: "snapshot", formatVersion: 1 },
    stateJson: JSON.stringify({ docId, title: "Pilot", rows: [{ id: "r1", audioText: id, imageRef: picture.record }] })
  });
  return {
    docs: [{ docId, title: "Pilot", lastOpenedAt: 1000, snapshots: [version("imported01", 500)] }],
    older: [version("older001", 400)],
    blobs: { [picture.sha256]: { mime: "image/png", b64: Buffer.from(picture.bytes).toString("base64") } }
  };
}

async function readAfterReload(t, id, where = { docId }) {
  const next = openPage(t);
  const { stateJson } = await next.owner.getHistorySnapshot({ ...where, id });
  const state = JSON.parse(stateJson);
  assert.deepEqual(await next.pictures.ensureBytes(refsIn(state)), [], "every picture the version names can be read");
  await next.close();
  return state.rows[0];
}

test("versions imported while the picture storage would not open keep their pictures after a reload", async (t) => {
  browserStorage(t);
  const picture = image("png", 14, 9);
  const url = "data:image/png;base64," + Buffer.from(picture.bytes).toString("base64");
  const page = openPage(t, { picturesOpen: false });
  const first = await page.owner.importHistoryBundle(exportedFile(picture));
  assert.deepEqual([first.added, first.older, first.failed], [1, 1, 0]);
  const again = await page.owner.importHistoryBundle(exportedFile(picture));
  assert.deepEqual([again.added, again.older, again.skipped, again.failed], [0, 0, 2, 0]);
  await page.close();
  assert.equal((await readAfterReload(t, "imported01")).visualImage, url);
  assert.equal((await readAfterReload(t, "older001", { older: true })).visualImage, url);
  assert.deepEqual([first.blobs.failed, again.blobs.failed], [[], []], "no picture is reported as lost");

  const later = openPage(t);
  const repeated = await later.owner.importHistoryBundle(exportedFile(picture));
  assert.deepEqual([repeated.added, repeated.older, repeated.skipped], [0, 0, 2]);
  assert.equal((await later.owner.listDocHistory(docId)).entries.length, 1);
});

test("versions imported with working picture storage name their pictures", async (t) => {
  browserStorage(t);
  const picture = image("png", 14, 9);
  const page = openPage(t);
  await page.owner.importHistoryBundle(exportedFile(picture));
  await page.close();
  assert.equal((await readAfterReload(t, "imported01")).imageRef.sha256, picture.sha256);
  assert.equal((await readAfterReload(t, "older001", { older: true })).imageRef.sha256, picture.sha256);
});

test("versions imported into a history held in memory keep naming their pictures", async (t) => {
  browserStorage(t, null);
  const picture = image("png", 14, 9);
  const page = openPage(t);
  const result = await page.owner.importHistoryBundle(exportedFile(picture));
  assert.deepEqual([result.added, result.older, result.blobs.failed], [1, 1, []]);
  const { stateJson } = await page.owner.getHistorySnapshot({ docId, id: "imported01" });
  assert.equal(JSON.parse(stateJson).rows[0].imageRef.sha256, picture.sha256);
});

test("an import that pushes other versions past the history limit says how many it removed", async (t) => {
  browserStorage(t);
  const probe = createHistoryBackendProbe();
  const page = openPage(t, { picturesOpen: false, probe });
  await page.storage.controls.forceBackend("idb");
  for (const text of ["First", "Second"]) {
    const kept = page.owner.captureSnapshot(text, { docId: otherId, title: "Other", rows: [{ id: "r1", audioText: text + "x".repeat(400) }] });
    assert.equal((await kept.done).stored, true);
  }
  page.storage.controls.setCapOverride(1200);
  const file = exportedFile(image("png", 14, 9));
  file.older = [];
  const result = await page.owner.importHistoryBundle(file);
  assert.equal(result.added, 1);
  assert.equal((await page.owner.listDocHistory(otherId)).entries.length, 1);
  assert.equal(result.evicted, 1);
});

test("versions imported into the desktop's history files hold a picture its store refused", async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "splitpage-history-import-"));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const store = createHistoryStore({
    backend: createHistoryFsBackend({ dir, fs, fsp, path, crypto, projectHistoryBucket }),
    now: () => 1000, hashText: (body) => crypto.createHash("sha256").update(body).digest("hex")
  });
  const bridge = {
    historyList: (id) => store.list(id), historyTouch: (id, title) => store.touch(id, title),
    historyGet: (query, id) => store.get(query.older ? "_older" : query.docId, id),
    historyPut: async (id, meta, stateJson, options) => {
      const r = await store.put(id, meta, stateJson, options);
      return r.stored ? { ok: true, duplicate: !!r.duplicate } : { ok: false, code: r.code };
    }
  };
  const page = openPage(t, { bridge });
  page.pictures.setBackend({ name: "desktop", persistent: true, get: async () => null, missing: async (shas) => shas, put: () => Promise.reject(new Error("disk")) });
  const picture = image("png", 14, 9);
  const result = await page.owner.importHistoryBundle(exportedFile(picture));
  assert.deepEqual([result.added, result.older, result.failed, result.blobs.failed], [1, 1, 0, []]);
  for (const [bucket, id] of [[docId, "imported01"], ["_older", "older001"]]) {
    const row = JSON.parse((await store.get(bucket, id)).stateJson).rows[0];
    assert.equal(row.visualImage, "data:image/png;base64," + picture.base64);
  }
});

test("an import that finds storage full says so and deletes nothing", async (t) => {
  browserStorage(t);
  const probe = createHistoryBackendProbe();
  const page = openPage(t, { picturesOpen: false, probe });
  await page.storage.controls.forceBackend("idb");
  for (const text of ["First", "Second"]) {
    assert.equal((await page.owner.captureSnapshot(text, { docId: otherId, title: "Other", rows: [{ id: "r1", audioText: text }] }).done).stored, true);
  }
  page.storage.controls.injectFault("quota-always");
  const file = exportedFile(image("png", 14, 9));
  file.older = [];
  const result = await page.owner.importHistoryBundle(file);
  assert.deepEqual([result.added, result.failed, result.code, result.evicted], [0, 1, "quota", undefined]);
  assert.equal((await page.owner.listDocHistory(otherId)).entries.length, 2);
});
