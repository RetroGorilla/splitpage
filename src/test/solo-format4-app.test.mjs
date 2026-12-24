import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import {
  adoptReplacement, currentDocument, liveSession, stampDocument, onSessionChange, onDocumentReplaced, onRefresh, projectedSession, sharedSession
} from "../bootstrap/wiring/session-owner.ts";
import { setSoloFormat4Enabled, soloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { sharedEntry } from "../bootstrap/wiring/shared-entry.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { changeSet } from "../application/session/change-set.ts";
import { documentIdStamp, editStamp } from "../application/commands/save-stamps.ts";
import { renameTagCommand } from "../application/commands/production-records.ts";
import { appActions } from "../bootstrap/wiring/ports/actions.ts";
import { saveChanges, saveDoc, unsavedChanges, confirmSavedNow } from "../bootstrap/wiring/save-owners.ts";
import { sharedUndoRoute, undoOwner } from "../bootstrap/wiring/undo.ts";
import { documentTransitions } from "../bootstrap/wiring/transition-owners.ts";
import { documentLocation, setHome } from "../bootstrap/wiring/location-owner.ts";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { createSessionCapabilities } from "../application/session/capabilities.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { activeBackend, forceLeaveSharedSession, nativeEditorActive } from "../bootstrap/wiring/shared-session.ts";
import { mountSharedSessionFeature, stopSharedSessionFeature } from "../bootstrap/wiring/shared-startup.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { onPainted } from "../features/rows/render.ts";
import { setTimeout as delay } from "node:timers/promises";
import { soloUndo } from "./_solo-undo.mjs";
import { openSolo } from "./_solo-format4.mjs";
import { LONG_DEMO } from "../starters/index.ts";
import { brollInCell } from "../core/production/broll.ts";
import { scriptCellOf } from "../bootstrap/richtext.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(() => { setSoloFormat4Enabled(null); closeApp(); });

const hook = window.__sharedTest;

function resetToLegacy(rows = [
  { id: "r1", audioText: "Hello", visualText: "Look" },
  { id: "r2", audioText: "There", visualText: "" }
]) {
  setSoloFormat4Enabled(false);
  if (sharedSession() && !hook.leave().ok) forceLeaveSharedSession();
  if (projectedSession() && !sharedSession()) hook.leaveSoloFormat4();
  const allowed = () => ({ allowed: true });
  adoptReplacement(
    migrateRows({ schema: 2, title: "Solo script", rows }),
    createSessionCapabilities("standalone", { edit: allowed, comment: allowed })
  );
}

function typeInCell(cell, text) {
  const selection = window.getSelection();
  const node = cell.firstChild;
  const range = document.createRange();
  const end = node && node.nodeType === 3 ? node.data.length : cell.childNodes.length;
  range.setStart(node ?? cell, end);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  const input = new window.InputEvent("beforeinput", {
    bubbles: true, cancelable: true, inputType: "insertText", data: text
  });
  cell.dispatchEvent(input);
}

test("enterSoloFormat4 rolls back cleanly when a replacement listener throws", t => {
  resetToLegacy();
  t.after(resetToLegacy);
  t.mock.method(console, "error", () => {});
  let armed = true;
  const stop = onDocumentReplaced(() => {
    if (!armed) return;
    armed = false;
    throw new Error("replacement boom");
  });
  t.after(stop);
  const outcome = hook.enterSoloFormat4();
  assert.deepEqual(outcome, { ok: false, reason: "enter-failed" });
  assert.equal(projectedSession(), false);
  assert.equal(nativeEditorActive(), false);
  assert.equal(currentDocument()?.title, "Solo script");
  assert.deepEqual(hook.enterSoloFormat4(), { ok: true });
  assert.deepEqual(hook.leaveSoloFormat4(), { ok: true });
});

test("shared entry takes over solo Format 4 and replacement releases the solo backend", async t => {
  resetToLegacy();
  t.after(resetToLegacy);
  t.mock.method(notices, "show", () => {});
  assert.deepEqual(hook.enterSoloFormat4(), { ok: true });
  assert.equal(nativeEditorActive(), true);
  assert.deepEqual(await hook.enter(), { ok: true });
  assert.equal(sharedSession(), true);
  assert.deepEqual(hook.leave(), { ok: true });
  assert.deepEqual(hook.enterSoloFormat4(), { ok: true });
  assert.equal(projectedSession(), true);
  assert.equal(sharedSession(), false);
  adoptReplacement(migrateRows({ schema: 2, title: "Replaced", rows: [{ id: "r9", audioText: "New", visualText: "" }] }));
  assert.equal(projectedSession(), false);
  assert.equal(nativeEditorActive(), false);
  assert.deepEqual(hook.leaveSoloFormat4(), { ok: false, reason: "not-solo-format4" });
  assert.equal(currentDocument()?.title, "Replaced");
});

test("solo Format 4 Split typing uses the already-shown fast path and schedules throttled production refresh", async t => {
  resetToLegacy();
  t.after(resetToLegacy);
  assert.deepEqual(hook.enterSoloFormat4(), { ok: true });
  let screens = 0;
  const refreshed = [];
  t.after(onPainted(kind => { if (kind === "screen") screens++; }));
  t.after(onRefresh(jobs => { refreshed.push(...jobs); }));
  const cell = document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]');
  assert.ok(cell);
  cell.focus();
  typeInCell(cell, " ");
  assert.equal(screens, 0);
  assert.equal(currentDocument()?.rows[0]?.audioText, "Hello ");
  typeInCell(cell, "world ");
  assert.equal(screens, 0);
  assert.equal(currentDocument()?.rows[0]?.audioText, "Hello world ");
  await delay(250);
  assert.ok(refreshed.includes("production"));
  assert.deepEqual(hook.leaveSoloFormat4(), { ok: true });
});

