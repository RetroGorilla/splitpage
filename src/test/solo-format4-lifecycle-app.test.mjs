import assert from "node:assert/strict";
import { after, test } from "node:test";
import { Doc } from "yjs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { assertFormat4Editing, assertLegacyEditing, compose, openSolo, splitCell, standaloneCapabilities, textOf, typeAt } from "./_solo-format4.mjs";
import { makeDesktopHandle } from "../adapters/desktop/desktop-handle.ts";
import { restoreDesktop, useDesktopForTest } from "../adapters/desktop/desktop-port.ts";
import { changeSet } from "../application/session/change-set.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { documentLocation, setHome } from "../bootstrap/wiring/location-owner.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { flushDraftNow } from "../bootstrap/wiring/recovery-owners.ts";
import { saveChanges, saveDoc, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import {
  adoptReplacement, currentDocument, noteDiskUpdate, noteMerged, noteRecovery, noteReload, onDocumentReplaced, projectedSession, sharedSession, standaloneSession, stampDocument
} from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { sharedEntry } from "../bootstrap/wiring/shared-entry.ts";
import { nativeEditorActive } from "../bootstrap/wiring/shared-session.ts";
import { mountSharedSessionFeature, stopSharedSessionFeature } from "../bootstrap/wiring/shared-startup.ts";
import { setSoloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { documentTransitions, openDocument } from "../bootstrap/wiring/transition-owners.ts";
import { sharedUndoRoute, undoOwner } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const source = (fields = {}) => ({ title: "Solo", rows: [{ id: "r1", audioText: "Hello", visualText: "Wide" }], ...fields });

function keepDrafts(t) {
  useDesktopForTest({
    writeDraft: async payload => ({ ok: true, seq: payload.seq }), discardDraft: async () => ({ ok: true }),
    setDocumentState: () => {}, draftRestoreDone: () => {}, openFileDialog: async () => null, listRecents: async () => []
  });
  t.after(async () => {
    try { await flushDraftNow(); } finally { restoreDesktop(); }
  });
}

function fileHome(name, text = "") {
  const file = createHeldFileHandle({ name, text });
  setHome("file", { handle: file.handle, format: "splitpage", name });
  return file;
}

function pickNext(t, file) {
  const picker = window.showSaveFilePicker;
  t.after(() => { window.showSaveFilePicker = picker; });
  window.showSaveFilePicker = async () => file.handle;
}

for (const format4 of [false, true]) {
  test(`opening a JSON script with the flag ${format4 ? "on uses Format 4" : "off stays legacy"}, and it edits, undoes and saves as JSON`, async t => {
    openSolo(t, source(), { format4 });
    const opened = createHeldFileHandle({ name: "Opened.splitpage", text: JSON.stringify(migrateRows(source({ title: "Opened" }))) });
    await openDocument({ kind: "file", file: await opened.handle.getFile(), handle: opened.handle, options: { skipSnapshot: true, silent: true } });
    assert.equal(currentDocument().title, "Opened");
    assert.equal(unsavedChanges(), false);
    if (format4) assertFormat4Editing(settleBeforeCapture);
    else assertLegacyEditing();
    typeAt(splitCell(), 5, "!");
    await saveDoc({ force: true });
    const saved = JSON.parse(opened.text());
    assert.equal(saved.rows[0].audioText, "Hello!");
    assert.equal(saved.docId, currentDocument().docId);
    assert.equal(unsavedChanges(), false);
    assert.equal(projectedSession(), format4);
  });
}

test("a transition from one solo Format 4 script to another releases the first", async t => {
  openSolo(t, source());
  const route = sharedUndoRoute(), destroyed = t.mock.method(Doc.prototype, "destroy");
  documentTransitions().startNew({ from: { raw: source({ title: "Next" }) }, destination: { kind: "none" }, reason: "next script" });
  assert.equal(currentDocument().title, "Next");
  assert.notEqual(sharedUndoRoute(), route);
  await Promise.resolve();
  assert.ok(destroyed.mock.callCount() > 0);
  assertFormat4Editing(settleBeforeCapture);
});

test("ordinary saves keep the live document, its id, Undo and Redo", async t => {
  openSolo(t, source());
  const file = fileHome("Solo.splitpage");
  const destroyed = t.mock.method(Doc.prototype, "destroy");
  const route = sharedUndoRoute(), id = currentDocument().docId;
  for (const letter of ["a", "b"]) {
    typeAt(splitCell(), splitCell().textContent.length, " " + letter);
    await saveDoc({ force: true });
    assert.equal(unsavedChanges(), false);
  }
  assert.equal(JSON.parse(file.text()).rows[0].audioText, "Hello a b");
  assert.equal(destroyed.mock.callCount(), 0);
  assert.equal(sharedUndoRoute(), route);
  while (textOf() !== "Hello") assert.equal(route.actions.undo().ok, true);
  assert.equal(unsavedChanges(), true);
  assert.equal(route.actions.redo().ok, true);
  assert.equal(currentDocument().docId, id);
});

test("Save As forks the id, takes the new file's version into the title, clears Undo and Redo and leaves nothing unsaved", async t => {
  openSolo(t, source({ title: "Headset", titleOrigin: "file", titleVersion: "v1" }));
  documentLocation().markWrittenOut(true);
  const old = fileHome("Headset v1.splitpage", "original");
  const copy = createHeldFileHandle({ name: "Headset v2.splitpage", text: "" });
  pickNext(t, copy);
  const id = currentDocument().docId, route = sharedUndoRoute();
  typeAt(splitCell(), 5, " one ");
  typeAt(splitCell(), splitCell().textContent.length, "two ");
  settleBeforeCapture();
  assert.equal(route.actions.undo().ok, true);
  await saveDoc({ saveAs: true });
  const doc = currentDocument(), saved = JSON.parse(copy.text());
  assert.notEqual(doc.docId, id);
  assert.deepEqual([saved.docId, saved.title, saved.titleVersion], [doc.docId, "Headset", "v2"]);
  assert.deepEqual([doc.title, doc.titleOrigin, doc.titleVersion], ["Headset", "file", "v2"]);
  assert.equal(old.text(), "original");
  assert.equal(unsavedChanges(), false);
  assert.equal(route.actions.undo().empty, true);
  assert.equal(route.actions.redo().empty, true);
  assert.equal(sharedUndoRoute(), route, "the live document stays open");
  assertFormat4Editing(settleBeforeCapture);
});

test("a cancelled Save As keeps the id, the home and Undo", async t => {
  openSolo(t, source());
  fileHome("Solo.splitpage");
  const id = currentDocument().docId, home = documentLocation().home?.();
  typeAt(splitCell(), 5, "x");
  const picker = window.showSaveFilePicker;
  t.after(() => { window.showSaveFilePicker = picker; });
  window.showSaveFilePicker = async () => { throw new DOMException("cancelled", "AbortError"); };
  await saveDoc({ saveAs: true });
  assert.equal(currentDocument().docId, id);
  assert.equal(documentLocation().home?.(), home);
  assert.equal(textOf(), "Hellox");
  assert.equal(unsavedChanges(), true);
  assert.equal(sharedUndoRoute().actions.undo().ok, true);
});

test("Save As that links the original videos relinks the live Format 4 script and leaves nothing unsaved", async t => {
  const path = "D:\\Episode files\\take.mp4";
  openSolo(t, source({ schema: 5, rows: [{ id: "r1", audioText: "Hello", visualText: "",
    imageLinks: [{ name: "take.mp4", size: 4, location: { kind: "bundled", name: "take.mp4" } }] }] }));
  const fake = window.__desktopTest.makeFakeBackend(), bodies = [];
  const write = fake.writeFile;
  fake.writeFile = function (id, data) { bodies.push(new TextDecoder().decode(data)); return write.call(this, id, data); };
  fake.planBundleSave = async () => ({ ok: true, plan: { from: "Old", to: "New", files: 1, bytes: 4, copyBytes: 4, linkable: true } });
  fake.chooseBundleSave = async () => ({ ok: true, links: [{ name: "take.mp4", path }] });
  window.__desktopTest.setBackend(fake);
  t.after(() => { window.__desktopTest.restoreBackend(); });
  const picked = await fake.saveFileDialog({ suggestedName: "Episode.splitpage" });
  setHome("file", { handle: makeDesktopHandle(picked), format: "splitpage", name: "Episode.splitpage" });
  documentLocation().markWrittenOut(true);
  typeAt(splitCell(), 5, "x");
  const id = currentDocument().docId, saving = saveDoc({ saveAs: true });
  const modal = document.getElementById("bundle-save-modal");
  for (let i = 0; i < 200 && modal.hidden; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(modal.hidden, false);
  document.getElementById("bundle-save-link").click();
  await saving;
  assert.notEqual(currentDocument().docId, id);
  assert.deepEqual(currentDocument().rows[0].imageLinks[0].location, { kind: "path", path });
  assert.ok(bodies.at(-1).includes("Hellox"));
  assert.ok(bodies.at(-1).includes(JSON.stringify(path).slice(1, -1)));
  assert.equal(unsavedChanges(), false);
  assert.equal(sharedUndoRoute().actions.undo().empty, true);
});

test("tag healing adds and retitles on the live script without dirtying it, and the next Save writes both", async t => {
  openSolo(t, source({ productionTags: [{ id: "t_one", cat: "prop", name: "Camera", notes: "Old", owner: "", status: "needed" }] }));
  const changes = saveChanges();
  const outcome = stampDocument({ name: "stamp-tag-registry", plan: () => ({
    changes: changeSet({ docFields: ["productionTags"] }),
    apply: doc => {
      Object.assign(doc.productionTags[0], { name: "Big camera", notes: "New", path: "/props/camera" });
      doc.productionTags.push({ id: "t_two", cat: "gear", name: "Tripod", notes: "", owner: "", status: "needed" });
    }
  }) });
  assert.equal(outcome.kind, "applied");
  const healed = [
    { id: "t_one", cat: "prop", name: "Big camera", notes: "New", owner: "", path: "/props/camera", status: "needed" },
    { id: "t_two", cat: "gear", name: "Tripod", notes: "", owner: "", status: "needed" }
  ];
  assert.deepEqual(currentDocument().productionTags, healed);
  assert.deepEqual([saveChanges(), unsavedChanges()], [changes, false]);
  assert.equal(sharedUndoRoute().actions.undo().empty, true);
  const file = fileHome("Solo.splitpage");
  await saveDoc({ force: true });
  assert.deepEqual(JSON.parse(file.text()).productionTags, healed);
  assertFormat4Editing(settleBeforeCapture);
  assert.deepEqual(currentDocument().productionTags, healed);
});

async function worksInLegacy() {
  assertLegacyEditing();
  const file = fileHome("Fallback.splitpage");
  typeAt(splitCell(), 0, "Saved ");
  await saveDoc({ force: true });
  assert.match(JSON.parse(file.text()).rows[0].audioText, /^Saved /);
  assert.equal(unsavedChanges(), false);
}

const fallbackKey = "splitpage-editor-fallbacks";
const fallbackText = "This script is open in the older editor. Your text is safe.";
const reopenText = " Reopening it may bring back the newer editor.";
const fallbackRecords = () => JSON.parse(localStorage.getItem(fallbackKey) ?? "[]");
const fallbackToasts = () => [...document.querySelectorAll("#toast-host .toast:not(.is-leaving)")]
  .filter(toast => toast.textContent.startsWith(fallbackText));

function clearFallbacks(t) {
  const clear = () => {
    localStorage.removeItem(fallbackKey);
    for (const toast of fallbackToasts()) toast.dismiss();
  };
  clear();
  t.after(clear);
  t.mock.method(console, "error", () => {});
}

function refuseNativeBinding(t, error = new TypeError("Private script text in draft.splitpage at C:\\Notes\\draft.splitpage and https://example.test")) {
  const rows = document.getElementById("rows"), setAttribute = rows.setAttribute;
  return t.mock.method(rows, "setAttribute", function (name, value) {
    if (name === "data-native-shared-input" && projectedSession() && !sharedSession() && !currentDocument()) throw error;
    return setAttribute.call(this, name, value);
  });
}

function assertFallback(route, canReopen) {
  assert.deepEqual(fallbackToasts().map(toast => toast.textContent), [fallbackText + (canReopen ? reopenText : "")]);
  const version = document.querySelector('meta[name="splitpage-version"]')?.getAttribute("content") ?? "unknown";
  const [record] = fallbackRecords();
  assert.ok(record);
  assert.equal(new Date(record.date).toISOString(), record.date);
  assert.deepEqual(record, { date: record.date, version, route, name: "TypeError", message: "Could not bind the newer editor." });
  assert.equal(textOf(), "Hello");
}

for (const [route, action, canReopen, takeOver] of [
  ["open", "opening a script", true, async () => {
    const opened = createHeldFileHandle({ name: "Opened.splitpage", text: JSON.stringify(migrateRows(source())) });
    await openDocument({ kind: "file", file: await opened.handle.getFile(), handle: opened.handle, options: { skipSnapshot: true, silent: true } });
  }],
  ["disk", "absorbing a disk change", true, () => noteDiskUpdate(source())],
  ["disk", "absorbing a merge", true, () => noteMerged("disk", migrateRows(source()))],
  ["reload", "reloading a script", true, () => noteReload(source())],
  ["recovery", "absorbing a recovery", false, () => noteRecovery(source())]
]) test(`a fallback while ${action} keeps the text, explains the takeover, and can still save`, async t => {
  openSolo(t, source());
  clearFallbacks(t);
  refuseNativeBinding(t);
  await takeOver();
  assertFallback(route, canReopen);
  await worksInLegacy();
});

test("leaving a shared script and failing to open the new editor still leaves an editable, saveable copy", async t => {
  openSolo(t, source());
  keepDrafts(t);
  clearFallbacks(t);
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  refuseNativeBinding(t);
  assert.deepEqual(window.__sharedTest.leave(), { ok: true });
  assertFallback("leave-shared", false);
  await worksInLegacy();
});

test("recovering a failed shared entry can land the text in the older editor and save it", async t => {
  openSolo(t, source());
  keepDrafts(t);
  clearFallbacks(t);
  refuseNativeBinding(t);
  const result = await sharedEntry().enter(undefined, undefined, undefined, ports => (doc, failed) => {
    const { backend } = openNativeEditor(ports, doc, failed);
    return { ...backend, start() { backend.start(); failed(); }, failedEntry: () => doc };
  });
  assert.equal(result.ok, false);
  assertFallback("recover-shared-entry", false);
  await worksInLegacy();
});

test("one opening shows the fallback once and an existing save error keeps its place in the stack", t => {
  openSolo(t, source());
  clearFallbacks(t);
  refuseNativeBinding(t);
  const failure = notices.show("Could not save the script.", "error", true);
  t.after(failure.dismiss);
  const doc = migrateRows(source());
  adoptReplacement(doc);
  assertFallback("open", true);
  const advisory = fallbackToasts()[0];
  assert.ok(advisory.compareDocumentPosition(failure) & window.Node.DOCUMENT_POSITION_FOLLOWING);
  advisory.dismiss();
  adoptReplacement(doc, undefined, true);
  assert.equal(fallbackToasts().length, 0);
  assert.equal(fallbackRecords().length, 2);
  adoptReplacement(doc);
  assert.equal(fallbackToasts().length, 1);
  assert.equal(fallbackRecords().length, 3);
});

test("intentional legacy sessions leave no fallback notice or record", async t => {
  openSolo(t, source(), { format4: false });
  keepDrafts(t);
  clearFallbacks(t);
  refuseNativeBinding(t);
  const url = window.location.href;
  window.history.replaceState(null, "", "?solo-format4=0");
  t.after(() => { window.history.replaceState(null, "", url); });
  setSoloFormat4Enabled(null);
  adoptReplacement(migrateRows(source()));
  assertLegacyEditing();
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  assert.deepEqual(window.__sharedTest.leave(), { ok: true });
  standaloneSession().adopt(null);
  assert.equal(currentDocument(), null);
  assert.deepEqual([fallbackToasts(), fallbackRecords()], [[], []]);
});

test("dropping the open script leaves the editor empty without a fallback", t => {
  openSolo(t, source());
  clearFallbacks(t);
  assert.equal(noteDiskUpdate(null), null);
  assert.equal(projectedSession(), false);
  assert.deepEqual([fallbackToasts(), fallbackRecords()], [[], []]);
});

test("the stored reasons keep the newest twenty and a full store still allows opening", t => {
  openSolo(t, source());
  clearFallbacks(t);
  const early = refuseNativeBinding(t);
  adoptReplacement(migrateRows(source()));
  assertFallback("open", true);
  early.mock.restore();
  refuseNativeBinding(t, new TypeError("Invalid production tag"));
  for (let index = 0; index < 20; index++) adoptReplacement(migrateRows(source()), undefined, true);
  assert.deepEqual(fallbackRecords().map(record => record.message), Array(20).fill("Invalid production tag"));
  const storage = Object.getPrototypeOf(localStorage);
  const setItem = storage.setItem;
  t.mock.method(storage, "setItem", function (key, value) {
    if (key === fallbackKey) throw new window.DOMException("Full", "QuotaExceededError");
    return setItem.call(this, key, value);
  });
  adoptReplacement(migrateRows(source({ title: "Storage full" })));
  assert.equal(currentDocument().title, "Storage full");
  assert.deepEqual(fallbackToasts().map(toast => toast.textContent), [fallbackText]);
  assertLegacyEditing();
});

test("opening in the older editor still works when access to its record is blocked", t => {
  openSolo(t, source());
  clearFallbacks(t);
  refuseNativeBinding(t);
  const storage = Object.getPrototypeOf(localStorage), getItem = storage.getItem;
  const blocked = t.mock.method(storage, "getItem", function (key) {
    if (key === fallbackKey) throw new window.DOMException("Blocked", "SecurityError");
    return getItem.call(this, key);
  });
  adoptReplacement(migrateRows(source()));
  blocked.mock.restore();
  assert.deepEqual(fallbackRecords(), []);
  assert.deepEqual(fallbackToasts().map(toast => toast.textContent), [fallbackText + reopenText]);
  assertLegacyEditing();
});

test("a script Format 4 cannot convert logs the reason and opens in legacy with working typing, Undo and Save", async t => {
  openSolo(t, source());
  clearFallbacks(t);
  const errors = t.mock.method(console, "error", () => {});
  const bad = migrateRows(source({ title: "Bad" }));
  bad.productionTags.push(null);
  adoptReplacement(bad);
  assert.equal(errors.mock.calls[0].arguments[0], "Solo Format 4 open failed; falling back to legacy engine:");
  assert.equal(errors.mock.calls[0].arguments[1].message, "Invalid production tag");
  assert.equal(fallbackRecords()[0]?.message, "Invalid production tag");
  assert.deepEqual(fallbackToasts().map(toast => toast.textContent), [fallbackText]);
  assert.deepEqual([currentDocument().title, textOf()], ["Bad", "Hello"]);
  await worksInLegacy();
});

test("a listener that throws while a script opens leaves legacy with working typing, Undo and Save", async t => {
  openSolo(t, source());
  t.mock.method(console, "error", () => {});
  let armed = true;
  t.after(onDocumentReplaced(() => { if (armed) { armed = false; throw new Error("listener failed"); } }));
  adoptReplacement(migrateRows(source({ title: "Next" })));
  assert.equal(currentDocument().title, "Next");
  await worksInLegacy();
});

test("a failed switch to Format 4 puts the legacy script back with its earlier Undo history", t => {
  openSolo(t, source(), { format4: false });
  t.mock.method(console, "error", () => {});
  typeAt(splitCell(), 5, "!");
  undoOwner().flush();
  const doc = JSON.stringify(currentDocument()), sizes = undoOwner().sizes();
  let armed = true;
  t.after(onDocumentReplaced(() => { if (armed) { armed = false; throw new Error("listener failed"); } }));
  assert.deepEqual(window.__sharedTest.enterSoloFormat4(), { ok: false, reason: "enter-failed" });
  assert.equal(JSON.stringify(currentDocument()), doc);
  assert.deepEqual(undoOwner().sizes(), sizes);
  assertLegacyEditing();
  assert.equal(undoOwner().undo().ok, true);
  assert.equal(textOf(), "Hello");
});

function failInputRelease(t) {
  const rows = document.getElementById("rows"), remove = rows.removeAttribute;
  let armed = true;
  t.mock.method(rows, "removeAttribute", function (name) {
    if (armed && name === "data-native-shared-input") { armed = false; throw new Error("input release failed"); }
    return remove.call(this, name);
  });
}

test("when the old input cannot be suspended, the candidate is disposed and the new script opens in legacy", async t => {
  openSolo(t, source());
  const errors = t.mock.method(console, "error", () => {}), destroyed = t.mock.method(Doc.prototype, "destroy");
  failInputRelease(t);
  adoptReplacement(migrateRows(source({ title: "Next" })));
  assert.equal(errors.mock.calls[0].arguments[1].message, "input release failed");
  assert.equal(currentDocument().title, "Next");
  await Promise.resolve();
  assert.ok(new Set(destroyed.mock.calls.map(call => call.this)).size >= 2, "the old and the candidate documents are both destroyed");
  await worksInLegacy();
});

test("entering a shared session takes the buffered letter along and disposes the solo document; leaving opens Format 4 again", async t => {
  openSolo(t, source());
  keepDrafts(t);
  const route = sharedUndoRoute();
  typeAt(splitCell(), 5, "x");
  assert.equal(textOf(), "Hello");
  const destroyed = t.mock.method(Doc.prototype, "destroy");
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  assert.equal(sharedSession(), true);
  assert.equal(textOf(), "Hellox");
  assert.equal(window.__sharedTest.read().peer.rows[0].audioText, "Hellox");
  await Promise.resolve();
  assert.ok(destroyed.mock.callCount() > 0);
  assert.notEqual(sharedUndoRoute(), route);
  typeAt(splitCell(), 6, "y");
  assert.deepEqual(window.__sharedTest.leave(), { ok: true });
  assert.equal(textOf(), "Helloxy");
  assert.equal(unsavedChanges(), true);
  assertFormat4Editing(settleBeforeCapture);
});

test("leaving a shared session with the flag off leaves no Format 4 backend behind", async t => {
  openSolo(t, source());
  keepDrafts(t);
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  setSoloFormat4Enabled(false);
  assert.deepEqual(window.__sharedTest.leave(), { ok: true });
  assertLegacyEditing();
});

function failingEntry() {
  return sharedEntry().enter(undefined, undefined, undefined, ports => (doc, failed) => {
    const { backend } = openNativeEditor(ports, doc, failed);
    return { ...backend, start() { backend.start(); throw new Error("shared setup failure"); } };
  });
}

test("a failed share keeps the solo Format 4 script, its unsaved state, typing, Undo and Save", async t => {
  openSolo(t, source());
  keepDrafts(t);
  t.mock.method(console, "error", () => {});
  t.mock.method(notices, "show", () => {});
  const file = fileHome("Solo.splitpage"), route = sharedUndoRoute(), id = currentDocument().docId;
  typeAt(splitCell(), 5, "x");
  assert.deepEqual(await failingEntry(), { ok: false, reason: "enter-failed" });
  assert.equal(sharedUndoRoute(), route);
  assert.deepEqual([currentDocument().docId, textOf(), unsavedChanges()], [id, "Hellox", true]);
  assertFormat4Editing(settleBeforeCapture);
  assert.equal(route.actions.undo().ok, true);
  assert.equal(textOf(), "Hello");
  await saveDoc({ force: true });
  assert.equal(JSON.parse(file.text()).rows[0].audioText, "Hello");
});

for (const composing of [false, true]) {
  test(`stopping the shared-session feature ${composing ? "during a composition" : "with a buffered letter"} lands a legacy owner`, async t => {
    openSolo(t, { title: "Solo", rows: [{ id: "r1", audioText: "Hello", visualText: "" }, { id: "r2", audioText: "There", visualText: "" }] });
    setSoloFormat4Enabled(false);
    t.after(() => { mountSharedSessionFeature(); });
    const destroyed = t.mock.method(Doc.prototype, "destroy");
    if (composing) {
      compose(splitCell(), "!");
      assert.equal(window.__sharedTest.leaveSoloFormat4().ok, false, "leaving is refused while the composition holds");
      assert.equal(projectedSession(), true);
    } else typeAt(splitCell(), 5, "!");
    stopSharedSessionFeature();
    assert.deepEqual([projectedSession(), sharedSession(), nativeEditorActive()], [false, false, false]);
    await Promise.resolve();
    assert.ok(destroyed.mock.callCount() > 0);
    assert.equal(document.querySelector("#rows[data-native-shared-input]"), null);
    assert.equal(textOf(), composing ? "Hello" : "Hello!");
    assertLegacyEditing("r2");
  });
}

test("stopping the shared-session feature with the flag on keeps the live solo Format 4 script working", t => {
  openSolo(t, source());
  t.after(() => { mountSharedSessionFeature(); });
  stopSharedSessionFeature();
  assertFormat4Editing(settleBeforeCapture);
});

test("sharing during an IME composition on solo Format 4 refuses with buffer-composition and keeps the draft", async t => {
  openSolo(t, source());
  keepDrafts(t);
  const cell = splitCell();
  const finish = compose(cell, "!");
  assert.deepEqual(await window.__sharedTest.enter(), { ok: false, reason: "buffer-composition" });
  assert.equal(sharedSession(), false);
  assert.equal(projectedSession(), true);
  finish();
  settleBeforeCapture();
  assert.equal(textOf(), "Hello!");
});

test("sharing refuses with buffer-composition when composition starts during the async draft flush", async t => {
  openSolo(t, source());
  let releaseDraft;
  const draftStarted = new Promise(resolve => {
    useDesktopForTest({
      writeDraft: payload => {
        resolve();
        return new Promise(done => { releaseDraft = () => done({ ok: true, seq: payload.seq }); });
      },
      discardDraft: async () => ({ ok: true }),
      setDocumentState: () => {}, draftRestoreDone: () => {}, openFileDialog: async () => null, listRecents: async () => []
    });
  });
  t.after(async () => {
    releaseDraft?.();
    try { await flushDraftNow(); } finally { restoreDesktop(); }
  });
  typeAt(splitCell(), 5, "x");
  settleBeforeCapture();
  const entering = window.__sharedTest.enter();
  await draftStarted;
  const finish = compose(splitCell(), "!");
  releaseDraft();
  assert.deepEqual(await entering, { ok: false, reason: "buffer-composition" });
  assert.equal(sharedSession(), false);
  finish();
  settleBeforeCapture();
  assert.equal(textOf(), "Hellox!");
});

test("sharing refuses with buffer-composition during Writer heading or empty-Writer composition", async t => {
  openSolo(t, { title: "Solo", rows: [{ id: "r1", audioText: "Hello", visualText: "" }], sections: [{ id: "s1", name: "Intro", firstSceneId: "r1" }] });
  keepDrafts(t);
  writerControls().openWriter();
  const heading = document.querySelector('#writer-doc .wr-heading[data-scene="s1"]');
  assert.ok(heading);
  const finishHeading = compose(heading, "!");
  assert.deepEqual(await window.__sharedTest.enter(), { ok: false, reason: "buffer-composition" });
  finishHeading();
  writerControls().closeWriter();

  openSolo(t, { title: "Solo", rows: [] });
  keepDrafts(t);
  writerControls().openWriter();
  const emptyInput = document.querySelector(".empty-script-input");
  assert.ok(emptyInput);
  emptyInput.focus();
  emptyInput.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, cancelable: true, data: "" }));
  assert.deepEqual(await window.__sharedTest.enter(), { ok: false, reason: "buffer-composition" });
  emptyInput.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: "" }));
});

