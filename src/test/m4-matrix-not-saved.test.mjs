import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSolo, splitCell, textOf, typeAt } from "./_solo-format4.mjs";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { startNewScript } from "../bootstrap/wiring/file-menu-controls.ts";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { currentHome, documentLocation } from "../bootstrap/wiring/location-owner.ts";
import { mountNotSavedCopiesFeature, stopNotSavedCopiesFeature } from "../bootstrap/wiring/not-saved-copies.ts";
import { documentEntry } from "../bootstrap/wiring/ports/document-entry.ts";
import { requestSave, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument, projectedSession } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { keepSnapshot, openDocument } from "../bootstrap/wiring/transition-owners.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const RECORD = "splitpage-not-saved-copy:";
const OPEN = "Open as a new script";
const KEPT = "Not saved to picked.splitpage";
const BEFORE = "Before opening the script not saved to picked.splitpage";

let ids = 0;
const freshId = () => "d" + (++ids).toString(16).padStart(32, "0");

const source = (title, text, docId) => ({
  schema: 5, title, docId,
  rows: [{ id: "r1", visualText: "Wide", audioText: text, status: "todo" }, { id: "r2", visualText: "Close", audioText: "Two.", status: "todo" }]
});

function fileOf(name, title, text) {
  const doc = migrateRows(source(title, text, freshId()));
  return createHeldFileHandle({ name, text: buildSplitpageFile(exportDocumentOf(doc)), lastModified: 1000 });
}

async function turns(count = 40) {
  for (let turn = 0; turn < count; turn++) await new Promise((resolve) => { setImmediate(resolve); });
  await window.__historyTest.idle();
  for (let turn = 0; turn < count; turn++) await new Promise((resolve) => { setImmediate(resolve); });
}

const toasts = () => [...document.querySelectorAll("#toast-host .toast:not(.is-leaving)")];
const said = (pattern) => toasts().some((toast) => pattern.test(toast.textContent));
const offers = () => toasts().filter((toast) => button(toast, OPEN));
const button = (toast, label) => [...toast.querySelectorAll(".toast-action")].find((each) => each.textContent === label);
const records = () => Object.keys(localStorage).filter((key) => key.startsWith(RECORD));

async function press(label) {
  const [offer] = offers();
  assert.ok(offer, "the notice is there");
  button(offer, label).click();
  await turns();
}

async function dismiss() {
  offers()[0].querySelector(".toast-dismiss").click();
  await turns();
}

async function startAgain() {
  stopNotSavedCopiesFeature();
  document.getElementById("toast-host").textContent = "";
  mountNotSavedCopiesFeature();
  await turns();
}

async function versions(docId) {
  await window.__historyTest.idle();
  return (await historyOwner().listDocHistory(docId)).entries;
}

async function versionText(docId, label) {
  const entry = (await versions(docId)).find((each) => each.label === label);
  if (!entry) return null;
  return JSON.parse((await historyOwner().getHistorySnapshot({ docId, id: entry.id })).stateJson);
}

function begin(t, format4, title = "Untitled Script", visual = {}) {
  const docId = freshId();
  for (const key of records()) localStorage.removeItem(key);
  document.getElementById("toast-host").textContent = "";
  const raw = source(title, "Refused.", docId);
  if (visual.text) raw.rows[0].visualText = visual.text;
  if (visual.shots) raw.brollShots = visual.shots;
  openSolo(t, raw, { format4 });
  documentLocation().markWrittenOut(false);
  t.after(() => { delete window.showSaveFilePicker; });
  assert.equal(projectedSession(), format4);
  typeAt(splitCell("r1"), 0, "Typed. ");
  return docId;
}

async function refuse(kind = "save") {
  const picked = fileOf("picked.splitpage", "Existing file", "On disk.");
  const reopened = picked.twin();
  window.showSaveFilePicker = async () => picked.handle;
  picked.holdOp("createWritable");
  const saving = requestSave({ kind });
  await picked.arrivedAt("createWritable");
  try {
    await openDocument({ kind: "file", file: await reopened.getFile(), handle: reopened, options: { silent: true } });
    assert.equal(currentHome().handle, reopened, "setup: the picked file is open again");
  } finally {
    picked.gates.releaseAll("file.createWritable");
  }
  const outcome = await saving;
  await turns();
  assert.deepEqual(outcome, { kind: "cancelled" }, "setup: the old write never commits");
  return picked;
}

