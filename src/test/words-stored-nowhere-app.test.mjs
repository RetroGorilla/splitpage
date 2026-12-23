import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSolo, splitCell, textOf, typeAt } from "./_solo-format4.mjs";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { openLongDemo, startNewScript } from "../bootstrap/wiring/file-menu-controls.ts";
import { documentLocation } from "../bootstrap/wiring/location-owner.ts";
import { requestSave, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { keepSnapshot, openDocument } from "../bootstrap/wiring/transition-owners.ts";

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