test("solo Format 4 Writer typing skips full screen and Writer repaints while updating the model and scheduling stats", async t => {
  resetToLegacy();
  t.after(resetToLegacy);
  assert.deepEqual(hook.enterSoloFormat4(), { ok: true });
  const control = writerControls();
  control.openWriter();
  t.after(() => { control.closeWriter(); });
  await Promise.resolve();
  const flow = control.writerFlowControl();
  const repaints = t.mock.method(flow, "repaint");
  let screens = 0;
  const refreshed = [];
  t.after(onPainted(kind => { if (kind === "screen") screens++; }));
  t.after(onRefresh(jobs => { refreshed.push(...jobs); }));
  const root = document.getElementById("writer-doc");
  const beat = root.querySelector('.wr-beat[data-id="r1"]');
  assert.ok(beat);
  root.focus();
  typeInCell(beat, " ");
  typeInCell(beat, "world ");
  assert.equal(screens, 0);
  assert.equal(repaints.mock.callCount(), 0);
  assert.equal(currentDocument()?.rows[0]?.audioText, "Hello world ");
  await delay(250);
  assert.ok(refreshed.includes("production"));
  assert.ok(refreshed.includes("writerStats"));
  control.closeWriter();
  assert.equal(document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]')?.textContent, "Hello world ");
  assert.deepEqual(hook.leaveSoloFormat4(), { ok: true });
});

test("solo Format 4 falls back to full screen paint when typing produces cue markup", t => {
  resetToLegacy([{ id: "r1", audioText: "SFX", visualText: "" }]);
  t.after(resetToLegacy);
  assert.deepEqual(hook.enterSoloFormat4(), { ok: true });
  let screens = 0;
  t.after(onPainted(kind => { if (kind === "screen") screens++; }));
  const cell = document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]');
  assert.ok(cell);
  cell.focus();
  typeInCell(cell, ":");
  assert.ok(screens > 0);
  assert.match(currentDocument()?.rows[0]?.audioText ?? "", /cue/);
  assert.deepEqual(hook.leaveSoloFormat4(), { ok: true });
});

