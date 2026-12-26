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
import { blobStore, bytesForSync, inlineStateImages } from "../adapters/storage/02c-blobs.ts";
import { createHistoryBackends } from "../adapters/storage/history-backends.ts";
import { createHistoryOwner } from "../application/recovery/history.ts";
import { warnOfImport } from "../features/settings/import-warnings.ts";
import { createHistoryStore, projectHistoryBucket } from "../../shared/history-store.ts";
import { createHistoryBackendProbe, createIdbHistoryTestBackend } from "../adapters/storage/history-backend-testing.ts";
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
const thirdId = "d" + "3".repeat(32);

function refusingBodiesPast(limit, backend) {
  const full = () => Promise.reject(Object.assign(new Error("full"), { code: "enospc" }));
  return {
    ...backend,
    exclusive: (job, options) => backend.exclusive((tx) => job({ ...tx, put: (sha, text) => text.length > limit ? full() : tx.put(sha, text) }), options)
  };
}

function padded(size) {
  const bytes = new Uint8Array(size);
  bytes.set(image("png", 14, 9).bytes);
  return { bytes, sha256: crypto.createHash("sha256").update(bytes).digest("hex"), record: { sha256: crypto.createHash("sha256").update(bytes).digest("hex"), width: 14, height: 9, mime: "image/png" } };
}

function fiveVersions(picture) {
  const file = exportedFile(picture);
  file.docs[0].snapshots = [1, 2, 3, 4, 5].map((n) => {
    const version = exportedFile(picture).docs[0].snapshots[0];
    version.meta.id = "imported0" + n;
    version.meta.atMs = 500 + n;
    version.stateJson = JSON.stringify({ docId, title: "Pilot", rows: [{ id: "r1", audioText: "Take " + n, imageRef: picture.record }] });
    return version;
  });
  return file;
}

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

function conflictFile(picture, body, row = {}) {
  const file = exportedFile(picture);
  file.older = [];
  file.docs[0].snapshots[0].stateJson = JSON.stringify({
    docId, title: "Pilot", rows: [{ id: "r1", audioText: "One.", ...row }],
    comments: [{ id: "c1", kind: "conflict", rowId: "r1", field: "visualImage", imageValue: picture.record, body }]
  });
  return file;
}

test("a conflict picture saved inside the version is available on import and export before opening it", async (t) => {
  browserStorage(t);
  const picture = padded(3000);
  const file = conflictFile(picture, `<img class="comment-img" data-blob="${picture.sha256}">`);
  const page = openPage(t, { picturesOpen: false });
  const result = await page.owner.importHistoryBundle(file);
  assert.equal(result.added, 1);
  await page.close();

  const retry = openPage(t, { picturesOpen: false });
  const again = await retry.owner.importHistoryBundle(file);
  assert.deepEqual([again.skipped, again.blobs.stored, again.blobs.failed], [1, 1, []]);
  await retry.close();
  const unavailable = openPage(t, { picturesOpen: false });
  const inline = await unavailable.owner.exportHistoryAll();
  assert.deepEqual(inline.missingBlobs, []);
  assert.ok(inline.docs[0].snapshots[0].stateJson.includes(file.blobs[picture.sha256].b64));
  await unavailable.close();
  const next = openPage(t);
  const out = await next.owner.exportHistoryAll();
  const state = JSON.parse(out.docs[0].snapshots[0].stateJson);
  assert.deepEqual(state.comments[0].imageValue, picture.record);
  assert.ok(state.comments[0].body.includes(file.blobs[picture.sha256].b64));
  const queued = t.mock.method(blobStore, "queuePersist", () => {});
  assert.deepEqual(migrateRows(state).comments[0].imageValue, picture.record);
  assert.deepEqual(queued.mock.calls.map(call => call.arguments), [[[picture.sha256]]]);
  assert.deepEqual(bytesForSync(picture.sha256), picture.bytes);
  assert.deepEqual([result.blobs.failed, out.missingBlobs], [[], []]);
  assert.equal(result.blobs.stored, 1);
});

