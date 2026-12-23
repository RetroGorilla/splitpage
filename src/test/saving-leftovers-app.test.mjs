import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSolo, splitCell, textOf, typeAt } from "./_solo-format4.mjs";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { startNewScript } from "../bootstrap/wiring/file-menu-controls.ts";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { currentHome } from "../bootstrap/wiring/location-owner.ts";
import { requestSave, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { restoreMergeSnapshot } from "../bootstrap/wiring/session-merge.ts";
import { currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { keepSnapshot, openDocument } from "../bootstrap/wiring/transition-owners.ts";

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
      ctrlS();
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
}
