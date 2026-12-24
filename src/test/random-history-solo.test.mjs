import "./_dom.mjs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { splitCell, typeAt } from "./_solo-format4.mjs";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { adoptReplacement, currentDocument, projectedSession } from "../bootstrap/wiring/session-owner.ts";
import { activeBackend } from "../bootstrap/wiring/shared-session.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { deepDiff, edit, EDIT_KINDS, mark, plain, random, SCRIPT_ROWS } from "../../tools/random-history/ops.ts";

await bootApp();

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { restoreSnapshotFromCard, renderHistory } = await import("../bootstrap/wiring/history-panel.ts");
const { confirmSavedNow, setAutoSaveEnabled } = await import("../bootstrap/wiring/save-owners.ts");
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { historyOwner } = await import("../bootstrap/wiring/history.ts");
const { createMemoryBackend, has, internDataUrl, setBackend } = await import("../adapters/storage/02c-blobs.ts");

const FROM = Number(process.env.RH_FROM ?? 1), COUNT = Number(process.env.RH_COUNT ?? 10);
const OUT = process.env.RH_OUT;
const SHRINK = process.env.RH_SHRINK === "1";
const ONLY = process.env.RH_STEPS?.split(",").map(Number);
const TRACE = process.env.RH_TRACE === "1";

setBackend({ ...createMemoryBackend(), persistent: true });
after(closeApp);

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const images = new Map();
const gallery = digit => {
  let record = images.get(digit);
  if (!record) images.set(digit, record = internDataUrl("data:image/png;base64," + Buffer.concat([PNG, Buffer.from([digit])]).toString("base64")));
  assert.ok(record, "picture record");
  return { ...record };
};

const SPECIAL = ["version", "version", "version", "look", "restore", "restore", "restore", "save", "reopen", "secondTab", "appType", "appType", "appUndo", "appRedo"];

function plan(seed) {
  const rand = random(seed);
  const length = 20 + Math.floor(rand() * 41);
  return Array.from({ length }, () => {
    const list = rand() < 0.28 ? SPECIAL : EDIT_KINDS;
    return { kind: list[Math.floor(rand() * list.length)], seed: Math.floor(rand() * 2 ** 31) };
  });
}

class Fault extends Error {
  constructor(check, detail) { super(detail); this.check = check; }
}

const tick = () => new Promise(resolve => setImmediate(resolve));
async function settle() {
  await tick();
  await tick();
  const refused = activeBackend()?.flushForCapture?.();
  if (refused) throw new Fault("1-flush", "flushForCapture refused: " + refused);
  await tick();
}

const native = () => globalThis.__rhNative;
const copy = () => JSON.parse(JSON.stringify(currentDocument()));
const cellsOf = document => [...document.rows, ...(document.archivedBeats ?? [])].map(row => [row.id, plain(row.audioText), plain(row.visualText)]);

// why: a version is compared as the file it would be saved as, so fields the app derives on screen do not count
const filed = document => {
  const out = JSON.parse(buildSplitpageFile(exportDocumentOf(document)));
  delete out.savedAt;
  // why: a restore keeps the id of the script on screen, checked on its own
  delete out.docId;
  return out;
};

function projectionAgrees(where) {
  const session = native();
  const shown = cellsOf(currentDocument()), held = cellsOf(session.document());
  const diff = deepDiff(held, shown);
  if (diff.length) throw new Fault("1-projection", `${where}: the screen's document and the stored script differ: ${diff.join("; ")}`);
}

async function historyList() {
  await historyOwner().idle?.();
  return historyOwner().listDocHistory(currentDocument().docId);
}