test("exporting an inline conflict still carries stored bytes to repair a skipped version on another device", async t => {
  browserStorage(t);
  const picture = padded(3200);
  const data = exportedFile(picture).blobs[picture.sha256];
  const source = openPage(t);
  const file = conflictFile(picture, `<img src="data:image/png;base64,${data.b64}" class="comment-img">`);
  assert.equal((await source.owner.importHistoryBundle(file)).blobs.stored, 1);
  await source.close();
  const exporter = openPage(t);
  const bundle = await exporter.owner.exportHistoryAll();
  await exporter.close();

  browserStorage(t);
  const target = openPage(t, { picturesOpen: false, probe: createHistoryBackendProbe() });
  await target.storage.controls.forceBackend("idb");
  target.storage.controls.setCapOverride(1500);
  const missing = conflictFile(picture, "");
  assert.deepEqual((await target.owner.importHistoryBundle(missing)).blobs.failed, [picture.sha256]);
  await target.close();
  const retry = openPage(t);
  const result = await retry.owner.importHistoryBundle(bundle);
  assert.deepEqual([result.skipped, result.blobs.stored, result.blobs.failed], [1, 1, []]);
  await retry.close();
  const next = openPage(t);
  const held = await next.owner.getHistorySnapshot({ docId, id: "imported01" });
  assert.equal(held.stateJson, missing.docs[0].snapshots[0].stateJson);
  assert.deepEqual(await next.pictures.ensureBytes([picture.sha256]), []);
  assert.deepEqual(next.pictures.bytesFor(picture.sha256), picture.bytes);
});

test("a failed retry read cannot use an incoming inline picture as proof the stored version has it", async t => {
  browserStorage(t);
  const picture = padded(3100);
  const file = conflictFile(picture, "");
  const first = openPage(t, { picturesOpen: false, probe: createHistoryBackendProbe() });
  await first.storage.controls.forceBackend("idb");
  first.storage.controls.setCapOverride(1500);
  const initial = await first.owner.importHistoryBundle(file);
  assert.deepEqual([initial.added, initial.blobs.failed], [1, [picture.sha256]]);
  await first.close();

  const retry = openPage(t, { picturesOpen: false });
  const backend = await retry.storage.resolveHistoryBackend();
  const read = t.mock.method(backend, "get", async () => { throw new Error("unavailable"); });
  const incoming = conflictFile(picture, `<img src="data:image/png;base64,${file.blobs[picture.sha256].b64}" class="comment-img">`);
  const again = await retry.owner.importHistoryBundle(incoming);
  assert.equal(read.mock.callCount(), 1);
  assert.deepEqual([again.skipped, again.blobs.stored, again.blobs.failed], [1, 0, [picture.sha256]]);
  read.mock.restore();
  const held = await retry.owner.getHistorySnapshot({ docId, id: "imported01" });
  assert.equal(held.stateJson, file.docs[0].snapshots[0].stateJson);
});

for (const reason of ["absent", "different", "also needed by a row"]) {
  test(`a conflict picture is still reported on import and export when ${reason}`, async (t) => {
    browserStorage(t);
    const picture = padded(3000);
    const shared = reason === "also needed by a row";
    const bytes = shared ? picture.bytes : image("png", 14, 9).bytes;
    const body = reason === "absent" ? "" : `<img src="data:image/png;base64,${Buffer.from(bytes).toString("base64")}" class="comment-img">`;
    const file = conflictFile(picture, body, shared ? { imageRef: picture.record } : {});
    const page = openPage(t, { picturesOpen: false, probe: createHistoryBackendProbe() });
    await page.storage.controls.forceBackend("idb");
    page.storage.controls.setCapOverride(shared ? 6000 : 1500);
    const result = await page.owner.importHistoryBundle(file);
    assert.equal(result.added, 1);
    assert.deepEqual(result.blobs.failed, [picture.sha256]);
    await page.close();
    const retry = openPage(t, { picturesOpen: false });
    const again = await retry.owner.importHistoryBundle(file);
    assert.deepEqual([again.skipped, again.blobs.stored, again.blobs.failed], [1, 0, [picture.sha256]]);
    await retry.close();
    const out = await openPage(t).owner.exportHistoryAll();
    assert.deepEqual(out.missingBlobs, [picture.sha256]);
    assert.equal(out.docs[0].snapshots[0].stateJson, file.docs[0].snapshots[0].stateJson);
  });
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
  assert.equal(again.blobs.stored, 1);
  assert.equal(warnOfImport({ show() {} }, again), null);

  const later = openPage(t);
  const repeated = await later.owner.importHistoryBundle(exportedFile(picture));
  assert.deepEqual([repeated.added, repeated.older, repeated.skipped], [0, 0, 2]);
  assert.equal((await later.owner.listDocHistory(docId)).entries.length, 1);
});

