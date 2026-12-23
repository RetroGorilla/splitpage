import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSolo, splitCell, typeAt } from "./_solo-format4.mjs";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { startNewScript } from "../bootstrap/wiring/file-menu-controls.ts";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { currentHome } from "../bootstrap/wiring/location-owner.ts";
import { requestSave, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { openDocument } from "../bootstrap/wiring/transition-owners.ts";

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
const firstRow = () => currentDocument().rows[0].id;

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
}
