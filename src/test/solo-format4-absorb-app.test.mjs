import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { assertFormat4Editing, assertLegacyEditing, compose, openSolo, splitCell, textOf, typeAt } from "./_solo-format4.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { buildDocx } from "../adapters/formats/docx.ts";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { changeSet } from "../application/session/change-set.ts";
import { applyMerge } from "../bootstrap/wiring/document-merge.ts";
import { applyTakenDraft } from "../bootstrap/wiring/drafts.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { localFileMenuControls, localFilesOwner } from "../bootstrap/wiring/local-files.ts";
import { setHome } from "../bootstrap/wiring/location-owner.ts";
import { preferences } from "../bootstrap/wiring/preferences-owner.ts";
import { confirmSavedNow, fileConflicts, saveChanges, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { restoreMergeSnapshot, sessionMergePorts } from "../bootstrap/wiring/session-merge.ts";
import { currentDocument, liveSession, noteAbsorbedDirty, noteDiskUpdate, noteRecovery, noteReload, noteSessionEdit,
  onDocumentReplaced, onSessionChange, projectedSession, saveDocumentLifetime, stampDocument } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { keepSnapshot, openDocument } from "../bootstrap/wiring/transition-owners.ts";
import { sharedUndoRoute, undoOwner } from "../bootstrap/wiring/undo.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const source = () => ({ title: "Solo", rows: [
  { id: "r1", audioText: "Hello", visualText: "Wide" },
  { id: "r2", audioText: "Second", visualText: "Close" }
] });
const labels = docId => historyOwner().listDocHistory(docId).then(({ entries }) => entries.map(entry => entry.label));

function assertRestored(audio) {
  assert.equal(projectedSession(), true);
  assert.equal(unsavedChanges(), true);
  assert.equal(textOf(), audio);
  assert.equal(splitCell().textContent, audio);
  assert.equal(sharedUndoRoute().actions.undo().empty, true, "the restore itself is not an Undo step");
  assertFormat4Editing(settleBeforeCapture);
  assert.equal(sharedUndoRoute().actions.redo().ok, true);
  assert.equal(textOf(), "Z" + audio);
  assert.equal(unsavedChanges(), true);
}

async function diskWith(t, doc) {
  const fake = window.__desktopTest.makeFakeBackend();
  window.__desktopTest.setBackend(fake);
  t.after(() => window.__desktopTest.restoreBackend());
  const file = await fake.saveFileDialog({ suggestedName: "disk.splitpage" });
  await fake.writeFile(file.id, new TextEncoder().encode(buildSplitpageFile(exportDocumentOf(doc))));
  return file;
}

function draftOf({ file, base, mine }) {
  return { header: { origin: { kind: "file", fileName: file.name }, docIdWrittenOut: true },
    file: { id: file.id, name: file.name }, stateJson: JSON.stringify(mine), baseJson: JSON.stringify(base) };
}

for (const kind of ["untitled", "missing file"]) test("a solo " + kind + " draft restores into an editable new lifetime", async t => {
  openSolo(t, source());
  const mine = sessionMergePorts().current();
  mine.title = "Recovered script";
  mine.rows[0].audioText = "Recovered";
  const lifetime = saveDocumentLifetime(), epoch = liveSession().epoch();
  const outcome = await applyTakenDraft({ stateJson: JSON.stringify(mine),
    header: { origin: { kind: kind === "untitled" ? "untitled" : "file", fileName: "gone.splitpage" }, docIdWrittenOut: kind !== "untitled" } });
  assert.equal(outcome, kind === "untitled" ? "applied" : "untitled-copy");
  assert.equal(currentDocument().title, "Recovered script");
  assert.notEqual(saveDocumentLifetime(), lifetime);
  assert.ok(liveSession().epoch() > epoch);
  assertRestored("Recovered");
});

test("a solo file draft over an unchanged disk restores and stays editable", async t => {
  openSolo(t, source());
  const base = sessionMergePorts().current(), mine = structuredClone(base);
  mine.rows[0].audioText = "Recovered";
  const file = await diskWith(t, base);
  const epoch = liveSession().epoch();
  assert.equal(await applyTakenDraft(draftOf({ file, base, mine })), "applied");
  assert.ok(liveSession().epoch() > epoch);
  assert.deepEqual(currentDocument().rows.map(row => [row.id, row.audioText, row.visualText]),
    [["r1", "Recovered", "Wide"], ["r2", "Second", "Close"]]);
  assertRestored("Recovered");
});