test("shared Format 4 Split and Writer typing use the fast path and update no-gap past empty and break-only beats", async t => {
  resetToLegacy([
    { id: "r1", audioText: "Alpha", visualText: "" },
    { id: "r2", audioText: "", visualText: "" },
    { id: "r2b", audioText: "<br>", visualText: "" },
    { id: "r3", audioText: "Beta", visualText: "" }
  ]);
  t.after(resetToLegacy);
  t.mock.method(notices, "show", () => {});
  assert.deepEqual(await hook.enter(), { ok: true });
  let screens = 0;
  t.after(onPainted(kind => { if (kind === "screen") screens++; }));
  const cell = document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]');
  assert.ok(cell);
  cell.focus();
  typeInCell(cell, " ");
  assert.equal(screens, 0);
  assert.equal(currentDocument()?.rows[0]?.audioText, "Alpha ");
  const control = writerControls();
  control.openWriter();
  t.after(() => { control.closeWriter(); });
  await Promise.resolve();
  const flow = control.writerFlowControl();
  const repaints = t.mock.method(flow, "repaint");
  screens = 0;
  const root = document.getElementById("writer-doc");
  const beat1 = root.querySelector('.wr-beat[data-id="r1"]');
  const beat3 = root.querySelector('.wr-beat[data-id="r3"]');
  assert.ok(beat1 && beat3);
  assert.equal(beat3.classList.contains("no-gap"), true);
  root.focus();
  typeInCell(beat1, "x");
  await delay(50);
  assert.equal(screens, 0);
  assert.equal(repaints.mock.callCount(), 0);
  assert.equal(beat3.classList.contains("no-gap"), false);
  typeInCell(beat1, " ");
  assert.equal(screens, 0);
  assert.equal(repaints.mock.callCount(), 0);
  assert.equal(beat3.classList.contains("no-gap"), true);
  assert.deepEqual(hook.leave(), { ok: true });
});

function soloCell(id, root = "#rows .cell-editable") {
  const cell = document.querySelector(root + '[data-id="' + id + '"][data-field="audioText"]');
  assert.ok(cell);
  return cell;
}

function pressUndo(target, shiftKey = false) {
  target.dispatchEvent(new window.KeyboardEvent("keydown", {
    key: "z", code: "KeyZ", ctrlKey: true, shiftKey, bubbles: true, cancelable: true
  }));
}

const writerOpen = () => !document.getElementById("writer").hidden;

test("solo Format 4 Undo in the Writer takes back its words, then closes it, and Redo opens it again", t => {
  resetToLegacy();
  t.after(resetToLegacy);
  assert.deepEqual(hook.enterSoloFormat4(), { ok: true });
  const control = writerControls();
  control.openWriter();
  t.after(() => { control.closeWriter(); });
  const root = document.getElementById("writer-doc");
  root.focus();
  typeInCell(soloCell("r1", "#writer-doc .wr-beat"), " words ");
  assert.equal(currentDocument()?.rows[0]?.audioText, "Hello words ");
  pressUndo(root);
  assert.equal(currentDocument()?.rows[0]?.audioText, "Hello");
  assert.equal(writerOpen(), true);
  pressUndo(root);
  assert.equal(writerOpen(), false);
  assert.equal(currentDocument()?.rows[0]?.audioText, "Hello");
  pressUndo(document.body, true);
  assert.equal(writerOpen(), true);
  assert.equal(currentDocument()?.rows[0]?.audioText, "Hello");
});

test("solo Format 4 takes a letter whose target range names the end of the beat before", t => {
  resetToLegacy();
  t.after(resetToLegacy);
  assert.deepEqual(hook.enterSoloFormat4(), { ok: true });
  const control = writerControls();
  control.openWriter();
  t.after(() => { control.closeWriter(); });
  const first = soloCell("r1", "#writer-doc .wr-beat"), second = soloCell("r2", "#writer-doc .wr-beat");
  document.getElementById("writer-doc").focus();
  window.getSelection().setBaseAndExtent(second.firstChild, 0, second.firstChild, 0);
  const range = document.createRange();
  range.setStart(first.firstChild, 5);
  range.collapse(true);
  const input = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "Go " });
  Object.defineProperty(input, "getTargetRanges", { value: () => [range] });
  second.dispatchEvent(input);
  assert.deepEqual(currentDocument()?.rows.map(row => row.audioText), ["Hello", "Go There"]);
});

function browserEdit(cell, inputType, data, html, caret) {
  cell.innerHTML = html;
  const node = cell.firstChild?.nodeType === 3 ? cell.firstChild : cell;
  window.getSelection().setBaseAndExtent(node, caret, node, caret);
  cell.dispatchEvent(new window.InputEvent("input", { bubbles: true, cancelable: false, inputType, data }));
}

