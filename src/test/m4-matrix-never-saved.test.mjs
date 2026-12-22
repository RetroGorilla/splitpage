import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { splitCell, typeAt } from "./_solo-format4.mjs";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { addTitleCommand } from "../application/commands/packaging.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { openLongDemo, startNewScript } from "../bootstrap/wiring/file-menu-controls.ts";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { currentHome, documentLocation } from "../bootstrap/wiring/location-owner.ts";
import { mountNotSavedCopiesFeature, stopNotSavedCopiesFeature } from "../bootstrap/wiring/not-saved-copies.ts";
import { ids } from "../bootstrap/wiring/ports/identity.ts";
import { requestSave, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument, runDocumentEdit, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { nativeEditorRecords } from "../bootstrap/wiring/shared-session.ts";
import { setSoloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { documentTransitions, openDocument, settleLiveInput } from "../bootstrap/wiring/transition-owners.ts";
import { sharedUndoRoute, undoOwner } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);
setAutoSaveEnabled(false);
after(() => { setSoloFormat4Enabled(null); });

const RECORD = "splitpage-not-saved-copy:";
const OPEN = "Open as a new script";
const named = (words) => "“" + words + "” was never saved to a file. Its text is kept as a script of its own.";
const lost = (words) => "“" + words + "” was never saved to a file. Its text could not be kept, so open it as a new script before closing this notice.";
const later = (words) => "“" + words + "” was never saved to a file and is still kept as a script of its own.";

let made = 0;
const freshId = () => "d" + (++made).toString(16).padStart(32, "e");

async function turns(count = 40) {
  for (let round = 0; round < 2; round++) {
    for (let turn = 0; turn < count; turn++) await new Promise((resolve) => { setImmediate(resolve); });
    await window.__historyTest.idle();
  }
  for (let turn = 0; turn < count; turn++) await new Promise((resolve) => { setImmediate(resolve); });
}

const button = (toast, label) => [...toast.querySelectorAll(".toast-action")].find((each) => each.textContent === label);
const toasts = () => [...document.querySelectorAll("#toast-host .toast:not(.is-leaving)")];
const offers = () => toasts().filter((toast) => button(toast, OPEN));
const offered = () => offers().map((toast) => [...toast.childNodes].filter((node) => !node.querySelector?.("button") && node.nodeName !== "BUTTON").map((node) => node.textContent).join(""));
const records = () => Object.keys(localStorage).filter((key) => key.startsWith(RECORD));
const wordsHere = () => currentDocument().rows.map((row) => row.audioText).join("|");

function clear() {
  for (const key of records()) localStorage.removeItem(key);
  document.getElementById("toast-host").textContent = "";
}

async function startAgain() {
  stopNotSavedCopiesFeature();
  document.getElementById("toast-host").textContent = "";
  mountNotSavedCopiesFeature();
  await turns();
}

async function begin(format4) {
  if (sharedSession()) window.__sharedTest.leave();
  setSoloFormat4Enabled(format4);
  assert.equal(startNewScript(), true);
  await turns();
  clear();
  await startAgain();
  assert.deepEqual([offers().length, records().length], [0, 0], "setup: nothing is kept yet");
}

function typed(text) {
  typeAt(splitCell(currentDocument().rows[0].id), 0, text);
  return currentDocument().docId;
}

async function startNew() {
  assert.equal(startNewScript(), true);
  await turns();
}

function fileOf(name, text) {
  const doc = migrateRows({ schema: 5, title: name, docId: freshId(), rows: [{ id: "f1", visualText: "V", audioText: text }] });
  return createHeldFileHandle({ name, text: buildSplitpageFile(exportDocumentOf(doc)), lastModified: 1000 });
}

async function openFile(name = "open.splitpage", text = "On disk.") {
  const file = fileOf(name, text);
  await openDocument({ kind: "file", file: await file.handle.getFile(), handle: file.handle, options: { silent: true } });
  assert.equal(currentHome().handle, file.handle, "setup: the file is open");
  await turns();
  return file;
}

async function importText(text = "One line.\n\nTwo lines.\n") {
  const file = new window.File([text], "import.txt", { type: "text/plain" });
  await openDocument({ kind: "file", file, options: { silent: true } });
  await turns();
}

async function startPage(action) {
  window.__newTab.open();
  const choice = document.querySelector('#newtab-page [data-newtab-action="' + action + '"]');
  assert.ok(choice, "setup: the start page offers " + action);
  choice.click();
  await turns();
}

async function pasteAsNew(text) {
  await startPage("paste");
  const area = document.getElementById("import-textarea");
  area.value = text;
  area.dispatchEvent(new window.InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
  await new Promise((resolve) => { setTimeout(resolve, 400); });
  document.getElementById("import-confirm").click();
  await turns();
  assert.match(wordsHere(), new RegExp(text), "setup: the pasted text is open");
}

async function press(label, at = 0) {
  const offer = offers()[at];
  assert.ok(offer, "the notice is there");
  button(offer, label).click();
  await turns();
}

async function historyWith(docId, text) {
  const found = [];
  for (const entry of (await historyOwner().listDocHistory(docId)).entries) {
    const stored = await historyOwner().getHistorySnapshot({ docId, id: entry.id });
    if (stored?.stateJson.includes(text)) found.push(entry.label);
  }
  return found;
}

async function saveTo(picked) {
  window.showSaveFilePicker = async () => picked.handle;
  try { return await requestSave({ kind: "save" }); } finally { delete window.showSaveFilePicker; }
}

async function saveInFlight() {
  const picked = fileOf("picked.splitpage", "Existing.");
  window.showSaveFilePicker = async () => picked.handle;
  picked.holdOp("createWritable");
  const saving = requestSave({ kind: "save" });
  await picked.arrivedAt("createWritable");
  return { saving, release: () => { picked.gates.releaseAll("file.createWritable"); delete window.showSaveFilePicker; } };
}

for (const format4 of [false, true]) {
  const beat = (name, run) => { test((format4 ? "Format 4: " : "legacy: ") + name, { timeout: 30000 }, async (t) => { await begin(format4); await run(t); }); };

  for (const [route, replace] of [
    ["opening a file", () => openFile()],
    ["importing a text file", () => importText()],
    ["a blank script from the start page", () => startPage("new")],
    ["a starter from the start page", () => startPage("starter")],
    ["pasted text from the start page", () => pasteAsNew("Pasted words")]
  ]) {
    beat(route + " offers the never-saved script it replaces, which opens again as a script of its own", async () => {
      const id = typed("ALPHA");
      await replace();
      const open = currentDocument().docId;
      assert.deepEqual(offered(), [named("ALPHA")]);
      assert.equal(records().length, 1);
      assert.deepEqual(await historyWith(open, "ALPHA"), [], "the open script's history never gets the other script's text");
      assert.equal((await historyWith(id, "ALPHA")).length > 0, true);
      await press(OPEN);
      assert.match(wordsHere(), /ALPHA/);
      assert.ok(![id, open].includes(currentDocument().docId), "it is a script of its own");
      assert.deepEqual([currentHome().kind, unsavedChanges(), records().filter((key) => key.includes(id)).length], ["none", true, 0]);
      assert.ok(toasts().some((toast) => /The script that was never saved to a file is open here as an unsaved copy — save it somewhere to keep it\./.test(toast.textContent)));
    });
  }

  beat("a single New stays quiet, and the next replacement offers the text by name, whatever replaced it", async () => {
    typed("ALPHA words");
    await startNew();
    assert.deepEqual([offered(), records().length], [[], 1]);
    typed("BETA words");
    await startNew();
    assert.deepEqual(offered(), [named("ALPHA words")]);
    typed("GAMMA words");
    await openFile();
    assert.deepEqual(offered(), [named("ALPHA words"), named("BETA words"), named("GAMMA words")]);
    assert.equal(records().length, 3);
  });

  beat("texts offered at once by several opened files are told apart, and Discard drops the one it names", async () => {
    typed("KEEP ME");
    await openFile();
    await startNew();
    typed("JUNK");
    await openFile("other.splitpage");
    assert.deepEqual(offered(), [named("KEEP ME"), named("JUNK")]);
    await press("Discard", 1);
    await startAgain();
    assert.deepEqual(offered(), [later("KEEP ME")]);
  });

  beat("a blank script in between is not offered, and still makes the text before it due", async () => {
    typed("ALPHA");
    await startNew();
    await startNew();
    assert.deepEqual([offered(), records().length], [[named("ALPHA")], 1]);
  });

  beat("the long demo and a blank start page script make the text before them due", async () => {
    typed("ALPHA");
    assert.equal(openLongDemo(), true);
    await turns();
    assert.deepEqual(offered(), []);
    await startPage("new");
    assert.deepEqual([offered(), records().length], [[named("ALPHA")], 1]);
  });

  beat("a start offers a text that was still quiet, and forgets one that was opened", async () => {
    typed("ALPHA");
    await startNew();
    await startAgain();
    assert.deepEqual(offered(), [later("ALPHA")]);
    await press(OPEN);
    assert.match(wordsHere(), /ALPHA/);
    await startAgain();
    assert.deepEqual([offered(), records().length], [[], 0]);
  });

  beat("three kept texts opened one after the other lose none", async () => {
    for (const text of ["ALPHA", "BETA", "GAMMA"]) { typed(text); await startNew(); }
    await startNew();
    assert.equal(offers().length, 3);
    for (const text of ["ALPHA", "BETA", "GAMMA"]) {
      const at = offered().findIndex((message) => message.includes(text));
      await press(OPEN, at);
      assert.match(wordsHere(), new RegExp(text));
    }
    await openFile();
    assert.deepEqual(offered().sort(), [named("ALPHA"), named("BETA"), named("GAMMA")].sort());
    assert.equal(records().length, 3);
  });

  beat("scripts nobody wrote in, and scripts that have a file, are not offered", async () => {
    await startNew();
    await startNew();
    await startPage("starter");
    await startNew();
    openLongDemo();
    await startNew();
    await startNew();
    await importText();
    writerControls().openWriter();
    await turns();
    writerControls().closeWriter();
    await turns();
    await startNew();
    await openFile();
    typed("Edited in the file. ");
    await startNew();
    typed("Downloaded.");
    documentLocation().markWrittenOut(true);
    await openFile("other.splitpage");
    assert.deepEqual([offered(), records().length], [[], 0]);
  });

  beat("typing that was undone is not offered", async () => {
    await importText();
    const before = wordsHere();
    typed("Z");
    settleLiveInput();
    assert.notEqual(wordsHere(), before, "setup: the typing landed");
    const route = sharedUndoRoute();
    assert.equal((route ? route.actions : undoOwner()).undo().ok, true);
    await turns();
    assert.equal(wordsHere(), before, "setup: the typing is undone");
    await openFile();
    assert.deepEqual([offered(), records().length], [[], 0]);
  });

  beat("pasted text that was never edited is offered, and so is an import changed only in its packaging", async () => {
    await pasteAsNew("Pasted words");
    await openFile();
    assert.deepEqual(offered(), [named("Pasted words")]);
    clear();
    await startNew();
    await importText();
    const records = nativeEditorRecords()?.packaging;
    if (records) records.addTitle("A better title");
    else runDocumentEdit(addTitleCommand("A better title", ids));
    assert.equal(currentDocument().packaging.titles.length, 1, "setup: the title was added");
    await openFile();
    assert.deepEqual(offered(), [named("import")]);
  });

  beat("saving the script that carries the text ends the wait for it", async () => {
    typed("ALPHA");
    await startNew();
    typed("BETA");
    await turns();
    assert.equal((await saveTo(fileOf("beta.splitpage", ""))).kind, "saved");
    assert.ok((await historyWith(currentDocument().docId, "ALPHA")).length, "the saved script's own history holds it");
    await startNew();
    assert.deepEqual([offered(), records().length], [[], 0]);
    await startAgain();
    assert.deepEqual(offered(), []);
  });

  beat("a first Save that lands after the script was replaced takes the offer away", async () => {
    typed("ALPHA");
    settleLiveInput();
    const save = await saveInFlight();
    await openFile();
    assert.deepEqual(offered(), [named("ALPHA")]);
    save.release();
    assert.equal((await save.saving).kind, "obsolete", "setup: the write lands for the replaced script");
    await turns();
    assert.deepEqual([offered(), records().length], [[], 0]);
    await startAgain();
    assert.deepEqual(offered(), []);
  });

  beat("words typed after a Save captured the script stay offered when it lands", async () => {
    typed("ALPHA");
    settleLiveInput();
    const save = await saveInFlight();
    typed("LATE ");
    await openFile();
    save.release();
    assert.equal((await save.saving).kind, "obsolete", "setup: the write lands for the replaced script");
    await turns();
    assert.deepEqual([offered(), records().length], [[named("LATE ALPHA")], 1]);
    await press(OPEN);
    assert.match(wordsHere(), /LATE ALPHA/);
  });

  beat("a reopened text that was saved is not offered again, and one replaced unsaved is", async () => {
    typed("ALPHA");
    await openFile();
    await press(OPEN);
    await openFile("second.splitpage");
    assert.deepEqual([offered(), records().length], [[named("ALPHA")], 1]);
    await press(OPEN);
    assert.equal((await saveTo(fileOf("alpha.splitpage", ""))).kind, "saved");
    await startNew();
    await startAgain();
    assert.deepEqual([offered(), records().length], [[], 0]);
  });

  beat("a start does not offer the text of the script that is open", async () => {
    const id = typed("ALPHA");
    const mine = migrateRows(JSON.parse(JSON.stringify(currentDocument())));
    await openFile();
    assert.equal(records().length, 1);
    documentTransitions().recover({ from: { document: mine }, reason: "test: its draft came back", destination: { kind: "none" }, detached: false, baseline: null, writtenOut: false });
    assert.equal(currentDocument().docId, id);
    await startAgain();
    assert.deepEqual([offered(), records().length], [[], 0]);
  });

  beat("a text that could not be stored is said at once, also after New, and opens from memory", async (t) => {
    await window.__historyTest.forceBackend("memory");
    t.after(() => window.__historyTest.forceBackend(null));
    typed("ALPHA");
    await startNew();
    assert.deepEqual([offered(), records().length], [[lost("ALPHA")], 0]);
    typed("BETA");
    assert.equal((await saveTo(fileOf("beta.splitpage", ""))).kind, "saved");
    await turns();
    assert.deepEqual(offered(), [lost("ALPHA")], "the file saved after it does not hold the text either");
    await press(OPEN);
    assert.match(wordsHere(), /ALPHA/);
  });

  beat("full local storage is said at once, and never stops the replacement", async (t) => {
    typed("ALPHA");
    const write = t.mock.method(window.Storage.prototype, "setItem", () => { throw new Error("QuotaExceededError"); });
    await startNew();
    write.mock.restore();
    assert.ok(!/ALPHA/.test(wordsHere()));
    assert.deepEqual([offered(), records().length], [[lost("ALPHA")], 0]);
  });

  beat("a text another window can still offer is left to it, and offered here once that window is gone", async () => {
    typed("ALPHA");
    await openFile();
    const [key] = records();
    const record = localStorage.getItem(key);
    const others = async () => (await navigator.locks.query()).held.filter((lock) => lock.name === key).length;
    assert.equal(await others(), 1, "this window claims what it offers");
    await press("Discard");
    assert.equal(await others(), 0, "and lets go of what it no longer keeps");

    localStorage.setItem(key, record);
    let close;
    const closed = navigator.locks.request(key, () => new Promise((resolve) => { close = resolve; }));
    await turns();
    await startAgain();
    assert.deepEqual([offered(), records().length], [[], 1]);
    close();
    await closed;
    await startAgain();
    assert.deepEqual(offered(), [later("ALPHA")]);
    assert.equal(await others(), 1, "the window that offers it now claims it");
  });

  beat("a copy left from a shared script is offered only once it was edited", async () => {
    typed("ALPHA");
    assert.equal((await window.__sharedTest.enter()).ok, true);
    assert.equal(window.__sharedTest.leave().ok, true);
    await turns();
    clear();
    await startNew();
    await startNew();
    assert.deepEqual([offered(), records().length], [[], 0], "an untouched copy is not offered");

    typed("BETA");
    assert.equal((await window.__sharedTest.enter()).ok, true);
    clear();
    await openFile();
    assert.deepEqual([offered(), records().length], [[], 0], "nor is one that an opened file made of it");

    await startNew();
    typed("GAMMA");
    assert.equal((await window.__sharedTest.enter()).ok, true);
    assert.equal(window.__sharedTest.leave().ok, true);
    clear();
    typed("LATER ");
    await openFile();
    assert.deepEqual([offered(), records().length], [[named("LATER GAMMA")], 1]);
  });
}
