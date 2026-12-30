import "./_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHistoryBackendProbe } from "../adapters/storage/history-backend-testing.ts";
import { createHistoryOwnerInstrumentation } from "../adapters/storage/history-owner-testing.ts";
import { createHistoryOwner } from "../application/recovery/history.ts";
import { createHistoryBackends } from "../adapters/storage/history-backends.ts";
import { createSessionCapabilities } from "../application/session/capabilities.ts";
import { makeFakeDesktopBackend } from "../adapters/desktop/fake-desktop.ts";

const COMMON = { edit: () => ({ allowed: true }), comment: () => ({ allowed: true }) };
const MODES = { standalone: createSessionCapabilities("standalone", COMMON), shared: createSessionCapabilities("shared", COMMON) };

const docId = "d" + "1".repeat(32);
const otherId = "d" + "2".repeat(32);
const document = (title = "Original") => ({ docId, title, rows: [{ id: "r1", audioText: title }] });
const deferred = () => {
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  return { promise, release };
};

async function harness(options = {}) {
  let serial = 0;
  let live = document();
  let raw = options.raw ?? null;
  let closed = 0;
  let removed = 0;
  const messages = [];
  let holds = () => [];
  let mode = "standalone";
  const storage = createHistoryBackends({ now: () => 1000, holds: () => holds(), desktop: () => options.desktop ?? null, runningOnDesktop: () => !!options.desktop }, options.release ? undefined : createHistoryBackendProbe());
  if (!options.release && !options.desktop) await storage.controls.forceBackend("memory");
  const backend = await storage.resolveHistoryBackend();
  if (options.persistent) backend.name = "idb";
  const owner = createHistoryOwner(options.release ? undefined : createHistoryOwnerInstrumentation);
  const ports = {
    capability: { history: () => MODES[mode].history() },
    document: { current: () => live },
    location: { home: () => ({ kind: "none" }) },
    preferences: { editorName: () => "Adam" },
    saving: { changes: () => 0, unsaved: () => false },
    recovery: { readRaw: () => raw, remove: () => { removed++; raw = null; return true; } },
    effects: { show: (...args) => { messages.push(args); } },
    pictures: { intern: () => null, persist: options.persist ?? (async () => []), recordFor: () => null, ensureBytes: async () => [], dataUrlFor: () => null },
    inlinePictures: options.inlinePictures ?? ((json) => json),
    ids: { id: (prefix) => prefix + String(++serial).padStart(8, "0"), docId: () => otherId },
    seed: { passes: () => true },
    logger: { error() {}, warn() {} },
    now: () => 1000,
    decodeBase64: atob,
    yield: async () => {},
    desktop: { history: () => null, running: () => false },
    changesElsewhere: options.changesElsewhere,
    storage: (backendOptions) => {
      holds = backendOptions.holds;
      return { ...storage, resolveHistoryBackend: async () => options.backend ?? backend, close: async () => { closed++; } };
    }
  };
  const stop = owner.startHistory(ports);
  return { owner, stop, backend, ports, storage, messages, closed: () => closed, removed: () => removed, replace: (doc) => { live = doc; }, share: () => { mode = "shared"; } };
}

test("a stored version refreshes listeners in another tab of the same script", async t => {
  const listeners = new Set();
  function tab() {
    let receive;
    return {
      publish(docId) {
        for (const listener of listeners) if (listener !== receive) listener(docId);
      },
      subscribe(listener) {
        receive = listener;
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      }
    };
  }
  const writer = await harness({ changesElsewhere: tab() });
  writer.backend.persistent = true;
  const reader = await harness({ changesElsewhere: tab(), backend: writer.backend });
  const unrelated = await harness({ changesElsewhere: tab(), backend: writer.backend });
  unrelated.replace({ ...document(), docId: otherId });
  t.after(async () => { await writer.stop(); await reader.stop(); await unrelated.stop(); });
  const shown = [];
  reader.owner.onHistoryChange(() => { shown.push(reader.owner.listDocHistory(docId)); });
  unrelated.owner.onHistoryChange(() => { assert.fail("a different script refreshed"); });
  assert.equal((await writer.owner.captureSnapshot("Saved elsewhere", document()).done).stored, true);
  assert.equal(shown.length, 1);
  assert.deepEqual((await shown[0]).entries.map(entry => entry.label), ["Saved elsewhere"]);
});