test("a solo file draft whose words are already on disk restores nothing unsaved", async t => {
  openSolo(t, source());
  const base = sessionMergePorts().current();
  const file = await diskWith(t, base);
  assert.equal(await applyTakenDraft(draftOf({ file, base, mine: structuredClone(base) })), "nothing-unsaved");
  assert.equal(projectedSession(), true);
  assert.equal(unsavedChanges(), false);
  assertFormat4Editing(settleBeforeCapture);
});

test("a solo three-way draft merge keeps both edits, raises a conflict card and keeps the recovered copy", async t => {
  openSolo(t, source());
  const base = sessionMergePorts().current(), mine = structuredClone(base), disk = structuredClone(base);
  mine.rows[0].audioText = "Mine wins nowhere";
  mine.rows[1].visualText = "My visual";
  disk.rows[0].audioText = "Disk says otherwise";
  const file = await diskWith(t, disk);
  assert.equal(await applyTakenDraft(draftOf({ file, base, mine })), "merged");
  const doc = currentDocument();
  assert.equal(doc.rows[1].visualText, "My visual");
  const conflicts = doc.comments.filter(comment => comment.kind === "conflict");
  assert.deepEqual(conflicts.map(({ rowId, field }) => [rowId, field]), [["r1", "audioText"]]);
  assert.deepEqual([textOf(), conflicts[0].body].toSorted(), ["Disk says otherwise", "Mine wins nowhere"]);
  assert.ok((await labels(doc.docId)).includes("Your unsaved changes, recovered"));
  assertRestored(textOf());
  assert.equal(currentDocument().comments.filter(comment => comment.kind === "conflict").length, 1);
});

test("a solo version restore takes a backup, loads unsaved, and typing and Undo keep working", async t => {
  openSolo(t, source());
  const point = sessionMergePorts().current();
  point.title = "Earlier";
  point.rows[0].audioText = "Earlier words";
  const ticket = keepSnapshot("Earlier", point);
  await ticket.done;
  typeAt(splitCell(), 5, " unsaved");
  settleBeforeCapture();
  confirmSavedNow();
  const docId = currentDocument().docId, before = saveChanges(), generation = liveSession().generation();
  assert.equal(await restoreMergeSnapshot(ticket.id, { local: true }), "restored");
  const backups = (await historyOwner().listDocHistory(docId)).entries.filter(entry => entry.label === "Before restoring an earlier version");
  assert.equal(backups.length, 1);
  const backup = await historyOwner().getHistorySnapshot({ docId, id: backups[0].id });
  assert.match(JSON.stringify(backup), /Hello unsaved/);
  assert.equal(currentDocument().title, "Earlier");
  assert.equal(currentDocument().docId, docId);
  assert.ok(saveChanges() > before, "the restored version is waiting to be saved");
  assert.equal(liveSession().generation(), generation);
  assertRestored("Earlier words");
});

test("a solo version restore backs up narration typed while its backup is being written", { timeout: 5000 }, async t => {
  openSolo(t, source());
  const docId = currentDocument().docId;
  const earlier = keepSnapshot("Earlier", { ...source(), docId, title: "Earlier" });
  assert.equal((await earlier.done).stored, true);
  window.__historyTest.injectFault("delay-put");
  const restoring = restoreMergeSnapshot(earlier.id, { local: true });
  const later = globalThis.setTimeout;
  try {
    for (let i = 0; i < 25; i++) await new Promise(resolve => setImmediate(resolve));
    t.mock.method(globalThis, "setTimeout", (run, ms, ...args) => later(run, ms === 32 ? 10_000 : ms, ...args));
    const before = saveChanges();
    typeAt(splitCell(), 0, "x");
    assert.equal(splitCell().textContent, "xHello");
    assert.equal(currentDocument().rows[0].audioText, "Hello");
    assert.equal(saveChanges(), before);
  } finally {
    window.__historyTest.releaseDelayedPut();
  }
  assert.equal(await restoring, "restored");
  assert.equal(currentDocument().title, "Earlier");
  const { entries } = await historyOwner().listDocHistory(docId);
  const backups = await Promise.all(entries.filter(entry => entry.label === "Before restoring an earlier version")
    .map(entry => historyOwner().getHistorySnapshot({ docId, id: entry.id })));
  assert.ok(backups.some(snapshot => JSON.parse(snapshot.stateJson).rows[0].audioText === "xHello"),
    "the backup includes the narration visible before restore");
});

