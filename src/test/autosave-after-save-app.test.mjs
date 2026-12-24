import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSolo, splitCell, typeAt } from "./_solo-format4.mjs";
import { restoreDesktop, useDesktopForTest } from "../adapters/desktop/desktop-port.ts";
import { makeFakeDesktopBackend } from "../adapters/desktop/fake-desktop.ts";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { startNewScript } from "../bootstrap/wiring/file-menu-controls.ts";
import { currentHome, setHome } from "../bootstrap/wiring/location-owner.ts";
import { autoSavePolicy, fileConflicts, requestSave, resumeAutoSave, saveBusy, saveDoc, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { appActions } from "../bootstrap/wiring/ports/actions.ts";

globalThis.SPLITPAGE_COLLAB_UI = true;
window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_700_000_000_000 });
after(() => { delete globalThis.SPLITPAGE_COLLAB_UI; mock.timers.reset(); return closeApp(); });

let ids = 0;
const freshId = () => "d" + (++ids).toString(16).padStart(32, "a");
const source = (title) => ({
  schema: 5, title, docId: freshId(),
  rows: [{ id: "r1", visualText: "Wide", audioText: "One.", status: "todo" }, { id: "r2", visualText: "Close", audioText: "Two.", status: "todo" }]
});
const newFile = (name) => createHeldFileHandle({ name, lastModified: 1000 });
const written = (file) => JSON.parse(file.text()).rows[0].audioText;
const type = (text) => typeAt(splitCell(currentDocument().rows[0].id), 0, text);

async function turns(count = 60) {
  for (let turn = 0; turn < count; turn++) await new Promise((resolve) => { setImmediate(resolve); });
}

async function wait(ms) {
  for (let left = ms; left > 0; left -= 500) {
    mock.timers.tick(Math.min(500, left));
    await turns(20);
    for (let turn = 0; turn < 50 && saveBusy(); turn++) await turns(1);
  }
}

function untitled(t, format4, { autosave = true } = {}) {
  openSolo(t, source("A script"), { format4 });
  setHome("none");
  resumeAutoSave();
  setAutoSaveEnabled(autosave);
  t.after(() => {
    setAutoSaveEnabled(false);
    fileConflicts().close();
    delete window.showSaveFilePicker;
    setHome("none");
  });
}

async function typedWhileSaving(file, save, op = "write") {
  file.holdOp(op);
  window.showSaveFilePicker = async () => file.handle;
  const saving = save();
  await file.arrivedAt(op);
  type("Newer. ");
  return saving;
}

async function firstSaveTypedInto(t, format4, options) {
  untitled(t, format4, options);
  type("First. ");
  const file = newFile("A script.splitpage");
  const saving = typedWhileSaving(file, () => requestSave({ kind: "save" }));
  await file.arrivedAt("write");
  await turns();
  return { file, saving };
}

