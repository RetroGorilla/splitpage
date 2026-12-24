import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import { bootApp, closeApp, rewireRunningApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { openSolo, splitCell, typeAt } from "./_solo-format4.mjs";
import { format4ToDocument } from "../adapters/collab/format4/convert.ts";
import { createFormat4Session } from "../adapters/collab/format4/session.ts";
import { restoreDesktop, useDesktopForTest } from "../adapters/desktop/desktop-port.ts";
import { makeFakeDesktopBackend } from "../adapters/desktop/fake-desktop.ts";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { NOT_SAVED_COPY_PREFIX } from "../application/recovery/not-saved-records.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { startNewScript } from "../bootstrap/wiring/file-menu-controls.ts";
import { finishShotLine } from "../bootstrap/wiring/finish-shot-line.ts";
import { appActions } from "../bootstrap/wiring/ports/actions.ts";
import { markUnsaved, requestSave, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument, liveSession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { openDocument } from "../bootstrap/wiring/transition-owners.ts";
import { sharedUndoRoute, undoOwner } from "../bootstrap/wiring/undo.ts";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { localFilesOwner } from "../bootstrap/wiring/local-files.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";

globalThis.SPLITPAGE_COLLAB_UI = true;
window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(() => { delete globalThis.SPLITPAGE_COLLAB_UI; closeApp(); });

const LINE = "B-roll: drone";
let ids = 0;
const freshId = () => "d" + (++ids).toString(16).padStart(32, "a");
const source = (title) => ({ schema: 5, title, docId: freshId(), rows: [
  { id: "r1", visualText: "", audioText: "One.", status: "todo" }, { id: "r2", visualText: "Close", audioText: "Two.", status: "todo" }
] });
const fileOf = (name, title) => createHeldFileHandle({ name, text: buildSplitpageFile(exportDocumentOf(migrateRows(source(title)))), lastModified: 1000 });
const openFile = async (handle) => openDocument({ kind: "file", file: await handle.getFile(), handle, options: {} });
const otherFile = () => openFile(fileOf("other.splitpage", "Other").handle);

async function turns(count = 40) {
  for (let round = 0; round < 2; round++) {
    for (let turn = 0; turn < count; turn++) await new Promise((resolve) => { setImmediate(resolve); });
    await window.__historyTest.idle();
  }
}

async function until(check) {
  for (let round = 0; round < 400; round++) {
    if (check()) return;
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
  assert.fail("Timed out waiting for " + check);
}

const cellOf = () => splitCell("r1", "visualText");
const wordsOf = (cell) => cell.textContent.replace(/\u200b/g, "");
const typeLine = () => { typeAt(cellOf(), 0, LINE); };
const undo = () => (sharedUndoRoute()?.actions ?? undoOwner()).undo();
const textOf = (stored) => typeof stored === "string" ? stored : JSON.stringify(stored);
const marks = (stored) => [...textOf(stored).matchAll(/data-broll-id=\\*"([^"\\]+)/g)].map((found) => found[1]);

function marked(stored, say) {
  assert.match(textOf(stored), /drone/, say + " holds the line");
  const found = marks(stored);
  assert.equal(found.length, 1, say + " holds one marker");
  assert.ok(textOf(stored).split(found[0]).length > 2, say + " holds the shot the marker names");
}

function unmarked(stored, say) {
  assert.match(textOf(stored), /drone/, say + " holds the line");
  assert.deepEqual(marks(stored), [], say + " holds no marker");
}

async function inFile(t, format4) {
  openSolo(t, source("Standby"), { format4 });
  t.after(() => { setAutoSaveEnabled(false); });
  const pilot = fileOf("pilot.splitpage", "Pilot");
  await openFile(pilot.handle);
  await turns();
  typeLine();
  return pilot;
}

async function onDesktop(t) {
  const drafts = [];
  let flush = null;
  useDesktopForTest({
    ...makeFakeDesktopBackend(), onDraftFlush: (run) => { flush = run; },
    writeDraft: async (payload) => { drafts.push(payload); return { ok: true, seq: payload.seq }; }
  });
  t.after(async () => { restoreDesktop(); await rewireRunningApp({}); });
  await rewireRunningApp({});
  return { drafts, flush: (options) => flush(options) };
}

async function enterTestSession(t, format4) {
  openSolo(t, source("Standby"), { format4 });
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  t.after(async () => { if (sharedSession()) await window.__sharedTest.leave(); });
}

async function invitation(t, format4) {
  await enterTestSession(t, format4);
  const state = window.__sharedTest.snapshot();
  assert.deepEqual(await window.__sharedTest.leave(), { ok: true });
  await turns();
  return { deployment: "broll-close", script: "script-" + freshId(), invitation: { token: randomBytes(32).toString("base64url"), state } };
}

const offerToasts = () => [...document.querySelectorAll("#toast-host .toast:not(.is-leaving)")].filter((toast) => /never saved to a file/.test(toast.textContent));
const offers = () => offerToasts().map((toast) => toast.textContent);
const keptCopies = () => Object.keys(localStorage).filter((key) => key.startsWith(NOT_SAVED_COPY_PREFIX));

async function clearOffers(t) {
  const clear = async () => {
    await turns();
    for (const toast of offerToasts()) [...toast.querySelectorAll("button")].find((button) => button.textContent === "Discard")?.click();
    for (const key of keptCopies()) localStorage.removeItem(key);
  };
  await clear();
  assert.deepEqual([offers(), keptCopies()], [[], []], "setup: nothing is offered yet");
  t.after(clear);
}

const onBoth = (name, run) => {
  for (const format4 of [false, true]) test((format4 ? "Format 4: " : "legacy: ") + name, { timeout: 20000 }, (t) => run(t, format4));
};

onBoth("leaving a shared script finishes the line under the cursor in the copy left on screen", async (t, format4) => {
  const entry = await invitation(t, format4);
  assert.deepEqual(await window.__sharedTest.enterRetained({ ...entry, connect: () => () => {} }), { ok: true });
  typeLine();
  assert.equal((await window.__sharedTest.leave()).ok, true);
  marked(currentDocument(), "the copy");
});

onBoth("opening a file from a shared script is not held up by an unfinished line", async (t, format4) => {
  const entry = await invitation(t, format4);
  let copy = null;
  assert.deepEqual(await window.__sharedTest.enterRetained({ ...entry, connect: (replica) => { copy = replica; return () => {}; } }), { ok: true });
  typeLine();
  await turns();
  assert.equal((await copy.flush()).kind, "stored", "setup: the typing is on this device");
  await clearOffers(t);
  await otherFile();
  assert.deepEqual([sharedSession(), currentDocument().title], [false, "Other"]);
  await turns();
  assert.deepEqual([offers(), keptCopies()], [[], []]);
});

onBoth("an import nobody changed is replaced without an offer to keep it", async (t, format4) => {
  openSolo(t, source("Standby"), { format4 });
  await clearOffers(t);
  await openDocument({ kind: "file", file: new File(["Visual,Audio\nB-roll: drone,One.\n"], "import.csv", { type: "text/csv" }), handle: null, options: {} });
  await turns();
  const cell = splitCell(currentDocument().rows[0].id, "visualText");
  assert.equal(wordsOf(cell), LINE, "setup: the import is open");
  await clearOffers(t);
  cell.focus();
  setCellSelection(cell, LINE.length, LINE.length);
  await otherFile();
  assert.equal(currentDocument().title, "Other");
  await turns();
  assert.deepEqual([offers(), keptCopies()], [[], []]);
});

onBoth("a script typed here and never saved is still offered, with its line finished", async (t, format4) => {
  openSolo(t, source("Standby"), { format4 });
  assert.equal(startNewScript(), true);
  await clearOffers(t);
  typeAt(splitCell(currentDocument().rows[0].id, "visualText"), 0, LINE);
  await otherFile();
  await turns();
  assert.equal(offers().length, 1);
  assert.equal(keptCopies().length, 1);
  const { docId, versionId } = JSON.parse(localStorage.getItem(keptCopies()[0]));
  marked((await historyOwner().getHistorySnapshot({ docId, id: versionId })).stateJson, "the kept copy");
});

onBoth("opening a shared script finishes the line in the file it replaces", async (t, format4) => {
  const entry = await invitation(t, format4);
  const pilot = await inFile(t, format4);
  setAutoSaveEnabled(true);
  assert.deepEqual(await window.__sharedTest.enterRetained({ ...entry, connect: () => () => {} }), { ok: true });
  t.after(async () => { if (sharedSession()) await window.__sharedTest.leave(); });
  await turns();
  marked(pilot.text(), "the file");
});

onBoth("a co-writer who finishes the same line gets one marker, and one Undo takes only the marker back", async (t, format4) => {
  await enterTestSession(t, format4);
  typeLine();
  finishShotLine(false);
  await turns();
  const peer = () => window.__sharedTest.read().peer;
  marked(peer(), "the co-writer's copy");
  assert.deepEqual(marks(peer()), marks(currentDocument()));
  window.__sharedTest.nativePeer.closeBroll("r1");
  await turns();
  marked(currentDocument(), "the script after the co-writer finished the line too");
  assert.equal(undo().ok, true);
  await turns();
  unmarked(currentDocument().rows, "the script after Undo");
  assert.equal(wordsOf(cellOf()), LINE);
});

for (const [way, replace] of [["New", () => { assert.equal(startNewScript(), true); }], ["another file", otherFile]]) {
  onBoth(way + " finishes the line under the cursor before the last autosave", async (t, format4) => {
    const pilot = await inFile(t, format4);
    setAutoSaveEnabled(true);
    await replace();
    await turns();
    marked(pilot.text(), "the file");
  });

  onBoth(way + " keeps the finished line in Version history", async (t, format4) => {
    await inFile(t, format4);
    const before = currentDocument().docId, copies = [];
    await replace();
    await turns();
    for (const docId of new Set([before, currentDocument().docId])) {
      for (const { id } of (await historyOwner().listDocHistory(docId)).entries) {
        const { stateJson } = await historyOwner().getHistorySnapshot({ docId, id });
        if (stateJson.includes("drone")) copies.push(stateJson);
      }
    }
    assert.ok(copies.length, "setup: a copy was kept");
    for (const copy of copies) marked(copy, "the kept copy");
  });

  onBoth(way + " finishes a line that was saved already when autosave can write it", async (t, format4) => {
    const pilot = await inFile(t, format4);
    assert.equal((await requestSave({ kind: "save" })).kind, "saved");
    unmarked(pilot.text(), "setup: the file");
    setAutoSaveEnabled(true);
    await replace();
    await turns();
    marked(pilot.text(), "the file");
  });
}

for (const writer of [false, true]) {
  onBoth("the next script shows its own line, not the finished one before it, in " + (writer ? "Writer" : "Split"), async (t, format4) => {
    const openSame = (name) => {
      const doc = { ...source("Same line"), rows: [{ id: "r1", visualText: LINE, audioText: "One.", status: "todo" }] };
      return openFile(createHeldFileHandle({ name, text: buildSplitpageFile(exportDocumentOf(migrateRows(doc))), lastModified: 1000 }).handle);
    };
    openSolo(t, source("Standby"), { format4 });
    await openSame("first.splitpage");
    await turns();
    if (writer) {
      writerControls().openWriter();
      writerControls().writerFlowControl().openVisual("r1");
    }
    const box = () => writer ? document.querySelector(".wr-flow-visual-text") : cellOf();
    typeAt(box(), LINE.length, "s");
    assert.equal(undo().ok, true);
    box().focus();
    let left = null;
    const stop = liveSession().subscribe((change) => { if (change.kind === "edit" || change.kind === "remote") left = marks(currentDocument()); });
    t.after(stop);
    markUnsaved();
    await openSame("second.splitpage");
    assert.equal(left?.length, 1, "setup: the line before was finished");
    const own = marks(currentDocument());
    assert.equal(own.includes(left[0]), false, "the next script does not take the marker over");
    if (!writer) assert.deepEqual(own, []);
    assert.deepEqual(marks(cellOf().innerHTML), own, "Split shows the next script's line");
    if (!writer) return;
    writerControls().writerFlowControl().openVisual("r1");
    assert.deepEqual(marks(box().innerHTML), marks(currentDocument()), "Writer shows the next script's line");
  });
}

for (const kind of ["save", "autosave"]) {
  onBoth((kind === "save" ? "Ctrl+S" : "an autosave") + " while the cursor is in the line leaves the line, the caret and Undo alone", async (t, format4) => {
    const pilot = await inFile(t, format4);
    if (kind === "autosave") setAutoSaveEnabled(true);
    assert.equal((await requestSave({ kind })).kind, "saved");
    unmarked(pilot.text(), "the file");
    const cell = cellOf();
    assert.equal(document.activeElement, cell);
    assert.deepEqual(cellSelection(cell), { from: LINE.length, to: LINE.length });
    assert.equal(undo().ok, true);
    assert.doesNotMatch(currentDocument().rows[0].visualText, /drone/, "one Undo takes the typing back");
  });
}

onBoth("the copy the desktop shell asks for before it closes holds the finished line", async (t, format4) => {
  const { drafts, flush } = await onDesktop(t);
  await inFile(t, format4);
  assert.equal((await flush({})).ok, true);
  marked(drafts.at(-1).stateJson, "the kept draft");
});

onBoth("a saved line stays as saved when nothing would save it again", async (t, format4) => {
  const { flush } = await onDesktop(t);
  const pilot = await inFile(t, format4);
  assert.equal((await requestSave({ kind: "save" })).kind, "saved");
  const saved = pilot.text();
  await flush({});
  assert.equal(unsavedChanges(), false);
  unmarked(currentDocument(), "the script");
  await otherFile();
  await turns();
  assert.equal(pilot.text(), saved);
});

const WORDLESS = "B-roll: <br>Close on her face";

async function loaded(t, format4, visualText) {
  openSolo(t, source("Standby"), { format4 });
  const doc = source("Loaded");
  doc.rows[0].visualText = visualText;
  await openFile(createHeldFileHandle({ name: "loaded.splitpage", text: buildSplitpageFile(exportDocumentOf(migrateRows(doc))), lastModified: 1000 }).handle);
  await turns();
  cellOf().focus();
  setCellSelection(cellOf(), 8, 8);
  markUnsaved();
}

async function withRedo(t, format4) {
  await loaded(t, format4, LINE);
  typeAt(cellOf(), LINE.length, "s");
  assert.equal(undo().ok, true);
  cellOf().focus();
  setCellSelection(cellOf(), 3, 3);
  assert.equal(currentDocument().rows[0].visualText, LINE, "setup: the line is unmarked");
  assert.equal(redoSteps(), 1, "setup: there is a step to redo");
}

const redoSteps = () => sharedUndoRoute() ? sharedUndoRoute().redoDepth() : undoOwner().sizes().redo;

onBoth("Open that is cancelled leaves the line, the caret, Undo and Redo alone", async (t, format4) => {
  let asked = 0;
  window.showOpenFilePicker = async () => { asked++; throw new DOMException("Cancelled", "AbortError"); };
  t.after(() => { delete window.showOpenFilePicker; });
  await loaded(t, format4, WORDLESS);
  await localFilesOwner().openLocalFile();
  await turns();
  assert.equal(currentDocument().rows[0].visualText, WORDLESS);
  assert.deepEqual(cellSelection(cellOf()), { from: 8, to: 8 });
  await withRedo(t, format4);
  await localFilesOwner().openLocalFile();
  await turns();
  assert.equal(asked, 2);
  assert.deepEqual([currentDocument().rows[0].visualText, redoSteps()], [LINE, 1]);
  assert.deepEqual(cellSelection(cellOf()), { from: 3, to: 3 });
});

onBoth("a close that is called off keeps Redo, and leaves the line as it is", async (t, format4) => {
  const { flush } = await onDesktop(t);
  await withRedo(t, format4);
  await flush({});
  assert.deepEqual([currentDocument().rows[0].visualText, redoSteps()], [LINE, 1]);
  assert.deepEqual(cellSelection(cellOf()), { from: 3, to: 3 });
});

onBoth("a close that is called off leaves a line without words, and the line below it, alone", async (t, format4) => {
  const { flush } = await onDesktop(t);
  await loaded(t, format4, WORDLESS);
  await flush({});
  assert.equal(currentDocument().rows[0].visualText, WORDLESS);
  assert.deepEqual(cellSelection(cellOf()), { from: 8, to: 8 });
});

onBoth("a close that is called off leaves the caret after the finished line, ready to type", async (t, format4) => {
  const { flush } = await onDesktop(t);
  await inFile(t, format4);
  await flush({});
  marked(currentDocument(), "the script");
  const cell = cellOf(), end = cellSelection(cell);
  assert.equal(document.activeElement, cell);
  typeAt(cell, end.to, " shot");
  await flush({});
  assert.equal(wordsOf(cellOf()), LINE + " shot");
  marked(currentDocument(), "the script typed on");
});

onBoth("starting to share uploads the finished line", async (t, format4) => {
  openSolo(t, source("Solo"), { format4 });
  const uploads = [];
  useDesktopForTest({
    ...makeFakeDesktopBackend(), isDesktop: true, relayOwner: { status: async () => ({ address: "https://relay.example" }) },
    shareScript: { create: async (id, hash, bytes) => { uploads.push(bytes); return { kind: "unreachable" }; }, abandon: async () => true, complete: async () => true }
  });
  t.after(restoreDesktop);
  typeLine();
  assert.equal(appActions.invoke("share-script", "menu").kind, "ran");
  const dialog = document.getElementById("share-script-modal"), start = dialog.querySelector("[data-share=start]");
  t.after(() => dialog.querySelector("[data-share=close]").click());
  await until(() => !start.hidden);
  start.click();
  await until(() => uploads.length > 0);
  marked(format4ToDocument(createFormat4Session(uploads[0])), "the upload");
});
