import { test } from "node:test";
import assert from "node:assert/strict";
import { NOT_SAVED_COPY_PREFIX, createNotSavedCopies } from "../../../src/application/recovery/not-saved-copies.ts";
import type { NotSavedCopiesPorts, NotSavedCopyStorage } from "../../../src/application/recovery/not-saved-copies.ts";
import type { HistorySnapshotMeta, HistoryWriteResult } from "../../../src/application/recovery/history-ports.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import type { ValidatedDocument } from "../../../src/core/document/validated.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { fakeNotices } from "../../features/fakes.ts";

const DOC = "d" + "7".repeat(32);

function script(text: string, docId = DOC): ValidatedDocument {
  return migrateRows({ title: "Untitled Script", docId, rows: [{ id: "r1", visualText: "", audioText: text }] }, fakeMigration().ports);
}

const textOf = (doc: ValidatedDocument | undefined) => (doc?.rows[0] as { readonly audioText?: string } | undefined)?.audioText;

function sharedStorage() {
  const values = new Map<string, string>();
  const state = { refuseWrites: false, refuseReads: false };
  const storage: NotSavedCopyStorage = {
    get length() { return values.size; },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => { if (state.refuseReads) throw new Error("storage is blocked"); return values.get(key) ?? null; },
    setItem: (key, value) => { if (state.refuseWrites) throw new Error("QuotaExceededError"); values.set(key, value); },
    removeItem: (key) => { values.delete(key); }
  };
  return { storage, values, state };
}

type SharedStorage = ReturnType<typeof sharedStorage>;

function sharedHistory() {
  const versions = new Map<string, { label: string; json: string }>();
  const state = { result: { stored: true } as HistoryWriteResult, persistent: true, listed: true, readable: true, damaged: 0, hold: null as Promise<void> | null };
  return { versions, state };
}

type SharedHistory = ReturnType<typeof sharedHistory>;

function openWindow(shared: SharedStorage = sharedStorage(), history: SharedHistory = sharedHistory()) {
  const { notices, shown } = fakeNotices();
  const opened: { doc: ValidatedDocument; keep: string; notice: string }[] = [];
  const reported: unknown[] = [];
  const state = { open: (): boolean => true };
  const ports: NotSavedCopiesPorts = {
    history: {
      keep: (label, src) => {
        const id = "snap" + (history.versions.size + 1);
        const json = JSON.stringify(src);
        const docId = String((src as { readonly docId?: unknown }).docId);
        const done = Promise.resolve(history.state.hold).then(() => {
          if (history.state.result.stored) history.versions.set(docId + "/" + id, { label, json });
          return history.state.result;
        });
        return { id, docId, done };
      },
      getHistorySnapshot: (query) => {
        const found = history.state.readable ? history.versions.get(String(query.docId) + "/" + String(query.id)) : undefined;
        return Promise.resolve(found ? { stateJson: found.json } as Awaited<ReturnType<NotSavedCopiesPorts["history"]["getHistorySnapshot"]>> : null);
      },
      listDocHistory: (docId) => Promise.resolve({
        entries: [...history.versions.keys()].filter((key) => key.startsWith(String(docId) + "/"))
          .map((key) => ({ id: key.slice(key.indexOf("/") + 1) }) as HistorySnapshotMeta),
        damaged: history.state.damaged, older: [], olderExpiresAt: null, backend: "idb", persistent: history.state.persistent,
        usage: history.state.listed ? { totalBytes: 1 } : null, notice: null
      })
    },
    storage: () => shared.storage,
    notices,
    migrate: (raw) => migrateRows(raw, fakeMigration().ports),
    open: (doc, keep, notice) => {
      const ok = state.open();
      if (ok) opened.push({ doc, keep, notice });
      return ok;
    },
    now: () => 1000 + shared.values.size,
    report: (error) => { reported.push(error); }
  };
  const copies = createNotSavedCopies(ports);
  const live = () => shown.filter((item) => item.notice.isConnected);
  const press = async (label: string) => {
    const item = live().find((entry) => entry.label === label || entry.also?.label === label);
    if (!item) throw new Error("no notice offers " + label);
    item.notice.dismiss();
    if (item.label === label) item.action?.();
    else item.also?.run();
    await settle();
  };
  return { copies, shown, live, press, opened, reported, state, shared, history };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
}