test("history owner refuses every public operation before start and after stop", async () => {
  const fresh = createHistoryOwner(createHistoryOwnerInstrumentation);
  const calls = [
    (owner) => owner.captureSnapshot("Keep", document()),
    (owner) => owner.listDocHistory(docId),
    (owner) => owner.getHistorySnapshot({ docId, id: "snapshot01" }),
    (owner) => owner.protectHistorySnapshot({ docId, id: "snapshot01" }),
    (owner) => owner.historyDocumentChanged(),
    (owner) => owner.copyHistory(docId, otherId),
    (owner) => owner.exportHistoryAll(),
    (owner) => owner.importHistoryBundle({}),
    (owner) => owner.normalizeLegacySnapshots("[]"),
    (owner) => owner.startHistoryMigration(),
    (owner) => owner.onHistoryChange(() => {}),
    (owner) => owner.isPristineSeedDocument(),
    (owner) => owner.testControls()
  ];
  for (const call of calls) assert.throws(() => call(fresh), /not started yet/);
  const h = await harness();
  const hooks = h.owner.testControls();
  assert.throws(() => h.owner.startHistory(h.ports), /already started/);
  await h.stop();
  for (const call of calls) assert.throws(() => call(h.owner), /not started yet/);
  assert.throws(() => hooks.setNow(1), /not started yet/);
  assert.equal(h.closed(), 1);
  assert.equal(h.stop(), undefined);
});

test("history capture freezes content and keeps list, read, copy and bundle round trips on the memory backend", async () => {
  const h = await harness();
  let changes = 0;
  const unsubscribe = h.owner.onHistoryChange(() => { changes++; });
  const original = document();
  const captured = h.owner.captureSnapshot("Keep", original);
  original.title = "Changed later";
  assert.equal((await captured.done).stored, true);
  assert.equal(changes, 2);
  const listed = await h.owner.listDocHistory(docId);
  assert.equal(listed.entries.length, 1);
  assert.equal(listed.entries[0].label, "Keep");
  assert.equal(listed.entries[0].by, "Adam");
  const stored = await h.owner.getHistorySnapshot({ docId, id: captured.id });
  assert.equal(JSON.parse(stored.stateJson).title, "Original");
  assert.deepEqual(await h.owner.copyHistory(docId, otherId), { ok: true, copied: 1 });
  assert.equal((await h.owner.listDocHistory(otherId)).entries.length, 1);
  const bundle = await h.owner.exportHistoryAll();
  assert.equal(bundle.docs.length, 2);
  const target = await harness();
  const imported = await target.owner.importHistoryBundle(bundle);
  assert.equal(imported.added, 2);
  assert.equal(imported.failed, 0);
  assert.equal((await target.owner.getHistorySnapshot({ docId, id: captured.id })).stateJson, stored.stateJson);
  unsubscribe();
  h.owner.historyDocumentChanged();
  assert.equal(changes, 3);
  await h.stop();
  await target.stop();
});

test("a stopped owner's accepted capture drains to its own backend without notifying a replacement", async () => {
  const h = await harness();
  const gate = deferred();
  const reached = deferred();
  const put = h.backend.put;
  h.backend.put = (...args) => { reached.release(); return gate.promise.then(() => put(...args)); };
  let oldChanges = 0;
  h.owner.onHistoryChange(() => { oldChanges++; });
  const capture = h.owner.captureSnapshot("Accepted", document());
  await reached.promise;
  const drained = h.stop();
  assert.equal(h.closed(), 0);
  const replacement = await harness();
  let replacementChanges = 0;
  replacement.owner.onHistoryChange(() => { replacementChanges++; });
  gate.release();
  assert.equal((await capture.done).stored, true);
  await drained;
  assert.equal(h.closed(), 1);
  assert.equal(oldChanges, 1);
  assert.equal(replacementChanges, 0);
  assert.equal((await h.backend.list(docId)).entries.length, 1);
  assert.equal((await replacement.owner.listDocHistory(docId)).entries.length, 0);
  await replacement.stop();
});

test("an accepted multi-batch import finishes after stop and never touches a replacement owner's records", async () => {
  const h = await harness();
  const source = await harness();
  for (let i = 0; i < 26; i++) await source.owner.captureSnapshot("Import", document("Version " + i)).done;
  const bundle = await source.owner.exportHistoryAll();
  const gate = deferred();
  const reached = deferred();
  let yielded = 0;
  h.ports.yield = () => { yielded++; reached.release(); return gate.promise; };
  const importing = h.owner.importHistoryBundle(bundle);
  await reached.promise;
  const drained = h.stop();
  const replacement = await harness();
  gate.release();
  assert.equal((await importing).added, 26);
  await drained;
  assert.equal(yielded, 1);
  assert.equal((await h.backend.list(docId)).entries.length, 26);
  assert.equal((await replacement.owner.listDocHistory(docId)).entries.length, 0);
  await source.stop();
  await replacement.stop();
});

