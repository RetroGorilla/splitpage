import "./_dom.mjs";
import { soloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { nativeEditorRecords } from "../bootstrap/wiring/shared-session.ts";
import { replaceNarration as edit, runOnBothEditors } from "./_m4-solo.mjs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { saveBusy, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import {
  createGates,
  createHeldDesktop,
  createHeldFileHandle,
  mockClock,
  rightToday
} from "./_m4-matrix.mjs";
import { documentLocation } from "../bootstrap/wiring/location-owner.ts";
import { adoptReplacement, mergeBase, currentDocument, projectedSession } from "../bootstrap/wiring/session-owner.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { exportAssetsNow } = await import("../adapters/formats/export-assets.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { buildDocx } = await import("../adapters/formats/docx.ts");
const { closeImportModal, openImportModal } = (await import("../bootstrap/wiring/imports.ts")).importControls();
const { zipRead } = await import("../adapters/formats/zip.ts");
const { createMemoryBackend, setBackend: setBlobBackend } = await import("../adapters/storage/02c-blobs.ts");
const { noteSessionEdit } = await import("../bootstrap/wiring/session-owner.ts");
const { autoSavePolicy, confirmSavedNow, fileConflicts, requestSave, saveDoc, savesWaiting, setAutoSaveEnabled } = await import("../bootstrap/wiring/save-owners.ts");
const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
const flushEdits = () => undoOwner().flush();
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { localFileMenuControls, localFilesOwner, importSavingOwner } = await import("../bootstrap/wiring/local-files.ts");
const homeModule = await import("../bootstrap/wiring/location-owner.ts");
const { openPrompterInBrowser } = await import("../bootstrap/wiring/desktop-owners.ts");
const { makeDesktopHandle } = await import("../adapters/desktop/desktop-handle.ts");
const { keepSnapshot, openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { historyOwner } = await import("../bootstrap/wiring/history.ts");
const { restoreSnapshotFromCard } = await import("../bootstrap/wiring/history-panel.ts");
const { cloneState } = await import("../core/document/clone.ts");
const { startNewScript } = await import("../bootstrap/wiring/file-menu-controls.ts");
const { applyTakenDraft } = await import("../bootstrap/wiring/drafts.ts");

after(closeApp);

const ID = (letter) => "d" + letter.repeat(32);

function script(title, extra) {
  return migrateRows(Object.assign({
    schema: 5, title: title, docId: ID("4"),
    rows: [
      { id: "r1", visualText: "Wide", audioText: "One.", status: "todo" },
      { id: "r2", visualText: "Close", audioText: "Two.", status: "todo" }
    ]
  }, extra || {}));
}

function splitpageFile(doc, name) {
  return new File([buildSplitpageFile(exportDocumentOf(doc))], name || "m4.splitpage", { lastModified: 1 });
}

function heldFile(doc, name) {
  return createHeldFileHandle({ name: name || "held.splitpage", text: buildSplitpageFile(exportDocumentOf(doc)), lastModified: 1000 });
}

function useDocument(doc) {
  adoptReplacement(doc);
  assert.equal(projectedSession(), soloFormat4Enabled());
  flushEdits();
  confirmSavedNow();
  return doc;
}

async function openFrom(target) {
  useDocument(script("Placeholder"));
  await openDocument({ kind: "file", file: await target.handle.getFile(), handle: target.handle, options: { skipSnapshot: true, silent: true } });
  assert.equal(homeModule.currentHome().kind, "file", "the document is open from the file");
  assert.equal(homeModule.currentHome().handle, target.handle, "and its home holds the file's handle");
}

function attachImage(letter) {
  const row = currentDocument().rows[0];
  const imageRef = { sha256: letter.repeat(64), width: 4, height: 4, mime: "image/png" };
  if (!soloFormat4Enabled()) {
    row.imageRef = imageRef;
    return;
  }
  assert.equal(nativeEditorRecords().gallery(row.id, "", target => {
    target.imageRef = imageRef;
    return true;
  }).changed, true);
}

async function turns(count) {
  for (let turn = 0; turn < (count || 40); turn++) await new Promise((resolve) => setImmediate(resolve));
}

// why: the script's own redraw reads the picture too, and holding that read starts the test before a file is chosen
function holdSavesPictureRead(gates) {
  let chosen = false;
  attachImage("b");
  gates.hold("blob.get");
  setBlobBackend({ ...createMemoryBackend(), get: async () => { if (chosen) await gates.pass("blob.get"); return null; } });
  return async () => {
    await turns();
    chosen = true;
  };
}

const abortError = () => new DOMException("The user aborted a request.", "AbortError");

function withHeldDesktop(options) {
  const fake = window.__desktopTest.makeFakeBackend(options);
  const held = createHeldDesktop(fake);
  window.__desktopTest.setBackend(held.desktop);
  return { fake: fake, held: held };
}

async function openFromDesktop(fake, doc) {
  const picked = await fake.saveFileDialog({ suggestedName: "disk.splitpage" });
  await fake.writeFile(picked.id, new TextEncoder().encode(buildSplitpageFile(exportDocumentOf(doc))));
  const handle = makeDesktopHandle(picked);
  useDocument(script("Placeholder"));
  await openDocument({ kind: "file", file: await handle.getFile(), handle: handle, options: { skipSnapshot: true, silent: true } });
  assert.equal(homeModule.currentHome().kind, "file", "the document is open from the desktop file");
  return picked;
}

function beat(run) {
  return runOnBothEditors(async t => {
    mockClock(t);
    setAutoSaveEnabled(false);
    try {
      await run(t);
    } finally {
      delete window.showSaveFilePicker;
      window.__desktopTest.restoreBackend();
      setBlobBackend(null);
      fileConflicts().close();
      document.getElementById("save-error-banner").hidden = true;
      setHome("none");
    }
  });
}

function setHome(kind, fields) {
  return homeModule.setHome(kind, fields);
}

function homeRecord() {
  const h = homeModule.currentHome();
  return { record: h, kind: h.kind, name: h.name, handle: h.handle, lastModified: h.lastModified, diskBase: JSON.stringify(h.diskBase || null), dirty: h.dirty };
}

function observed() {
  return { docId: currentDocument().docId, rev: currentDocument().rev, base: JSON.stringify(mergeBase()), dirty: unsavedChanges(), home: homeRecord() };
}

function assertSame(before, who) {
  assert.equal(currentDocument().docId, before.docId, "the " + who + "'s document id is unchanged");
  assert.equal(currentDocument().rev, before.rev, "the " + who + "'s rev is unchanged");
  assert.equal(JSON.stringify(mergeBase()), before.base, "the " + who + "'s baseline is unchanged");
  assert.equal(unsavedChanges(), before.dirty, "the " + who + "'s dirty state is unchanged");
  const now = homeRecord();
  assert.equal(now.record, before.home.record, "the " + who + "'s home is the same record");
  assert.equal(now.lastModified, before.home.lastModified, "the " + who + "'s home keeps its timestamp");
  assert.equal(now.diskBase, before.home.diskBase, "the " + who + "'s home keeps its disk baseline");
  assert.equal(now.handle, before.home.handle, "the " + who + "'s home keeps its handle");
}

function writers(...targets) {
  return targets.reduce((n, t) => n + t.calls.filter((c) => c === "createWritable").length, 0);
}

rightToday("F1", "a file save that fails after its document was replaced leaves the replacement alone", beat(async () => {
  const target = heldFile(script("Saving", { docId: ID("1") }));
  await openFrom(target);
  edit("Typed before the save.");
  target.holdOp("close");
  const saving = saveDoc();
  await target.arrivedAt("close");
  await openDocument({ kind: "file", file: splitpageFile(script("Replacement", { docId: ID("2"), rev: 7 }), "other.splitpage"), handle: null, options: { skipSnapshot: true, silent: true } });
  assert.equal(currentDocument().title, "Replacement", "the document was replaced");
  assert.equal(currentDocument().rev, 7, "the replacement opened with its own rev");
  const before = observed();
  target.failNext("close", new Error("disk full"));
  target.releaseOp("close");
  await saving;
  assert.equal(target.commits.length, 0, "the failed write stored nothing");
  assertSame(before, "replacement");
}));

rightToday("F1-abort", "a Save As picker that is cancelled after its document was replaced leaves the replacement alone", beat(async () => {
  const picks = createGates();
  window.showSaveFilePicker = async () => {
    await picks.pass("picker");
    throw abortError();
  };
  useDocument(script("Saving as", { docId: ID("1") }));
  edit("Typed before the dialog.");
  picks.hold("picker");
  const saving = saveDoc({ saveAs: true });
  await picks.arrived("picker");
  await openDocument({ kind: "file", file: splitpageFile(script("Replacement", { docId: ID("2"), rev: 7 }), "other.splitpage"), handle: null, options: { skipSnapshot: true, silent: true } });
  assert.equal(currentDocument().title, "Replacement", "the document was replaced");
  assert.equal(currentDocument().rev, 7, "the replacement opened with its own rev");
  const before = observed();
  picks.release("picker");
  await saving;
  assertSame(before, "replacement");
}));

rightToday("F1-dialog", "a desktop save dialog that is cancelled after its document was replaced leaves the replacement alone", beat(async () => {
  const { fake, held } = withHeldDesktop();
  useDocument(script("Saving as", { docId: ID("1") }));
  edit("Typed before the dialog.");
  held.holdOp("saveFileDialog");
  const saving = saveDoc();
  await held.arrivedAt("saveFileDialog");
  await openDocument({ kind: "file", file: splitpageFile(script("Replacement", { docId: ID("2"), rev: 7 }), "other.splitpage"), handle: null, options: { skipSnapshot: true, silent: true } });
  assert.equal(currentDocument().title, "Replacement", "the document was replaced");
  assert.equal(currentDocument().rev, 7, "the replacement opened with its own rev");
  const before = observed();
  fake._cancelNextSave = true;
  held.releaseOp("saveFileDialog");
  await saving;
  assertSame(before, "replacement");
}));

rightToday("F1-done", "a file save that completes after its document was replaced writes its own file and touches nothing in the replacement", beat(async () => {
  const target = heldFile(script("Saving", { docId: ID("1") }));
  await openFrom(target);
  edit("Typed before the save.");
  target.holdOp("close");
  const saving = saveDoc();
  await target.arrivedAt("close");
  await openDocument({ kind: "file", file: splitpageFile(script("Replacement", { docId: ID("2"), rev: 7 }), "other.splitpage"), handle: null, options: { skipSnapshot: true, silent: true } });
  const before = observed();
  target.releaseOp("close");
  await saving;
  assert.equal(target.commits.length, 1, "the old document's file was written once");
  assert.ok(target.text().includes("Typed before the save."), "with the old document's text");
  assertSame(before, "replacement");
}));

async function assertReopenWaits(reopen, release, landedStamp) {
  document.getElementById("toast-host").textContent = "";
  let opened = false;
  const reopening = reopen().then(() => { opened = true; });
  try {
    await turns(30);
    assert.equal(opened, false, "the reopen waits for the write to the same file");
    assert.equal(currentDocument().rows[0].audioText, "Typed before the save.", "nothing was opened over the saving script");
  } finally {
    release();
  }
  await reopening;
  assert.equal(currentDocument().docId, ID("3"), "the reopened document has the same id");
  assert.equal(currentDocument().rows[0].audioText, "Typed before the save.", "the reopen read what the save wrote");
  assert.equal(unsavedChanges(), false, "the reopened script is clean");
  assert.equal(JSON.parse(JSON.stringify(mergeBase())).rows[0].audioText, "Typed before the save.", "its baseline is the saved text");
  assert.equal(homeModule.currentHome().lastModified, await landedStamp(), "its stamp is the write's");
  assert.doesNotMatch(document.getElementById("toast-host").textContent, /finished after you reopened it/);
  edit("Typed after the reopen.");
  assert.deepEqual(await requestSave({ kind: "save" }), { kind: "saved", acknowledged: true }, "the next Save is not a conflict");
}

rightToday("F2", "reopening a file while its save is still writing waits for that write, then opens what it wrote", beat(async () => {
  const target = heldFile(script("Same id", { docId: ID("3") }));
  await openFrom(target);
  edit("Typed before the save.");
  target.holdOp("close");
  const saving = requestSave({ kind: "save" });
  await target.arrivedAt("close");
  const stale = await target.handle.getFile();
  await assertReopenWaits(
    () => openDocument({ kind: "file", file: stale, handle: target.twin(), options: { skipSnapshot: true, silent: true } }),
    () => target.releaseOp("close"),
    () => target.lastModified());
  assert.deepEqual(await saving, { kind: "saved", acknowledged: true }, "the save finished as an ordinary save");
  assert.equal(target.commits.length, 2);
}));

rightToday("F2-desktop", "reopening a desktop file under a new id while its save is still writing waits for that write, then opens what it wrote", beat(async () => {
  const { fake, held } = withHeldDesktop();
  const picked = await openFromDesktop(fake, script("Same id", { docId: ID("3") }));
  edit("Typed before the save.");
  held.holdOp("writeFile");
  const saving = requestSave({ kind: "save" });
  await held.arrivedAt("writeFile");
  const again = makeDesktopHandle({ id: fake._reopen(picked.id), name: "disk.splitpage" });
  const stale = await again.getFile();
  await assertReopenWaits(
    () => openDocument({ kind: "file", file: stale, handle: again, options: { skipSnapshot: true, silent: true } }),
    () => held.releaseOp("writeFile"),
    async () => (await fake.statFile(picked.id)).lastModified);
  assert.deepEqual(await saving, { kind: "saved", acknowledged: true });
  assert.equal(homeModule.currentHome().handle, again, "the reopened file is the home");
}));

rightToday("F2-other", "control: opening a different file while a save is writing does not wait for it", beat(async () => {
  const target = heldFile(script("Saving", { docId: ID("3") }));
  const other = heldFile(script("Other", { docId: ID("5") }), "other.splitpage");
  await openFrom(target);
  edit("Typed before the save.");
  target.holdOp("close");
  const saving = requestSave({ kind: "save" });
  try {
    await target.arrivedAt("close");
    await openDocument({ kind: "file", file: await other.handle.getFile(), handle: other.handle, options: { skipSnapshot: true, silent: true } });
    assert.equal(currentDocument().title, "Other", "the other file opened at once");
  } finally {
    target.releaseOp("close");
  }
  assert.equal((await saving).kind, "obsolete");
  assert.ok(target.text().includes("Typed before the save."));
}));

rightToday("F2-restore", "a file save that lands after a history restore records its own write, so the next save is not a conflict and the merge base is what it wrote", beat(async () => {
  const target = heldFile(script("Restored", { docId: ID("3") }));
  await openFrom(target);
  const ticket = keepSnapshot("A point to go back to", cloneState(currentDocument()));
  await ticket.done;
  edit("A line the restore takes away.");
  target.holdOp("close");
  const saving = saveDoc();
  await target.arrivedAt("close");
  const card = document.createElement("button");
  card.setAttribute("data-id", ticket.id);
  assert.equal(await restoreSnapshotFromCard(card), "restored", "setup: the history version was restored while the save was writing");
  assert.equal(currentDocument().rows[0].audioText, "One.", "setup: the restore took the line away");
  const home = homeModule.currentHome();
  target.releaseOp("close");
  await saving;
  assert.ok(target.text().includes("A line the restore takes away."), "setup: the save wrote the version it captured");
  assert.equal(homeModule.currentHome(), home, "the restore kept the home record");
  assert.equal(home.lastModified, target.lastModified(), "the home's timestamp is the one the landed write produced");
  assert.equal(home.diskBase.rows[0].audioText, "A line the restore takes away.", "the home's disk baseline is what the write put on disk");
  assert.equal(unsavedChanges(), true, "the restored version is still unsaved");
  edit("Two, revised after the restore.", 1);
  await saveDoc();
  assert.equal(fileConflicts().current(), null, "the next save is not taken for an outside change");
  assert.equal(target.commits.length, 2, "and it wrote the file");
  assert.ok(!target.text().includes("A line the restore takes away."), "the file now holds the restored version");
  assert.ok(target.text().includes("Two, revised after the restore."), "with the edit made after the restore");
  assert.equal(unsavedChanges(), false, "and the document is saved");
}));

async function restoreWhileSaving(target, afterClose) {
  await openFrom(target);
  const ticket = keepSnapshot("A point to go back to", cloneState(currentDocument()));
  await ticket.done;
  edit("A line the restore takes away.");
  target.holdOp("close");
  const saving = saveDoc();
  await target.arrivedAt("close");
  const card = document.createElement("button");
  card.setAttribute("data-id", ticket.id);
  assert.equal(await restoreSnapshotFromCard(card), "restored", "setup: the history version was restored while the save was writing");
  const home = homeModule.currentHome();
  afterClose();
  target.releaseOp("close");
  return { saving, home };
}

async function writeFromOutside(target, text) {
  const writable = await target.handle.createWritable();
  await writable.write(text);
  await writable.close();
}

async function nextSaveKeepsOutsideEdit(target, home) {
  const outside = target.text();
  edit("Two, revised after the restore.", 1);
  await saveDoc();
  assert.equal(target.text(), outside, "the outside change is still on disk after the next save");
  assert.notEqual(fileConflicts().current(), null, "and that save shows it as a conflict");
  assert.equal(home.lastModified, 1000, "the kept home still has the stamp from before the late save");
}

rightToday("F2-restore-outside", "a file save that lands after a history restore never takes another program's later stamp as its own", beat(async () => {
  const target = heldFile(script("Restored", { docId: ID("3") }));
  const { saving, home } = await restoreWhileSaving(target, () => target.holdOp("getFile"));
  await target.arrivedAt("getFile");
  await writeFromOutside(target, "Written by another program.");
  target.releaseOp("getFile");
  await saving;
  await nextSaveKeepsOutsideEdit(target, home);
}));

rightToday("F2-restore-unstamped", "a file save that lands after a history restore and cannot read its stamp back keeps the next save's disk check", beat(async () => {
  const target = heldFile(script("Restored", { docId: ID("3") }));
  const { saving, home } = await restoreWhileSaving(target, () => target.failNext("getFile", new Error("read back failed")));
  await saving;
  await writeFromOutside(target, "Written by another program.");
  await nextSaveKeepsOutsideEdit(target, home);
}));

rightToday("F2-restore-zero-stamp", "a file save that reads back its own text with timestamp zero keeps the next save's disk check after a history restore", beat(async (t) => {
  const target = heldFile(script("Restored", { docId: ID("3") }));
  const { saving, home } = await restoreWhileSaving(target, () => {
    const getFile = target.handle.getFile;
    t.mock.method(target.handle, "getFile", async () => {
      const file = await getFile();
      return target.commits.length === 1 ? new File([file], file.name, { lastModified: 0 }) : file;
    });
  });
  await saving;
  assert.ok(target.text().includes("A line the restore takes away."));
  await writeFromOutside(target, "Written by another program.");
  await nextSaveKeepsOutsideEdit(target, home);
}));

rightToday("F3", "a Save As that is cancelled or fails leaves Save's target and the document id as they were", beat(async () => {
  const target = heldFile(script("Saved as", { docId: ID("1") }));
  await openFrom(target);
  edit("Typed before Save As.");
  const before = observed();

  window.showSaveFilePicker = async () => { throw abortError(); };
  await saveDoc({ saveAs: true });
  assertSame(before, "document after a cancelled Save As");
  assert.equal(target.commits.length, 0, "a cancelled Save As wrote nothing");

  const copy = createHeldFileHandle({ name: "copy.splitpage" });
  copy.failNext("close", new Error("disk full"));
  window.showSaveFilePicker = async () => copy.handle;
  await saveDoc({ saveAs: true });
  assertSame(before, "document after a failed Save As");
  assert.equal(copy.commits.length, 0, "a failed Save As stored nothing");
  assert.equal(target.commits.length, 0, "and Save's file was not written");

  const { fake } = withHeldDesktop();
  delete window.showSaveFilePicker;
  fake._cancelNextSave = true;
  useDocument(script("Desktop", { docId: ID("1") }));
  documentLocation().markWrittenOut(true);
  edit("Typed before the dialog.");
  const desktopBefore = observed();
  await saveDoc({ saveAs: true });
  assertSame(desktopBefore, "document after a cancelled desktop dialog");
}));

rightToday("F4", "an edit during the write leaves the document dirty, and the file holds the bytes without it", beat(async () => {
  const target = heldFile(script("Edited during", { docId: ID("1") }));
  await openFrom(target);
  edit("Typed before the save.");
  target.holdOp("write");
  const saving = saveDoc();
  await target.arrivedAt("write");
  edit("Typed during the write.");
  target.releaseOp("write");
  await saving;
  assert.equal(target.commits.length, 1, "the file was written once");
  assert.ok(target.text().includes("Typed before the save."), "the file holds what was captured");
  assert.ok(!target.text().includes("Typed during the write."), "and not the edit made during the write");
  assert.equal(unsavedChanges(), true, "the document is still unsaved");
  assert.equal(currentDocument().rows[0].audioText, "Typed during the write.", "the edit is still on screen");
}));

rightToday("F5-one", "a save with nothing else running writes once", beat(async () => {
  const target = heldFile(script("Alone", { docId: ID("1") }));
  await openFrom(target);
  edit("Typed once.");
  await saveDoc();
  assert.equal(writers(target), 1, "one writer was opened");
  assert.equal(unsavedChanges(), false, "and the document is saved");
}));

async function firstSaveInFlight() {
  const target = heldFile(script("Direct callers", { docId: ID("5") }));
  await openFrom(target);
  edit("First save's text.");
  target.holdOp("write");
  document.getElementById("btn-save").click();
  await target.arrivedAt("write");
  assert.equal(saveBusy(), true, "the first save is in flight");
  edit("Second save's text.");
  return target;
}

async function finishSaves(target, others) {
  target.gates.releaseAll("file.write");
  await turns(80);
  const files = [target].concat(others || []);
  files.forEach((t) => t.gates.releaseAll("file.write"));
  await turns(80);
  // why: the waiting save hashes the file off the event loop, so it can still be running when the turns run out
  while (saveBusy()) {
    files.forEach((t) => t.gates.releaseAll("file.write"));
    await turns(1);
  }
}

function assertEndsWithLaterSave(target, copy) {
  const file = homeModule.currentHome().handle === copy.handle ? copy : target;
  assert.ok(file.text().includes("Second save's text."), "the file ends with the later save's text");
}

function directCaller(id, title, trigger) {
  rightToday(id, title, beat(async () => {
    const target = await firstSaveInFlight();
    const copy = createHeldFileHandle({ name: "copy.splitpage" });
    window.showSaveFilePicker = async () => copy.handle;
    await trigger(target);
    await turns(60);
    assert.equal(writers(target, copy), 1, "no second writer was opened while the first save was writing");
    await finishSaves(target, [copy]);
    assertEndsWithLaterSave(target, copy);
  }));
}

directCaller("F5-retry", "the save-error retry waits for the save that is running", async () => {
  document.getElementById("save-error-retry").click();
});

directCaller("F5-overwrite", "the conflict overwrite waits for the save that is running", async () => {
  fileConflicts().show({ fileName: "held.splitpage", current: null, kind: "project" });
  document.getElementById("file-conflict-overwrite").click();
});

directCaller("F5-copy", "the conflict copy waits for the save that is running", async () => {
  fileConflicts().show({ fileName: "held.splitpage", current: null, kind: "project" });
  document.getElementById("file-conflict-copy").click();
});

rightToday("F5-stale", "overlapping saves never leave the file older than the document says it is saved", beat(async () => {
  const target = await firstSaveInFlight();
  document.getElementById("save-error-retry").click();
  await turns(60);
  await finishSaves(target);
  assert.ok(unsavedChanges() || target.text().includes(currentDocument().rows[0].audioText), "the document is not marked saved while its file holds older text");
}));

rightToday("F5-prompter", "the prompter's save waits for the save that is running", beat(async () => {
  const { fake, held } = withHeldDesktop();
  await openFromDesktop(fake, script("Prompter", { docId: ID("6") }));
  edit("First save's text.");
  held.holdOp("writeFile");
  document.getElementById("btn-save").click();
  await held.arrivedAt("writeFile");
  edit("Second save's text.");
  const prompting = openPrompterInBrowser();
  await turns(60);
  assert.equal(held.calls.filter((c) => c.op === "writeFile").length, 1, "no second write was started while the first save was writing");
  held.gates.releaseAll("desktop.writeFile");
  await prompting;
  await turns(40);
  assert.ok(new TextDecoder().decode((await fake.readFile(homeModule.currentHome().handle._desktopId)).bytes).includes("Second save's text."), "the file ends with the later save's text");
}));

rightToday("F5-saveas", "a save asked for while a Save As is writing its new file waits for it", beat(async () => {
  const copy = createHeldFileHandle({ name: "copy.splitpage" });
  window.showSaveFilePicker = async () => copy.handle;
  useDocument(script("Saving as", { docId: ID("5") }));
  edit("First save's text.");
  copy.holdOp("write");
  const saving = saveDoc({ saveAs: true });
  await copy.arrivedAt("write");
  assert.equal(homeModule.currentHome().kind, "none", "setup: the new file becomes the home only when the Save As lands");
  edit("Second save's text.");
  document.getElementById("save-error-retry").click();
  await turns(60);
  assert.equal(writers(copy), 1, "no second writer was opened while the Save As was writing");
  copy.gates.releaseAll("file.write");
  await saving;
  await turns(80);
  copy.gates.releaseAll("file.write");
  await turns(80);
  assert.ok(copy.text().includes("Second save's text."), "the file ends with the later save's text");
  assert.equal(unsavedChanges(), false, "and the document is saved");
}));

rightToday("F5-saveas-failed", "after a Save As that moved to its new file fails, saves of the original file still wait for each other", beat(async () => {
  const target = heldFile(script("Saving as", { docId: ID("5") }));
  await openFrom(target);
  const copy = createHeldFileHandle({ name: "copy.splitpage" });
  window.showSaveFilePicker = async () => copy.handle;
  edit("First save's text.");
  copy.holdOp("close");
  copy.failNext("close", new Error("disk full"));
  const savingAs = saveDoc({ saveAs: true });
  await copy.arrivedAt("close");
  assert.equal(homeModule.currentHome().handle, target.handle, "setup: Save stays on the original file until the Save As lands");
  document.getElementById("save-error-retry").click();
  await turns(20);
  target.holdOp("write");
  copy.releaseOp("close");
  await savingAs;
  assert.equal(homeModule.currentHome().handle, target.handle, "setup: the failed Save As put Save back on the original file");
  await target.arrivedAt("write");
  edit("Second save's text.");
  document.getElementById("save-error-retry").click();
  await turns(60);
  assert.equal(writers(target), 1, "no second writer was opened on the original file while the first was writing");
  await finishSaves(target);
  assert.ok(target.text().includes("Second save's text."), "the file ends with the later save's text");
}));

async function assertBeforeOpening(docId, name, text) {
  await window.__historyTest.idle();
  const history = await historyOwner().listDocHistory(docId);
  const snapshot = history.entries.find(entry => entry.label === "Before opening " + name);
  assert.ok(snapshot, "Version History kept the script before opening " + name);
  const stored = await historyOwner().getHistorySnapshot({ docId, id: snapshot.id });
  assert.ok(stored, "Version History can read the saved snapshot");
  assert.equal(JSON.parse(stored.stateJson).rows[0].audioText, text);
}

rightToday("F5-saveas-reopen-original", "reopening the original during a picker leaves only the newer Save As writing the copy", beat(async () => {
  const fake = window.__desktopTest.makeFakeBackend({ history: true });
  const original = await fake.saveFileDialog({ suggestedName: "original.splitpage" });
  const copy = await fake.saveFileDialog({ suggestedName: "copy.splitpage" });
  const docId = ID("e");
  const write = fake.writeFile.bind(fake);
  await write(original.id, new TextEncoder().encode(buildSplitpageFile(exportDocumentOf(script("Original", { docId })))));
  const older = "Older text before reopening the original.";
  const newer = "Newer text after reopening the original.";
  const gates = createGates();
  gates.hold("picker");
  gates.hold("stale-write");
  const staleWrite = Promise.withResolvers();
  const commits = [];
  fake.saveFileDialog = async () => { await gates.pass("picker"); return copy; };
  fake.writeFile = async (id, data) => {
    const text = JSON.parse(new TextDecoder().decode(data)).rows[0].audioText;
    if (text === older) {
      staleWrite.resolve();
      await gates.pass("stale-write");
    }
    const result = await write(id, data);
    commits.push(text);
    return result;
  };
  window.__desktopTest.setBackend(fake);
  const openOriginal = async () => {
    const handle = makeDesktopHandle(original);
    await openDocument({ kind: "file", file: await handle.getFile(), handle, options: { silent: true } });
    assert.equal(currentDocument().docId, docId);
  };
  try {
    await openOriginal();
    edit(older);
    const stale = requestSave({ kind: "saveAs" });
    await gates.arrived("picker");
    await openOriginal();
    await assertBeforeOpening(docId, original.name, older);
    edit(newer);
    gates.release("picker");
    await Promise.race([stale, staleWrite.promise]);
    const latest = requestSave({ kind: "saveAs" });
    if (savesWaiting()) gates.releaseAll("stale-write");
    assert.deepEqual(await latest, { kind: "saved", acknowledged: true });
    gates.releaseAll("stale-write");
    const olderOutcome = await stale;
    assert.equal(document.getElementById("save-status").textContent, "Saved");
    const bytes = (await fake.readFile(copy.id)).bytes;
    assert.equal(JSON.parse(new TextDecoder().decode(bytes)).rows[0].audioText, newer, "the acknowledged save's text stays on disk");
    assert.deepEqual(commits, [newer], "the replaced script never writes any bytes");
    assert.equal(olderOutcome.kind, "cancelled");
  } finally {
    gates.releaseAll("picker");
    gates.releaseAll("stale-write");
  }
}));

for (const control of ["ordinary", "onto itself", "write fails", "picker cancelled", "typing", "reload", "autosave"]) {
  test("Save As control: " + control, { timeout: 6000 }, beat(async () => {
    const original = heldFile(script("Original", { docId: ID("d") }), "original.splitpage");
    const copy = createHeldFileHandle({ name: "copy.splitpage" });
    await openFrom(original);
    const home = homeModule.currentHome();
    edit("Captured text.");
    const gates = createGates();
    gates.hold("picker");
    const target = control === "onto itself" ? original : copy;
    window.showSaveFilePicker = async () => {
      await gates.pass("picker");
      if (control === "picker cancelled") throw abortError();
      return target.handle;
    };
    if (control === "write fails") copy.failNext("close", new Error("disk full"));
    const saving = requestSave({ kind: "saveAs" });
    let automatic;
    try {
      await gates.arrived("picker");
      if (control === "typing") edit("Later text.");
      if (control === "reload") {
        await localFilesOwner().reloadProjectFromDisk();
        assert.equal(currentDocument().rows[0].audioText, "One.");
      }
      if (control === "autosave") {
        setAutoSaveEnabled(true);
        edit("Autosaved text.");
        automatic = requestSave({ kind: "autosave" });
      }
    } finally {
      gates.releaseAll("picker");
    }
    const result = await saving;
    if (automatic) {
      assert.deepEqual(await automatic, { kind: "saved", acknowledged: true });
      assert.equal(copy.commits.length, 2);
      assert.equal(JSON.parse(new TextDecoder().decode(copy.commits[0].bytes)).rows[0].audioText, "Captured text.");
    }
    if (control === "write fails" || control === "picker cancelled") {
      assert.equal(result.kind, control === "write fails" ? "failed" : "cancelled");
      assert.equal(homeModule.currentHome(), home);
      assert.equal(unsavedChanges(), true);
      assert.equal(copy.commits.length + original.commits.length, 0);
    } else {
      assert.deepEqual(result, control === "reload" ? { kind: "obsolete", here: true } : { kind: "saved", acknowledged: true });
      assert.equal(homeModule.currentHome().handle, control === "reload" ? original.handle : target.handle);
      assert.equal(JSON.parse(target.text()).rows[0].audioText, automatic ? "Autosaved text." : "Captured text.");
      assert.equal(unsavedChanges(), control === "typing");
      if (control === "typing") assert.equal(currentDocument().rows[0].audioText, "Later text.");
    }
  }));
}

for (const stage of ["createWritable", "write"]) {
  test("Save As stops before commit when the browser " + stage + " resumes after replacement", { timeout: 6000 }, beat(async () => {
    const docId = ID("f");
    const original = heldFile(script("Original", { docId }), "original.splitpage");
    const copy = createHeldFileHandle({ name: "copy.splitpage" });
    const other = heldFile(script("Other script", { docId: ID("9") }), "other.splitpage");
    await openFrom(original);
    edit("Text from the replaced script.");
    window.showSaveFilePicker = async () => copy.handle;
    copy.holdOp(stage);
    const saving = requestSave({ kind: "saveAs" });
    try {
      await copy.arrivedAt(stage);
      await openDocument({ kind: "file", file: await other.handle.getFile(), handle: other.handle, options: { silent: true } });
      await assertBeforeOpening(docId, "other.splitpage", "Text from the replaced script.");
    } finally {
      copy.gates.releaseAll("file." + stage);
    }
    const outcome = await saving;
    assert.equal(copy.commits.length, 0);
    assert.equal(copy.calls.includes("write"), stage === "write");
    assert.equal(copy.calls.includes("close"), false);
    assert.equal(outcome.kind, "cancelled");
    assert.equal(homeModule.currentHome().handle, other.handle);
  }));
}

async function replaceUntitled(replacement, other, ticket) {
  if (replacement === "opening another file") {
    await openDocument({ kind: "file", file: await other.handle.getFile(), handle: other.handle, options: { silent: true } });
    assert.equal(homeModule.currentHome().handle, other.handle, "setup: the other file is open");
  } else if (replacement === "a new script") {
    assert.equal(startNewScript(), true, "setup: a new script replaced the document");
  } else if (replacement === "a history restore") {
    const card = document.createElement("button");
    card.setAttribute("data-id", ticket.id);
    assert.equal(await restoreSnapshotFromCard(card), "restored", "setup: the history version was restored");
  } else if (replacement === "a session restore") {
    const left = script("Left behind", { docId: ID("8") });
    left.rows[0].audioText = "Typed before the crash.";
    const draft = { header: { origin: { kind: "untitled" }, docIdWrittenOut: false, writtenAt: Date.now() - 60000 }, stateJson: JSON.stringify(left), ageMs: 60000 };
    assert.equal(await applyTakenDraft(draft), "applied", "setup: the unsaved work was restored");
  } else {
    assert.equal(replacement, "nothing");
  }
}

async function untitledSave(replacement, stage) {
  const docId = ID("7");
  setHome("none");
  useDocument(script("Untitled", { docId }));
  const ticket = keepSnapshot("A point to go back to", cloneState(currentDocument()));
  await ticket.done;
  edit("Text from the replaced script.");
  const copy = createHeldFileHandle({ name: "copy.splitpage" });
  const other = heldFile(script("Other script", { docId: ID("9") }), "other.splitpage");
  const gates = createGates();
  gates.hold("picker");
  window.showSaveFilePicker = async () => {
    if (!stage) await gates.pass("picker");
    return copy.handle;
  };
  if (stage) copy.holdOp(stage);
  const saving = requestSave({ kind: "save" });
  let before;
  try {
    if (stage) await copy.arrivedAt(stage);
    else await gates.arrived("picker");
    if (replacement !== "nothing") edit("Typed after Save was pressed.");
    await replaceUntitled(replacement, other, ticket);
    before = observed();
  } finally {
    gates.releaseAll("picker");
    if (stage) copy.gates.releaseAll("file." + stage);
  }
  return { outcome: await saving, copy, other, before };
}

for (const replacement of ["opening another file", "a new script", "a history restore", "a session restore"]) {
  test("an untitled script's Save keeps the captured text after " + replacement + " replaces it at the picker", { timeout: 6000 }, beat(async () => {
    const { outcome, copy, before } = await untitledSave(replacement, null);
    assert.deepEqual(outcome, { kind: "obsolete", here: false }, "the write belongs to the previous script");
    assert.deepEqual(copy.calls.filter((call) => call === "createWritable" || call === "write" || call === "close"), ["createWritable", "write", "close"]);
    assert.equal(JSON.parse(copy.text()).rows[0].audioText, "Text from the replaced script.");
    assertSame(before, "replacement");
  }));
}

for (const stage of ["assets", "createWritable", "write", "close"]) {
  const expected = stage === "close" ? "obsolete" : "cancelled";
  test("a first Save that ends " + expected + " after history restores during " + stage + " leaves no file home", { timeout: 6000 }, beat(async () => {
    await restoreDuringPickerWrite(stage, "save");
  }));
}

test("history restores the original home and disk stamp during Save As", { timeout: 6000 }, beat(async () => {
  await restoreDuringPickerWrite("write", "saveAs");
}));

test("a dirty first Save can finish during a history restore without giving the restore a file", { timeout: 6000 }, beat(async () => {
  await restoreDuringPickerWrite("write", "save", true);
}));

test("a picked file reopened after a history restore opens once the close already in progress has landed", { timeout: 6000 }, beat(async () => {
  setHome("none");
  useDocument(script("Untitled", { docId: ID("e") }));
  const ticket = keepSnapshot("A point to go back to", cloneState(currentDocument()));
  await ticket.done;
  const copy = heldFile(script("Existing file", { docId: ID("d") }), "picked.splitpage");
  window.showSaveFilePicker = async () => copy.handle;
  copy.holdOp("close");
  const saving = requestSave({ kind: "save" });
  let opening, opened = false;
  try {
    await copy.arrivedAt("close");
    await replaceUntitled("a history restore", null, ticket);
    assert.equal(homeModule.currentHome().kind, "none");
    opening = openDocument({ kind: "file", file: await copy.handle.getFile(), handle: copy.handle, options: { silent: true } }).then((done) => { opened = done; });
    await turns(40);
    assert.equal(opened, false, "the opening waits for the first close");
  } finally {
    copy.gates.releaseAll("file.close");
    await saving;
    await opening;
  }
  assert.equal((await saving).kind, "obsolete");
  assert.equal(opened, true);
  assert.equal(currentDocument().rows[0].audioText, JSON.parse(copy.text()).rows[0].audioText, "it reads what the first Save wrote");
  assert.equal(unsavedChanges(), false);
  edit("Typed in the reopened file.");
  assert.equal((await requestSave({ kind: "save" })).kind, "saved", "its own Save is not a conflict");
  assert.equal(JSON.parse(copy.text()).rows[0].audioText, "Typed in the reopened file.");
}));

async function restoreDuringPickerWrite(stage, kind, dirty = false) {
  const titled = kind === "saveAs";
  const original = heldFile(script("Original", { docId: ID("b") }), "original.splitpage");
  if (titled) await openFrom(original);
  else {
    setHome("none");
    useDocument(script("Untitled", { docId: ID("c") }));
  }
  const originalHome = homeRecord();
  const ticket = keepSnapshot("A point to go back to", cloneState(currentDocument()));
  await ticket.done;
  edit("Typed before going back.");
  const copy = heldFile(script("Existing file", { docId: ID("d") }), "picked.splitpage");
  window.showSaveFilePicker = async () => copy.handle;
  const gates = createGates();
  if (stage === "assets") {
    attachImage("b");
    gates.hold("blob.get");
    setBlobBackend({ ...createMemoryBackend(), get: async () => { await gates.pass("blob.get"); return null; } });
  } else copy.holdOp(stage);
  if (!titled && !dirty) confirmSavedNow();
  const saving = requestSave({ kind });
  let restoredHome;
  try {
    if (stage === "assets") await gates.arrived("blob.get");
    else await copy.arrivedAt(stage);
    await replaceUntitled("a history restore", null, ticket);
    restoredHome = homeRecord();
  } finally {
    gates.releaseAll("blob.get");
    copy.gates.releaseAll("file." + stage);
  }
  const landed = dirty || stage === "close";
  assert.equal((await saving).kind, landed ? "obsolete" : "cancelled");
  assert.deepEqual(restoredHome, originalHome, "the restored document starts with the original home and disk stamp");
  assert.deepEqual(homeRecord(), originalHome, "the old save leaves the restored home alone");
  assert.equal(copy.commits.length, landed ? 1 : 0);
  if (landed) assert.equal(JSON.parse(copy.text()).rows[0].audioText, "Typed before going back.");
  assert.equal(currentDocument().rows[0].audioText, "One.");

  const outside = await copy.handle.createWritable();
  await outside.write("An outside edit.");
  await outside.close();
  const writes = writers(copy);
  let picks = 0;
  window.showSaveFilePicker = async () => { picks++; throw abortError(); };
  setAutoSaveEnabled(true);
  autoSavePolicy().dueNow();
  await turns(40);
  assert.equal(writers(copy), writes, "autosave leaves the outside edit alone");
  assert.equal(picks, 0, "autosave never opens a picker");
  if (titled) {
    assert.equal(original.commits.length, 1, "autosave uses the original file");
    assert.equal((await requestSave({ kind: "save" })).kind, "saved");
  } else {
    assert.equal((await requestSave({ kind: "save" })).kind, "cancelled");
    assert.equal(picks, 1, "manual Save asks for a destination again");
  }
  assert.equal(copy.text(), "An outside edit.");
}

for (const stage of ["createWritable", "write"]) {
  test("a dirty untitled script's Save can finish if " + stage + " resumes after opening another file", { timeout: 6000 }, beat(async () => {
    const { outcome, copy, other, before } = await untitledSave("opening another file", stage);
    assert.equal(copy.commits.length, 1);
    assert.equal(copy.calls.includes("write"), true);
    assert.equal(copy.calls.includes("close"), true);
    assert.deepEqual(outcome, { kind: "obsolete", here: false });
    assert.equal(JSON.parse(copy.text()).rows[0].audioText, "Text from the replaced script.");
    assert.equal(homeModule.currentHome().handle, other.handle);
    assertSame(before, "replacement");
  }));
}

test("an untitled script's Save control: with nothing replaced it writes the picked file and Save points at it", { timeout: 6000 }, beat(async () => {
  const { outcome, copy } = await untitledSave("nothing", null);
  assert.deepEqual(outcome, { kind: "saved", acknowledged: true });
  assert.equal(JSON.parse(copy.text()).rows[0].audioText, "Text from the replaced script.");
  assert.equal(homeModule.currentHome().handle, copy.handle);
  assert.equal(unsavedChanges(), false);
}));

test("an untitled script's Save control: autosave after the first Save writes the picked file", { timeout: 6000 }, beat(async () => {
  const { outcome, copy } = await untitledSave("nothing", null);
  assert.deepEqual(outcome, { kind: "saved", acknowledged: true });
  edit("Typed after the first Save.");
  setAutoSaveEnabled(true);
  autoSavePolicy().dueNow();
  await turns(60);
  assert.equal(copy.commits.length, 2, "autosave wrote the file the first Save picked");
  assert.equal(JSON.parse(copy.text()).rows[0].audioText, "Typed after the first Save.");
  assert.equal(unsavedChanges(), false);
}));

const NOT_SAVED_LABEL = "Not saved to picked.splitpage";

async function reopenPickedDuring(stage, after = "stay") {
  setHome("none");
  useDocument(script("Untitled", { docId: ID("7") }));
  edit("Text from the replaced script.");
  const picked = heldFile(script("Existing file", { docId: ID("d") }), "picked.splitpage");
  const reopened = picked.twin();
  const gates = createGates();
  gates.hold("picker");
  const choosing = stage === "assets" ? holdSavesPictureRead(gates) : null;
  window.showSaveFilePicker = async () => {
    if (stage === "picker") await gates.pass("picker");
    await choosing?.();
    return picked.handle;
  };
  if (stage !== "assets" && stage !== "picker") picked.holdOp(stage);
  document.getElementById("toast-host").textContent = "";
  const saving = requestSave({ kind: "save" });
  let newer;
  try {
    if (stage === "picker") await gates.arrived("picker");
    else if (stage === "assets") await gates.arrived("blob.get");
    else await picked.arrivedAt(stage);
    const opening = openDocument({ kind: "file", file: await reopened.getFile(), handle: reopened, options: { silent: true } });
    if (stage === "close") {
      await turns(40);
      assert.notEqual(homeModule.currentHome().handle, reopened, "the opening waits for the close under way");
      picked.gates.releaseAll("file.close");
    }
    await opening;
    assert.equal(homeModule.currentHome().handle, reopened, "setup: the picked file is open again");
    if (stage === "close") assert.equal(currentDocument().rows[0].audioText, "Text from the replaced script.", "it reads what the first Save wrote");
    edit("Typed in the reopened file.");
    newer = await requestSave({ kind: "save" });
    if (after === "new") assert.equal(startNewScript(), true, "setup: a new script replaced the reopened file");
  } finally {
    gates.releaseAll("picker");
    gates.releaseAll("blob.get");
    picked.gates.releaseAll("file." + stage);
  }
  const outcome = await saving;
  await turns(40);
  return { outcome, newer, picked };
}

for (const stage of ["picker", "assets", "createWritable", "write"]) {
  test("an untitled script's Save leaves the picked file alone once it is open again and saved, held at " + stage, { timeout: 6000 }, beat(async () => {
    const { outcome, newer, picked } = await reopenPickedDuring(stage);
    assert.deepEqual(newer, { kind: "saved", acknowledged: true }, "setup: the reopened file saved");
    assert.deepEqual(outcome, { kind: "cancelled" }, "the old write never commits");
    assert.equal(picked.commits.length, 1, "only the reopened file's own Save reached the file");
    assert.equal(JSON.parse(picked.text()).rows[0].audioText, "Typed in the reopened file.", "the file keeps the newer Save");
    assert.equal(currentDocument().rows[0].audioText, "Typed in the reopened file.");
    assert.equal(unsavedChanges(), false, "the reopened file stays clean");
    assert.equal(homeModule.currentHome().lastModified, picked.lastModified(), "its stamp is its own Save's");
    await assertKeptNotSaved("that file is open now");
    assert.equal((await requestSave({ kind: "save" })).kind, "saved", "the next Save writes without a conflict");
  }));
}

test("an untitled script's Save whose close already started lands first, and the reopened file then saves over it without a conflict", { timeout: 6000 }, beat(async () => {
  const { outcome, newer, picked } = await reopenPickedDuring("close");
  assert.deepEqual(outcome, { kind: "saved", acknowledged: true }, "the script was still on screen when the close landed");
  assert.deepEqual(newer, { kind: "saved", acknowledged: true });
  assert.equal(picked.commits.length, 2, "both writes reached the file, one after the other");
  assert.equal(JSON.parse(picked.text()).rows[0].audioText, "Typed in the reopened file.");
  assert.equal(currentDocument().rows[0].audioText, "Typed in the reopened file.");
  assert.equal(unsavedChanges(), false);
}));

async function keptNotSaved(docId) {
  await window.__historyTest.idle();
  const kept = (await historyOwner().listDocHistory(docId)).entries.find((entry) => entry.label === NOT_SAVED_LABEL);
  if (!kept) return null;
  const stored = await historyOwner().getHistorySnapshot({ docId, id: kept.id });
  return JSON.parse(stored.stateJson).rows[0].audioText;
}

function openAsNewScriptButton() {
  return [...document.querySelectorAll("#toast-host .toast")]
    .filter((toast) => /was not saved to picked\.splitpage/.test(toast.textContent) && !toast.classList.contains("is-leaving"))
    .map((toast) => toast.querySelector(".toast-action"))
    .find((button) => button && button.textContent === "Open as a new script") || null;
}

async function assertKeptNotSaved(because) {
  assert.equal(await keptNotSaved(currentDocument().docId), null, "the open script's Version history gets nothing from the other script");
  assert.equal(await keptNotSaved(ID("7")), "Text from the replaced script.", "the refused text is kept under its own script's id");
  assert.match(document.getElementById("toast-host").textContent, new RegExp("was not saved to picked\\.splitpage because " + because));
  assert.ok(openAsNewScriptButton(), "the notice offers to open the refused text as a new script");
}

for (const stage of ["assets", "write"]) {
  test("a displaced first Save refused at " + stage + " opens its text as a new unsaved script from the notice, keeping the open script", { timeout: 6000 }, beat(async () => {
    const { outcome } = await reopenPickedDuring(stage);
    assert.deepEqual(outcome, { kind: "cancelled" }, "setup: the old write never commits");
    await assertKeptNotSaved("that file is open now");
    const open = currentDocument().docId;
    assert.equal(unsavedChanges(), false, "setup: the reopened file is clean");
    openAsNewScriptButton().click();
    await turns(20);
    assert.equal(currentDocument().rows[0].audioText, "Text from the replaced script.", "the refused text is the open script now");
    assert.notEqual(currentDocument().docId, open, "it is not the file that was open");
    assert.notEqual(currentDocument().docId, ID("7"), "it is a new script, not the replaced one");
    assert.equal(homeModule.currentHome().kind, "none", "it has no file yet");
    assert.equal(documentLocation().writtenOut(), false);
    assert.equal(unsavedChanges(), true, "it is unsaved");
    await window.__historyTest.idle();
    await turns(20);
    assert.match(document.getElementById("toast-host").textContent, /open here as an unsaved copy/);
    const before = (await historyOwner().listDocHistory(open)).entries.find((entry) => entry.label === "Before opening the script not saved to picked.splitpage");
    assert.ok(before, "the script that was open is kept in its own Version history");
    const stored = await historyOwner().getHistorySnapshot({ docId: open, id: before.id });
    assert.equal(JSON.parse(stored.stateJson).rows[0].audioText, "Typed in the reopened file.");
    assert.equal(await keptNotSaved(currentDocument().docId), "Text from the replaced script.", "the new script's Version history carries the kept text");
  }));
}

for (const stage of ["assets", "createWritable", "write"]) {
  test("an untitled script's Save leaves the picked file alone once it was opened, saved and closed again, held at " + stage, { timeout: 6000 }, beat(async () => {
    const { outcome, newer, picked } = await reopenPickedDuring(stage, "new");
    assert.deepEqual(newer, { kind: "saved", acknowledged: true }, "setup: the reopened file saved");
    assert.deepEqual(outcome, { kind: "cancelled" }, "the old write never commits");
    assert.equal(JSON.parse(picked.text()).rows[0].audioText, "Typed in the reopened file.", "the file keeps the newer Save");
    assert.equal(homeModule.currentHome().kind, "none", "the new script has no file");
    await assertKeptNotSaved("that file changed after it was chosen");
  }));
}

test("an untitled script's Save writes a file that was saved before its picker answered, as choosing it replaces it", { timeout: 6000 }, beat(async () => {
  const { outcome, newer, picked } = await reopenPickedDuring("picker", "new");
  assert.deepEqual(newer, { kind: "saved", acknowledged: true }, "setup: the reopened file saved");
  assert.deepEqual(outcome, { kind: "obsolete", here: false }, "the change came before the file was chosen");
  assert.equal(JSON.parse(picked.text()).rows[0].audioText, "Text from the replaced script.");
}));

test("a displaced first Save whose write fails says which script it was, offers its text, and keeps nothing in the open file's history", { timeout: 6000 }, beat(async () => {
  setHome("none");
  useDocument(script("Untitled", { docId: ID("7") }));
  edit("Text from the replaced script.");
  const picked = heldFile(script("Existing file", { docId: ID("d") }), "picked.splitpage");
  const other = heldFile(script("Other script", { docId: ID("9") }), "other.splitpage");
  window.showSaveFilePicker = async () => picked.handle;
  picked.holdOp("write");
  picked.failNext("write", new Error("disk full"));
  document.getElementById("toast-host").textContent = "";
  const saving = requestSave({ kind: "save" });
  try {
    await picked.arrivedAt("write");
    await openDocument({ kind: "file", file: await other.handle.getFile(), handle: other.handle, options: { silent: true } });
  } finally {
    picked.gates.releaseAll("file.write");
  }
  const outcome = await saving;
  await turns(40);
  assert.equal(outcome.kind, "failed", "the write failed");
  assert.equal(picked.commits.length, 0);
  assert.match(document.getElementById("toast-host").textContent, /The previous script could not be saved to picked\.splitpage — disk full\. Its text is kept as a script of its own\./);
  assert.doesNotMatch(document.getElementById("toast-host").textContent, /was not saved to|Could not save/);
  await window.__historyTest.idle();
  assert.equal((await historyOwner().listDocHistory(ID("7"))).entries.some((entry) => entry.label === NOT_SAVED_LABEL), true, "the replaced script's own history has it");
  const history = await historyOwner().listDocHistory(currentDocument().docId);
  assert.equal(history.entries.some((entry) => entry.label === NOT_SAVED_LABEL), false, "the other file's history gets nothing");
}));

async function changedKeepingStampDuring(stage, change) {
  setHome("none");
  useDocument(script("Untitled", { docId: ID("7") }));
  edit("Text from the replaced script.");
  const picked = heldFile(script("Existing file", { docId: ID("d") }), "picked.splitpage");
  const before = picked.text();
  const outside = before.replace("Existing file", "Outside edit!");
  assert.equal(outside.length, before.length, "setup: the outside edit keeps the size");
  const gates = createGates();
  const choosing = stage === "assets" ? holdSavesPictureRead(gates) : null;
  window.showSaveFilePicker = async () => {
    await choosing?.();
    return picked.handle;
  };
  if (!choosing) picked.holdOp(stage);
  document.getElementById("toast-host").textContent = "";
  const saving = requestSave({ kind: "save" });
  try {
    if (stage === "assets") await gates.arrived("blob.get");
    else await picked.arrivedAt(stage);
    assert.equal(startNewScript(), true, "setup: a new script replaced the document");
    if (change) picked.overwriteKeepingStamp(outside);
  } finally {
    gates.releaseAll("blob.get");
    picked.gates.releaseAll("file." + stage);
  }
  const outcome = await saving;
  await turns(40);
  return { outcome, picked, outside };
}

for (const stage of ["assets", "createWritable", "write"]) {
  test("a displaced first Save refuses a picked file changed at " + stage + " with the same time and size, and keeps its text", { timeout: 6000 }, beat(async () => {
    const stamp = 1000;
    const { outcome, picked, outside } = await changedKeepingStampDuring(stage, true);
    assert.deepEqual(outcome, { kind: "cancelled" }, "the old write never commits");
    assert.equal(picked.commits.length, 0);
    assert.equal(picked.text(), outside, "the outside edit stays");
    assert.equal(picked.lastModified(), stamp, "setup: the time never moved");
    await assertKeptNotSaved("that file changed after it was chosen");
  }));
}

test("control: a displaced first Save writes a picked file whose content nobody changed", { timeout: 6000 }, beat(async () => {
  const { outcome, picked } = await changedKeepingStampDuring("write", false);
  assert.deepEqual(outcome, { kind: "obsolete", here: false });
  assert.equal(JSON.parse(picked.text()).rows[0].audioText, "Text from the replaced script.");
  assert.match(document.getElementById("toast-host").textContent, /Saved the previous script to picked\.splitpage/);
}));

async function desktopPickedDuring({ stage, existing, during, failStats = [] }) {
  const fake = window.__desktopTest.makeFakeBackend({ history: true });
  let pickedId = existing ? fake._addFile("picked.splitpage", buildSplitpageFile(exportDocumentOf(script("Existing file", { docId: ID("d") })))) : null;
  const dialog = fake.saveFileDialog;
  let choosing = null;
  fake.saveFileDialog = async function (opts) {
    await choosing?.();
    if (pickedId) return { id: pickedId, name: "picked.splitpage" };
    const made = await dialog.call(this, { ...opts, suggestedName: "picked.splitpage" });
    pickedId = made.id;
    return made;
  };
  const stat = fake.statFile;
  let stats = 0;
  fake.statFile = function (id) {
    stats++;
    return failStats.includes(stats) ? Promise.reject(Object.assign(new Error("EIO: i/o error, stat"), { code: "EIO" })) : stat.call(this, id);
  };
  const inPlace = [];
  fake.holdSaveFile = (id) => { inPlace.push(id); };
  const released = [];
  fake.releaseSavePick = (id) => { released.push(id); };
  const held = createHeldDesktop(fake);
  window.__desktopTest.setBackend(held.desktop);
  setHome("none");
  useDocument(script("Untitled", { docId: ID("7") }));
  edit("Text from the replaced script.");
  const gates = createGates();
  if (stage === "assets") choosing = holdSavesPictureRead(gates);
  else held.holdOp("saveFileDialog");
  document.getElementById("toast-host").textContent = "";
  const saving = requestSave({ kind: "save" });
  try {
    if (stage === "assets") await gates.arrived("blob.get");
    else await held.arrivedAt("saveFileDialog");
    await during(fake, () => pickedId);
  } finally {
    gates.releaseAll("blob.get");
    held.gates.releaseAll("desktop.saveFileDialog");
  }
  const outcome = await saving;
  await turns(40);
  return { outcome, fake, pickedId, inPlace, released };
}

async function openAgainOnDesktop(fake, id) {
  const handle = makeDesktopHandle({ id: fake._reopen(id), name: "picked.splitpage" });
  await openDocument({ kind: "file", file: await handle.getFile(), handle, options: { silent: true } });
  assert.equal(homeModule.currentHome().handle, handle, "setup: the picked file is open again under a new id");
  edit("Typed in the reopened file.");
  assert.deepEqual(await requestSave({ kind: "save" }), { kind: "saved", acknowledged: true }, "setup: the reopened file saved");
}

const reopenedText = (fake, id) => JSON.parse(fake._text(id)).rows[0].audioText;

for (const stage of ["picker", "assets"]) {
  test("desktop: an untitled script's Save leaves the picked file alone once it is open again under a new id and saved, held at " + stage, { timeout: 6000 }, beat(async () => {
    const { outcome, fake, pickedId } = await desktopPickedDuring({ stage, existing: true, during: (fake, id) => openAgainOnDesktop(fake, id()) });
    assert.deepEqual(outcome, { kind: "cancelled" }, "the old write never commits");
    assert.equal(reopenedText(fake, pickedId), "Typed in the reopened file.", "the file keeps the newer Save");
    assert.equal(unsavedChanges(), false, "the reopened file stays clean");
    await assertKeptNotSaved("that file is open now");
  }));
}

test("desktop: an untitled script's Save leaves the picked file alone once it was opened, saved and closed again, held at assets", { timeout: 6000 }, beat(async () => {
  const { outcome, fake, pickedId } = await desktopPickedDuring({ stage: "assets", existing: true, during: async (fake, id) => {
    await openAgainOnDesktop(fake, id());
    assert.equal(startNewScript(), true, "setup: a new script replaced the reopened file");
  } });
  assert.deepEqual(outcome, { kind: "cancelled" }, "the old write never commits");
  assert.equal(reopenedText(fake, pickedId), "Typed in the reopened file.");
  await assertKeptNotSaved("that file changed after it was chosen");
}));

for (const existing of [true, false]) {
  test("desktop control: a displaced first Save writes a picked file " + (existing ? "that nobody changed" : "that still does not exist") + " after the pick", { timeout: 6000 }, beat(async () => {
    const { outcome, fake, pickedId } = await desktopPickedDuring({ stage: "assets", existing, during: async () => {
      assert.equal(startNewScript(), true, "setup: a new script replaced the document");
    } });
    assert.deepEqual(outcome, { kind: "obsolete", here: false });
    assert.equal(reopenedText(fake, pickedId), "Text from the replaced script.");
    assert.match(document.getElementById("toast-host").textContent, /Saved the previous script to picked\.splitpage/);
  }));
}

for (const [when, failStats] of [["at the pick", [1]], ["at the next check", [2]]]) {
  test("desktop control: a displaced first Save whose file read fails once " + when + " reads again and writes the untouched file", { timeout: 6000 }, beat(async () => {
    const { outcome, fake, pickedId } = await desktopPickedDuring({ stage: "assets", existing: true, failStats, during: async () => {
      assert.equal(startNewScript(), true, "setup: a new script replaced the document");
    } });
    assert.deepEqual(outcome, { kind: "obsolete", here: false });
    assert.equal(reopenedText(fake, pickedId), "Text from the replaced script.");
  }));
}

for (const [when, failStats] of [["at the pick", [1, 2]], ["at the next check", [2, 3]]]) {
  test("desktop: a displaced first Save whose file read fails twice " + when + " keeps its text and leaves the file alone", { timeout: 6000 }, beat(async () => {
    const { outcome, fake, pickedId } = await desktopPickedDuring({ stage: "assets", existing: true, failStats, during: async () => {
      assert.equal(startNewScript(), true, "setup: a new script replaced the document");
    } });
    assert.deepEqual(outcome, { kind: "cancelled" }, "two failed reads never count as unchanged");
    assert.equal(JSON.parse(fake._text(pickedId)).rows[0].audioText, "One.", "the file keeps what it held");
    await assertKeptNotSaved("that file changed after it was chosen");
  }));
}

test("desktop: a displaced first Save leaves alone a file someone else created after the pick", { timeout: 6000 }, beat(async () => {
  const { outcome, fake, pickedId } = await desktopPickedDuring({ stage: "assets", existing: false, during: async (fake, id) => {
    assert.equal(startNewScript(), true, "setup: a new script replaced the document");
    await fake.writeFile(id(), new TextEncoder().encode(JSON.stringify({ rows: [{ audioText: "Someone else's file." }] })));
  } });
  assert.deepEqual(outcome, { kind: "cancelled" });
  assert.equal(reopenedText(fake, pickedId), "Someone else's file.");
  await assertKeptNotSaved("that file changed after it was chosen");
}));

for (const [ending, expected, savedInPlace, during] of [
  ["lands after another script opened", { kind: "obsolete", here: false }, 0, async () => { assert.equal(startNewScript(), true, "setup: a new script replaced the document"); }],
  ["is refused because its file is open now", { kind: "cancelled" }, 1, (fake, id) => openAgainOnDesktop(fake, id())]
]) {
  test("desktop: a displaced first Save that " + ending + " lets main forget its pick once", { timeout: 6000 }, beat(async () => {
    const { outcome, pickedId, inPlace, released } = await desktopPickedDuring({ stage: "assets", existing: true, during });
    assert.deepEqual(outcome, expected);
    assert.equal(inPlace.length, savedInPlace);
    assert.equal(inPlace.includes(pickedId), false);
    assert.deepEqual(released, [...inPlace, pickedId], "the reopened file's own save let its file go before that");
  }));
}

test("desktop: a displaced first Save refused because its file changed lets main forget its pick once", { timeout: 6000 }, beat(async () => {
  const { outcome, pickedId, released } = await desktopPickedDuring({ stage: "assets", existing: true, failStats: [2, 3], during: async () => {
    assert.equal(startNewScript(), true, "setup: a new script replaced the document");
  } });
  assert.deepEqual(outcome, { kind: "cancelled" });
  assert.deepEqual(released, [pickedId]);
}));

function desktopFirstSave(writeFile) {
  const fake = window.__desktopTest.makeFakeBackend({ history: true });
  const released = [];
  fake.releaseSavePick = (id) => {
    const home = homeModule.currentHome();
    released.push({ id, home: home.kind === "file" ? home.handle._desktopId : null });
  };
  if (writeFile) fake.writeFile = writeFile;
  window.__desktopTest.setBackend(fake);
  setHome("none");
  useDocument(script("Untitled", { docId: ID("7") }));
  edit("Typed before the first Save.");
  document.getElementById("toast-host").textContent = "";
  return { fake, released };
}

test("desktop: a first Save lets main forget its pick only after the picked file became the script's home", { timeout: 6000 }, beat(async () => {
  const { released } = desktopFirstSave();
  assert.deepEqual(await requestSave({ kind: "save" }), { kind: "saved", acknowledged: true });
  const id = homeModule.currentHome().handle._desktopId;
  assert.deepEqual(released, [{ id, home: id }]);
}));

for (const fails of [false, true]) {
  test("desktop: a Save to the open file holds it before anything is read and lets it go once after another script opened and its write " + (fails ? "failed" : "landed"), { timeout: 6000 }, beat(async () => {
    const fake = window.__desktopTest.makeFakeBackend({ history: true });
    const id = fake._addFile("open.splitpage", buildSplitpageFile(exportDocumentOf(script("Open file", { docId: ID("d") }))));
    const log = [];
    fake.holdSaveFile = (held) => { log.push(["hold", held]); };
    fake.releaseSavePick = (held) => { log.push(["release", held]); };
    for (const name of ["statFile", "writeFile"]) {
      const real = fake[name];
      fake[name] = async function (...args) {
        log.push([name, args[0]]);
        if (name === "writeFile" && fails) throw new Error("disk full");
        return real.apply(this, args);
      };
    }
    const held = createHeldDesktop(fake);
    window.__desktopTest.setBackend(held.desktop);
    const handle = makeDesktopHandle({ id, name: "open.splitpage" });
    await openDocument({ kind: "file", file: await handle.getFile(), handle, options: { silent: true } });
    edit("Typed in the open file.");
    log.length = 0;
    held.holdOp("writeFile");
    const saving = requestSave({ kind: "save" });
    await held.arrivedAt("writeFile");
    assert.deepEqual(log[0], ["hold", id]);
    assert.equal(startNewScript(), true, "setup: a new script replaced the document");
    await turns(40);
    assert.equal(log.some(([what]) => what === "release"), false, "the file stays held while the write runs");
    held.releaseOp("writeFile");
    await saving;
    await turns(40);
    assert.deepEqual(log.filter(([what]) => what === "hold" || what === "release"), [["hold", id], ["release", id]]);
  }));
}

test("desktop: a first Save whose write fails lets main forget its pick and leaves the script unsaved", { timeout: 6000 }, beat(async () => {
  const { released } = desktopFirstSave(async () => { throw new Error("disk full"); });
  const outcome = await requestSave({ kind: "save" });
  assert.equal(outcome.kind, "failed");
  assert.equal(released.length, 1);
  assert.equal(released[0].home, null, "the script still has no file");
  assert.equal(unsavedChanges(), true);
}));

test("desktop: a pick main refuses leaves the script unsaved and open with its text, as a cancelled picker does", { timeout: 6000 }, beat(async () => {
  const { fake, released } = desktopFirstSave();
  fake._cancelNextSave = true;
  assert.deepEqual(await requestSave({ kind: "save" }), { kind: "cancelled" });
  assert.equal(homeModule.currentHome().kind, "none", "the script still has no file");
  assert.equal(unsavedChanges(), true, "and is still unsaved");
  assert.equal(currentDocument().rows[0].audioText, "Typed before the first Save.", "with its text");
  assert.deepEqual(released, [], "main kept nothing, so nothing is released");
  assert.deepEqual(await requestSave({ kind: "save" }), { kind: "saved", acknowledged: true }, "and another file can be picked");
}));

async function rollbackThenReopen(failure, reopen) {
  const projectText = (bytes) => JSON.parse(new TextDecoder().decode(bytes)).rows[0].audioText;
  const onDisk = (doc, bundled) => {
    if (bundled) doc.rows[0].imageLinks = [{ name: "take.mp4", size: 4, location: { kind: "bundled", name: "take.mp4" } }];
    return new TextEncoder().encode(buildSplitpageFile(exportDocumentOf(doc)));
  };
  const fake = window.__desktopTest.makeFakeBackend({ history: true });
  const original = await fake.saveFileDialog({ suggestedName: "original.splitpage" });
  const copy = await fake.saveFileDialog({ suggestedName: "copy.splitpage" });
  const third = await fake.saveFileDialog({ suggestedName: "third.splitpage" });
  const write = fake.writeFile.bind(fake);
  await write(original.id, onDisk(script("Original", { docId: ID("a") }), failure === "cancel"));
  await write(copy.id, onDisk(script("Existing copy", { docId: ID("b") }), false));
  await write(third.id, onDisk(script("Third script", { docId: ID("c") }), false));
  const gates = createGates();
  gates.hold("second-picker");
  gates.hold("older-copy-write");
  if (failure === "throw") gates.hold("failed-write");
  const commits = [];
  let pickerCalls = 0;
  let copyWrites = 0;
  fake.saveFileDialog = async () => {
    pickerCalls += 1;
    if (pickerCalls === 2) await gates.pass("second-picker");
    return copy;
  };
  fake.planBundleSave = async () => pickerCalls === 2 ? { ok: true, plan: null } : { ok: true, plan: { from: "Original files", to: "Copy files", files: 1, bytes: 4, copyBytes: 4, linkable: true } };
  let bundleChoices = 0;
  fake.chooseBundleSave = async () => { bundleChoices++; return { ok: true, links: [] }; };
  fake.openPrompterInBrowser = async () => ({ ok: true });
  fake.writeFile = async (id, data) => {
    const text = projectText(data);
    if (id === copy.id) copyWrites += 1;
    if (id === copy.id && failure === "throw" && copyWrites === 1) {
      await gates.pass("failed-write");
      throw new Error("disk full");
    }
    if (id === copy.id && text === "Older text from the original.") await gates.pass("older-copy-write");
    const result = await write(id, data);
    commits.push({ file: id === copy.id ? "copy" : "original", text: text });
    return result;
  };
  window.__desktopTest.setBackend(fake);
  const openEntry = async (entry) => {
    const handle = makeDesktopHandle(entry);
    await openDocument({ kind: "file", file: await handle.getFile(), handle: handle, options: { silent: true } });
    assert.equal(homeModule.currentHome().handle._desktopId, entry.id, "setup: " + entry.name + " is open");
  };
  const fileText = async (entry) => projectText((await fake.readFile(entry.id)).bytes);
  try {
    const result = await rollbackSteps({ failure, reopen, gates, original, copy, third, commits, openEntry, fileText });
    return { ...result, bundleChoices };
  } finally {
    if (!document.getElementById("bundle-save-modal").hidden) document.getElementById("bundle-save-cancel").click();
    ["second-picker", "older-copy-write", "failed-write"].forEach((gate) => gates.releaseAll(gate));
  }
}

async function rollbackSteps({ failure, reopen, gates, original, copy, third, commits, openEntry, fileText }) {
  useDocument(script("Placeholder"));
  await openEntry(original);
  edit("Older text from the original.");
  const firstSaveAs = requestSave({ kind: "saveAs" });
  if (failure === "cancel") {
    for (let turn = 0; turn < 300 && document.getElementById("bundle-save-modal").hidden; turn++) await turns(1);
    assert.equal(document.getElementById("bundle-save-modal").hidden, false, "setup: the first Save As asks about the bundled files");
  } else {
    await gates.arrived("failed-write");
  }
  assert.equal(homeModule.currentHome().handle._desktopId, original.id, "setup: Save stays on the original until the first Save As lands");
  if (reopen === "during the bundle prompt") {
    await openEntry(third);
    await assertBeforeOpening(ID("a"), third.name, "Older text from the original.");
    document.getElementById("bundle-save-copy").click();
    gates.releaseAll("older-copy-write");
    const older = await firstSaveAs;
    assert.equal(await fileText(copy), "One.", "a late bundle choice cannot overwrite the picked script");
    assert.equal(homeModule.currentHome().handle._desktopId, third.id);
    return { older, commits };
  }
  const secondSaveAs = requestSave({ kind: "saveAs" });
  assert.equal(savesWaiting(), 1, "setup: the second Save As waits behind the first");
  if (failure === "cancel") document.getElementById("bundle-save-cancel").click();
  else gates.release("failed-write");
  assert.equal((await firstSaveAs).kind, failure === "cancel" ? "cancelled" : "failed", "setup: the first Save As ends without writing");
  await gates.arrived("second-picker");
  assert.equal(homeModule.currentHome().handle._desktopId, original.id, "setup: the failed Save As put Save back on the original");
  if (reopen === "save the copy and switch away") {
    await openEntry(copy);
    await assertBeforeOpening(ID("a"), copy.name, "Older text from the original.");
    edit("Newer text in the copy.");
    assert.deepEqual(await requestSave({ kind: "save" }), { kind: "saved", acknowledged: true });
    assert.equal(unsavedChanges(), false);
    assert.equal(await fileText(copy), "Newer text in the copy.");
    await openEntry(third);
    const thirdHome = homeModule.currentHome();
    const thirdBaseline = mergeBase();
    gates.releaseAll("older-copy-write");
    gates.release("second-picker");
    const older = await secondSaveAs;
    assert.equal(await fileText(copy), "Newer text in the copy.", "the acknowledged copy save stays on disk after switching away");
    assert.equal(await fileText(original), "One.");
    assert.equal(homeModule.currentHome(), thirdHome);
    assert.equal(mergeBase(), thirdBaseline);
    assert.equal(unsavedChanges(), false);
    return { older, commits };
  }
  let presenting = null;
  if (reopen === "while the write is held") {
    gates.release("second-picker");
    await gates.arrived("older-copy-write");
    const opening = openEntry(copy);
    await turns(60);
    assert.equal(homeModule.currentHome().handle._desktopId, original.id, "the copy is not opened while the older write is under way");
    gates.releaseAll("older-copy-write");
    await opening;
    assert.equal(currentDocument().rows[0].audioText, "Older text from the original.", "it opens with what that write put there");
    edit("Newer text in the copy.");
  } else {
    await openEntry(copy);
    await assertBeforeOpening(ID("a"), copy.name, "Older text from the original.");
    edit("Newer text in the copy.");
    if (reopen === "and saved before the picker answers") {
      presenting = openPrompterInBrowser();
      await turns(60);
    }
    gates.release("second-picker");
    await turns(40);
  }
  presenting = presenting || openPrompterInBrowser();
  await turns(60);
  gates.releaseAll("older-copy-write");
  const older = await secondSaveAs;
  await presenting;
  await turns(40);
  const copyText = await fileText(copy);
  assert.equal(await fileText(original), "One.", "the original file was never written");
  assert.equal(homeModule.currentHome().handle._desktopId, copy.id, "the copy is still the open file");
  assert.equal(currentDocument().rows[0].audioText, "Newer text in the copy.", "the editor keeps the newer text");
  assert.ok(unsavedChanges() || copyText === "Newer text in the copy.", "the copy is not marked saved while its file holds other text");
  return { older: older, commits: commits, copyText: copyText };
}

rightToday("F5-saveas-bundle-replaced", "a bundle choice after opening another script starts no copy and writes no project file", beat(async () => {
  const { older, commits, bundleChoices } = await rollbackThenReopen("cancel", "during the bundle prompt");
  assert.equal(bundleChoices, 0);
  assert.deepEqual(commits, []);
  assert.equal(older.kind, "cancelled");
}));

for (const failure of ["throw", "cancel"]) {
  rightToday("F5-saveas-switched-away-" + failure, "a drained save of the copy stays on disk after opening a third script and answering a stale picker", beat(async () => {
    const { older, commits } = await rollbackThenReopen(failure, "save the copy and switch away");
    assert.deepEqual(commits, [{ file: "copy", text: "Newer text in the copy." }]);
    assert.equal(older.kind, "cancelled");
  }));

  for (const [id, reopen] of [["", "before the picker answers"], ["-saved", "and saved before the picker answers"]]) {
    rightToday("F5-saveas-reopened" + id + "-" + failure, "a Save As queued behind one that " + (failure === "throw" ? "failed" : "was cancelled") + " writes nothing once the picked file was opened " + reopen.replace("before the picker answers", "before its picker answered"), beat(async () => {
      const run = await rollbackThenReopen(failure, reopen);
      assert.equal(run.older.kind, "cancelled", "the Save As whose document was replaced wrote nothing");
      assert.deepEqual(run.commits, [{ file: "copy", text: "Newer text in the copy." }], "only the open copy's own save wrote the copy");
      assert.equal(run.copyText, "Newer text in the copy.", "the copy ends with the newer text");
      assert.equal(unsavedChanges(), false, "and the open copy is saved");
      assert.equal(fileConflicts().current(), null, "with no conflict");
    }));
  }

  rightToday("F5-saveas-reopened-late-" + failure, "a Save As queued behind one that " + (failure === "throw" ? "failed" : "was cancelled") + " and already writing the copy when it is opened lands first, and the copy then saves over it without a conflict", beat(async () => {
    const run = await rollbackThenReopen(failure, "while the write is held");
    assert.deepEqual(run.older, { kind: "saved", acknowledged: true }, "the original was still on screen when the write landed");
    assert.deepEqual(run.commits, [{ file: "copy", text: "Older text from the original." }, { file: "copy", text: "Newer text in the copy." }], "one write after the other");
    assert.equal(run.copyText, "Newer text in the copy.", "the copy ends with the newer text");
    assert.equal(unsavedChanges(), false, "and the open copy is saved");
    assert.equal(fileConflicts().current(), null, "with no conflict");
  }));
}

rightToday("F5-replaced", "a save waiting behind a running save is dropped when the document is replaced, not run against the replacement", beat(async () => {
  const target = await firstSaveInFlight();
  document.getElementById("save-error-retry").click();
  await turns(20);
  const other = heldFile(script("Replacement", { docId: ID("2"), rev: 7 }), "other.splitpage");
  await openDocument({ kind: "file", file: await other.handle.getFile(), handle: other.handle, options: { skipSnapshot: true, silent: true } });
  assert.equal(currentDocument().title, "Replacement", "setup: the document was replaced");
  const before = observed();
  await finishSaves(target);
  assert.equal(writers(other), 0, "the replacement's file was not written");
  assertSame(before, "replacement");
}));

rightToday("F6", "a write that fails at write or close keeps the document dirty and the home and rev as they were", beat(async () => {
  for (const op of ["write", "close"]) {
    const target = heldFile(script("Fails at " + op, { docId: ID("1") }));
    await openFrom(target);
    edit("Typed before the " + op + " failed.");
    const before = observed();
    target.failNext(op, new Error("disk full"));
    await saveDoc();
    assert.equal(target.commits.length, 0, "a failure at " + op + " stored nothing");
    assertSame(before, "document after a failure at " + op);
    assert.ok(document.querySelector("#toast-host .toast.error"), "and the failure is reported (" + op + ")");
  }
}));

rightToday("F7", "a handle whose permission is refused fails without retargeting and without a write", beat(async () => {
  const target = heldFile(script("Refused", { docId: ID("1") }));
  await openFrom(target);
  edit("Typed before the save.");
  const before = observed();
  target.setPermission("prompt");
  await saveDoc();
  assert.equal(target.commits.length, 0, "an existing handle without permission wrote nothing");
  assert.equal(target.calls.includes("createWritable"), false, "and was not asked for a writer");
  assertSame(before, "document after a refused Save");
  fileConflicts().close();

  const refused = createHeldFileHandle({ name: "refused.splitpage", permission: "prompt" });
  window.showSaveFilePicker = async () => refused.handle;
  await saveDoc({ saveAs: true });
  assert.equal(refused.commits.length, 0, "a picked handle without permission wrote nothing");
  assertSame(before, "document after a refused Save As");
}));

rightToday("F8", "after a desktop write the baseline timestamp is the one that write produced, not a later read's", beat(async () => {
  const { fake, held } = withHeldDesktop();
  const picked = await openFromDesktop(fake, script("Stamped", { docId: ID("7") }));
  edit("Typed before the save.");
  held.holdOp("writeFile");
  const saving = saveDoc();
  await held.arrivedAt("writeFile");
  const readsBefore = held.calls.filter((c) => c.op === "readFile").length;
  held.holdOp("readFile");
  held.releaseOp("writeFile");
  const first = await Promise.race([saving.then(() => "saved"), held.arrivedAt("readFile").then(() => "read", () => "none")]);
  const written = (await fake.statFile(picked.id)).lastModified;
  if (first === "read") {
    await fake.writeFile(picked.id, new TextEncoder().encode("changed by something else"));
    assert.notEqual((await fake.statFile(picked.id)).lastModified, written, "the file changed again before the read");
    held.releaseOp("readFile");
    await saving;
  }
  held.gates.releaseAll("desktop.readFile");
  assert.equal(homeModule.currentHome().lastModified, written, "the baseline timestamp is the one the write produced");
  assert.equal(held.calls.filter((c) => c.op === "readFile").length, readsBefore, "and no second full read followed the write");
}));

rightToday("F9", "no history copy happens before the write is confirmed, and a save never waits on a history copy that does not resolve", beat(async () => {
  const { fake, held } = withHeldDesktop({ history: true });
  await openFromDesktop(fake, script("Forked", { docId: ID("8") }));
  documentLocation().markWrittenOut(true);
  edit("Typed before Save As.");
  held.holdOp("writeFile");
  held.holdOp("historyCopy");
  const saving = saveDoc({ saveAs: true });
  await held.arrivedAt("writeFile");
  await turns(60);
  assert.equal(held.calls.filter((c) => c.op === "historyCopy").length, 0, "no history was copied before the write was confirmed");
  held.releaseOp("writeFile");
  let finished = false;
  saving.then(() => { finished = true; });
  await turns(80);
  assert.equal(finished, true, "the save finished while the history copy was still held");
  assert.equal(held.calls.filter((c) => c.op === "historyCopy").length, 1, "the history was copied once the write was confirmed");
  held.gates.releaseAll("desktop.historyCopy");
}));

rightToday("F9-warn", "a Save As that gives the copy a new document id is not reported as finishing after a reopen", beat(async () => {
  const copy = createHeldFileHandle({ name: "copy.splitpage" });
  window.showSaveFilePicker = async () => copy.handle;
  useDocument(script("Forked", { docId: ID("8") }));
  documentLocation().markWrittenOut(true);
  edit("Typed before Save As.");
  document.getElementById("toast-host").textContent = "";
  await saveDoc({ saveAs: true });
  assert.equal(copy.commits.length, 1, "setup: the copy was written");
  assert.notEqual(currentDocument().docId, ID("8"), "setup: the copy has its own document id");
  assert.equal(unsavedChanges(), false, "the document is saved");
  assert.equal(/after you reopened it/.test(document.getElementById("toast-host").textContent), false, "no reopen warning was shown");
}));

function importDocument() {
  return createHeldFileHandle({ name: "notes.txt", text: "Alpha line.\n\nBeta line.\n", lastModified: 1000 });
}

async function openWithImportHome(handle) {
  const file = await handle.getFile();
  await openDocument({ kind: "file", file: file, handle: handle });
  assert.equal(homeModule.currentHome().kind, "none", "the " + file.name + " file opened as a script with no file");
  setHome("import", { name: file.name, handle: handle, format: file.name.split(".").pop(), inPlace: true, dirty: false,
                      lastModified: file.lastModified, size: file.size });
}

async function importFrom(target) {
  useDocument(script("Placeholder"));
  await openWithImportHome(target.handle);
  assert.equal(homeModule.currentHome().kind, "import", "the import home an older build recorded is set");
  assert.equal(homeModule.currentHome().handle, target.handle, "with its handle");
  assert.equal(homeModule.currentHome().dirty, false, "and nothing unsaved");
}

rightToday("I1", "an edit while import writeback awaits its bytes leaves the import home unsaved", beat(async () => {
  const target = importDocument();
  await importFrom(target);
  const imported = homeModule.currentHome();
  attachImage("a");
  if (!soloFormat4Enabled()) noteSessionEdit();
  assert.equal(imported.dirty, true, "the import home has unsaved changes");
  const gates = createGates();
  gates.hold("blob.get");
  setBlobBackend({ name: "held", persistent: false, get: async (sha) => { await gates.pass("blob.get", sha); return null; } });
  const saving = importSavingOwner().saveBackToFile();
  await gates.arrived("blob.get");
  edit("Typed while the bytes were being prepared.");
  gates.release("blob.get");
  await saving;
  assert.equal(target.commits.length, 1, "the file was written");
  assert.equal(imported.dirty, true, "the import home is still unsaved after an edit made while its bytes were prepared");
}));

rightToday("I2", "import writeback acknowledges only the import home", beat(async () => {
  const target = importDocument();
  await importFrom(target);
  const imported = homeModule.currentHome();
  edit("Typed before the write back.");
  const before = observed();
  await importSavingOwner().saveBackToFile();
  assert.equal(target.commits.length, 1, "the file was written");
  assert.equal(imported.dirty, false, "the import home is saved");
  assert.equal(homeModule.currentHome(), before.home.record, "the home is the same record");
  assert.equal(unsavedChanges(), before.dirty, "the document's dirty state is unchanged");
  assert.equal(JSON.stringify(mergeBase()), before.base, "the document's baseline is unchanged");
  assert.equal(currentDocument().rev, before.rev, "the document's rev is unchanged");
  assert.equal(currentDocument().docId, before.docId, "the document's id is unchanged");
}));

const WRITEBACK_SOURCES = [
  ["txt", "notes.txt", () => "Alpha line.\n\nBeta line.\n"],
  ["md", "notes.md", () => "Alpha line.\n\nBeta line.\n"],
  ["csv", "plan.csv", () => "Visual,Audio\nWide,Alpha line.\nClose,Beta line.\n"],
  ["docx", "plan.docx", () => {
    const doc = exportDocumentOf(script("Source"));
    return buildDocx(doc, exportAssetsNow(doc));
  }]
];

async function writtenText(kind, bytes) {
  if (kind !== "docx") return new TextDecoder().decode(bytes);
  const zip = await zipRead(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  return new TextDecoder().decode(await zip.get("word/document.xml"));
}

rightToday("I3", "import writeback stores the document as it stood when the write back began, while its bytes are held, for every import format", beat(async () => {
  for (const [kind, name, source] of WRITEBACK_SOURCES) {
    const target = createHeldFileHandle({ name: name, text: source(), lastModified: 1000 });
    await importFrom(target);
    assert.equal(homeModule.currentHome().format, kind, "setup: the " + kind + " file is the import home's format");
    attachImage("a");
    edit("Captured words.");
    const gates = createGates();
    gates.hold("blob.get");
    setBlobBackend({ name: "held", persistent: false, get: async (sha) => { await gates.pass("blob.get", sha); return null; } });
    const saving = importSavingOwner().saveBackToFile();
    await gates.arrived("blob.get");
    edit("Typed while held.");
    gates.release("blob.get");
    await saving;
    setBlobBackend(null);
    assert.equal(target.commits.length, 1, "the " + kind + " file was written");
    const stored = await writtenText(kind, target.commits[0].bytes);
    assert.match(stored, /Captured words\./, "the stored " + kind + " holds the words typed before the write back");
    assert.doesNotMatch(stored, /Typed while held/, "the stored " + kind + " leaves out the words typed while its bytes were held");
    assert.match(currentDocument().rows[0].audioText, /Typed while held/, "the live document keeps the later words");
    assert.equal(homeModule.currentHome().dirty, true, "and the " + kind + " import home is still unsaved");
  }
}));

function heldTextFile(name, text) {
  const gates = createGates();
  gates.hold("text");
  return {
    gates: gates,
    file: { name: name, size: text.length, text: async () => { await gates.pass("text"); return text; } }
  };
}

function importModalShows(pattern) {
  return pattern.test(document.getElementById("import-preview").textContent);
}

rightToday("I4", "a file decoded for an import that was closed and opened again does not fill the reopened import", beat(async () => {
  useDocument(script("Importing"));
  const late = heldTextFile("late.csv", "Visual,Audio\nLate,Late words.\n");
  openImportModal();
  const decoding = openDocument({ kind: "import", file: late.file });
  await late.gates.arrived("text");
  closeImportModal();
  openImportModal();
  late.gates.release("text");
  await decoding;
  assert.equal(importModalShows(/late\.csv/), false, "the reopened import does not offer the earlier file");
  document.getElementById("import-textarea").value = "Typed line.";
  document.getElementById("import-confirm").click();
  assert.equal(currentDocument().rows.length, 3, "only the typed scene was imported");
  assert.doesNotMatch(JSON.stringify(currentDocument().rows), /Late words/, "the earlier file's scenes are not in the document");
}));

rightToday("I5", "a file decoded for an import into a document that was replaced meanwhile fills nothing", beat(async () => {
  useDocument(script("Importing"));
  const late = heldTextFile("late.csv", "Visual,Audio\nLate,Late words.\n");
  openImportModal();
  const decoding = openDocument({ kind: "import", file: late.file });
  await late.gates.arrived("text");
  await openDocument({ kind: "file", file: splitpageFile(script("Replacement", { docId: ID("5") })), handle: null, options: { skipSnapshot: true, silent: true } });
  assert.equal(currentDocument().docId, ID("5"), "setup: the other document is open");
  late.gates.release("text");
  await decoding;
  assert.equal(importModalShows(/late\.csv/), false, "the import does not offer the file decoded for the replaced document");
  closeImportModal();
}));

rightToday("I6", "confirming an import after its document was replaced adds nothing to the replacement", beat(async () => {
  useDocument(script("Importing"));
  openImportModal();
  document.getElementById("import-textarea").value = "Meant for the first document.";
  await openDocument({ kind: "file", file: splitpageFile(script("Replacement", { docId: ID("6") })), handle: null, options: { skipSnapshot: true, silent: true } });
  const replacement = currentDocument();
  const before = observed();
  const rows = JSON.stringify(replacement.rows);
  document.getElementById("toast-host").textContent = "";
  document.getElementById("import-confirm").click();
  assert.equal(currentDocument(), replacement, "the replacement is still open");
  assert.equal(JSON.stringify(currentDocument().rows), rows, "its scenes are unchanged");
  assertSame(before, "replacement");
  assert.equal(document.getElementById("import-modal").hidden, true, "the import closed");
  const told = document.getElementById("toast-host").textContent;
  assert.ok(told && !/Imported/.test(told), "the user is told nothing was imported");
}));

test("import writeback is the import destination's save: it waits behind a writeback in flight and runs after it", beat(async () => {
  const gates = createGates();
  const target = createHeldFileHandle({ name: "notes.txt", text: "Alpha line.\n\nBeta line.\n", lastModified: 1000, gates: gates });
  await importFrom(target);
  edit("Typed before the first write back.");
  gates.hold("file.close");
  const first = importSavingOwner().saveBackToFile();
  await gates.arrived("file.close");
  edit("Typed while the first write back was writing.");
  const second = importSavingOwner().saveBackToFile();
  for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(target.calls.filter((op) => op === "createWritable").length, 1, "the second write back has not opened the file while the first holds it");
  gates.release("file.close");
  await first;
  await second;
  assert.equal(target.commits.length, 2, "both write backs reached the file, one after the other");
  assert.equal(homeModule.currentHome().dirty, false, "the import home is saved once the second has landed");
}));

test("an import writeback that lands after another file was imported leaves the new import home's unsaved state alone", beat(async () => {
  const gates = createGates();
  const target = createHeldFileHandle({ name: "notes.txt", text: "Alpha line.\n\nBeta line.\n", lastModified: 1000, gates: gates });
  await importFrom(target);
  edit("Typed before the write back.");
  gates.hold("file.close");
  const saving = importSavingOwner().saveBackToFile();
  await gates.arrived("file.close");
  const other = createHeldFileHandle({ name: "other.txt", text: "Gamma line.\n\nDelta line.\n", lastModified: 2000 });
  await openWithImportHome(other.handle);
  const replaced = homeModule.currentHome();
  edit("Typed in the other file.");
  assert.equal(replaced.dirty, true);
  gates.release("file.close");
  await saving;
  assert.equal(target.commits.length, 1, "the first file was written");
  assert.equal(homeModule.currentHome(), replaced, "the other file is still the import home");
  assert.equal(replaced.dirty, true, "and still unsaved");
}));

test("a writeback queued behind another writes nothing once a different file was imported while it waited", beat(async () => {
  const gates = createGates();
  const target = createHeldFileHandle({ name: "notes.txt", text: "Alpha line.\n\nBeta line.\n", lastModified: 1000, gates: gates });
  await importFrom(target);
  edit("Typed before the write backs.");
  gates.hold("file.close");
  const first = importSavingOwner().saveBackToFile();
  await gates.arrived("file.close");
  const second = importSavingOwner().saveBackToFile();
  const other = createHeldFileHandle({ name: "other.txt", text: "Gamma line.\n\nDelta line.\n", lastModified: 2000 });
  await openWithImportHome(other.handle);
  const replaced = homeModule.currentHome();
  edit("Typed in the other file.");
  gates.release("file.close");
  await first;
  await second;
  assert.equal(target.commits.length, 1, "the first write back reached its own file");
  assert.equal(other.commits.length, 0, "the queued write back did not write the file imported after it was asked for");
  assert.equal(homeModule.currentHome(), replaced, "the other file is still the import home");
  assert.equal(replaced.dirty, true, "and still unsaved");
}));

function noDownloads() {
  const clicks = [];
  const make = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  const click = window.HTMLAnchorElement.prototype.click;
  URL.createObjectURL = () => "blob:m4-matrix/export";
  URL.revokeObjectURL = () => {};
  window.HTMLAnchorElement.prototype.click = function () { clicks.push(this.download); };
  return {
    clicks: clicks,
    restore: () => {
      URL.createObjectURL = make;
      URL.revokeObjectURL = revoke;
      window.HTMLAnchorElement.prototype.click = click;
    }
  };
}

rightToday("D1", "an export acknowledges nothing", beat(async () => {
  const target = heldFile(script("Exported", { docId: ID("9") }));
  await openFrom(target);
  edit("Typed before the exports.");
  const before = observed();
  const downloads = noDownloads();
  try {
    for (const kind of ["md", "html", "csv", "txt"]) {
      await localFileMenuControls().exportAs(kind);
      assertSame(before, "document after the " + kind + " export");
    }
  } finally {
    downloads.restore();
  }
  assert.equal(downloads.clicks.length, 4, "four files were handed to the browser");
  assert.equal(target.commits.length, 0, "and the document's own file was not written");

  const { fake, held } = withHeldDesktop();
  const picked = await openFromDesktop(fake, script("Exported on the desktop", { docId: ID("9") }));
  edit("Typed before the desktop export.");
  const desktopBefore = observed();
  const stored = await fake.readFile(picked.id);
  await localFileMenuControls().exportAs("md");
  assert.ok(held.calls.some((c) => c.op === "writeFile" && c.args[0] !== picked.id), "the export went to a file of its own");
  assertSame(desktopBefore, "document after the desktop export");
  assert.deepEqual(Array.from((await fake.readFile(picked.id)).bytes), Array.from(stored.bytes), "and the document's own file holds what it held");
}));