test("solo Format 4 keeps a deletion or replacement the browser already made, and refuses one that takes a tag", t => {
  const tagged = 'The <span class="tag-anchor" data-tag-cat="prop" data-tag-name="Mug" contenteditable="false">Mug</span>';
  resetToLegacy([
    { id: "r1", audioText: "Hello world", visualText: "" }, { id: "r2", audioText: "There", visualText: "" }, { id: "r3", audioText: tagged, visualText: "" }
  ]);
  t.after(resetToLegacy);
  assert.deepEqual(hook.enterSoloFormat4(), { ok: true });
  const text = index => { soloUndo.flush(); return currentDocument()?.rows[index]?.audioText; };
  const cell = soloCell("r1");
  cell.focus();
  browserEdit(cell, "deleteContentBackward", null, "Hello", 5);
  assert.equal(text(0), "Hello");
  browserEdit(soloCell("r1"), "insertText", "i", "Hi", 2);
  assert.equal(text(0), "Hi");
  soloCell("r2").focus();
  browserEdit(soloCell("r2"), "deleteContentBackward", null, "<br>", 0);
  assert.equal(text(1), "");
  const kept = currentDocument()?.rows[2]?.audioText;
  soloCell("r3").focus();
  browserEdit(soloCell("r3"), "deleteContentBackward", null, "The ", 4);
  assert.equal(text(2), kept);
  assert.ok(soloCell("r3").querySelector(".tag-anchor"));
});

test("stopping the shared-session feature during solo Format 4 lands a legacy standalone owner", t => {
  resetToLegacy();
  t.after(() => {
    mountSharedSessionFeature();
    resetToLegacy();
  });
  assert.deepEqual(hook.enterSoloFormat4(), { ok: true });
  assert.equal(projectedSession(), true);
  assert.equal(nativeEditorActive(), true);
  stopSharedSessionFeature();
  assert.equal(projectedSession(), false);
  assert.equal(nativeEditorActive(), false);
  assert.equal(currentDocument()?.title, "Solo script");
});

function flagged(t) {
  resetToLegacy();
  setSoloFormat4Enabled(true);
  t.after(() => {
    setSoloFormat4Enabled(null);
    setHome("none");
    confirmSavedNow();
    resetToLegacy();
  });
}

test("opt-in opens solo Format 4, rolls back a failed share and lands a shared copy on Format 4", async t => {
  flagged(t);
  const hook = window.__sharedTest;
  t.mock.method(console, "error", () => {});
  t.mock.method(notices, "show", () => {});
  adoptReplacement(migrateRows({ title: "Opt in", rows: [{ id: "r1", audioText: "Before", visualText: "" }] }));
  assert.equal(projectedSession(), true);
  const route = sharedUndoRoute();
  assert.ok(route);
  const cell = document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]');
  cell.focus();
  typeInCell(cell, "x");
  let started = false;
  const result = await sharedEntry().enter(undefined, undefined, undefined, ports => (doc, failed) => {
    const { backend } = openNativeEditor(ports, doc, failed);
    return { ...backend, start() { backend.start(); started = true; throw new Error("shared setup failure"); } };
  });
  assert.equal(started, true);
  assert.equal(result.ok, false);
  assert.equal(projectedSession(), true);
  assert.equal(sharedSession(), false);
  assert.ok(document.querySelector("#rows[data-native-shared-input]"));
  assert.equal(sharedUndoRoute(), route);
  assert.equal(currentDocument().rows[0].audioText, "Beforex");
  assert.equal(route.actions.undo().ok, true);
  assert.equal(currentDocument().rows[0].audioText, "Before");
  assert.deepEqual(await hook.enter(), { ok: true });
  assert.deepEqual(hook.leave(), { ok: true });
  assert.equal(sharedSession(), false);
  assert.equal(projectedSession(), true);
  assert.equal(nativeEditorActive(), true);
  assert.notEqual(sharedUndoRoute(), route);
});

test("opening another script reads the view's size only after the new script is painted", async t => {
  flagged(t);
  adoptReplacement(migrateRows({ title: "First", rows: [{ id: "r1", audioText: "One", visualText: "" }] }));
  await Promise.resolve();
  const reads = [];
  const view = Object.assign(new window.EventTarget(), { scale: 1 });
  Object.defineProperty(view, "height", { get: () => {
    reads.push({ marked: !!document.querySelector("#rows[data-native-shared-input]"), text: document.querySelector("#rows .audio-cell .cell-editable")?.textContent });
    return 800;
  } });
  Object.defineProperty(window, "visualViewport", { configurable: true, value: view });
  t.after(() => { delete window.visualViewport; });
  adoptReplacement(migrateRows({ title: "Second", rows: [{ id: "r1", audioText: "Two", visualText: "" }] }));
  assert.equal(projectedSession(), true);
  assert.deepEqual(reads, []);
  await Promise.resolve();
  assert.deepEqual(reads, [{ marked: true, text: "Two" }]);
});