test("resuming a project keeps narration typed while the file is being read", async t => {
  openSolo(t, source());
  confirmSavedNow();
  const docId = currentDocument().docId;
  const next = migrateRows({ ...source(), title: "Resumed", docId: "d" + "3".repeat(32) });
  const file = createHeldFileHandle({ name: "resumed.splitpage", text: buildSplitpageFile(exportDocumentOf(next)) });
  file.holdOp("getFile", 1);
  const resuming = localFilesOwner().resumeFromHandle(file.handle);
  await file.arrivedAt("getFile");
  const later = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (run, ms, ...args) => later(run, ms === 32 ? 10_000 : ms, ...args));
  try {
    typeAt(splitCell(), 0, "x");
    assert.equal(splitCell().textContent, "xHello");
    assert.equal(currentDocument().rows[0].audioText, "Hello");
  } finally {
    file.releaseOp("getFile");
    await resuming;
  }
  assert.equal(currentDocument().title, "Resumed");
  const { entries } = await historyOwner().listDocHistory(docId);
  const point = entries.find(entry => entry.label === "Before opening resumed.splitpage");
  assert.ok(point, "the script edited during resume is in Version history");
  const snapshot = await historyOwner().getHistorySnapshot({ docId, id: point.id });
  assert.equal(JSON.parse(snapshot.stateJson).rows[0].audioText, "xHello");
});

for (const operation of ["resume", "resume a file that became plain Markdown", "reload an import", "reload a project"]) test("cannot " + operation + " while a word is being composed", async t => {
  openSolo(t, source());
  const next = migrateRows({ ...source(), title: "Replacement", docId: "d" + "5".repeat(32) });
  const resuming = operation.startsWith("resume");
  const project = operation === "resume" || operation === "reload a project";
  const file = project
    ? createHeldFileHandle({ name: "replacement.splitpage", text: buildSplitpageFile(exportDocumentOf(next)) })
    : resuming ? createHeldFileHandle({ name: "replacement.md", text: "# Replacement\n\nReplacement text." })
      : createHeldFileHandle({ name: "replacement.txt", text: "Replacement text." });
  if (!resuming) setHome(project ? "file" : "import", { handle: file.handle, name: file.handle.name, format: project ? "splitpage" : "txt" });
  if (resuming) localFileMenuControls().showResumeBanner(file.handle);
  else fileConflicts().show({ kind: project ? "project" : "import", fileName: file.handle.name, current: null });
  const prompt = document.getElementById(resuming ? "resume-banner" : "file-conflict-modal");
  const button = document.getElementById(resuming ? "resume-continue" : "file-conflict-reload");
  const toasts = document.getElementById("toast-host");
  toasts.textContent = "";
  const finished = /finish|typing|composition/i;
  const turnsUntil = async (ready) => {
    for (let i = 0; i < 100 && !ready(); i++) await new Promise(resolve => setImmediate(resolve));
  };
  file.holdOp("getFile", 1);
  button.click();
  await file.arrivedAt("getFile");
  const endComposition = compose(splitCell(), "字");
  try {
    file.releaseOp("getFile");
    await turnsUntil(() => finished.test(toasts.textContent));
    assert.equal(currentDocument().title, "Solo");
    assert.equal(splitCell().textContent, "Hello字");
    assert.match(toasts.textContent, finished);
    assert.equal(prompt.hidden, false);
  } finally {
    endComposition();
  }
  button.click();
  await turnsUntil(() => prompt.hidden && currentDocument().title.toLowerCase() === "replacement");
  assert.equal(currentDocument().title.toLowerCase(), "replacement");
  assert.equal(prompt.hidden, true);
});

const dataFor = {
  md: text => text,
  txt: text => text,
  csv: text => "Visual,Audio\nWide," + text,
  docx: text => buildDocx(exportDocumentOf(migrateRows({ title: "Draft", rows: [{ id: "r1", visualText: "Wide", audioText: text }] })))
};

async function openThenReload(format, data) {
  const { handle } = createHeldFileHandle({ name: "draft." + format, text: data("First") });
  await openDocument({ kind: "file", file: await handle.getFile(), handle });
  const opened = { id: currentDocument().rows[0].id, lifetime: saveDocumentLifetime(), epoch: liveSession().epoch() };
  return { opened, reload: async () => {
    confirmSavedNow();
    setHome("import", { handle, name: handle.name, format, inPlace: true });
    handle.getFile = async () => new File([data("Second")], handle.name);
    await localFilesOwner().reloadFileFromDisk();
    return currentDocument().rows[0].id;
  } };
}

