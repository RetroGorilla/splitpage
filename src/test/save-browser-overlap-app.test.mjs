import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { testOnBothEditors, openSoloDocument, replaceNarration } from "./_m4-solo.mjs";
import { lockFile } from "../adapters/files/file-lock.ts";
import { checkFileConflict, writeToHandle } from "../adapters/files/file-target.ts";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { amendHome, currentHome, setHome } from "../bootstrap/wiring/location-owner.ts";
import { autoSavePolicy, confirmSavedNow, fileConflicts, requestSave, savesWriting, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

let next = 0;
function script(text, docId = "d" + (++next).toString(16).padStart(32, "a")) {
  return migrateRows({ schema: 5, title: "Pilot", docId, rows: [{ id: "r1", visualText: "Wide", audioText: text, status: "todo" }] });
}

const bytes = (doc) => buildSplitpageFile(exportDocumentOf(doc));
const textOnDisk = (file) => JSON.parse(file.text()).rows[0].audioText;

function heldFile(t, name, doc) {
  const file = createHeldFileHandle({ name, text: doc ? bytes(doc) : "", lastModified: 1000 });
  t.after(() => {
    file.gates.releaseAll("file.close");
    file.gates.releaseAll("file.write");
    delete window.showSaveFilePicker;
  });
  return file;
}

function open(doc, file) {
  setHome("none");
  openSoloDocument(doc);
  setHome("file", { handle: file.handle, format: "splitpage", name: file.handle.name });
  amendHome(currentHome(), { lastModified: 1000 });
  setAutoSaveEnabled(false);
  confirmSavedNow();
}

testOnBothEditors("Save keeps unsaved words when another tab's file close exceeds the lock wait", async t => {
  const doc = script("Base.");
  const file = heldFile(t, "slow-tab.splitpage", doc);
  open(doc, file);
  replaceNarration("Waiting tab.");
  file.holdOp("close", 1);
  const other = writeToHandle(file.twin(), bytes(script("First tab.", doc.docId)));
  await file.arrivedAt("close");
  try {
    assert.equal((await requestSave({ kind: "save" })).kind, "refused");
    assert.equal(unsavedChanges(), true);
    assert.match(document.getElementById("toast-host").textContent, /another tab/i);
    assert.equal(textOnDisk(file), "Base.");
  } finally {
    file.releaseOp("close");
    await other;
  }
  assert.equal(textOnDisk(file), "First tab.");
  assert.equal((await requestSave({ kind: "save" })).kind, "refused");
  assert.equal(fileConflicts().current()?.fileName, file.handle.name);
});

testOnBothEditors("Save As asks again when another tab saves to the chosen project before close", async t => {
  const doc = script("Base.");
  const original = heldFile(t, "original.splitpage", doc);
  const destination = heldFile(t, "existing-copy.splitpage", doc);
  open(doc, original);
  replaceNarration("Copying tab.");
  destination.holdOp("write", 1);
  window.showSaveFilePicker = async () => destination.handle;
  const copying = requestSave({ kind: "saveAs" });
  await destination.arrivedAt("write");
  try {
    const other = destination.twin();
    assert.ok(await writeToHandle(other, bytes(script("Second tab.", doc.docId)), undefined, undefined, undefined,
      async () => (await checkFileConflict(other, 1000)).ok));
  } finally {
    destination.releaseOp("write");
    await copying;
  }
  assert.equal((await copying).kind, "refused");
  assert.equal(fileConflicts().current()?.fileName, destination.handle.name);
  assert.equal(document.getElementById("file-conflict-modal").hidden, false);
  assert.match(document.getElementById("file-conflict-detail").textContent, /existing-copy\.splitpage changed on disk/);
  assert.equal(document.getElementById("file-conflict-reload").hidden, true);
  assert.equal(document.getElementById("file-conflict-overwrite").hidden, true);
  assert.equal(unsavedChanges(), true);
  assert.equal(currentHome().handle, original.handle);
  assert.equal(textOnDisk(destination), "Second tab.");
  assert.equal(textOnDisk(original), "Base.");

  const empty = heldFile(t, "empty.splitpage");
  empty.holdOp("close", 1);
  window.showSaveFilePicker = async () => empty.handle;
  document.getElementById("file-conflict-copy").click();
  await empty.arrivedAt("close");
  empty.releaseOp("close");
  await Promise.all(savesWriting().map(write => write.settled));
  assert.equal(unsavedChanges(), false);
  assert.equal(fileConflicts().current(), null);
  assert.equal(currentHome().handle, empty.handle);
  assert.equal(textOnDisk(empty), "Copying tab.");
  assert.equal(textOnDisk(destination), "Second tab.");
  assert.equal(textOnDisk(original), "Base.");
});

test("autosave quietly schedules another attempt when a tab holds the file lock", async t => {
  const doc = script("Base.");
  const file = heldFile(t, "autosave-busy.splitpage", doc);
  open(doc, file);
  replaceNarration("Waiting for autosave.");
  setAutoSaveEnabled(true);
  const policy = autoSavePolicy();
  const idle = policy.timing.idle;
  policy.timing.idle = 10;
  policy.clear();
  t.after(() => { policy.timing.idle = idle; setAutoSaveEnabled(false); });
  file.holdOp("close", 1);
  const release = await lockFile(file.handle);
  assert.equal(typeof release, "function");
  try {
    assert.equal((await requestSave({ kind: "autosave" })).kind, "refused");
    assert.equal(policy.halted(), "");
    assert.equal(policy.pending(), true);
    assert.equal(unsavedChanges(), true);
    assert.doesNotMatch(document.getElementById("toast-host").textContent, /autosave-busy\.splitpage/);
    assert.equal(textOnDisk(file), "Base.");
  } finally {
    release();
  }
  await file.arrivedAt("close");
  file.releaseOp("close");
  await Promise.all(savesWriting().map(write => write.settled));
  assert.equal(textOnDisk(file), "Waiting for autosave.");
  assert.equal(unsavedChanges(), false);
});
