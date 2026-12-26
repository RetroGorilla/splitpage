import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { testOnBothEditors, openSoloDocument, replaceNarration } from "./_m4-solo.mjs";
import { fileLockName, lockFile } from "../adapters/files/file-lock.ts";
import { checkFileConflict, writeToHandle } from "../adapters/files/file-target.ts";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { openDocument } from "../bootstrap/wiring/transition-owners.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { amendHome, currentHome, setHome } from "../bootstrap/wiring/location-owner.ts";
import { autoSavePolicy, confirmSavedNow, fileConflicts, requestSave, savesWriting, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";

await bootApp(undefined, { onboarded: true });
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
  if (file) {
    setHome("file", { handle: file.handle, format: "splitpage", name: file.handle.name });
    amendHome(currentHome(), { lastModified: 1000 });
  }
  setAutoSaveEnabled(false);
  confirmSavedNow();
}

const lockWaitMs = 3000;

async function queued(file) {
  const name = fileLockName(file.handle.name);
  return (await navigator.locks.query()).pending.some(lock => lock.name === name);
}

async function saveWhileLocked(t, file, kind) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const saving = requestSave({ kind });
  await until(() => queued(file));
  t.mock.timers.tick(lockWaitMs - 1);
  assert.equal(await queued(file), true);
  t.mock.timers.tick(1);
  return saving;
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
    assert.equal((await saveWhileLocked(t, file, "save")).kind, "refused");
    assert.equal(unsavedChanges(), true);
    assert.equal(window.dispatchEvent(new window.Event("beforeunload", { cancelable: true })), false);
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

for (const [kind, unreadable] of [["save", null], ["saveAs", "at the picker"], ["saveAs", "before close"]]) {
  testOnBothEditors(kind + " protects the picked project after another tab saves" + (unreadable ? " with a read failure " + unreadable : ""), async t => {
    const doc = script("Base.");
    const destination = heldFile(t, "picked.splitpage", doc);
    const original = kind === "saveAs" ? heldFile(t, "source.splitpage", doc) : null;
    open(doc, original);
    replaceNarration("Picking tab.");
    const handle = destination.twin();
    let cannotRead = false;
    if (unreadable) {
      const read = handle.getFile;
      let reads = 0;
      handle.getFile = async () => {
        if (cannotRead || (unreadable === "at the picker" && ++reads <= 2)) throw new DOMException("Read unavailable", "NotReadableError");
        return read();
      };
    }
    window.showSaveFilePicker = async () => handle;
    destination.holdOp("write", 1);
    const pending = requestSave({ kind });
    await destination.arrivedAt("write");
    try {
      assert.ok(await writeToHandle(destination.handle, bytes(script("Other tab.", doc.docId))));
    } finally {
      cannotRead = unreadable === "before close";
      destination.releaseOp("write");
    }
    assert.equal((await pending).kind, "refused");
    assert.equal(fileConflicts().current()?.fileName, handle.name);
    assert.equal(unsavedChanges(), true);
    assert.equal(textOnDisk(destination), "Other tab.");
  });
}

testOnBothEditors("Save As keeps another tab's same-length save that lands while the picked file is first read", async t => {
  const doc = script("Base.");
  const original = heldFile(t, "source.splitpage", doc);
  const destination = heldFile(t, "raced.splitpage", doc);
  const theirs = bytes(script("Kept.", doc.docId));
  assert.equal(theirs.length, bytes(doc).length);
  const handle = destination.twin();
  const read = handle.getFile;
  let landed = false;
  handle.getFile = async () => {
    const file = await read();
    if (!landed) {
      landed = true;
      assert.ok(await writeToHandle(destination.handle, theirs));
    }
    return file;
  };
  open(doc, original);
  replaceNarration("The copy.");
  window.showSaveFilePicker = async () => handle;
  assert.equal((await requestSave({ kind: "saveAs" })).kind, "refused");
  assert.equal(textOnDisk(destination), "Kept.");
  assert.equal(unsavedChanges(), true);
  assert.equal(fileConflicts().current()?.fileName, handle.name);
});

testOnBothEditors("Save As can finish after only the picked file's timestamp changes", async t => {
  const doc = script("Base.");
  const original = heldFile(t, "source.splitpage", doc);
  const destination = heldFile(t, "touched.splitpage", doc);
  const handle = destination.twin();
  let stamp = 1000;
  handle.getFile = async () => new File([destination.text()], handle.name, { lastModified: stamp });
  open(doc, original);
  replaceNarration("The copy.");
  window.showSaveFilePicker = async () => handle;
  destination.holdOp("write", 1);
  const saving = requestSave({ kind: "saveAs" });
  await destination.arrivedAt("write");
  stamp++;
  destination.releaseOp("write");
  assert.equal((await saving).kind, "saved");
  assert.equal(textOnDisk(destination), "The copy.");
  assert.equal(fileConflicts().current(), null);
});

