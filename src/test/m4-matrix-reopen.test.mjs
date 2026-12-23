import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createGates, createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSolo, splitCell, textOf, typeAt } from "./_solo-format4.mjs";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { documentIdentityOwner } from "../bootstrap/wiring/document-identity.ts";
import { startNewScript } from "../bootstrap/wiring/file-menu-controls.ts";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { localFilesOwner } from "../bootstrap/wiring/local-files.ts";
import { amendHome, currentHome } from "../bootstrap/wiring/location-owner.ts";
import { autoSavePolicy, fileConflicts, requestSave, resumeAutoSave, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument, liveSession, projectedSession } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { documentOpenings, openDocument } from "../bootstrap/wiring/transition-owners.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const SAVED = "Saved. One.";
const CHANGED = /pilot\.splitpage was not opened again — the script on screen changed while it was being saved\./;
const FAILED = /pilot\.splitpage was not opened again — saving it failed, so the script on screen stays as it is\./;
const NOT_SAVED = /The previous script was not saved to pilot\.splitpage, because that file changed on disk\./;
const LATE = /pilot\.splitpage is still being saved, so it was not opened again\. Try again in a moment\./;

let ids = 0;
const freshId = () => "d" + (++ids).toString(16).padStart(32, "0");
const source = (title, text, docId = freshId()) => ({
  schema: 5, title, docId,
  rows: [{ id: "r1", visualText: "Wide", audioText: text, status: "todo" }, { id: "r2", visualText: "Close", audioText: "Two.", status: "todo" }]
});
const fileOf = (name, title, text) => createHeldFileHandle({
  name, text: buildSplitpageFile(exportDocumentOf(migrateRows(source(title, text)))), lastModified: 1000
});

async function turns(count = 30) {
  for (let turn = 0; turn < count; turn++) await new Promise((resolve) => { setImmediate(resolve); });
}

const said = (pattern) => [...document.querySelectorAll("#toast-host .toast:not(.is-leaving)")].some((toast) => pattern.test(toast.textContent));
const open = async (handle) => openDocument({ kind: "file", file: await handle.getFile(), handle, options: { silent: true } });

async function saving(t, format4) {
  openSolo(t, source("Standby", "Standby."), { format4 });
  const pilot = fileOf("pilot.splitpage", "Pilot", "One.");
  await open(pilot.handle);
  assert.deepEqual([currentHome().handle === pilot.handle, projectedSession()], [true, format4]);
  document.getElementById("toast-host").textContent = "";
  typeAt(splitCell("r1"), 0, "Saved. ");
  pilot.holdOp("close");
  const save = requestSave({ kind: "save" });
  await pilot.arrivedAt("close");
  t.after(() => { pilot.gates.releaseAll("file.close"); delete window.showOpenFilePicker; });
  return { pilot, save, docId: currentDocument().docId, epoch: liveSession().epoch() };
}

async function changedOutside(t, format4) {
  openSolo(t, source("Standby", "Standby."), { format4 });
  document.getElementById("toast-host").textContent = "";
  const pilot = fileOf("pilot.splitpage", "Pilot", "One.");
  await open(pilot.handle);
  typeAt(splitCell("r1"), 0, "Typed. ");
  const outside = await pilot.twin().createWritable();
  await outside.write(pilot.text().replace("One.", "Changed outside."));
  await outside.close();
  t.after(() => { fileConflicts().close(); });
  return { pilot, dialog: document.getElementById("file-conflict-modal") };
}

async function landed(pilot, save, reopening) {
  pilot.releaseOp("close");
  const outcome = await save;
  await reopening;
  await turns();
  return outcome;
}