test("a failed share whose solo input release throws before listener removal still removes old handlers and re-binds cleanly", async t => {
  openSolo(t, source());
  keepDrafts(t);
  t.mock.method(console, "error", () => {});
  t.mock.method(notices, "show", () => {});
  const remove = window.removeEventListener.bind(window);
  let failedOnce = false;
  t.mock.method(window, "removeEventListener", (type, listener, options) => {
    if (!failedOnce && type === "pagehide") {
      failedOnce = true;
      throw new Error("pagehide removal failed");
    }
    return remove(type, listener, options);
  });
  assert.deepEqual(await window.__sharedTest.enter(), { ok: false, reason: "enter-failed" });
  assert.equal(sharedSession(), false);
  assert.equal(projectedSession(), true);
  typeAt(splitCell(), 0, "Z");
  settleBeforeCapture();
  assert.equal(textOf(), "ZHello");
});

test("a failed share with paused editing refuses before suspending input and never discards the pending draft", async t => {
  let allowed = true;
  openSolo(t, source(), { capability: standaloneCapabilities(() => allowed ? { allowed: true } : { allowed: false, reason: "paused" }) });
  keepDrafts(t);
  t.mock.method(console, "error", () => {});
  t.mock.method(notices, "show", () => {});
  typeAt(splitCell(), 5, "x");
  allowed = false;
  settleBeforeCapture();
  assert.equal(splitCell().textContent, "Hellox");
  const rows = document.getElementById("rows"), remove = rows.removeAttribute.bind(rows);
  let suspended = false;
  t.mock.method(rows, "removeAttribute", name => {
    if (name === "data-native-shared-input") suspended = true;
    return remove(name);
  });
  assert.deepEqual(await window.__sharedTest.enter(), { ok: false, reason: "enter-failed" });
  assert.equal(suspended, false);
  assert.equal(sharedSession(), false);
  assert.equal(projectedSession(), true);
  assert.equal(splitCell().textContent, "Hellox");
});