test("a failed flagged replacement falls back to legacy with the requested document", t => {
  flagged(t);
  const errors = t.mock.method(console, "error", () => {});
  let fail = true;
  t.after(onDocumentReplaced(() => {
    if (fail) { fail = false; throw new Error("setup failure"); }
  }));
  adoptReplacement(migrateRows({ title: "Fallback", rows: [] }));
  assert.equal(currentDocument().title, "Fallback");
  assert.equal(projectedSession(), false);
  assert.equal(nativeEditorActive(), false);
  assert.equal(sharedUndoRoute(), null);
  assert.match(errors.mock.calls[0].arguments[0], /falling back to legacy/);
});

test("solo stamps publish silently and preserve untouched cell bytes", t => {
  flagged(t);
  const html = 'Pour the <span class="tag-anchor" data-tag-cat="prop" data-tag-name="Camera" contenteditable="false">Ca<span class="cmt-anchor" data-cmt="c1">mer</span>a</span> slowly';
  const doc = migrateRows({ schema: 2, title: "Stamp", rows: [{ id: "r1", audioText: html, visualText: "Look" }],
    comments: [{ id: "c1", rowId: "r1", field: "audioText", anchorId: "c1", quotedText: "mer", kind: "anchor", text: "note", replies: [] }] });
  adoptReplacement(doc);
  assert.equal(projectedSession(), true);
  const generation = liveSession().generation(), changes = saveChanges();
  let events = 0, screens = 0;
  t.after(onSessionChange(() => { events++; }));
  t.after(onPainted(kind => { if (kind === "screen") screens++; }));
  const id = "d" + "a".repeat(32);
  assert.equal(stampDocument(documentIdStamp("wrong", id)).kind, "noop");
  assert.equal(stampDocument(documentIdStamp(doc.docId, id)).kind, "applied");
  assert.equal(stampDocument(editStamp({ rev: 12, lastEditedBy: "Jo", lastEditedAt: "2026-01-01" })).kind, "applied");
  assert.equal(currentDocument().docId, id);
  assert.equal(currentDocument().rev, 12);
  assert.equal(currentDocument().lastEditedBy, "Jo");
  assert.equal(currentDocument().rows[0].audioText, html);
  assert.equal(liveSession().generation(), generation);
  assert.equal(saveChanges(), changes);
  assert.equal(events, 0);
  assert.equal(screens, 0);
  assert.equal(sharedUndoRoute().actions.undo().empty, true);
});

test("first save names the live script, ordinary save preserves undo and Save As forks and clears it", async t => {
  flagged(t);
  documentTransitions().startNew({ from: { raw: { title: "Untitled Script", rows: [{ id: "r1", audioText: "Hello", visualText: "" }] } },
    destination: { kind: "none" }, reason: "solo save" });
  documentLocation().markWrittenOut(false);
  const file = createHeldFileHandle({ name: "Headset v3.splitpage", text: "" });
  const copy = createHeldFileHandle({ name: "Copy.splitpage", text: "" });
  const picker = window.showSaveFilePicker;
  t.after(() => { window.showSaveFilePicker = picker; });
  window.showSaveFilePicker = async () => file.handle;
  assert.equal(projectedSession(), true);
  await saveDoc();
  assert.equal(currentDocument().title, "Headset");
  assert.equal(currentDocument().titleVersion, "v3");
  assert.equal(unsavedChanges(), false);
  const route = sharedUndoRoute(), id = currentDocument().docId;
  const cell = document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]');
  cell.focus();
  typeInCell(cell, "x");
  await saveDoc({ force: true });
  const saved = JSON.parse(file.text());
  assert.equal(saved.rows[0].audioText, "Hellox");
  assert.equal(currentDocument().rev, saved.rev);
  assert.equal(unsavedChanges(), false);
  assert.equal(sharedUndoRoute(), route);
  assert.equal(route.actions.undo().ok, true);
  assert.equal(currentDocument().rows[0].audioText, "Hello");
  assert.equal(currentDocument().rev, saved.rev);
  window.showSaveFilePicker = async () => copy.handle;
  await saveDoc({ saveAs: true });
  assert.notEqual(currentDocument().docId, id);
  assert.equal(JSON.parse(copy.text()).docId, currentDocument().docId);
  assert.equal(unsavedChanges(), false);
  assert.equal(route.actions.undo().empty, true);
  assert.equal(route.actions.redo().empty, true);
});