for (const kind of ["memory", "desktop"]) {
  test(`the test controls read what is stored for a script and for older versions (${kind})`, async () => {
    const desktop = kind === "desktop" ? makeFakeDesktopBackend({ history: true }) : null;
    const h = await harness(desktop ? { desktop } : {});
    const controls = h.owner.testControls();
    assert.deepEqual([await controls.listRaw("bad id"), await controls.docRecord("bad id")], [[], null]);
    assert.deepEqual([await controls.listRaw(docId), await controls.docRecord(docId)], [[], null]);
    assert.deepEqual(await controls.listRaw("older"), []);
    const kept = h.owner.captureSnapshot("Kept", document());
    assert.equal((await kept.done).stored, true);
    const snap = (id, atMs) => ({ id, atMs, at: new Date(atMs).toISOString(), label: id, title: "T", rows: 0 });
    assert.equal((await h.backend.put(otherId, snap("other", 5), "{}")).stored, true);
    assert.equal((await h.backend.importOlder([{ meta: snap("old1", 1), stateJson: "{}" }, { meta: snap("old2", 2), stateJson: "{\"a\":1}" }])).added, 2);

    const own = await controls.listRaw(docId);
    assert.deepEqual(own.map(meta => [meta.docId, meta.id, meta.label]), [[docId, kept.id, "Kept"]]);
    assert.deepEqual((await controls.listRaw(otherId)).map(meta => [meta.docId, meta.id]), [[otherId, "other"]]);
    const older = await controls.listRaw("older");
    assert.deepEqual(older.map(meta => meta.docId), ["_older", "_older"]);
    assert.deepEqual(older.map(meta => meta.id).sort(), ["old1", "old2"]);

    const record = await controls.docRecord(docId);
    const olderRecord = await controls.docRecord("older");
    assert.equal(record.title, "Original");
    if (desktop) {
      assert.deepEqual(Object.keys(record).sort(), ["lastOpenedAt", "title"]);
      assert.deepEqual(olderRecord, { title: "", lastOpenedAt: 0 });
      desktop.historyListDocs = async () => null;
      await assert.rejects(controls.docRecord(docId), /Could not read version history/);
    } else {
      assert.deepEqual([record.docId, record.count, record.bytes], [docId, 1, own[0].sizeBytes]);
      assert.deepEqual([olderRecord.docId, olderRecord.count, olderRecord.bytes], ["_older", 2, 9]);
      assert.ok(olderRecord.expiresAt > 1000);
      assert.equal("expiresAt" in record, false);
    }
    await h.stop();
  });

  test(`imported snapshots keep their dates: newer ones list first and survive the trim (${kind})`, async () => {
    const h = await harness(kind === "desktop" ? { desktop: makeFakeDesktopBackend({ history: true }) } : {});
    const snap = (id, atMs) => ({ id, atMs, at: new Date(atMs).toISOString(), label: "L " + id, title: "T", rows: 0 });
    const dec = Date.UTC(2026, 11, 1);
    const decIds = Array.from({ length: 45 }, (_, i) => "dec" + String(i).padStart(2, "0"));
    for (let i = 0; i < 45; i++) assert.equal((await h.backend.put(docId, snap(decIds[i], dec + i * 60_000), JSON.stringify({ rows: [], v: i }))).stored, true);
    const nov = Date.UTC(2026, 10, 1);
    const novSnaps = Array.from({ length: 5 }, (_, i) => ({ meta: snap("nov" + i, nov + i * 60_000), stateJson: JSON.stringify({ rows: [], nov: i }) }));
    const imported = await h.owner.importHistoryBundle({ docs: [{ docId, title: "T", snapshots: novSnaps }], older: [] });
    assert.equal(imported.added, 5);
    assert.equal(imported.failed, 0);
    const listed = (await h.owner.listDocHistory(docId)).entries;
    assert.equal(listed[0].id, "dec44");
    assert.deepEqual(listed.slice(45).map((m) => [m.id, m.atMs]), novSnaps.map((s) => [s.meta.id, s.meta.atMs]).reverse());
    for (let i = 0; i < 5; i++) assert.equal((await h.backend.put(docId, snap("new" + i, dec - 1), JSON.stringify({ rows: [], fresh: i }))).stored, true);
    const after = (await h.owner.listDocHistory(docId)).entries;
    assert.deepEqual(after.slice(0, 5).map((m) => m.id), ["new4", "new3", "new2", "new1", "new0"], "a new capture is still stamped as the newest");
    assert.deepEqual(after.slice(5).map((m) => m.id), decIds.slice().reverse(), "the trim took the November imports, not December snapshots");
    await h.stop();
  });
}