test("re-binding after a failed suspension keeps an open empty Writer bound and able to type the first beat", async t => {
  openSolo(t, { title: "Solo", rows: [] });
  keepDrafts(t);
  t.mock.method(console, "error", () => {});
  t.mock.method(notices, "show", () => {});
  writerControls().openWriter();
  assert.ok(document.querySelector(".empty-script-input"));
  const rows = document.getElementById("rows"), remove = rows.removeAttribute.bind(rows);
  let failedOnce = false;
  t.mock.method(rows, "removeAttribute", name => {
    if (!failedOnce && name === "data-native-shared-input") {
      failedOnce = true;
      throw new Error("solo input release failed");
    }
    return remove(name);
  });
  assert.deepEqual(await window.__sharedTest.enter(), { ok: false, reason: "enter-failed" });
  const emptyInput = document.querySelector(".empty-script-input");
  assert.ok(emptyInput);
  emptyInput.focus();
  emptyInput.value = "First beat";
  emptyInput.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "First beat" }));
  settleBeforeCapture();
  assert.equal(currentDocument().rows.length, 1);
  assert.equal(currentDocument().rows[0].audioText, "First beat");
});

for (const format4 of [true, false]) {
  test(`replacing a solo Format 4 script mid-composition clears stray composed DOM text when landing on ${format4 ? "Format 4" : "legacy"}`, t => {
    openSolo(t, source());
    compose(splitCell(), "!");
    assert.equal(splitCell().textContent, "Hello!");
    setSoloFormat4Enabled(format4);
    adoptReplacement(migrateRows(source()));
    assert.equal(projectedSession(), format4);
    assert.equal(textOf(), "Hello");
    assert.equal(splitCell().textContent, "Hello");
    if (format4) assertFormat4Editing(settleBeforeCapture);
    else assertLegacyEditing();
  });
}

for (const titleId of ["doc-title", "writer-title"]) {
  for (const format4 of [true, false]) {
    test(`replacing a solo Format 4 script during ${titleId} composition clears abandoned title text on ${format4 ? "Format 4" : "legacy"}`, t => {
      openSolo(t, source());
      if (titleId === "writer-title") writerControls().openWriter();
      const input = document.getElementById(titleId);
      assert.ok(input);
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      input.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, cancelable: true, data: "" }));
      input.dispatchEvent(new window.CompositionEvent("compositionupdate", { bubbles: true, data: "!" }));
      input.value = "Solo!";
      input.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", isComposing: true, data: "!" }));
      assert.equal(input.value, "Solo!");
      setSoloFormat4Enabled(format4);
      adoptReplacement(migrateRows(source()));
      assert.equal(projectedSession(), format4);
      assert.equal(currentDocument().title, "Solo");
      assert.equal(input.value, "Solo");
    });
  }
}
