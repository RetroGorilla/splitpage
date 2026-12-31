import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test, type TestContext } from "node:test";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { createBrowserNativeLocalStore } from "../../../../src/adapters/collab/native/browser-local-store.ts";
import { journalConfirmed } from "../../../../src/adapters/collab/native/replica-journal.ts";
import { nativeStoreSession } from "../../../../src/adapters/collab/native/local-store.ts";
import type { NativeLocalStore } from "../../../../src/adapters/collab/native/local-store.ts";
import {
  NATIVE_PENDING_EDITS_SCHEMA_VERSION,
  decodeNativePendingEdits,
  encodeNativePendingEdits
} from "../../../../src/adapters/collab/native/pending-edits.ts";
import { applyNativePeerUpdate } from "../../../../src/adapters/collab/native/peer-update.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import { desktopFixture, desktopTestCipher, replicasAt } from "./desktop-local-store-fixture.ts";
import { eventResult, failNextIdbWrite, idbDone, idbResult } from "./indexeddb-fixture.ts";
import { DB_NAME, REPLICAS, STORE_OPTIONS, fixture, seedReplica, seedSession, stored, typeAt } from "./local-store-fixture.ts";

globalThis.IDBKeyRange = IDBKeyRange;

const JOURNAL_OPTIONS = { ...STORE_OPTIONS, noticeJournal: true as const };
const JOURNALS = "journals";

interface BackendHarness {
  readonly open: (name: string) => ReturnType<NativeLocalStore["open"]>;
  readonly delete: (name: string) => ReturnType<NativeLocalStore["delete"]>;
  readonly restart: () => NativeLocalStore;
  readonly failNextAppend: (reason?: "quota") => void;
  readonly writeRawJournal: (name: string, bytes: Uint8Array) => Promise<void>;
  readonly hasStoredJournal: (name: string) => Promise<boolean>;
}

async function createBackend(t: TestContext, kind: "browser" | "desktop"): Promise<BackendHarness> {
  if (kind === "browser") {
    const { factory, store } = fixture();
    return {
      open: name => store.open(name, JOURNAL_OPTIONS),
      delete: name => store.delete(name),
      restart: () => createBrowserNativeLocalStore({ indexedDB: factory, locks: navigator.locks }),
      failNextAppend: reason => failNextIdbWrite(t, "add", reason === "quota" ? "quota" : "abort"),
      async writeRawJournal(name, bytes) {
        const db = await idbResult(factory.open(DB_NAME));
        try {
          const tx = db.transaction(JOURNALS, "readwrite");
          tx.objectStore(JOURNALS).put(bytes, name);
          assert.equal(await idbDone(tx), "complete");
        } finally { db.close(); }
      },
      async hasStoredJournal(name) {
        const db = await idbResult(factory.open(DB_NAME));
        try {
          const value: unknown = await idbResult(db.transaction(JOURNALS).objectStore(JOURNALS).get(name));
          return value !== undefined;
        } finally { db.close(); }
      }
    };
  }
  const desktop = await desktopFixture(t, false);
  const cipher = desktopTestCipher(randomBytes(32));
  const root = replicasAt(desktop.directory, undefined, cipher);
  const win = root.window();
  return {
    open: name => desktop.store.open(name, JOURNAL_OPTIONS),
    delete: name => desktop.store.delete(name),
    restart: () => desktop.restart().store,
    failNextAppend: reason => desktop.failAppend(reason),
    async writeRawJournal(name, bytes) {
      const opened = await win.invoke(["open", name]);
      assert.equal(opened.kind, "opened");
      try {
        assert.deepEqual(await win.invoke(["write-journal", name, opened.lease, bytes]), { kind: "stored" });
      } finally {
        await win.invoke(["close", name, opened.lease]);
      }
    },
    async hasStoredJournal(name) {
      const opened = await win.invoke(["open", name]);
      assert.equal(opened.kind, "opened");
      try {
        const reply = await win.invoke(["read-journal", name, opened.lease]);
        return reply.kind === "journal" && reply.bytes !== null;
      } finally {
        await win.invoke(["close", name, opened.lease]);
      }
    }
  };
}