testOnBothEditors("Save in place checks the file before close without Web Locks", async t => {
  const locks = Object.getOwnPropertyDescriptor(globalThis.navigator, "locks");
  Object.defineProperty(globalThis.navigator, "locks", { configurable: true, value: undefined });
  t.after(() => {
    if (locks) Object.defineProperty(globalThis.navigator, "locks", locks);
    else delete globalThis.navigator.locks;
  });
  const doc = script("Base.");
  const file = heldFile(t, "unlocked.splitpage", doc);
  open(doc, file);
  replaceNarration("Saving tab.");
  file.holdOp("write", 1);
  const pending = requestSave({ kind: "save" });
  await file.arrivedAt("write");
  try {
    assert.ok(await writeToHandle(file.twin(), bytes(script("Other tab.", doc.docId))));
  } finally {
    file.releaseOp("write");
  }
  assert.equal((await pending).kind, "refused");
  assert.equal(fileConflicts().current()?.fileName, file.handle.name);
  assert.equal(unsavedChanges(), true);
  assert.equal(textOnDisk(file), "Other tab.");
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
    assert.equal((await saveWhileLocked(t, file, "autosave")).kind, "refused");
    assert.equal(policy.halted(), "");
    assert.equal(policy.pending(), true);
    assert.equal(unsavedChanges(), true);
    assert.doesNotMatch(document.getElementById("toast-host").textContent, /autosave-busy\.splitpage/);
    assert.equal(textOnDisk(file), "Base.");
  } finally {
    release();
  }
  t.mock.timers.tick(policy.timing.idle);
  await file.arrivedAt("close");
  file.releaseOp("close");
  await Promise.all(savesWriting().map(write => write.settled));
  assert.equal(textOnDisk(file), "Waiting for autosave.");
  assert.equal(unsavedChanges(), false);
});

testOnBothEditors("a Save of a saved script that finds the file locked leaves it saved", async t => {
  const doc = script("Base.");
  const file = heldFile(t, "saved-busy.splitpage", doc);
  open(doc, file);
  const release = await lockFile(file.handle);
  assert.equal(typeof release, "function");
  try {
    assert.equal((await saveWhileLocked(t, file, "save")).kind, "refused");
    assert.equal(unsavedChanges(), false);
  } finally {
    release();
  }
});

testOnBothEditors("manual Save retries automatically when a different file has the same name", async t => {
  const doc = script("Base.");
  const file = heldFile(t, "same-name.splitpage", doc);
  const otherFile = heldFile(t, file.handle.name, script("Other file."));
  open(doc, file);
  replaceNarration("Waiting to save.");
  setAutoSaveEnabled(true);
  const policy = autoSavePolicy();
  const idle = policy.timing.idle;
  policy.timing.idle = 10;
  policy.clear();
  t.after(() => { policy.timing.idle = idle; setAutoSaveEnabled(false); });
  file.holdOp("close", 1);
  otherFile.holdOp("close", 1);
  const other = writeToHandle(otherFile.handle, bytes(script("Other file saved.")));
  await otherFile.arrivedAt("close");
  try {
    assert.equal((await saveWhileLocked(t, file, "save")).kind, "refused");
    assert.match(document.getElementById("toast-host").textContent, /Another tab is still saving a file named same-name\.splitpage/);
    assert.equal(unsavedChanges(), true);
    assert.equal(window.dispatchEvent(new window.Event("beforeunload", { cancelable: true })), false);
    assert.equal(textOnDisk(file), "Base.");
    assert.equal(policy.pending(), true);
  } finally {
    otherFile.releaseOp("close");
    await other;
  }
  t.mock.timers.tick(policy.timing.idle);
  await file.arrivedAt("close");
  file.releaseOp("close");
  await Promise.all(savesWriting().map(write => write.settled));
  assert.equal(unsavedChanges(), false);
  assert.equal(textOnDisk(file), "Waiting to save.");
  assert.equal(textOnDisk(otherFile), "Other file saved.");
});

const toasts = () => document.getElementById("toast-host");