async function play(seed, keep, log) {
  const steps = plan(seed);
  const ctx = { next: 0, typed: [] };
  setAutoSaveEnabled(false);
  adoptReplacement(migrateRows({
    schema: 5, title: "Random", docId: "d" + seed.toString(16).padStart(32, "0"),
    rows: structuredClone(SCRIPT_ROWS), sections: [{ id: "H0", name: "Opening", firstSceneId: "A" }]
  }));
  assert.equal(projectedSession(), true, "the script opens on Format 4");
  await settle();
  confirmSavedNow();
  const versions = new Map(); // id -> { document, label }
  let files = 0;

  async function keepVersion(label) {
    const taken = copy();
    const ticket = historyOwner().captureSnapshot(label, currentDocument(), { allowSeedSkip: false });
    assert.ok(ticket, "no snapshot ticket");
    const result = await ticket.done;
    if (!result.stored) throw new Fault("5-store", "snapshot was not stored: " + JSON.stringify(result));
    versions.set(ticket.id, { document: taken, label });
    return ticket.id;
  }

  async function read(id) {
    const snap = await historyOwner().getHistorySnapshot({ docId: currentDocument().docId, id });
    if (!snap || snap === "unreadable") return null;
    return JSON.parse(snap.stateJson);
  }

  async function checkList(where) {
    const listed = await historyList();
    const ids = listed.entries.map(entry => entry.id);
    if (new Set(ids).size !== ids.length) throw new Fault("5-double", `${where}: a version is listed twice`);
    if (listed.entries.some((entry, i) => i > 0 && entry.atMs > listed.entries[i - 1].atMs)) throw new Fault("5-order", `${where}: list out of order`);
    for (const [id, version] of versions) {
      const entry = listed.entries.find(entry => entry.id === id);
      if (!entry) throw new Fault("5-lost", `${where}: version ${version.label} left the list (${ids.length} listed)`);
      if (entry.label !== version.label) throw new Fault("5-name", `${where}: version ${version.label} is now called ${entry.label}`);
    }
    for (const entry of listed.entries) {
      if (!versions.has(entry.id)) {
        const stored = await read(entry.id);
        if (!stored) throw new Fault("5-open", `${where}: version "${entry.label}" does not open`);
        versions.set(entry.id, { document: stored, label: entry.label });
      }
    }
    return listed;
  }

  async function restore(rand) {
    await checkList("before restore");
    if (!versions.size) await keepVersion("Start " + files);
    const listed = await historyList();
    const target = listed.entries[Math.floor(rand() * listed.entries.length)].id;
    const expected = versions.get(target).document;
    const before = copy();
    const known = new Set(versions.keys());
    const button = { getAttribute: name => name === "data-id" ? target : null };
    const outcome = await restoreSnapshotFromCard(button);
    if (outcome !== "restored") throw new Fault("2-outcome", `restore of "${versions.get(target).label}" answered ${outcome}`);
    await settle();
    assert.equal(projectedSession(), true);
    const after = copy();
    if (after.docId !== before.docId) throw new Fault("2-restore", "the restore changed the script id");
    const diff = deepDiff(filed(expected), filed(after));
    if (diff.length) throw new Fault("2-restore", `restored "${versions.get(target).label}" differs: ${diff.join("; ")}`);
    projectionAgrees("after restore");
    for (const picture of native().pictureReferences().required) {
      if (!has(picture)) throw new Fault("2-picture", "a restored picture's bytes are gone: " + picture.slice(0, 8));
    }
    const added = (await historyList()).entries.filter(entry => !known.has(entry.id));
    const backup = added.find(entry => entry.label === "Before restoring an earlier version");
    if (!backup) throw new Fault("3-before", "no Before restoring copy: " + added.map(entry => entry.label).join());
    const held = await read(backup.id);
    const kept = deepDiff(filed(before), filed(held));
    if (kept.length) throw new Fault("3-before", "the Before restoring copy differs from the script before: " + kept.join("; "));
    await checkList("after restore");
    await probe();
    return `restore "${versions.get(target).label}"`;
  }

  async function probe() {
    const row = currentDocument().rows[0];
    if (!row) return;
    const letter = String.fromCharCode(0x3400 + ctx.next++);
    const start = cellsOf(currentDocument());
    native().endTypingGroup();
    typeAt(splitCell(row.id), 0, letter);
    await settle();
    if (!plain(currentDocument().rows[0].audioText).startsWith(letter)) throw new Fault("6-type", "typing after a restore did not land: " + currentDocument().rows[0].audioText);
    const route = sharedUndoRoute().actions;
    if (!route.undo().ok) throw new Fault("6-undo", "Undo after a restore refused");
    await settle();
    const undone = deepDiff(start, cellsOf(currentDocument()));
    if (undone.length) throw new Fault("6-undo", "Undo of typing after a restore left: " + undone.join("; "));
    if (!route.redo().ok) throw new Fault("6-redo", "Redo after a restore refused");
    await settle();
    if (!plain(currentDocument().rows[0].audioText).startsWith(letter)) throw new Fault("6-redo", "Redo did not bring the letter back");
    route.undo();
    await settle();
  }

  async function reopen(withHandle) {
    await settle();
    const before = copy();
    const bytes = buildSplitpageFile(exportDocumentOf(currentDocument()));
    await checkList("before reopen");
    const name = `random-${seed}-${++files}.splitpage`;
    const file = new File([bytes], name, { lastModified: files });
    const handle = withHandle ? { kind: "file", name, getFile: async () => file, isSameEntry: async other => other === handle, queryPermission: async () => "granted" } : null;
    confirmSavedNow();
    const old = native();
    await openDocument({ kind: "file", file, handle, options: { silent: true } });
    for (let turn = 0; turn < 200 && native() === old; turn++) await delay(1);
    if (native() === old) throw new Fault("1-reopen", "the file did not open");
    await settle();
    const diff = deepDiff(filed(before), filed(copy()));
    if (diff.length) throw new Fault("2-reopen", "the reopened file differs: " + diff.join("; "));
    await checkList("after reopen");
  }

  const fileHandle = { open: false };
  for (let index = 0; index < steps.length; index++) {
    if (keep && !keep.has(index)) continue;
    const step = steps[index];
    const rand = random(step.seed);
    let done = null;
    if (TRACE) process.stderr.write(`[${seed}] > ${index} ${step.kind}\n`);
    try {
      if (step.kind === "version") {
        await settle();
        await keepVersion("Version " + index);
        done = "version";
      } else if (step.kind === "look") {
        await settle();
        const listed = await checkList("look");
        if (listed.entries.length) {
          const target = listed.entries[Math.floor(rand() * listed.entries.length)].id;
          const before = copy();
          const held = native().encodeState();
          const stored = await read(target);
          await renderHistory();
          await settle();
          if (!stored) throw new Fault("5-open", "a listed version does not open");
          const drift = deepDiff(filed(versions.get(target).document), filed(stored));
          if (drift.length) throw new Fault("5-changed", "a version changed: " + drift.join("; "));
          if (deepDiff(before, copy()).length || Buffer.compare(held, native().encodeState())) throw new Fault("4-look", "looking changed the script");
          done = "look";
        }
      } else if (step.kind === "restore") {
        await settle();
        done = await restore(rand);
      } else if (step.kind === "save") {
        await settle();
        buildSplitpageFile(exportDocumentOf(currentDocument()));
        confirmSavedNow();
        done = "save";
      } else if (step.kind === "reopen") {
        await reopen(rand() < 0.5);
        done = "reopen";
      } else if (step.kind === "secondTab") {
        await settle();
        if (!fileHandle.open) { await reopen(true); fileHandle.open = true; }
        const before = copy();
        const channel = new BroadcastChannel("splitpage-doc-ids");
        channel.postMessage({ type: "claim", docId: currentDocument().docId, home: "file:other-tab", at: 1, nonce: "other-" + index, title: "Other" });
        await delay(15);
        channel.close();
        await settle();
        const diff = deepDiff(cellsOf(before), cellsOf(currentDocument()));
        if (diff.length) throw new Fault("1-second-tab", "a second tab changed the words: " + diff.join("; "));
        const moved = before.docId !== currentDocument().docId;
        if (moved) {
          await delay(15);
          await checkList("after a second tab took the id");
        }
        done = "secondTab" + (moved ? " new id" : "");
      } else if (step.kind === "appType") {
        await settle();
        const rows = currentDocument().rows;
        const row = rows[Math.floor(rand() * rows.length)];
        if (row) {
          const field = rand() < 0.7 ? "audioText" : "visualText";
          const at = Math.floor(rand() * (plain(row[field]).length + 1));
          const cell = document.querySelector(`#rows .cell-editable[data-id="${row.id}"][data-field="${field}"]`);
          if (cell) {
            typeAt(cell, Math.min(at, cell.textContent.length), mark(ctx));
            await settle();
            done = `app types in ${field} of ${row.id} at ${at}`;
          }
        }
      } else if (step.kind === "appUndo" || step.kind === "appRedo") {
        await settle();
        const route = sharedUndoRoute().actions;
        const result = step.kind === "appUndo" ? route.undo() : route.redo();
        done = result.ok ? step.kind : null;
        await settle();
      } else {
        if (rand() < 0.4) native().endTypingGroup();
        done = edit(native(), step.kind, rand, ctx, gallery);
      }
      await settle();
      projectionAgrees(`step ${index}`);
    } catch (error) {
      if (error instanceof Fault) throw new Fault(error.check, `step ${index} (${step.kind}): ${error.message}`);
      throw new Fault("1-throw", `step ${index} (${step.kind}): ${error.stack}`);
    }
    if (done) log.push(`${index}: ${done}`);
  }
  await settle();
  await checkList("end");
  for (const [id, version] of versions) {
    const stored = await read(id);
    if (!stored) throw new Fault("5-open", `end: version ${version.label} does not open`);
    const drift = deepDiff(filed(version.document), filed(stored));
    if (drift.length) throw new Fault("5-changed", `end: version ${version.label} changed: ${drift.join("; ")}`);
  }
}

