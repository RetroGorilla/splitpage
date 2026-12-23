import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSolo, splitCell, typeAt } from "./_solo-format4.mjs";
import { buildMarkdownProject, buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { startNewScript } from "../bootstrap/wiring/file-menu-controls.ts";
import { currentHome } from "../bootstrap/wiring/location-owner.ts";
import { autoSavePolicy, requestSave, saveDestinations, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

let ids = 0;
const source = (title, text) => ({
  schema: 5, title, docId: "d" + (++ids).toString(16).padStart(32, "c"),
  rows: [{ id: "r1", visualText: "Wide", audioText: text, status: "todo" }, { id: "r2", visualText: "Close", audioText: "Two.", status: "todo" }]
});

const FORMATS = {
  ".splitpage": (doc) => buildSplitpageFile(doc),
  ".md with document data": (doc) => buildMarkdownProject(doc)
};

function fileIn(format, title = "Pilot") {
  const name = "pilot" + (format === ".splitpage" ? ".splitpage" : ".md");
  return new File([FORMATS[format](exportDocumentOf(migrateRows(source(title, "One."))))], name, { lastModified: 1000 });
}

async function turns(count = 40) {
  for (let round = 0; round < 2; round++) {
    for (let turn = 0; turn < count; turn++) await new Promise((resolve) => { setImmediate(resolve); });
    await window.__historyTest.idle();
  }
}

const toasts = () => [...document.querySelectorAll("#toast-host .toast:not(.is-leaving)")].map((toast) => toast.textContent);
const button = () => document.getElementById("btn-save");
const ctrlS = () => document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true, bubbles: true, cancelable: true }));
const asksBeforeClosing = () => !window.dispatchEvent(new window.Event("beforeunload", { cancelable: true }));

function downloads(t) {
  const made = [], blobs = new Map(), { createObjectURL, revokeObjectURL } = URL, click = window.HTMLAnchorElement.prototype.click;
  URL.createObjectURL = (blob) => { const url = "blob:test-" + (blobs.size + 1); blobs.set(url, blob); return url; };
  URL.revokeObjectURL = () => {};
  window.HTMLAnchorElement.prototype.click = function () { made.push({ name: this.download, blob: blobs.get(this.href) }); };
  t.after(() => { Object.assign(URL, { createObjectURL, revokeObjectURL }); window.HTMLAnchorElement.prototype.click = click; });
  return made;
}

function begin(t, format4) {
  document.getElementById("toast-host").textContent = "";
  openSolo(t, source("Standby", "Standby."), { format4 });
  t.after(() => { setAutoSaveEnabled(false); delete window.showSaveFilePicker; });
  assert.equal(window.showSaveFilePicker, undefined, "setup: this browser has no file picker");
  return downloads(t);
}

async function throughInput(file) {
  const input = document.getElementById("open-file-input");
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  input.dispatchEvent(new window.Event("change", { bubbles: true }));
  Reflect.deleteProperty(input, "files");
  await turns();
}

async function dropped(file) {
  const event = new window.Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [file], items: [{ kind: "file", type: file.type, getAsFile: () => file }], getData: () => "", dropEffect: "none" } });
  document.getElementById("newtab-page").dispatchEvent(event);
  await turns();
}