for (const format4 of [false, true]) {
  const engine = format4 ? "Format 4: " : "legacy: ";
  const beat = (name, run) => { test(engine + name, { timeout: 20000 }, run); };

  beat("a refused first Save is offered, opens as an unsaved script with its own title, and is then forgotten", async (t) => {
    const refused = begin(t, format4);
    await refuse();
    const open = currentDocument().docId;
    assert.equal((await versionText(refused, KEPT)).rows[0].audioText, "Typed. Refused.");
    assert.equal(records().length, 1);
    assert.ok(said(/The previous script was not saved to picked\.splitpage because that file is open now\. Its text is kept as a script of its own\./));

    await press(OPEN);
    assert.equal(textOf(), "Typed. Refused.");
    assert.equal(currentDocument().title, "Untitled Script", "the copy is not titled after the file it was not saved to");
    assert.ok(![open, refused].includes(currentDocument().docId), "it is a script of its own");
    assert.deepEqual([currentHome().kind, unsavedChanges(), projectedSession()], ["none", true, format4]);
    assert.ok(said(/is open here as an unsaved copy/));
    assert.equal(await versionText(open, KEPT), null, "the open file's history never gets the other script's text");
    assert.equal(records().length, 0);
    await startAgain();
    assert.equal(offers().length, 0, "an opened text is not offered again");
  });

  beat("a dismissed notice stays away until the next start, and still opens the text then", async (t) => {
    const visual = "B-roll: drone";
    const id = begin(t, format4, "Untitled Script", { text: visual,
      shots: [{ id: "bs1", name: "drone", origin: "script", notes: "Dawn", status: "shot" }] });
    await refuse();
    assert.equal((await versionText(id, KEPT)).rows[0].visualText, visual);
    await dismiss();
    assert.deepEqual([offers().length, records().length], [0, 1]);
    startNewScript();
    await turns();
    assert.equal(offers().length, 0, "another script does not bring it back");

    await startAgain();
    assert.equal(offers().length, 1);
    assert.ok(said(/“Typed\. Refused\.” was not saved to picked\.splitpage and is still kept as a script of its own\./));
    await press(OPEN);
    assert.equal(textOf(), "Typed. Refused.");
    assert.equal(textOf("r1", "visualText"), visual);
    assert.equal(currentDocument().title, "Untitled Script");
    assert.equal(records().length, 0);
    typeAt(splitCell("r1", "visualText"), visual.length, " at dawn");
    settleBeforeCapture();
    assert.match(textOf("r1", "visualText"), /data-broll-id="bs1"/);
    assert.deepEqual(currentDocument().brollShots.map(({ id, notes, status }) => [id, notes, status]), [["bs1", "Dawn", "shot"]]);
  });

  beat("Discard forgets the offer and leaves the version stored", async (t) => {
    const refused = begin(t, format4);
    await refuse();
    const open = currentDocument().docId;
    await press("Discard");
    assert.deepEqual([offers().length, records().length, currentDocument().docId], [0, 0, open]);
    assert.equal((await versionText(refused, KEPT)).rows[0].audioText, "Typed. Refused.");
    await startAgain();
    assert.equal(offers().length, 0);
  });

  beat("opening the kept text keeps an untitled open script, with what was just typed, under the copy's own id", async (t) => {
    begin(t, format4);
    await refuse();
    assert.equal(startNewScript(), true, "setup: an untitled script replaces the file");
    const untitled = currentDocument().docId;
    const row = currentDocument().rows[0].id;
    typeAt(splitCell(row), 0, "Typed in the open script.");
    await press(OPEN);
    const copy = currentDocument().docId;
    assert.notEqual(copy, untitled);
    assert.equal(textOf(), "Typed. Refused.");
    assert.equal((await versionText(untitled, BEFORE)).rows[0].audioText, "Typed in the open script.");
    assert.equal((await versionText(copy, BEFORE))?.rows[0].audioText, "Typed in the open script.", "it can be reached from the script that replaced it");
    assert.ok(said(/The script before is in Version history\./));
  });

  beat("an open that is refused or fails offers the text again", async (t) => {
    begin(t, format4);
    await refuse();
    const open = currentDocument().docId;
    const failure = new Error("the document could not be opened");
    const logged = t.mock.method(console, "error", () => {});
    const entry = t.mock.method(documentEntry, "before", () => ({ refused: "shared-session" }));
    for (const answer of [null, () => { throw failure; }]) {
      if (answer) entry.mock.mockImplementation(answer);
      await press(OPEN);
      assert.equal(currentDocument().docId, open, "nothing opens");
      assert.deepEqual([offers().length, records().length], [1, 1], "the text is offered again");
    }
    assert.deepEqual(logged.mock.calls.map((call) => call.arguments[0]), [failure]);
    assert.ok(said(/Could not open the script that was not saved to picked\.splitpage\./));
    entry.mock.restore();
    await press(OPEN);
    assert.equal(textOf(), "Typed. Refused.");
    assert.equal(records().length, 0);
  });

  beat("a refused Save As of a downloaded script keeps the text under the id its earlier versions have", async (t) => {
    const refused = begin(t, format4, "Pilot");
    const earlier = keepSnapshot("An earlier version");
    assert.ok(earlier);
    documentLocation().markWrittenOut(true);
    await refuse("saveAs");
    assert.deepEqual((await versions(refused)).map((entry) => entry.label).filter((label) => [KEPT, "An earlier version"].includes(label)).sort(), ["An earlier version", KEPT]);
    await press(OPEN);
    assert.ok((await versions(currentDocument().docId)).some((entry) => entry.label === "An earlier version"), "the opened copy brings the earlier versions along");
  });

  beat("a text opened in another window is not opened twice", async (t) => {
    begin(t, format4);
    await refuse();
    const open = currentDocument().docId;
    const [key] = records();
    localStorage.removeItem(key);
    await press(OPEN);
    assert.equal(currentDocument().docId, open, "nothing opens");
    assert.ok(said(/was already opened or discarded in another window/));

    begin(t, format4);
    await refuse();
    const [next] = records();
    localStorage.removeItem(next);
    window.dispatchEvent(new window.StorageEvent("storage", { key: next, newValue: null }));
    assert.equal(offers().length, 0, "the other window's choice takes the offer down");
  });

  beat("a version pruned since is reported once and forgotten", async (t) => {
    begin(t, format4);
    await refuse();
    await dismiss();
    const [key] = records();
    const record = JSON.parse(localStorage.getItem(key));
    localStorage.removeItem(key);
    localStorage.setItem(RECORD + record.docId + "/spruned1", JSON.stringify({ ...record, versionId: "spruned1" }));
    await startAgain();
    assert.ok(said(/is no longer in Version history, so it cannot be opened/));
    assert.deepEqual([offers().length, records().length], [0, 0]);
    await startAgain();
    assert.equal(toasts().length, 0, "it is said once");
  });
}