test("pending edits journal codec writes versioned bytes and rejects unsupported versions or corrupt payloads", () => {
  const sample = { through: 2, entries: [] } as const;
  const encoded = encodeNativePendingEdits(sample);
  const parsed = JSON.parse(new TextDecoder().decode(encoded)) as { version: number; data: unknown };
  assert.equal(parsed.version, NATIVE_PENDING_EDITS_SCHEMA_VERSION);
  assert.deepEqual(parsed.data, sample);
  assert.deepEqual(decodeNativePendingEdits(encoded), sample);

  const future = new TextEncoder().encode(JSON.stringify({ version: NATIVE_PENDING_EDITS_SCHEMA_VERSION + 1, data: sample }));
  assert.throws(() => decodeNativePendingEdits(future), { name: "VersionError" });

  for (const invalid of [
    new Uint8Array(0),
    new TextEncoder().encode("not json"),
    new TextEncoder().encode(JSON.stringify({ version: 0, data: sample })),
    new TextEncoder().encode(JSON.stringify({ version: 1, data: { through: -1, entries: [] } })),
    new TextEncoder().encode(JSON.stringify({ version: 1, data: { through: 0, entries: [{ id: 123, first: 1, last: 1, peer: false }] } })),
    new TextEncoder().encode(JSON.stringify({ version: 1, data: { through: 0, entries: [], orders: "bad" } })),
    new TextEncoder().encode(JSON.stringify({ version: 1, data: { through: 0, entries: [], checkpoint: { through: -1, beats: [] } } })),
    ...[{ start: 1, settled: {}, peer: true }, { start: null, settled: 1, peer: true }, { start: null, settled: {}, peer: 1 },
      { start: null, settled: {}, prefix: 1, peer: false }, { start: null, peer: true },
      { start: null, settled: { fields: 42 }, peer: true },
      { start: null, settled: {}, prefix: { fields: { status: { after: "shot" } } }, peer: true },
      { start: { id: "A", row: "A", narration: [null], visual: [], fields: {}, joined: null }, settled: {}, peer: true }].map(periods => new TextEncoder().encode(JSON.stringify({
      version: 1, data: { through: 1, entries: [{ id: "A", first: 1, last: 1, peer: false, before: null, after: null, landing: null, periods }] }
    })))
  ]) {
    assert.throws(() => decodeNativePendingEdits(invalid), TypeError);
  }
});

test("a journal entry edited again after a peer update decodes to what the session wrote", t => {
  const source = seedSession({ A: "abc", B: "def" });
  const session = openNativeSession({ kind: "state", state: source.encodeState() }, JOURNAL_OPTIONS);
  source.close();
  t.after(() => session.close());
  typeAt(session, 0, "x");
  const peer = openNativeSession({ kind: "state", state: session.encodeState() }, STORE_OPTIONS);
  t.after(() => peer.close());
  typeAt(peer, 0, "p", "B");
  assert.equal(applyNativePeerUpdate(session, peer.encodeState()), true);
  typeAt(session, 1, "y");
  const data = session.pendingEdits?.data();
  assert.ok(data);
  assert.ok(data.entries.some(entry => entry.periods?.peer === true));
  assert.deepEqual(decodeNativePendingEdits(encodeNativePendingEdits(data)), data);
});

