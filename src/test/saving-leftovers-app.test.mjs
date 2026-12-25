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
import { startNewScript } from "../bootstrap/wiring/file-menu-controls.ts";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { localFilesOwner } from "../bootstrap/wiring/local-files.ts";
import { currentHome } from "../bootstrap/wiring/location-owner.ts";
import { flushDraftNow } from "../bootstrap/wiring/recovery-owners.ts";
import { autoSavePolicy, fileConflicts, haltAutoSave, requestSave, resumeAutoSave, savesWaiting, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { restoreMergeSnapshot } from "../bootstrap/wiring/session-merge.ts";
import { currentDocument, noteAbsorbedDirty, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { sharedEntry } from "../bootstrap/wiring/shared-entry.ts";
import { documentTransitions, keepSnapshot, openDocument } from "../bootstrap/wiring/transition-owners.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

let ids = 0;
const freshId = () => "d" + (++ids).toString(16).padStart(32, "b");
const source = (title, text, docId = freshId()) => ({
  schema: 5, title, docId,
  rows: [{ id: "r1", visualText: "Wide", audioText: text, status: "todo" }, { id: "r2", visualText: "Close", audioText: "Two.", status: "todo" }]
});
const bytesOf = (title, text, docId) => buildSplitpageFile(exportDocumentOf(migrateRows(source(title, text, docId))));
const fileOf = (name, title, text) => createHeldFileHandle({ name, text: bytesOf(title, text), lastModified: 1000 });
const written = (file) => JSON.parse(file.text()).rows[0].audioText;

async function turns(count = 40) {
  for (let round = 0; round < 2; round++) {
    for (let turn = 0; turn < count; turn++) await new Promise((resolve) => { setImmediate(resolve); });
    await window.__historyTest.idle();
  }
}

const open = async (handle) => openDocument({ kind: "file", file: await handle.getFile(), handle, options: { silent: true } });
const ctrlS = () => document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true, bubbles: true, cancelable: true }));
const firstRow = () => currentDocument().rows[0].id;

async function historyHolds(docId, text) {
  for (const entry of (await historyOwner().listDocHistory(docId)).entries) {
    const stored = await historyOwner().getHistorySnapshot({ docId, id: entry.id });
    if (stored?.stateJson.includes(text)) return true;
  }
  return false;
}

async function opened(t, format4) {
  openSolo(t, source("Standby", "Standby."), { format4 });
  const pilot = fileOf("pilot.splitpage", "Pilot", "One.");
  await open(pilot.handle);
  await turns();
  assert.equal(currentHome().handle, pilot.handle, "setup: the file is open");
  t.after(() => {
    pilot.gates.releaseAll("file.close");
    delete window.showSaveFilePicker;
  });
  return pilot;
}

async function savingInPlace(t, format4) {
  const pilot = await opened(t, format4);
  typeAt(splitCell("r1"), 0, "Saved. ");
  pilot.holdOp("close");
  const save = requestSave({ kind: "save" });
  await pilot.arrivedAt("close");
  return { pilot, save };
}

async function firstSaving(t, format4) {
  openSolo(t, source("Standby", "Standby."), { format4 });
  const file = fileOf("first.splitpage", "First", "Old.");
  t.after(() => {
    file.gates.releaseAll("file.close");
    delete window.showSaveFilePicker;
  });
  typeAt(splitCell("r1"), 0, "First. ");
  file.holdOp("close");
  window.showSaveFilePicker = async () => file.handle;
  const save = requestSave({ kind: "save" });
  await file.arrivedAt("close");
  return { file, save };
}

async function openWaits(file, before = () => {}) {
  let done = false;
  const opening = open(file.twin()).then((opened) => { done = true; return opened; });
  await turns();
  assert.equal(done, false, "the opening waits for the write");
  await before();
  file.releaseOp("close");
  return opening;
}

async function openedAsSaved(file, text) {
  await turns();
  assert.deepEqual([textOf(), written(file), unsavedChanges()], [text, text, false]);
  typeAt(splitCell(firstRow()), 0, "Next. ");
  assert.equal((await requestSave({ kind: "save" })).kind, "saved", "the next Save finds the file as it was read");
  assert.equal(written(file), "Next. " + text);
}

function replacedInto(handle, text) {
  assert.equal(startNewScript(), true);
  typeAt(splitCell(firstRow()), 0, text);
  window.showSaveFilePicker = async () => handle;
  return requestSave({ kind: "save" });
}

async function sharedState(t, format4) {
  t.after(() => { setAutoSaveEnabled(false); });
  openSolo(t, source("Standby", "Standby."), { format4 });
  typeAt(splitCell("r1"), 0, "Shared. ");
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  const state = window.__sharedTest.snapshot();
  assert.deepEqual(await window.__sharedTest.leave(), { ok: true });
  return state;
}

