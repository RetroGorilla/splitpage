import assert from "node:assert/strict";
import { after } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSoloDocument, replaceNarration, testOnBothEditors } from "./_m4-solo.mjs";
import { image } from "./golden-helpers.mjs";
import { blobStore } from "../adapters/storage/02c-blobs.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { applyTakenDraft } from "../bootstrap/wiring/drafts.ts";
import { localFileMenuControls, localFilesOwner, mountLocalFilesFeature, stopLocalFilesFeature } from "../bootstrap/wiring/local-files.ts";
import { currentHome } from "../bootstrap/wiring/location-owner.ts";
import { requestSave, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { documentTransitions, openDocument } from "../bootstrap/wiring/transition-owners.ts";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z7cAAAAASUVORK5CYII=";
let next = 0;

function script(title, visualImage) {
  const docId = "d" + (++next).toString(16).padStart(32, "0");
  return { schema: 2, paragraphsDecided: true, docId, title, rows: [{ id: "r1", audioText: title, visualImage }] };
}

function project(title, text = JSON.stringify(script(title, PNG))) {
  return new File([text], title + ".splitpage");
}

function holdRead(file) {
  const read = file.text.bind(file);
  const { promise: arrived, resolve: arrive } = Promise.withResolvers();
  const { promise: released, resolve: release } = Promise.withResolvers();
  Object.defineProperty(file, "text", { value: async () => { arrive(); await released; return read(); } });
  return { arrived, release };
}

function open(file) {
  return openDocument({ kind: "file", file, handle: null, options: { skipSnapshot: true } });
}

localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

testOnBothEditors("the last file read wins even when it started first", async t => {
  openSoloDocument(migrateRows(script("Current")));
  const slow = project("Slow");
  const read = holdRead(slow);
  t.after(read.release);
  const first = open(slow);
  await read.arrived;
  assert.equal(await open(project("Fast")), true);
  assert.equal(currentDocument().title, "Fast");
  read.release();
  assert.equal(await first, true);
  assert.equal(currentDocument().title, "Slow");
  assert.ok(currentDocument().rows[0].imageRef);
});

testOnBothEditors("edits made while reading a broken project stay in the live script", async t => {
  openSoloDocument(migrateRows(script("Current")));
  const file = project("Broken", "{");
  const read = holdRead(file);
  t.after(read.release);
  const opening = open(file);
  await read.arrived;
  replaceNarration("Words typed while reading");
  read.release();
  assert.equal(await opening, false);
  assert.equal(currentDocument().rows[0].audioText, "Words typed while reading");
  assert.match(document.getElementById("toast-host").textContent, /Broken\.splitpage doesn't look like a Splitpage file/);
});

function holdDigest(t, count = 1) {
  const subtle = globalThis.crypto.subtle;
  const digest = subtle.digest.bind(subtle);
  const gates = Array.from({ length: count }, () => {
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    const { promise: released, resolve: release } = Promise.withResolvers();
    t.after(release);
    return { arrive, arrived, release, released };
  });
  let next = 0;
  t.mock.method(subtle, "digest", async (...args) => {
    if (args[1].byteLength === 68) {
      const gate = gates[next++];
      if (gate) { gate.arrive(); await gate.released; }
    }
    return digest(...args);
  });
  return gates;
}

for (const [command, beforeRead, winner] of [
  ["Open", false, "Other file"],
  ["New", true, "From file"], ["New", false, "New script"],
  ["Restore", true, "From file"], ["Restore", false, "From file"],
  ["Cancel picker", false, "From file"]
]) testOnBothEditors(`${command} while opening ${beforeRead ? "reads the bytes" : "verifies pictures"} leaves ${winner}`, async t => {
  const original = migrateRows(script("Current"));
  openSoloDocument(original);
  const file = project("From file");
  const held = beforeRead ? holdRead(file) : holdDigest(t)[0];
  t.after(held.release);
  const opening = open(file);
  await held.arrived;
  if (command === "Open") {
    assert.equal(await open(project("Other file")), true);
  } else if (command === "New") {
    documentTransitions().startNew({ from: { document: migrateRows(script("New script")) }, reason: "test" });
  } else if (command === "Restore") {
    documentTransitions().restore({ from: { raw: { ...original, title: "Restored" } } });
    assert.equal(currentDocument().title, "Restored");
  } else {
    window.showOpenFilePicker = async () => { throw new DOMException("Picker cancelled", "AbortError"); };
    t.after(() => { delete window.showOpenFilePicker; });
    await localFilesOwner().openLocalFile();
  }
  held.release();
  assert.equal(await opening, winner === "From file");
  assert.equal(currentDocument().title, winner);
});

testOnBothEditors("Resume that waited for permission takes its place when its bytes are read", async t => {
  openSoloDocument(migrateRows(script("Current")));
  const [openHeld] = holdDigest(t);
  const file = project("From Resume");
  const permission = Promise.withResolvers();
  t.after(() => permission.resolve("denied"));
  localFileMenuControls().showResumeBanner({ name: file.name, requestPermission: () => permission.promise, getFile: async () => file });
  document.getElementById("resume-continue").click();
  const newer = open(project("From Open"));
  await openHeld.arrived;
  permission.resolve("granted");
  await until(() => currentDocument().title === "From Resume");
  openHeld.release();
  assert.equal(await newer, false);
  assert.equal(currentDocument().title, "From Resume");
});

async function openDisk() {
  const disk = createHeldFileHandle({ name: "Picture.splitpage", text: JSON.stringify(script("Picture", PNG)) });
  assert.equal(await openDocument({ kind: "file", file: await disk.handle.getFile(), handle: disk.handle }), true);
  return disk;
}

for (const failedSave of [false, true]) testOnBothEditors("reload keeps typing during verification" + (failedSave ? " after a save fails" : ""), async t => {
  openSoloDocument(migrateRows(script("Current")));
  const disk = await openDisk();
  const [held] = holdDigest(t);
  const reloading = localFilesOwner().reloadProjectFromDisk();
  await held.arrived;
  replaceNarration("Words that must stay unsaved");
  if (failedSave) {
    disk.failNext("close", new Error("Disk full"));
    assert.equal((await requestSave({ kind: "save" })).kind, "failed");
  }
  held.release();
  await reloading;
  assert.equal(currentDocument().rows[0].audioText, "Words that must stay unsaved");
  assert.equal(unsavedChanges(), true);
  assert.match(document.getElementById("toast-host").textContent, /not reloaded/);
});

testOnBothEditors("a save before a reread does not allow reload to replace subsequent edits", async t => {
  openSoloDocument(migrateRows(script("Current")));
  const disk = await openDisk();
  replaceNarration("First edit to be saved");
  const [first, second] = holdDigest(t, 2);
  const reloading = localFilesOwner().reloadProjectFromDisk();
  await first.arrived;
  assert.equal((await requestSave({ kind: "save" })).kind, "saved");
  first.release();
  await second.arrived;
  replaceNarration("Second edit stays in the editor");
  second.release();
  await reloading;
  assert.match(disk.text(), /First edit to be saved/);
  assert.equal(currentDocument().rows[0].audioText, "Second edit stays in the editor");
  assert.equal(unsavedChanges(), true);
});

testOnBothEditors("reload gives up when the user starts a different script", async t => {
  openSoloDocument(migrateRows(script("Current")));
  await openDisk();
  const [held] = holdDigest(t);
  const reloading = localFilesOwner().reloadProjectFromDisk();
  await held.arrived;
  documentTransitions().startNew({ from: { document: migrateRows(script("Different")) }, reason: "test" });
  held.release();
  await reloading;
  assert.equal(currentDocument().title, "Different");
});

testOnBothEditors("reload rereads a save that finished during picture verification", async t => {
  openSoloDocument(migrateRows(script("Current")));
  const disk = createHeldFileHandle({ name: "Picture.splitpage", text: JSON.stringify(script("Picture", PNG)), lastModified: 1000 });
  assert.equal(await openDocument({ kind: "file", file: await disk.handle.getFile(), handle: disk.handle }), true);
  const subtle = globalThis.crypto.subtle;
  const digest = subtle.digest.bind(subtle);
  const { promise: arrived, resolve: arrive } = Promise.withResolvers();
  const { promise: released, resolve: release } = Promise.withResolvers();
  let held = false;
  t.after(release);
  t.mock.method(subtle, "digest", async (...args) => {
    if (!held) { held = true; arrive(); await released; }
    return digest(...args);
  });
  const reloading = localFilesOwner().reloadProjectFromDisk();
  await arrived;
  replaceNarration("Newer words saved during reload");
  assert.equal((await requestSave({ kind: "save" })).kind, "saved");
  assert.match(disk.text(), /Newer words saved during reload/);
  release();
  await reloading;
  assert.equal(currentDocument().rows[0].audioText, "Newer words saved during reload");
  assert.equal(unsavedChanges(), false);
});

testOnBothEditors("reload rereads a save that finished during the file's text read", async t => {
  openSoloDocument(migrateRows(script("Current")));
  const disk = createHeldFileHandle({ name: "Picture.splitpage", text: JSON.stringify(script("Picture", PNG)) });
  assert.equal(await openDocument({ kind: "file", file: await disk.handle.getFile(), handle: disk.handle }), true);
  const oldFile = await disk.handle.getFile();
  const read = holdRead(oldFile);
  const getFile = disk.handle.getFile;
  let first = true;
  t.after(read.release);
  t.mock.method(disk.handle, "getFile", async () => {
    if (!first) return getFile();
    first = false;
    return oldFile;
  });
  const reloading = localFilesOwner().reloadProjectFromDisk();
  await read.arrived;
  replaceNarration("Newer words saved during the text read");
  assert.equal((await requestSave({ kind: "save" })).kind, "saved");
  read.release();
  await reloading;
  assert.equal(currentDocument().rows[0].audioText, "Newer words saved during the text read");
});

function mismatchedMarkdown(title, beats, picture = () => PNG) {
  const rows = Array.from({ length: beats }, (_, i) => `| ${i + 1} | ![](${picture(i)}) | ${title} ${i + 1} | todo |`);
  const header = `# ${title}\n\n| # | Visual | Audio | Status |\n| --- | --- | --- | --- |\n`;
  return new File([header, rows.join("\n"), "\n\n~~~~splitpage\n", JSON.stringify(script(title)), "\n~~~~\n"], title + ".md");
}

async function until(predicate) {
  for (let turn = 0; turn < 1000 && !predicate(); turn++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.ok(predicate());
}

testOnBothEditors("replacing a Markdown prompt ends the first read and adopts only the second table", async t => {
  openSoloDocument(migrateRows(script("Current")));
  const modal = document.getElementById("md-rows-modal");
  const detail = document.getElementById("md-rows-detail");
  const useTable = document.getElementById("md-rows-table");
  t.after(() => { if (!modal.hidden) useTable.click(); });
  const first = open(mismatchedMarkdown("First", 2));
  await until(() => !modal.hidden && detail.textContent.includes("table in it now has 2"));
  const second = open(mismatchedMarkdown("Second", 3));
  await until(() => !modal.hidden && detail.textContent.includes("table in it now has 3"));
  assert.equal(await first, false);
  assert.equal(currentDocument().title, "Current");
  await until(() => document.querySelector(".busy-bar.is-on"));
  useTable.click();
  assert.equal(await second, true);
  assert.equal(currentDocument().title, "Second");
  assert.equal(currentDocument().rows.length, 3);
  assert.ok(currentDocument().rows.every(row => row.imageRef));
  assert.equal(document.querySelector(".busy-bar.is-on"), null);
});

testOnBothEditors("an older picture read cannot replace a newer Markdown question", async t => {
  openSoloDocument(migrateRows(script("Current")));
  const modal = document.getElementById("md-rows-modal");
  const detail = document.getElementById("md-rows-detail");
  const useTable = document.getElementById("md-rows-table");
  const [held] = holdDigest(t);
  t.after(() => { if (!modal.hidden) useTable.click(); });
  let olderFinished = false;
  const older = open(mismatchedMarkdown("Earlier", 2));
  void older.then(() => { olderFinished = true; });
  await held.arrived;
  const newer = open(mismatchedMarkdown("Later", 3));
  await until(() => !modal.hidden && detail.textContent.includes("table in it now has 3"));
  held.release();
  await until(() => olderFinished || detail.textContent.includes("table in it now has 2"));
  assert.match(detail.textContent, /table in it now has 3/);
  useTable.click();
  assert.equal(await newer, true);
  assert.equal(await older, false);
  assert.equal(currentDocument().title, "Later");
});

testOnBothEditors("opening a project ends the previous Markdown prompt and reading bar", async () => {
  openSoloDocument(migrateRows(script("Current")));
  const modal = document.getElementById("md-rows-modal");
  const reading = open(mismatchedMarkdown("Earlier", 2));
  await until(() => !modal.hidden && document.querySelector(".busy-bar.is-on"));
  assert.equal(await open(project("Later")), true);
  const hidden = modal.hidden;
  const busy = document.querySelector(".busy-bar.is-on");
  document.getElementById("md-rows-table").click();
  assert.equal(await reading, false);
  assert.equal(currentDocument().title, "Later");
  assert.equal(hidden, true);
  assert.equal(busy, null);
});

testOnBothEditors("using an edited Markdown table decodes its 80 pictures once", async t => {
  openSoloDocument(migrateRows(script("Current")));
  const verified = t.mock.method(crypto.subtle, "digest");
  const fallback = t.mock.method(blobStore, "internDataUrl");
  const opening = open(mismatchedMarkdown("Many pictures", 80, i => image("png", 10, i + 1).dataUrl));
  const modal = document.getElementById("md-rows-modal");
  await until(() => !modal.hidden);
  document.getElementById("md-rows-table").click();
  assert.equal(await opening, true);
  assert.equal(currentDocument().rows.length, 80);
  assert.equal(verified.mock.callCount(), 80);
  assert.equal(fallback.mock.callCount(), 0);
});

testOnBothEditors("draft recovery keeps words typed while verifying the disk copy", async t => {
  openSoloDocument(migrateRows(script("Current")));
  const fake = window.__desktopTest.makeFakeBackend();
  window.__desktopTest.setBackend(fake);
  t.after(() => window.__desktopTest.restoreBackend());
  const file = await fake.saveFileDialog({ suggestedName: "Recovery.splitpage" });
  const original = script("Recovery", PNG);
  await fake.writeFile(file.id, JSON.stringify(original));
  const mine = { ...original, rows: [{ ...original.rows[0], audioText: "Draft words" }] };
  const [held] = holdDigest(t);
  const restoring = applyTakenDraft({ header: { origin: { kind: "file", fileName: file.name } }, file, baseJson: JSON.stringify(original), stateJson: JSON.stringify(mine) });
  await held.arrived;
  replaceNarration("Words typed during recovery");
  held.release();
  assert.equal(await restoring, "kept");
  assert.equal(currentDocument().rows[0].audioText, "Words typed during recovery");
  assert.equal(unsavedChanges(), true);
});

for (const route of ["picker", "resume"]) testOnBothEditors(route + " notices a save during its first getFile", async t => {
  openSoloDocument(migrateRows(script("Current")));
  const disk = await openDisk();
  const twin = disk.twin();
  const getFile = twin.getFile;
  const { promise: arrived, resolve: arrive } = Promise.withResolvers();
  const { promise: released, resolve: release } = Promise.withResolvers();
  t.after(release);
  t.mock.method(twin, "getFile", async () => { const file = await getFile(); arrive(); await released; return file; });
  window.showOpenFilePicker = async () => [twin];
  t.after(() => { delete window.showOpenFilePicker; });
  const opening = route === "picker" ? localFilesOwner().openLocalFile() : localFilesOwner().resumeFromHandle(twin);
  await arrived;
  replaceNarration("Saved while getFile was held");
  assert.equal((await requestSave({ kind: "save" })).kind, "saved");
  release();
  await opening;
  assert.equal(currentHome().handle, twin);
  assert.equal(currentDocument().rows[0].audioText, "Saved while getFile was held");
});

testOnBothEditors("an outside write during a read is detected by the next save", async t => {
  openSoloDocument(migrateRows(script("Current")));
  const disk = await openDisk();
  const stamp = disk.lastModified();
  const old = await disk.handle.getFile();
  const [held] = holdDigest(t);
  const opening = openDocument({ kind: "file", file: old, handle: disk.handle });
  await held.arrived;
  const outside = await disk.handle.createWritable();
  await outside.write(disk.text().replace('"audioText":"Picture"', '"audioText":"Written elsewhere"'));
  await outside.close();
  held.release();
  assert.equal(await opening, true);
  assert.equal(currentHome().lastModified, stamp);
  assert.equal(currentDocument().rows[0].audioText, "Picture");
  replaceNarration("Edited here");
  const result = await requestSave({ kind: "autosave" });
  assert.equal(result.kind, "refused");
  assert.match(disk.text(), /Written elsewhere/);
});

testOnBothEditors("stopping the file owner ends the reading bar while the file is still held", async t => {
  openSoloDocument(migrateRows(script("Current")));
  const file = project("Still reading");
  const read = holdRead(file);
  t.after(read.release);
  const opening = open(file);
  await read.arrived;
  await until(() => document.querySelector(".busy-bar.is-on"));
  stopLocalFilesFeature();
  try {
    assert.equal(document.querySelector(".busy-bar.is-on"), null);
    read.release();
    assert.equal(await opening, false);
    assert.equal(currentDocument().title, "Current");
  } finally {
    mountLocalFilesFeature();
  }
});
