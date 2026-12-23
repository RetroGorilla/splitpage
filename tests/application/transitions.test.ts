import { test } from "node:test";
import assert from "node:assert/strict";
import { createTransitions } from "../../src/application/transitions/transitions.ts";
import type { Transitions } from "../../src/application/transitions/transitions.ts";
import type { KeptOnLeaving } from "../../src/application/transitions/ports.ts";
import type { ValidatedDocument } from "../../src/core/document/validated.ts";
import { migrateRows } from "../../src/core/migrate.ts";
import { fakeMigration } from "../core/migrate-ports.ts";
import { rawScript } from "./session-fakes.ts";

interface Destination {
  readonly name: string;
}

interface World {
  transitions: Transitions<Destination>;
  log: string[];
  copies: string[][];
  left: KeptOnLeaving[];
  live: () => ValidatedDocument | null;
  destination: () => Destination;
  baseline: () => string | null;
  writtenOut: () => boolean;
  epoch: () => number;
}

const FILE: Destination = Object.freeze({ name: "file" });
const NOWHERE: Destination = Object.freeze({ name: "none" });
const SERVER: Destination = Object.freeze({ name: "server" });

function idOf(digit: string): string {
  return "d" + digit.repeat(32);
}

function world(opened?: { doc: ValidatedDocument; writtenOut: boolean; destination: Destination }): World {
  const migration = fakeMigration();
  const log: string[] = [];
  const copies: string[][] = [];
  const left: KeptOnLeaving[] = [];
  let live: ValidatedDocument | null = opened ? opened.doc : null;
  let epoch = opened ? 1 : 0;
  let destination: Destination = opened ? opened.destination : NOWHERE;
  let baseline: string | null = opened ? JSON.stringify(opened.doc) : null;
  let writtenOut = opened ? opened.writtenOut : false;
  let minted = 0;
  const transitions = createTransitions<Destination>({
    entry: function (raw) { log.push("entry"); return migrateRows(raw, migration.ports); },
    live: {
      current: function () { return live; },
      assign: function (doc) {
        log.push("assign:" + doc.title);
        live = doc;
        epoch++;
      }
    },
    destination: {
      set: function (d) { log.push("destination:" + d.name); destination = d; },
      confirm: function (doc, reason) { log.push("baseline:" + (doc ? doc.title : "none") + ":" + reason); baseline = doc ? JSON.stringify(doc) : null; }
    },
    identity: {
      mint: function () { minted++; return idOf(String(minted + 4)); },
      writtenOut: function () { return writtenOut; },
      markWrittenOut: function (out) { log.push("writtenOut:" + String(out)); writtenOut = out; }
    },
    history: {
      keep: function (label, doc) {
        log.push("keep:" + label + ":" + (doc ? doc.title : (live ? live.title : "none")));
        if (doc) copies.push([label, doc.docId, doc.title]);
        return label === "not stored" ? null : { label: label };
      }
    },
    leaving: function (outgoing, kept) {
      assert.equal(outgoing, live, "the script being replaced is still the live one");
      left.push(kept);
      return Promise.resolve(kept.ticket !== null);
    }
  });
  return {
    transitions: transitions,
    log: log,
    copies: copies,
    left: left,
    live: function () { return live; },
    destination: function () { return destination; },
    baseline: function () { return baseline; },
    writtenOut: function () { return writtenOut; },
    epoch: function () { return epoch; }
  };
}

function scriptWith(title: string, docId: string): ValidatedDocument {
  return migrateRows({ ...rawScript(title), docId: docId }, fakeMigration().ports);
}

function opened(writtenOut: boolean, destination: Destination = FILE): World {
  return world({ doc: scriptWith("Open", idOf("1")), writtenOut: writtenOut, destination: destination });
}