const failingEntry = (before) => sharedEntry().enter(undefined, undefined, undefined, (ports) => (doc, failed) => {
  const { backend } = openNativeEditor(ports, doc, failed);
  return { ...backend, finishEntry: async () => { await before(); throw new Error("The shared script did not start."); } };
});

const join = (script, invitation, connect = () => () => {}) => window.__sharedTest.enterRetained({
  deployment: "saving-leftovers", script, invitation: { token: randomBytes(32).toString("base64url"), ...invitation }, connect
});

for (const format4 of [false, true]) {
  const beat = (name, run) => { test((format4 ? "Format 4: " : "legacy: ") + name, { timeout: 30000 }, run); };

  beat("a new script saved over a file still being written lands after that write", async (t) => {
    const { pilot, save } = await savingInPlace(t, format4);
    assert.equal(startNewScript(), true);
    typeAt(splitCell(firstRow()), 0, "Brand new.");
    window.showSaveFilePicker = async () => pilot.twin();
    const second = requestSave({ kind: "save" });
    await turns();
    pilot.releaseOp("close");
    await save;
    assert.equal((await second).kind, "saved");
    await turns();
    assert.equal(written(pilot), "Brand new.");
    assert.equal(unsavedChanges(), false);
    assert.equal((await requestSave({ kind: "save" })).kind, "saved", "the next Save finds its own file");
  });

  beat("opening a copy with the same document id writes the armed autosave to the file being left", async (t) => {
    const pilot = await opened(t, format4);
    const docId = currentDocument().docId;
    const copy = createHeldFileHandle({ name: "copy.splitpage", text: pilot.text(), lastModified: 1000 });
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "Last. ");
    await open(copy.handle);
    await turns();
    assert.equal(currentHome().handle, copy.handle);
    assert.equal(currentDocument().docId, docId, "setup: the copy has the same id");
    assert.ok(await historyHolds(docId, "Last. One."), "the words are in Version history");
    assert.equal(written(pilot), "Last. One.");
    assert.deepEqual([copy.commits.length, textOf(), unsavedChanges()], [0, "One.", false]);
  });

  beat("opening the same file again does not write over the bytes it was just read from", async (t) => {
    const pilot = await opened(t, format4);
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "Dropped. ");
    await open(pilot.twin());
    await turns();
    assert.deepEqual([pilot.commits.length, textOf()], [0, "One."]);
  });

  beat("restoring an older version while a save runs, then New script, writes the restored text", async (t) => {
    const pilot = await opened(t, format4);
    const docId = currentDocument().docId;
    await keepSnapshot("Earlier").done;
    typeAt(splitCell("r1"), 0, "Saved. ");
    setAutoSaveEnabled(true);
    pilot.holdOp("close");
    const save = requestSave({ kind: "save" });
    await pilot.arrivedAt("close");
    const earlier = (await historyOwner().listDocHistory(docId)).entries.find((entry) => entry.label === "Earlier");
    assert.equal(await restoreMergeSnapshot(earlier.id), "restored");
    assert.equal(textOf(), "One.", "setup: the older version is on screen");
    assert.equal(startNewScript(), true);
    assert.ok(await historyHolds(docId, "\"audioText\":\"One.\""), "the restored words are in Version history");
    pilot.releaseOp("close");
    await save;
    await turns();
    assert.equal(written(pilot), "One.");
  });

  beat("restoring, pressing Ctrl+S during the earlier save and leaving writes the restored text with autosave off", async (t) => {
    const pilot = await opened(t, format4);
    const docId = currentDocument().docId;
    await keepSnapshot("Earlier").done;
    typeAt(splitCell("r1"), 0, "Saved. ");
    pilot.holdOp("close");
    const save = requestSave({ kind: "save" });
    await pilot.arrivedAt("close");
    const earlier = (await historyOwner().listDocHistory(docId)).entries.find((entry) => entry.label === "Earlier");
    assert.equal(await restoreMergeSnapshot(earlier.id), "restored");
    splitCell("r1").focus();
    ctrlS();
    assert.equal(startNewScript(), true);
    pilot.releaseOp("close");
    await save;
    await turns();
    assert.equal(written(pilot), "One.");
  });

  for (const next of ["New script", "another file"]) {
    beat("Ctrl+S saves " + next + " while the previous script's file is being written", async (t) => {
      const { pilot, save } = await savingInPlace(t, format4);
      const picked = fileOf("picked.splitpage", "Picked", "Old.");
      if (next === "New script") assert.equal(startNewScript(), true);
      else await open(picked.handle);
      window.showSaveFilePicker = async () => picked.handle;
      typeAt(splitCell(firstRow()), 0, "Mine. ");
      picked.holdOp("close");
      ctrlS();
      await picked.arrivedAt("close");
      picked.releaseOp("close");
      await turns();
      assert.equal(picked.commits.length, 1, "it did not wait for the previous file");
      assert.equal(unsavedChanges(), false);
      pilot.releaseOp("close");
      await save;
    });
  }

  beat("Ctrl+S saves a new script while the previous script's first save is being written", async (t) => {
    openSolo(t, source("Standby", "Standby."), { format4 });
    const first = fileOf("first.splitpage", "First", "Old."), second = fileOf("second.splitpage", "Second", "Old.");
    t.after(() => {
      first.gates.releaseAll("file.close");
      delete window.showSaveFilePicker;
    });
    typeAt(splitCell("r1"), 0, "First. ");
    first.holdOp("close");
    let picks = 0;
    window.showSaveFilePicker = async () => { picks++; return first.handle; };
    const save = requestSave({ kind: "save" });
    await first.arrivedAt("close");
    assert.equal(startNewScript(), true);
    typeAt(splitCell(firstRow()), 0, "Mine.");
    window.showSaveFilePicker = async () => { picks++; return second.handle; };
    second.holdOp("close");
    ctrlS();
    await second.arrivedAt("close");
    ctrlS();
    await turns();
    second.releaseOp("close");
    await turns();
    assert.deepEqual([picks, written(second), unsavedChanges()], [2, "Mine.", false]);
    first.releaseOp("close");
    await save;
    await turns();
    assert.equal(written(first), "First. Standby.");
  });

  for (const fails of [false, true]) beat("joining a shared script writes the armed autosave to the file being left" + (fails ? ", or keeps the words when that fails" : ""), async (t) => {
    openSolo(t, source("Standby", "Standby."), { format4 });
    typeAt(splitCell("r1"), 0, "Shared. ");
    assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
    const state = window.__sharedTest.snapshot();
    assert.deepEqual(await window.__sharedTest.leave(), { ok: true });
    const pilot = await opened(t, format4);
    const docId = currentDocument().docId;
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "Before joining. ");
    if (fails) pilot.failNext("close", new Error("No space."));
    let copy = null;
    const entry = { deployment: "saving-leftovers", script: "shared-" + (format4 ? "new" : "old") + (fails ? "-failing" : ""), invitation: { token: randomBytes(32).toString("base64url"), state } };
    assert.deepEqual(await window.__sharedTest.enterRetained({ ...entry, connect: (replica) => { copy = replica; return () => {}; } }), { ok: true });
    await copy.flush();
    await turns();
    assert.ok(sharedSession(), "setup: the shared script is open");
    if (fails) assert.ok(await historyHolds(docId, "Before joining. One."), "the words are in Version history");
    else assert.equal(written(pilot), "Before joining. One.");
    assert.deepEqual(await window.__sharedTest.leave(), { ok: true });
    await turns();
    assert.equal(pilot.commits.length, fails ? 0 : 1);
  });

  beat("joining a shared script during a slow save does not wait, and that file still gets the last words", async (t) => {
    openSolo(t, source("Standby", "Standby."), { format4 });
    typeAt(splitCell("r1"), 0, "Shared. ");
    assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
    const state = window.__sharedTest.snapshot();
    assert.deepEqual(await window.__sharedTest.leave(), { ok: true });
    const { pilot, save } = await savingInPlace(t, format4);
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "Typed later. ");
    const entry = { deployment: "saving-leftovers", script: "shared-slow-" + (format4 ? "new" : "old"), invitation: { token: randomBytes(32).toString("base64url"), state } };
    assert.deepEqual(await window.__sharedTest.enterRetained({ ...entry, connect: () => () => {} }), { ok: true });
    assert.ok(sharedSession(), "the join went on");
    assert.equal(pilot.commits.length, 0, "setup: the earlier save is still being written");
    pilot.releaseOp("close");
    await save;
    await turns();
    assert.equal(written(pilot), "Typed later. Saved. One.");
    assert.deepEqual(await window.__sharedTest.leave(), { ok: true });
  });
  beat("a new script saved over a first save still being written lands after that write", async (t) => {
    const { file, save } = await firstSaving(t, format4);
    const second = replacedInto(file.twin(), "Brand new.");
    await turns();
    assert.equal(file.commits.length, 0, "it waits for the first save");
    file.releaseOp("close");
    await save;
    assert.equal((await second).kind, "saved");
    await turns();
    assert.deepEqual([written(file), unsavedChanges()], ["Brand new.", false]);
    assert.equal((await requestSave({ kind: "save" })).kind, "saved", "the next Save finds its own file");
  });

  for (const how of ["fails", "is blocked by the browser"]) beat("a first save that " + how + " lets the new script's save of that file go on", async (t) => {
    const { file, save } = await firstSaving(t, format4);
    const second = replacedInto(file.twin(), "Brand new.");
    await turns();
    file.failNext("close", how === "fails" ? new Error("No space.") : new DOMException("Stopped.", "AbortError"));
    file.releaseOp("close");
    assert.equal((await save).kind, "failed");
    assert.equal((await second).kind, "saved");
    await turns();
    assert.deepEqual([written(file), file.commits.length, unsavedChanges()], ["Brand new.", 1, false]);
  });

  beat("two new scripts saved over one slow write land in the order they were asked for", async (t) => {
    const { file, save } = await firstSaving(t, format4);
    const second = replacedInto(file.twin(), "Second.");
    await turns();
    const third = replacedInto(file.twin(), "Third.");
    await turns();
    assert.equal(file.commits.length, 0);
    file.releaseOp("close");
    await Promise.all([save, second]);
    assert.equal((await third).kind, "saved");
    await turns();
    assert.deepEqual(file.commits.map((commit) => JSON.parse(new TextDecoder().decode(commit.bytes)).rows[0].audioText), ["First. Standby.", "Second.", "Third."]);
    assert.equal(unsavedChanges(), false);
  });

  for (const left of [false, true]) beat("a file opened while the first save of " + (left ? "a script that was left" : "the script on screen") + " is closing it opens with the saved words", async (t) => {
    const { file, save } = await firstSaving(t, format4);
    if (left) assert.equal(startNewScript(), true);
    assert.equal(await openWaits(file), true);
    await save;
    await openedAsSaved(file, "First. Standby.");
  });

  beat("a file opened while a Save As is closing it opens with the saved words", async (t) => {
    await opened(t, format4);
    const copy = fileOf("copy.splitpage", "Copy", "Old.");
    typeAt(splitCell("r1"), 0, "Copied. ");
    copy.holdOp("close");
    window.showSaveFilePicker = async () => copy.handle;
    const save = requestSave({ kind: "saveAs" });
    await copy.arrivedAt("close");
    assert.equal(await openWaits(copy), true);
    assert.equal((await save).kind, "saved");
    await openedAsSaved(copy, "Copied. One.");
  });

  beat("a file whose first save starts closing while it is being read is read again", async (t) => {
    openSolo(t, source("Standby", "Standby."), { format4 });
    const file = fileOf("first.splitpage", "First", "Old.");
    t.after(() => {
      for (const op of ["write", "close"]) file.gates.releaseAll("file." + op);
      delete window.showSaveFilePicker;
    });
    typeAt(splitCell("r1"), 0, "First. ");
    file.holdOp("write");
    window.showSaveFilePicker = async () => file.handle;
    const save = requestSave({ kind: "save" });
    await file.arrivedAt("write");
    const stale = await file.handle.getFile(), read = stale.text.bind(stale);
    stale.text = async () => {
      const text = await read();
      file.holdOp("close");
      file.releaseOp("write");
      await file.arrivedAt("close");
      return text;
    };
    const opening = openDocument({ kind: "file", file: stale, handle: file.twin(), options: { silent: true } });
    await file.arrivedAt("close");
    await turns();
    file.releaseOp("close");
    assert.equal(await opening, true);
    await save;
    await openedAsSaved(file, "First. Standby.");
  });

  for (const how of ["fails", "is followed by more typing"]) beat("a first save that " + how + " keeps its script on screen instead of the file being opened", async (t) => {
    const { file, save } = await firstSaving(t, format4);
    const fails = how === "fails";
    if (fails) file.failNext("close", new Error("No space."));
    assert.equal(await openWaits(file, () => { if (!fails) typeAt(splitCell("r1"), 0, "More. "); }), false);
    await save;
    await turns();
    assert.deepEqual([textOf(), unsavedChanges()], [fails ? "First. Standby." : "More. First. Standby.", true]);
  });

  beat("a first save still being prepared gives way to a file opened from it whose own save runs on after New script", async (t) => {
    openSolo(t, source("Standby", "Standby."), { format4 });
    const file = fileOf("first.splitpage", "First", "Old.");
    t.after(() => {
      for (const op of ["write", "close"]) file.gates.releaseAll("file." + op);
      delete window.showSaveFilePicker;
    });
    typeAt(splitCell("r1"), 0, "First. ");
    file.holdOp("write");
    window.showSaveFilePicker = async () => file.handle;
    const first = requestSave({ kind: "save" });
    await file.arrivedAt("write");
    await open(file.twin());
    typeAt(splitCell("r1"), 0, "Second. ");
    file.holdOp("close");
    const second = requestSave({ kind: "save" });
    await file.arrivedAt("close");
    assert.equal(startNewScript(), true);
    file.releaseOp("write");
    assert.equal((await first).kind, "cancelled");
    file.releaseOp("close");
    await second;
    await turns();
    assert.deepEqual([written(file), file.commits.length], ["Second. Old.", 1]);
  });

  beat("the window asks before it closes while a save waits for another one", async (t) => {
    const { file, save } = await firstSaving(t, format4);
    const second = replacedInto(file.twin(), "Brand new.");
    await turns();
    const asks = () => !window.dispatchEvent(new window.Event("beforeunload", { cancelable: true }));
    assert.equal(asks(), true);
    file.holdOp("close");
    file.releaseOp("close");
    await save;
    await file.arrivedAt("close");
    assert.equal(asks(), true, "the second write is still running");
    file.releaseOp("close");
    await second;
    await turns();
    assert.equal(asks(), false);
  });

  for (const route of ["refused before it starts", "failing after the script was detached"]) beat("a join " + route + ", then an older version, leaves nothing to write over that version", async (t) => {
    t.after(() => { setAutoSaveEnabled(false); });
    const pilot = await opened(t, format4);
    const docId = currentDocument().docId;
    await keepSnapshot("Earlier").done;
    typeAt(splitCell("r1"), 0, "Saved. ");
    pilot.holdOp("close");
    const save = requestSave({ kind: "save" });
    await pilot.arrivedAt("close");
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "Typed later. ");
    const late = route.startsWith("failing");
    const joined = await (late ? failingEntry(async () => {}) : join("refused-" + format4, {}));
    assert.equal(joined.ok, false);
    assert.equal(currentHome().handle, pilot.handle);
    const earlier = (await historyOwner().listDocHistory(docId)).entries.find((entry) => entry.label === "Earlier");
    assert.equal(await restoreMergeSnapshot(earlier.id), "restored");
    setAutoSaveEnabled(false);
    pilot.releaseOp("close");
    await save;
    await turns();
    assert.deepEqual([pilot.commits.length, written(pilot), textOf()], [1, "Saved. One.", "One."]);
    assert.equal((await requestSave({ kind: "save" })).kind, "saved");
    assert.equal(written(pilot), "One.");
  });

  beat("words typed during a slow save reach the file when that save lands while a join is prepared", async (t) => {
    const state = await sharedState(t, format4);
    const { pilot, save } = await savingInPlace(t, format4);
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "Typed later. ");
    const joining = join("during-" + format4, { state });
    pilot.releaseOp("close");
    await save.then(() => { assert.equal(sharedSession(), false, "setup: the save landed before the join"); });
    assert.deepEqual(await joining, { ok: true });
    await turns();
    assert.equal(written(pilot), "Typed later. Saved. One.");
    assert.deepEqual(await window.__sharedTest.leave(), { ok: true });
    await turns();
    assert.equal(pilot.commits.length, 2);
  });

  for (const slow of [false, true]) beat("on the desktop, a join " + (slow ? "goes on when a slow save lands while the draft is stored" : "starts the armed autosave and still finds the stored draft current"), async (t) => {
    const drafts = [];
    let landing = null;
    useDesktopForTest({
      writeDraft: async (payload) => {
        drafts.push(payload.stateJson);
        await landing?.();
        return { ok: true, seq: payload.seq };
      },
      discardDraft: async () => ({ ok: true }),
      setDocumentState: () => {}, draftRestoreDone: () => {}, openFileDialog: async () => null, listRecents: async () => []
    });
    t.after(async () => {
      setAutoSaveEnabled(false);
      await flushDraftNow();
      restoreDesktop();
    });
    const { pilot, save } = slow ? await savingInPlace(t, format4) : { pilot: await opened(t, format4) };
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "Armed. ");
    if (slow) landing = async () => {
      landing = null;
      pilot.releaseOp("close");
      await save;
    };
    assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
    await turns();
    const words = slow ? "Armed. Saved. One." : "Armed. One.";
    assert.ok(drafts.some((draft) => draft.includes(words)), "setup: the draft was stored first");
    assert.equal(written(pilot), words);
    assert.deepEqual(await window.__sharedTest.leave(), { ok: true });
  });

  beat("an autosave started by a join that then fails leaves the script and its file in step", async (t) => {
    t.after(() => { setAutoSaveEnabled(false); });
    const pilot = await opened(t, format4);
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "Armed. ");
    const joined = await failingEntry(turns);
    setAutoSaveEnabled(false);
    assert.equal(joined.ok, false);
    assert.deepEqual([written(pilot), textOf(), currentHome().handle === pilot.handle], ["Armed. One.", "Armed. One.", true]);
    assert.equal((await requestSave({ kind: "save" })).kind, "saved", "the next Save finds its own bytes");
  });

  beat("a save that lands while a join is failing leaves the script and its file in step", async (t) => {
    t.after(() => { setAutoSaveEnabled(false); });
    const { pilot, save } = await savingInPlace(t, format4);
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "Typed later. ");
    let inSession = false;
    const joined = await failingEntry(async () => {
      inSession = sharedSession();
      pilot.releaseOp("close");
      await save;
    });
    setAutoSaveEnabled(false);
    assert.deepEqual([joined.ok, inSession], [false, true]);
    await save;
    await turns();
    assert.equal(currentHome().handle, pilot.handle);
    assert.equal(textOf(), "Typed later. Saved. One.");
    assert.equal((await requestSave({ kind: "save" })).kind, "saved", "the next Save finds its own bytes");
    assert.equal(written(pilot), "Typed later. Saved. One.");
  });

  for (const route of ["a join that fails", "restoring an older version"]) beat("a Save As over the script's own file that lands during " + route + " is not a change on disk", async (t) => {
    const pilot = await opened(t, format4);
    const docId = currentDocument().docId;
    await keepSnapshot("Earlier").done;
    typeAt(splitCell("r1"), 0, "Copied. ");
    pilot.holdOp("close");
    window.showSaveFilePicker = async () => pilot.twin();
    const save = requestSave({ kind: "saveAs" });
    await pilot.arrivedAt("close");
    const land = async () => {
      pilot.releaseOp("close");
      await save;
    };
    if (route === "a join that fails") assert.equal((await failingEntry(land)).ok, false);
    else {
      const earlier = (await historyOwner().listDocHistory(docId)).entries.find((entry) => entry.label === "Earlier");
      assert.equal(await restoreMergeSnapshot(earlier.id), "restored");
      await land();
    }
    await turns();
    assert.deepEqual([currentHome().handle === pilot.handle, written(pilot)], [true, "Copied. One."]);
    typeAt(splitCell("r1"), 0, "Next. ");
    assert.equal((await requestSave({ kind: "save" })).kind, "saved");
    assert.equal(written(pilot), textOf());
  });

  beat("a Save after restoring an older version waits for a Save As that is closing the same file, then writes over it", async (t) => {
    const pilot = await opened(t, format4);
    const docId = currentDocument().docId;
    await keepSnapshot("Earlier").done;
    typeAt(splitCell("r1"), 0, "Copied. ");
    pilot.holdOp("close");
    window.showSaveFilePicker = async () => pilot.twin();
    const first = requestSave({ kind: "saveAs" });
    await pilot.arrivedAt("close");
    const earlier = (await historyOwner().listDocHistory(docId)).entries.find((entry) => entry.label === "Earlier");
    assert.equal(await restoreMergeSnapshot(earlier.id), "restored");
    const second = requestSave({ kind: "save" });
    await turns();
    assert.equal(pilot.commits.length, 0, "it waits for the write that is closing");
    pilot.releaseOp("close");
    await first;
    assert.equal((await second).kind, "saved");
    await turns();
    assert.deepEqual([written(pilot), pilot.commits.length, unsavedChanges()], ["One.", 2, false]);
  });

  beat("a change someone else made after a Save As over the script's own file is still found after a failed join", async (t) => {
    const pilot = await opened(t, format4);
    typeAt(splitCell("r1"), 0, "Copied. ");
    pilot.holdOp("close");
    window.showSaveFilePicker = async () => pilot.twin();
    const save = requestSave({ kind: "saveAs" });
    await pilot.arrivedAt("close");
    assert.equal((await failingEntry(async () => { pilot.releaseOp("close"); await save; })).ok, false);
    const outside = await pilot.twin().createWritable();
    await outside.write(bytesOf("Pilot", "Changed outside."));
    await outside.close();
    typeAt(splitCell("r1"), 0, "Next. ");
    assert.equal((await requestSave({ kind: "save" })).kind, "refused");
    assert.equal(written(pilot), "Changed outside.");
    fileConflicts().close();
  });

  beat("the last words written during a join that fails replace the stamp of the save before them", async (t) => {
    t.after(() => { setAutoSaveEnabled(false); });
    const { pilot, save } = await savingInPlace(t, format4);
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "Typed later. ");
    const joined = await failingEntry(async () => {
      pilot.holdOp("close");
      pilot.releaseOp("close");
      await pilot.arrivedAt("close");
    });
    assert.deepEqual([joined.ok, pilot.commits.length], [false, 1], "setup: the second write is still closing");
    setAutoSaveEnabled(false);
    pilot.releaseOp("close");
    await save;
    await turns();
    assert.equal(written(pilot), "Typed later. Saved. One.");
    typeAt(splitCell("r1"), 0, "Next. ");
    assert.equal((await requestSave({ kind: "save" })).kind, "saved");
    assert.equal(written(pilot), "Next. Typed later. Saved. One.");
  });

  beat("autosave writes the words typed before a join that failed", async (t) => {
    t.after(() => { setAutoSaveEnabled(false); });
    const { pilot, save } = await savingInPlace(t, format4);
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "Typed later. ");
    assert.equal((await failingEntry(async () => {})).ok, false);
    pilot.releaseOp("close");
    await save;
    await turns();
    assert.deepEqual([written(pilot), unsavedChanges(), autoSavePolicy().pending()], ["Saved. One.", true, true]);
    autoSavePolicy().dueNow();
    await turns();
    assert.deepEqual([written(pilot), unsavedChanges()], ["Typed later. Saved. One.", false]);
  });

  for (const joins of [false, true]) beat("a restored draft is not written to its file by itself" + (joins ? " after a join that failed" : ""), async (t) => {
    t.after(() => { setAutoSaveEnabled(false); });
    const pilot = await opened(t, format4), onDisk = pilot.text();
    setAutoSaveEnabled(true);
    const recovered = JSON.parse(JSON.stringify(currentDocument()));
    recovered.rows[0].audioText = "Recovered.";
    documentTransitions().restore({ from: { document: recovered } });
    noteAbsorbedDirty("recovery");
    assert.deepEqual([textOf(), unsavedChanges(), autoSavePolicy().pending()], ["Recovered.", true, false], "setup: unsaved, and autosave is not armed");
    if (joins) assert.equal((await failingEntry(async () => {})).ok, false);
    await turns();
    assert.deepEqual([textOf(), unsavedChanges(), autoSavePolicy().pending()], ["Recovered.", true, false]);
    assert.deepEqual([pilot.text() === onDisk, pilot.commits.length], [true, 0]);
    typeAt(splitCell("r1"), 0, "Typed. ");
    assert.equal(autoSavePolicy().pending(), true, "the next edit arms it as before");
  });

  beat("words whose autosave timer had not run out are still due after a join that failed", async (t) => {
    t.after(() => { setAutoSaveEnabled(false); });
    const pilot = await opened(t, format4);
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "Typed. ");
    assert.equal(autoSavePolicy().pending(), true, "setup: autosave is armed");
    pilot.failNext("close", new Error("disk full"));
    assert.equal((await failingEntry(turns)).ok, false);
    assert.deepEqual([pilot.commits.length, unsavedChanges(), autoSavePolicy().pending()], [0, true, true], "the autosave the join started failed");
    autoSavePolicy().dueNow();
    await turns();
    assert.deepEqual([written(pilot), unsavedChanges()], ["Typed. One.", false]);
  });

  for (const when of ["during", "after"]) beat("words whose autosave was already writing and fails " + when + " a join that failed are " + (when === "during" ? "still due" : "unsaved, and the pause says so"), async (t) => {
    t.after(() => { resumeAutoSave(); setAutoSaveEnabled(false); });
    const pilot = await opened(t, format4);
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "Typed. ");
    pilot.holdOp("close");
    t.after(() => { pilot.gates.releaseAll("file.close"); });
    autoSavePolicy().dueNow();
    await pilot.arrivedAt("close");
    assert.equal(autoSavePolicy().pending(), false, "setup: the running autosave used up the timer");
    pilot.failNext("close", new Error("disk full"));
    assert.equal((await failingEntry(async () => { if (when === "during") { pilot.releaseOp("close"); await turns(); } })).ok, false);
    assert.equal(autoSavePolicy().pending(), true);
    if (when === "after") pilot.releaseOp("close");
    await turns();
    assert.deepEqual([pilot.commits.length, unsavedChanges()], [0, true]);
    if (when === "after") {
      assert.match(autoSavePolicy().halted(), /the last save failed \(disk full\)/);
      return;
    }
    assert.deepEqual([autoSavePolicy().halted(), autoSavePolicy().pending()], ["", true]);
    autoSavePolicy().dueNow();
    await turns();
    assert.deepEqual([written(pilot), unsavedChanges()], ["Typed. One.", false]);
  });

  for (const when of ["during", "after"]) for (const fails of [true, false]) beat("words whose autosave waits behind a running one that " + (fails ? "fails" : "lands") + " " + when + " a join that failed are not left without a timer or a pause", async (t) => {
    t.after(() => { resumeAutoSave(); setAutoSaveEnabled(false); });
    const pilot = await opened(t, format4);
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "First. ");
    pilot.holdOp("close");
    t.after(() => { pilot.gates.releaseAll("file.close"); });
    autoSavePolicy().dueNow();
    await pilot.arrivedAt("close");
    typeAt(splitCell("r1"), 0, "Later. ");
    autoSavePolicy().dueNow();
    await turns();
    assert.deepEqual([savesWaiting(), autoSavePolicy().pending()], [1, false], "setup: the second autosave waits and used up the timer");
    if (fails) pilot.failNext("close", new Error("disk full"));
    assert.equal((await failingEntry(async () => { if (when === "during") { pilot.releaseOp("close"); await turns(); } })).ok, false);
    if (when === "after") {
      assert.equal(autoSavePolicy().pending(), true, "the words still have their autosave");
      pilot.releaseOp("close");
    }
    await turns();
    assert.equal(textOf(), "Later. First. One.");
    if (when === "after" && fails) {
      assert.match(autoSavePolicy().halted(), /the last save failed \(disk full\)/);
      return;
    }
    assert.equal(autoSavePolicy().pending(), unsavedChanges(), "unsaved words have a timer");
    autoSavePolicy().dueNow();
    await turns();
    assert.deepEqual([written(pilot), unsavedChanges()], ["Later. First. One.", false]);
  });

  for (const joins of [false, true]) for (const queued of [false, true]) beat("a draft restored while an older autosave of the same file is writing" + (queued ? " and another waits" : "") + " is not written by itself" + (joins ? " after a join that failed" : ""), async (t) => {
    t.after(() => { setAutoSaveEnabled(false); });
    const pilot = await opened(t, format4);
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "Typed. ");
    pilot.holdOp("close");
    t.after(() => { pilot.gates.releaseAll("file.close"); });
    autoSavePolicy().dueNow();
    await pilot.arrivedAt("close");
    if (queued) {
      typeAt(splitCell("r1"), 0, "Later. ");
      autoSavePolicy().dueNow();
      await turns();
      assert.equal(savesWaiting(), 1, "setup: another autosave waits");
    }
    const recovered = JSON.parse(JSON.stringify(currentDocument()));
    recovered.rows[0].audioText = "Recovered.";
    documentTransitions().restore({ from: { document: recovered } });
    noteAbsorbedDirty("recovery");
    if (joins) assert.equal((await failingEntry(async () => {})).ok, false);
    assert.deepEqual([textOf(), autoSavePolicy().pending()], ["Recovered.", false]);
    pilot.releaseOp("close");
    await turns();
    assert.deepEqual([written(pilot), unsavedChanges(), autoSavePolicy().pending()], ["Typed. One.", true, false]);
  });

  beat("a paused autosave is still paused after a join that failed", async (t) => {
    t.after(() => { resumeAutoSave(); setAutoSaveEnabled(false); });
    const pilot = await opened(t, format4);
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "Typed. ");
    haltAutoSave("Paused.");
    assert.equal((await failingEntry(async () => {})).ok, false);
    await turns();
    assert.deepEqual([autoSavePolicy().halted(), autoSavePolicy().pending(), pilot.commits.length, unsavedChanges()], ["Paused.", false, 0, true]);
  });

  beat("a file changed by someone else keeps their words when a shared script is joined, and that is said", async (t) => {
    const state = await sharedState(t, format4);
    const pilot = await opened(t, format4);
    const docId = currentDocument().docId;
    const outside = await pilot.twin().createWritable();
    await outside.write(bytesOf("Pilot", "Changed outside.", docId));
    await outside.close();
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "Mine. ");
    document.getElementById("toast-host").textContent = "";
    assert.deepEqual(await join("outside-" + format4, { state }), { ok: true });
    await turns();
    assert.match(document.getElementById("toast-host").textContent, /not saved to pilot\.splitpage, because that file changed on disk/);
    assert.equal(written(pilot), "Changed outside.");
    assert.ok(await historyHolds(docId, "Mine. One."), "the words are in Version history");
    assert.deepEqual(await window.__sharedTest.leave(), { ok: true });
  });

  beat("a copy whose opening is dropped leaves nothing to write over an older version", async (t) => {
    const pilot = await opened(t, format4);
    const docId = currentDocument().docId;
    await keepSnapshot("Earlier").done;
    typeAt(splitCell("r1"), 0, "Saved. ");
    pilot.holdOp("close");
    const save = requestSave({ kind: "save" });
    await pilot.arrivedAt("close");
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "Typed later. ");
    const copy = createHeldFileHandle({ name: "copy.splitpage", text: pilot.text(), lastModified: 1000 });
    const read = copy.handle.getFile;
    let parsing = false;
    copy.handle.getFile = async () => {
      const file = await read(), text = file.text.bind(file);
      file.text = () => { parsing = true; return text(); };
      return file;
    };
    await localFilesOwner().resumeFromHandle(copy.handle, () => !parsing);
    await turns();
    assert.deepEqual([parsing, currentHome().handle === pilot.handle], [true, true], "setup: the copy was read and not opened");
    const earlier = (await historyOwner().listDocHistory(docId)).entries.find((entry) => entry.label === "Earlier");
    assert.equal(await restoreMergeSnapshot(earlier.id), "restored");
    setAutoSaveEnabled(false);
    pilot.releaseOp("close");
    await save;
    await turns();
    assert.deepEqual([written(pilot), pilot.commits.length, copy.commits.length], ["Saved. One.", 1, 0]);
  });
}