function heldWrite(): { readonly held: Promise<void>; readonly release: () => void } {
  let release = (): void => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  return { held, release: () => { release(); } };
}

const OPEN = "Open as a new script";
const recordsIn = (shared: SharedStorage) => [...shared.values.keys()].filter((key) => key.startsWith(NOT_SAVED_COPY_PREFIX));

test("a refused text is stored under its own script's id, recorded, and offered with Open and Discard", async () => {
  const w = openWindow();
  await w.copies.keep(script("Refused text."), "pilot.md", "open");
  assert.deepEqual([...w.history.versions.entries()].map(([key, version]) => [key, version.label]), [[DOC + "/snap1", "Not saved to pilot.md"]]);
  assert.equal(recordsIn(w.shared).length, 1);
  assert.deepEqual(w.live().map((item) => [item.message, item.kind, item.label, item.also?.label, item.sticky]), [[
    "The previous script was not saved to pilot.md because that file is open now. Its text is kept as a script of its own.",
    "warn", OPEN, "Discard", true
  ]]);
});

test("the record waits for the stored version", async () => {
  const history = sharedHistory();
  const write = heldWrite();
  history.state.hold = write.held;
  const w = openWindow(sharedStorage(), history);
  const keeping = w.copies.keep(script("Refused text."), "pilot.md", "changed");
  await settle();
  assert.deepEqual([recordsIn(w.shared).length, w.shown.length], [0, 0], "nothing is recorded or claimed while the version is being stored");
  write.release();
  await keeping;
  assert.deepEqual([recordsIn(w.shared).length, w.shown.length], [1, 1]);
});

for (const [why, arrange] of [
  ["the version could not be stored", (w: ReturnType<typeof openWindow>) => { w.history.state.result = { stored: false, code: "quota" }; }],
  ["Version history only lasts as long as this window", (w: ReturnType<typeof openWindow>) => { w.history.state.persistent = false; }],
  ["the record could not be written", (w: ReturnType<typeof openWindow>) => { w.shared.state.refuseWrites = true; }]
] as const) {
  test("the notice does not claim the text is kept when " + why + ", and still opens it from memory", async () => {
    const w = openWindow();
    arrange(w);
    await w.copies.keep(script("Refused text."), "pilot.md", "open");
    assert.equal(recordsIn(w.shared).length, 0);
    const [notice] = w.live();
    assert.equal(notice?.message, "The previous script was not saved to pilot.md because that file is open now. " +
      "Its text could not be kept, so open it as a new script before closing this notice.");
    assert.equal(notice?.also, undefined, "there is no kept offer to discard");
    await w.press(OPEN);
    assert.equal(textOf(w.opened[0]?.doc), "Refused text.");
  });
}

test("a dismissed offer stays quiet until the next start, which offers it again", async () => {
  const w = openWindow();
  await w.copies.keep(script("Refused text."), "pilot.md", "open");
  w.live()[0]?.notice.dismiss();
  await settle();
  assert.equal(w.live().length, 0, "nothing comes back in the same window");
  assert.equal(recordsIn(w.shared).length, 1, "a dismissal keeps the record");

  const next = openWindow(w.shared, w.history);
  await next.copies.offerKept();
  assert.deepEqual(next.live().map((item) => [item.message, item.label, item.also?.label]), [[
    "A script that was not saved to pilot.md is still kept as a script of its own.", OPEN, "Discard"
  ]]);
  await next.press(OPEN);
  assert.equal(textOf(next.opened[0]?.doc), "Refused text.");
  assert.equal(next.opened[0]?.keep, "Before opening the script not saved to pilot.md");
  assert.equal(next.opened[0]?.notice, "The script that was not saved to pilot.md is open here as an unsaved copy — save it somewhere to keep it.");
  assert.equal(recordsIn(w.shared).length, 0, "an opened text is not offered again");

  const last = openWindow(w.shared, w.history);
  await last.copies.offerKept();
  assert.equal(last.shown.length, 0);
});