test("startNew hands the document to the live-document port, which replaces the held one, before any destination, baseline or identity write", () => {
  const w = opened(true);
  const next = scriptWith("New", idOf("2"));
  const arrived = w.transitions.startNew({ from: { document: next }, reason: "a new script", destination: NOWHERE });
  assert.equal(arrived.document, next);
  assert.equal(arrived.forkedFrom, null);
  assert.deepEqual(w.log, ["assign:New", "destination:none", "baseline:New:a new script", "writtenOut:false"]);
  assert.equal(w.live(), next);
  assert.equal(w.epoch(), 2, "a new epoch");
  assert.equal(w.baseline(), JSON.stringify(next), "the new document is its own confirmed baseline");
  assert.equal(w.writtenOut(), false, "a new document's id has not been written out anywhere");
  assert.equal(next.docId, idOf("2"), "it keeps the id it was made with");
});

test("startNew with no destination leaves the destination as it was", () => {
  const w = opened(true, SERVER);
  w.transitions.startNew({ from: { document: scriptWith("New", idOf("2")) }, reason: "a new tab" });
  assert.equal(w.destination(), SERVER);
  assert.equal(w.log.some(function (l) { return l.startsWith("destination:"); }), false);
});

test("open migrates raw input once, keeps its id, and sets the destination, baseline and written-out flag it is given", () => {
  const w = opened(false);
  const arrived = w.transitions.open({ from: { raw: { ...rawScript("From disk"), docId: idOf("3") } }, reason: "opened", destination: FILE, writtenOut: true });
  assert.deepEqual(w.log, ["entry", "assign:From disk", "destination:file", "baseline:From disk:opened", "writtenOut:true"]);
  assert.equal(arrived.document.docId, idOf("3"), "open keeps the file's id");
  assert.equal(w.writtenOut(), true);
});

test("open tells the leaving port when the same id comes back, and whether the file is another copy", () => {
  const same = { from: { document: scriptWith("Same", idOf("1")) }, reason: "opened", destination: FILE, writtenOut: true };
  const again = opened(true);
  again.transitions.open(same);
  assert.deepEqual(again.left, [{ ticket: null, carried: null, sameId: true }], "the same file read again still replaces what was typed");
  const copy = opened(true);
  copy.transitions.open({ ...same, anotherFile: true });
  assert.deepEqual(copy.left.map(function (kept) { return [kept.sameId, kept.anotherFile]; }), [[true, true]]);
  const other = opened(true);
  other.transitions.open({ ...same, from: { document: scriptWith("Other", idOf("3")) }, anotherFile: true });
  assert.deepEqual(other.left.map(function (kept) { return [kept.sameId, kept.anotherFile]; }), [[undefined, true]]);
});

test("open with no written-out flag leaves it as it was (the boot document decides it before it opens)", () => {
  const w = opened(true);
  w.transitions.open({ from: { document: scriptWith("Boot", idOf("3")) }, reason: "boot" });
  assert.deepEqual(w.log, ["assign:Boot", "baseline:Boot:boot"]);
  assert.equal(w.writtenOut(), true);
});

test("a same-id reopen keeps the id and is a new epoch all the same", () => {
  const w = opened(true);
  const epoch = w.epoch();
  const again = w.transitions.open({ from: { document: scriptWith("Open", idOf("1")) }, reason: "reopened", destination: FILE });
  assert.equal(again.document.docId, idOf("1"));
  assert.equal(w.epoch(), epoch + 1);
});

test("restore keeps the open document's id and writes no destination, baseline or identity", () => {
  const w = opened(true);
  const version = scriptWith("An older version", idOf("6"));
  const arrived = w.transitions.restore({ from: { document: version } });
  assert.equal(arrived.document.docId, idOf("1"), "restore keeps the open document's id");
  assert.deepEqual(w.log, ["assign:An older version"]);
  assert.equal(w.destination(), FILE);
  assert.equal(w.writtenOut(), true);
});