test("solo rollout defaults on and a runtime override wins over storage", t => {
  setSoloFormat4Enabled(null);
  assert.equal(soloFormat4Enabled(), true);
  localStorage.setItem("splitpage-solo-format4", "0");
  assert.equal(soloFormat4Enabled(), false);
  t.after(() => { localStorage.removeItem("splitpage-solo-format4"); setSoloFormat4Enabled(null); });
  window.history.replaceState(null, "", "?solo-format4=1");
  t.after(() => window.history.replaceState(null, "", "/"));
  assert.equal(soloFormat4Enabled(), true);
  localStorage.setItem("splitpage-solo-format4", "1");
  window.history.replaceState(null, "", "?solo-format4=0");
  assert.equal(soloFormat4Enabled(), false);
  window.history.replaceState(null, "", "/");
  assert.equal(soloFormat4Enabled(), true);
  setSoloFormat4Enabled(false);
  assert.equal(soloFormat4Enabled(), false);
});

test("standalone video relinking counts once and registry healing stays silent", t => {
  flagged(t);
  const link = { name: "take.mp4", size: 4, location: { kind: "bundled", name: "take.mp4" } };
  adoptReplacement(migrateRows({ schema: 5, title: "Gallery", rows: [{ id: "r1", audioText: "Hi", visualText: "", imageLinks: [link] }] }));
  const changes = saveChanges();
  const links = [{ name: "take.mp4", path: "/media/take.mp4" }];
  assert.equal(activeBackend().relinkVideoPaths(links), "applied");
  assert.equal(currentDocument().rows[0].imageLinks[0].location.path, links[0].path);
  assert.equal(activeBackend().relinkVideoPaths(links), "unchanged");
  assert.equal(stampDocument({
    name: "stamp-tag-registry",
    plan: () => ({
      changes: changeSet({ docFields: ["productionTags"] }),
      apply: doc => { doc.productionTags.push({ id: "p1", cat: "prop", name: "Camera" }); }
    })
  }).kind, "applied");
  assert.equal(currentDocument().productionTags[0].name, "Camera");
  assert.equal(saveChanges(), changes + 1);
  assert.equal(sharedUndoRoute().actions.undo().empty, true);
});

function findTeaCountingAnchors(t, rows) {
  flagged(t);
  const anchored = new Set(), freeze = Object.freeze;
  const spy = t.mock.method(Object, "freeze", value => {
    if (value?.ydoc && value.projectedCaret) {
      const real = value.projectedCaret;
      value.projectedCaret = (beat, ...rest) => {
        anchored.add(beat);
        return real(beat, ...rest);
      };
    }
    return freeze(value);
  });
  adoptReplacement(migrateRows({ schema: 2, title: "Find", rows }));
  spy.mock.restore();
  assert.equal(projectedSession(), true);
  assert.equal(appActions.invoke("find", "menu").kind, "ran");
  t.after(() => document.getElementById("find-close").click());
  const find = document.getElementById("find-input");
  find.value = "tea";
  find.dispatchEvent(new window.Event("input", { bubbles: true }));
  document.getElementById("replace-input").value = "pot";
  return { anchored, count: () => document.getElementById("find-count").textContent };
}

test("solo Format 4 save with Find open anchors no further match", async t => {
  const file = createHeldFileHandle({ name: "Find.splitpage", text: "" });
  const picker = window.showSaveFilePicker;
  t.after(() => { window.showSaveFilePicker = picker; });
  window.showSaveFilePicker = async () => file.handle;
  const f = findTeaCountingAnchors(t, ["r1", "r2", "r3"].map(id => ({ id, audioText: "tea", visualText: "" })));
  documentLocation().markWrittenOut(false);
  assert.deepEqual([...f.anchored], ["r1"]);
  const rev = currentDocument().rev;
  await saveDoc();
  assert.notEqual(currentDocument().rev, rev);
  assert.deepEqual([...f.anchored], ["r1"]);
});