function report(line) {
  if (OUT) appendFileSync(OUT, JSON.stringify(line) + "\n");
  else console.log(JSON.stringify(line));
}

test(`random solo history, seeds ${FROM}-${FROM + COUNT - 1}`, { timeout: 3_600_000 }, async () => {
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const log = [];
    const began = Date.now();
    try {
      await play(seed, ONLY ? new Set(ONLY) : null, log);
      report({ seed, ok: true, ms: Date.now() - began, ...(TRACE && { log }) });
    } catch (error) {
      const found = { seed, ok: false, check: error.check ?? "harness", detail: String(error.check ? error.message : error.stack).slice(0, 1500), log };
      if (SHRINK) {
        let keep = plan(seed).map((_, i) => i);
        keep = keep.slice(0, Number(/^step (\d+)/.exec(error.message)?.[1] ?? keep.length - 1) + 1);
        for (let size = 8; size >= 1; size = Math.floor(size / 2)) {
          for (let at = keep.length - size; at >= 0; at -= size) {
            const trial = [...keep.slice(0, at), ...keep.slice(at + size)];
            const trialLog = [];
            try { await play(seed, new Set(trial), trialLog); }
            catch (again) {
              if (again.check === error.check) {
                keep = trial;
                found.shrunk = { steps: keep.join(), detail: again.message.slice(0, 1500), log: trialLog };
              }
            }
            at = Math.min(at, keep.length);
          }
        }
      }
      report(found);
    }
  }
});
