import { test } from "node:test";
import assert from "node:assert/strict";
import { createNotSavedCopies } from "../../../src/application/recovery/not-saved-copies.ts";
import type { NotSavedCopiesPorts } from "../../../src/application/recovery/not-saved-copies.ts";
import { NOT_SAVED_COPY_PREFIX } from "../../../src/application/recovery/not-saved-records.ts";
import type { NotSavedCopyStorage } from "../../../src/application/recovery/not-saved-records.ts";
import type { LeftFile } from "../../../src/application/recovery/unstored-words.ts";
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
  const state = { made: 0, result: { stored: true } as HistoryWriteResult, persistent: true, listed: true, readable: true, gone: false, damaged: 0, hold: null as Promise<void> | null, fail: null as Error | null };
  return { versions, state };
}

type SharedHistory = ReturnType<typeof sharedHistory>;

function openWindow(shared: SharedStorage = sharedStorage(), history: SharedHistory = sharedHistory(), claimed?: Map<string, symbol>) {
  const { notices, shown } = fakeNotices();
  const opened: { doc: ValidatedDocument; keep: string; notice: string }[] = [];
  const reported: unknown[] = [];
  const me = Symbol("window");
  const state: { open: () => boolean; openId: string | null; neverSaved: boolean; unsaved: boolean; base: ValidatedDocument | null; onlyHere: boolean; changes: number; epoch: number; file: LeftFile | null } = {
    open: () => true, openId: null, neverSaved: true, unsaved: true, base: null, onlyHere: false, changes: 1, epoch: 1, file: null
  };
  const ports: NotSavedCopiesPorts = {
    history: {
      keep: (label, src) => {
        if (history.state.fail) throw history.state.fail;
        const id = "snap" + ++history.state.made;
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
      listDocHistory: (docId) => history.state.gone ? Promise.reject(new Error("The version history is not started yet")) : Promise.resolve({
        entries: [...history.versions.keys()].filter((key) => key.startsWith(String(docId) + "/"))
          .map((key) => ({ id: key.slice(key.indexOf("/") + 1), status: "stored" }) as HistorySnapshotMeta),
        damaged: history.state.damaged, older: [], olderExpiresAt: null, backend: "idb", persistent: history.state.persistent,
        usage: history.state.listed ? { totalBytes: 1 } : null, notice: null
      })
    },
    storage: () => shared.storage,
    notices,
    script: { openId: () => state.openId, neverSaved: () => state.neverSaved, unsaved: () => state.unsaved, base: () => state.base, onlyHere: () => state.onlyHere, changes: () => state.changes, epoch: () => state.epoch, file: () => state.file },
    claims: {
      take: (key) => {
        if (!claimed) return Promise.resolve(true);
        if (!claimed.has(key)) claimed.set(key, me);
        return Promise.resolve(claimed.get(key) === me);
      },
      drop: (key) => { if (claimed?.get(key) === me) claimed.delete(key); }
    },
    migrate: (raw) => migrateRows(raw, fakeMigration().ports),
    open: (doc, keep, notice) => {
      const ok = state.open();
      if (ok) opened.push({ doc, keep, notice });
      return ok;
    },
    now: () => 1000 + shared.values.size,
    report: (error) => { reported.push(error); }
  };
  const owner = createNotSavedCopies(ports);
  const copies = {
    ...owner,
    keep: (doc: ValidatedDocument, fileName: string | undefined, why: Parameters<typeof owner.keep>[2], epoch = state.epoch) => owner.keep(doc, fileName, why, epoch),
    saved: (docId: string, changes: number, epoch = state.epoch) => { owner.saved(docId, changes, epoch); }
  };
  const live = () => shown.filter((item) => item.notice.isConnected);
  const press = async (label: string) => {
    const item = live().find((entry) => entry.label === label || entry.also?.label === label);
    if (!item) throw new Error("no notice offers " + label);
    item.notice.dismiss();
    if (item.label === label) item.action?.();
    else item.also?.run();
    await settle();
  };
  const close = () => {
    copies.dispose();
    for (const [key, owner] of [...(claimed ?? [])]) if (owner === me) claimed?.delete(key);
  };
  return { copies, keep: ports.history.keep, shown, live, press, close, opened, reported, state, shared, history };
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

test("a text left just before the app stops is not reported as a fault when Version history has stopped too", async () => {
  for (const stops of [false, true]) {
    const history = sharedHistory();
    const write = heldWrite();
    history.state.hold = write.held;
    const w = openWindow(sharedStorage(), history);
    const kept = w.copies.leaving(script("Left text."), { ticket: w.keep("Before", script("Left text.")), carried: null });
    history.state.gone = true;
    if (stops) w.close();
    write.release();
    assert.equal(await kept, false);
    await settle();
    assert.equal(w.reported.length > 0, !stops);
  }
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
    "“Refused text.” was not saved to pilot.md and is still kept as a script of its own.", OPEN, "Discard"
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

test("texts not saved to the same file are told apart at the next start", async () => {
  const w = openWindow();
  await w.copies.keep(script("First text."), "pilot.md", "open");
  await w.copies.keep({ ...script("Second text.", "d" + "8".repeat(32)), title: "Pilot" }, "pilot.md", "changed");
  const next = openWindow(w.shared, w.history);
  await next.copies.offerKept();
  assert.deepEqual(messages(next), ["First text.", "Pilot"].map((name) => "“" + name + "” was not saved to pilot.md and is still kept as a script of its own."));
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

const never = (words: string) => "“" + words + "” was never saved to a file.";
const KEPT = " Its text is kept as a script of its own.";
const LOST = " Its text could not be kept, so open it as a new script before closing this notice.";
const idOf = (digit: string) => "d" + digit.repeat(32);
const messages = (w: ReturnType<typeof openWindow>) => w.live().map((item) => item.message);
const alone = { ticket: null, carried: null };

function carriedTo(w: ReturnType<typeof openWindow>, doc: ValidatedDocument, docId: string) {
  const keep = (as: string) => w.keep("Before starting a new script", { ...doc, docId: as });
  return { ticket: keep(doc.docId), carried: { docId, ticket: keep(docId) } };
}

test("a never-saved text that was replaced is stored under its own id, recorded and offered at once", async () => {
  const w = openWindow();
  w.copies.leaving(script("Alpha words."), alone);
  await settle();
  assert.deepEqual([...w.history.versions.entries()].map(([key, version]) => [key, version.label]), [[DOC + "/snap1", "Before opening another script"]]);
  assert.equal(recordsIn(w.shared).length, 1);
  assert.deepEqual(w.live().map((item) => [item.message, item.kind, item.label, item.also?.label, item.sticky]), [[never("Alpha words.") + KEPT, "warn", OPEN, "Discard", true]]);
  await w.press(OPEN);
  assert.deepEqual(w.opened.map((item) => [textOf(item.doc), item.keep, item.notice]), [["Alpha words.", "Before opening the script that was never saved",
    "The script that was never saved to a file is open here as an unsaved copy — save it somewhere to keep it."]]);
  assert.equal(recordsIn(w.shared).length, 0);
});

test("a script with a file, a blank one and an unchanged one are not kept; one with no base is", async () => {
  for (const [offers, arrange] of [
    [0, (w: ReturnType<typeof openWindow>) => { w.state.neverSaved = false; return script("Words."); }],
    [0, () => script("")],
    [0, (w: ReturnType<typeof openWindow>) => { w.state.base = script("Words."); return script("Words."); }],
    [1, (w: ReturnType<typeof openWindow>) => { w.state.base = script("Words"); return script("Words."); }],
    [1, () => script("Words.")]
  ] as const) {
    const w = openWindow();
    w.copies.leaving(arrange(w), alone);
    await settle();
    assert.deepEqual([w.live().length, recordsIn(w.shared).length, w.history.versions.size], [offers, offers, offers]);
  }
});

test("a text the next script carries stays quiet until that script is replaced too, even by a blank one or while it is still being stored", async () => {
  for (const held of [false, true]) {
    const history = sharedHistory();
    const write = heldWrite();
    if (held) history.state.hold = write.held;
    const w = openWindow(sharedStorage(), history);
    const doc = script("Alpha words.");
    w.copies.leaving(doc, carriedTo(w, doc, idOf("8")));
    await settle();
    assert.deepEqual([messages(w), recordsIn(w.shared).length], [[], held ? 0 : 1]);
    w.copies.leaving(script("", idOf("8")), alone);
    write.release();
    await settle();
    assert.deepEqual([messages(w), recordsIn(w.shared).length], [[never("Alpha words.") + KEPT], 1]);
    w.copies.leaving(script("", idOf("9")), alone);
    await settle();
    assert.equal(w.shown.length, 1, "it is said once");
  }
});

test("scripts replaced one right after the other are each kept, and named by title or first words", async () => {
  const w = openWindow();
  w.copies.leaving(script("Tom and Jerry went out for a very long walk along the river that day."), alone);
  w.copies.leaving({ ...script("Beta.", idOf("8")), title: "Pilot" }, alone);
  w.copies.leaving(script("", idOf("9")), alone);
  await settle();
  assert.deepEqual(messages(w), [never("Tom and Jerry went out for a very long w…") + KEPT, never("Pilot") + KEPT]);
  assert.equal(recordsIn(w.shared).length, 2);
});

test("a text offered at once and one offered later never read the same, and both stay true after more replacements", async () => {
  const w = openWindow();
  w.copies.leaving(script("The good draft."), alone);
  await settle();
  assert.deepEqual(messages(w), [never("The good draft.") + KEPT]);
  w.state.neverSaved = false;
  w.copies.leaving(script("On disk.", idOf("8")), alone);
  w.state.neverSaved = true;
  w.copies.leaving(script("Junk.", idOf("9")), alone);
  await settle();
  assert.deepEqual(messages(w), [never("The good draft.") + KEPT, never("Junk.") + KEPT]);
});

for (const [why, arrange] of [
  ["the version could not be stored", (w: ReturnType<typeof openWindow>) => { w.history.state.result = { stored: false, code: "quota" }; }],
  ["Version history only lasts as long as this window", (w: ReturnType<typeof openWindow>) => { w.history.state.persistent = false; }],
  ["the record could not be written", (w: ReturnType<typeof openWindow>) => { w.shared.state.refuseWrites = true; }]
] as const) {
  test("a replaced text is said not to be kept at once when " + why + ", also when the next script carries it", async () => {
    const w = openWindow();
    arrange(w);
    const doc = script("Alpha words.");
    w.copies.leaving(doc, carriedTo(w, doc, idOf("8")));
    await settle();
    assert.deepEqual([messages(w), recordsIn(w.shared).length], [[never("Alpha words.") + LOST], 0]);
    await w.press(OPEN);
    assert.equal(textOf(w.opened[0]?.doc), "Alpha words.");
  });
}

for (const [why, records, arrange] of [
  ["neither copy could be stored", 0, (w: ReturnType<typeof openWindow>) => { w.history.state.result = { stored: false, code: "quota" }; return carriedTo(w, script("Alpha words."), idOf("8")); }],
  ["Version history only lasts as long as this window", 0, (w: ReturnType<typeof openWindow>) => { w.history.state.persistent = false; return carriedTo(w, script("Alpha words."), idOf("8")); }],
  ["only the carried copy was refused", 1, (w: ReturnType<typeof openWindow>) => ({ ...carriedTo(w, script("Alpha words."), idOf("8")), carried: { docId: idOf("8"), ticket: null } })]
] as const) {
  test("saving the next script does not settle a text its file does not hold, when " + why, async () => {
    for (const early of [false, true]) {
      const w = openWindow();
      w.copies.leaving(script("Alpha words."), arrange(w));
      if (!early) await settle();
      w.copies.saved(idOf("8"), 5);
      await settle();
      assert.deepEqual([messages(w), recordsIn(w.shared).length], [[never("Alpha words.") + (records ? KEPT : LOST)], records]);
      await w.press(OPEN);
      assert.equal(textOf(w.opened[0]?.doc), "Alpha words.");
    }
  });
}

test("a text whose copy in the next script's history failed is offered at once", async () => {
  const w = openWindow();
  const doc = script("Alpha words.");
  w.copies.leaving(doc, { ...carriedTo(w, doc, idOf("8")), carried: { docId: idOf("8"), ticket: null } });
  await settle();
  assert.deepEqual(messages(w), [never("Alpha words.") + KEPT]);
});

test("a history that throws is reported, and the text is still offered from memory", async () => {
  const w = openWindow();
  const failure = new Error("no room");
  w.history.state.fail = failure;
  w.copies.leaving(script("Alpha words."), alone);
  await settle();
  assert.deepEqual([w.reported, messages(w)], [[failure], [never("Alpha words.") + LOST]]);
});

test("the later text of one script takes the place of its earlier one", async () => {
  const w = openWindow();
  w.copies.leaving(script("Alpha."), alone);
  await settle();
  w.copies.leaving(script("Alpha, longer."), alone);
  await settle();
  assert.deepEqual([w.live().length, recordsIn(w.shared).length], [1, 1]);
  await w.press(OPEN);
  assert.equal(textOf(w.opened[0]?.doc), "Alpha, longer.");
});

test("a refused Save of a script already kept as it was replaced names the file, and opens the later text", async () => {
  for (const settled of [true, false]) {
    const w = openWindow();
    w.copies.leaving(script("Captured, and more."), alone);
    if (settled) await settle();
    await w.copies.keep(script("Captured."), "pilot.md", "open");
    await settle();
    assert.deepEqual(messages(w), ["The previous script was not saved to pilot.md because that file is open now." + KEPT]);
    assert.equal(recordsIn(w.shared).length, 1);
    const next = openWindow(w.shared, w.history);
    await next.copies.offerKept();
    assert.deepEqual(messages(next), ["“Captured, and more.” was not saved to pilot.md and is still kept as a script of its own."]);
    await w.press(OPEN);
    assert.equal(textOf(w.opened[0]?.doc), "Captured, and more.");
    assert.equal(recordsIn(w.shared).length, 0);
  }
});

test("a refused Save after an Open that failed still leaves one notice for that text", async () => {
  const w = openWindow();
  w.copies.leaving(script("Captured, and more."), alone);
  await settle();
  w.state.open = () => false;
  await w.press(OPEN);
  assert.deepEqual(messages(w), [never("Captured, and more.") + KEPT], "setup: the failed open offers it again");
  await w.copies.keep(script("Captured."), "pilot.md", "open");
  await settle();
  assert.deepEqual(messages(w), ["The previous script was not saved to pilot.md because that file is open now." + KEPT]);
  assert.equal(recordsIn(w.shared).length, 1);
});

for (const [what, fileName, why, message] of [
  ["a Save whose write failed", "pilot.md", { failed: "disk full" }, "The previous script could not be saved to pilot.md — disk full."],
  ["a Save that failed before a file was chosen", undefined, { failed: "disk full" }, "“Captured, and more.” could not be saved — disk full."],
  ["a download that was cancelled", undefined, "not-downloaded", "“Captured, and more.” was replaced before it could be downloaded."]
] as const) {
  test(what + " offers the text once, also when the next script carries it, and a start still names it", async () => {
    for (const settled of [true, false]) {
      const w = openWindow();
      const doc = script("Captured, and more.");
      w.copies.leaving(doc, carriedTo(w, doc, idOf("8")));
      if (settled) await settle();
      await w.copies.keep(script("Captured."), fileName, why);
      await settle();
      assert.deepEqual(messages(w), [message + KEPT]);
      assert.equal(recordsIn(w.shared).length, 1);
      const next = openWindow(w.shared, w.history);
      await next.copies.offerKept();
      assert.deepEqual(messages(next), ["“Captured, and more.” was " + (fileName ? "not saved to pilot.md" : "never saved to a file") + " and is still kept as a script of its own."]);
      await w.press(OPEN);
      assert.equal(textOf(w.opened[0]?.doc), "Captured, and more.");
      assert.equal(recordsIn(w.shared).length, 0);
    }
    const alone = openWindow();
    await alone.copies.keep(script("Captured, and more."), fileName, why);
    assert.deepEqual(messages(alone), [message + KEPT], "and when nothing was kept as it was replaced");
  });
}

const press = (label: string) => (w: ReturnType<typeof openWindow>) => w.press(label);
for (const [what, settleText] of [
  ["opened", press(OPEN)],
  ["discarded", press("Discard")],
  ["opened from memory because it could not be stored", async (w: ReturnType<typeof openWindow>) => { w.shared.values.clear(); await w.press(OPEN); }],
  ["discarded in another window", async (w: ReturnType<typeof openWindow>) => {
    const second = openWindow(w.shared, w.history);
    await second.copies.offerKept();
    await second.press("Discard");
    w.copies.recordsChanged();
  }],
  ["saved in the script that carries it", (w: ReturnType<typeof openWindow>) => { w.copies.saved(idOf("8"), 5); return settle(); }]
] as const) {
  test("a first Save that ends badly after its text was " + what + " says so and does not offer it again", async () => {
    for (const [fileName, why, message] of [
      ["pilot.md", { failed: "disk full" }, "“Captured, and more.” could not be saved to pilot.md — disk full."],
      ["pilot.md", "open", "“Captured, and more.” was not saved to pilot.md because that file is open now."],
      [undefined, "not-downloaded", "“Captured, and more.” was replaced before it could be downloaded."]
    ] as const) {
      const w = openWindow();
      const inMemory = what.includes("memory");
      w.shared.state.refuseWrites = inMemory;
      const doc = script("Captured, and more.");
      w.copies.leaving(doc, carriedTo(w, doc, idOf("8")));
      await settle();
      if (!what.includes("carries")) w.copies.leaving(script("", idOf("8")), alone);
      await settleText(w);
      const versions = w.history.versions.size;
      w.shared.state.refuseWrites = false;
      await w.copies.keep(script("Captured, and more."), fileName, why);
      await settle();
      assert.deepEqual(w.live().map((item) => [item.message, item.kind, item.label, item.sticky]), [[message, "warn", undefined, undefined]]);
      assert.deepEqual([recordsIn(w.shared).length, w.history.versions.size], [0, versions]);
    }
  });
}

test("a script that came back after its text was opened is offered again when a later Save of it is refused", async () => {
  const w = openWindow();
  w.copies.leaving(script("Earlier."), alone);
  await settle();
  await w.press(OPEN);
  w.state.neverSaved = false;
  w.copies.leaving(script("Refused."), alone);
  await w.copies.keep(script("Refused."), "pilot.md", "open");
  assert.deepEqual(messages(w), ["The previous script was not saved to pilot.md because that file is open now." + KEPT]);
});

test("a refused Save of a script that came back and left again as it was does not take over its earlier offer", async () => {
  const w = openWindow();
  w.copies.leaving(script("Earlier."), alone);
  await settle();
  w.state.neverSaved = false;
  w.copies.leaving(script("Refused."), alone);
  await w.copies.keep(script("Refused."), "pilot.md", "open");
  await settle();
  assert.deepEqual(messages(w), [never("Earlier.") + KEPT, "The previous script was not saved to pilot.md because that file is open now." + KEPT]);
  await w.press(OPEN);
  assert.deepEqual(w.opened.map((item) => textOf(item.doc)), ["Earlier."]);
  await w.press(OPEN);
  assert.deepEqual(w.opened.map((item) => textOf(item.doc)), ["Earlier.", "Refused."]);
});

test("a save takes away the text it wrote, and a text the saved script carries, also while they are being stored", async () => {
  for (const held of [false, true]) {
    for (const [left, save] of [
      [0, (w: ReturnType<typeof openWindow>) => { w.copies.saved(DOC, 1); }],
      [1, (w: ReturnType<typeof openWindow>) => { w.copies.saved(DOC, 0); }],
      [1, (w: ReturnType<typeof openWindow>) => { w.copies.saved(idOf("9"), 1); }],
      [0, (w: ReturnType<typeof openWindow>) => { w.copies.saved(idOf("8"), 5); }]
    ] as const) {
      const history = sharedHistory();
      const write = heldWrite();
      if (held) history.state.hold = write.held;
      const w = openWindow(sharedStorage(), history);
      const doc = script("Alpha words.");
      w.copies.leaving(doc, carriedTo(w, doc, idOf("8")));
      await settle();
      save(w);
      write.release();
      await settle();
      w.copies.leaving(script("", idOf("8")), alone);
      await settle();
      assert.deepEqual([w.live().length, recordsIn(w.shared).length], [left, left]);
    }
  }
});

test("a save closes a notice that is already open", async () => {
  const w = openWindow();
  w.copies.leaving(script("Alpha words."), alone);
  await settle();
  w.copies.saved(DOC, 1);
  assert.deepEqual([w.live().length, recordsIn(w.shared).length], [0, 0]);
});

const STILL = "“Alpha words.” was never saved to a file and is still kept as a script of its own.";

test("a start leaves a text to the window that can offer it while that window lives, also after a restart", async () => {
  const claimed = new Map<string, symbol>();
  const w = openWindow(sharedStorage(), sharedHistory(), claimed);
  const doc = script("Alpha words.");
  w.copies.leaving(doc, carriedTo(w, doc, idOf("8")));
  await settle();
  const start = () => openWindow(w.shared, w.history, claimed);
  const beside = start();
  await beside.copies.offerKept();
  assert.deepEqual([messages(beside), recordsIn(w.shared).length], [[], 1]);

  w.close();
  const [first, second] = [start(), start()];
  await Promise.all([first.copies.offerKept(), second.copies.offerKept()]);
  assert.deepEqual([messages(first), messages(second)], [[STILL], []], "two windows that start together do not both offer it");
  const third = start();
  await third.copies.offerKept();
  assert.deepEqual(messages(third), [], "nor does one that starts while the offer is on screen elsewhere");

  first.close();
  const last = start();
  await last.copies.offerKept();
  assert.deepEqual(messages(last), [STILL]);
});

test("a text a start could not read is left for the next start, also while this window lives", async () => {
  const claimed = new Map<string, symbol>();
  const w = openWindow(sharedStorage(), sharedHistory(), claimed);
  w.copies.leaving(script("Alpha words."), alone);
  await settle();
  w.close();
  w.history.state.readable = false;
  const blocked = openWindow(w.shared, w.history, claimed);
  await blocked.copies.offerKept();
  assert.deepEqual(messages(blocked), []);
  w.history.state.readable = true;
  const next = openWindow(w.shared, w.history, claimed);
  await next.copies.offerKept();
  assert.deepEqual(messages(next), [STILL]);
  w.history.state.readable = false;
  await next.press(OPEN);
  assert.match(next.shown.at(-1)?.message ?? "", /will be offered again at the next start/);
  w.history.state.readable = true;
  const last = openWindow(w.shared, w.history, claimed);
  await last.copies.offerKept();
  assert.deepEqual(messages(last), [STILL]);
});

test("a quiet text another window discarded does not come back when it is due", async () => {
  const w = openWindow();
  const doc = script("Alpha words.");
  w.copies.leaving(doc, carriedTo(w, doc, idOf("8")));
  await settle();
  const second = openWindow(w.shared, w.history);
  await second.copies.offerKept();
  await second.press("Discard");
  w.copies.leaving(script("", idOf("8")), alone);
  await settle();
  assert.equal(w.shown.length, 0);
});

test("a start forgets the text of the script that is open", async () => {
  const w = openWindow();
  w.copies.leaving(script("Alpha words."), alone);
  await settle();
  const next = openWindow(w.shared, w.history);
  next.state.openId = DOC;
  await next.copies.offerKept();
  assert.deepEqual([next.shown.length, recordsIn(w.shared).length], [0, 0]);
});

const SHARED = script("Shared words.", idOf("a"));

test("joining a shared script stores the text before, and records and offers it only once it has joined", async () => {
  for (const held of [false, true]) {
    const history = sharedHistory();
    const write = heldWrite();
    if (held) history.state.hold = write.held;
    const w = openWindow(sharedStorage(), history);
    const joined = w.copies.joining(script("Alpha words."), false);
    if (!held) {
      await settle();
      assert.deepEqual([...history.versions.entries()].map(([key, version]) => [key, version.label]), [[DOC + "/snap1", "Before opening another script"]]);
    }
    assert.deepEqual([w.shown.length, recordsIn(w.shared).length], [0, 0], "an entry that has not succeeded says and records nothing");
    joined(SHARED);
    write.release();
    await settle();
    assert.deepEqual([messages(w), recordsIn(w.shared).length], [[never("Alpha words.") + KEPT], 1]);
    await w.press(OPEN);
    assert.deepEqual(w.opened.map((item) => textOf(item.doc)), ["Alpha words."]);
  }
});

test("a text one step behind is shown once a shared script is joined, also when the open script is the one being shared", async () => {
  for (const stays of [false, true]) {
    const w = openWindow();
    const doc = script("Alpha words.");
    w.copies.leaving(doc, carriedTo(w, doc, idOf("8")));
    await settle();
    const before = w.history.versions.size;
    w.copies.joining(script("Beta words.", idOf("8")), stays);
    await settle();
    assert.deepEqual(messages(w), [], "a failed entry changes nothing");
    w.copies.joining(script("Beta words.", idOf("8")), stays)(SHARED);
    await settle();
    assert.deepEqual(messages(w), [never("Alpha words.") + KEPT, ...(stays ? [] : [never("Beta words.") + KEPT])]);
    assert.equal(w.history.versions.size, before + (stays ? 0 : 2), "a script that stays on screen needs no version");
  }
});

test("a shared script that holds the same writing is not told apart from the text it replaced", async () => {
  const w = openWindow();
  w.copies.joining(script("Alpha words."), false)(script("Alpha words.", idOf("a")));
  await settle();
  assert.deepEqual([messages(w), recordsIn(w.shared).length], [[], 0]);
});

test("joining over a script with a file stores its unsaved changes as a version and offers nothing", async () => {
  for (const unsaved of [true, false]) {
    const w = openWindow();
    w.state.neverSaved = false;
    w.state.unsaved = unsaved;
    w.copies.joining(script("Edited in the file."), false)(SHARED);
    await settle();
    assert.deepEqual([[...w.history.versions.values()].map((version) => version.label), messages(w), recordsIn(w.shared).length], [unsaved ? ["Before opening another script"] : [], [], 0]);
  }
});

test("a Save that lands while a shared script is being joined leaves nothing to offer, unless there was newer typing", async () => {
  for (const [offers, changes] of [[0, 1], [1, 0]] as const) {
    const w = openWindow();
    const joined = w.copies.joining(script("Alpha words."), false);
    w.copies.saved(DOC, changes);
    joined(SHARED);
    await settle();
    assert.deepEqual([w.live().length, recordsIn(w.shared).length], [offers, offers]);
  }
});

const NOWHERE = "“Edited in the file.” has changes that were not saved to pilot.md." + LOST;

function fileWindow(stored: boolean) {
  const w = openWindow();
  w.state.neverSaved = false;
  w.state.file = { name: "pilot.md", written: () => Promise.resolve() };
  w.history.state.result = stored ? { stored: true } : { stored: false, code: "quota" };
  return w;
}

function storeAfterAll(w: ReturnType<typeof openWindow>, key: string): void {
  w.history.state.result = { stored: true };
  w.history.versions.set(key, { label: "Before", json: "" });
  w.copies.historyChanged();
}

const leaveFile = (w: ReturnType<typeof openWindow>, more: { sameId?: true } = {}) => {
  const doc = script("Edited in the file.");
  return w.copies.leaving(doc, { ticket: w.keep("Before", doc), carried: null, ...more });
};

test("leaving answers whether the script was really stored, and unstored words count until then", async () => {
  for (const stored of [true, false]) {
    const w = fileWindow(stored);
    const answer = leaveFile(w);
    assert.equal(w.copies.unstored(), true, "nothing is known yet");
    assert.equal(await answer, stored);
    await settle();
    assert.deepEqual([w.copies.unstored(), messages(w)], [!stored, stored ? [] : [NOWHERE]]);
  }
  const carried = openWindow(), doc = script("Alpha words.");
  carried.history.state.persistent = false;
  assert.equal(await carried.copies.leaving(doc, carriedTo(carried, doc, idOf("8"))), false, "a history only this window holds is no claim");
});

test("saved changes leave nothing that counts, and the same script opened again does not hide unsaved ones", async () => {
  const clean = fileWindow(false);
  clean.state.unsaved = false;
  assert.equal(await leaveFile(clean), false);
  await settle();
  assert.deepEqual([clean.copies.unstored(), messages(clean)], [false, []]);
  const again = fileWindow(false);
  void leaveFile(again, { sameId: true });
  await settle();
  assert.deepEqual([again.copies.unstored(), messages(again)], [true, [NOWHERE]]);
});

for (const [how, end] of [
  ["they are opened", (w: ReturnType<typeof openWindow>) => w.press(OPEN)],
  ["a Save wrote them", (w: ReturnType<typeof openWindow>) => { w.copies.saved(DOC, 1); }],
  ["they are stored after all", (w: ReturnType<typeof openWindow>) => { storeAfterAll(w, DOC + "/snap1"); }]
] as const) {
  test("unstored words stop counting and their notice goes once " + how, async () => {
    const w = fileWindow(false);
    void leaveFile(w);
    await settle();
    w.copies.historyChanged();
    await settle();
    assert.equal(w.copies.unstored(), true);
    await end(w);
    await settle();
    assert.deepEqual([w.copies.unstored(), messages(w)], [false, []]);
  });
}

test("a save under way answers before unstored words are called lost", async () => {
  for (const wrote of [true, false]) {
    const w = fileWindow(false), write = heldWrite();
    w.state.file = { name: "pilot.md", written: () => write.held };
    void leaveFile(w);
    await settle();
    assert.deepEqual([w.copies.unstored(), messages(w)], [true, []]);
    if (wrote) w.copies.saved(DOC, 1);
    write.release();
    await settle();
    assert.deepEqual([w.copies.unstored(), messages(w)], wrote ? [false, []] : [true, [NOWHERE]]);
  }
});

test("only a save of the script the unstored words were typed in takes them away, not one of that file opened again", async () => {
  for (const joins of [false, true]) {
    const w = fileWindow(false);
    if (joins) w.copies.joining(script("Edited in the file."), false)(SHARED);
    else void leaveFile(w, { sameId: true });
    await settle();
    w.state.epoch = 2;
    w.copies.saved(DOC, 1);
    assert.deepEqual([w.copies.unstored(), messages(w)], [true, [NOWHERE]]);
    w.copies.saved(DOC, 1, 1);
    assert.deepEqual([w.copies.unstored(), messages(w)], [false, []], "a save that was still running when the script was left");
  }
  const never = openWindow();
  never.history.state.result = { stored: false, code: "quota" };
  void never.copies.leaving(script("Alpha words."), alone);
  await settle();
  never.state.epoch = 2;
  never.copies.saved(DOC, 1);
  assert.equal(never.copies.unstored(), true);
  never.copies.saved(DOC, 1, 1);
  assert.equal(never.copies.unstored(), false);
});

const REFUSED = "The previous script was not saved to pilot.md because that file is open now.";

test("a refused save of unstored words takes over their notice instead of adding one", async () => {
  for (const shown of [true, false]) {
    const w = fileWindow(false), write = heldWrite();
    if (!shown) w.state.file = { name: "pilot.md", written: () => write.held };
    void leaveFile(w);
    await settle();
    assert.equal(w.live().length, shown ? 1 : 0);
    await w.copies.keep(script("Edited in the file."), "pilot.md", "open");
    write.release();
    await settle();
    assert.deepEqual(messages(w), [REFUSED + LOST]);
    await w.press(OPEN);
    assert.deepEqual([w.copies.unstored(), messages(w)], [false, []]);
  }
});

test("a refused save of other words, or of the file opened again, keeps the notice of the earlier ones", async () => {
  for (const [text, epoch] of [["Other words.", 1], ["Edited in the file.", 2]] as const) {
    const w = fileWindow(false);
    void leaveFile(w);
    await settle();
    await w.copies.keep(script(text), "pilot.md", "open", epoch);
    assert.deepEqual(messages(w), [NOWHERE, REFUSED + LOST]);
  }
});

test("a never-saved text stored after all is recorded, and its notice then says it is kept", async () => {
  const w = openWindow();
  w.history.state.result = { stored: false, code: "quota" };
  void w.copies.leaving(script("Alpha words."), alone);
  await settle();
  assert.deepEqual([w.copies.unstored(), messages(w)], [true, [never("Alpha words.") + LOST]]);
  storeAfterAll(w, DOC + "/snap1");
  await settle();
  assert.deepEqual([w.copies.unstored(), messages(w), recordsIn(w.shared).length], [false, [never("Alpha words.") + KEPT], 1]);
});

test("a never-saved text nobody changed is still offered, and does not count, as it never did on screen", async () => {
  const w = openWindow();
  w.history.state.result = { stored: false, code: "quota" };
  w.state.unsaved = false;
  void w.copies.leaving(script("Alpha words."), alone);
  await settle();
  assert.deepEqual([w.copies.unstored(), messages(w)], [false, [never("Alpha words.") + LOST]]);
});

test("a never-saved script still as it came is not called unsaved when nothing can be stored, a changed one is", async () => {
  for (const [offers, base] of [[0, "Alpha words."], [1, "Alpha"], [1, null]] as const) for (const way of ["replaced", "replaced under its own id", "joined over"]) {
    const w = openWindow();
    w.history.state.result = { stored: false, code: "quota" };
    w.state.base = base === null ? null : script(base);
    const doc = script("Alpha words.");
    if (way === "joined over") w.copies.joining(doc, false)(SHARED);
    else void w.copies.leaving(doc, { ticket: w.keep("Before", doc), carried: null, ...(way === "replaced" ? {} : { sameId: true }) });
    await settle();
    assert.deepEqual([w.live().length, w.copies.unstored()], [offers, offers === 1], way + " over " + String(base));
  }
});

test("an unchanged copy whose words are nowhere else is stored without a word, and offered only when it could not be stored", async () => {
  for (const stored of [true, false]) for (const way of ["replaced", "replaced without a version of its own", "joined over"]) {
    const w = openWindow();
    w.history.state.result = stored ? { stored: true } : { stored: false, code: "quota" };
    w.state.onlyHere = true;
    const doc = w.state.base = script("Alpha words.");
    if (way === "joined over") w.copies.joining(doc, false)(SHARED);
    else void w.copies.leaving(doc, way === "replaced" ? { ticket: w.keep("Before", doc), carried: null } : alone);
    await settle();
    assert.deepEqual([w.live().length, w.copies.unstored(), w.history.versions.size, recordsIn(w.shared).length], stored ? [0, false, 1, 0] : [1, true, 0, 0], way);
  }
});

test("a refused text that could not be stored counts until it is opened", async () => {
  const w = openWindow();
  w.history.state.result = { stored: false, code: "quota" };
  await w.copies.keep(script("Refused text."), "pilot.md", "open");
  assert.equal(w.copies.unstored(), true);
  await w.press(OPEN);
  assert.equal(w.copies.unstored(), false);
});

test("joining over a script with a file whose changes could not be stored offers them once it has joined", async () => {
  const w = fileWindow(false);
  const joined = w.copies.joining(script("Edited in the file."), false);
  await settle();
  assert.deepEqual([w.copies.unstored(), messages(w)], [false, []], "a failed entry leaves the words on screen");
  joined(SHARED);
  await settle();
  assert.deepEqual([w.copies.unstored(), messages(w)], [true, [NOWHERE]]);
  const landed = fileWindow(false);
  const arrive = landed.copies.joining(script("Edited in the file."), false);
  landed.copies.saved(DOC, 1);
  arrive(SHARED);
  await settle();
  assert.deepEqual([landed.copies.unstored(), messages(landed)], [false, []]);
});

test("a never-saved text that is gone, unreachable, taken elsewhere or cannot open is named without a file", async () => {
  const start = async () => {
    const w = openWindow();
    w.copies.leaving(script("Alpha words."), alone);
    await settle();
    return w;
  };
  const gone = await start();
  gone.history.versions.clear();
  const next = openWindow(gone.shared, gone.history);
  await next.copies.offerKept();
  assert.equal(next.shown.at(-1)?.message, "The script that was never saved to a file is no longer in Version history, so it cannot be opened.");

  const first = await start();
  const later = openWindow(first.shared, first.history);
  await later.copies.offerKept();
  later.history.state.readable = false;
  await later.press(OPEN);
  assert.equal(later.shown.at(-1)?.message, "Version history is not available right now. The script that was never saved to a file will be offered again at the next start.");

  const taken = await start();
  taken.shared.values.clear();
  await taken.press(OPEN);
  assert.equal(taken.shown.at(-1)?.message, "The script that was never saved to a file was already opened or discarded in another window.");

  const failed = await start();
  failed.state.open = () => { throw new Error("no"); };
  await failed.press(OPEN);
  assert.ok(failed.shown.some((item) => item.message === "Could not open the script that was never saved to a file."));
});