for (const older of [false, true]) test(`a retry still warns about a missing picture in a skipped ${older ? "Older" : "document"} version`, async (t) => {
  browserStorage(t);
  const picture = padded(3000);
  const file = exportedFile(picture);
  if (older) file.docs = [];
  else file.older = [];
  const where = older ? { older: true, id: "older001" } : { docId, id: "imported01" };
  const page = openPage(t, { picturesOpen: false, probe: createHistoryBackendProbe() });
  await page.storage.controls.forceBackend("idb");
  page.storage.controls.setCapOverride(1500);
  const first = await page.owner.importHistoryBundle(file);
  assert.deepEqual([first.added + first.older, first.blobs.failed], [1, [picture.sha256]]);
  await page.close();

  const blocked = openPage(t, { picturesOpen: false });
  const retry = await blocked.owner.importHistoryBundle(file);
  assert.deepEqual([retry.skipped, retry.blobs.stored, retry.blobs.failed], [1, 0, [picture.sha256]]);
  assert.match(warnOfImport({ show() {} }, retry), /1 image .*could not be imported/);
  await blocked.close();

  const working = openPage(t);
  const { stateJson } = await working.owner.getHistorySnapshot(where);
  assert.deepEqual(await working.pictures.ensureBytes(refsIn(JSON.parse(stateJson))), [picture.sha256]);
  const recovered = await working.owner.importHistoryBundle(file);
  assert.deepEqual([recovered.skipped, recovered.blobs.stored, recovered.blobs.failed], [1, 1, []]);
  assert.equal(warnOfImport({ show() {} }, recovered), null);
  await working.close();
  assert.equal((await readAfterReload(t, where.id, where)).imageRef.sha256, picture.sha256);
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
  const page = openPage(t, { probe });
  await page.storage.controls.forceBackend("idb");
  for (const text of ["First", "Second"]) {
    const kept = page.owner.captureSnapshot(text, { docId: otherId, title: "Other", rows: [{ id: "r1", audioText: text + "x".repeat(400) }] });
    assert.equal((await kept.done).stored, true);
  }
  page.storage.controls.setCapOverride(1100);
  const file = exportedFile(image("png", 14, 9));
  file.older = [];
  const result = await page.owner.importHistoryBundle(file);
  assert.equal(result.added, 1);
  assert.equal((await page.owner.listDocHistory(otherId)).entries.length, 1);
  assert.equal(result.evicted, 1);
});

async function desktopHistory(t, { limit = Infinity } = {}) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "splitpage-history-import-"));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const store = createHistoryStore({
    backend: refusingBodiesPast(limit, createHistoryFsBackend({ dir, fs, fsp, path, crypto, projectHistoryBucket })),
    now: () => 1000, hashText: (body) => crypto.createHash("sha256").update(body).digest("hex")
  });
  const bridge = {
    historyList: async (id) => ({ ...await store.list(id), usage: await store.usage() }),
    historyTouch: (id, title) => store.touch(id, title),
    historyGet: (query, id) => store.get(query.older ? "_older" : query.docId, id),
    historyPut: async (id, meta, stateJson, options) => {
      const r = await store.put(id, meta, stateJson, options);
      return r.stored ? { ok: true, duplicate: !!r.duplicate } : { ok: false, code: r.code };
    }
  };
  return { store, bridge };
}