for (const [format, data] of Object.entries(dataFor)) test("solo ." + format + " stays editable after opening as new and after reloading in place", async t => {
  openSolo(t, source(), { format4: false });
  await (await openThenReload(format, data)).reload();
  const legacyUnsaved = unsavedChanges();
  openSolo(t, source());
  const before = saveDocumentLifetime();
  const { opened, reload } = await openThenReload(format, data);
  assert.notEqual(opened.lifetime, before);
  assert.equal(projectedSession(), true);
  assertFormat4Editing(settleBeforeCapture, opened.id);
  const id = await reload();
  assert.deepEqual([textOf(id), splitCell(id).textContent], ["Second", "Second"]);
  assert.equal(saveDocumentLifetime(), opened.lifetime);
  assert.equal(liveSession().epoch(), opened.epoch);
  assert.equal(unsavedChanges(), legacyUnsaved);
  assert.equal(sharedUndoRoute().actions.undo().empty, true);
  assertFormat4Editing(settleBeforeCapture, id);
  assert.equal(unsavedChanges(), true);
});
const absorbs = {
  disk: next => noteDiskUpdate(next),
  reload: next => noteReload({ title: next.title, rows: next.rows }),
  recovery: next => noteRecovery(next)
};

const bindFailure = t => {
  const rows = document.getElementById("rows"), real = rows.setAttribute;
  let failures = 0;
  t.mock.method(rows, "setAttribute", function (name, value) {
    if (name === "data-native-shared-input" && projectedSession() && currentDocument() === null && !failures++) throw new Error("bind unavailable");
    return real.call(this, name, value);
  });
  return () => failures;
};

const replacementFailure = t => {
  let failures = 0;
  t.after(onDocumentReplaced(() => { if (projectedSession() && !failures++) throw new Error("listener unavailable"); }));
  return () => failures;
};

for (const [stage, arm] of [["binding the editor", bindFailure], ["announcing the swap", replacementFailure]]) {
  for (const [kind, absorb] of Object.entries(absorbs)) test("a solo " + kind + " that fails while " + stage + " falls back to legacy editing with one change", t => {
    openSolo(t, source());
    const lifetime = saveDocumentLifetime(), epoch = liveSession().epoch(), heard = [], local = [];
    t.after(onSessionChange(change => heard.push(change.kind)));
    t.after(liveSession().subscribe(change => local.push(change.kind)));
    const errors = t.mock.method(console, "error", () => {});
    const failures = arm(t);
    absorb({ ...source(), title: "Fallback" });
    t.mock.restoreAll();
    assert.ok(failures() >= 1, "the failure was reached after the owners were swapped");
    assert.match(String(errors.mock.calls[0].arguments[0]), /Solo Format 4 open failed/);
    assert.equal(currentDocument().title, "Fallback");
    assert.deepEqual(heard, [kind]);
    assert.deepEqual(local, [kind]);
    assert.equal(saveDocumentLifetime(), lifetime);
    assert.equal(liveSession().epoch(), epoch + (kind === "recovery" ? 1 : 0));
    assertLegacyEditing();
  });
}

test("a solo disk update that fails during Undo setup is announced once and falls back to legacy editing", t => {
  openSolo(t, source());
  const heard = [], undo = undoOwner(), real = undo.adopt;
  t.after(onSessionChange(change => heard.push(change.kind)));
  t.mock.method(console, "error", () => {});
  let failures = 0;
  t.mock.method(undo, "adopt", function (...args) {
    if (projectedSession() && !failures++) throw new Error("history unavailable");
    return real.apply(this, args);
  });
  noteDiskUpdate({ ...source(), title: "Fallback" });
  t.mock.restoreAll();
  assert.equal(failures, 1);
  assert.equal(currentDocument().title, "Fallback");
  assert.deepEqual(heard, ["disk"]);
  assertLegacyEditing();
});