async function until(done, step = () => {}) {
  const started = process.hrtime.bigint();
  while (!await done()) {
    assert.ok(process.hrtime.bigint() - started < 15_000_000_000n, "the app did not get there in time");
    step();
    await new Promise(resolve => setImmediate(resolve));
  }
}

async function leaveWhileLocked(t) {
  const doc = script("Base.");
  const file = heldFile(t, "left-behind.splitpage", doc);
  open(doc, file);
  replaceNarration("Last words.");
  toasts().textContent = "";
  setAutoSaveEnabled(true);
  t.after(() => setAutoSaveEnabled(false));
  const release = await lockFile(file.handle);
  assert.equal(typeof release, "function");
  t.after(release);
  const other = script("Next script.");
  await openDocument({ kind: "file", file: new File([bytes(other)], "next.splitpage"), handle: null, options: { skipSnapshot: true, silent: true } });
  assert.equal(currentDocument().rows[0].audioText, "Next script.");
  return { file, release };
}

testOnBothEditors("a script left while another tab holds its file is still saved once the file is free", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { file, release } = await leaveWhileLocked(t);
  await until(() => queued(file));
  t.mock.timers.tick(lockWaitMs);
  t.mock.timers.tick(500);
  assert.equal(await queued(file), true);
  assert.equal(textOnDisk(file), "Base.");
  release();
  await until(() => textOnDisk(file) === "Last words.");
  assert.doesNotMatch(toasts().textContent, /was not saved/);
});

testOnBothEditors("a script left while its file stays held says it was not saved", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { file } = await leaveWhileLocked(t);
  await until(() => /was not saved/.test(toasts().textContent), () => t.mock.timers.tick(100));
  assert.match(toasts().textContent, /The previous script was not saved to left-behind\.splitpage, because another tab is still saving a file with that name\./);
  assert.doesNotMatch(toasts().textContent, /Try saving again/);
  assert.equal(textOnDisk(file), "Base.");
  assert.equal(savesWriting().length, 0);
});

testOnBothEditors("autosave to the original file keeps the dialog for a refused Save As open", async t => {
  const doc = script("Base.");
  const original = heldFile(t, "kept-original.splitpage", doc);
  const destination = heldFile(t, "kept-copy.splitpage", doc);
  open(doc, original);
  replaceNarration("The copy.");
  window.showSaveFilePicker = async () => destination.handle;
  destination.holdOp("write", 1);
  const copying = requestSave({ kind: "saveAs" });
  await destination.arrivedAt("write");
  try {
    assert.ok(await writeToHandle(destination.twin(), bytes(script("Other tab.", doc.docId))));
  } finally {
    destination.releaseOp("write");
  }
  assert.equal((await copying).kind, "refused");
  setAutoSaveEnabled(true);
  t.after(() => setAutoSaveEnabled(false));
  assert.equal((await requestSave({ kind: "autosave" })).kind, "saved");
  assert.equal(textOnDisk(original), "The copy.");
  assert.equal(fileConflicts().current()?.kind, "picked");
  assert.equal(document.getElementById("file-conflict-modal").hidden, false);
  fileConflicts().close();
});

testOnBothEditors("loading the newer file does not report the replaced script as unsaved", async t => {
  const doc = script("Base.");
  const file = heldFile(t, "newer.splitpage", doc);
  open(doc, file);
  replaceNarration("Mine.");
  assert.ok(await writeToHandle(file.twin(), bytes(script("Theirs.", doc.docId))));
  assert.equal((await requestSave({ kind: "save" })).kind, "refused");
  toasts().textContent = "";
  document.getElementById("file-conflict-reload").click();
  await until(() => currentDocument().rows[0].audioText === "Theirs." && !fileConflicts().current());
  assert.doesNotMatch(toasts().textContent, /was not saved/);
});

async function leaveWithAWriteHeld(t) {
  const doc = script("Base.");
  const file = heldFile(t, "two-writes.splitpage", doc);
  open(doc, file);
  replaceNarration("First words.");
  toasts().textContent = "";
  setAutoSaveEnabled(true);
  t.after(() => setAutoSaveEnabled(false));
  file.holdOp("close", 1);
  const saving = requestSave({ kind: "autosave" });
  await file.arrivedAt("close");
  replaceNarration("Last words.");
  const next = lockFile(file.handle, navigator.locks, 600000);
  t.after(async () => { const release = await next; if (typeof release === "function") release(); });
  const other = script("Next script.");
  await openDocument({ kind: "file", file: new File([bytes(other)], "second.splitpage"), handle: null, options: { skipSnapshot: true, silent: true } });
  file.releaseOp("close");
  const release = await next;
  assert.equal(typeof release, "function");
  assert.equal(textOnDisk(file), "First words.");
  return { file, release, saving };
}