test("versions imported into the desktop's history files hold a picture its store refused", async (t) => {
  const { store, bridge } = await desktopHistory(t);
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

for (const kind of ["browser", "desktop"]) test(`on a nearly full ${kind} disk every version is imported without its picture`, async (t) => {
  browserStorage(t);
  const picture = padded(3000);
  const limit = 1500;
  let page;
  if (kind === "desktop") {
    page = openPage(t, { bridge: (await desktopHistory(t, { limit })).bridge });
    page.pictures.setBackend({ name: "desktop", persistent: true, get: async () => null, missing: async (shas) => shas, put: () => Promise.reject(new Error("disk")) });
  } else {
    const probe = createHistoryBackendProbe();
    probe.idb = (options) => refusingBodiesPast(limit, createIdbHistoryTestBackend(options));
    page = openPage(t, { picturesOpen: false, probe });
    await page.storage.controls.forceBackend("idb");
  }
  const result = await page.owner.importHistoryBundle(fiveVersions(picture));
  assert.deepEqual([result.added, result.older, result.failed, result.code, result.evicted], [5, 1, 0, undefined, undefined]);
  assert.deepEqual(result.blobs.failed, [picture.sha256]);
  for (const where of [{ docId, id: "imported03" }, { older: true, id: "older001" }]) {
    const row = JSON.parse((await page.owner.getHistorySnapshot(where)).stateJson).rows[0];
    assert.equal(row.imageRef.sha256, picture.sha256);
    assert.equal(row.visualImage, undefined);
  }
});

test("near the history limit, pictures go inside only while they fit and no version is removed", async (t) => {
  browserStorage(t);
  const probe = createHistoryBackendProbe();
  const page = openPage(t, { picturesOpen: false, probe });
  await page.storage.controls.forceBackend("idb");
  for (const id of [otherId, thirdId]) for (const n of [1, 2, 3]) {
    const kept = page.owner.captureSnapshot("Own " + n, { docId: id, title: "Own", rows: [{ id: "r1", audioText: id + n + "x".repeat(20000) }] });
    assert.equal((await kept.done).stored, true);
  }
  page.storage.controls.setCapOverride(300000);
  const picture = padded(60000);
  const result = await page.owner.importHistoryBundle(fiveVersions(picture));
  assert.deepEqual([result.added, result.older, result.failed, result.evicted], [5, 1, 0, undefined]);
  assert.equal((await page.owner.listDocHistory(otherId)).entries.length, 3);
  assert.equal((await page.owner.listDocHistory(thirdId)).entries.length, 3);
  const held = [];
  for (const n of [1, 2, 3, 4, 5]) {
    const row = JSON.parse((await page.owner.getHistorySnapshot({ docId, id: "imported0" + n })).stateJson).rows[0];
    held.push(!!row.visualImage);
  }
  assert.deepEqual(held, [true, true, false, false, false]);
  assert.deepEqual(result.blobs.failed, [picture.sha256]);
});

test("a picture the store takes on the second try is not reported as lost", async (t) => {
  browserStorage(t);
  const page = openPage(t);
  let puts = 0;
  page.pictures.setBackend({ name: "idb", persistent: true, get: async () => null, missing: async (shas) => shas, put: async () => { if (!puts++) throw new Error("once"); } });
  const result = await page.owner.importHistoryBundle(exportedFile(image("png", 14, 9)));
  assert.equal(puts, 2);
  assert.deepEqual([result.blobs.failed, result.blobs.stored], [[], 1]);
});

test("the desktop import counts versions removed by a put that still failed", async (t) => {
  const { bridge } = await desktopHistory(t);
  const page = openPage(t, { bridge: { ...bridge, historyPut: async () => ({ ok: false, code: "quota", evicted: 2 }) } });
  const file = exportedFile(image("png", 14, 9));
  file.older = [];
  const result = await page.owner.importHistoryBundle(file);
  assert.deepEqual([result.added, result.code, result.evicted], [0, "quota", 2]);
});

function olderPair(first, second) {
  const file = exportedFile(first.picture);
  const version = (id, { picture, text }) => ({
    meta: { ...file.older[0].meta, id, label: id },
    stateJson: JSON.stringify({ docId, title: "Pilot", rows: [{ id: "r1", audioText: text, imageRef: picture.record }] })
  });
  const blob = ({ picture }) => [picture.sha256, { mime: "image/png", b64: Buffer.from(picture.bytes).toString("base64") }];
  return { docs: [], older: [version("older001", first), version("older002", second)], blobs: Object.fromEntries([blob(first), blob(second)]) };
}

async function importOlderPair(t, limit, first, second) {
  const { store, bridge } = await desktopHistory(t, { limit });
  const page = openPage(t, { bridge });
  page.pictures.setBackend({ name: "desktop", persistent: true, get: async () => null, missing: async (shas) => shas, put: () => Promise.reject(new Error("disk")) });
  const result = await page.owner.importHistoryBundle(olderPair(first, second));
  const row = async (id) => JSON.parse((await store.get("_older", id)).stateJson).rows[0];
  return { result, row };
}

test("Older stopping part way on the desktop still reports the pictures of what it stored", async (t) => {
  const picture = padded(3000);
  const { result, row } = await importOlderPair(t, 1500, { picture, text: "One" }, { picture, text: "x".repeat(2000) });
  assert.deepEqual([result.older, result.failed, result.code], [1, 1, "quota"]);
  assert.equal((await row("older001")).visualImage, undefined);
  assert.deepEqual(result.blobs.failed, [picture.sha256]);
});

test("after the Older retry a picture already stored inside a version is not reported as lost", async (t) => {
  const small = padded(300), large = padded(6000);
  const { result, row } = await importOlderPair(t, 2000, { picture: small, text: "One" }, { picture: large, text: "Two" });
  assert.deepEqual([result.older, result.failed], [2, 0]);
  assert.ok((await row("older001")).visualImage);
  assert.equal((await row("older002")).visualImage, undefined);
  assert.deepEqual(result.blobs.failed, [large.sha256]);
});

test("a mixed Older import reports the picture named by the stored version even when the bundle changed", async (t) => {
  browserStorage(t);
  const large = padded(3000), small = padded(300);
  const page = openPage(t, { picturesOpen: false, probe: createHistoryBackendProbe() });
  await page.storage.controls.forceBackend("idb");
  page.storage.controls.setCapOverride(1500);
  const file = exportedFile(large);
  file.docs = [];
  assert.deepEqual((await page.owner.importHistoryBundle(file)).blobs.failed, [large.sha256]);
  await page.close();

  const next = openPage(t, { picturesOpen: false });
  const retry = await next.owner.importHistoryBundle(olderPair({ picture: small, text: "Changed" }, { picture: large, text: "New" }));
  assert.deepEqual([retry.older, retry.skipped, retry.blobs.stored, retry.blobs.failed], [1, 1, 1, [large.sha256]]);
  const read = async (id) => (await next.owner.getHistorySnapshot({ older: true, id })).stateJson;
  assert.equal(await read("older001"), file.older[0].stateJson);
  assert.equal(JSON.parse(await read("older002")).rows[0].visualImage, "data:image/png;base64," + file.blobs[large.sha256].b64);
});

test("versions already in history take no room from the pictures of the ones still to come", async (t) => {
  browserStorage(t);
  const probe = createHistoryBackendProbe();
  const page = openPage(t, { picturesOpen: false, probe });
  await page.storage.controls.forceBackend("idb");
  const picture = padded(3000);
  const file = fiveVersions(picture);
  for (const version of file.docs[0].snapshots) version.stateJson = version.stateJson.replace("Take", "x".repeat(5000));
  const some = { ...file, docs: [{ ...file.docs[0], snapshots: file.docs[0].snapshots.slice(0, 3) }] };
  assert.equal((await page.owner.importHistoryBundle(some)).added, 3);
  const inside = (await page.owner.getHistorySnapshot({ docId, id: "imported01" })).stateJson.length;
  page.storage.controls.setCapOverride((await page.owner.listDocHistory(docId)).usage.totalBytes + 2 * inside + 500);
  const result = await page.owner.importHistoryBundle(file);
  assert.deepEqual([result.added, result.skipped, result.older, result.evicted, result.blobs.failed], [2, 4, 0, undefined, []]);
  for (const id of ["imported04", "imported05"]) {
    assert.ok(JSON.parse((await page.owner.getHistorySnapshot({ docId, id })).stateJson).rows[0].visualImage);
  }
});