test("a solo disk update that fails after Undo setup during initial hydration rolls back once and falls back to legacy editing", t => {
  openSolo(t, source());
  const heard = [], undo = undoOwner(), realAdopt = undo.adopt;
  t.after(onSessionChange(change => heard.push(change.kind)));
  t.mock.method(console, "error", () => {});
  let adoptedNull = false, failedHydration = 0;
  const realFreeze = Object.freeze;
  t.mock.method(undo, "adopt", function (...args) {
    if (args[0] === null) adoptedNull = true;
    return realAdopt.apply(this, args);
  });
  t.mock.method(Object, "freeze", function (value) {
    if (adoptedNull && !failedHydration && value && typeof value === "object" && "title" in value && value.title === "HydrateFail") {
      failedHydration++;
      throw new Error("hydration failed");
    }
    return realFreeze.call(Object, value);
  });
  noteDiskUpdate({ ...source(), title: "HydrateFail" });
  t.mock.restoreAll();
  assert.equal(failedHydration, 1);
  assert.equal(projectedSession(), false);
  assert.equal(sharedUndoRoute(), null);
  assert.equal(currentDocument().title, "HydrateFail");
  assert.deepEqual(heard, ["disk"]);
  assertLegacyEditing();
});

const interrupted = {
  recovery: { run: () => noteRecovery({ ...source(), title: "Arrived" }), audio: "Hello" },
  reload: { run: () => noteReload({ title: "Arrived", rows: [{ id: "r1", audioText: "Reloaded" }] }), audio: "Reloaded" },
  merge: { run: () => {
    const base = sessionMergePorts().current(), theirs = structuredClone(base);
    theirs.title = "Arrived";
    assert.ok(applyMerge({ mine: sessionMergePorts().current(), base, theirs, newBase: theirs, noAutoSave: true }).result);
  }, audio: "Hello" }
};

for (const [name, { run, audio }] of Object.entries(interrupted)) test("a solo " + name + " during an IME composition clears the composed text quietly", t => {
  openSolo(t, source());
  const notes = t.mock.method(console, "error", () => {});
  const end = compose(splitCell(), "!");
  assert.equal(splitCell().textContent, "Hello!");
  assert.doesNotThrow(run);
  assert.equal(projectedSession(), true);
  assert.equal(currentDocument().title, "Arrived");
  assert.deepEqual([textOf(), splitCell().textContent], [audio, audio]);
  end();
  settleBeforeCapture();
  assert.deepEqual([textOf(), splitCell().textContent], [audio, audio]);
  assert.deepEqual(notes.mock.calls.map(call => call.arguments), []);
  assertFormat4Editing(settleBeforeCapture);
});

test("solo attribution is silent, settling an absorb keeps the generation, and a noted edit dirties one step", t => {
  openSolo(t, source());
  const heard = [];
  t.after(onSessionChange(change => heard.push([change.kind, change.changes.whole])));
  typeAt(splitCell(), 0, "Z");
  settleBeforeCapture();
  const steps = sharedUndoRoute().actions.sizes?.();
  confirmSavedNow();
  heard.length = 0;
  preferences().setCommentAuthor("Ada");
  t.after(() => { preferences().setCommentAuthor(""); preferences().setMyColor(null); });
  const generation = liveSession().generation();
  preferences().setMyColor("#80BDFB");
  let seq = saveChanges();
  assert.equal(stampDocument({ name: "attribute", plan: () => ({
    changes: changeSet({ docFields: ["personColors"] }), apply: live => { live.personColors = { Ada: "#80BDFB" }; }
  }) }).kind, "applied");
  assert.equal(currentDocument().personColors.Ada, "#80BDFB");
  assert.deepEqual([saveChanges(), unsavedChanges()], [seq, false], "a colour stamp alone is nothing to save");
  for (const kind of ["disk", "recovery", "reload"]) {
    noteAbsorbedDirty(kind);
    assert.equal(saveChanges(), ++seq);
    assert.equal(unsavedChanges(), true);
    assert.equal(liveSession().generation(), generation);
  }
  assert.deepEqual(heard, []);
  confirmSavedNow();
  seq = saveChanges();
  noteSessionEdit(changeSet({ docFields: ["title"] }));
  assert.equal(liveSession().generation(), generation + 1);
  assert.equal(saveChanges(), seq + 1);
  assert.equal(unsavedChanges(), true);
  assert.deepEqual(heard, [["edit", false]]);
  assert.deepEqual(sharedUndoRoute().actions.sizes?.(), steps);
  assert.equal(sharedUndoRoute().actions.undo().ok, true);
  assert.equal(textOf(), "Hello", "Undo still reaches the typing, not a stamp");
  assert.equal(currentDocument().personColors.Ada, "#80BDFB");
});