test("migration confirms durable Older entries before removing its captured legacy store across stop and restart", async () => {
  const raw = JSON.stringify([{ id: "old", label: "Legacy", at: "2026-01-01T00:00:00Z", state: document() }]);
  const h = await harness({ persistent: true, raw });
  const gate = deferred();
  const reached = deferred();
  const importOlder = h.backend.importOlder;
  h.backend.importOlder = (entries) => { reached.release(); return gate.promise.then(() => importOlder(entries)); };
  let announcements = 0;
  h.owner.onHistoryChange(() => { announcements++; });
  const migrating = h.owner.startHistoryMigration();
  assert.equal(h.owner.startHistoryMigration(), migrating);
  await reached.promise;
  const drained = h.stop();
  const replacement = await harness({ persistent: true, raw });
  assert.equal(h.removed(), 0);
  gate.release();
  assert.deepEqual(await migrating, { migrated: 1, removedKey: true });
  await drained;
  assert.equal(h.removed(), 1);
  assert.equal(replacement.removed(), 0);
  assert.equal(announcements, 0);
  assert.equal((await h.backend.list(null)).older.length, 1);
  await replacement.stop();
});

test("a failed capture stays pending and retries with its original bytes", async () => {
  const h = await harness();
  h.owner.testControls().injectFault("io-always");
  const capture = h.owner.captureSnapshot("Retry", document());
  assert.equal((await capture.done).stored, false);
  assert.equal(h.owner.testControls().pending(docId).length, 1);
  assert.equal(h.messages.length, 1);
  h.replace(document("Replacement"));
  h.owner.testControls().injectFault(null);
  await h.owner.testControls().idle();
  assert.equal(h.owner.testControls().pending(docId).length, 0);
  const stored = await h.owner.getHistorySnapshot({ docId, id: capture.id });
  assert.equal(JSON.parse(stored.stateJson).title, "Original");
  await h.stop();
});

test("a pending version copied to a new document id keeps its pictures", async () => {
  const sha = "a".repeat(64);
  let refused = false;
  const h = await harness({
    persist: async (refs) => refused ? refs : [],
    inlinePictures: (json, failed) => JSON.stringify({ ...JSON.parse(json), inlined: failed })
  });
  h.backend.persistent = true;
  h.owner.testControls().injectFault("io-always");
  const pictured = { ...document(), rows: [{ id: "r1", imageRef: { sha256: sha, width: 1, height: 1, mime: "image/png" } }] };
  const capture = h.owner.captureSnapshot("Pictured", pictured);
  assert.equal((await capture.done).stored, false);
  assert.deepEqual(await h.owner.copyHistory(docId, otherId), { ok: true, copied: 1 });
  refused = true;
  h.owner.testControls().injectFault(null);
  await h.owner.testControls().idle();
  for (const bucket of [docId, otherId]) {
    const stored = await h.owner.getHistorySnapshot({ docId: bucket, id: capture.id });
    assert.deepEqual(JSON.parse(stored.stateJson).inlined, [sha], bucket);
  }
  await h.stop();
});

test("protection holds survive nested release and prevent eviction until the last release", async () => {
  const h = await harness();
  const capture = h.owner.captureSnapshot("Protected", document());
  await capture.done;
  const query = { docId, id: capture.id };
  const releaseFirst = h.owner.protectHistorySnapshot(query);
  const releaseLast = h.owner.protectHistorySnapshot(query);
  const newest = h.owner.captureSnapshot("Newest", document("Newest"));
  await newest.done;
  await h.backend.evict(0);
  assert.equal((await h.backend.list(docId)).entries.length, 2);
  releaseFirst();
  releaseFirst();
  await h.backend.evict(0);
  assert.equal((await h.backend.list(docId)).entries.length, 2);
  releaseLast();
  await h.backend.evict(0);
  assert.deepEqual((await h.backend.list(docId)).entries.map((entry) => entry.id), [newest.id]);
  await h.stop();
});