test("Discard forgets the offer and leaves the stored version alone", async () => {
  const w = openWindow();
  await w.copies.keep(script("Refused text."), "pilot.md", "open");
  await w.press("Discard");
  assert.equal(recordsIn(w.shared).length, 0);
  assert.equal(w.history.versions.size, 1, "the stored version stays");
  assert.equal(w.opened.length, 0);
  const next = openWindow(w.shared, w.history);
  await next.copies.offerKept();
  assert.equal(next.shown.length, 0);
});

test("several kept texts are each offered, oldest first, and opening one leaves the others", async () => {
  const w = openWindow();
  await w.copies.keep(script("First text."), "one.md", "open");
  await w.copies.keep(script("Second text.", "d" + "8".repeat(32)), "two.md", "changed");
  const next = openWindow(w.shared, w.history);
  await next.copies.offerKept();
  assert.deepEqual(next.live().map((item) => /to (\w+\.md)/.exec(item.message)?.[1]), ["one.md", "two.md"]);
  await next.press(OPEN);
  assert.deepEqual([textOf(next.opened[0]?.doc), next.live().length, recordsIn(w.shared).length], ["First text.", 1, 1]);
});

test("a text opened in one window closes the offer in another, which cannot open a second copy", async () => {
  const first = openWindow();
  await first.copies.keep(script("Refused text."), "pilot.md", "open");
  const second = openWindow(first.shared, first.history);
  await second.copies.offerKept();
  const stale = first.live()[0];
  await second.press(OPEN);
  assert.equal(second.opened.length, 1);

  stale?.action?.();
  await settle();
  assert.equal(first.opened.length, 0, "the other window does not open a second copy");
  assert.equal(first.shown.at(-1)?.message, "The script that was not saved to pilot.md was already opened or discarded in another window.");

  const third = openWindow(first.shared, first.history);
  await third.copies.keep(script("Another text."), "other.md", "open");
  const fourth = openWindow(first.shared, first.history);
  await fourth.copies.offerKept();
  await fourth.press("Discard");
  third.copies.recordsChanged();
  assert.equal(third.live().length, 0, "the storage event takes the stale offer down");
});

test("a records change leaves offers alone whose record is still there or cannot be read", async () => {
  const w = openWindow();
  await w.copies.keep(script("Refused text."), "pilot.md", "open");
  w.copies.recordsChanged();
  assert.equal(w.live().length, 1);
  w.shared.state.refuseReads = true;
  w.copies.recordsChanged();
  assert.equal(w.live().length, 1);
  await w.press(OPEN);
  assert.equal(w.opened.length, 1, "blocked storage does not stop the text in memory from opening");
});

test("a pruned or unreadable version is reported once and its record dropped", async () => {
  for (const spoil of [
    (history: SharedHistory) => { history.versions.clear(); },
    (history: SharedHistory) => { for (const version of history.versions.values()) version.json = "{broken"; }
  ]) {
    const w = openWindow();
    await w.copies.keep(script("Refused text."), "pilot.md", "open");
    spoil(w.history);
    const next = openWindow(w.shared, w.history);
    await next.copies.offerKept();
    assert.deepEqual(next.shown.map((item) => [item.message, item.label]), [["The script that was not saved to pilot.md is no longer in Version history, so it cannot be opened.", undefined]]);
    assert.equal(recordsIn(w.shared).length, 0);
    const last = openWindow(w.shared, w.history);
    await last.copies.offerKept();
    assert.equal(last.shown.length, 0, "it is said once");
  }
});

test("a version pruned between the offer and the click is reported and dropped, and nothing opens", async () => {
  const w = openWindow();
  await w.copies.keep(script("Refused text."), "pilot.md", "open");
  const next = openWindow(w.shared, w.history);
  await next.copies.offerKept();
  w.history.versions.clear();
  await next.press(OPEN);
  assert.equal(next.opened.length, 0);
  assert.match(next.shown.at(-1)?.message ?? "", /no longer in Version history/);
  assert.equal(recordsIn(w.shared).length, 0);
});