for (const format4 of [false, true]) {
  const beat = (name, run) => { test((format4 ? "Format 4: " : "legacy: ") + name, { timeout: 20000 }, run); };

  beat("a late autosave failure names the previous file and leaves the new file autosaving", async (t) => {
    openSolo(t, source("Standby", "Standby."), { format4 });
    const pilot = fileOf("pilot.splitpage", "Pilot", "One.");
    await open(pilot.handle);
    setAutoSaveEnabled(true);
    typeAt(splitCell(), 0, "Typed. ");
    pilot.holdOp("close");
    const save = requestSave({ kind: "autosave" });
    await pilot.arrivedAt("close");
    pilot.failNext("close", new Error("Not enough space."));
    const other = fileOf("other.splitpage", "Other", "Two.");
    await open(other.handle);
    typeAt(splitCell(), 0, "More. ");
    assert.equal((await landed(pilot, save)).kind, "failed");
    assert.equal(autoSavePolicy().halted(), "");
    assert.ok(said(/previous script.*pilot\.splitpage.*Not enough space\.(?!\.)/i));
    autoSavePolicy().dueNow();
    await turns();
    assert.equal(JSON.parse(other.text()).rows[0].audioText, "More. Two.");
  });

  beat("beforeunload warns until the previous file finishes writing", async (t) => {
    const { pilot, save } = await saving(t, format4);
    const asks = () => !window.dispatchEvent(new window.Event("beforeunload", { cancelable: true }));
    startNewScript();
    assert.equal(unsavedChanges(), false);
    assert.ok(asks());
    await landed(pilot, save);
    assert.equal(asks(), false);
  });

  for (const replace of [false, true]) beat("Ctrl+S during a write saves later words" + (replace ? " even across New script" : ""), async (t) => {
    const { pilot, save } = await saving(t, format4);
    typeAt(splitCell(), 0, "Later. ");
    document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true, bubbles: true, cancelable: true }));
    if (replace) {
      startNewScript();
      typeAt(splitCell(currentDocument().rows[0].id), 0, "New words.");
      settleBeforeCapture();
      assert.equal(unsavedChanges(), true, "setup: the new words are unsaved");
    }
    await landed(pilot, save);
    assert.equal(JSON.parse(pilot.text()).rows[0].audioText, "Later. " + SAVED);
    assert.equal(unsavedChanges(), replace);
    if (replace) assert.equal(textOf(currentDocument().rows[0].id), "New words.");
  });

  beat("File > Open flushes a due autosave to the file being left only", async (t) => {
    openSolo(t, source("Standby", "Standby."), { format4 });
    const pilot = fileOf("pilot.splitpage", "Pilot", "One.");
    await open(pilot.handle);
    setAutoSaveEnabled(true);
    typeAt(splitCell(), 0, "Last. ");
    const next = fileOf("next.splitpage", "Next", "Two.");
    await open(next.handle);
    await turns();
    assert.equal(JSON.parse(pilot.text()).rows[0].audioText, "Last. One.");
    assert.deepEqual([pilot.commits.length, next.commits.length, textOf(), unsavedChanges()], [1, 0, "Two.", false]);
  });

  for (const changed of [false, true]) beat("New script during a write flushes the pending autosave" + (changed ? " unless another writer changed the file" : ""), async (t) => {
    const { pilot, save } = await saving(t, format4);
    setAutoSaveEnabled(true);
    typeAt(splitCell(), 0, "Last. ");
    if (changed) {
      const write = pilot.handle.createWritable;
      pilot.handle.createWritable = async () => {
        const stream = await write();
        return { ...stream, write: async body => {
          await stream.write(body);
          pilot.overwriteKeepingStamp("Changed by someone else.");
        } };
      };
    }
    startNewScript();
    const outcome = await landed(pilot, save);
    if (changed) {
      assert.equal(outcome.kind, "refused");
      assert.equal(pilot.text(), "Changed by someone else.");
      assert.ok(said(/last changes to pilot\.splitpage were not saved/));
      await window.__historyTest.idle();
      await turns();
      assert.ok(said(/not saved to pilot\.splitpage.*Open as a new script/));
    } else {
      assert.equal(outcome.kind, "obsolete");
      assert.equal(JSON.parse(pilot.text()).rows[0].audioText, "Last. " + SAVED);
      assert.equal(pilot.commits.length, 2);
    }
    assert.deepEqual([currentDocument().title, currentHome().kind, unsavedChanges()], ["Untitled Script", "none", false]);
  });

  for (const merge of [true, false]) for (const save of [true, false]) {
    beat((merge ? "merge" : "copy") + " advice ends on " + (save ? "save" : "replacement"), async (t) => {
      const advice = merge ? /Nothing has been saved yet/ : /This file is a copy of/;
      if (merge) {
        await changedOutside(t, format4);
        await requestSave({ kind: "save" });
        await turns();
        document.getElementById("file-conflict-merge").click();
        await turns();
        document.getElementById("merge-review-confirm").click();
        await turns();
      } else {
        openSolo(t, source("Standby", "Standby."), { format4 });
        await open(fileOf("copy.splitpage", "Copy", "One.").handle);
        document.getElementById("toast-host").textContent = "";
        assert.ok(documentIdentityOwner().reassignDocId(freshId(), { fromId: currentDocument().docId, otherTitle: "Original" }));
      }
      assert.ok(said(advice), "setup: the advice is visible");
      if (save) {
        const handle = currentHome().handle;
        const writable = handle.createWritable;
        handle.createWritable = async () => { throw new Error("No space."); };
        assert.equal((await requestSave({ kind: "save" })).kind, "failed");
        assert.ok(said(advice), "failed writes leave the advice visible");
        handle.createWritable = writable;
        assert.equal((await requestSave({ kind: "save" })).kind, "saved");
      } else startNewScript();
      assert.equal(said(advice), false);
    });
  }

  beat("a reopen that waited opens what the save wrote when nothing was typed meanwhile", async (t) => {
    const { pilot, save, epoch } = await saving(t, format4);
    const reopening = open(pilot.twin());
    await turns();
    assert.equal(liveSession().epoch(), epoch, "it waits");
    assert.deepEqual(await landed(pilot, save, reopening), { kind: "saved", acknowledged: true });
    assert.notEqual(liveSession().epoch(), epoch, "the file is open again");
    assert.deepEqual([textOf(), unsavedChanges(), said(CHANGED)], [SAVED, false, false]);
  });

  for (const [route, reopen] of [
    ["", (pilot) => open(pilot.twin())],
    [" from File > Open", (pilot) => { window.showOpenFilePicker = async () => [pilot.twin()]; return localFilesOwner().openLocalFile(); }]
  ]) beat("the same file opened three times" + route + " while its save runs opens once, without a word about the others", async (t) => {
    const { pilot, save, epoch } = await saving(t, format4);
    const reopenings = [reopen(pilot), reopen(pilot), reopen(pilot)];
    await turns();
    assert.equal(liveSession().epoch(), epoch, "setup: they wait");
    assert.deepEqual(await landed(pilot, save, Promise.all(reopenings)), { kind: "saved", acknowledged: true });
    assert.equal(liveSession().epoch(), epoch + 1, "the file is open again");
    assert.deepEqual([textOf(), unsavedChanges(), said(/was not opened again/)], [SAVED, false, false]);
  });

  beat("a file opened twice while its save runs is not opened over another script, and that is said", async (t) => {
    const { pilot, save } = await saving(t, format4);
    const reopenings = [open(pilot.twin()), open(pilot.twin())];
    await turns();
    await open(fileOf("other.splitpage", "Other", "Elsewhere.").handle);
    await landed(pilot, save, Promise.all(reopenings));
    assert.deepEqual([currentDocument().title, said(CHANGED)], ["Other", true]);
  });

  for (const picker of [false, true]) {
    beat("another script opened meanwhile and typed in stays on screen" + (picker ? ", both opened from File > Open" : ""), async (t) => {
      const { pilot, save } = await saving(t, format4);
      const other = fileOf("other.splitpage", "Other", "Elsewhere.");
      const picks = [pilot.twin(), other.handle];
      window.showOpenFilePicker = async () => [picks.shift()];
      const pick = picker ? () => localFilesOwner().openLocalFile() : () => open(picks.shift());
      const reopening = pick();
      await turns();
      await pick();
      assert.equal(currentDocument().title, "Other", "setup: the other script opened at once");
      typeAt(splitCell("r1"), 0, "Typed. ");
      assert.equal((await landed(pilot, save, reopening)).kind, "obsolete");
      assert.deepEqual([currentDocument().title, textOf(), unsavedChanges()], ["Other", "Typed. Elsewhere.", true]);
      assert.equal(currentHome().handle, other.handle);
      assert.ok(said(CHANGED));
      assert.equal(JSON.parse(pilot.text()).rows[0].audioText, SAVED);
    });
  }

  beat("a new script started meanwhile and typed in stays on screen", async (t) => {
    const { pilot, save } = await saving(t, format4);
    const reopening = open(pilot.twin());
    await turns();
    assert.equal(startNewScript(), true);
    const row = currentDocument().rows[0].id;
    typeAt(splitCell(row), 0, "Typed in the new script.");
    await landed(pilot, save, reopening);
    settleBeforeCapture();
    assert.deepEqual([textOf(row), unsavedChanges(), currentHome().kind], ["Typed in the new script.", true, "none"]);
    assert.ok(said(CHANGED));
  });

  for (const banner of [false, true]) {
    beat("typing on in the same script meanwhile keeps that text" + (banner ? ", also after Continue on the resume banner" : ""), async (t) => {
      const { pilot, save, docId } = await saving(t, format4);
      const reopening = banner ? localFilesOwner().resumeFromHandle(pilot.twin()) : open(pilot.twin());
      await turns();
      typeAt(splitCell("r1"), 0, "Typed on. ");
      assert.deepEqual(await landed(pilot, save, reopening), { kind: "saved", acknowledged: true });
      assert.deepEqual([textOf(), unsavedChanges(), currentDocument().docId], ["Typed on. " + SAVED, true, docId]);
      assert.equal(currentHome().handle, pilot.handle, "the script keeps its file");
      assert.ok(said(CHANGED));
      assert.deepEqual(await requestSave({ kind: "save" }), { kind: "saved", acknowledged: true }, "and saves to it without a conflict");
      assert.equal(JSON.parse(pilot.text()).rows[0].audioText, "Typed on. " + SAVED);
    });
  }

  beat("Continue on the resume banner decides about an undo point after the wait", async (t) => {
    const { pilot, save, docId } = await saving(t, format4);
    const reopening = localFilesOwner().resumeFromHandle(pilot.twin());
    await landed(pilot, save, reopening);
    assert.deepEqual([textOf(), unsavedChanges()], [SAVED, false]);
    await window.__historyTest.idle();
    const labels = (await historyOwner().listDocHistory(docId)).entries.map((entry) => entry.label);
    assert.equal(labels.filter((label) => label === "Before opening pilot.splitpage").length, 0, "the save landed, so there was nothing left to keep");
  });

  beat("a save that takes too long lets the reopen go, and nothing opens when it finishes later", async (t) => {
    const { pilot, save, epoch } = await saving(t, format4);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const reopening = open(pilot.twin());
    await turns();
    const bar = () => document.querySelector(".busy-bar.is-on .busy-bar-label")?.textContent;
    t.mock.timers.tick(200);
    assert.equal(bar(), undefined, "a short wait shows nothing");
    t.mock.timers.tick(100);
    assert.equal(bar(), "Waiting for the save to finish…");
    t.mock.timers.tick(14000);
    await turns();
    assert.equal(documentOpenings.openingPending(), true);
    t.mock.timers.tick(1000);
    await reopening;
    assert.deepEqual([bar(), documentOpenings.openingPending(), said(LATE)], [undefined, false, true]);
    assert.deepEqual([liveSession().epoch(), textOf()], [epoch, SAVED]);
    pilot.releaseOp("close");
    assert.deepEqual(await save, { kind: "saved", acknowledged: true });
    await turns();
    assert.deepEqual([liveSession().epoch(), textOf(), unsavedChanges()], [epoch, SAVED, false], "the finished save opens nothing");
    t.mock.timers.reset();
  });

  beat("a file that cannot be read again after the wait is reported, and the script stays", async (t) => {
    const { pilot, save, epoch } = await saving(t, format4);
    const twin = pilot.twin();
    const file = await twin.getFile();
    twin.getFile = async () => { throw new DOMException("The file could not be read.", "NotReadableError"); };
    const reopening = openDocument({ kind: "file", file, handle: twin, options: { silent: true } });
    await turns();
    await landed(pilot, save, reopening);
    assert.deepEqual([liveSession().epoch(), textOf(), currentHome().handle === pilot.handle], [epoch, SAVED, true]);
    assert.ok(said(/Could not read pilot\.splitpage\./));
  });

  beat("a save that fails during the wait keeps the unsaved script on screen", async (t) => {
    const { pilot, save, epoch } = await saving(t, format4);
    pilot.failNext("close", new Error("disk full"));
    const reopening = open(pilot.twin());
    await turns();
    assert.equal((await landed(pilot, save, reopening)).kind, "failed");
    assert.deepEqual([liveSession().epoch(), textOf(), unsavedChanges()], [epoch, SAVED, true]);
    assert.ok(said(FAILED));
  });

  beat("control: a failed save of a script that is no longer on screen does not stop its file from opening", async (t) => {
    const { pilot, save } = await saving(t, format4);
    pilot.failNext("close", new Error("disk full"));
    await open(fileOf("other.splitpage", "Other", "Elsewhere.").handle);
    const reopening = open(pilot.twin());
    await turns();
    assert.equal((await landed(pilot, save, reopening)).kind, "failed");
    assert.deepEqual([currentDocument().title, textOf()], ["Pilot", "One."]);
    assert.equal(said(FAILED), false);
  });

  for (const [what, arriving] of [
    ["the same file is opened again", (pilot) => pilot.twin()],
    ["another file is opened", () => fileOf("other.splitpage", "Other", "Elsewhere.").handle],
    ["a new script is started", () => null]
  ]) {
    const replace = async (pilot) => {
      const handle = arriving(pilot);
      if (handle) await open(handle);
      else assert.equal(startNewScript(), true);
    };
    beat("the changed-on-disk dialog closes when " + what + " (#2338)", async (t) => {
      const { pilot, dialog } = await changedOutside(t, format4);
      assert.equal((await requestSave({ kind: "save" })).kind, "refused");
      await turns();
      assert.deepEqual([fileConflicts().current()?.fileName, dialog.hidden], ["pilot.splitpage", false], "setup: the dialog is open");
      amendHome(currentHome(), { lastModified: currentHome().lastModified });
      assert.deepEqual([fileConflicts().current()?.fileName, dialog.hidden], ["pilot.splitpage", false], "a new stamp on the same open file leaves it open");
      await replace(pilot);
      await turns();
      assert.deepEqual([fileConflicts().current(), dialog.hidden, said(NOT_SAVED)], [null, true, true]);
    });

    beat("a refused save whose dialog is not on screen yet is named when " + what + " (#2338)", async (t) => {
      const { pilot, dialog } = await changedOutside(t, format4);
      const gates = createGates(), read = pilot.handle.getFile;
      gates.hold("merge");
      t.after(() => { gates.releaseAll("merge"); });
      pilot.handle.getFile = async () => {
        const file = await read(), text = file.text.bind(file);
        file.text = async () => { await gates.pass("merge"); return text(); };
        return file;
      };
      assert.equal((await requestSave({ kind: "save" })).kind, "refused");
      await turns();
      assert.deepEqual([fileConflicts().current()?.fileName, dialog.hidden], ["pilot.splitpage", true], "setup: the dialog waits for a look at the file");
      pilot.handle.getFile = read;
      await replace(pilot);
      gates.releaseAll("merge");
      await turns();
      assert.deepEqual([fileConflicts().current(), dialog.hidden, said(NOT_SAVED)], [null, true, true]);
    });

    beat("a Save that goes through closes the dialog of an earlier one, so later typing is not blamed on the file when " + what + " (#2338)", async (t) => {
      openSolo(t, source("Standby", "Standby."), { format4 });
      const pilot = fileOf("pilot.splitpage", "Pilot", "One.");
      await open(pilot.handle);
      typeAt(splitCell("r1"), 0, "Typed. ");
      const read = pilot.handle.getFile;
      pilot.handle.getFile = async () => { throw new Error("the drive did not answer"); };
      assert.equal((await requestSave({ kind: "save" })).kind, "refused");
      const dialog = document.getElementById("file-conflict-modal");
      assert.equal(dialog.hidden, false, "setup: the dialog is open");
      pilot.handle.getFile = read;
      assert.equal((await requestSave({ kind: "save" })).kind, "saved");
      assert.deepEqual([fileConflicts().current(), dialog.hidden, unsavedChanges()], [null, true, false]);
      typeAt(splitCell("r1"), 0, "More. ");
      assert.equal(unsavedChanges(), true, "setup: there is newer typing");
      document.getElementById("toast-host").textContent = "";
      await replace(pilot);
      await turns();
      assert.deepEqual([fileConflicts().current(), said(NOT_SAVED)], [null, false]);
    });

    beat("the merge window closes with its dialog when " + what + " (#2338)", async (t) => {
      const { pilot, dialog } = await changedOutside(t, format4);
      await requestSave({ kind: "save" });
      await turns();
      const review = document.getElementById("merge-review-modal");
      document.getElementById("file-conflict-merge").click();
      await turns();
      assert.equal(review.hidden, false, "setup: the merge window is open");
      await replace(pilot);
      await turns();
      assert.deepEqual([review.hidden, document.getElementById("merge-review-list").innerHTML, dialog.hidden], [true, "", true]);
    });

    for (const kind of ["save", "autosave"]) beat((kind === "save" ? "a save" : "an autosave") + " that finds the change on disk only after " + what + " opens no dialog and says what was not saved (#2338)", async (t) => {
      const { pilot, dialog } = await changedOutside(t, format4);
      if (kind === "autosave") {
        const enabled = autoSavePolicy().enabled();
        setAutoSaveEnabled(true);
        t.after(() => { setAutoSaveEnabled(enabled); });
      }
      const gates = createGates();
      const handle = arriving(pilot);
      const file = handle && await handle.getFile();
      const read = pilot.handle.getFile;
      gates.hold("check");
      gates.hold("parse");
      t.after(() => { gates.releaseAll("check"); gates.releaseAll("parse"); });
      pilot.handle.getFile = async () => { await gates.pass("check"); return read(); };
      if (file) {
        const text = file.text.bind(file);
        file.text = async () => { await gates.pass("parse"); return text(); };
      }
      const opening = file ? openDocument({ kind: "file", file, handle, options: { silent: true } }) : null;
      await turns();
      const save = requestSave({ kind });
      await turns();
      gates.releaseAll("parse");
      if (what === "the same file is opened again") {
        await turns();
        assert.equal(currentHome().handle, pilot.handle, "the opening waits for the save that began since it read the file");
        gates.releaseAll("check");
      }
      if (opening) await opening;
      else await replace(pilot);
      await turns();
      const epoch = liveSession().epoch(), text = textOf(currentDocument().rows[0].id);
      assert.notEqual(currentHome().handle, pilot.handle, "setup: the other script is open");
      gates.releaseAll("check");
      assert.equal((await save).kind, "refused");
      await turns();
      assert.deepEqual([fileConflicts().current(), dialog.hidden], [null, true]);
      assert.ok(said(NOT_SAVED));
      assert.equal(autoSavePolicy().halted(), "", "autosave of the script on screen goes on");
      assert.deepEqual([liveSession().epoch(), textOf(currentDocument().rows[0].id)], [epoch, text]);
    });
  }

  for (const how of ["cannot be read", "is not a script", "is dropped because of new typing"]) beat("an autosave refused while its file is opened again calls no script previous when that opening " + how, async (t) => {
    const { pilot } = await changedOutside(t, format4);
    const enabled = autoSavePolicy().enabled();
    setAutoSaveEnabled(true);
    t.after(() => { resumeAutoSave(); setAutoSaveEnabled(enabled); });
    const gates = createGates(), twin = pilot.twin(), file = await twin.getFile(), check = pilot.handle.getFile;
    gates.hold("check");
    t.after(() => { gates.releaseAll("check"); });
    pilot.handle.getFile = async () => { await gates.pass("check"); return check(); };
    twin.getFile = async () => {
      if (how === "cannot be read") throw new Error("gone");
      if (how === "is dropped because of new typing") typeAt(splitCell("r1"), 0, "More. ");
      return how === "is not a script" ? Object.assign(await check(), { text: async () => "{}" }) : check();
    };
    const save = requestSave({ kind: "autosave" });
    await turns();
    const opening = openDocument({ kind: "file", file, handle: twin, options: { silent: true } });
    await turns();
    gates.releaseAll("check");
    assert.equal((await save).kind, "refused");
    assert.equal(await opening, false);
    await turns();
    assert.equal(currentHome().handle, pilot.handle, "the script is still on screen");
    assert.equal(said(NOT_SAVED), false);
    assert.ok(said({ "cannot be read": /Could not read pilot/, "is not a script": /doesn't look like a Splitpage file/, "is dropped because of new typing": /was not opened again/ }[how]));
    assert.match(autoSavePolicy().halted(), /paused.*pilot\.splitpage.*changed/);
    assert.equal(unsavedChanges(), true);
  });

  beat("a save that goes through closes the merge window an earlier refused one offered (#2338)", async (t) => {
    const { pilot, dialog } = await changedOutside(t, format4);
    await requestSave({ kind: "save" });
    await turns();
    const review = document.getElementById("merge-review-modal");
    document.getElementById("file-conflict-merge").click();
    await turns();
    assert.equal(review.hidden, false, "setup: the merge window is open");
    amendHome(currentHome(), { lastModified: (await pilot.handle.getFile()).lastModified });
    assert.equal((await requestSave({ kind: "save" })).kind, "saved");
    assert.deepEqual([fileConflicts().current(), review.hidden, dialog.hidden], [null, true, true]);
  });

  beat("reopening a file while its save is still finding the change on disk says what was not saved (#2338)", async (t) => {
    const { pilot, dialog } = await changedOutside(t, format4);
    const gates = createGates(), read = pilot.handle.getFile, docId = currentDocument().docId;
    gates.hold("check");
    t.after(() => { gates.releaseAll("check"); });
    pilot.handle.getFile = async () => { await gates.pass("check"); return read(); };
    const save = requestSave({ kind: "save" });
    await turns();
    const reopening = open(pilot.twin());
    await turns();
    assert.equal(textOf(), "Typed. One.", "setup: the reopen waits for the save");
    gates.releaseAll("check");
    assert.equal((await save).kind, "refused");
    await reopening;
    await turns();
    assert.deepEqual([textOf(), fileConflicts().current(), dialog.hidden, said(NOT_SAVED)], ["Changed outside.", null, true, true]);
    const labels = (await historyOwner().listDocHistory(docId)).entries.map((entry) => entry.label);
    assert.ok(labels.includes("Before opening pilot.splitpage"), "the typed text is in History");
  });

  beat("a save that finishes while File > Open is reading the file is not missed", async (t) => {
    const { pilot, save } = await saving(t, format4);
    const gates = createGates();
    const twin = pilot.twin();
    const read = twin.getFile;
    twin.getFile = async () => {
      const file = await read();
      await gates.pass("read");
      return file;
    };
    gates.hold("read");
    window.showOpenFilePicker = async () => [twin];
    const reopening = localFilesOwner().openLocalFile();
    await turns();
    pilot.releaseOp("close");
    await save;
    await turns();
    gates.releaseAll("read");
    await reopening;
    assert.deepEqual([textOf(), unsavedChanges()], [SAVED, false], "the file opens as the save left it");
    assert.equal(currentHome().handle, twin);
  });
}