test("reset waits for accepted writes with their armed backend failures before replacing storage", async () => {
  const h = await harness();
  h.owner.testControls().injectFault("io-always");
  const gate = deferred();
  const reached = deferred();
  const put = h.backend.put;
  h.backend.put = (...args) => { reached.release(); return gate.promise.then(() => put(...args)); };
  const capture = h.owner.captureSnapshot("Accepted before reset", document());
  await reached.promise;
  const resetting = h.owner.testControls().resetForTest();
  gate.release();
  assert.equal((await capture.done).stored, false);
  await resetting;
  await h.stop();
});


test("the default owner and storage have no test controls and preserve capture, copy and export", async () => {
  const h = await harness({ release: true });
  assert.equal("testControls" in h.owner, false);
  for (const name of ["controls", "reset", "prepareResetForTest"]) assert.equal(name in h.storage, false, name);
  const captured = h.owner.captureSnapshot("Keep", document());
  assert.equal((await captured.done).stored, true);
  assert.equal(JSON.parse((await h.owner.getHistorySnapshot({ docId, id: captured.id })).stateJson).title, "Original");
  assert.deepEqual(await h.owner.copyHistory(docId, otherId), { ok: true, copied: 1 });
  assert.equal((await h.owner.exportHistoryAll()).docs.length, 2);
  await h.stop();
  assert.equal(h.closed(), 1);
});

test("restarting the same owner resets its test clock and export capacity", async () => {
  const h = await harness();
  const controls = h.owner.testControls();
  controls.setNow(1);
  controls.setExportCap(0);
  const first = h.owner.captureSnapshot("First", document());
  assert.equal((await first.done).stored, true);
  assert.equal((await h.owner.getHistorySnapshot({ docId, id: first.id })).meta.atMs, 1);
  assert.equal((await h.owner.captureSnapshot("Second", document("Second")).done).stored, true);
  assert.equal((await h.owner.exportHistoryAll()).truncated, true);
  await h.stop();
  const stop = h.owner.startHistory(h.ports);
  assert.throws(() => controls.setNow(2), /not started yet/);
  const next = h.owner.captureSnapshot("Next", document("Next"));
  assert.equal((await next.done).stored, true);
  assert.equal((await h.owner.getHistorySnapshot({ docId, id: next.id })).meta.atMs, 1000);
  const bundle = await h.owner.exportHistoryAll();
  assert.equal(bundle.truncated, false);
  assert.equal(bundle.docs[0].snapshots.length, 3);
  await stop();
});

test("a missing desktop history port still throws during backend resolution", () => {
  for (const probe of [undefined, createHistoryBackendProbe()]) {
    const storage = createHistoryBackends({ now: () => 1000, holds: () => [], desktop: () => null, runningOnDesktop: () => true }, probe);
    assert.throws(() => storage.resolveHistoryBackend(), TypeError);
  }
});

test("a shared session takes no snapshot, copies and touches no history, and still lists and reads what was kept", async () => {
  const h = await harness();
  const kept = h.owner.captureSnapshot("Before", document());
  assert.equal((await kept.done).stored, true);
  const writes = [];
  for (const name of ["put", "copy", "touch"]) {
    const real = h.backend[name];
    h.backend[name] = (...args) => { writes.push(name); return real(...args); };
  }
  h.owner.historyDocumentChanged();
  await h.owner.testControls().idle();
  assert.deepEqual(writes, ["touch"]);
  writes.length = 0;
  h.share();
  const unnamed = { title: "Shared", rows: [] };
  assert.equal(h.owner.captureSnapshot("Shared", unnamed), null);
  assert.equal("docId" in unnamed, false);
  assert.deepEqual(await h.owner.copyHistory(docId, otherId), { ok: true, copied: 0 });
  h.owner.historyDocumentChanged();
  await h.owner.testControls().idle();
  assert.deepEqual(writes, []);
  assert.deepEqual((await h.owner.listDocHistory(docId)).entries.map((entry) => entry.id), [kept.id]);
  assert.deepEqual((await h.owner.listDocHistory(otherId)).entries, []);
  assert.equal(JSON.parse((await h.owner.getHistorySnapshot({ docId, id: kept.id })).stateJson).title, "Original");
  assert.deepEqual(h.messages, []);
  await h.stop();
});