test("a detached recovery forks the id; an attached one keeps it", () => {
  const detached = opened(true);
  const copy = scriptWith("Recovered", idOf("4"));
  const forked = detached.transitions.recover({ from: { document: copy }, reason: "a copy with no home", detached: true, baseline: null, destination: NOWHERE, writtenOut: true });
  assert.notEqual(forked.document.docId, idOf("4"), "a detached recovery gets a new id");
  assert.equal(forked.forkedFrom, idOf("4"), "and names the id it forked from, for the history copy");
  assert.equal(detached.writtenOut(), false, "the new id has been written out nowhere");
  assert.equal(detached.baseline(), null);
  const attached = opened(false);
  const kept = attached.transitions.recover({ from: { document: scriptWith("Untitled draft", idOf("7")) }, reason: "the draft's own base", detached: false, baseline: null, writtenOut: true });
  assert.equal(kept.document.docId, idOf("7"));
  assert.equal(kept.forkedFrom, null);
  assert.equal(attached.writtenOut(), true);
});

test("INV-36: a copy written elsewhere forks the id once it was written out, and keeps it before", () => {
  const written = opened(true);
  assert.notEqual(written.transitions.copyId(), idOf("1"));
  const fresh = opened(false);
  assert.equal(fresh.transitions.copyId(), idOf("1"));
});

test("INV-36: planning a fork changes neither the id nor the destination, so a cancelled or failed Save As leaves both", () => {
  const w = opened(true);
  const before = { id: w.live()?.docId, destination: w.destination(), baseline: w.baseline() };
  w.transitions.copyId();
  assert.deepEqual({ id: w.live()?.docId, destination: w.destination(), baseline: w.baseline() }, before);
  assert.deepEqual(w.log, []);
});

test("a transition with keep snapshots the live document through the history port before it is replaced, and says so", async () => {
  const w = opened(true);
  const arrived = w.transitions.open({ from: { document: scriptWith("From disk", idOf("2")) }, reason: "opened", keep: "Before opening From disk", destination: FILE, writtenOut: true });
  assert.equal(await arrived.kept, true);
  assert.deepEqual(w.log, ["keep:Before opening From disk:Open", "assign:From disk", "destination:file", "baseline:From disk:opened", "writtenOut:true"]);
});

test("startNew and recover take the same snapshot before the document is replaced", async () => {
  const fresh = opened(true);
  assert.equal(await fresh.transitions.startNew({ from: { document: scriptWith("New", idOf("2")) }, reason: "new", keep: "Before starting a new script" }).kept, true);
  assert.deepEqual(fresh.log.slice(0, 2), ["keep:Before starting a new script:Open", "assign:New"]);
  const recovered = opened(true);
  const arrived = recovered.transitions.recover({ from: { document: scriptWith("Recovered", idOf("3")) }, reason: "recovered", keep: "Before recovering", detached: true, baseline: null });
  assert.equal(await arrived.kept, true);
  assert.deepEqual(recovered.log.slice(0, 2), ["keep:Before recovering:Open", "assign:Recovered"]);
});

test("no snapshot is taken without keep, with no live document, or with a live document that has no rows; restore never takes one", async () => {
  const plain = opened(true);
  assert.equal(await plain.transitions.open({ from: { document: scriptWith("Plain", idOf("2")) }, reason: "plain" }).kept, false);
  assert.ok(!plain.log.some((line) => line.startsWith("keep:")), "no keep, no snapshot");
  const empty = world();
  assert.equal(await empty.transitions.open({ from: { document: scriptWith("First", idOf("2")) }, reason: "first", keep: "Before opening First" }).kept, false);
  assert.ok(!empty.log.some((line) => line.startsWith("keep:")), "nothing live, nothing to keep");
  const rowless = world({ doc: migrateRows({ ...rawScript("Rowless"), rows: [] }, fakeMigration().ports), writtenOut: true, destination: FILE });
  assert.equal(rowless.live()?.rows.length, 0);
  assert.equal(await rowless.transitions.open({ from: { document: scriptWith("Next", idOf("2")) }, reason: "next", keep: "Before opening Next" }).kept, false);
  assert.ok(!rowless.log.some((line) => line.startsWith("keep:")), "a document with no rows is not kept");
  const restored = opened(true);
  assert.equal(await restored.transitions.restore({ from: { document: scriptWith("Older", idOf("2")) } }).kept, false);
});

