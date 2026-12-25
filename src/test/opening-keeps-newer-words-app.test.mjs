import assert from "node:assert/strict";
import { Blob as NodeBlob } from "node:buffer";
import { readFileSync } from "node:fs";
import { after } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSoloDocument, replaceNarration, testOnBothEditors } from "./_m4-solo.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { localFilesOwner } from "../bootstrap/wiring/local-files.ts";
import { requestSave, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { documentTransitions, openDocument } from "../bootstrap/wiring/transition-owners.ts";

let next = 0;
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z7cAAAAASUVORK5CYII=";
const WORD = readFileSync(new URL("../../tests/adapters/formats/fixtures/splitpage-saved-in-word.docx", import.meta.url));
const script = (title, extra = {}) => ({ schema: 2, paragraphsDecided: true, docId: "d" + (++next).toString(16).padStart(32, "0"), title, rows: [{ id: "r1", audioText: title, ...extra }] });
const open = (file, handle = null, options) => openDocument({ kind: "file", file, handle, options });
const project = (title, extra) => new File([JSON.stringify(script(title, extra))], title + ".splitpage");
const word = (name = "Slow.docx", bytes = WORD) => ({ name, size: bytes.length, lastModified: 1, arrayBuffer: async () => new Uint8Array(bytes).buffer });
const words = () => currentDocument().rows[0].audioText;
const toasts = () => document.getElementById("toast-host").textContent;
const start = title => { document.querySelectorAll("#toast-host .toast").forEach(el => el.remove()); openSoloDocument(migrateRows(script(title))); };
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

function holdUnzip(t) {
  const RealResponse = globalThis.Response, RealBlob = globalThis.Blob, arrived = Promise.withResolvers(), released = Promise.withResolvers();
  let held = false;
  t.after(() => { globalThis.Response = RealResponse; globalThis.Blob = RealBlob; released.resolve(); });
  globalThis.Response = class extends RealResponse {
    async arrayBuffer() {
      if (!held) { held = true; arrived.resolve(); await released.promise; }
      return super.arrayBuffer();
    }
  };
  globalThis.Blob = NodeBlob;
  return { arrived: arrived.promise, release: released.resolve };
}

function holdDigest(t) {
  const subtle = globalThis.crypto.subtle, digest = subtle.digest.bind(subtle);
  const arrived = Promise.withResolvers(), released = Promise.withResolvers();
  let held = false;
  t.after(released.resolve);
  t.mock.method(subtle, "digest", async (...args) => {
    if (!held && args[1].byteLength === 68) { held = true; arrived.resolve(); await released.promise; }
    return digest(...args);
  });
  return { arrived: arrived.promise, release: released.resolve };
}

for (const route of ["Open", "New Script", "a second import"]) testOnBothEditors(route + " after a Word file's bytes were read keeps the newer script", async t => {
  start("Current");
  const unzip = holdUnzip(t);
  const first = open(word());
  await unzip.arrived;
  if (route === "Open") assert.equal(await open(project("Later")), true);
  else if (route === "New Script") documentTransitions().startNew({ from: { document: migrateRows(script("Later")) }, reason: "test" });
  else assert.equal(await open(new File(["Later import"], "Later.txt")), true);
  replaceNarration("Typed in the later script");
  unzip.release();
  assert.equal(await first, false);
  assert.equal(words(), "Typed in the later script");
  assert.doesNotMatch(toasts(), /Slow\.docx/);
});

for (const [name, file] of [
  ["Word", () => word("Second.docx")],
  ["text", () => new File(["Second import"], "Second.txt")],
  ["CSV", () => new File(["Visual,Audio\nA,Second import"], "Second.csv")],
  ["Markdown", () => new File(["# Second\n\nSecond import"], "Second.md")]
]) testOnBothEditors("a " + name + " import started second wins over a project whose pictures are being checked", async t => {
  start("Current");
  globalThis.Blob = NodeBlob;
  const RealBlob = window.Blob;
  t.after(() => { globalThis.Blob = RealBlob; });
  const pictures = holdDigest(t);
  const first = open(project("First", { visualImage: PNG }));
  await pictures.arrived;
  assert.equal(await open(file()), true);
  const imported = words();
  pictures.release();
  assert.equal(await first, false);
  assert.notEqual(currentDocument().title, "First");
  assert.equal(words(), imported);
});

for (const [name, file, says] of [
  ["a broken Word file", () => word("Broken.docx", new Uint8Array(40)), /doesn't look like a Word document/],
  ["an empty text file", () => new File([""], "Empty.txt"), /No beats found/],
  ["an unreadable CSV", () => ({ name: "Gone.csv", text: async () => { throw new Error("gone"); } }), /Could not read that file/],
  ["an unsupported file", () => new File(["x"], "Notes.xyz"), /isn't supported/]
]) testOnBothEditors(name + " leaves an earlier opening to finish and does not block the next one", async t => {
  start("Current");
  const pictures = holdDigest(t);
  const first = open(project("First", { visualImage: PNG }));
  await pictures.arrived;
  assert.equal(await open(file()), false);
  assert.match(toasts(), says);
  pictures.release();
  assert.equal(await first, true);
  assert.equal(currentDocument().title, "First");
  assert.equal(await open(project("Next")), true);
  assert.equal(currentDocument().title, "Next");
});

function disk(text = JSON.stringify(script("Same", { visualImage: PNG })), name = "Same.splitpage") {
  const held = createHeldFileHandle({ name, text });
  held.handle.isSameEntry = async other => other === held.handle || other.of === held.handle;
  const again = Object.assign(Object.create(held.handle), { of: held.handle });
  return { ...held, again };
}

const ROUTES = {
  "Open": (handle, t) => {
    window.showOpenFilePicker = async () => [handle];
    t.after(() => { delete window.showOpenFilePicker; });
    return localFilesOwner().openLocalFile();
  },
  "Resume": handle => localFilesOwner().resumeFromHandle(handle),
  "a dropped file": async handle => open(await handle.getFile(), null)
};

for (const [route, again] of Object.entries(ROUTES)) for (const typed of [true, false]) testOnBothEditors(route + " on the open script " + (typed ? "keeps words typed while its pictures are checked" : "opens it again when nothing was typed"), async t => {
  start("Current");
  const file = disk();
  assert.equal(await open(await file.handle.getFile(), file.handle), true);
  replaceNarration("Typed before opening");
  await window.__historyTest.idle();
  const read = holdDigest(t);
  const opening = again(file.again, t);
  await read.arrived;
  if (typed) replaceNarration("Typed while opening");
  read.release();
  await opening;
  assert.equal(words(), typed ? "Typed while opening" : "Same");
  if (typed) {
    assert.match(toasts(), /Same\.splitpage was not opened again/);
    assert.equal(unsavedChanges(), true);
  } else {
    assert.doesNotMatch(toasts(), /not opened again/);
    const { entries } = await historyOwner().listDocHistory(currentDocument().docId);
    assert.ok(entries.some(entry => entry.label === "Before opening Same.splitpage"), "history holds the words that left the screen");
  }
});

testOnBothEditors("opening the open script again rereads words that were saved during the read", async t => {
  start("Current");
  const file = disk();
  assert.equal(await open(await file.handle.getFile(), file.handle), true);
  const read = holdDigest(t);
  const opening = open(await file.handle.getFile(), file.handle);
  await read.arrived;
  replaceNarration("Saved while opening");
  assert.equal((await requestSave({ kind: "save" })).kind, "saved");
  read.release();
  assert.equal(await opening, true);
  assert.equal(words(), "Saved while opening");
  assert.doesNotMatch(toasts(), /not opened again/);
});

testOnBothEditors("opening another script still replaces a script that was typed in meanwhile", async t => {
  start("Current");
  const file = disk();
  assert.equal(await open(await file.handle.getFile(), file.handle), true);
  const read = holdDigest(t);
  const opening = open(project("Other", { visualImage: PNG }));
  await read.arrived;
  replaceNarration("Typed while the other one opens");
  read.release();
  assert.equal(await opening, true);
  assert.equal(currentDocument().title, "Other");
});
