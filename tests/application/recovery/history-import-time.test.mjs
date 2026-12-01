import "../../../src/test/_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { IDBFactory } from "fake-indexeddb";
import { createHistoryBackends } from "../../../src/adapters/storage/history-backends.ts";
import { createHistoryOwner } from "../../../src/application/recovery/history.ts";
import { createHistoryStore, projectHistoryBucket } from "../../../shared/history-store.ts";
import * as historyPolicy from "../../../shared/history-policy.ts";

const require = createRequire(import.meta.url);
const { createHistoryFsBackend } = require("../../../desktop/history-fs-backend.ts");
const { createHistoryBlobIpc } = require("../../../desktop/ipc-history-blob.ts");

const docId = "d" + "c".repeat(32);
const NOW = Date.UTC(2026, 11, 1, 9, 0);
const DAY = 86400000;

async function desktopBridge(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "splitpage-history-import-"));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const store = createHistoryStore({
    backend: createHistoryFsBackend({ dir, fs, fsp, path, crypto, projectHistoryBucket }),
    now: () => NOW, hashText: (body) => crypto.createHash("sha256").update(body).digest("hex")
  });
  const handlers = new Map();
  createHistoryBlobIpc({
    historyStore: () => store, historyHolds: new Map(), historyProtectList: () => [], historyWireMeta: (m) => m,
    blobStore: () => null, historyPolicy, DOC_ID_RE: /^d[0-9a-f]{32}$/
  }).registerHistoryBlobIpc({ ipcHandle: (name, handler) => handlers.set(name, handler) });
  const call = (name, ...args) => handlers.get(name)({ sender: { id: 1 } }, ...args);
  return {
    historyPut: (id, meta, stateJson, opts) => call("splitpage:history-put", id, meta, stateJson, opts),
    historyList: (id) => call("splitpage:history-list", id),
    historyGet: (query, id) => call("splitpage:history-get", query, id),
    historyListDocs: () => call("splitpage:history-list-docs"),
    historyTouch: (id, title) => call("splitpage:history-touch", id, title),
    historyCopy: (from, to) => call("splitpage:history-copy", from, to)
  };
}

async function harness(t, kind) {
  const previous = Object.getOwnPropertyDescriptor(globalThis.window, "indexedDB");
  Object.defineProperty(globalThis.window, "indexedDB", { configurable: true, value: kind === "idb" ? new IDBFactory() : undefined });
  t.after(() => { if (previous) Object.defineProperty(globalThis.window, "indexedDB", previous); else Reflect.deleteProperty(globalThis.window, "indexedDB"); });
  const bridge = kind === "desktop" ? await desktopBridge(t) : null;
  const storage = createHistoryBackends({ now: () => NOW, holds: () => [], desktop: () => bridge, runningOnDesktop: () => !!bridge });
  const owner = createHistoryOwner();
  let id = 0;
  const stop = owner.startHistory({
    capability: { history: () => ({ allowed: true }) },
    document: { current: () => ({ docId, title: "Current", rows: [] }) },
    location: { home: () => ({ kind: "none" }) }, preferences: { editorName: () => "Adam" },
    saving: { changes: () => 0, unsaved: () => false }, recovery: { readRaw: () => null, remove: () => true },
    effects: { show() {} },
    pictures: { intern: () => null, persist: async () => [], ensureBytes: async () => [], recordFor: () => null, dataUrlFor: () => null },
    inlinePictures: (json) => json, ids: { id: () => "local" + (++id), docId: () => docId }, seed: { passes: () => true },
    logger: { error() {}, warn() {} }, now: () => NOW, decodeBase64: globalThis.atob, yield: async () => {},
    desktop: { history: () => bridge, running: () => !!bridge }, storage: () => storage
  });
  t.after(async () => { await stop(); await storage.close(); });
  return { owner, storage };
}

function imported(n, atMs) {
  const stateJson = JSON.stringify({ docId, title: "Imported " + n, rows: [] });
  return {
    meta: { id: "imported" + n, label: "Imported " + n, at: new Date(atMs).toISOString(), atMs, by: "Adam", rows: 0, title: "Imported " + n, sizeBytes: stateJson.length },
    stateJson
  };
}

for (const kind of ["memory", "idb", "desktop"]) {
  test(`${kind}: imported versions keep the time they were saved, so the list stays newest first`, async (t) => {
    const h = await harness(t, kind);
    const local = h.owner.captureSnapshot("Before opening a.txt", { docId, title: "Local", rows: [] });
    assert.equal((await local.done).stored, true);
    assert.equal(h.storage.backendName(), kind);
    const result = await h.owner.importHistoryBundle({ docs: [{ docId, title: "Current", snapshots: [imported(1, NOW - 3 * DAY), imported(2, NOW - 2 * DAY)] }] });
    assert.equal(result.added, 2);
    const listed = (await h.owner.listDocHistory(docId)).entries;
    assert.deepEqual(listed.map((m) => m.id), [local.id, "imported2", "imported1"]);
    assert.deepEqual(listed.map((m) => m.atMs), [NOW, NOW - 2 * DAY, NOW - 3 * DAY]);
    for (const m of listed) assert.equal(Date.parse(m.at), m.atMs, m.id);
  });
}

for (const kind of ["memory", "idb", "desktop"]) {
  test(`${kind}: at the per-document limit, the oldest imported version goes before this device's newer one`, async (t) => {
    const h = await harness(t, kind);
    const local = h.owner.captureSnapshot("Before opening a.txt", { docId, title: "Local", rows: [] });
    assert.equal((await local.done).stored, true);
    const older = [];
    for (let n = 1; n < historyPolicy.HISTORY_PER_DOC; n++) older.push(imported(n, NOW - (100 - n) * DAY));
    assert.equal((await h.owner.importHistoryBundle({ docs: [{ docId, title: "Current", snapshots: older }] })).added, older.length);
    const next = h.owner.captureSnapshot("Before replacing rows", { docId, title: "Local again", rows: [] });
    assert.equal((await next.done).stored, true);
    const ids = (await h.owner.listDocHistory(docId)).entries.map((m) => m.id);
    assert.equal(ids.length, historyPolicy.HISTORY_PER_DOC);
    assert.deepEqual(ids.slice(0, 3), [next.id, local.id, "imported" + (historyPolicy.HISTORY_PER_DOC - 1)]);
    assert.equal(ids.includes("imported1"), false);
  });
}
