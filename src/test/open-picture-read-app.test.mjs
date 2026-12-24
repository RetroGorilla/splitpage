import assert from "node:assert/strict";
import { after } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSoloDocument, replaceNarration, testOnBothEditors } from "./_m4-solo.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { localFilesOwner, mountLocalFilesFeature, stopLocalFilesFeature } from "../bootstrap/wiring/local-files.ts";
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

testOnBothEditors("the order of competing opens still follows completion of their reads", async t => {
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

testOnBothEditors("a restore can land while a file is still being read", async t => {
  const original = migrateRows(script("Current"));
  openSoloDocument(original);
  const file = project("From file");
  const read = holdRead(file);
  t.after(read.release);
  const opening = open(file);
  await read.arrived;
  documentTransitions().restore({ from: { raw: { ...original, title: "Restored" } } });
  assert.equal(currentDocument().title, "Restored");
  read.release();
  assert.equal(await opening, true);
  assert.equal(currentDocument().title, "From file");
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

function mismatchedMarkdown(title, beats) {
  const rows = Array.from({ length: beats }, (_, i) => `| ${i + 1} | ![](${PNG}) | ${title} ${i + 1} | todo |`);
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
