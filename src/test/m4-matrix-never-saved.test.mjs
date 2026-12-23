import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createGates, createHeldFileHandle } from "./_m4-matrix.mjs";
import { splitCell, typeAt } from "./_solo-format4.mjs";
import { buildMarkdownProject, buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { createMemoryBackend, setBackend as setBlobBackend } from "../adapters/storage/02c-blobs.ts";
import { addTitleCommand } from "../application/commands/packaging.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { openLongDemo, startNewScript } from "../bootstrap/wiring/file-menu-controls.ts";
import { draftSource } from "../bootstrap/wiring/drafts.ts";
import { localFilesOwner } from "../bootstrap/wiring/local-files.ts";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { currentHome, documentLocation } from "../bootstrap/wiring/location-owner.ts";
import { mountNotSavedCopiesFeature, stopNotSavedCopiesFeature } from "../bootstrap/wiring/not-saved-copies.ts";
import { ids } from "../bootstrap/wiring/ports/identity.ts";
import { requestSave, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument, onSessionChange, runDocumentEdit, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { sharedEntry } from "../bootstrap/wiring/shared-entry.ts";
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

let finishSave = async () => {};

async function begin(format4) {
  await finishSave();
  if (sharedSession()) await window.__sharedTest.leave();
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
  return createHeldFileHandle({ name, text: name.endsWith(".md") ? buildMarkdownProject(exportDocumentOf(doc)) : buildSplitpageFile(exportDocumentOf(doc)), lastModified: 1000 });
}

async function openFile(name = "open.splitpage", text = "On disk.") {
  const file = fileOf(name, text);
  await openDocument({ kind: "file", file: await file.handle.getFile(), handle: file.handle, options: { silent: true } });
  assert.equal(currentHome().handle, file.handle, "setup: the file is open");
  await turns();
  return file;
}

for (const route of ["plain Markdown", "another project", "deleted", "rewritten then left"]) {
  test("unsaved words stay within reach after the file loses its identity: " + route, async () => {
    await begin(true);
    const pilot = await openFile(route === "plain Markdown" ? "pilot.md" : "pilot.splitpage");
    const oldId = typed("My last words. ");
    if (route === "deleted") {
      pilot.handle.getFile = async () => { throw new DOMException("Gone", "NotFoundError"); };
      await openFile("next.splitpage");
    } else {
      const outside = await pilot.twin().createWritable();
      await outside.write(route === "plain Markdown" ? "# Plain\n\nReplacement." : fileOf("other.splitpage", "Other.").text());
      await outside.close();
      if (route === "rewritten then left") await openFile("next.splitpage");
      else await localFilesOwner().reloadProjectFromDisk();
    }
    await turns();
    assert.notEqual(currentDocument().docId, oldId);
    assert.equal(records().length, 1);
    await startAgain();
    await press(OPEN);
    assert.equal(wordsHere(), "My last words. On disk.");
    assert.equal(currentHome().kind, "none");
    assert.equal(pilot.commits.length, route === "deleted" ? 0 : 1);
  });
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

async function saveInFlight(stage = "createWritable") {
  const picked = fileOf("picked.splitpage", "Existing.");
  window.showSaveFilePicker = async () => picked.handle;
  picked.holdOp(stage);
  const saving = requestSave({ kind: "save" });
  finishSave = async () => {
    picked.gates.releaseAll("file." + stage);
    delete window.showSaveFilePicker;
    await saving;
  };
  await picked.arrivedAt(stage);
  return { picked, saving, release: () => { void finishSave(); } };
}

let shares = 0;

async function sharedScript() {
  typed("SHARED");
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  const state = window.__sharedTest.snapshot();
  assert.deepEqual(await window.__sharedTest.leave(), { ok: true });
  await startNew();
  await startNew();
  clear();
  await startAgain();
  assert.deepEqual([wordsHere(), offers().length, records().length], ["", 0, 0], "setup: a blank script is open");
  return { deployment: "never-saved", script: "shared-" + (++shares), invitation: { token: randomBytes(32).toString("base64url"), state } };
}

async function join(entry) {
  let copy = null;
  const outcome = await window.__sharedTest.enterRetained({ ...entry, connect: (replica) => { copy = replica; return () => {}; } });
  if (outcome.ok) assert.equal((await copy.flush()).kind, "stored", "setup: the shared copy is on this device");
  await turns();
  return outcome;
}

async function joinThatFails(t, entry) {
  const failing = t.mock.method(undoOwner(), "adopt", undoOwner().adopt);
  failing.mock.mockImplementationOnce(() => { throw new Error("undo reset"); });
  const logged = t.mock.method(console, "error", () => {});
  try { return await join(entry); } finally { failing.mock.restore(); logged.mock.restore(); }
}

async function closeWhileJoining(t, entry, draftHeld) {
  const detach = draftHeld && t.mock.method(draftSource, "detachSource", () => ({ ok: false, reason: "pending" }));
  const logged = t.mock.method(console, "error", () => {});
  let copy = null;
  const stop = onSessionChange((change) => {
    if (!copy || !sharedSession() || change.kind !== "adopt") return;
    const { session } = copy;
    copy = null;
    session.ydoc.once("afterTransactionCleanup", () => { throw new Error("during adoption"); });
    const start = session.commands.anchorText({ beat: session.document().rows[0].id, cell: "narration" }, 0);
    assert.throws(() => session.commands.typeText(start.range, "KEPT ", {}), /during adoption/);
  });
  try {
    const { ok } = await window.__sharedTest.enterRetained({ ...entry, connect: (replica) => { copy = replica; return () => {}; } });
    await turns();
    return ok;
  } finally { stop(); logged.mock.restore(); if (detach) detach.mock.restore(); }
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

  for (const [what, arrange] of [
    ["without Web Locks", (t) => {
      Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
      t.after(() => { delete navigator.locks; });
      return 0;
    }],
    ["when a lock cannot be asked for", (t) => {
      t.mock.method(navigator.locks, "request", () => Promise.reject(new Error("the locks are not available")));
      return t.mock.method(console, "error", () => {});
    }]
  ]) beat(what + " a replaced text is still offered, and offered again at a start until it is opened", async (t) => {
    const logged = arrange(t);
    typed("ALPHA");
    await openFile();
    assert.deepEqual([offered(), records().length], [[named("ALPHA")], 1]);
    await startAgain();
    assert.deepEqual([offered(), records().length], [[later("ALPHA")], 1]);
    if (logged) assert.deepEqual([...new Set(logged.mock.calls.map((call) => call.arguments[0].message))], ["the locks are not available"]);
    await press(OPEN);
    assert.match(wordsHere(), /ALPHA/);
    await startAgain();
    assert.deepEqual([offered(), records().length], [[], 0]);
  });

  beat("joining a shared script offers the never-saved script it replaces, and opening that leaves the shared script first", async () => {
    const entry = await sharedScript();
    const id = typed("ALPHA");
    assert.deepEqual(await join(entry), { ok: true });
    assert.match(wordsHere(), /SHARED/);
    assert.deepEqual([offered(), records().length], [[named("ALPHA")], 1]);
    assert.ok((await historyWith(id, "ALPHA")).includes("Before opening another script"), "its version is under its own id");
    await press(OPEN);
    assert.deepEqual([sharedSession(), /ALPHA/.test(wordsHere()), currentHome().kind, unsavedChanges()], [false, true, "none", true]);
    assert.ok(currentDocument().docId !== id, "it is a script of its own");
    assert.deepEqual([offered(), records().length], [[], 0], "the copy the shared script leaves is not offered");
  });

  beat("joining a shared script shows a text that was still one step behind", async () => {
    const entry = await sharedScript();
    typed("ALPHA");
    await startNew();
    typed("BETA");
    assert.deepEqual(offered(), []);
    assert.deepEqual(await join(entry), { ok: true });
    assert.deepEqual(offered(), [named("ALPHA"), named("BETA")]);
    assert.deepEqual(await window.__sharedTest.leave(), { ok: true });
    await turns();
    assert.deepEqual([offered(), records().length], [[named("ALPHA"), named("BETA")], 2], "leaving says nothing again");
  });

  beat("a shared script that could not be joined offers nothing, and the next one that is offers the text once", async (t) => {
    const entry = await sharedScript();
    const id = typed("ALPHA");
    assert.equal((await joinThatFails(t, entry)).ok, false);
    assert.equal((await join({ ...entry, script: "nothing-stored", invitation: undefined })).ok, false);
    assert.deepEqual([currentDocument().docId, offered(), records().length], [id, [], 0]);
    assert.deepEqual(await join(entry), { ok: true });
    assert.deepEqual([offered(), records().length], [[named("ALPHA")], 1]);
  });

  beat("sharing the script that is open does not offer it, and shows one that was a step behind", async (t) => {
    typed("ALPHA");
    await startNew();
    typed("BETA");
    const entry = sharedEntry(), enterAs = entry.enter;
    t.mock.method(entry, "enter", (retained, signal, _handoff, open) => enterAs(retained, signal, { owns: () => true, release: () => {} }, open));
    assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
    await turns();
    assert.match(wordsHere(), /BETA/);
    assert.deepEqual([offered(), records().length], [[named("ALPHA")], 1]);
  });

  beat("a shared script reopened at a start offers the restored script it replaces once", async () => {
    const entry = await sharedScript();
    assert.deepEqual(await join(entry), { ok: true });
    await startNew();
    assert.equal(sharedSession(), false, "setup: New leaves the shared script and keeps its copy on this device");
    typed("ALPHA");
    settleLiveInput();
    const mine = migrateRows(JSON.parse(JSON.stringify(currentDocument())));
    await openFile();
    assert.deepEqual(offered(), [named("ALPHA")]);
    documentTransitions().recover({ from: { document: mine }, reason: "test: its draft came back", destination: { kind: "none" }, detached: false, baseline: null, writtenOut: false });
    typed("LATER ");
    await startAgain();
    assert.deepEqual([offered(), records().length], [[], 0], "setup: the restored script is open");
    assert.deepEqual(await join({ deployment: entry.deployment, script: entry.script }), { ok: true });
    assert.deepEqual([offered(), records().length], [[named("LATER ALPHA")], 1]);
    await startAgain();
    assert.deepEqual(offered(), [later("LATER ALPHA")]);
  });

  beat("joining a shared script stores a file script's unsaved changes as a version of it, without an offer", async () => {
    const entry = await sharedScript();
    await openFile();
    typed("EDITED ");
    const id = currentDocument().docId;
    assert.deepEqual(await join(entry), { ok: true });
    assert.deepEqual([offered(), records().length], [[], 0]);
    assert.deepEqual(await historyWith(id, "EDITED"), ["Before opening another script"]);
  });

  for (const held of [false, true]) {
    const also = held ? ", also when the draft writer does not let go" : "";
    beat("a shared script that closes while it is joined and leaves its new words here offers the script they replaced" + also, async (t) => {
      const entry = await sharedScript();
      typed("ALPHA");
      assert.deepEqual([await closeWhileJoining(t, entry, held), wordsHere()], [false, "KEPT SHARED"]);
      assert.deepEqual([offered(), records().length], [[named("ALPHA")], 1]);
      await press(OPEN);
      assert.match(wordsHere(), /ALPHA/);
    });

    beat("a copy left by a shared script that closed while it was joined has no file and is unsaved" + also, async (t) => {
      const entry = await sharedScript();
      const file = await openFile();
      assert.deepEqual([await closeWhileJoining(t, entry, held), wordsHere()], [false, "KEPT SHARED"]);
      assert.deepEqual([currentHome().kind, documentLocation().writtenOut(), unsavedChanges(), offered()], ["none", false, true, []]);
      assert.equal(file.commits.length, 0);
    });
  }

  for (const [next, arrive] of [["", null], [", also when a file is opened next", () => openFile()], [", also when the next one can be joined", (entry) => join(entry)]]) {
    beat("a first Save that lands after a shared script could not be joined saves the script and leaves nothing to offer" + next, async (t) => {
      const entry = await sharedScript();
      typed("ALPHA");
      settleLiveInput();
      const save = await saveInFlight("close");
      assert.equal((await joinThatFails(t, entry)).ok, false);
      assert.deepEqual([wordsHere(), unsavedChanges()], ["ALPHA", true], "setup: the script came back unsaved");
      await arrive?.(entry);
      save.release();
      assert.equal((await save.saving).kind, arrive ? "obsolete" : "saved");
      await turns();
      assert.deepEqual([offered(), records().length], [[], 0]);
      if (!arrive) assert.deepEqual([currentHome().kind, unsavedChanges()], ["file", false]);
    });
  }

  for (const [ending, arrange, offers] of [
    ["lands", () => {}, []],
    ["fails", (picked) => { picked.failNext("write", new Error("disk full")); }, [named("ALPHA")]],
    ["finds its file changed", (picked) => { picked.overwriteKeepingStamp("changed"); }, [named("ALPHA")]]
  ]) beat("a first Save overtaken by joining a shared script, which then " + ending + ", leaves " + (offers.length ? "one notice" : "nothing to offer"), async () => {
    const entry = await sharedScript();
    typed("ALPHA");
    settleLiveInput();
    const save = await saveInFlight(ending === "lands" ? "close" : "createWritable");
    assert.deepEqual(await join(entry), { ok: true });
    assert.deepEqual(offered(), [named("ALPHA")]);
    arrange(save.picked);
    save.release();
    assert.equal((await save.saving).kind, ending === "lands" ? "obsolete" : "cancelled");
    await turns();
    assert.deepEqual([offered(), records().length], [offers, offers.length]);
    assert.equal(toasts().filter((toast) => /ALPHA|previous script|Could not save/.test(toast.textContent) && !/Saved the previous script/.test(toast.textContent)).length, offers.length);
  });

  for (const [label, words] of [[OPEN, "ALPHA"], ["Discard", "On disk."]]) {
    beat("a first Save that fails after " + label + " was chosen for its text says so and does not offer it again", async () => {
      typed("ALPHA");
      settleLiveInput();
      const save = await saveInFlight();
      await openFile();
      await press(label);
      save.picked.failNext("write", new Error("disk full"));
      save.release();
      assert.equal((await save.saving).kind, "failed");
      await turns();
      assert.deepEqual([wordsHere(), offered(), records().length], [words, [], 0]);
      assert.deepEqual(toasts().map((toast) => toast.textContent).filter((text) => /disk full/.test(text)), ["“ALPHA” could not be saved to picked.splitpage — disk full."]);
    });
  }

  for (const [route, replace] of [["opening a file", () => openFile()], ["New", () => startNew()]]) {
    beat("a first Save whose write fails after " + route + " says so once and offers the text", async () => {
      typed("ALPHA");
      settleLiveInput();
      const save = await saveInFlight();
      await replace();
      save.picked.failNext("write", new Error("disk full"));
      save.release();
      assert.equal((await save.saving).kind, "failed");
      await turns();
      const message = "The previous script could not be saved to picked.splitpage — disk full. Its text is kept as a script of its own.";
      assert.deepEqual([offered(), records().length], [[message], 1]);
      assert.equal(toasts().filter((toast) => /disk full/.test(toast.textContent)).length, 1);
      await press(OPEN);
      assert.match(wordsHere(), /ALPHA/);
    });

    beat("a first Save as a download that " + route + " overtakes says so once and offers the text", async (t) => {
      const gates = createGates();
      setBlobBackend({ ...createMemoryBackend(), get: async () => { await gates.pass("pictures"); return null; } });
      t.after(() => { gates.releaseAll("pictures"); setBlobBackend(null); });
      const imageRef = { sha256: "b".repeat(64), width: 4, height: 4, mime: "image/png" };
      documentTransitions().open({ from: { raw: { title: "Untitled Script", rows: [{ id: "r1", audioText: "", visualText: "", imageRef }] } }, reason: "test: a picture", destination: { kind: "none" }, writtenOut: false });
      await turns();
      typed("ALPHA");
      settleLiveInput();
      gates.hold("pictures");
      const saving = requestSave({ kind: "save" });
      await gates.arrived("pictures");
      await replace();
      gates.releaseAll("pictures");
      assert.equal((await saving).kind, "cancelled");
      await turns();
      assert.deepEqual([offered(), records().length], [["“ALPHA” was replaced before it could be downloaded. Its text is kept as a script of its own."], 1]);
      await press(OPEN);
      assert.match(wordsHere(), /ALPHA/);
    });
  }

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