for (const oldVersion of [1, 2] as const) {
  test(`browser store upgrades pre-journal v${oldVersion} database without losing replica data`, async () => {
    const factory = new IDBFactory();
    const name = `deployment/pre-journal-v${oldVersion}`;
    const source = seedSession({ A: "existing narration", B: "second beat" });
    const bytes = source.encodeState();
    source.close();

    const legacy = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(DB_NAME, oldVersion);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(REPLICAS, { keyPath: ["name", "generation"] });
        if (oldVersion >= 2) {
          request.result.createObjectStore("memberships");
          request.result.createObjectStore("invitations");
        }
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    try {
      const stores = oldVersion >= 2 ? [REPLICAS, "memberships", "invitations"] : [REPLICAS];
      const tx = legacy.transaction(stores, "readwrite");
      tx.objectStore(REPLICAS).add({ name, generation: 1, checkpoint: true, bytes });
      if (oldVersion >= 2) {
        tx.objectStore("memberships").put(true, name);
        tx.objectStore("invitations").put("legacy-token", name);
      }
      assert.equal(await idbDone(tx), "complete");
    } finally { legacy.close(); }

    const store = createBrowserNativeLocalStore({ indexedDB: factory, locks: navigator.locks });
    const opened = await store.open(name, JOURNAL_OPTIONS);
    assert.equal(opened.kind, "opened");
    assert.equal(opened.restored, true);
    assert.equal(opened.session.document().rows[0]?.audioText, "existing narration");
    assert.equal(opened.session.document().rows[1]?.audioText, "second beat");
    if (oldVersion >= 2) assert.deepEqual(await opened.membership?.record(), { token: "legacy-token", role: "guest" });
    assert.deepEqual(opened.session.pendingEdits?.data(), { through: 0, entries: [] });

    typeAt(opened.session, 0, "updated ", "B");
    assert.deepEqual(await opened.flush(), stored(2));
    const expectedJournal = opened.session.pendingEdits?.data();
    opened.session.close();
    await opened.closed;

    const reopened = await store.open(name, JOURNAL_OPTIONS);
    assert.equal(reopened.kind, "opened");
    try {
      assert.equal(reopened.session.document().rows[1]?.audioText, "updated second beat");
      assert.deepEqual(reopened.session.pendingEdits?.data(), expectedJournal);
    } finally { reopened.session.close(); await reopened.closed; }
  });
}

test("desktop store reads pre-journal v1 records without data loss and persists later journal updates", async t => {
  const { first, restart } = await desktopFixture(t);
  const name = "deployment/pre-journal-desktop";
  const source = seedSession({ A: "existing desktop", B: "second beat" });
  const initialBytes = source.encodeState();
  source.close();

  const leaseReply = await first.invoke(["open", name]);
  assert.equal(leaseReply.kind, "opened");
  assert.deepEqual(await first.invoke(["write", name, leaseReply.lease, 1, true, initialBytes]), { kind: "stored" });
  assert.deepEqual(await first.invoke(["close", name, leaseReply.lease]), { kind: "stored" });

  const opened = await restart().store.open(name, JOURNAL_OPTIONS);
  assert.equal(opened.kind, "opened");
  assert.equal(opened.restored, true);
  assert.equal(opened.session.document().rows[0]?.audioText, "existing desktop");
  assert.deepEqual(opened.session.pendingEdits?.data(), { through: 0, entries: [] });

  typeAt(opened.session, 0, "offline ", "B");
  assert.deepEqual(await opened.flush(), stored(2));
  const expectedJournal = opened.session.pendingEdits?.data();
  opened.session.close();
  await opened.closed;

  const reopened = await restart().store.open(name, JOURNAL_OPTIONS);
  assert.equal(reopened.kind, "opened");
  try {
    assert.equal(reopened.session.document().rows[1]?.audioText, "offline second beat");
    assert.deepEqual(reopened.session.pendingEdits?.data(), expectedJournal);
  } finally { reopened.session.close(); await reopened.closed; }
});