test("solo Format 4 Replace all takes the right words after a tag rename moved them", async t => {
  const tagged = name => `tea <span class="tag-anchor" data-tag-cat="prop" data-tag-name="${name}" contenteditable="false">${name}</span> tea`;
  const f = findTeaCountingAnchors(t, [{ id: "r1", audioText: tagged("Mug"), visualText: "" }, { id: "r2", audioText: "tea", visualText: "" }]);
  assert.equal(f.count(), "1 of 3");
  const renamed = liveSession().run(renameTagCommand({ cat: "prop", name: "Mug" }, "Very tall mug",
    () => ({ blocked: false, cascade: [], rewrites: [{ rowId: "r1", field: "audioText", html: tagged("Very tall mug") }] }),
    { clock: { nowIso: () => "2026-12-23T00:00:00.000Z" }, editor: { name: () => "Test" } }));
  assert.equal(renamed.kind, "applied");
  assert.deepEqual([...f.anchored], ["r1"]);
  await delay(0);
  document.getElementById("find-replace-all").click();
  assert.deepEqual(currentDocument().rows.map(row => row.audioText.replace(/<[^>]*>/g, "")), ["pot Very tall mug pot", "pot"]);
});

for (const format4 of [false, true]) for (const [needle, count, shot] of [["the", 196, "bs_ld_01"], ["and", 61, "bs_ld_05"]]) {
  test(`${format4 ? "Format 4" : "legacy"} Replace all replaces "${needle}" in the demo, including B-roll descriptions`, t => {
    resetToLegacy();
    setSoloFormat4Enabled(format4);
    adoptReplacement(migrateRows(structuredClone(LONG_DEMO.state)));
    t.after(() => {
      document.getElementById("find-close").click();
      resetToLegacy();
    });
    assert.equal(nativeEditorActive(), format4);
    const view = () => currentDocument().rows.map(({ audioText, visualText }) => [audioText, visualText]);
    const before = view();
    const shots = () => currentDocument().brollShots.map(({ id, name, desc }) => ({ id, name, desc }));
    const priorShots = shots();
    assert.equal(appActions.invoke("find", "menu").kind, "ran");
    const input = document.getElementById("find-input");
    input.value = needle;
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    assert.equal(document.getElementById("find-count").textContent, `1 of ${count}`);
    document.getElementById("replace-input").value = "XYZ";
    document.getElementById("find-replace-all").click();
    const description = currentDocument().rows.find(row => row.visualText.includes(shot)).visualText;
    assert.match(description, new RegExp(`data-broll-id="${shot}"[^>]*>B-roll:</span>[^<]*XYZ`));
    assert.equal((view().flat().join(" ").match(/XYZ/g) ?? []).length, count);
    const editedShots = view().flatMap(([, visual]) => brollInCell(scriptCellOf(visual))).filter(({ name, desc }) => (name + desc).includes("XYZ"));
    assert.ok(editedShots.length > 1);
    for (const entry of editedShots) assert.deepEqual(shots().find(({ id }) => id === entry.id), entry);
    document.getElementById("find-close").click();
    if (format4) assert.equal(soloUndo.undo().ok, true);
    else undoOwner().undo();
    assert.deepEqual(view(), before);
    assert.deepEqual(shots(), priorShots);
  });
}

test("Format 4 Replace updates an existing shot description in the same undo step", t => {
  const key = '<span class="broll-key" data-broll-id="S1" contenteditable="false">B-roll:</span>';
  const visualText = key + " Wide<br>Close on the cup";
  openSolo(t, {
    schema: 5, title: "Shot", paragraphsDecided: true,
    rows: [{ id: "r1", visualText, audioText: "" }],
    brollShots: [{ id: "S1", name: "Wide", desc: "Close on the cup", origin: "script" }]
  });
  assert.equal(appActions.invoke("find", "menu").kind, "ran");
  const close = () => document.getElementById("find-close").click();
  t.after(close);
  const input = document.getElementById("find-input");
  input.value = "cup";
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  document.getElementById("replace-input").value = "pot";
  document.getElementById("find-replace").click();
  assert.deepEqual([currentDocument().rows[0].visualText, currentDocument().brollShots[0].desc],
    [key + " Wide<br>Close on the pot", "Close on the pot"]);
  close();
  assert.equal(soloUndo.undo().ok, true);
  assert.deepEqual([currentDocument().rows[0].visualText, currentDocument().brollShots[0].desc], [visualText, "Close on the cup"]);
});