for (const format4 of [false, true]) {
  const beat = (name, run) => { test((format4 ? "Format 4: " : "legacy: ") + name, { timeout: 30000 }, run); };

  beat("words typed while the first Save is written are autosaved once, and nothing is written after that", async (t) => {
    const { file, saving } = await firstSaveTypedInto(t, format4);
    file.releaseOp("write");
    assert.equal((await saving).kind, "saved");
    assert.equal(written(file), "First. One.", "setup: the first Save holds the words before it");
    assert.equal(unsavedChanges(), true);
    await wait(2500);
    assert.deepEqual([written(file), file.commits.length, unsavedChanges()], ["Newer. First. One.", 2, false]);
    await wait(20000);
    assert.equal(file.commits.length, 2, "nothing is left to save");
    assert.equal(autoSavePolicy().pending(), false);
  });

  beat("a first Save with nothing typed meanwhile arms no autosave", async (t) => {
    untitled(t, format4);
    type("First. ");
    const file = newFile("A script.splitpage");
    window.showSaveFilePicker = async () => file.handle;
    await requestSave({ kind: "save" });
    assert.equal(autoSavePolicy().pending(), false);
    await wait(20000);
    assert.deepEqual([file.commits.length, unsavedChanges()], [1, false]);
  });

  beat("a first Save that names the script arms no second write", async (t) => {
    untitled(t, format4);
    type("First. ");
    const file = newFile("Another name.splitpage");
    window.showSaveFilePicker = async () => file.handle;
    await requestSave({ kind: "save" });
    await wait(20000);
    assert.deepEqual([file.commits.length, unsavedChanges()], [1, false]);
  });

  beat("words typed during a Save As go to the new file and not to the old one", async (t) => {
    untitled(t, format4);
    const old = newFile("A script.splitpage"), copy = newFile("A script.splitpage");
    window.showSaveFilePicker = async () => old.handle;
    type("First. ");
    await requestSave({ kind: "save" });
    copy.holdOp("write");
    window.showSaveFilePicker = async () => copy.handle;
    const saving = requestSave({ kind: "saveAs" });
    await copy.arrivedAt("write");
    type("Newer. ");
    await wait(2500);
    copy.releaseOp("write");
    assert.equal((await saving).kind, "saved");
    await wait(2500);
    assert.deepEqual([written(copy), copy.commits.length, unsavedChanges()], ["Newer. First. One.", 2, false]);
    assert.deepEqual([written(old), old.commits.length], ["First. One.", 1]);
    await wait(20000);
    assert.equal(copy.commits.length, 2);
  });

  beat("words typed during a Save in place are written once more", async (t) => {
    untitled(t, format4);
    const file = newFile("A script.splitpage");
    window.showSaveFilePicker = async () => file.handle;
    type("First. ");
    await requestSave({ kind: "save" });
    file.holdOp("write");
    const saving = requestSave({ kind: "save" });
    await file.arrivedAt("write");
    type("Newer. ");
    await wait(1500);
    file.releaseOp("write");
    await saving;
    await wait(600);
    assert.deepEqual([written(file), file.commits.length], ["Newer. First. One.", 3], "the landing does not put the armed autosave off");
    await wait(20000);
    assert.equal(file.commits.length, 3);
  });

  beat("a first Save that is cancelled or fails arms no autosave, and the next one that lands does", async (t) => {
    untitled(t, format4);
    type("First. ");
    window.showSaveFilePicker = async () => { type("Picking. "); throw new DOMException("The user aborted a request.", "AbortError"); };
    assert.equal((await requestSave({ kind: "save" })).kind, "cancelled");
    assert.equal(autoSavePolicy().pending(), false);
    const file = newFile("A script.splitpage");
    file.failNext("write", new Error("The disk is full."));
    const failing = typedWhileSaving(file, () => requestSave({ kind: "save" }));
    await file.arrivedAt("write");
    file.releaseOp("write");
    assert.equal((await failing).kind, "failed");
    await wait(20000);
    assert.deepEqual([file.commits.length, autoSavePolicy().pending(), unsavedChanges()], [0, false, true]);
    const landing = typedWhileSaving(file, () => requestSave({ kind: "save" }));
    await file.arrivedAt("write", 1);
    await turns();
    file.releaseOp("write");
    assert.equal((await landing).kind, "saved");
    await wait(2500);
    assert.deepEqual([written(file), unsavedChanges()], ["Newer. Newer. Picking. First. One.", false]);
  });

  beat("a Save As asked for meanwhile and then cancelled still leaves the newer words to autosave", async (t) => {
    const { file, saving } = await firstSaveTypedInto(t, format4);
    const copying = requestSave({ kind: "saveAs" });
    window.showSaveFilePicker = async () => { throw new DOMException("The user aborted a request.", "AbortError"); };
    file.releaseOp("write");
    await saving;
    assert.equal((await copying).kind, "cancelled");
    await wait(2500);
    assert.deepEqual([written(file), file.commits.length, unsavedChanges()], ["Newer. First. One.", 2, false]);
  });

  beat("a script opened while the first Save is written is not autosaved for it", async (t) => {
    const { file, saving } = await firstSaveTypedInto(t, format4);
    assert.equal(startNewScript(), true);
    type("Another script. ");
    file.releaseOp("write");
    await saving;
    assert.equal(autoSavePolicy().pending(), false);
    await wait(20000);
    assert.deepEqual([file.commits.length, currentHome().kind], [2, "none"]);
    assert.equal(written(file), "Newer. First. One.", "the file gets its own last words and nothing of the new script");
  });

  beat("with autosave off the newer words wait for Save, and switching it on writes them", async (t) => {
    const { file, saving } = await firstSaveTypedInto(t, format4, { autosave: false });
    file.releaseOp("write");
    await saving;
    await wait(20000);
    assert.deepEqual([file.commits.length, unsavedChanges()], [1, true]);
    setAutoSaveEnabled(true);
    await wait(2500);
    assert.deepEqual([file.commits.length, unsavedChanges()], [2, false]);
  });

  beat("a file changed on disk right after the first Save pauses the autosave instead of being overwritten", async (t) => {
    const { file, saving } = await firstSaveTypedInto(t, format4);
    file.releaseOp("write");
    await saving;
    const outside = await file.handle.createWritable();
    await outside.write(buildSplitpageFile(exportDocumentOf(migrateRows(source("Someone else")))));
    await outside.close();
    await wait(20000);
    assert.equal(JSON.parse(file.text()).title, "Someone else");
    assert.match(autoSavePolicy().halted(), /changed on disk/);
    assert.deepEqual([file.commits.length, unsavedChanges(), autoSavePolicy().pending()], [2, true, false]);
  });

  beat("a downloaded first Save has no file, so the newer words arm nothing", async (t) => {
    untitled(t, format4);
    type("First. ");
    const saving = saveDoc();
    type("Newer. ");
    await saving;
    assert.deepEqual([currentHome().kind, autoSavePolicy().pending()], ["none", false]);
  });

  beat("a script shared while its first Save is written is not autosaved", async (t) => {
    const { file, saving } = await firstSaveTypedInto(t, format4);
    const entering = window.__sharedTest.enter();
    await turns();
    file.releaseOp("write");
    await saving;
    await wait(500);
    assert.deepEqual(await entering, { ok: true });
    const before = file.commits.length;
    type("Shared words. ");
    assert.equal(autoSavePolicy().pending(), false);
    await wait(20000);
    assert.equal(file.commits.length, before);
    assert.deepEqual(await window.__sharedTest.leave(), { ok: true });
  });

  beat("trying to share during a first Save still autosaves the newer words", async t => {
    const { file, saving } = await firstSaveTypedInto(t, format4);
    let released = false;
    t.after(() => { if (!released) file.releaseOp("write"); });
    let creates = 0;
    useDesktopForTest({
      ...makeFakeDesktopBackend(), isDesktop: true,
      relayOwner: { status: async () => ({ address: "https://relay.example" }) },
      shareScript: {
        create: async () => { creates++; return { kind: "unreachable" }; },
        abandon: async () => true, complete: async () => true
      }
    });
    t.after(restoreDesktop);
    assert.equal(appActions.invoke("share-script", "menu").kind, "ran");
    const dialog = document.getElementById("share-script-modal");
    const start = dialog.querySelector("[data-share=start]");
    await turns();
    assert.equal(start.hidden, false);
    start.click();
    await turns();
    assert.equal(creates, 0);
    assert.equal(autoSavePolicy().halted(), "");
    dialog.querySelector("[data-share=close]").click();
    restoreDesktop();
    file.releaseOp("write");
    released = true;
    assert.equal((await saving).kind, "saved");
    assert.equal(written(file), "First. One.");
    await wait(2500);
    assert.deepEqual([written(file), file.commits.length, unsavedChanges()], ["Newer. First. One.", 2, false]);
  });
}
