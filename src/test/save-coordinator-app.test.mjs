import "./_legacy-solo.mjs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHeldFileHandle, mockClock } from "./_m4-matrix.mjs";
import { mergeBase, holdMergeBase, currentDocument } from "../bootstrap/wiring/session-owner.ts";

await bootApp();

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { noteSessionEdit } = await import("../bootstrap/wiring/session-owner.ts");
const { confirmSavedNow, saveDoc, setAutoSaveEnabled } = await import("../bootstrap/wiring/save-owners.ts");
const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
const flushEdits = () => undoOwner().flush();
const { obsoleteSaveText } = await import("../application/save/file-saving.ts");
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const homeModule = await import("../bootstrap/wiring/location-owner.ts");
const saves = await import("../bootstrap/wiring/save-owners.ts");
const { loadTestDocument } = await import("./_document.mjs");
const { keepSnapshot, openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { restoreSnapshotFromCard } = await import("../bootstrap/wiring/history-panel.ts");
const { cloneState } = await import("../core/document/clone.ts");

after(closeApp);

async function turns() {
  for (let turn = 0; turn < 30; turn++) await new Promise((resolve) => { setImmediate(resolve); });
}

const ID = (letter) => "d" + letter.repeat(32);

function script(title, docId) {
  return migrateRows({
    schema: 5, title: title, docId: docId,
    rows: [{ id: "r1", visualText: "Wide", audioText: "One.", status: "todo" }]
  });
}

function heldFile(doc, name) {
  return createHeldFileHandle({ name: name, text: buildSplitpageFile(exportDocumentOf(doc)), lastModified: 1000 });
}

async function openFrom(target) {
  loadTestDocument(script("Placeholder", ID("0")));
  flushEdits();
  holdMergeBase(cloneState(currentDocument()));
  confirmSavedNow();
  await openDocument({ kind: "file", file: await target.handle.getFile(), handle: target.handle, options: { skipSnapshot: true, silent: true } });
}

function edit(text) {
  currentDocument().rows[0].audioText = text;
  noteSessionEdit();
}

function warnings() {
  return Array.from(document.querySelectorAll("#toast-host .toast.warn")).map((el) => el.textContent);
}

function buttons() {
  return ["btn-save"].map((id) => {
    const btn = document.getElementById(id);
    return { text: btn.textContent, disabled: btn.disabled, actionable: btn.dataset.actionable === "true" };
  });
}

function beat(run) {
  return async (t) => {
    mockClock(t);
    setAutoSaveEnabled(false);
    try {
      await run(t);
    } finally {
      homeModule.setHome("none");
      confirmSavedNow();
    }
  };
}

test("D10: reopening a file while it is being saved waits for the save, so no late save is reported", beat(async () => {
  const target = heldFile(script("Reopened", ID("a")), "reopened.splitpage");
  await openFrom(target);
  edit("Typed before the save.");
  target.holdOp("close");
  const saving = saveDoc();
  await target.arrivedAt("close");
  const before = warnings().length;
  let opened = false;
  const reopening = openDocument({ kind: "file", file: await target.handle.getFile(), handle: target.handle, options: { skipSnapshot: true, silent: true } })
    .then(() => { opened = true; });
  try {
    await turns();
    assert.equal(opened, false, "the reopen waits for the save");
  } finally {
    target.releaseOp("close");
  }
  await saving;
  await reopening;
  assert.equal(currentDocument().rows[0].audioText, "Typed before the save.", "it opened what the save wrote");
  assert.deepEqual(warnings().slice(before), []);
}));

test("D10: a file save that lands after its script was replaced in the same file is reported once with the agreed wording", beat(async () => {
  const target = heldFile(script("Reopened", ID("f")), "restored.splitpage");
  await openFrom(target);
  const ticket = keepSnapshot("A point to go back to", cloneState(currentDocument()));
  await ticket.done;
  edit("Typed before the save.");
  target.holdOp("close");
  const saving = saveDoc();
  await target.arrivedAt("close");
  const card = document.createElement("button");
  card.setAttribute("data-id", ticket.id);
  let before;
  try {
    assert.equal(await restoreSnapshotFromCard(card), "restored", "setup: an earlier version replaced the script while it was being saved");
    before = warnings().length;
  } finally {
    target.releaseOp("close");
  }
  await saving;
  assert.deepEqual(warnings().slice(before), [obsoleteSaveText("Reopened")]);
}));

test("D10: a file save that lands after another file's document was opened says nothing", beat(async () => {
  const target = heldFile(script("Left", ID("b")), "left.splitpage");
  await openFrom(target);
  edit("Typed before the save.");
  target.holdOp("close");
  const saving = saveDoc();
  await target.arrivedAt("close");
  const other = heldFile(script("Other", ID("c")), "other.splitpage");
  await openDocument({ kind: "file", file: await other.handle.getFile(), handle: other.handle, options: { skipSnapshot: true, silent: true } });
  const before = warnings().length;
  target.releaseOp("close");
  await saving;
  assert.deepEqual(warnings().slice(before), []);
}));

test("INV-20: while a save waits behind another, both Save buttons stay busy until the last one finishes, then read saved", beat(async () => {
  const target = heldFile(script("Busy", ID("d")), "busy.splitpage");
  await openFrom(target);
  edit("First.");
  target.holdOp("write");
  const first = saveDoc();
  await target.arrivedAt("write");
  edit("Second.");
  const second = saveDoc({ force: true });
  assert.equal(saves.savesWaiting(), 1, "the second save waits its turn");
  assert.deepEqual(buttons(), [{ text: "Saving…", disabled: true, actionable: false }]);
  target.gates.releaseAll("file.write");
  await first;
  assert.equal(saves.saveRunning(), true, "the waiting save started as the first finished");
  await second;
  assert.equal(saves.unsavedChanges(), false);
  assert.deepEqual(buttons(), [{ text: "Autosave off", disabled: false, actionable: true }]);
  assert.ok(target.text().includes("Second."), "the file ends with the later save");
}));

test("confirmSavedNow confirms the open destination at the current generation, and an edit puts it behind again", beat(async () => {
  const target = heldFile(script("Generations", ID("e")), "generations.splitpage");
  await openFrom(target);
  assert.equal(saves.unsavedFor(), false);
  edit("Typed.");
  assert.equal(saves.unsavedChanges(), true, "the edit is unsaved on the coordinator");
  assert.equal(saves.unsavedFor(), true);
  await saveDoc();
  assert.equal(saves.confirmedGeneration(), saves.saveChanges());
  assert.equal(saves.unsavedFor(), false);
  assert.equal(saves.confirmedSave().baseline, mergeBase(), "mergeBase() is the destination's confirmed baseline");
}));