testOnBothEditors("the last words of a left script are written once another holder lets go of its file", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { file, release } = await leaveWithAWriteHeld(t);
  await until(() => queued(file));
  t.mock.timers.tick(lockWaitMs);
  t.mock.timers.tick(lockWaitMs);
  assert.equal(await queued(file), true);
  assert.equal(textOnDisk(file), "First words.");
  release();
  await until(() => textOnDisk(file) === "Last words.");
  await until(() => !savesWriting().length);
  assert.doesNotMatch(toasts().textContent, /were not saved|was not saved/);
});

testOnBothEditors("the last words of a left script name the other tab when its file stays held", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { file, saving } = await leaveWithAWriteHeld(t);
  await until(() => /was not saved/.test(toasts().textContent), () => t.mock.timers.tick(100));
  assert.match(toasts().textContent, /The previous script was not saved to two-writes\.splitpage, because another tab is still saving a file with that name\./);
  assert.doesNotMatch(toasts().textContent, /could not be verified/);
  assert.equal((await saving).kind, "refused");
  assert.equal(textOnDisk(file), "First words.");
});

testOnBothEditors("a waiting manual save of a left script does not hold back autosave of the script on screen", async t => {
  const doc = script("Base.");
  const file = heldFile(t, "left-manual.splitpage", doc);
  open(doc, file);
  replaceNarration("Left words.");
  const release = await lockFile(file.handle);
  assert.equal(typeof release, "function");
  t.after(release);
  const leaving = requestSave({ kind: "save" });
  const other = script("Base.");
  const next = heldFile(t, "on-screen.splitpage", other);
  await openDocument({ kind: "file", file: await next.handle.getFile(), handle: next.handle, options: { skipSnapshot: true, silent: true } });
  setAutoSaveEnabled(true);
  const policy = autoSavePolicy();
  const idle = policy.timing.idle;
  policy.timing.idle = 10;
  policy.clear();
  t.after(() => { policy.timing.idle = idle; setAutoSaveEnabled(false); });
  replaceNarration("On screen.");
  const started = process.hrtime.bigint();
  await until(() => textOnDisk(next) === "On screen.");
  assert.ok(process.hrtime.bigint() - started < 2_000_000_000n, "autosave waited for the other script's save");
  assert.equal(textOnDisk(file), "Base.");
  release();
  await leaving;
  assert.equal(textOnDisk(file), "Left words.");
  assert.equal(textOnDisk(next), "On screen.");
});

testOnBothEditors("Save writes the script on screen while a left script still waits for its file", async t => {
  const doc = script("Base.");
  const left = heldFile(t, "left-waiting.splitpage", doc);
  open(doc, left);
  replaceNarration("Left words.");
  const release = await lockFile(left.handle);
  assert.equal(typeof release, "function");
  t.after(release);
  const leaving = requestSave({ kind: "save" });
  const other = script("Base.");
  const next = heldFile(t, "shown.splitpage", other);
  await openDocument({ kind: "file", file: await next.handle.getFile(), handle: next.handle, options: { skipSnapshot: true, silent: true } });
  replaceNarration("On screen.");
  const button = document.getElementById("btn-save");
  const status = () => button.getAttribute("data-status");
  const card = () => {
    document.getElementById("btn-file").click();
    const text = document.getElementById("fm-card-meta").textContent;
    document.getElementById("btn-file").click();
    return text;
  };
  assert.equal(button.disabled, false);
  assert.notEqual(status(), "Saving…");
  assert.match(card(), /Unsaved changes/);

  next.holdOp("close", 1);
  button.click();
  await next.arrivedAt("close");
  assert.equal(status(), "Saving…");
  assert.equal(button.disabled, true);
  next.releaseOp("close");
  await until(() => document.getElementById("save-status").textContent === "Saved");
  assert.equal(status(), "Autosave off");
  assert.equal(button.getAttribute("data-dirty"), "false");
  assert.equal(button.disabled, false);
  assert.match(card(), /^All changes saved/);
  assert.equal(textOnDisk(next), "On screen.");
  assert.equal(textOnDisk(left), "Base.");
  assert.equal(savesWriting().length, 1, "the left script's save is still waiting");

  release();
  await leaving;
  assert.equal(textOnDisk(left), "Left words.");
  assert.equal(textOnDisk(next), "On screen.");
});