for (const kind of ["browser", "desktop"] as const) {
  test(`${kind}: journal survives restart, clearThrough, session replacement, and compaction, and deletes with copy`,
    { timeout: 30_000 }, async t => {
      const backend = await createBackend(t, kind);
      const name = `deployment/journal-${kind}`;
      const replica = await backend.open(name);
      assert.equal(replica.kind, "opened");
      seedReplica(replica, { A: "alpha", B: "beta" });
      const seededState = replica.session.encodeState();
      assert.deepEqual(await replica.flush(), stored(1));

      typeAt(replica.session, 0, "one ", "A");
      assert.deepEqual(await replica.flush(), stored(2));
      const afterEdit = replica.session.pendingEdits?.data();
      assert.equal(afterEdit?.through, 1);
      assert.deepEqual(afterEdit?.entries.map(entry => entry.id), ["A"]);
      replica.session.close();
      await replica.closed;

      const restarted = await backend.restart().open(name, JOURNAL_OPTIONS);
      assert.equal(restarted.kind, "opened");
      assert.deepEqual(restarted.session.pendingEdits?.data(), afterEdit);

      const original = restarted.session;
      const handover = eventResult<ReturnType<typeof restarted.reopen>>();
      original.subscribe(change => {
        if (change.kind === "closed" && change.reason === "failed") handover.resolve(restarted.reopen(original));
      });
      const fault = new Error("interrupted journal edit");
      original.ydoc.once("afterTransactionCleanup", () => { throw fault; });
      assert.throws(() => typeAt(original, 0, "two ", "B"), fault);
      const replaced = await handover.promise;
      const afterReplace = replaced.pendingEdits?.data();
      assert.equal(afterReplace?.through, 2);
      assert.deepEqual(afterReplace?.entries.map(entry => entry.id), ["A", "B"]);
      assert.equal(replaced.document().rows[1]?.audioText, "two beta");

      replaced.close();
      await restarted.closed;
      const postReplaceRestart = await backend.restart().open(name, JOURNAL_OPTIONS);
      assert.equal(postReplaceRestart.kind, "opened");
      assert.deepEqual(postReplaceRestart.session.pendingEdits?.data(), afterReplace);

      const point = postReplaceRestart.session.pendingEdits?.confirmationPoint();
      assert.equal(point, 2);
      postReplaceRestart.session.pendingEdits?.clearThrough(point);
      assert.deepEqual(postReplaceRestart.session.pendingEdits?.data(), { through: 2, entries: [] });
      assert.equal((await postReplaceRestart.flush()).kind, "stored");
      postReplaceRestart.session.close();
      await postReplaceRestart.closed;

      const afterClearRestart = await backend.restart().open(name, JOURNAL_OPTIONS);
      assert.equal(afterClearRestart.kind, "opened");
      assert.deepEqual(afterClearRestart.session.pendingEdits?.data(), { through: 2, entries: [] });

      typeAt(afterClearRestart.session, 0, "kept ", "A");
      assert.equal((await afterClearRestart.flush()).kind, "stored");
      const beforeCompact = afterClearRestart.session.pendingEdits?.data();
      const text = afterClearRestart.session.ydoc.getText("filler");
      for (let index = 0; index < 515; index++) text.insert(index, "x");
      assert.equal((await afterClearRestart.flush()).kind, "stored");
      const compactTrigger = afterClearRestart.session.pendingEdits;
      assert.ok(compactTrigger);
      await new Promise(resolve => setTimeout(resolve, 25));
      afterClearRestart.session.close();
      await afterClearRestart.closed;

      const afterCompactRestart = await backend.restart().open(name, JOURNAL_OPTIONS);
      assert.equal(afterCompactRestart.kind, "opened");
      assert.deepEqual(afterCompactRestart.session.pendingEdits?.data(), beforeCompact);

      const peer = openNativeSession({ kind: "state", state: seededState }, STORE_OPTIONS);
      t.after(() => peer.close());
      assert.equal(peer.commands.removeRows(["A"]).kind, "written");
      assert.equal(applyNativePeerUpdate(afterCompactRestart.session, peer.encodeState()), true);
      assert.equal((await afterCompactRestart.flush()).kind, "stored");
      const clashBeforeRestart = afterCompactRestart.session.offlineNotice("returning");
      assert.equal(clashBeforeRestart.length, 1);
      assert.equal(clashBeforeRestart[0]?.id, "A");
      assert.equal(clashBeforeRestart[0]?.possibleRemoval, false, "the beat stays with the words typed here");
      assert.equal(afterCompactRestart.session.document().rows.find(row => row.id === "A")?.audioText, "kept one ");
      afterCompactRestart.session.close();
      await afterCompactRestart.closed;

      const afterPeerRestart = await backend.restart().open(name, JOURNAL_OPTIONS);
      assert.equal(afterPeerRestart.kind, "opened");
      assert.deepEqual(afterPeerRestart.session.offlineNotice("returning"), clashBeforeRestart);
      afterPeerRestart.session.close();
      await afterPeerRestart.closed;

      assert.deepEqual(await backend.delete(name), { kind: "stored" });
      assert.equal(await backend.hasStoredJournal(name), false);
    });

  test(`${kind}: the copy remembers whether it holds a change the relay has not confirmed`, { timeout: 30_000 }, async t => {
    const backend = await createBackend(t, kind);
    const name = `deployment/unconfirmed-${kind}`;
    const open = async () => {
      const replica = await backend.restart().open(name, JOURNAL_OPTIONS);
      assert.equal(replica.kind, "opened");
      const store = nativeStoreSession(replica.session);
      assert.ok(store);
      return { replica, store, async close() { replica.session.close(); assert.equal((await replica.closed).kind, "stored"); } };
    };
    const confirmed = async () => {
      const stored = await backend.restart().journal(name);
      assert.equal(stored.kind, "journal");
      return journalConfirmed(stored.bytes);
    };
    const reopened = async () => {
      const again = await open(), unconfirmed = again.store.unconfirmed();
      if (kind === "browser") assert.deepEqual(await backend.restart().journal(name), { kind: "failed", reason: "locked" });
      await again.close();
      assert.equal(await confirmed(), unconfirmed === false, "a closed copy counts as sent only once the relay has said so");
      return unconfirmed;
    };

    const first = await open();
    seedReplica(first.replica, { A: "alpha" });
    const seeded = first.replica.session.encodeState();
    await first.close();
    assert.equal(await reopened(), undefined, "words from elsewhere are no change made here");

    const read = await open();
    const peer = openNativeSession({ kind: "state", state: seeded }, STORE_OPTIONS);
    t.after(() => peer.close());
    typeAt(peer, 0, "peer ");
    assert.equal(applyNativePeerUpdate(read.replica.session, peer.encodeState()), true);
    await read.close();
    assert.equal(await reopened(), undefined, "a co-writer's words are no change made here");

    for (const change of ["insert", "delete"] as const) {
      const edited = await open();
      const filler = edited.replica.session.ydoc.getText("outside the beats");
      if (change === "insert") filler.insert(0, "x"); else filler.delete(0, 1);
      assert.deepEqual([edited.store.unconfirmed(), edited.replica.session.pendingEdits?.hasPending()], [true, false]);
      await edited.close();
      assert.equal(await reopened(), true, change);
      const answered = await open();
      answered.store.noteConfirmed();
      await answered.close();
      assert.equal(await reopened(), false, change + ", confirmed");
    }

    const later = await open();
    later.store.noteConfirmed();
    typeAt(later.replica.session, 0, "typed ");
    later.store.noteConfirmed();
    typeAt(later.replica.session, 0, "more ");
    assert.equal((await later.replica.flush()).kind, "stored");
    await later.close();
    assert.equal(await reopened(), true, "typing goes on after the relay's answer");

    const sent = await open();
    sent.store.noteConfirmed();
    await sent.close();
    const checked = await backend.restart().journal(name);
    assert.equal(checked.kind, "journal");
    assert.equal(journalConfirmed(checked.bytes), true);
    const between = await open();
    between.replica.session.ydoc.getText("outside the beats").insert(0, "late");
    await between.close();
    assert.deepEqual(await backend.restart().delete(name, checked.bytes), { kind: "failed", reason: "locked" });
    assert.equal(await reopened(), true, "a change made after the check is still there");
    const now = await backend.restart().journal(name);
    assert.equal(now.kind, "journal");
    assert.deepEqual(await backend.restart().delete(name, now.bytes), { kind: "stored" });
    assert.deepEqual(await backend.restart().journal(name), { kind: "journal", bytes: null });
  });

  test(`${kind}: a copy stored without that answer opens as before, and an unreadable edit list keeps the answer`, async t => {
    const backend = await createBackend(t, kind);
    const name = `deployment/unanswered-${kind}`;
    const replica = await backend.open(name);
    assert.equal(replica.kind, "opened");
    seedReplica(replica, { A: "alpha" });
    typeAt(replica.session, 0, "typed ");
    assert.equal((await replica.flush()).kind, "stored");
    const data = replica.session.pendingEdits?.data();
    assert.ok(data);
    replica.session.close();
    await replica.closed;
    const read = async () => {
      const again = await backend.restart().open(name, JOURNAL_OPTIONS);
      assert.equal(again.kind, "opened");
      const found = [nativeStoreSession(again.session)?.unconfirmed(), again.session.pendingEdits?.hasPending(), again.session.document().rows[0]?.audioText];
      again.session.close();
      await again.closed;
      return found;
    };
    await backend.writeRawJournal(name, encodeNativePendingEdits(data));
    assert.deepEqual(await read(), [undefined, true, "typed alpha"]);
    await backend.writeRawJournal(name, new TextEncoder().encode(JSON.stringify({ version: 1, data: { through: -1, entries: [] }, unconfirmed: true })));
    assert.deepEqual(await read(), [true, false, "typed alpha"]);
    assert.deepEqual(decodeNativePendingEdits(encodeNativePendingEdits(data, 3, true)), data, "the version and the edits read as they did");
  });

  test(`${kind}: a failed append keeps the prior journal and replica in sync, and unsupported journal version refuses open`,
    async t => {
      const backend = await createBackend(t, kind);
      const name = `deployment/fault-${kind}`;
      const replica = await backend.open(name);
      assert.equal(replica.kind, "opened");
      seedReplica(replica, { A: "start" });
      assert.deepEqual(await replica.flush(), stored(1));
      typeAt(replica.session, 0, "first ", "A");
      assert.deepEqual(await replica.flush(), stored(2));
      const committedJournal = replica.session.pendingEdits?.data();

      backend.failNextAppend("quota");
      typeAt(replica.session, 0, "second ", "A");
      const failed = await replica.flush();
      assert.equal(failed.kind, "failed");
      assert.equal(failed.reason, "quota");
      assert.equal(failed.committed, 2);

      const reopenedStore = backend.restart();
      replica.session.close();
      const closed = await replica.closed;
      assert.equal(closed.kind, "stored");

      const afterRetry = await reopenedStore.open(name, JOURNAL_OPTIONS);
      assert.equal(afterRetry.kind, "opened");
      assert.equal(afterRetry.session.document().rows[0]?.audioText, "second first start");
      assert.notDeepEqual(afterRetry.session.pendingEdits?.data(), committedJournal);
      afterRetry.session.close();
      await afterRetry.closed;

      const futureBytes = new TextEncoder().encode(JSON.stringify({
        version: NATIVE_PENDING_EDITS_SCHEMA_VERSION + 1, data: { through: 0, entries: [] }
      }));
      await backend.writeRawJournal(name, futureBytes);
      const unsupported = await backend.restart().open(name, JOURNAL_OPTIONS);
      assert.equal(unsupported.kind, "failed");
      assert.equal(unsupported.reason, "version");

      await backend.writeRawJournal(name, new TextEncoder().encode("{not-valid"));
      const corrupt = await backend.restart().open(name, JOURNAL_OPTIONS);
      assert.equal(corrupt.kind, "opened");
      assert.equal(corrupt.session.document().rows[0]?.audioText, "second first start");
      assert.deepEqual(corrupt.session.pendingEdits?.data(), { through: 0, entries: [] });
      corrupt.session.close();
      await corrupt.closed;

      const wrongShape = new TextEncoder().encode(JSON.stringify({
        version: NATIVE_PENDING_EDITS_SCHEMA_VERSION,
        data: { through: 1, entries: [{ id: "A", first: 1, last: 1, peer: false, before: "bad", after: null, landing: null }] }
      }));
      await backend.writeRawJournal(name, wrongShape);
      const shaped = await backend.restart().open(name, JOURNAL_OPTIONS);
      assert.equal(shaped.kind, "opened");
      assert.deepEqual(shaped.session.pendingEdits?.data(), { through: 0, entries: [] });
      typeAt(shaped.session, 0, "clean ", "A");
      await shaped.flush();
      shaped.session.close();
      await shaped.closed;

      const recovered = await backend.restart().open(name, JOURNAL_OPTIONS);
      assert.equal(recovered.kind, "opened");
      assert.equal(recovered.session.pendingEdits?.data().entries.length, 1);
      recovered.session.close();
      await recovered.closed;
    });
}

