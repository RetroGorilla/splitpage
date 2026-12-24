import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSoloDocument, replaceNarration as edit, testOnBothEditors } from "./_m4-solo.mjs";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { sharedEntry } from "../bootstrap/wiring/shared-entry.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { startNewScript } from "../bootstrap/wiring/file-menu-controls.ts";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { currentHome, documentLocation, setHome } from "../bootstrap/wiring/location-owner.ts";
import { autoSavePolicy, confirmSavedNow, requestSave, savesWriting, canQueueSave, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { documentTransitions, openDocument } from "../bootstrap/wiring/transition-owners.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

let ids = 0;
const freshId = () => "d" + (++ids).toString(16).padStart(32, "c");
const script = (title, docId = freshId()) => migrateRows({ schema: 5, title, docId, rows: [{ id: "r1", visualText: "Wide", audioText: "One.", status: "todo" }] });
const bytes = (doc) => buildSplitpageFile(exportDocumentOf(doc));
const words = (file) => file.text() && JSON.parse(file.text()).rows[0].audioText;
const told = () => Array.from(document.querySelectorAll("#toast-host .toast")).map((el) => el.textContent);
const open = async (file) => openDocument({ kind: "file", file: await file.handle.getFile(), handle: file.handle, options: { silent: true } });

async function turns(count = 40) {
  for (let round = 0; round < 2; round++) {
    for (let turn = 0; turn < count; turn++) await new Promise((resolve) => { setImmediate(resolve); });
    await window.__historyTest.idle();
  }
}

async function historyHolds(docId, text) {
  for (const entry of (await historyOwner().listDocHistory(docId)).entries) {
    if ((await historyOwner().getHistorySnapshot({ docId, id: entry.id }))?.stateJson.includes(text)) return true;
  }
  return false;
}

function heldCopy(t, name, stage) {
  const copy = createHeldFileHandle({ name });
  copy.holdOp(stage);
  window.showSaveFilePicker = async () => copy.handle;
  t.after(() => {
    copy.gates.releaseAll("file." + stage);
    delete window.showSaveFilePicker;
  });
  return copy;
}

async function begin(t, autosave = true) {
  t.after(() => { setAutoSaveEnabled(false); });
  setHome("none");
  documentLocation().markWrittenOut(false);
  openSoloDocument(migrateRows({ schema: 5, title: "", docId: freshId(), rows: [] }));
  confirmSavedNow();
  setAutoSaveEnabled(autosave);
}

async function savingAs(t, { stage = "close", autosave = true, typed = true } = {}) {
  await begin(t, autosave);
  const original = createHeldFileHandle({ name: "original.splitpage", text: bytes(script("Pilot")) });
  await open(original);
  document.getElementById("toast-host").replaceChildren();
  const docId = currentDocument().docId;
  edit("Before.");
  const copy = heldCopy(t, "copy.splitpage", stage);
  const save = requestSave({ kind: "saveAs" });
  await copy.arrivedAt(stage);
  if (typed) edit("Typed during Save As.");
  return { original, copy, save, docId };
}

async function landed(copy, save, stage = "close") {
  copy.gates.releaseAll("file." + stage);
  const outcome = await save;
  await Promise.all(savesWriting().map((write) => write.settled));
  await turns();
  return outcome;
}

for (const next of ["a new script", "another file"]) testOnBothEditors("words typed during a Save As reach the new file when " + next + " is opened before it lands", async (t) => {
  const { original, copy, save, docId } = await savingAs(t);
  if (next === "a new script") assert.equal(startNewScript(), true);
  else await open(createHeldFileHandle({ name: "other.splitpage", text: bytes(script("Other")) }));
  assert.equal(copy.commits.length, 0, "setup: the copy is still being written");
  await landed(copy, save);
  assert.deepEqual([words(copy), words(original)], ["Typed during Save As.", "One."]);
  assert.notEqual(JSON.parse(copy.text()).docId, docId, "the copy keeps the id it was written with first");
  assert.equal(JSON.parse(copy.text()).docId, JSON.parse(new TextDecoder().decode(copy.commits[0].bytes)).docId);
  assert.ok(told().includes("Saved the previous script to copy.splitpage"));
  assert.notEqual(currentHome().handle, copy.handle, "the script on screen keeps its own home");
});

testOnBothEditors("words typed during a first Save reach its file, with the title it takes from the file name", async (t) => {
  await begin(t);
  openSoloDocument(script("Untitled Script"));
  edit("Before.");
  const copy = heldCopy(t, "Harbour.splitpage", "close");
  const save = requestSave({ kind: "save" });
  await copy.arrivedAt("close");
  edit("Typed during Save.");
  assert.equal(startNewScript(), true);
  await landed(copy, save);
  assert.equal(copy.commits.length, 2);
  assert.deepEqual([words(copy), JSON.parse(copy.text()).title], ["Typed during Save.", "Harbour"]);
});

testOnBothEditors("a Save As that stops because its script was left says so, and autosave gives the words to the script's own file", async (t) => {
  const { original, copy, save } = await savingAs(t, { stage: "write" });
  assert.equal(startNewScript(), true);
  await turns();
  assert.equal(words(original), "Typed during Save As.", "the file does not wait for the copy");
  assert.equal((await landed(copy, save, "write")).kind, "cancelled");
  assert.equal(copy.commits.length, 0);
  assert.ok(told().includes("Nothing was saved to copy.splitpage, because another script or version was opened before the file was written."));
});

testOnBothEditors("a Save As that fails after its script was left says so", async (t) => {
  const { copy, save } = await savingAs(t);
  copy.failNext("close", new Error("No space."));
  assert.equal(startNewScript(), true);
  await landed(copy, save);
  assert.equal(copy.commits.length, 0);
  assert.equal(told().filter((text) => /^Could not save to copy\.splitpage — /.test(text)).length, 1);
});

for (const waiting of [false, true]) testOnBothEditors("with autosave off, words typed during a Save As " + (waiting ? "reach the new file when a Save already waits behind it" : "stay in Version history"), async (t) => {
  const { original, copy, save, docId } = await savingAs(t, { autosave: false });
  if (waiting) void requestSave({ kind: "save" });
  assert.equal(startNewScript(), true);
  await landed(copy, save);
  assert.deepEqual([words(copy), words(original)], [waiting ? "Typed during Save As." : "Before.", "One."]);
  assert.ok(await historyHolds(docId, "Typed during Save As."));
});

testOnBothEditors("Ctrl+S during a slow Save, with Save a copy already waiting, puts a Save behind that copy", async (t) => {
  await begin(t, false);
  const original = createHeldFileHandle({ name: "original.splitpage", text: bytes(script("Pilot")) });
  await open(original);
  edit("Before.");
  original.holdOp("close");
  t.after(() => { original.gates.releaseAll("file.close"); });
  const first = requestSave({ kind: "save" });
  await original.arrivedAt("close");
  const copy = heldCopy(t, "copy.splitpage", "close");
  const save = requestSave({ kind: "saveAs" });
  edit("Typed while waiting.");
  assert.equal(canQueueSave(), true, "setup: Ctrl+S is on during a save in place");
  void requestSave({ kind: "save" });
  original.gates.releaseAll("file.close");
  await first;
  await copy.arrivedAt("close");
  edit("Typed during Save As.");
  assert.equal(startNewScript(), true);
  await landed(copy, save);
  assert.deepEqual([words(copy), words(original)], ["Typed during Save As.", "Before."]);
});

const failingEntry = (before) => sharedEntry().enter(undefined, undefined, undefined, (ports) => (doc, failed) => {
  const { backend } = openNativeEditor(ports, doc, failed);
  return { ...backend, finishEntry: async () => { await before(); throw new Error("The shared script did not start."); } };
});

for (const autosave of [true, false]) for (const when of ["during", "after"]) testOnBothEditors("a join that fails during a Save As leaves the words in the new file or unsaved, autosave " + (autosave ? "on" : "off") + ", the original landing " + when + " it", async (t) => {
  const { original, copy, save } = await savingAs(t, { stage: "write", autosave });
  original.holdOp("close");
  t.after(() => { original.gates.releaseAll("file.close"); });
  const land = async () => { original.gates.releaseAll("file.close"); await turns(); };
  const joined = await failingEntry(async () => {
    if (autosave) await original.arrivedAt("close");
    if (when === "during") await land();
  });
  assert.equal(joined.ok, false);
  if (when === "after") await land();
  await landed(copy, save, "write");
  assert.equal(currentHome().handle, copy.handle);
  assert.equal(words(original), autosave ? "Typed during Save As." : "One.");
  assert.equal(words(copy), "Before.");
  assert.equal(unsavedChanges(), true, "the new file does not hold the last words yet");
  assert.equal(autoSavePolicy().pending(), autosave);
  if (autosave) await new Promise((resolve) => { setTimeout(resolve, 2500); });
  else assert.equal((await requestSave({ kind: "save" })).kind, "saved");
  await turns();
  assert.deepEqual([words(copy), copy.commits.length, unsavedChanges(), original.commits.length], ["Typed during Save As.", 2, false, autosave ? 1 : 0]);
});

for (const typed of [true, false]) testOnBothEditors("a Save As that fails after its script was left gives " + (typed ? "the last words" : "the captured words") + " to the script's own file", async (t) => {
  const { original, copy, save, docId } = await savingAs(t, { typed });
  copy.failNext("close", new Error("No space."));
  assert.equal(startNewScript(), true);
  await landed(copy, save);
  assert.deepEqual([copy.commits.length, original.commits.length, words(original)], [0, 1, typed ? "Typed during Save As." : "Before."]);
  assert.equal(JSON.parse(original.text()).docId, docId, "the file keeps its own id");
  assert.equal(currentHome().kind, "none");
});

testOnBothEditors("a failed Save As does not touch the script's own file when autosave is off, it changed on disk, or it is open again", async (t) => {
  for (const reason of ["off", "changed", "open"]) {
    const { original, copy, save } = await savingAs(t, { autosave: reason !== "off" });
    copy.failNext("close", new Error("No space."));
    assert.equal(startNewScript(), true);
    if (reason === "changed") {
      const outside = await original.handle.createWritable();
      await outside.write(bytes(script("Someone else")));
      await outside.close();
    }
    if (reason === "open") await open(original);
    const commits = original.commits.length;
    await landed(copy, save);
    assert.deepEqual([original.commits.length, words(original)], [commits, "One."], reason);
    assert.equal(told().some((text) => text.includes("The previous script was not saved to original.splitpage, because that file changed on disk.")), reason === "changed", reason);
  }
});

testOnBothEditors("words typed during a Save As reach the new file when a shared script is joined", async (t) => {
  await begin(t);
  openSoloDocument(script("Standby"));
  edit("Shared.");
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  const state = window.__sharedTest.snapshot();
  assert.deepEqual(await window.__sharedTest.leave(), { ok: true });
  const { copy, save } = await savingAs(t);
  const invitation = { token: randomBytes(32).toString("base64url"), state };
  assert.deepEqual(await window.__sharedTest.enterRetained({ deployment: "slow-save-as", script: "shared-" + freshId(), invitation, connect: () => () => {} }), { ok: true });
  assert.ok(sharedSession(), "the join did not wait");
  await landed(copy, save);
  assert.equal(words(copy), "Typed during Save As.");
  assert.deepEqual(await window.__sharedTest.leave(), { ok: true });
});

testOnBothEditors("a Save As that fails while its script stays open keeps the words unsaved and due for the script's own file", async (t) => {
  const { original, copy, save } = await savingAs(t);
  copy.failNext("close", new Error("No space."));
  assert.equal((await landed(copy, save)).kind, "failed");
  assert.deepEqual([currentHome().handle === original.handle, unsavedChanges(), autoSavePolicy().pending()], [true, true, true]);
});

for (const first of ["Save As", "Save"]) testOnBothEditors("a Save As that waits for a " + first + " says so when its script is left before it began", async (t) => {
  await begin(t);
  const original = createHeldFileHandle({ name: "original.splitpage", text: bytes(script("Pilot")) });
  await open(original);
  document.getElementById("toast-host").replaceChildren();
  edit("Before.");
  const copy = heldCopy(t, "copy.splitpage", "close");
  const held = first === "Save" ? original : copy;
  if (held === original) {
    original.holdOp("close");
    t.after(() => { original.gates.releaseAll("file.close"); });
  }
  const save = requestSave({ kind: first === "Save" ? "save" : "saveAs" });
  await held.arrivedAt("close");
  let picks = 0;
  window.showSaveFilePicker = async () => { picks++; return copy.handle; };
  const waiting = [requestSave({ kind: "saveAs" }), requestSave({ kind: "saveAs" })];
  assert.equal(startNewScript(), true);
  await landed(held, save);
  assert.deepEqual((await Promise.all(waiting)).map(({ kind }) => kind), ["obsolete", "obsolete"]);
  assert.equal(picks, 0);
  assert.equal(told().filter((text) => text.includes("The copy you asked for was not saved, because another script or version was opened while it waited for the last save.")).length, 1);
});

testOnBothEditors("a Save As that fails after a version of its script was restored does not call it the previous script", async (t) => {
  const { copy, save, docId } = await savingAs(t);
  copy.failNext("close", new Error("No space."));
  documentTransitions().restore({ from: { document: script("Pilot", docId) } });
  assert.equal(currentDocument().docId, docId, "setup: the script itself is still the one on screen");
  await landed(copy, save);
  assert.equal(copy.commits.length, 0);
  assert.equal(told().filter((text) => /^Could not save to copy\.splitpage — /.test(text)).length, 1);
  assert.equal(told().some((text) => text.includes("previous script")), false);
});

testOnBothEditors("a second Save As to another file waits for the first and holds every word", async (t) => {
  const { copy, save } = await savingAs(t);
  const second = createHeldFileHandle({ name: "second.splitpage" });
  window.showSaveFilePicker = async () => second.handle;
  const next = requestSave({ kind: "saveAs" });
  await landed(copy, save);
  assert.equal((await next).kind, "saved");
  assert.deepEqual([words(copy), words(second), currentHome().handle === second.handle, unsavedChanges()], ["Before.", "Typed during Save As.", true, false]);
});