for (const format4 of [false, true]) {
  const beat = (name, run) => { test((format4 ? "Format 4: " : "legacy: ") + name, { timeout: 20000 }, run); };

  for (const [how, opened] of [["the file input", throughInput], ["a drop", dropped]]) {
    for (const format of Object.keys(FORMATS)) {
      beat("Ctrl+S downloads a " + format + " file opened through " + how, async (t) => {
        const made = begin(t, format4), file = fileIn(format);
        await opened(file);
        assert.deepEqual([currentHome().kind, currentHome().handle, currentDocument().title], ["file", null, "Pilot"], "setup: the file is open without a handle");
        typeAt(splitCell("r1"), 0, "Typed. ");
        ctrlS();
        await turns();
        assert.deepEqual(made.map((each) => each.name), ["pilot" + file.name.slice(file.name.indexOf("."))]);
        assert.match(await made[0].blob.text(), /Typed\. One\./);
        assert.ok(toasts().some((text) => text.includes("Downloaded " + made[0].name)), toasts().join(" | "));
        assert.deepEqual([unsavedChanges(), asksBeforeClosing()], [false, false]);
        assert.match(button().textContent, /^(Saved just now|All changes saved)$/);
        assert.equal(button().disabled, false, "it can be downloaded again");

        typeAt(splitCell("r1"), 0, "More. ");
        assert.equal(button().textContent, "Not saved yet");
        assert.equal(asksBeforeClosing(), true);
        assert.equal((await requestSave({ kind: "save" })).kind, "saved");
        assert.match(await made[1].blob.text(), /More\. Typed\. One\./);
      });
    }
  }

  beat("Ctrl+S still downloads a plain .md opened through the file input", async (t) => {
    const made = begin(t, format4);
    await throughInput(new File(["| Visual | Audio |\n| --- | --- |\n| Wide | One. |\n"], "plain.md", { lastModified: 1000 }));
    const row = currentDocument().rows[0].id;
    typeAt(splitCell(row), 0, "Typed. ");
    ctrlS();
    await turns();
    assert.equal(made.length, 1);
    assert.match(await made[0].blob.text(), /Typed\. One\./);
    assert.equal(unsavedChanges(), false);
  });

  beat("the first download of a new script says it is saved, and a new script after it does not", async (t) => {
    const made = begin(t, format4);
    typeAt(splitCell("r1"), 0, "Typed. ");
    assert.equal(button().textContent, "Not saved yet");
    ctrlS();
    await turns();
    assert.equal(made.length, 1);
    assert.match(button().textContent, /^(Saved just now|All changes saved)$/);
    assert.equal(startNewScript(), true);
    assert.equal(button().textContent, "Not saved yet");
  });

  beat("autosave never starts a download for a file opened without a handle", async (t) => {
    const made = begin(t, format4);
    await throughInput(fileIn(".splitpage"));
    setAutoSaveEnabled(true);
    typeAt(splitCell("r1"), 0, "Typed. ");
    assert.equal(autoSavePolicy().pending(), false);
    window.dispatchEvent(new window.Event("blur"));
    assert.equal(startNewScript(), true);
    await turns();
    assert.deepEqual(made, []);
  });

  beat("with a picker, a file opened without a handle asks where to save, and is a file in place from then on", async (t) => {
    const made = begin(t, format4);
    await throughInput(fileIn(".splitpage"));
    typeAt(splitCell("r1"), 0, "Typed. ");
    const picked = createHeldFileHandle({ name: "picked.splitpage", text: "", lastModified: 1000 });
    let picks = 0;
    window.showSaveFilePicker = async () => { picks++; return picked.handle; };
    assert.equal((await requestSave({ kind: "save" })).kind, "saved");
    assert.equal(currentHome().handle, picked.handle);
    typeAt(splitCell("r1"), 0, "Again. ");
    assert.equal((await requestSave({ kind: "save" })).kind, "saved");
    assert.deepEqual([picks, made.length, picked.commits.length], [1, 0, 2]);
    assert.equal(JSON.parse(picked.text()).rows[0].audioText, "Again. Typed. One.");
  });

  beat("with a picker, a file opened without a handle and replaced during its first save still reaches the picked file", async (t) => {
    begin(t, format4);
    await throughInput(fileIn(".splitpage"));
    typeAt(splitCell("r1"), 0, "Typed. ");
    const picked = createHeldFileHandle({ name: "picked.splitpage", text: "", lastModified: 1000 });
    window.showSaveFilePicker = async () => picked.handle;
    picked.holdOp("createWritable");
    const saving = requestSave({ kind: "save" });
    await picked.arrivedAt("createWritable");
    await throughInput(fileIn(".splitpage", "Next"));
    picked.gates.releaseAll("file.createWritable");
    await saving;
    assert.equal(JSON.parse(picked.text()).rows[0].audioText, "Typed. One.");
    assert.equal(currentDocument().title, "Next");
  });

  beat("a save whose writer throws tells the person", async (t) => {
    begin(t, format4);
    typeAt(splitCell("r1"), 0, "Typed. ");
    t.after(saveDestinations().register({ id: "broken", takes: () => true, autoSaveTarget: () => null, write: () => Promise.reject(new Error("the writer broke")) }));
    const outcome = await requestSave({ kind: "save" });
    assert.equal(outcome.kind, "failed");
    assert.ok(toasts().some((text) => text.includes("Could not save — the writer broke.")), toasts().join(" | "));
  });
}