test("desktop keeps updates log bounded across 600+ commands with a large stuck journal", { timeout: 30_000 }, async t => {
  const { stat } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { createHash } = await import("node:crypto");
  const desktop = await desktopFixture(t, false);
  const name = "deployment/bounded-600";
  const replica = await desktop.store.open(name, JOURNAL_OPTIONS);
  assert.equal(replica.kind, "opened");
  seedReplica(replica, { A: "x".repeat(60_000), B: "beta" });
  assert.deepEqual(await replica.flush(), stored(1));

  typeAt(replica.session, 0, "stuck ", "A");
  for (let i = 0; i < 605; i++) {
    typeAt(replica.session, 0, "a", "B");
  }
  const result = await replica.flush();
  assert.equal(result.kind, "stored");
  replica.session.close();
  await replica.closed;

  const folder = join(desktop.directory, "native-replicas", createHash("sha256").update(name).digest("hex"));
  const updatesStat = await stat(join(folder, "updates"));
  const journalStat = await stat(join(folder, "journal"));
  assert.equal(updatesStat.size < 256_000, true, `updates size ${updatesStat.size} should stay bounded`);
  assert.equal(journalStat.size > 100_000 && journalStat.size < 256_000, true, `journal size ${journalStat.size} should hold one copy`);
});

