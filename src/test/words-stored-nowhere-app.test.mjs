import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSolo, splitCell, textOf, typeAt } from "./_solo-format4.mjs";
import { restoreDesktop, useDesktopForTest } from "../adapters/desktop/desktop-port.ts";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { collaborationState } from "../bootstrap/wiring/collaboration-owner.ts";
import { openLongDemo, startNewScript } from "../bootstrap/wiring/file-menu-controls.ts";
import { documentLocation } from "../bootstrap/wiring/location-owner.ts";
import { requestSave, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument, noteAbsorbedDirty, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { applyTakenDraft, openUnsavedCopy } from "../bootstrap/wiring/drafts.ts";
import { flushDraftNow } from "../bootstrap/wiring/recovery-owners.ts";
import { nativeEditorRecords } from "../bootstrap/wiring/shared-session.ts";
import { documentTransitions, keepSnapshot, openDocument } from "../bootstrap/wiring/transition-owners.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const OPEN = "Open as a new script";
const CLAIM = /before is in Version history/;
let ids = 0;
const freshId = () => "d" + (++ids).toString(16).padStart(32, "a");
const source = (title, text, docId = freshId()) => ({
  schema: 5, title, docId,
  rows: [{ id: "r1", visualText: "Wide", audioText: text, status: "todo" }, { id: "r2", visualText: "Close", audioText: "Two.", status: "todo" }]
});
const bytesOf = (...given) => buildSplitpageFile(exportDocumentOf(migrateRows(source(...given))));
const fileOf = (name, ...given) => createHeldFileHandle({ name, text: bytesOf(...given), lastModified: 1000 });

async function turns(count = 40) {
  for (let round = 0; round < 2; round++) {
    for (let turn = 0; turn < count; turn++) await new Promise((resolve) => { setImmediate(resolve); });
    await window.__historyTest.idle();
  }
}

const toasts = () => [...document.querySelectorAll("#toast-host .toast:not(.is-leaving)")];
const said = (pattern) => toasts().some((toast) => pattern.test(toast.textContent));
const asksBeforeClosing = () => !window.dispatchEvent(new window.Event("beforeunload", { cancelable: true }));
const openFile = async (handle) => openDocument({ kind: "file", file: await handle.getFile(), handle, options: {} });

async function press(label) {
  const found = toasts().flatMap((toast) => [...toast.querySelectorAll(".toast-action")]).find((each) => each.textContent === label);
  assert.ok(found, "a notice offers " + label);
  found.click();
  await turns();
}

function storageFull(t) {
  window.__historyTest.injectFault("quota-always");
  t.after(() => { window.__historyTest.injectFault(null); });
}

async function typedInFile(t, format4) {
  setAutoSaveEnabled(false);
  openSolo(t, source("Standby", "Standby."), { format4 });
  sharedState ??= await stateOfASharedScript();
  const pilot = fileOf("pilot.splitpage", "Pilot", "One.");
  await openFile(pilot.handle);
  await turns();
  document.getElementById("toast-host").textContent = "";
  typeAt(splitCell("r1"), 0, "Typed. ");
  assert.equal(asksBeforeClosing(), true, "setup: the words are not saved");
  t.after(() => { pilot.gates.releaseAll("file.close"); });
  return pilot;
}

let sharedState = null;

async function stateOfASharedScript() {
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  const state = window.__sharedTest.snapshot();
  assert.deepEqual(await window.__sharedTest.leave(), { ok: true });
  return state;
}

async function join() {
  assert.deepEqual(await window.__sharedTest.enterRetained({
    deployment: "words-nowhere", script: "script-" + freshId(),
    invitation: { token: randomBytes(32).toString("base64url"), state: sharedState }, connect: () => () => {}
  }), { ok: true });
}

const WAYS = {
  "New script": () => { assert.equal(startNewScript(), true); },
  "the long demo": () => { assert.equal(openLongDemo(), true); },
  "another file": () => openFile(fileOf("other.splitpage", "Other", "Other words.").handle),
  "a copy with the same id": (pilot) => openFile(createHeldFileHandle({ name: "copy.splitpage", text: pilot.text(), lastModified: 1000 }).handle),
  "the same file again": (pilot) => openFile(pilot.twin()),
  "a shared script": () => join()
};

const notKept = () => toasts().filter((toast) => /could not be kept/.test(toast.textContent));

function withoutPicker(t) {
  const picker = window.showSaveFilePicker;
  delete window.showSaveFilePicker;
  const { createObjectURL, revokeObjectURL } = URL, click = window.HTMLAnchorElement.prototype.click;
  Object.assign(URL, { createObjectURL: () => "blob:words", revokeObjectURL: () => {} });
  window.HTMLAnchorElement.prototype.click = () => {};
  t.after(() => {
    if (picker) window.showSaveFilePicker = picker;
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    window.HTMLAnchorElement.prototype.click = click;
  });
}

const REOPENED = {
  "the same file": (pilot, onDisk, open) => open(pilot),
  "a copy with the same id": (pilot, onDisk, open) => open(createHeldFileHandle({ name: "copy.splitpage", text: onDisk, lastModified: 1000 })),
  "New and then the same file": async (pilot, onDisk, open) => { assert.equal(startNewScript(), true); await turns(); await open(pilot); }
};

for (const format4 of [false, true]) {
  const beat = (name, run) => { test((format4 ? "Format 4: " : "legacy: ") + name, { timeout: 20000 }, run); };

  for (const [way, leave] of Object.entries(WAYS)) {
    beat("with storage full, " + way + " says the words are not kept and closing keeps asking", async (t) => {
      const pilot = await typedInFile(t, format4);
      t.after(async () => { if (sharedSession()) await window.__sharedTest.leave(); });
      storageFull(t);
      await leave(pilot);
      await turns();
      assert.equal(said(CLAIM), false, "no claim that the script before was kept");
      assert.ok(said(/“Pilot” has changes that were not saved to pilot\.splitpage\. Its text could not be kept/), toasts().map((toast) => toast.textContent).join(" | "));
      assert.equal(asksBeforeClosing(), true, "the words are in no file and no history");
    });

    beat("with storage working, " + way + " is not stopped at closing by words that are in Version history", async (t) => {
      const pilot = await typedInFile(t, format4);
      t.after(async () => { if (sharedSession()) await window.__sharedTest.leave(); });
      await leave(pilot);
      await turns();
      assert.equal(said(/could not be kept/), false);
      assert.equal(asksBeforeClosing(), unsavedChanges());
      if (way === "New script" || way === "the long demo") assert.ok(said(CLAIM));
    });
  }

  for (const [way, reopen] of Object.entries(REOPENED)) for (const handleless of [false, true]) {
    beat("saving " + way + (handleless ? " without a handle" : "") + ", opened again untouched, does not count as saving the words left behind", async (t) => {
      const pilot = await typedInFile(t, format4);
      const onDisk = pilot.text();
      if (handleless) withoutPicker(t);
      storageFull(t);
      const open = async (file) => {
        const data = await file.handle.getFile();
        await openDocument({ kind: "file", file: data, handle: handleless ? null : file.handle, options: {} });
      };
      await reopen(pilot, onDisk, open);
      await turns();
      assert.equal(textOf(), "One.", "setup: the file is open as it is on disk");
      assert.equal((await requestSave({ kind: "save" })).kind, "saved");
      await turns();
      assert.equal(notKept().length, 1, toasts().map((toast) => toast.textContent).join(" | "));
      assert.equal(asksBeforeClosing(), true, "the words are still in no file");
    });
  }

  for (const [how, answer] of [
    ["has no picker", null],
    ["is refused", (file) => file],
    ["fails", (file) => { file.failNext("write", new Error("disk full")); return file; }]
  ]) {
    beat("words whose Save " + how + " after New are offered once, and saving them ends the question", async (t) => {
      setAutoSaveEnabled(false);
      openSolo(t, source("Standby", "Standby."), { format4 });
      const pilot = fileOf("pilot.splitpage", "Pilot", "One.");
      await openDocument({ kind: "file", file: await pilot.handle.getFile(), handle: null, options: {} });
      await turns();
      document.getElementById("toast-host").textContent = "";
      typeAt(splitCell("r1"), 0, "Typed. ");
      storageFull(t);
      withoutPicker(t);
      let pick = () => {};
      const target = fileOf("target.splitpage", "Target", "Old.");
      if (answer) window.showSaveFilePicker = () => new Promise((resolve) => { pick = resolve; });
      const save = requestSave({ kind: "save" });
      if (answer) await turns();
      assert.equal(startNewScript(), true);
      await turns();
      if (how === "is refused") { await openFile(target.handle); await turns(); }
      if (answer) pick(answer(target).handle);
      await save;
      await turns();
      assert.equal(notKept().length, 1, toasts().map((toast) => toast.textContent).join(" | "));
      await press(OPEN);
      assert.equal(textOf(), "Typed. One.");
      const rescued = createHeldFileHandle({ name: "rescued.splitpage", text: "", lastModified: 1000 });
      window.showSaveFilePicker = async () => rescued.handle;
      t.after(() => { delete window.showSaveFilePicker; });
      assert.equal((await requestSave({ kind: "save" })).kind, "saved");
      await turns();
      assert.equal(asksBeforeClosing(), false);
    });
  }

  beat("dismissing unstored words from a refused Save clears the close warning", async (t) => {
    setAutoSaveEnabled(false);
    openSolo(t, source("Standby", "Standby."), { format4 });
    const pilot = fileOf("pilot.splitpage", "Pilot", "One.");
    await openDocument({ kind: "file", file: await pilot.handle.getFile(), handle: null });
    await turns();
    document.getElementById("toast-host").textContent = "";
    typeAt(splitCell("r1"), 0, "Typed. ");
    storageFull(t);
    withoutPicker(t);
    const picked = Promise.withResolvers(), choosing = Promise.withResolvers();
    window.showSaveFilePicker = () => { choosing.resolve(); return picked.promise; };
    const save = requestSave({ kind: "save" });
    const target = fileOf("target.splitpage", "Target", "On disk.");
    try {
      await choosing.promise;
      await openFile(target.handle);
      picked.resolve(target.handle);
      assert.equal((await save).kind, "cancelled");
      await turns();
      const offers = notKept();
      assert.equal(offers.length, 1);
      assert.match(offers[0].textContent, /not saved to target\.splitpage because that file is open now/);
      assert.equal(asksBeforeClosing(), true);
      assert.equal((await requestSave({ kind: "save" })).kind, "saved");
      assert.equal(asksBeforeClosing(), true, "saving the visible file cannot answer for the outgoing words");
      offers[0].querySelector(".toast-dismiss").click();
      assert.equal(asksBeforeClosing(), false);
    } finally {
      picked.resolve(target.handle);
      await save;
    }
  });

  beat("words opened from the notice while their first Save still runs are not offered again when it fails", async (t) => {
    setAutoSaveEnabled(false);
    openSolo(t, source("Standby", "Standby."), { format4 });
    const pilot = fileOf("pilot.splitpage", "Pilot", "One."), target = fileOf("target.splitpage", "Target", "Old.");
    await openDocument({ kind: "file", file: await pilot.handle.getFile(), handle: null, options: {} });
    await turns();
    document.getElementById("toast-host").textContent = "";
    typeAt(splitCell("r1"), 0, "Typed. ");
    storageFull(t);
    window.showSaveFilePicker = async () => target.handle;
    target.holdOp("write");
    t.after(() => { target.gates.releaseAll("file.write"); delete window.showSaveFilePicker; });
    const save = requestSave({ kind: "save" });
    await target.arrivedAt("write");
    assert.equal(startNewScript(), true);
    await turns();
    await press(OPEN);
    target.failNext("write", new Error("disk full"));
    target.releaseOp("write");
    await save;
    await turns();
    assert.ok(said(/could not be saved to target\.splitpage/), toasts().map((toast) => toast.textContent).join(" | "));
    assert.equal(toasts().filter((toast) => toast.textContent.includes(OPEN)).length, 0, "the words are not offered a second time");
    const rescued = createHeldFileHandle({ name: "rescued.splitpage", text: "", lastModified: 1000 });
    window.showSaveFilePicker = async () => rescued.handle;
    assert.equal((await requestSave({ kind: "save" })).kind, "saved");
    await turns();
    assert.equal(asksBeforeClosing(), false);
  });

  beat("a failed join leaves the words on screen and nothing behind that keeps asking", async (t) => {
    const pilot = await typedInFile(t, format4);
    storageFull(t);
    const outcome = await window.__sharedTest.enterRetained({ deployment: "", script: "", invitation: { token: "bad" }, connect: () => () => {} }).catch(() => ({ ok: false }));
    assert.equal(outcome.ok, false, "setup: the join failed");
    await turns();
    assert.equal(textOf(), "Typed. One.");
    assert.equal((await requestSave({ kind: "save" })).kind, "saved");
    assert.ok(pilot.text().includes("Typed. One."));
    assert.equal(asksBeforeClosing(), false);
  });

  beat("closing stops asking once the stored nowhere words are stored after all", async (t) => {
    await typedInFile(t, format4);
    storageFull(t);
    assert.equal(startNewScript(), true);
    await turns();
    assert.equal(asksBeforeClosing(), true);
    window.__historyTest.injectFault(null);
    await keepSnapshot("Room again").done;
    await turns();
    assert.equal(asksBeforeClosing(), false);
    assert.equal(said(/could not be kept/), false, "the notice goes with it");
  });

  beat("closing stops asking once the save that was running wrote the words", async (t) => {
    const pilot = await typedInFile(t, format4);
    storageFull(t);
    pilot.holdOp("close");
    const save = requestSave({ kind: "save" });
    await pilot.arrivedAt("close");
    typeAt(splitCell("r1"), 0, "Last. ");
    void requestSave({ kind: "save" });
    assert.equal(startNewScript(), true);
    await turns();
    pilot.releaseOp("close");
    await save;
    await turns();
    assert.ok(pilot.text().includes("Last. Typed. One."));
    assert.equal(asksBeforeClosing(), false);
  });

  beat("words that could not be kept open as a new script, which then asks for itself", async (t) => {
    await typedInFile(t, format4);
    storageFull(t);
    assert.equal(startNewScript(), true);
    await turns();
    await press(OPEN);
    assert.equal(textOf(), "Typed. One.");
    assert.equal(unsavedChanges(), true);
    const picked = createHeldFileHandle({ name: "rescued.splitpage", text: "", lastModified: 1000 });
    window.showSaveFilePicker = async () => picked.handle;
    t.after(() => { delete window.showSaveFilePicker; });
    assert.equal((await requestSave({ kind: "save" })).kind, "saved");
    await turns();
    assert.equal(asksBeforeClosing(), false);
  });

  const firstWords = () => currentDocument().rows[0].audioText;
  const importNotes = async (t, name = "notes.txt", text = "Just some plain text.") => {
    setAutoSaveEnabled(false);
    openSolo(t, source("Standby", "Standby."), { format4 });
    sharedState ??= await stateOfASharedScript();
    await openFile(createHeldFileHandle({ name, text, lastModified: 1000 }).handle);
    await turns();
    assert.match(firstWords(), /Just some plain text/, "setup: the import is open");
    document.getElementById("toast-host").textContent = "";
    storageFull(t);
  };

  const LEAVE_IMPORT = {
    "New script": WAYS["New script"],
    "another file": WAYS["another file"],
    "another import": () => openFile(createHeldFileHandle({ name: "more.txt", text: "More text.", lastModified: 1000 }).handle),
    "a shared script": WAYS["a shared script"]
  };

  for (const [way, leave] of Object.entries(LEAVE_IMPORT)) {
    beat("with storage full, " + way + " says nothing about an import nobody changed, which is still in its own file", async (t) => {
      await importNotes(t);
      t.after(async () => { if (sharedSession()) await window.__sharedTest.leave(); });
      await leave();
      await turns();
      assert.equal(notKept().length, 0, toasts().map((toast) => toast.textContent).join(" | "));
      assert.equal(asksBeforeClosing(), unsavedChanges(), "only the script on screen counts");
    });

    for (const [how, change] of [
      ["typed into", () => { typeAt(splitCell(currentDocument().rows[0].id), 0, "Typed. "); }],
      ["with words restored over it", () => {
        const restored = structuredClone(currentDocument());
        restored.rows[0].audioText = "Restored. " + restored.rows[0].audioText;
        documentTransitions().restore({ from: { document: migrateRows(restored) } });
        noteAbsorbedDirty("recovery");
      }],
      ["that came back as a recovered copy", () => { openUnsavedCopy(migrateRows(structuredClone(currentDocument())), "Before the copy", "Copy."); }]
    ]) {
      beat("with storage full, " + way + " offers an import " + how, async (t) => {
        await importNotes(t);
        t.after(async () => { if (sharedSession()) await window.__sharedTest.leave(); });
        change();
        await turns();
        document.getElementById("toast-host").textContent = "";
        const words = firstWords();
        await leave();
        await turns();
        assert.equal(notKept().length, 1, toasts().map((toast) => toast.textContent).join(" | "));
        assert.equal(asksBeforeClosing(), true);
        if (sharedSession()) return;
        await press(OPEN);
        assert.equal(firstWords(), words);
      });
    }
  }

  beat("with storage full, an unchanged Markdown or CSV import is left without a word", async (t) => {
    for (const [name, text] of [["notes.md", "Just some plain text.\n\nMore of it.\n"], ["notes.csv", "Visual,Audio\nWide,Just some plain text.\n"]]) {
      window.__historyTest.injectFault(null);
      await importNotes(t, name, text);
      assert.equal(startNewScript(), true);
      await turns();
      assert.equal(notKept().length, 0, name);
    }
  });

  const relaySays = (serverSaved, connected = true) => {
    collaborationState().setRelay({ connected, firstSyncDone: connected, pendingChangeCount: 0, serverSaved });
  };
  const typeShared = (text) => { typeAt(splitCell(currentDocument().rows[0].id), 0, text); };

  for (const [offers, how, work] of [
    [1, "typed there and never confirmed by the relay", () => { typeShared("Typed. "); }],
    [1, "typed offline after the relay confirmed the words before them", () => { typeShared("Sent. "); relaySays(true); relaySays(false, false); typeShared("Typed. "); }],
    [0, "typed there and confirmed by the relay", () => { typeShared("Typed. "); relaySays(false); relaySays(true); }],
    [0, "confirmed before the connection was lost", () => { typeShared("Typed. "); relaySays(true); relaySays(false, false); }],
    [0, "only read there, without a connection", () => { relaySays(false, false); }]
  ]) for (const [way, leave] of Object.entries(LEAVE_IMPORT)) {
    beat("with storage full, " + way + (offers ? " offers" : " says nothing about") + " the copy left from a shared script with words " + how, async (t) => {
      setAutoSaveEnabled(false);
      openSolo(t, source("Standby", "Standby."), { format4 });
      sharedState ??= await stateOfASharedScript();
      t.after(async () => { if (sharedSession()) await window.__sharedTest.leave(); });
      await join();
      work();
      assert.equal((await window.__sharedTest.leave()).ok, true);
      await turns();
      const words = firstWords();
      document.getElementById("toast-host").textContent = "";
      storageFull(t);
      await leave();
      await turns();
      assert.equal(notKept().length, offers, toasts().map((toast) => toast.textContent).join(" | "));
      if (!offers) { assert.equal(asksBeforeClosing(), unsavedChanges(), "only the script on screen counts"); return; }
      assert.equal(asksBeforeClosing(), true, "the words are in no file, no history and not on the relay");
      if (sharedSession()) return;
      await press(OPEN);
      assert.equal(firstWords(), words);
      assert.match(words, /^Typed\. /);
    });
  }

  const offered = () => toasts().filter((toast) => [...toast.querySelectorAll(".toast-action")].some((each) => each.textContent === OPEN));
  const warned = () => toasts().filter((toast) => toast.classList.contains("warn")).map((toast) => toast.textContent);
  const leftCopy = async (t, confirmed = false) => {
    setAutoSaveEnabled(false);
    openSolo(t, source("Standby", "Standby."), { format4 });
    sharedState ??= await stateOfASharedScript();
    t.after(async () => { if (sharedSession()) await window.__sharedTest.leave(); });
    await join();
    typeShared("Typed. ");
    if (confirmed) relaySays(true);
    assert.equal((await window.__sharedTest.leave()).ok, true);
    await turns();
    document.getElementById("toast-host").textContent = "";
    return firstWords();
  };

  for (const [way, leave] of Object.entries({ ...LEAVE_IMPORT, "the long demo": WAYS["the long demo"] })) {
    const carries = way === "New script" || way === "the long demo";
    beat("with storage working, " + way + " offers edits the relay never confirmed once" + (carries ? ", at the next replacement" : ""), async (t) => {
      const words = await leftCopy(t);
      await leave();
      await turns();
      if (carries) {
        assert.deepEqual(warned(), [], "the next script carries the words in its own history");
        await openFile(fileOf("next.splitpage", "Next", "Next words.").handle);
        await turns();
      }
      assert.equal(offered().length, 1, warned().join(" | "));
      assert.match(offered()[0].textContent, /was never saved to a file\. Its text is kept as a script of its own/);
      assert.equal(asksBeforeClosing(), unsavedChanges(), "the words are stored");
      if (sharedSession()) await window.__sharedTest.leave();
      await press(OPEN);
      assert.equal(firstWords(), words);
      assert.equal(offered().length, 0);
    });

    beat("with storage working, " + way + " offers nothing when the relay confirmed the edits", async (t) => {
      await leftCopy(t, true);
      await leave();
      await turns();
      if (sharedSession()) await window.__sharedTest.leave();
      await openFile(fileOf("next.splitpage", "Next", "Next words.").handle);
      await turns();
      assert.deepEqual(warned(), []);
    });
  }

  for (const [way, leave] of Object.entries(LEAVE_IMPORT)) {
    beat("the offer made by " + way + " with storage full stays, and opens the words, once a version can be stored again", async (t) => {
      const words = await leftCopy(t);
      storageFull(t);
      await leave();
      await turns();
      assert.deepEqual([offered().length, notKept().length, asksBeforeClosing()], [1, 1, true]);
      if (sharedSession()) await window.__sharedTest.leave();
      window.__historyTest.injectFault(null);
      await keepSnapshot("Room again").done;
      await turns();
      assert.deepEqual([offered().length, notKept().length, asksBeforeClosing()], [1, 0, unsavedChanges()], warned().join(" | "));
      await press(OPEN);
      assert.equal(firstWords(), words);
    });
  }

  beat("a copy left from a shared script that was saved to a file is not offered", async (t) => {
    await leftCopy(t);
    const saved = createHeldFileHandle({ name: "left.splitpage", text: "", lastModified: 1000 });
    window.showSaveFilePicker = async () => saved.handle;
    t.after(() => { delete window.showSaveFilePicker; });
    assert.equal((await requestSave({ kind: "save" })).kind, "saved");
    await WAYS["another file"]();
    await turns();
    assert.deepEqual(warned(), []);
    assert.equal(asksBeforeClosing(), false);
  });

  beat("the test session, whose peer has every edit, leaves a copy that is not offered", async (t) => {
    setAutoSaveEnabled(false);
    openSolo(t, source("Standby", "Standby."), { format4 });
    assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
    typeShared("Typed. ");
    assert.equal(window.__sharedTest.leave().ok, true);
    await turns();
    document.getElementById("toast-host").textContent = "";
    await WAYS["another file"]();
    await turns();
    assert.deepEqual(warned(), []);
  });

  const ELSEWHERE = {
    "a beat": () => { typeShared("Typed. "); },
    "the title": () => { typeAt(document.getElementById("doc-title"), 0, "Typed "); },
    "a person in Production": () => { assert.equal(nativeEditorRecords().registry.addPerson("Typed person").run.changed, true); },
    "a packaging title": () => { nativeEditorRecords().packaging.addTitle("Typed title"); },
    "the target length": () => { assert.equal(nativeEditorRecords().documentSetting({ field: "targetSeconds", value: 90 }).changed, true); }
  };

  const openTwice = async (t, first, second = () => {}) => {
    setAutoSaveEnabled(false);
    openSolo(t, source("Standby", "Standby."), { format4 });
    sharedState ??= await stateOfASharedScript();
    t.after(async () => { if (sharedSession()) await window.__sharedTest.leave(); });
    const entry = { deployment: "words-nowhere", script: "script-" + freshId() };
    let copy = null;
    const connect = (replica) => { copy = replica; return () => {}; };
    assert.deepEqual(await window.__sharedTest.enterRetained({ ...entry, invitation: { token: randomBytes(32).toString("base64url"), state: sharedState }, connect }), { ok: true });
    const before = JSON.stringify(currentDocument());
    await first();
    await turns();
    assert.equal((await copy.flush()).kind, "stored", "setup: the edits are on this device");
    const { closed } = copy, content = JSON.stringify(currentDocument());
    await WAYS["another file"]();
    await closed;
    assert.deepEqual(await window.__sharedTest.enterRetained({ ...entry, connect }), { ok: true });
    await second();
    assert.equal((await window.__sharedTest.leave()).ok, true);
    await turns();
    document.getElementById("toast-host").textContent = "";
    await WAYS["another file"]();
    await turns();
    return content !== before;
  };

  for (const [what, change] of Object.entries(ELSEWHERE)) {
    beat("a change to " + what + " that an earlier session could not send counts in the copy left after opening the shared script again", async (t) => {
      assert.equal(await openTwice(t, change), true, "setup: the script changed");
      assert.equal(offered().length, 1, warned().join(" | "));
    });

    for (const [how, first, second] of [
      ["in that session", () => { change(); relaySays(false); relaySays(true); }],
      ["in the next one", change, () => { relaySays(true); }]
    ]) beat("a change to " + what + " that an earlier session made and the relay confirmed " + how + " is not offered", async (t) => {
      assert.equal(await openTwice(t, first, second), true, "setup: the script changed");
      assert.deepEqual(warned(), []);
    });
  }

  beat("a shared script that was only read in two sessions is not offered", async (t) => {
    assert.equal(await openTwice(t, () => {}), false);
    assert.deepEqual(warned(), []);
  });

  beat("a change is unconfirmed as soon as it is made, though the relay's last answer still says saved", async (t) => {
    setAutoSaveEnabled(false);
    openSolo(t, source("Standby", "Standby."), { format4 });
    sharedState ??= await stateOfASharedScript();
    await join();
    relaySays(true);
    typeShared("Typed. ");
    collaborationState().setPictures({ checking: 1, uploading: 0, downloading: 0 });
    assert.equal(collaborationState().snapshot().relay.serverSaved, true, "setup: the new state has not arrived yet");
    assert.equal((await window.__sharedTest.leave()).ok, true);
    await turns();
    document.getElementById("toast-host").textContent = "";
    await WAYS["another file"]();
    await turns();
    assert.equal(offered().length, 1, warned().join(" | "));
  });

  for (const [offers, how, options] of [[1, "never confirmed", {}], [0, "confirmed", { confirmed: true }], [1, "never confirmed, and typed on after the restart", { typed: true }]]) {
    beat("a copy left with edits the relay " + how + ", back from its desktop draft, " + (offers ? "is offered once" : "is not offered"), async (t) => {
      await leftCopy(t, options.confirmed);
      const drafts = [];
      useDesktopForTest({
        writeDraft: async (payload) => { drafts.push(payload); return { ok: true, seq: payload.seq }; },
        discardDraft: async () => ({ ok: true }), setDocumentState: () => {}, draftRestoreDone: () => {}
      });
      t.after(async () => { await flushDraftNow(); restoreDesktop(); });
      assert.equal((await flushDraftNow()).ok, true);
      const { stateJson, baseJson } = drafts.at(-1);
      openSolo(t, source("Standby", "Standby."), { format4 });
      await openFile(fileOf("open.splitpage", "Open", "On disk.").handle);
      await turns();
      const taken = { header: { origin: { kind: "untitled" }, docIdWrittenOut: false }, stateJson, baseJson };
      assert.equal(await applyTakenDraft(taken), "applied");
      assert.equal(unsavedChanges(), true, "the restored copy is still unsaved");
      if (options.typed) typeShared("More. ");
      const words = firstWords();
      document.getElementById("toast-host").textContent = "";
      await WAYS["another file"]();
      await turns();
      assert.equal(offered().length, offers, warned().join(" | "));
      if (!offers) return;
      await press(OPEN);
      assert.equal(firstWords(), words);
    });
  }

  beat("opening a file while a shared script is open does not offer that script, whose copy on this device still sends its words", async (t) => {
    setAutoSaveEnabled(false);
    openSolo(t, source("Standby", "Standby."), { format4 });
    sharedState ??= await stateOfASharedScript();
    await join();
    typeShared("Typed. ");
    await turns();
    document.getElementById("toast-host").textContent = "";
    storageFull(t);
    await WAYS["another file"]();
    await turns();
    assert.equal(sharedSession(), false, "setup: the file is open");
    assert.equal(notKept().length, 0, toasts().map((toast) => toast.textContent).join(" | "));
  });

  beat("a never-saved script that could not be kept is offered, and closing keeps asking", async (t) => {
    openSolo(t, source("Standby", "Standby."), { format4 });
    documentLocation().markWrittenOut(false);
    document.getElementById("toast-host").textContent = "";
    typeAt(splitCell("r1"), 0, "Typed. ");
    storageFull(t);
    assert.equal(startNewScript(), true);
    await turns();
    assert.equal(said(CLAIM), false);
    assert.ok(said(/was never saved to a file\. Its text could not be kept/));
    assert.equal(asksBeforeClosing(), true);
    await press(OPEN);
    assert.equal(currentDocument().rows[0].audioText, "Typed. Standby.");
  });
}
