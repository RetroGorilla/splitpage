import "./_dom.mjs";
import { IDBFactory } from "fake-indexeddb";
import test from "node:test";
import assert from "node:assert/strict";
import { Blob as NodeBlob } from "node:buffer";
import crypto from "node:crypto";
import { createBlobStore, createIdbBlobBackend, createMemoryBlobBackend } from "../adapters/storage/blob-store.ts";
import { inlineStateImages } from "../adapters/storage/02c-blobs.ts";
import { createHistoryBackends } from "../adapters/storage/history-backends.ts";
import { createHistoryOwner } from "../application/recovery/history.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { refsIn } from "../../shared/blob-policy.ts";
import { image } from "./golden-helpers.mjs";

globalThis.Blob = NodeBlob;

const docId = "d" + "1".repeat(32);

function openPage(t, { picturesOpen = true } = {}) {
  const pictures = createBlobStore({
    preferred: {
      ...createIdbBlobBackend(() => window.indexedDB, () => 1000),
      ...(picturesOpen ? {} : { open: () => Promise.reject(new Error("idb-blocked")) })
    },
    fallback: createMemoryBlobBackend, objectUrl: () => "blob:test", revokeObjectUrl() {}, later: (run) => run(), warn() {}
  });
  const storage = createHistoryBackends({ now: () => 1000, holds: () => [], desktop: () => null, runningOnDesktop: () => false });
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
    desktop: { history: () => null, running: () => false }, storage: () => storage
  });
  const close = async () => { await stop(); await storage.close(); };
  t.after(close);
  return { owner, pictures, close };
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