test("desktop writes one journal for a backlog and writes again when the pending edits change", async t => {
  const desktop = await desktopFixture(t, false);
  const name = "deployment/backlog-journal";
  const replica = await desktop.store.open(name, JOURNAL_OPTIONS);
  assert.equal(replica.kind, "opened");
  seedReplica(replica, { A: "alpha", B: "beta" });
  assert.deepEqual(await replica.flush(), stored(1));
  const journalWrites = () => desktop.phases.filter(phase => phase === "journal.new:rename").length;
  const storedEdits = async () => {
    const opened = await desktop.restart().store.open(name, JOURNAL_OPTIONS);
    assert.equal(opened.kind, "opened");
    const data = opened.session.pendingEdits?.data();
    opened.session.close();
    await opened.closed;
    return data;
  };

  const before = journalWrites();
  for (let i = 0; i < 20; i++) typeAt(replica.session, 0, "a", "B");
  assert.deepEqual(await replica.flush(), stored(21));
  assert.equal(journalWrites() - before, 2, "the first change is marked ahead of its entry");
  assert.deepEqual(await storedEdits(), replica.session.pendingEdits?.data());

  const filler = replica.session.ydoc.getText("outside the beats");
  filler.insert(0, "x");
  filler.delete(0, 1);
  filler.insert(0, "x");
  assert.deepEqual(await replica.flush(), stored(24));
  assert.equal(journalWrites() - before, 2, "further changes outside the beats write no journal");

  typeAt(replica.session, 0, "z", "A");
  assert.deepEqual(await replica.flush(), stored(25));
  assert.equal(journalWrites() - before, 3);
  assert.deepEqual(await storedEdits(), replica.session.pendingEdits?.data());

  desktop.intercept("journal.new:rename", async () => { throw Object.assign(new Error("injected journal failure"), { code: "EIO" }); });
  typeAt(replica.session, 0, "y", "A");
  typeAt(replica.session, 0, "x", "A");
  assert.equal((await replica.flush()).kind, "failed");
  assert.deepEqual(await replica.flush(), stored(27));
  assert.deepEqual(await storedEdits(), replica.session.pendingEdits?.data());
  replica.session.close();
  await replica.closed;
});