for (const [why, arrange] of [
  ["only lasts as long as this window", (history: SharedHistory) => { history.state.persistent = false; }],
  ["cannot be listed", (history: SharedHistory) => { history.state.listed = false; }]
] as const) {
  test("a start where Version history " + why + " keeps the record for a later start", async () => {
    const w = openWindow();
    await w.copies.keep(script("Refused text."), "pilot.md", "open");
    const versions = new Map(w.history.versions);
    w.history.versions.clear();
    arrange(w.history);
    const next = openWindow(w.shared, w.history);
    await next.copies.offerKept();
    assert.equal(next.shown.length, 0);
    assert.equal(recordsIn(w.shared).length, 1);
    for (const [key, version] of versions) w.history.versions.set(key, version);
    const later = openWindow(w.shared, w.history);
    await later.copies.offerKept();
    assert.equal(later.live().length, 1);
  });
}

for (const [why, fail] of [
  ["cannot be read right now", (history: SharedHistory) => { history.state.readable = false; return () => { history.state.readable = true; }; }],
  ["may be among the damaged ones", (history: SharedHistory) => {
    const versions = new Map(history.versions);
    history.versions.clear();
    history.state.damaged = 1;
    return () => { history.state.damaged = 0; for (const [key, version] of versions) history.versions.set(key, version); };
  }]
] as const) {
  test("a stored version that " + why + " keeps its record at a start and on a click", async () => {
    const w = openWindow();
    await w.copies.keep(script("Refused text."), "pilot.md", "open");
    const restore = fail(w.history);
    const next = openWindow(w.shared, w.history);
    await next.copies.offerKept();
    assert.deepEqual([next.shown.length, recordsIn(w.shared).length], [0, 1], "a failed read is not reported as a lost text");
    restore();

    const later = openWindow(w.shared, w.history);
    await later.copies.offerKept();
    const restoreAgain = fail(w.history);
    await later.press(OPEN);
    assert.equal(later.opened.length, 0);
    assert.match(later.shown.at(-1)?.message ?? "", /not available right now.*offered again at the next start/);
    assert.equal(recordsIn(w.shared).length, 1);
    restoreAgain();

    const last = openWindow(w.shared, w.history);
    await last.copies.offerKept();
    await last.press(OPEN);
    assert.equal(textOf(last.opened[0]?.doc), "Refused text.");
  });
}

test("a refused or failed open offers the notice again and keeps the record", async () => {
  const w = openWindow();
  await w.copies.keep(script("Refused text."), "pilot.md", "open");
  w.state.open = () => false;
  await w.press(OPEN);
  assert.equal(w.live().filter((item) => item.label === OPEN).length, 1, "the refused open is offered again");
  assert.equal(recordsIn(w.shared).length, 1);

  const failure = new Error("the document could not be opened");
  w.state.open = () => { throw failure; };
  await w.press(OPEN);
  assert.deepEqual(w.reported, [failure]);
  assert.ok(w.shown.some((item) => item.message === "Could not open the script that was not saved to pilot.md."));
  assert.equal(w.live().filter((item) => item.label === OPEN).length, 1, "the failed open is offered again");

  w.state.open = () => true;
  await w.press(OPEN);
  assert.equal(textOf(w.opened[0]?.doc), "Refused text.");
  assert.equal(recordsIn(w.shared).length, 0);
});

test("unrelated and malformed entries in storage are ignored", async () => {
  const shared = sharedStorage();
  shared.values.set("splitpage-theme", "dark");
  shared.values.set(NOT_SAVED_COPY_PREFIX + "broken", "{");
  shared.values.set(NOT_SAVED_COPY_PREFIX + "empty", "{}");
  const w = openWindow(shared);
  await w.copies.offerKept();
  assert.equal(w.shown.length, 0);
  assert.equal(shared.values.get("splitpage-theme"), "dark");
});

test("a stopped owner shows nothing, and a text refused just before still gets its record", async () => {
  const history = sharedHistory();
  const write = heldWrite();
  history.state.hold = write.held;
  const w = openWindow(sharedStorage(), history);
  const keeping = w.copies.keep(script("Refused text."), "pilot.md", "open");
  w.copies.dispose();
  write.release();
  await keeping;
  assert.equal(w.shown.length, 0);
  assert.equal(recordsIn(w.shared).length, 1, "the next start can still offer it");
});