test("a snapshot the history port does not store reports kept false, and the transition still runs", async () => {
  const w = opened(true);
  const arrived = w.transitions.open({ from: { document: scriptWith("From disk", idOf("2")) }, reason: "opened", keep: "not stored" });
  assert.equal(await arrived.kept, false);
  assert.equal(w.live()?.title, "From disk");
});

test("open, startNew and recover each tell once which script they replace, before it is replaced; a reload and a reopening say the id is the same; restore and an empty start tell nothing", () => {
  const next = (digit: string) => ({ from: { document: scriptWith("Next", idOf(digit)) }, reason: "next" });
  for (const go of [
    (w: World) => w.transitions.open(next("2")),
    (w: World) => w.transitions.startNew(next("2")),
    (w: World) => w.transitions.recover({ ...next("2"), detached: true, baseline: null })
  ]) {
    const w = opened(false);
    go(w);
    assert.deepEqual(w.left, [{ ticket: null, carried: null }]);
  }
  const restored = opened(false);
  restored.transitions.restore(next("2"));
  assert.deepEqual(restored.left, []);
  for (const [opening, told] of [[{ reload: true }, { reloaded: true, sameId: true }], [{}, { sameId: true }]] as const) {
    const w = opened(false);
    w.transitions.open({ ...next("1"), ...opening });
    assert.deepEqual(w.left, [{ ticket: null, carried: null, ...told }]);
  }
  const changed = opened(false);
  changed.transitions.open({ ...next("2"), reload: true });
  assert.deepEqual(changed.left, [{ ticket: null, carried: null, reloaded: true }]);
  const first = world();
  first.transitions.open(next("2"));
  assert.deepEqual(first.left, []);
});

test("carry also stores the replaced script under the id that replaces it, minted ids included, and only when it was kept at all", () => {
  const fresh = opened(false);
  fresh.transitions.startNew({ from: { document: scriptWith("New", idOf("2")) }, reason: "new", keep: "Before", carry: true });
  assert.deepEqual(fresh.copies, [["Before", idOf("2"), "Open"]]);
  assert.deepEqual(fresh.left, [{ ticket: { label: "Before" }, carried: { docId: idOf("2"), ticket: { label: "Before" } } }]);
  assert.equal(fresh.live()?.docId, idOf("2"));

  const recovered = opened(false);
  const arrived = recovered.transitions.recover({ from: { document: scriptWith("Copy", idOf("3")) }, reason: "copy", keep: "Before", carry: true, detached: true, baseline: null });
  assert.deepEqual(recovered.copies, [["Before", arrived.document.docId, "Open"]]);
  assert.notEqual(arrived.document.docId, idOf("3"));

  const refused = opened(false);
  refused.transitions.startNew({ from: { document: scriptWith("New", idOf("2")) }, reason: "new", keep: "not stored", carry: true });
  assert.deepEqual([refused.copies, refused.left], [[], [{ ticket: null, carried: null }]]);
});

test("#2055: open has no way to store the replaced script under the opened file's id", () => {
  const w = opened(false);
  const opening = { from: { document: scriptWith("File", idOf("2")) }, reason: "opened", keep: "Before opening", destination: FILE };
  w.transitions.open(opening);
  assert.deepEqual([w.copies, w.left], [[], [{ ticket: { label: "Before opening" }, carried: null }]]);
});

test("startNew takes no baseline when it is told the new text is the writer's own", () => {
  const w = opened(true);
  w.transitions.startNew({ from: { document: scriptWith("Pasted", idOf("2")) }, reason: "paste", baseline: null });
  assert.equal(w.baseline(), null);
});