const diskFull = async () => { throw Object.assign(new Error("injected full disk"), { code: "ENOSPC" }); };
for (const [what, words, fail] of [
  ["the change is stored but its journal is not", "typed kept alpha", desktop => {
    desktop.intercept("append:sync", async perform => {
      await perform();
      desktop.intercept("journal.new:rename", diskFull);
    });
  }],
  ["the change is not stored", "kept alpha", desktop => { desktop.failAppend("quota"); }],
  ["only the mark ahead of the change fails", "typed kept alpha", desktop => { desktop.intercept("journal.new:rename", diskFull); }]
] satisfies [string, string, (desktop: Awaited<ReturnType<typeof desktopFixture>>) => void][]) {
  test(`desktop: a stop after a confirmation leaves no change marked as confirmed when ${what}`, async t => {
    const desktop = await desktopFixture(t, false);
    const name = "deployment/marked-ahead";
    const replica = await desktop.store.open(name, JOURNAL_OPTIONS);
    assert.equal(replica.kind, "opened");
    seedReplica(replica, { A: "alpha" });
    typeAt(replica.session, 0, "kept ");
    assert.equal((await replica.flush()).kind, "stored");
    const through = replica.session.pendingEdits?.through();
    nativeStoreSession(replica.session)?.noteConfirmed();
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.equal((await replica.flush()).kind, "stored");
    const afterStop = async () => {
      const again = await desktop.restart().store.open(name, JOURNAL_OPTIONS);
      assert.equal(again.kind, "opened");
      const found = { unconfirmed: nativeStoreSession(again.session)?.unconfirmed(), text: again.session.document().rows[0]?.audioText,
        through: again.session.pendingEdits?.through() };
      again.session.close();
      await again.closed;
      return found;
    };
    assert.deepEqual(await afterStop(), { unconfirmed: false, text: "kept alpha", through }, "setup: confirmed");

    fail(desktop);
    typeAt(replica.session, 0, "typed ");
    const lost = what.startsWith("only") ? "stored" : "failed";
    assert.equal((await replica.flush()).kind, lost);
    assert.deepEqual(await afterStop(), { unconfirmed: true, text: words, through: lost === "stored" ? replica.session.pendingEdits?.through() : through });

    assert.equal((await replica.flush()).kind, "stored");
    const writes = desktop.phases.filter(phase => phase.startsWith("journal.new")).length;
    const filler = replica.session.ydoc.getText("outside the beats");
    for (let index = 0; index < 5; index++) filler.insert(0, "x");
    assert.equal((await replica.flush()).kind, "stored");
    assert.equal(desktop.phases.filter(phase => phase.startsWith("journal.new")).length, writes, "later typing writes no mark");
    replica.session.close();
    await replica.closed;
    assert.equal((await afterStop()).unconfirmed, true);
  });
}

for (const kind of ["browser", "desktop"] as const) {
  test(`${kind}: oversized >16MB journal clears stale stored journal without blocking edit persistence`, { timeout: 30_000 }, async t => {
    const backend = await createBackend(t, kind);
    const name = `deployment/oversized-${kind}`;
    const replica = await backend.open(name);
    assert.equal(replica.kind, "opened");
    seedReplica(replica, { A: "a".repeat(8_500_000), B: "small" });
    assert.deepEqual(await replica.flush(), stored(1));

    typeAt(replica.session, 0, "stale ", "B");
    assert.deepEqual(await replica.flush(), stored(2));

    typeAt(replica.session, 0, "prefix ", "A");
    assert.deepEqual(await replica.flush(), stored(3));
    replica.session.close();
    await replica.closed;

    const reopened = await backend.restart().open(name, JOURNAL_OPTIONS);
    assert.equal(reopened.kind, "opened");
    assert.equal(reopened.session.document().rows[0]?.audioText?.startsWith("prefix "), true);
    assert.deepEqual(reopened.session.pendingEdits?.data().entries, []);
    reopened.session.close();
    await reopened.closed;
  });
}

test("desktop falls back to an empty journal when an oversized >16MB journal file is on disk", async t => {
  const { writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { createHash } = await import("node:crypto");
  const desktop = await desktopFixture(t, false);
  const name = "deployment/oversized-on-disk";
  const replica = await desktop.store.open(name, JOURNAL_OPTIONS);
  assert.equal(replica.kind, "opened");
  seedReplica(replica, { A: "kept" });
  assert.deepEqual(await replica.flush(), stored(1));
  replica.session.close();
  await replica.closed;

  const folder = join(desktop.directory, "native-replicas", createHash("sha256").update(name).digest("hex"));
  await writeFile(join(folder, "journal"), Buffer.alloc(16_000_001, 0x20));

  const reopened = await desktop.restart().store.open(name, JOURNAL_OPTIONS);
  assert.equal(reopened.kind, "opened");
  try {
    assert.equal(reopened.session.document().rows[0]?.audioText, "kept");
    assert.deepEqual(reopened.session.pendingEdits?.data(), { through: 0, entries: [] });
  } finally { reopened.session.close(); await reopened.closed; }
});
