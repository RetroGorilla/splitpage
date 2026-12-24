import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { after, test as nodeTest } from "node:test";
import { bootApp, closeApp, rewireRunningApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { menuItem } from "./_row-menu.mjs";
import { restoreDesktop, useDesktopForTest } from "../adapters/desktop/desktop-port.ts";
import { makeFakeDesktopBackend } from "../adapters/desktop/fake-desktop.ts";
import { REFRESH_TIMING } from "../application/session/effects.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { SCHEMA_VERSION } from "../core/document/fields.ts";
import { mintTagId } from "../core/document/tags.ts";
import { productionFootage } from "../bootstrap/wiring/broll.ts";
import { showFlowStep } from "../bootstrap/wiring/flow.ts";
import { startNewScript } from "../bootstrap/wiring/file-menu-controls.ts";
import { setHome } from "../bootstrap/wiring/location-owner.ts";
import { clearProductionSelection } from "../bootstrap/wiring/production-editing-owners.ts";
import { openUnsavedCopy } from "../bootstrap/wiring/drafts.ts";
import { historyPanelControls } from "../bootstrap/wiring/history-panel.ts";
import { openBoxNames, writeOpenBoxes } from "../bootstrap/wiring/ports/open-boxes.ts";
import { posToDom } from "../features/common/cell-dom.ts";
import { importControls } from "../bootstrap/wiring/imports.ts";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { restoreMergeSnapshot } from "../bootstrap/wiring/session-merge.ts";
import { keepSnapshot } from "../bootstrap/wiring/transition-owners.ts";
import { notifiedUndo, undoControl } from "../bootstrap/wiring/ports/editing.ts";
import { clipboard, notices } from "../bootstrap/wiring/ports/effects.ts";
import { panelControl } from "../bootstrap/wiring/ports/panels.ts";
import { tagPanelState } from "../bootstrap/wiring/ports/production.ts";
import { transitions } from "../bootstrap/wiring/ports/transitions.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { closeWorkspace, openWorkspace, openWorkspaceInspector } from "../bootstrap/wiring/ports/workspace.ts";
import { autoSavePolicy, confirmSavedNow, openBoxes, saveBusy, saveDoc, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { adoptReplacement, currentDocument, onDocumentReplaced, onSessionChange, projectedSession, sharedRecoverySession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { setSoloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { closeBrollPage, openBrollPage, openBrollPanel } from "../features/broll/panel.ts";
import { openCommentsPanel, setCommentFilterMode } from "../features/comments/comments.ts";
import { openGearPanel, openProductionPanel, renderProduction } from "../features/tags/panels.ts";

// why: one process took four minutes, longer than a whole CI shard, so two each run one half, in the order written.
const half = Number(new URL(import.meta.url).searchParams.get("half") ?? 0);
assert.ok(existsSync(new URL("./open-boxes-app-second-half.test.mjs", import.meta.url)), "the other half of these cases has no file");
let part = 0;
const test = (...args) => { if (part === half) nodeTest(...args); };

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.HTMLCanvasElement.prototype.getContext = () => null;
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);
after(() => { setSoloFormat4Enabled(null); });

const hook = window.__sharedTest;
const elsewhere = document.body.appendChild(document.createElement("button"));
const redrawn = () => new Promise(resolve => setTimeout(resolve, REFRESH_TIMING.idleMs + 20));
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
const find = selector => document.querySelector(selector);
const need = selector => { const el = find(selector); assert.ok(el, selector); return el; };
const click = selector => need(selector).click();
async function until(done, what) {
  for (let i = 0; i < 400 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.ok(done(), what);
}

const label = (cat, name) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}" contenteditable="false">${name}</span>`;
const script = title => ({ schema: 2, title, paragraphsDecided: true,
  rows: [
    { id: "r1", audioText: "One two three", visualText: `A ${label("prop", "Mug")} ${label("vfx", "Logo")}`, status: "todo", lengthSeconds: 5 },
    { id: "r2", audioText: "Four five six", visualText: '<span class="broll-key" data-broll-id="b2" contenteditable="false">B-roll:</span> Dock', status: "todo" }
  ],
  sections: [{ id: "H1", name: "Open", firstSceneId: "r1" }],
  people: [{ id: "p1", name: "Ann" }],
  productionTags: [{ id: "t_mug", cat: "prop", name: "Mug", owner: "", notes: "Blue", status: "needed" },
    { id: "t_lens", cat: "gear", name: "Lens", owner: "", notes: "", status: "needed" },
    { id: "t_logo", cat: "vfx", name: "Logo", owner: "", notes: "Blue", path: "old/logo.png", status: "needed" }],
  brollShots: [{ id: "b1", name: "City", origin: "list", status: "unshot", notes: "Blue", location: "Pier" }],
  packaging: { thumbnails: [{ id: "K1", imageRef: { sha256: "a".repeat(64), width: 4, height: 3, mime: "image/png" }, name: "Cover", note: "Blue" }],
    titles: [{ id: "T1", text: "Best mugs" }], pairs: [] }
});

const ENGINES = [
  { name: "a solo script", start: () => { setSoloFormat4Enabled(true); }, check: () => { assert.ok(projectedSession() && !sharedSession()); } },
  { name: "a solo script on the old engine", start: () => { setSoloFormat4Enabled(false); }, check: () => { assert.ok(!projectedSession()); } },
  { name: "a shared script", shared: true, start: () => { setSoloFormat4Enabled(true); }, check: () => { assert.ok(sharedSession()); } }
];
const SHARED = ENGINES[2];
const SOLO = ENGINES.filter(engine => !engine.shared);

async function open(t, engine, doc = script("Open boxes")) {
  engine.start();
  clearProductionSelection();
  adoptReplacement(migrateRows(doc));
  const show = t.mock.method(notices, "show", () => {});
  if (engine.shared) assert.deepEqual(await hook.enter(), { ok: true });
  engine.check();
  let file = null;
  if (!engine.shared) {
    file = createHeldFileHandle({ name: "Boxes.splitpage", text: "" });
    setHome("file", { handle: file.handle, format: "splitpage", name: "Boxes.splitpage" });
    confirmSavedNow();
    setAutoSaveEnabled(true);
  }
  const timing = autoSavePolicy().timing, { idle, max } = timing;
  t.after(async () => {
    Object.assign(timing, { idle, max });
    autoSavePolicy().clear();
    if (!engine.shared) setAutoSaveEnabled(false);
    tagPanelState.setTagRenaming(null);
    tagPanelState.setTagAddingPerson(null);
    tagPanelState.setTagExpanded(null);
    document.activeElement?.blur?.();
    closeBrollPage();
    closeWorkspace();
    showFlowStep("split");
    if (sharedSession()) { hook.leave(); await settle(); }
    setHome("none");
    adoptReplacement(migrateRows({ title: "Between", rows: [{ id: "z" }] }));
    confirmSavedNow();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  return { file, show, timing };
}

function press(key, init = {}) {
  const target = document.activeElement ?? document.body;
  const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}
const ctrlS = () => press("s", { ctrlKey: true, code: "KeyS" });
function pressEnter(selector) {
  const { form } = need(selector);
  if (!press("Enter").defaultPrevented) form?.requestSubmit();
}

function put(box, from = box.value.length, to = from) {
  box.focus();
  box.setSelectionRange(from, to);
}

function type(text) {
  for (const letter of text) {
    const box = document.activeElement;
    assert.ok(box?.matches("input, textarea"), "typing goes into a box, not " + box?.outerHTML?.slice(0, 80));
    box.dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: letter }));
    box.setRangeText(letter, box.selectionStart, box.selectionEnd, "end");
    box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: letter }));
  }
}

function eraseTo(text) {
  const box = document.activeElement, inputType = "deleteContentBackward";
  while (box.value.length > text.length) {
    const before = box.value;
    box.dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType }));
    box.setRangeText("", box.value.length - 1, box.value.length, "end");
    box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType }));
    if (box.value.length >= before.length) return;
  }
}

const tagOf = (doc, id) => doc.productionTags.find(tag => tag?.id === id);
const shotOf = (doc, id = "b1") => doc.brollShots.find(shot => shot.id === id);
const scriptShot = doc => doc.rows[1].visualText.replace(/<[^>]*>/g, "").replace("B-roll:", "").trim();
const names = list => list.map(item => item.name);
const production = key => { openProductionPanel(); click('#production-modes [data-group="cat"]'); tagPanelState.setTagExpanded(key); renderProduction(); };
const brollInspector = () => { openWorkspace("production", "broll"); openWorkspaceInspector("b1"); };
const packaging = async () => { showFlowStep("packaging"); await settle(); need("#workspace .pk-board"); };

const NOTES = [
  { name: "the B-roll sheet Notes", keepsBoth: true, box: '#workspace .broll-sheet-notes-input[data-id="b1"]', show: () => { openWorkspace("production", "broll"); },
    read: doc => shotOf(doc).notes, peer: text => hook.nativePeer.registry({ kind: "set", collection: "shots", ids: ["b1"], fields: { notes: text } }), escape: true },
  { name: "the B-roll side panel Notes", keepsBoth: true, box: "#workspace .broll-insp-notes", show: brollInspector,
    read: doc => shotOf(doc).notes, peer: text => hook.nativePeer.registry({ kind: "set", collection: "shots", ids: ["b1"], fields: { notes: text } }) },
  { name: "the B-roll list Note", keepsBoth: true, box: '#broll-panel .broll-notes-input[data-id="b1"]', show: () => { openBrollPanel(); productionFootage.open("b1"); },
    read: doc => shotOf(doc).notes, peer: text => hook.nativePeer.registry({ kind: "set", collection: "shots", ids: ["b1"], fields: { notes: text } }) },
  { name: "the thumbnail note", box: '#workspace .pk-tile[data-id="K1"] .pk-tile-note', show: packaging, keepsBoth: true,
    read: doc => doc.packaging.thumbnails[0].note, peer: text => hook.nativePeer.packaging({ kind: "thumbnailNote", id: "K1", note: text }) }
];

const NAMES = [
  { name: "the B-roll side panel shot name", box: "#workspace .broll-insp-rename-input", enter: true, start: "City", empty: "City",
    show: () => { brollInspector(); click('#workspace [data-act="rename"]'); }, read: doc => shotOf(doc).name },
  { name: "the B-roll list location", box: '#broll-panel .broll-loc-input[data-id="b1"]', enter: true, start: "Pier", empty: "",
    show: () => { openBrollPanel(); productionFootage.open("b1"); click('#broll-panel [data-action="broll-loc-edit"][data-id="b1"]'); }, read: doc => shotOf(doc).location ?? "" },
  { name: "the B-roll side panel name of a shot in the script", box: "#workspace .broll-insp-rename-input", enter: true, start: "Dock", empty: "Dock",
    show: () => { openWorkspace("production", "broll"); openWorkspaceInspector("b2"); click('#workspace [data-act="rename"]'); }, read: scriptShot },
  { name: "the B-roll list name of a shot in the script", box: '#broll-panel .broll-rename-input[data-id="b2"]', enter: true, start: "Dock", empty: "Dock",
    show: () => { openBrollPanel(); productionFootage.open("b2"); click('#broll-panel [data-action="broll-menu"][data-id="b2"]'); click('#broll-panel [data-action="broll-rename"][data-id="b2"]'); }, read: scriptShot },
  { name: "the tag side panel name", box: '#workspace .tag-insp [data-field="rename"]', enter: true, start: "Lens", empty: "Lens",
    show: () => { openWorkspace("production", "items"); openWorkspaceInspector("gear lens"); click('#workspace .tag-insp [data-act="rename"]'); }, read: doc => tagOf(doc, "t_lens").name },
  { name: "the Production item name", box: "#production-list .tag-rename-input", enter: true, start: "Lens", empty: "Lens",
    show: () => { production("gear lens"); tagPanelState.setTagRenaming("gear lens"); renderProduction(); }, read: doc => tagOf(doc, "t_lens").name },
  { name: "the scene name", box: '#rows [data-section-id="H1"] .section-rename input', start: "Open", empty: "Open",
    show: () => { click('#rows [data-section-id="H1"] .section-name'); }, read: doc => doc.sections[0].name },
  { name: "the packaging title", box: '#workspace .pk-title[data-id="T1"] .pk-title-text', start: "Best mugs", empty: "Best mugs",
    show: packaging, read: doc => doc.packaging.titles[0].text },
  { name: "the thumbnail name", box: '#workspace .pk-tile[data-id="K1"] .pk-tile-name', start: "Cover", empty: "",
    show: packaging, read: doc => doc.packaging.thumbnails[0].name }
];

const ADDS = [
  { name: "the B-roll sheet new shot", box: "#workspace .broll-sheet-add-input",
    show: () => { openWorkspace("production", "broll"); click("#workspace .broll-sheet-add"); }, read: doc => names(doc.brollShots), had: ["City", "Dock"] },
  { name: "the B-roll side panel new prop", record: true, box: "#workspace .broll-insp-prop-input", show: brollInspector, read: doc => names(shotOf(doc).props ?? []), had: [] },
  { name: "the B-roll list new shot", box: "#broll-add-input", show: () => { openBrollPanel(); }, read: doc => names(doc.brollShots), had: ["City", "Dock"] },
  { name: "the B-roll list new prop", record: true, box: '#broll-panel .broll-prop-input[data-id="b1"]', show: () => { openBrollPanel(); productionFootage.open("b1"); }, read: doc => names(shotOf(doc).props ?? []), had: [] },
  { name: "the Production new person", box: '#production-list .tag-person-input[data-key="prop mug"]',
    show: () => { production("prop mug"); click('#production-list [data-action="tag-person-new"][data-key="prop mug"]'); }, read: doc => names(doc.people), had: ["Ann"] },
  { name: "the Crew new person", box: "#workspace .sheet-person-name",
    show: () => { openWorkspace("production", "people"); click('#workspace [data-add="start"]'); }, read: doc => names(doc.people), had: ["Ann"] },
  { name: "the Overview new crew member", box: "#workspace [data-ov-crew-form] .sheet-person-name",
    show: () => { openWorkspace("production", "overview"); click('#workspace [data-ov-crew="start"]'); }, read: doc => names(doc.people), had: ["Ann"] },
  { name: "the Packing new item", record: true, box: "#workspace .sheet-add-name",
    show: () => { openWorkspace("production", "packing"); click('#workspace [data-add="start"]'); }, read: doc => names(doc.productionTags.filter(tag => tag.cat === "gear")), had: ["Lens"] },
  { name: "the Post new item", record: true, box: "#workspace .sheet-add-name",
    show: () => { openWorkspace("post", "assets"); click('#workspace [data-add="start"]'); }, read: doc => names(doc.productionTags.filter(tag => tag.cat === "vfx")), had: ["Logo"] },
  { name: "the packaging new title", box: "#workspace .pk-title-input", show: packaging, read: doc => doc.packaging.titles.map(title => title.text), had: ["Best mugs"] }
];

let restores = 0xb0;
const saved = file => JSON.parse(new TextDecoder().decode(file.commits.at(-1).bytes));
const headerSays = () => need("#btn-save").getAttribute("data-status");

async function saveWith(opened, engine, act) {
  const before = opened.file?.commits.length;
  assert.equal(act().defaultPrevented, true, "the app took the Save key");
  if (engine.shared) { await settle(); return; }
  await until(() => opened.file.commits.length > before && !saveBusy(), "the file was written");
  await settle();
}

for (const engine of ENGINES) for (const c of [...NOTES, ...NAMES]) {
  test(`Ctrl+S writes the words still in ${c.name} and leaves the cursor in them, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    await c.show();
    const start = need(c.box).value;
    assert.equal(start, c.start ?? "Blue");
    put(need(c.box), 1);
    type("xy");
    const typed = start[0] + "xy" + start.slice(1);
    assert.equal(c.read(currentDocument()), start, "held in the box until Save or a pause");
    assert.equal(unsavedChanges(), true);
    assert.equal(headerSays(), "Unsaved changes");

    await saveWith(opened, engine, ctrlS);
    assert.equal(c.read(currentDocument()), typed);
    if (opened.file) assert.equal(c.read(saved(opened.file)), typed, "the file has the words");
    if (engine.shared) assert.equal(c.read(hook.read().peer), typed, "the co-writer has the words");
    assert.equal(unsavedChanges(), false);
    assert.notEqual(headerSays(), "Unsaved changes");
    assert.equal(document.activeElement, need(c.box));
    assert.equal(need(c.box).value, typed);
    assert.deepEqual([need(c.box).selectionStart, need(c.box).selectionEnd], [3, 3]);

    type("z");
    if (c.enter) pressEnter(c.box); else elsewhere.focus();
    await settle();
    assert.equal(c.read(currentDocument()), start[0] + "xyz" + start.slice(1), "typing went on where it was");
  });
}

for (const engine of ENGINES) for (const c of ADDS) {
  test(`Ctrl+S adds what stands in ${c.name} once and leaves the empty box open, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    await c.show();
    put(need(c.box));
    type("Zed");
    assert.deepEqual(c.read(currentDocument()), c.had);
    assert.equal(unsavedChanges(), true);
    assert.equal(headerSays(), "Unsaved changes");

    await saveWith(opened, engine, ctrlS);
    const added = c.read(currentDocument());
    assert.deepEqual([...added].sort(), [...c.had, "Zed"].sort());
    if (opened.file) assert.deepEqual(c.read(saved(opened.file)), added, "the file has it");
    assert.equal(unsavedChanges(), false);
    assert.equal(document.activeElement, need(c.box));
    assert.equal(need(c.box).value, "");
    ctrlS();
    await settle();
    assert.deepEqual(c.read(currentDocument()), added, "a second Save adds nothing");
  });
}

for (const engine of ENGINES) {
  test(`Ctrl+S names a new scene, and the box goes on as its name, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    const scenes = doc => names(doc.sections);
    menuItem("r2", "add-section").click();
    type("Clse");
    put(need("#rows .section-rename input"), 2);
    assert.deepEqual(scenes(currentDocument()), ["Open"]);
    assert.equal(unsavedChanges(), true);
    await saveWith(opened, engine, ctrlS);
    assert.deepEqual(scenes(currentDocument()), ["Open", "Clse"]);
    const box = need("#rows .section-header .section-rename input");
    assert.equal(document.activeElement, box);
    assert.deepEqual([box.value, box.selectionStart], ["Clse", 2]);
    type("o");
    press("Enter");
    box.form.requestSubmit();
    await settle();
    assert.deepEqual(scenes(currentDocument()), ["Open", "Close"]);
  });

  test(`Ctrl+S sets the length in an open length box, and one that is no length stays unsaved, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    const lengths = () => currentDocument().rows[0].lengthSeconds;
    click('#rows .row-read[data-id="r1"]');
    const box = need("#rows .row-read-input");
    box.select();
    type("1:30");
    assert.equal(lengths(), 5);
    assert.equal(unsavedChanges(), true);
    await saveWith(opened, engine, ctrlS);
    assert.equal(lengths(), 90);
    assert.equal(unsavedChanges(), false);
    assert.equal(document.activeElement, need("#rows .row-read-input"));
    assert.equal(need("#rows .row-read-input").value, "1:30");
    type("x");
    opened.show.mock.resetCalls();
    ctrlS();
    await settle();
    assert.equal(lengths(), 90);
    assert.equal(unsavedChanges(), true, "the words are still only in the box");
    assert.match(opened.show.mock.calls[0].arguments[0], /isn.t a length/);
    assert.equal(need("#rows .row-read-input").value, "1:30x");
    press("Escape");
    assert.equal(lengths(), 90);
    assert.equal(unsavedChanges(), false);
  });

  test(`a pause writes typed notes as one step and keeps the cursor, and never a half-typed name or a new entry, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    Object.assign(opened.timing, { idle: 30, max: 5000 });
    // why: a repaint still due from opening the script writes the list's half-typed location, as it always did
    await redrawn();
    for (const c of [...NAMES, ...ADDS]) {
      await c.show();
      const before = JSON.stringify(c.read(currentDocument()));
      put(need(c.box));
      type("Ze");
      const typed = need(c.box).value;
      await new Promise(resolve => setTimeout(resolve, 60));
      await settle();
      assert.equal(JSON.stringify(c.read(currentDocument())), before, c.name);
      assert.equal(need(c.box).value, typed, c.name);
      assert.equal(document.activeElement, need(c.box), c.name + " is still open");
      assert.equal(unsavedChanges(), true, c.name);
      need(c.box).value = need(c.box).defaultValue;
      need(c.box).dispatchEvent(new window.InputEvent("input", { bubbles: true }));
      press("Escape");
      document.activeElement?.blur();
      await settle();
    }
    for (const c of NOTES) {
      await c.show();
      const start = c.read(currentDocument()), commits = opened.file?.commits.length;
      put(need(c.box), 1);
      type("xy");
      const typed = start[0] + "xy" + start.slice(1);
      await until(() => c.read(currentDocument()) === typed, c.name + " was written after the pause");
      if (opened.file) await until(() => opened.file.commits.length > commits && !saveBusy(), c.name + " reached the file");
      await settle();
      assert.equal(unsavedChanges(), false, c.name);
      assert.equal(document.activeElement, need(c.box), c.name);
      assert.equal(need(c.box).value, typed, c.name);
      assert.deepEqual([need(c.box).selectionStart, need(c.box).selectionEnd], [3, 3], c.name);
      notifiedUndo.undo();
      await settle();
      assert.equal(c.read(currentDocument()), start, c.name + ": one Undo takes the typed words back");
      await until(() => need(c.box).value === start, c.name + " shows it");
      if (!c.escape) { need(c.box).blur(); continue; }
      put(need(c.box), 1);
      type("q");
      await until(() => c.read(currentDocument()) !== start, c.name + " was written again");
      type("r");
      press("Escape");
      await settle();
      assert.equal(c.read(currentDocument()), start, c.name + ": Escape takes back what the pause wrote too");
    }
  });

  test(`Save leaves nothing unsaved when the script tidies the spaces in a name, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    const save = async () => {
      ctrlS();
      if (opened.file) await until(() => !saveBusy(), "saved");
      await settle();
    };
    for (const c of [...NOTES, ...NAMES]) {
      await c.show();
      await redrawn();
      put(need(c.box));
      type(" ");
      await save();
      assert.equal(unsavedChanges(), false, c.name + ": a space at the end is no change");
      if (NOTES.includes(c)) { document.activeElement.blur(); continue; }
      type("to  go ");
      await save();
      assert.match(c.read(currentDocument()), /^[A-Z][a-z ]+ to {1,2}go$/, c.name);
      assert.equal(unsavedChanges(), false, c.name);
      assert.equal(document.activeElement, need(c.box), c.name);
      press("Escape");
      document.activeElement?.blur();
      notifiedUndo.undo();
      await settle();
      assert.equal(c.read(currentDocument()), c.start, c.name + ": one Undo takes the name back");
    }
    await packaging();
    put(need(box("the packaging title").box), 4);
    type(" ");
    ctrlS();
    await settle();
    assert.equal(unsavedChanges(), false, "one space more in a title is no change");
  });

  test(`Save leaves an emptied name as leaving the box does, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    for (const c of NAMES) {
      await c.show();
      const box = need(c.box);
      box.select();
      box.setRangeText("");
      box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
      ctrlS();
      if (opened.file) await until(() => !saveBusy(), "saved");
      await settle();
      assert.equal(c.read(currentDocument()), c.empty, c.name);
      assert.equal(unsavedChanges(), false, c.name);
      if (find(c.box)) assert.equal(need(c.box).value, c.empty, c.name);
      press("Escape");
      document.activeElement?.blur();
      await settle();
    }
  });
}

const box = name => [...NOTES, ...NAMES, ...ADDS].find(c => c.name === name);
const LEAVING = ["the B-roll sheet Notes", "the scene name", "the Crew new person", "the packaging new title", "the thumbnail note"].map(box);
const holds = (c, value) => Array.isArray(value) ? value.includes("Zed") : value.endsWith("Zed");

for (const engine of ENGINES) for (const c of LEAVING) {
  test(`New script keeps the words still in ${c.name} in the script it leaves, in ${engine.name}`, async t => {
    await open(t, engine);
    await c.show();
    put(need(c.box));
    type("Zed");
    let last = null;
    t.after(onSessionChange(() => { if (currentDocument()?.title === "Open boxes") last = c.read(currentDocument()); }));
    let replaced = false;
    t.after(onDocumentReplaced(() => { replaced = true; }));
    for (let i = 0; i < 20 && !replaced; i++) { startNewScript(); await settle(); }
    assert.equal(replaced, true, "the new script opened");
    assert.ok(last && holds(c, last), "written before the script was replaced: " + JSON.stringify(last));
    assert.equal(JSON.stringify(currentDocument()).includes("Zed"), false, "nothing reached the new script");
    assert.equal(document.querySelector(c.box)?.value.includes("Zed") ?? false, false);
  });

  test(`closing the tab asks first and hands the words in ${c.name} to the draft, in ${engine.name}`, async t => {
    await open(t, engine);
    await c.show();
    const asked = () => !window.dispatchEvent(new window.Event("beforeunload", { cancelable: true }));
    if (!engine.shared) assert.equal(asked(), false);
    put(need(c.box));
    type("Zed");
    if (!engine.shared) assert.equal(asked(), true);
    window.dispatchEvent(new window.Event("pagehide"));
    await null;
    assert.ok(holds(c, c.read(currentDocument())));
  });
}

for (const c of LEAVING) {
  test(`sharing a script keeps the words still in ${c.name}`, async t => {
    await open(t, ENGINES[0]);
    await c.show();
    put(need(c.box));
    type("Zed");
    assert.deepEqual(await hook.enter(), { ok: true });
    assert.ok(holds(c, c.read(hook.read().peer)), "the co-writer got them");
  });

  test(`leaving a shared script keeps the words still in ${c.name}`, async t => {
    await open(t, SHARED);
    await c.show();
    put(need(c.box));
    type("Zed");
    hook.leave();
    await settle();
    assert.equal(sharedSession(), false);
    assert.ok(holds(c, c.read(currentDocument())));
  });
}

for (const engine of SOLO) {
  test(`a recovered draft leaves the words still in a box in the script it replaces, in ${engine.name}`, async t => {
    await open(t, engine);
    const c = box("the scene name");
    c.show();
    put(need(c.box));
    type("Zed");
    let last = null;
    t.after(onSessionChange(() => { if (currentDocument()?.title === "Open boxes") last = c.read(currentDocument()); }));
    transitions.recover({ from: { document: migrateRows(script("Recovered")) }, reason: "test", destination: { kind: "none", detail: null }, baseline: null, detached: false, writtenOut: false });
    assert.equal(currentDocument().title, "Recovered");
    assert.equal(last, "OpenZed");
    assert.equal(c.read(currentDocument()), "Open");
  });
}

const holding = doc => JSON.stringify(doc).includes("Zed");
const written = ({ rows, sections, people, productionTags, brollShots, packaging }) =>
  JSON.stringify({ rows: rows.map(row => [row.id, row.audioText, row.visualText, row.lengthSeconds]), sections, people: names(people),
    tags: names(productionTags), notes: productionTags.map(tag => tag.notes), shots: brollShots.map(shot => [shot.name, shot.notes, shot.location ?? ""]),
    props: brollShots.map(shot => names(shot.props ?? [])), packaging });

async function chosenVersion() {
  const ticket = historyOwner().captureSnapshot("The chosen version", currentDocument(), { allowSeedSkip: false });
  assert.equal((await ticket.done).stored, true);
  return ticket.id;
}

async function versions(label) {
  const docId = currentDocument().docId;
  const { entries } = await historyOwner().listDocHistory(docId);
  return Promise.all(entries.filter(entry => entry.label.startsWith(label))
    .map(async entry => ({ id: entry.id, doc: JSON.parse((await historyOwner().getHistorySnapshot({ docId, id: entry.id })).stateJson) })));
}

for (const engine of SOLO) for (const c of [...NOTES, ...NAMES, ...ADDS]) for (const focus of ["in the box", "elsewhere", "in Version history"]) {
  test(`restoring a version first writes the words still in ${c.name} with the cursor ${focus}, in ${engine.name}`, async t => {
    await open(t, engine, { ...script("Open boxes"), docId: "d" + (++restores).toString(16).padStart(32, "0") });
    const chosen = await chosenVersion();
    const before = written(currentDocument());
    await c.show();
    put(need(c.box));
    type("Zed");
    if (focus === "elsewhere") elsewhere.focus();
    if (focus === "in Version history") historyPanelControls().openHistoryPanel();
    await settle();
    const full = t.mock.method(historyOwner(), "captureSnapshot", () => ({ id: "s1", docId: "", done: Promise.resolve({ stored: false }) }));
    assert.equal(await restoreMergeSnapshot(chosen, { local: true }), "no-backup");
    full.mock.restore();
    assert.ok(holding(c.read(currentDocument())), "the words are written before the copy is taken");
    // why: on Format 4 undoing a new Production item keeps its record in the list, also after a plain Enter
    if (!(c.record && projectedSession())) {
      notifiedUndo.undo();
      await settle();
      assert.equal(written(currentDocument()), before, "the words are one undo step of their own");
      if (projectedSession()) sharedUndoRoute().replay("redo"); else undoControl.redo();
      await settle();
      assert.ok(holding(c.read(currentDocument())));
    }

    assert.equal(await restoreMergeSnapshot(chosen, { local: true }), "restored");
    await settle();
    assert.equal(written(currentDocument()), before, "the chosen version is back exactly");
    const [backup] = await versions("Before restoring");
    assert.ok(holding(c.read(backup.doc)), "the copy taken first has the words");
    assert.equal(await restoreMergeSnapshot(backup.id, { local: true }), "restored");
    await settle();
    assert.ok(holding(c.read(currentDocument())), "undoing the restore brings the words back");
  });
}

function typeNoLength() {
  click('#rows .row-read[data-id="r1"]');
  need("#rows .row-read-input").select();
  type("Zed");
}

for (const engine of SOLO) {
  test(`words that cannot be written stop a restore and stay in their box, in ${engine.name}`, async t => {
    await open(t, engine, { ...script("Open boxes"), docId: "d" + (++restores).toString(16).padStart(32, "0") });
    const chosen = await chosenVersion();
    typeNoLength();
    const before = currentDocument();
    assert.equal(await restoreMergeSnapshot(chosen, { local: true, force: true }), "open-box");
    assert.equal(currentDocument(), before);
    assert.equal(need("#rows .row-read-input").value, "Zed");
    assert.deepEqual(await versions("Before restoring"), []);
    press("Escape");
    assert.equal(await restoreMergeSnapshot(chosen, { local: true }), "restored");
  });

  test(`a kept copy is not opened over words that cannot be written, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    typeNoLength();
    opened.show.mock.resetCalls();
    assert.equal(openUnsavedCopy(migrateRows(script("Kept")), "Before opening", "Opened."), false);
    assert.equal(currentDocument().title, "Open boxes");
    assert.equal(need("#rows .row-read-input").value, "Zed");
    press("Escape");
    assert.equal(openUnsavedCopy(migrateRows(script("Kept")), "Before opening", "Opened."), true);
    assert.equal(currentDocument().title, "Kept");
  });

  test(`the copy kept before a reload has the words still in a box, in ${engine.name}`, async t => {
    await open(t, engine, { ...script("Open boxes"), docId: "d" + (++restores).toString(16).padStart(32, "0") });
    const c = box("the Packing new item");
    await c.show();
    put(need(c.box));
    type("Zed");
    assert.equal((await keepSnapshot("Before reloading").done).stored, true);
    assert.ok(holding(c.read((await versions("Before reloading"))[0].doc)));
  });
}

for (const engine of ENGINES) for (const name of ["the B-roll sheet Notes", "the B-roll side panel Notes", "the packaging title", "the thumbnail name", "the thumbnail note"]) {
  test(`going to another view stores the words in ${name} and leaves nothing unsaved, in ${engine.name}`, async t => {
    await open(t, engine);
    const c = box(name);
    await c.show();
    put(need(c.box));
    type("Zed");
    need(c.box).blur();
    showFlowStep("split");
    await settle();
    assert.ok(holds(c, c.read(currentDocument())));
    assert.equal(openBoxes.open(), false);
  });
}

for (const engine of ENGINES) {
  test(`giving up a half-typed name takes the unsaved mark away, in ${engine.name}`, async t => {
    await open(t, engine);
    box("the scene name").show();
    type("Zed");
    assert.equal(headerSays(), "Unsaved changes");
    press("Escape");
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(unsavedChanges(), false);
    assert.notEqual(headerSays(), "Unsaved changes");
  });
}

test("a box that goes because a co-writer removed its title takes the unsaved mark with it", async t => {
  await open(t, SHARED);
  const c = box("the packaging title");
  await c.show();
  put(need(c.box));
  type("Zed");
  assert.equal(headerSays(), "Unsaved changes");
  assert.equal(hook.nativePeer.packaging({ kind: "removeTitle", id: "T1" }).kind, "written");
  await settle();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(find(c.box), null);
  assert.equal(unsavedChanges(), false);
  assert.notEqual(headerSays(), "Unsaved changes");
});

test("a save that is not automatic writes open boxes and an automatic one does not", async t => {
  const opened = await open(t, ENGINES[0]);
  const c = box("the scene name");
  c.show();
  put(need(c.box));
  type("Zed");
  autoSavePolicy().schedule();
  autoSavePolicy().dueNow();
  await settle();
  assert.equal(c.read(currentDocument()), "Open");
  await saveDoc();
  assert.equal(c.read(currentDocument()), "OpenZed");
  assert.equal(c.read(saved(opened.file)), "OpenZed");
});

for (const c of [...NOTES, ...NAMES.filter(name => name.name !== "the scene name"), ...ADDS]) {
  test(`words from ${c.name} that a shared script refused never reach the next script`, async t => {
    await open(t, SHARED);
    await c.show();
    put(need(c.box));
    type("Zed");
    const release = sharedRecoverySession().hold("test-hold");
    t.after(release);
    ctrlS();
    await settle();
    assert.equal(JSON.stringify(currentDocument()).includes("Zed"), false, "refused");
    assert.equal(unsavedChanges(), true);
    assert.equal(find(c.box)?.value.includes("Zed"), true, "the words stay in the box");
    panelControl.closeAll();
    hook.leave();
    adoptReplacement(migrateRows(script("The next one")));
    for (const next of ["a solo script", "a shared script"]) {
      if (next === "a shared script") assert.deepEqual(await hook.enter(), { ok: true });
      assert.equal(openBoxes.open(), false, next);
      openBoxes.commit();
      await settle();
      assert.equal(JSON.stringify(currentDocument()).includes("Zed"), false, next);
    }
  });
}

for (const engine of ENGINES) {
  test(`one Save writes every open box of the B-roll list, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    const [note, prop, shot] = ["the B-roll list Note", "the B-roll list new prop", "the B-roll list new shot"].map(box);
    note.show();
    const typed = [[prop, "Lamp"], [shot, "Bridge"], [note, "!"]];
    for (const [c, text] of typed) { put(need(c.box)); type(text); }
    await saveWith(opened, engine, ctrlS);
    assert.deepEqual([note, prop, shot].map(c => c.read(currentDocument())), ["Blue!", ["Lamp"], ["City", "Dock", "Bridge"]]);
    assert.equal(unsavedChanges(), false);
    assert.equal(document.activeElement, need(note.box));
  });

  test(`a B-roll note that stops matching the search at a pause keeps its row while it is typed, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    const c = box("the B-roll sheet Notes");
    c.show();
    const search = need("#workspace .sheet-search input");
    search.value = "Blue";
    search.dispatchEvent(new window.InputEvent("input", { bubbles: true }));
    Object.assign(opened.timing, { idle: 20, max: 5000 });
    put(need(c.box), 1);
    type("x");
    await until(() => c.read(currentDocument()) === "Bxlue", "written at the pause");
    await settle();
    openWorkspace("production", "broll");
    assert.equal(document.activeElement, need(c.box));
    type("y");
    assert.equal(need(c.box).value, "Bxylue");
  });
}

const FIELDS = [...NOTES, box("the packaging title"), box("the thumbnail name"),
  { name: "the tag side panel Notes", box: '#workspace .tag-insp [data-field="notes"]', live: true, read: doc => tagOf(doc, "t_logo").notes,
    show: () => { openWorkspace("post", "assets"); openWorkspaceInspector("vfx logo"); }, peer: text => hook.nativePeer.registry({ kind: "set", collection: "tags", ids: ["t_logo"], fields: { notes: text } }) },
  { name: "the tag side panel File path", box: '#workspace .tag-insp [data-field="path"]', live: true, read: doc => tagOf(doc, "t_logo").path,
    show: () => { openWorkspace("post", "assets"); openWorkspaceInspector("vfx logo"); }, peer: text => hook.nativePeer.registry({ kind: "set", collection: "tags", ids: ["t_logo"], fields: { path: text } }) },
  { name: "the Production item Notes", box: '#production-list .tag-notes-input[data-key="prop mug"]', live: true, read: doc => tagOf(doc, "t_mug").notes,
    show: () => { production("prop mug"); }, peer: text => hook.nativePeer.registry({ kind: "set", collection: "tags", ids: ["t_mug"], fields: { notes: text } }) }
].map(c => ({
  peer: c.box.includes("pk-title-text") ? text => hook.nativePeer.packaging({ kind: "editTitle", id: "T1", text })
    : text => hook.nativePeer.packaging({ kind: "renameThumbnail", id: "K1", name: text }),
  ...c
}));

for (const [name, row] of [["the Production item Notes"], ["the Production new person"],
  ...["the B-roll list Note", "the B-roll list location", "the B-roll list new prop"].map(name => [name, '#broll-panel .broll-row-main[data-id="b1"]'])]) {
  test(`words from ${name} that a shared script refused are stored by a later Save${row ? ", also with the shot closed" : ""}`, async t => {
    await open(t, SHARED);
    const c = [...FIELDS, ...NAMES, ...ADDS].find(field => field.name === name);
    await c.show();
    put(need(c.box));
    const release = sharedRecoverySession().hold("test-hold");
    t.after(release);
    type("Zed");
    ctrlS();
    await settle();
    if (row) { click(row); await settle(); assert.equal(find(c.box), null); }
    assert.equal(holds(c, c.read(currentDocument())), false);
    assert.equal(unsavedChanges(), true);
    release();
    ctrlS();
    await settle();
    assert.ok(holds(c, c.read(currentDocument())));
    assert.equal(unsavedChanges(), false);
  });
}

for (const engine of SOLO) for (const c of FIELDS.filter(field => field.live)) {
  test(`Undo takes typed words out of ${c.name}, and leaving the box does not put them back, in ${engine.name}`, async t => {
    await open(t, engine);
    await c.show();
    const start = need(c.box).value;
    put(need(c.box));
    type("!");
    assert.equal(c.read(currentDocument()), start + "!");
    notifiedUndo.undo();
    await until(() => need(c.box).value === start, "the box shows the undone words");
    elsewhere.focus();
    await settle();
    assert.equal(c.read(currentDocument()), start);
  });
}

for (const c of FIELDS) {
  const peer = async text => { assert.equal(c.peer(text).kind, "written"); await settle(); };
  const local = () => hook.nativePeer.latestLocalUndo();

  test(`${c.name} nobody has typed in shows a co-writer's words at once and never writes over them`, async t => {
    await open(t, SHARED);
    await c.show();
    const start = need(c.box).value;
    put(need(c.box), 2);
    const step = JSON.stringify(local());
    await peer("New " + start);
    assert.equal(need(c.box).value, "New " + start);
    assert.equal(document.activeElement, need(c.box));
    assert.deepEqual([need(c.box).selectionStart, need(c.box).selectionEnd], [6, 6], "between the same two letters");
    need(c.box).blur();
    await settle();
    assert.equal(c.read(currentDocument()), "New " + start);
    assert.equal(c.read(hook.read().peer), "New " + start);
    assert.equal(JSON.stringify(local()), step, "leaving the box wrote nothing");
  });

  test(`${c.name} counts as untouched again once the typed words are stored`, async t => {
    await open(t, SHARED);
    await c.show();
    const start = need(c.box).value;
    put(need(c.box));
    type("!");
    if (!c.live) ctrlS();
    await settle();
    assert.equal(c.read(hook.read().peer), start + "!");
    await peer("Later " + start + "!");
    assert.equal(need(c.box).value, "Later " + start + "!");
    assert.equal(document.activeElement, need(c.box));
    need(c.box).blur();
    await settle();
    assert.equal(c.read(currentDocument()), "Later " + start + "!");
    assert.equal(c.read(hook.read().peer), "Later " + start + "!");
  });

  if (!c.live) for (const [how, settles] of [
    ["Escape", async () => { press("Escape"); await nextTurn(); }],
    ["a Save that the co-writer wrote over", async start => { ctrlS(); await settle(); await peer(start + " now"); }],
    ["a Save and an Undo", async () => { ctrlS(); await settle(); notifiedUndo.undo(); await nextTurn(); }]
  ]) if (how !== "Escape" || c.escape || !NOTES.some(({ name }) => name === c.name)) test(`a co-writer's words in ${c.name} can be deleted after ${how}`, async t => {
    await open(t, SHARED);
    await c.show();
    const start = need(c.box).value;
    put(need(c.box));
    type("x");
    await peer(start + " now");
    assert.equal(need(c.box).value, start + "x");
    await settles(start);
    put(need(c.box));
    assert.equal(need(c.box).value, start + " now");
    eraseTo(start);
    assert.equal(need(c.box).value, start);
    elsewhere.focus();
    await settle();
    assert.equal(c.read(currentDocument()), start);
  });

  if (!c.live) test(`${c.name} keeps the writer's own words when a co-writer changes it before they are stored`, async t => {
    await open(t, SHARED);
    await c.show();
    const start = need(c.box).value;
    put(need(c.box));
    type("!");
    await peer("Theirs");
    assert.equal(need(c.box).value, start + "!");
    assert.equal(document.activeElement, need(c.box));
    assert.equal(need(c.box).selectionStart, start.length + 1);
    need(c.box).blur();
    await settle();
    assert.equal(c.read(currentDocument()), c.keepsBoth ? start + "!\n\nTheirs" : start + "!");
  });
}

const nextTurn = async () => { await settle(); await new Promise(resolve => setTimeout(resolve, 5)); };
const content = () => JSON.stringify({ ...currentDocument(), rev: 0, lastEditedBy: "", lastEditedAt: "" });
async function saveNow(opened) {
  ctrlS();
  if (opened.file) await until(() => !saveBusy(), "saved");
  await nextTurn();
}

const byX = () => { click('#workspace [aria-label="Close inspector"]'); };
const toSplit = () => { click("#btn-split"); };
const panelX = id => () => { click("#" + id + "-close"); };
const OUT_OF_SIGHT = [
  ["the B-roll side panel shot name", byX], ["the B-roll side panel name of a shot in the script", byX], ["the B-roll side panel new prop", byX],
  ["the tag side panel name", byX], ["the B-roll list name of a shot in the script", panelX("broll")], ["the B-roll list new shot", panelX("broll")],
  ["the B-roll list new prop", panelX("broll")], ["the Production item name", panelX("production")], ["the Production new person", panelX("production")],
  ["the B-roll sheet new shot", toSplit, "#btn-production"], ["the Crew new person", toSplit, "#btn-production"],
  ["the Overview new crew member", toSplit, "#btn-production"], ["the Packing new item", toSplit, "#btn-production"],
  ["the Post new item", toSplit, "#btn-post"], ["the packaging new title", toSplit, "#btn-packaging"]
].map(([name, hide, back]) => ({ ...box(name), hide, back }))
  .concat({ name: "the Gear list", box: "#gear-quickadd-input", show: openGearPanel, hide: panelX("gear") });

for (const engine of ENGINES) for (const c of OUT_OF_SIGHT) {
  test(`words half typed in ${c.name} neither count nor are written while the box is out of sight, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    await c.show();
    put(need(c.box));
    type("Zed");
    assert.equal(headerSays(), "Unsaved changes");
    const before = content();
    c.hide();
    await nextTurn();
    assert.ok(!find(c.box) || find(c.box).closest("[hidden]"), "out of sight");
    assert.equal(unsavedChanges(), false);
    assert.notEqual(headerSays(), "Unsaved changes");
    const panel = find("#workspace .sheet-insp");
    await saveNow(opened);
    assert.equal(content(), before, "Save wrote nothing");
    assert.equal(find("#workspace .sheet-insp"), panel, "Save opened no side panel");
    if (!c.back) return;
    click(c.back);
    await nextTurn();
    assert.ok(need(c.box).value.endsWith("Zed"), "the words wait for the writer to come back");
    assert.equal(unsavedChanges(), true);
    assert.equal(headerSays(), "Unsaved changes");
  });
}

const FORMS = ["the Packing new item", "the Post new item", "the packaging new title"];
for (const c of OUT_OF_SIGHT.filter(({ name }) => name !== "the tag side panel name")) {
  const form = FORMS.includes(c.name);
  const stored = () => [(c.read ?? (doc => names(doc.productionTags)))(currentDocument())].flat().filter(text => text.includes("Zed")).length;
  test(`words a shared script refused from ${c.name} ${form ? "wait in the form" : "are stored by a later Save"} once the box is out of sight`, async t => {
    const opened = await open(t, SHARED);
    await c.show();
    put(need(c.box));
    const release = sharedRecoverySession().hold("test-hold");
    t.after(release);
    type("Zed");
    await saveNow(opened);
    c.hide();
    await nextTurn();
    assert.equal(content().includes("Zed"), false);
    assert.equal(unsavedChanges(), !form);
    assert.equal(headerSays() === "Unsaved changes", !form);
    release();
    await saveNow(opened);
    assert.equal(stored(), form ? 0 : 1);
    if (c.back) { click(c.back); await nextTurn(); await saveNow(opened); }
    assert.equal(stored(), 1, "stored once, also after coming back");
    assert.equal(unsavedChanges(), false);
  });
}

for (const engine of ENGINES) {
  test(`words that come back on screen by the keyboard are unsaved again, in ${engine.name}`, async t => {
    await open(t, engine);
    const c = box("the Crew new person");
    c.show();
    type("Zed");
    toSplit();
    await nextTurn();
    assert.notEqual(headerSays(), "Unsaved changes");
    openWorkspace("production", "people");
    elsewhere.focus();
    press("Enter");
    await nextTurn();
    assert.equal(headerSays(), "Unsaved changes");
  });
}

for (const [name, close, strip] of [
  ["the B-roll list new prop", () => { click('#broll-panel .broll-row-main[data-id="b1"]'); }, "#broll-list .typed-unsaved-text"],
  ["the Production new person", () => { click('#production-modes [data-group="shoot"]'); }, "#production-list .typed-unsaved-text"]
]) {
  test(`half-typed words from ${name} that a shared script's panel still shows at its top count, and Save writes them`, async t => {
    const opened = await open(t, SHARED), c = box(name);
    c.show();
    put(need(c.box));
    type("Zed");
    close();
    await nextTurn();
    assert.equal(find(c.box), null);
    assert.equal(need(strip).value, "Zed");
    assert.equal(unsavedChanges(), true);
    await saveNow(opened);
    assert.ok(c.read(currentDocument()).includes("Zed"));
    assert.equal(find(strip), null);
    assert.equal(unsavedChanges(), false);
  });
}

for (const [from, show, key, id, old, to] of [
  ["Gear", openGearPanel, "gear lens", "t_lens", "Lens", openProductionPanel],
  ["Production", () => { production("prop mug"); }, "prop mug", "t_mug", "Mug", openGearPanel]
]) {
  test(`a shared script stores a name half typed in the ${from} panel once, also when another panel has taken its place`, async t => {
    const opened = await open(t, SHARED), name = () => tagOf(currentDocument(), id).name;
    const input = "#" + from.toLowerCase() + "-panel .tag-rename-input";
    show();
    tagPanelState.setTagExpanded(key);
    tagPanelState.setTagRenaming(key);
    renderProduction();
    put(need(input));
    type("es");
    to();
    await nextTurn();
    assert.ok(need(input).closest("[hidden]"));
    assert.equal(unsavedChanges(), true);
    await saveNow(opened);
    assert.equal(name(), old + "es");
    assert.equal(unsavedChanges(), false);
    assert.notEqual(headerSays(), "Unsaved changes");
    notifiedUndo.undo();
    await nextTurn();
    assert.equal(name(), old);
    await saveNow(opened);
    assert.equal(name(), old, "Save leaves the undone name alone");
    assert.equal(unsavedChanges(), false);
  });
}

const gearCard = () => { openGearPanel(); tagPanelState.setTagExpanded("gear lens"); renderProduction(); };

test("a scene name keeps its box and caret through a co-writer's split and Undo", async t => {
  await open(t, SHARED);
  const scene = '#rows [data-section-id="H1"]';
  const name = scene + " .section-rename input";
  click(scene + " .section-name");
  const box = need(name);
  put(box);
  type(" at the pier");
  assert.equal(hook.nativePeer.split("r2", 4).kind, "written");
  await until(() => currentDocument().rows.length === 3, "the split reaches the app");
  await redrawn();
  assert.equal(document.activeElement, box);
  assert.equal(box.value, "Open at the pier");
  assert.equal(hook.nativePeer.undoPeer().kind, "written");
  await until(() => currentDocument().rows.length === 2, "Undo reaches the app");
  await redrawn();
  assert.equal(document.activeElement, box);
  assert.equal(box.selectionStart, box.value.length);
  pressEnter(name);
  await until(() => hook.read().peer.sections[0].name === "Open at the pier", "Enter writes the name to both copies");
});

for (const [kind, view, key] of [["production", "items", "prop mug"], ["post", "assets", "vfx logo"]]) {
  test(`the ${kind} Inspector keeps its Owner control through co-writer typing`, async t => {
    await open(t, SHARED);
    openWorkspace(kind, view);
    openWorkspaceInspector(key);
    const owner = need('#workspace .tag-insp select[data-field="owner"]');
    owner.focus();
    for (const id of ["r1", "r2"]) {
      assert.equal(hook.nativePeer.type(id, 0, "Peer ").kind, "written");
      await until(() => currentDocument().rows.find(row => row.id === id).audioText.startsWith("Peer "), "the typing reaches the app");
      await redrawn();
      assert.equal(document.activeElement, owner);
    }
  });
}

test("the Inspector follows a co-writer's rename, merge and Undo while its name box is open", async t => {
  const doc = script("Inspector names");
  doc.productionTags.push({ id: "t_cup", cat: "prop", name: "Cup", owner: "", notes: "", status: "needed" });
  await open(t, SHARED, doc);
  const root = "#workspace .tag-insp";
  const name = root + ' [data-field="rename"]';
  openWorkspace("production", "items");
  openWorkspaceInspector("prop mug");
  click(root + ' [data-act="rename"]');
  put(need(name));
  type(" draft");
  for (const [action, key] of [
    [() => peerSet("tags", "t_mug", { name: "Glass" }), "prop glass"],
    [() => peerSet("tags", "t_mug", { name: "Cup" }), "prop cup"],
    [() => assert.equal(hook.nativePeer.undoPeer().kind, "written"), "prop cup"]
  ]) {
    action();
    await nextTurn();
    await redrawn();
    assert.equal(need(root).dataset.key, key);
    assert.equal(document.activeElement, need(name));
    assert.equal(need(name).value, "Mug draft");
    assert.equal(need(name).selectionStart, "Mug draft".length);
  }
});

const ROPE = '#production-list .tag-notes-input[data-key="prop rope"]', ROPE_ITEM = '#workspace .tag-insp [data-field="notes"]';
const ropeOf = () => currentDocument().productionTags.find(tag => tag?.name === "Rope");
async function pasteProp(name, row = "r1", offset = 3) {
  showFlowStep("split");
  const cell = need(`#rows .cell-editable[data-id="${row}"][data-field="audioText"]`);
  cell.focus();
  window.getSelection().collapse(cell.firstChild, offset);
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  const data = { "text/html": label("prop", name), "text/plain": name };
  Object.defineProperty(event, "clipboardData", { value: { types: Object.keys(data), files: [], items: [], getData: type => data[type] ?? "" } });
  cell.dispatchEvent(event);
  await settle();
  cell.blur();
  await settle();
  assert.ok(currentDocument().productionTags.some(tag => tag?.name === name), "the pasted item is listed");
}
const pasteRope = (row, offset) => pasteProp("Rope", row, offset);

async function notePastedRope(notes) {
  assert.equal(hook.nativePeer.registry({ kind: "updateTags", tags: [{ cat: "prop", name: "Rope" }], fields: { notes } }).kind, "written");
  await until(() => ropeOf()?.notes === notes, "the note reaches the app");
}

for (const [field, selector, action, text] of [
  ["rename", "#production-list .tag-rename-input", "tag-rename", "Rigging draft"],
  ["note", ROPE, null, "Bring rigging"],
  ["person", "#production-list .tag-person-input", "tag-person-new", "Rope person"]
]) test(`a batched merge into a mentioned item keeps the Production ${field} draft for copying`, async t => {
  const doc = script("Open boxes"), deleted = mintTagId("prop", "Line");
  doc.productionTags.push({ id: deleted, name: "Line", cat: "prop" });
  const opened = await open(t, SHARED, doc);
  assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "tags", ids: [deleted] }).kind, "written");
  await until(() => !tagOf(currentDocument(), deleted), "the recorded Line disappears");
  await pasteRope();
  await pasteProp("Line", "r2");
  assert.equal(tagOf(currentDocument(), deleted)?.name, "Line");
  const sourceId = ropeOf().id;
  production("prop rope");
  if (action) click(`#production-list [data-action="${action}"][data-key="prop rope"]`);
  const box = need(selector);
  const release = field === "note" ? sharedRecoverySession().hold("test-hold") : () => {};
  t.after(release);
  put(box, 0, box.value.length);
  type(text);
  hook.nativePeer.hold();
  assert.equal(hook.nativePeer.registry({ kind: "updateTags", tags: [{ cat: "prop", name: "Rope" }], fields: { notes: "Source peer note" } }).kind, "written");
  const recorded = hook.read().peer.productionTags.find(tag => tag?.name === "Rope");
  assert.notEqual(recorded.id, sourceId);
  peerSet("tags", recorded.id, { name: "Line" });
  assert.equal(ropeOf().id, sourceId);
  hook.nativePeer.deliver();
  await until(() => !ropeOf(), "the note and merge reach the app together");
  await redrawn();
  release();
  const line = currentDocument().productionTags.find(tag => tag?.name === "Line");
  assert.notEqual(line.id, deleted);
  assert.equal(line.notes, "Source peer note");
  await saveNow(opened);
  for (const copy of [hook.read().app, hook.read().peer]) {
    assert.deepEqual(tagOf(copy, line.id), line);
    assert.deepEqual(names(copy.people), ["Ann"]);
  }
  assert.equal(need("#production-list .typed-unsaved-text").value, text);
});

for (const [field, selector, action, text] of [
  ["rename", "#production-list .tag-rename-input", "tag-rename", " draft"],
  ["note", ROPE, null, "Rope note draft"],
  ["person", "#production-list .tag-person-input", "tag-person-new", "Rope person draft"]
]) test(`a stranded Production ${field} draft never writes to an already listed item`, async t => {
  const opened = await open(t, SHARED);
  await pasteRope();
  const shown = ropeOf().id;
  await notePastedRope("Original cord note");
  const cord = ropeOf().id;
  peerSet("tags", cord, { name: "Cord" });
  await until(() => tagOf(currentDocument(), cord)?.name === "Cord" && !ropeOf(), "the first Rope becomes Cord");
  await pasteRope("r2");
  assert.equal(ropeOf().id, shown);
  production("prop rope");
  if (action) click(`#production-list [data-action="${action}"][data-key="prop rope"]`);
  put(need(selector));
  const release = field === "note" ? sharedRecoverySession().hold("test-hold") : () => {};
  t.after(release);
  type(text);
  const words = need(selector).value;
  assert.equal(hook.nativePeer.replaceHtml({ beat: "r2", cell: "narration" }, 3, 7, "").kind, "written");
  await until(() => !ropeOf(), "the second Rope disappears");
  await redrawn();
  release();
  const checkCord = () => {
    for (const doc of [hook.read().app, hook.read().peer]) {
      const item = tagOf(doc, cord);
      assert.deepEqual([item?.name, item?.notes, item?.owner, names(doc.people)], ["Cord", "Original cord note", "", ["Ann"]]);
    }
  };
  await saveNow(opened);
  checkCord();
  assert.equal(find(selector), null);
  const strip = "#production-list .typed-unsaved-text";
  assert.equal(need(strip).value, words);
  click("#production-close");
  await saveNow(opened);
  checkCord();
  production("prop cord");
  assert.equal(need(strip).value, words);
  if (field === "person") {
    assert.equal(writeOpenBoxes(), true);
    checkCord();
    hook.leave();
    adoptReplacement(migrateRows(script("The next one")));
    await redrawn();
    assert.equal(find(strip), null);
    assert.equal(writeOpenBoxes(), true);
    assert.deepEqual(names(currentDocument().people), ["Ann"]);
  } else {
    click('#production-list [data-action="typed-unsaved-dismiss"]');
    assert.equal(find(strip), null);
    await saveNow(opened);
    checkCord();
  }
});

async function renameTwoRopes() {
  for (const [row, name] of [["r1", "Cord"], ["r2", "Line"]]) {
    await pasteRope(row);
    await notePastedRope(name + " note");
    peerSet("tags", ropeOf().id, { name });
    await until(() => currentDocument().productionTags.some(tag => tag?.name === name) && !ropeOf(), "the rename reaches the app");
  }
  return currentDocument().productionTags.find(tag => tag?.name === "Line").id;
}

test("a Production rename draft waits for copying after a peer merges its item with another from the same name", async t => {
  await open(t, SHARED);
  const line = await renameTwoRopes();
  production("prop line");
  click('#production-list [data-action="tag-rename"][data-key="prop line"]');
  put(need("#production-list .tag-rename-input"));
  type(" draft");
  peerSet("tags", line, { name: "Cord" });
  await until(() => !tagOf(currentDocument(), line), "the merge reaches the app");
  await redrawn();
  assert.equal(find("#production-list .tag-rename-input"), null);
  assert.equal(need("#production-list .typed-unsaved-text").value, "Line draft");
  assert.deepEqual(hook.read().app.productionTags, hook.read().peer.productionTags);
});

test("the Inspector follows an explicit merge while a third item has the original name", async t => {
  await open(t, SHARED);
  const line = await renameTwoRopes();
  await pasteRope("r1", 1);
  openWorkspace("production", "items");
  openWorkspaceInspector("prop line");
  peerSet("tags", line, { name: "Cord" });
  await until(() => !tagOf(currentDocument(), line), "the merge reaches the app");
  await redrawn();
  assert.equal(need("#workspace .tag-insp").dataset.key, "prop cord");
});

test("Cancel drops a Production rename draft after a peer gives the item its first record", async t => {
  await open(t, SHARED);
  await pasteRope();
  production("prop rope");
  click('#production-list [data-action="tag-rename"][data-key="prop rope"]');
  put(need("#production-list .tag-rename-input"));
  type(" cancelled");
  await notePastedRope("First note");
  await redrawn();
  assert.equal(need("#production-list .tag-rename-input").value, "Rope cancelled");
  click('#production-list [data-action="tag-rename-cancel"]');
  assert.equal(writeOpenBoxes(), true);
  await redrawn();
  assert.equal(ropeOf()?.notes, "First note");
  assert.equal(find("#production-list .typed-unsaved-text"), null);
  assert.deepEqual(hook.read().app.productionTags, hook.read().peer.productionTags);
});

test("reopening Production after a peer gives a pasted item its first record shows the note draft once", async t => {
  const opened = await open(t, SHARED);
  await pasteRope();
  production("prop rope");
  const release = sharedRecoverySession().hold("test-hold");
  t.after(release);
  put(need(ROPE));
  type("Bring rigging");
  put(need(ROPE), 3);
  click("#production-close");
  await notePastedRope("First peer note");
  await redrawn();
  release();
  production("prop rope");
  assert.equal(need(ROPE).value, "Bring rigging\n\nFirst peer note");
  assert.equal(find("#production-list .typed-unsaved-text"), null);
  await saveNow(opened);
  assert.equal(ropeOf().notes, "Bring rigging\n\nFirst peer note");
});

for (const engine of ENGINES) for (const [where, selector, show] of [
  ["the Production panel", ROPE, () => { production("prop rope"); }],
  ["the item side panel", ROPE_ITEM, () => { openWorkspace("production", "items"); openWorkspaceInspector("prop rope"); }]
]) {
  test(`a note on a pasted item is kept whole in ${where} and the item can then be renamed, in ${engine.name}`, async t => {
    await open(t, engine);
    const gone = t.mock.method(notices, "showAction", () => {});
    await pasteRope();
    show();
    put(need(selector));
    for (const letter of "ten metres") {
      type(letter);
      await redrawn();
      assert.equal(document.activeElement, need(selector), "the box keeps the cursor");
    }
    elsewhere.focus();
    await redrawn();
    assert.equal(ropeOf().notes, "ten metres");
    assert.equal(need(selector).value, "ten metres");
    assert.equal(gone.mock.callCount(), 0);
    assert.equal(document.querySelector(".typed-unsaved"), null);
  });

  test(`a pasted item renames in ${where} before anything else is written on it, in ${engine.name}`, async t => {
    const { show: said } = await open(t, engine);
    await pasteRope();
    show();
    const rename = where === "the Production panel" ? '#production-list .tag-rename-input[data-key="prop rope"]' : '#workspace .tag-insp [data-field="rename"]';
    click(where === "the Production panel" ? '#production-list [data-action="tag-rename"][data-key="prop rope"]' : '#workspace .tag-insp [data-act="rename"]');
    put(need(rename));
    type(" long");
    pressEnter(rename);
    await redrawn();
    assert.equal(ropeOf(), undefined);
    assert.ok(names(currentDocument().productionTags).includes("Rope long"));
    assert.match(currentDocument().rows[0].audioText, /data-tag-name="Rope long"[^>]*>Rope long</);
    assert.equal(said.mock.calls.some(call => call.arguments[1] === "warn"), false, JSON.stringify(said.mock.calls.map(call => call.arguments)));
  });
}

test("a rename typed on a second item of an old name stays with it when a co-writer gives it its first note", async t => {
  await open(t, SHARED);
  await pasteRope();
  assert.equal(hook.nativePeer.registry({ kind: "set", collection: "tags", ids: [ropeOf().id], fields: { name: "Cord" } }).kind, "written");
  await redrawn();
  await pasteRope();
  production("prop rope");
  const box = '#production-list .tag-rename-input[data-key="prop rope"]';
  click('#production-list [data-action="tag-rename"][data-key="prop rope"]');
  put(need(box));
  type(" two");
  assert.equal(hook.nativePeer.registry({ kind: "updateTags", tags: [{ cat: "prop", name: "Rope" }], fields: { notes: "second" } }).kind, "written");
  await redrawn();
  assert.equal(document.activeElement, need(box), "the draft stays with the second item");
  type("!");
  pressEnter(box);
  await redrawn();
  const now = names(currentDocument().productionTags);
  assert.ok(now.includes("Cord") && now.includes("Rope two!") && !now.includes("Rope"), now.join());
});

for (const [where, box, start, kept] of [
  ["the Production panel", "#production-list .tag-rename-input", () => {
    production("prop rope");
    click('#production-list [data-action="tag-rename"][data-key="prop rope"]');
  }, () => assert.match(need(".typed-unsaved").textContent, /Rope two/)],
  ["the item side panel", '#workspace .tag-insp [data-field="rename"]', () => {
    openWorkspace("production", "items");
    openWorkspaceInspector("prop rope");
    click('#workspace .tag-insp [data-act="rename"]');
  }, offer => assert.deepEqual(offer.mock.calls.map(call => call.arguments[2]), ["Copy changes"])]
]) test(`a rename typed in ${where} on a second item of an old name never moves to the first when a co-writer renames the second`, async t => {
  await open(t, SHARED);
  const offer = t.mock.method(notices, "showAction", () => {});
  const peer = change => assert.equal(hook.nativePeer.registry(change).kind, "written");
  const renamed = (id, name) => peer({ kind: "set", collection: "tags", ids: [id], fields: { name } });
  await pasteRope();
  const shown = ropeOf().id;
  peer({ kind: "updateTags", tags: [{ cat: "prop", name: "Rope" }], fields: { notes: "first" } });
  await redrawn();
  renamed(ropeOf().id, "Cord");
  await redrawn();
  await pasteRope();
  assert.equal(ropeOf().id, shown);
  start();
  put(need(box));
  type(" two");
  renamed(shown, "Line");
  await redrawn();
  assert.equal(find(box), null);
  kept(offer);
  const now = names(currentDocument().productionTags);
  assert.ok(now.includes("Cord") && now.includes("Line") && !now.includes("Rope two"), now.join());
});

test("a shared Inspector follows its own rename and opens a newly added B-roll shot", async t => {
  await open(t, SHARED);
  const root = "#workspace .tag-insp";
  const name = root + ' [data-field="rename"]';
  openWorkspace("production", "items");
  openWorkspaceInspector("prop mug");
  click(root + ' [data-act="rename"]');
  put(need(name));
  type(" wide");
  pressEnter(name);
  await until(() => find(root)?.dataset.key === "prop mug wide", "the renamed item is inspected");
  openWorkspace("production", "broll");
  click("#workspace .broll-sheet-add");
  const add = "#workspace .broll-sheet-add-input";
  put(need(add));
  type("A new shot");
  pressEnter(add);
  await until(() => find("#workspace .sheet-insp")?.textContent.includes("A new shot"), "the newly added shot is inspected");
  assert.ok(hook.read().peer.brollShots.some(shot => shot.name === "A new shot"));
});

test("a shared Inspector offers the half-typed words when a co-writer deletes the item", async t => {
  await open(t, SHARED);
  const c = box("the tag side panel name");
  const offer = t.mock.method(notices, "showAction", () => {});
  c.show();
  put(need(c.box));
  type(" draft");
  assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "tags", ids: ["t_lens"] }).kind, "written");
  await until(() => !find(c.box), "the removed item closes the inspector");
  assert.deepEqual(offer.mock.calls.at(-1).arguments.slice(0, 3), ["The item is gone. Its changes were not saved.", "warn", "Copy changes"]);
  assert.equal(hook.nativePeer.undoPeer().kind, "written");
  await until(() => tagOf(currentDocument(), "t_lens")?.name === "Lens", "Undo restores the item");
  assert.equal(find(c.box), null);
});

test("a shared Inspector offers the old draft when a different item takes the deleted item's name", async t => {
  const doc = script("Reused Inspector name");
  doc.productionTags.push({ id: "t_other", cat: "gear", name: "Other", owner: "", notes: "", status: "needed" });
  await open(t, SHARED, doc);
  const c = box("the tag side panel name");
  const offer = t.mock.method(notices, "showAction", () => {});
  const copy = t.mock.method(clipboard, "copyText", async () => true);
  c.show();
  put(need(c.box));
  type(" draft");
  assert.equal(unsavedChanges(), true);
  hook.nativePeer.hold("updates");
  assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "tags", ids: ["t_lens"] }).kind, "written");
  peerSet("tags", "t_other", { name: "Lens" });
  hook.nativePeer.release("forward");
  await until(() => !find(c.box) && tagOf(currentDocument(), "t_other")?.name === "Lens", "the replacement reaches the app");
  assert.equal(offer.mock.callCount(), 1);
  const [message, kind, label, copyDraft] = offer.mock.calls[0].arguments;
  assert.deepEqual([message, kind, label], ["The item is gone. Its changes were not saved.", "warn", "Copy changes"]);
  copyDraft();
  assert.deepEqual(copy.mock.calls.map(call => call.arguments), [["Lens draft"]]);
  assert.equal(tagOf(currentDocument(), "t_lens"), undefined);
  assert.equal(tagOf(currentDocument(), "t_other").name, "Lens");
});

test("the Post Assets Inspector follows the rename of an item that has no beat of its own", async t => {
  const doc = script("Post assets");
  doc.productionTags.push({ id: "t_grade", cat: "vfx", name: "Grade", owner: "", notes: "", status: "needed", path: "edit.cube" });
  await open(t, SHARED, doc);
  const root = "#workspace .tag-insp";
  openWorkspace("post", "assets");
  openWorkspaceInspector("vfx grade");
  const owner = need(root + ' [data-field="owner"]');
  owner.focus();
  peerSet("tags", "t_grade", { name: "Cool grade" });
  await until(() => find(root + " .insp-title")?.textContent === "Cool grade", "the Assets Inspector follows the rename");
  assert.equal(document.activeElement, owner);
});
const LENS_CARDS = [
  { from: "Gear", first: gearCard, then: () => { production("gear lens"); }, one: "#gear-panel", two: "#production-panel" },
  { from: "Production", first: () => { production("gear lens"); }, then: gearCard, one: "#production-panel", two: "#gear-panel" }
];
const lensName = () => tagOf(currentDocument(), "t_lens").name;
function startLensName(c, typed) {
  c.first();
  tagPanelState.setTagRenaming("gear lens");
  renderProduction();
  put(need(c.one + " .tag-rename-input"));
  type(typed);
}

for (const c of LENS_CARDS) for (const [how, finish] of [
  ["Save", saveNow],
  ["Enter", async () => { pressEnter(c.two + " .tag-rename-input"); await nextTurn(); }]
]) {
  test(`a shared script keeps the whole of a name begun in the ${c.from} panel and finished in the other one with ${how}`, async t => {
    const opened = await open(t, SHARED), box = c.two + " .tag-rename-input";
    startLensName(c, "es");
    c.then();
    await nextTurn();
    assert.equal(need(box).value, "Lenses");
    put(need(box));
    type(" kit");
    await finish(opened);
    assert.equal(lensName(), "Lenses kit");
    renderProduction();
    await nextTurn();
    assert.equal(find(box)?.value ?? "Lenses kit", "Lenses kit");
    assert.equal(unsavedChanges(), false);
    c.first();
    await nextTurn();
    assert.equal(unsavedChanges(), false);
    await saveNow(opened);
    assert.equal(lensName(), "Lenses kit");
    assert.equal(tagOf(hook.read().peer, "t_lens").name, "Lenses kit");
  });
}

for (const c of LENS_CARDS) for (const [how, giveUp] of [
  ["Escape", () => { press("Escape"); }],
  ["Cancel", () => { click(c.two + ' [data-action="tag-rename-cancel"]'); }],
  ["Save and Undo", async opened => { await saveNow(opened); assert.equal(lensName(), "Lenses"); notifiedUndo.undo(); }]
]) {
  test(`a shared script lets go of a name begun in the ${c.from} panel after ${how} in the other one`, async t => {
    const opened = await open(t, SHARED), box = c.two + " .tag-rename-input";
    startLensName(c, "es");
    c.then();
    await nextTurn();
    put(need(box));
    await giveUp(opened);
    await nextTurn();
    renderProduction();
    await nextTurn();
    assert.equal(find(box)?.value ?? "Lens", "Lens");
    assert.equal(unsavedChanges(), false);
    c.first();
    await nextTurn();
    assert.equal(find(c.one + " .tag-rename-input")?.value ?? "Lens", "Lens");
    await saveNow(opened);
    assert.equal(lensName(), "Lens");
    assert.equal(unsavedChanges(), false);
  });
}

for (const c of LENS_CARDS) {
  test(`a shared script still has a name typed in the second panel when the writer goes back to ${c.from}`, async t => {
    const opened = await open(t, SHARED);
    startLensName(c, "");
    c.then();
    await nextTurn();
    put(need(c.two + " .tag-rename-input"));
    type("es");
    c.first();
    await nextTurn();
    assert.equal(need(c.one + " .tag-rename-input").value, "Lenses");
    assert.equal(unsavedChanges(), true);
    await saveNow(opened);
    assert.equal(lensName(), "Lenses");
    assert.equal(unsavedChanges(), false);
  });

  test(`a shared script adds a person begun in the ${c.from} panel once when Save is pressed in the other one`, async t => {
    const opened = await open(t, SHARED), person = " .tag-person-input", crew = () => names(currentDocument().people);
    c.first();
    click(c.one + ' [data-action="tag-person-new"][data-key="gear lens"]');
    put(need(c.one + person));
    type("Ze");
    c.then();
    await nextTurn();
    put(need(c.two + person));
    type("d");
    await saveNow(opened);
    assert.deepEqual(crew(), ["Ann", "Zed"]);
    assert.equal(find(c.two + person)?.value ?? "", "");
    assert.equal(unsavedChanges(), false);
    c.first();
    await nextTurn();
    assert.equal(find(c.one + person)?.value ?? "", "");
    await saveNow(opened);
    assert.deepEqual(crew(), ["Ann", "Zed"]);
    assert.equal(unsavedChanges(), false);
  });

  for (const [engine, refused] of [...ENGINES.map(engine => [engine, false]), [SHARED, true]]) {
    test(`a note begun in the ${c.from} panel${refused ? ", refused there," : ""} and finished in the other one is kept whole, in ${engine.name}`, async t => {
      const opened = await open(t, engine), note = " .tag-notes-input", read = () => tagOf(currentDocument(), "t_lens").notes;
      const release = refused ? sharedRecoverySession().hold("test-hold") : null;
      if (release) t.after(release);
      c.first();
      put(need(c.one + note));
      type("Wide");
      c.then();
      await nextTurn();
      release?.();
      assert.equal(need(c.two + note).value, "Wide");
      put(need(c.two + note));
      type(" one");
      document.activeElement.blur();
      await nextTurn();
      assert.equal(read(), "Wide one");
      c.first();
      await nextTurn();
      assert.equal(need(c.one + note).value, "Wide one");
      if (engine.shared) assert.equal(unsavedChanges(), false);
      await saveNow(opened);
      assert.equal(read(), "Wide one");
    });
  }
}

for (const [engine, refused] of [...ENGINES.map(engine => [engine, false]), [SHARED, true]]) {
  test(`a shot note begun in the B-roll list${refused ? ", refused there," : ""} and finished on the B-roll page is kept whole, in ${engine.name}`, async t => {
    const opened = await open(t, engine), read = () => shotOf(currentDocument()).notes;
    const list = '#broll-panel .broll-notes-input[data-id="b1"]', page = '#broll-page .broll-notes-input[data-id="b1"]';
    const release = refused ? sharedRecoverySession().hold("test-hold") : null;
    if (release) t.after(release);
    openBrollPanel();
    productionFootage.open("b1");
    put(need(list));
    type(" wide");
    if (refused) document.activeElement.blur();
    openBrollPage();
    await nextTurn();
    release?.();
    assert.equal(need(page).value, "Blue wide");
    put(need(page));
    type(" one");
    document.activeElement.blur();
    await nextTurn();
    assert.equal(read(), "Blue wide one");
    closeBrollPage();
    await nextTurn();
    assert.equal(need(list).value, "Blue wide one");
    if (engine.shared) assert.equal(unsavedChanges(), false);
    await saveNow(opened);
    assert.equal(read(), "Blue wide one");
    assert.equal(unsavedChanges(), false);
  });
}

const twice = (cat = "prop", name = "Mug") => {
  const made = script("Open boxes");
  for (const row of made.rows) row.visualText = label(cat, name);
  made.sections.push({ id: "H2", name: "Close", firstSceneId: "r2" });
  return made;
};
const byScene = (key = "prop mug") => { openProductionPanel(); click('#production-modes [data-group="by-scene"]'); tagPanelState.setTagExpanded(key); renderProduction(); };
const mugBoxes = (selector, key = "prop mug") => [...document.querySelectorAll("#production-panel " + selector + '[data-key="' + key + '"]')];
const cards = (selector, key) => mugBoxes(selector, key).map(input => input.value + (input.hasAttribute("data-unsaved") ? "*" : ""));
const away = async (how, back) => {
  if (how === "opening Gear") openGearPanel();
  else { click("#production-close"); renderProduction(); }
  await nextTurn();
  back();
  await nextTurn();
};

for (const how of ["opening Gear", "closing the panel"]) for (const at of [0, 1]) {
  test(`a shared script keeps words typed in card ${at + 1} of an item that By scene shows twice after ${how}`, async t => {
    const opened = await open(t, SHARED, twice());
    byScene();
    await nextTurn();
    tagPanelState.setTagAddingPerson("prop mug");
    renderProduction();
    assert.equal(mugBoxes(".tag-person-input").length, 2);
    put(mugBoxes(".tag-person-input")[at]);
    type("Zed");
    await away(how, byScene);
    assert.deepEqual(cards(".tag-person-input"), ["Zed*", "Zed*"]);
    assert.equal(unsavedChanges(), true);
    await saveNow(opened);
    assert.deepEqual(names(currentDocument().people), ["Ann", "Zed"]);
    assert.deepEqual(mugBoxes(".tag-person-input").map(input => input.value), ["", ""]);
    assert.equal(unsavedChanges(), false);
  });

  test(`a shared script keeps a name typed in card ${at + 1} of an item that By scene shows twice after ${how}`, async t => {
    const opened = await open(t, SHARED, twice());
    byScene();
    tagPanelState.setTagRenaming("prop mug");
    renderProduction();
    await nextTurn();
    put(mugBoxes(".tag-rename-input")[at]);
    type("s");
    await away(how, byScene);
    assert.deepEqual(cards(".tag-rename-input"), ["Mugs*", "Mugs*"]);
    assert.equal(unsavedChanges(), true);
    await saveNow(opened);
    assert.equal(tagOf(currentDocument(), "t_mug").name, "Mugs");
    assert.equal(unsavedChanges(), false);
  });
}

test("a shared script shows the newest words in both cards of an item that By scene shows twice", async t => {
  await open(t, SHARED, twice());
  byScene();
  tagPanelState.setTagRenaming("prop mug");
  renderProduction();
  await nextTurn();
  put(mugBoxes(".tag-rename-input")[0]);
  type("es");
  put(mugBoxes(".tag-rename-input")[1]);
  type("ZZ");
  await away("opening Gear", byScene);
  assert.deepEqual(cards(".tag-rename-input"), ["MugesZZ*", "MugesZZ*"]);
});

for (const at of [0, 1]) {
  test(`a shared script finishes in Gear a name begun in card ${at + 1} of an item that By scene shows twice`, async t => {
    const opened = await open(t, SHARED, twice("gear", "Lens")), rename = ".tag-rename-input", key = "gear lens";
    byScene(key);
    tagPanelState.setTagRenaming(key);
    renderProduction();
    await nextTurn();
    assert.equal(mugBoxes(rename, key).length, 2);
    put(mugBoxes(rename, key)[at]);
    type("es");
    gearCard();
    await nextTurn();
    put(need("#gear-panel " + rename));
    type(" kit");
    byScene(key);
    await nextTurn();
    assert.deepEqual(cards(rename, key), ["Lenses kit*", "Lenses kit*"]);
    await saveNow(opened);
    assert.equal(lensName(), "Lenses kit");
    assert.equal(unsavedChanges(), false);
  });

  test(`Save writes a note that a shared script first refused in card ${at + 1} of an item that By scene shows twice`, async t => {
    const opened = await open(t, SHARED, twice()), release = sharedRecoverySession().hold("test-hold");
    t.after(release);
    byScene();
    await nextTurn();
    put(mugBoxes(".tag-notes-input")[at]);
    type(" cup");
    document.activeElement.blur();
    renderProduction();
    await nextTurn();
    release();
    assert.equal(mugBoxes(".tag-notes-input")[at].value, "Blue cup");
    assert.equal(unsavedChanges(), true);
    await saveNow(opened);
    assert.equal(tagOf(currentDocument(), "t_mug").notes, "Blue cup");
    assert.equal(unsavedChanges(), false);
  });
}

for (const order of [[0, 1], [1, 0]]) test(`a shared script keeps both additions to one note typed in two cards while writes are refused, card ${order[0] + 1} first`, async t => {
  const opened = await open(t, SHARED, twice()), release = sharedRecoverySession().hold("test-hold");
  t.after(release);
  byScene();
  await nextTurn();
  for (const [at, words] of [[order[0], " cup"], [order[1], " holder"]]) {
    put(mugBoxes(".tag-notes-input")[at]);
    type(words);
  }
  document.activeElement.blur();
  renderProduction();
  await nextTurn();
  assert.deepEqual(mugBoxes(".tag-notes-input").map(input => input.value), ["Blue cup holder", "Blue cup holder"]);
  release();
  await saveNow(opened);
  await saveNow(opened);
  assert.equal(tagOf(currentDocument(), "t_mug").notes, "Blue cup holder");
  assert.equal(unsavedChanges(), false);
});

test("a shared script keeps a name typed back to the one the other panel still shows", async t => {
  const opened = await open(t, SHARED), box = "#production-panel .tag-rename-input";
  startLensName(LENS_CARDS[0], "");
  production("gear lens");
  await nextTurn();
  put(need(box));
  type(" wide");
  pressEnter(box);
  await nextTurn();
  assert.equal(lensName(), "Lens wide");
  tagPanelState.setTagRenaming("gear lens wide");
  renderProduction();
  put(need(box));
  eraseTo("Lens");
  renderProduction();
  await nextTurn();
  openGearPanel();
  await nextTurn();
  production("gear lens wide");
  await nextTurn();
  assert.equal(need(box).value, "Lens");
  assert.equal(unsavedChanges(), true);
  await saveNow(opened);
  assert.equal(lensName(), "Lens");
  assert.equal(unsavedChanges(), false);
});

test("a shared script keeps a refused shot note typed back to the one the B-roll list still shows", async t => {
  const opened = await open(t, SHARED), read = () => shotOf(currentDocument()).notes;
  const list = '#broll-panel .broll-notes-input[data-id="b1"]', page = '#broll-page .broll-notes-input[data-id="b1"]';
  openBrollPanel();
  productionFootage.open("b1");
  await nextTurn();
  openBrollPage();
  put(need(page));
  type(" wide");
  document.activeElement.blur();
  await nextTurn();
  assert.equal(read(), "Blue wide");
  const release = sharedRecoverySession().hold("test-hold");
  t.after(release);
  put(need(page));
  eraseTo("Blue");
  document.activeElement.blur();
  await nextTurn();
  closeBrollPage();
  await nextTurn();
  release();
  assert.equal(need(list).value, "Blue");
  assert.equal(unsavedChanges(), true);
  await saveNow(opened);
  assert.equal(read(), "Blue");
  assert.equal(unsavedChanges(), false);
});

const peerSet = (collection, id, fields) => { assert.equal(hook.nativePeer.registry({ kind: "set", collection, ids: [id], fields }).kind, "written"); };
const shotCard = action => () => { openBrollPanel(); productionFootage.open("b1"); if (action) click(`#broll-panel [data-action="${action}"][data-id="b1"]`); };
const scriptShotName = text => {
  const now = scriptShot(currentDocument());
  assert.equal(hook.nativePeer.delete("r2", 2, 2 + now.length, "visualText").kind, "written");
  assert.equal(hook.nativePeer.type("r2", 2, text, "visualText").kind, "written");
};
const PEER_NAMES = [
  ["the B-roll side panel shot name", text => { peerSet("shots", "b1", { name: text }); }],
  ["the B-roll list location", text => { peerSet("shots", "b1", { location: text }); }],
  ["the B-roll side panel name of a shot in the script", scriptShotName], ["the B-roll list name of a shot in the script", scriptShotName],
  ["the tag side panel name", text => { peerSet("tags", "t_lens", { name: text }); }],
  ["the Production item name", text => { peerSet("tags", "t_lens", { name: text }); }]
].map(([name, peer]) => ({ ...box(name), peer, named: true }));

const leaveBox = () => { elsewhere.focus(); };
const ALSO_STORED = [
  { ...box("the B-roll list Note"), store: text => { peerSet("shots", "b1", { notes: text }); }, leave: leaveBox, close: panelX("broll") },
  { ...box("the B-roll list location"), store: text => { peerSet("shots", "b1", { location: text }); }, leave: () => { pressEnter(box("the B-roll list location").box); }, close: panelX("broll") },
  { name: "the B-roll list line", box: '#broll-panel .broll-ref-input[data-id="b1"]', show: shotCard("broll-ref-edit"), read: doc => shotOf(doc).audioRef ?? "",
    store: text => { peerSet("shots", "b1", { audioRef: text }); }, leave: leaveBox, close: panelX("broll") },
  { ...box("the B-roll list name of a shot in the script"), store: scriptShotName, leave: leaveBox, close: panelX("broll") },
  { ...box("the B-roll side panel shot name"), store: text => { peerSet("shots", "b1", { name: text }); }, leave: leaveBox, close: byX },
  { ...box("the B-roll side panel Notes"), store: text => { peerSet("shots", "b1", { notes: text }); }, leave: leaveBox, close: byX },
  { ...box("the Production item name"), store: text => { peerSet("tags", "t_lens", { name: text }); }, leave: leaveBox, close: panelX("production") },
  { name: "the Production item note", box: '#production-panel .tag-notes-input[data-registry-id="t_mug"]', show: () => { production("prop mug"); },
    read: doc => tagOf(doc, "t_mug").notes, store: text => { peerSet("tags", "t_mug", { notes: text }); }, leave: leaveBox, close: panelX("production") },
  ...FIELDS.filter(field => field.name.includes("File path")).map(field => ({ ...field, store: field.peer, leave: leaveBox, close: byX }))
];

part = 1;

for (const c of ALSO_STORED) for (const refused of [false, true]) for (const [where, go] of [["still in the box", () => {}], ["out of the box", c.leave],
  ["in a closed panel", () => { elsewhere.focus(); c.close(); }]]) if (refused || where !== "in a closed panel") {
  test(`words ${refused ? "a shared script refused from" : "typed in"} ${c.name} that a co-writer stored too are not written over a later change, with the writer ${where}`, async t => {
    const opened = await open(t, SHARED);
    c.show();
    put(need(c.box));
    const release = refused ? sharedRecoverySession().hold("test-hold") : () => {};
    t.after(release);
    type("Zed");
    const words = need(c.box).value;
    if (refused) {
      ctrlS();
      go();
      await nextTurn();
      assert.equal(unsavedChanges(), true);
      release();
    }
    c.store(words);
    await nextTurn();
    await redrawn();
    if (!refused) { go(); await nextTurn(); }
    assert.equal(unsavedChanges(), false, "the script has the words");
    assert.notEqual(headerSays(), "Unsaved changes");
    assert.equal(find(".typed-unsaved"), null);
    c.store("Red");
    await nextTurn();
    await redrawn();
    assert.equal(unsavedChanges(), false);
    await saveNow(opened);
    assert.equal(c.read(currentDocument()), "Red");
    assert.equal(c.read(hook.read().peer), "Red");
  });
}

for (const c of [...PEER_NAMES, ...FIELDS.filter(field => !field.live)]) for (const typed of c.named ? ["", "Zed"] : ["Zed"]) {
  test(`${c.name} ${typed ? "holding words a co-writer stored too" : "that nobody typed in"} never writes over a co-writer's next words`, async t => {
    const opened = await open(t, SHARED);
    const store = async text => { c.peer(text); await nextTurn(); await redrawn(); };
    await c.show();
    put(need(c.box));
    type(typed);
    if (typed) await store(need(c.box).value);
    await store("Red");
    assert.equal(unsavedChanges(), false);
    await saveNow(opened);
    assert.equal(c.read(currentDocument()), "Red");
    assert.equal(c.read(hook.read().peer), "Red");
    if (!c.name.endsWith("Notes")) return;
    for (const shown of document.querySelectorAll('#workspace .broll-sheet-notes-input[data-id="b1"], #workspace .broll-insp-notes')) assert.equal(shown.value, "Red");
  });
}

for (const name of ["the B-roll side panel shot name", "the B-roll side panel new prop"]) {
  test(`words half typed in ${name} are there again when the panel is opened again`, async t => {
    await open(t, SHARED);
    const c = box(name);
    c.show();
    put(need(c.box));
    type("Zed");
    const words = need(c.box).value;
    byX();
    await nextTurn();
    c.show();
    assert.equal(need(c.box).value, words);
  });
}

for (const c of [...PEER_NAMES, box("the B-roll side panel new prop")]) {
  test(`${c.name} keeps words typed on and taken back after a co-writer's edit elsewhere`, async t => {
    const opened = await open(t, SHARED);
    c.show();
    put(need(c.box));
    type("Zed");
    const words = need(c.box).value;
    peerSet("shots", "b1", { owner: "p1" });
    peerSet("tags", "t_lens", { owner: "p1" });
    await nextTurn();
    await redrawn();
    type("!");
    eraseTo(words);
    assert.equal(unsavedChanges(), true);
    await saveNow(opened);
    assert.deepEqual([c.read(currentDocument())].flat(), [words]);
    assert.equal(unsavedChanges(), false);
  });
}

test("a shared script's Gear list that a co-writer made the same is not written over a later change", async t => {
  const opened = await open(t, SHARED), gear = () => names(currentDocument().productionTags.filter(tag => tag.cat === "gear"));
  openGearPanel();
  put(need("#gear-quickadd-input"));
  type("\nZed");
  assert.equal(hook.nativePeer.registry({ kind: "create", collection: "tags", fields: { cat: "gear", name: "Zed" } }).kind, "written");
  await nextTurn();
  assert.equal(unsavedChanges(), false);
  assert.equal(need("#gear-quickadd-input").hasAttribute("data-unsaved"), false);
  const zed = currentDocument().productionTags.find(tag => tag.name === "Zed").id;
  assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "tags", ids: [zed] }).kind, "written");
  await nextTurn();
  elsewhere.focus();
  renderProduction();
  assert.equal(need("#gear-quickadd-input").value, "Lens");
  assert.equal(need("#gear-quickadd-input").hasAttribute("data-unsaved"), false);
  await saveNow(opened);
  assert.deepEqual(gear(), ["Lens"]);
});

const gearNamesNow = () => names(currentDocument().productionTags.filter(tag => tag.cat === "gear")).sort();
const peerGear = (name, notes = "") => {
  assert.equal(hook.nativePeer.registry({ kind: "create", collection: "tags", fields: { cat: "gear", name, notes } }).kind, "written");
};
for (const [how, finish] of [["Update list", async () => { click("#gear-quickadd-save"); await nextTurn(); }], ["Save", saveNow]]) for (const [when, script] of [
  ["when the lists were equal", async () => { type("\nTripod"); peerGear("Tripod", "Rented"); await nextTurn(); await redrawn(); }],
  ["before the name was finished", async () => {
    type("\nTri");
    peerGear("Tripod", "Rented");
    await nextTurn();
    type("pod");
    peerSet("tags", "t_lens", { notes: "Wide" });
    await nextTurn();
    await redrawn();
  }],
  ["and one more since", async () => {
    type("\nTripod");
    peerGear("Tripod", "Rented");
    await nextTurn();
    await redrawn();
    peerGear("Battery");
    await nextTurn();
    await redrawn();
  }]
]) {
  test(`going on with a line of a shared script's Gear list keeps the item a co-writer added under its first words ${when}, with ${how}`, async t => {
    const opened = await open(t, SHARED);
    openGearPanel();
    put(need("#gear-quickadd-input"));
    await script();
    type(" small");
    await finish(opened);
    const more = when === "and one more since" ? ["Battery"] : [];
    assert.deepEqual(gearNamesNow(), [...more, "Lens", "Tripod", "Tripod small"]);
    assert.equal(currentDocument().productionTags.find(tag => tag.name === "Tripod").notes, "Rented");
    assert.equal(hook.read().peer.productionTags.find(tag => tag.name === "Tripod").notes, "Rented");
    assert.equal(unsavedChanges(), false);
  });
}

for (const before of [true, false]) for (const how of ["Update list", "Save"]) {
  test(`Gear keeps a co-writer's matching item across a panel switch ${before ? "before" : "after"} typing on, with ${how}`, async t => {
    const opened = await open(t, SHARED);
    openGearPanel();
    put(need("#gear-quickadd-input"));
    type("\nTripod");
    peerGear("Tripod", "Rented");
    await redrawn();
    if (!before) type(" small");
    elsewhere.focus();
    openProductionPanel();
    openGearPanel();
    put(need("#gear-quickadd-input"));
    if (before) type(" small");
    if (how === "Save") await saveNow(opened);
    else { click("#gear-quickadd-save"); await nextTurn(); }
    for (const doc of [currentDocument(), hook.read().peer]) {
      const gear = doc.productionTags.filter(tag => tag.cat === "gear");
      assert.deepEqual(names(gear).sort(), ["Lens", "Tripod", "Tripod small"]);
      assert.equal(gear.find(tag => tag.name === "Tripod").notes, "Rented");
    }
    assert.equal(unsavedChanges(), false);
  });
}

for (const [at, text, expected] of [[0, "Small ", "Small Tripod"], [3, "-", "Tri-pod"], [6, " small", "Tripod small"]]) {
  test(`editing a matching Gear line to ${expected} keeps the co-writer's item added while Gear was closed`, async t => {
    const opened = await open(t, SHARED);
    openGearPanel();
    put(need("#gear-quickadd-input"));
    type("\nTripod");
    elsewhere.focus();
    click("#gear-close");
    peerGear("Tripod", "Rented");
    await redrawn();
    openGearPanel();
    const box = need("#gear-quickadd-input");
    assert.equal(box.value, "Lens\nTripod");
    put(box, "Lens\n".length + at);
    type(text);
    await saveNow(opened);
    for (const doc of [currentDocument(), hook.read().peer]) {
      const gear = doc.productionTags.filter(tag => tag.cat === "gear");
      assert.deepEqual(names(gear).sort(), ["Lens", "Tripod", expected].sort());
      assert.equal(gear.find(tag => tag.name === "Tripod").notes, "Rented");
    }
  });
}

test("a line taken out of a shared script's Gear list on a later visit still removes the co-writer's item", async t => {
  const opened = await open(t, SHARED);
  openGearPanel();
  put(need("#gear-quickadd-input"));
  type("\nTripod");
  peerGear("Tripod");
  await nextTurn();
  await redrawn();
  elsewhere.focus();
  renderProduction();
  put(need("#gear-quickadd-input"));
  eraseTo("Lens");
  await saveNow(opened);
  assert.deepEqual(gearNamesNow(), ["Lens"]);
});

const RENAMES = [
  { ...box("the Production item name"), peer: text => { peerSet("tags", "t_lens", { name: text }); } },
  { name: "the Gear item name", box: "#gear-list .tag-rename-input", read: doc => tagOf(doc, "t_lens").name, start: "Lens", peer: text => { peerSet("tags", "t_lens", { name: text }); },
    show: () => { openGearPanel(); tagPanelState.setTagExpanded("gear lens"); tagPanelState.setTagRenaming("gear lens"); renderProduction(); } },
  { ...box("the B-roll list name of a shot in the script"), peer: scriptShotName },
  { ...box("the B-roll side panel name of a shot in the script"), peer: scriptShotName },
  { ...box("the B-roll side panel shot name"), peer: text => { peerSet("shots", "b1", { name: text }); } }
];
for (const c of RENAMES) {
  const openRename = async t => {
    const opened = await open(t, SHARED);
    c.show();
    put(need(c.box));
    return { ...opened, store: async text => { c.peer(text); await nextTurn(); await redrawn(); } };
  };
  const stays = value => {
    assert.equal(document.activeElement, need(c.box), "the box keeps the cursor");
    assert.equal(need(c.box).value, value);
    assert.equal(need(c.box).selectionStart, value.length);
  };
  test(`${c.name} that nobody typed in stays open on a co-writer's new name and closes with Enter`, async t => {
    const { store, show } = await openRename(t);
    await store("Pierhead");
    stays("Pierhead");
    pressEnter(c.box);
    await nextTurn();
    assert.equal(find(c.box), null);
    assert.equal(show.mock.callCount(), 0, "no warning");
    assert.equal(c.read(currentDocument()), "Pierhead");
  });
  test(`${c.name} is typed on from a co-writer's new name`, async t => {
    const { store } = await openRename(t);
    await store("Pierhead");
    type(" two");
    pressEnter(c.box);
    await nextTurn();
    assert.equal(find(c.box), null);
    assert.equal(c.read(currentDocument()), "Pierhead two");
    assert.equal(c.read(hook.read().peer), "Pierhead two");
    assert.equal(unsavedChanges(), false);
  });
  for (const [how, more] of [["closes with Enter", ""], ["is typed on", "!"]]) {
    test(`${c.name} holding the name a co-writer stored too stays open and ${how}`, async t => {
      const { store, show } = await openRename(t);
      type("Zed");
      await store(c.start + "Zed");
      stays(c.start + "Zed");
      type(more);
      pressEnter(c.box);
      await nextTurn();
      assert.equal(find(c.box), null);
      assert.equal(show.mock.calls.filter(call => call.arguments[1] === "warn").length, 0, "no warning");
      assert.equal(c.read(currentDocument()), c.start + "Zed" + more);
      assert.equal(c.read(hook.read().peer), c.start + "Zed" + more);
    });
  }
}

test("a hidden Production box cannot take a rename meant for a new Gear item with the old name", async t => {
  await open(t, SHARED);
  RENAMES[0].show();
  openGearPanel();
  peerSet("tags", "t_lens", { name: "Optic" });
  await redrawn();
  const selector = RENAMES[1].box;
  put(need(selector));
  press("Escape");
  peerGear("Lens", "Rented");
  await redrawn();
  const card = '#gear-list .tag-entity[data-key="gear lens"]';
  if (!find(card + ' [data-action="tag-rename"]')) click(card + ' [data-action="tag-expand"]');
  click(card + ' [data-action="tag-rename"]');
  put(need(selector));
  assert.equal(need(selector).value, "Lens");
  openProductionPanel();
  openGearPanel();
  put(need(selector));
  assert.equal(need(selector).value, "Lens");
  type(" new");
  pressEnter(selector);
  await nextTurn();
  for (const doc of [currentDocument(), hook.read().peer]) {
    assert.equal(tagOf(doc, "t_lens").name, "Optic");
    assert.equal(doc.productionTags.find(tag => tag.notes === "Rented").name, "Lens new");
  }
});

for (const c of RENAMES.slice(2, 4)) for (const more of ["", " two"]) {
  test(`${c.name} accepts Enter after taking back a letter beside a co-writer's rename${more ? " and typing on" : ""}`, async t => {
    const { show } = await open(t, SHARED);
    c.show();
    put(need(c.box));
    type("x");
    c.peer("Pierhead");
    await until(() => need(c.box).defaultValue === "Pierhead", "the box is redrawn with the name the co-writer stored");
    eraseTo(c.start);
    assert.equal(need(c.box).value, "Pierhead");
    type(more);
    pressEnter(c.box);
    await nextTurn();
    assert.equal(show.mock.callCount(), 0);
    assert.equal(find(c.box), null);
    assert.equal(c.read(currentDocument()), "Pierhead" + more);
    assert.equal(c.read(hook.read().peer), "Pierhead" + more);
  });
}

test("the reopened B-roll inspector starts from the name a co-writer gave the shot while it was closed", async t => {
  const c = RENAMES[3];
  const { show } = await open(t, SHARED);
  c.show();
  click('#workspace [aria-label="Close inspector"]');
  c.peer("Pierhead");
  await redrawn();
  openWorkspaceInspector("b2");
  put(need(c.box));
  assert.equal(need(c.box).value, "Pierhead");
  type(" two");
  pressEnter(c.box);
  await nextTurn();
  assert.equal(show.mock.callCount(), 0);
  assert.equal(find(c.box), null);
  assert.equal(c.read(currentDocument()), "Pierhead two");
  assert.equal(c.read(hook.read().peer), "Pierhead two");
});

for (const c of RENAMES.slice(2, 4)) test(`${c.name} half typed when a co-writer renames the shot is not written over their name`, async t => {
  const { show } = await open(t, SHARED);
  c.show();
  put(need(c.box));
  type("Zed");
  c.peer("Pierhead");
  await nextTurn();
  await redrawn();
  pressEnter(c.box);
  await nextTurn();
  assert.equal(show.mock.calls.filter(call => call.arguments[1] === "warn").length, 1);
  assert.equal(need(c.box).value, c.start + "Zed");
  assert.equal(c.read(currentDocument()), "Pierhead");
  assert.equal(c.read(hook.read().peer), "Pierhead");
  assert.equal(unsavedChanges(), true);
});

for (const engine of SOLO) for (const [how, finish] of [["Enter", c => { pressEnter(c.box); }], ["Save", ctrlS]]) test(`the B-roll list name typed on in ${engine.name} after an Undo is stored by ${how}`, async t => {
  const c = box("the B-roll list name of a shot in the script");
  await open(t, engine);
  c.show();
  put(need(c.box));
  type(" two");
  pressEnter(c.box);
  await nextTurn();
  assert.equal(c.read(currentDocument()), "Dock two");
  c.show();
  put(need(c.box));
  type("Zed");
  notifiedUndo.undo();
  await nextTurn();
  await redrawn();
  assert.equal(c.read(currentDocument()), "Dock");
  assert.equal(need(c.box).value, "Dock twoZed");
  need(c.box).focus();
  finish(c);
  await nextTurn();
  assert.equal(c.read(currentDocument()), "Dock twoZed");
});

test("lines taken out of a shared script's Gear list after a Save are removed, a co-writer's item too", async t => {
  const opened = await open(t, SHARED);
  openGearPanel();
  put(need("#gear-quickadd-input"));
  type("\nTripod");
  peerGear("Tripod");
  await nextTurn();
  await redrawn();
  type(" small");
  await saveNow(opened);
  await redrawn();
  assert.equal(need("#gear-quickadd-input").value, "Lens\nTripod\nTripod small");
  assert.equal(document.activeElement, need("#gear-quickadd-input"));
  eraseTo("Lens");
  await saveNow(opened);
  assert.deepEqual(gearNamesNow(), ["Lens"]);
});

for (const c of RENAMES.slice(0, 2)) test(`${c.name} stays open when its writer types the name a co-writer has just given the item`, async t => {
  await open(t, SHARED);
  c.show();
  put(need(c.box));
  type(" wi");
  c.peer("Lens wide");
  await nextTurn();
  await redrawn();
  type("de");
  peerSet("tags", "t_lens", { owner: "p1" });
  await nextTurn();
  await redrawn();
  assert.equal(document.activeElement, need(c.box));
  assert.equal(need(c.box).value, "Lens wide");
});

for (const [name, selector, show, words, finish] of [
  ["the Gear list", "#gear-quickadd-input", openGearPanel, "\nZed", () => { click("#gear-quickadd-save"); }],
  ["the B-roll list new shot", "#broll-add-input", openBrollPanel, "Zed", () => { press("Enter"); }]
]) {
  test(`${name} in a shared script loses its unsaved outline once its words are stored`, async t => {
    await open(t, SHARED);
    show();
    put(need(selector));
    type(words);
    assert.equal(need(selector).hasAttribute("data-unsaved"), true);
    finish();
    await nextTurn();
    assert.equal(unsavedChanges(), false);
    assert.equal(need(selector).hasAttribute("data-unsaved"), false);
  });
}

test("a taken name that a shared script's panel only shows at its top is not merged by Save either", async t => {
  const opened = await open(t, SHARED, twins()), c = TWINS[1];
  c.show();
  put(need(c.box));
  need(c.box).select();
  type(c.typed);
  click('#production-modes [data-group="shoot"]');
  await nextTurn();
  assert.equal(need("#production-list .typed-unsaved-text").value, c.typed);
  const before = content();
  await saveNow(opened);
  assert.equal(content(), before);
  assert.equal(unsavedChanges(), true);
  assert.match(opened.show.mock.calls.at(-1).arguments[0], /already an item called Mug\./);
});

test("a refused note in a closed B-roll list is stored by a later Save without the shot half typed below it", async t => {
  const opened = await open(t, SHARED), note = box("the B-roll list Note"), shot = box("the B-roll list new shot");
  note.show();
  put(need(note.box));
  const release = sharedRecoverySession().hold("test-hold");
  t.after(release);
  type("Zed");
  put(need(shot.box));
  type("Yak");
  panelX("broll")();
  release();
  await saveNow(opened);
  assert.equal(note.read(currentDocument()), "BlueZed");
  assert.deepEqual(shot.read(currentDocument()), shot.had);
  assert.equal(unsavedChanges(), false);
});

for (const [how, leave, name] of [["written by a later Save while its box is open", () => {}, "Lenses"],
  ["given up with Escape", () => { press("Escape"); }, "Lens"], ["given up with X", byX, "Lens"]]) {
  test(`a new name in the tag side panel that a shared script refused is ${how}`, async t => {
    const opened = await open(t, SHARED);
    const c = box("the tag side panel name");
    c.show();
    put(need(c.box));
    const release = sharedRecoverySession().hold("test-hold");
    t.after(release);
    type("es");
    await saveNow(opened);
    assert.equal(unsavedChanges(), true);
    leave();
    await nextTurn();
    assert.equal(unsavedChanges(), name === "Lenses");
    release();
    await saveNow(opened);
    assert.equal(c.read(currentDocument()), name);
    assert.equal(unsavedChanges(), false);
  });
}

test("the Inspector keeps a half-typed name and the unsaved mark after a co-writer renames the item", async t => {
  const opened = await open(t, SHARED);
  const c = box("the tag side panel name");
  c.show();
  put(need(c.box));
  type("es");
  assert.equal(headerSays(), "Unsaved changes");
  assert.equal(hook.nativePeer.registry({ kind: "set", collection: "tags", ids: ["t_lens"], fields: { name: "Glass" } }).kind, "written");
  await nextTurn();
  assert.equal(document.activeElement, need(c.box));
  assert.equal(need(c.box).value, "Lenses");
  assert.equal(unsavedChanges(), true);
  assert.equal(headerSays(), "Unsaved changes");
  await saveNow(opened);
  assert.equal(c.read(currentDocument()), "Lenses");
  assert.equal(c.read(hook.read().peer), "Lenses");
});

const twins = () => {
  const made = script("Open boxes");
  made.rows[0].visualText += " " + label("prop", "Mugshot");
  made.productionTags.push({ id: "t_shot", cat: "prop", name: "Mugshot", owner: "", notes: "Photo", status: "have" },
    { id: "t_cap", cat: "gear", name: "Lens cap", owner: "", notes: "Black", status: "have" });
  return made;
};
const TWINS = [
  { name: "the side panel", box: '#workspace .tag-insp [data-field="rename"]', id: "t_shot", cat: "prop", typed: "Mug", rest: " rack",
    show: () => { openWorkspace("production", "items"); openWorkspaceInspector("prop mugshot"); click('#workspace .tag-insp [data-act="rename"]'); } },
  { name: "the Production panel", box: "#production-list .tag-rename-input", id: "t_shot", cat: "prop", typed: "Mug", rest: " rack",
    show: () => { production("prop mugshot"); tagPanelState.setTagRenaming("prop mugshot"); renderProduction(); } },
  { name: "Gear", box: "#gear-list .tag-rename-input", id: "t_cap", cat: "gear", typed: "Lens", rest: " hood",
    show: () => { openGearPanel(); tagPanelState.setTagExpanded("gear lens cap"); tagPanelState.setTagRenaming("gear lens cap"); renderProduction(); } }
];

for (const engine of ENGINES) for (const c of TWINS) for (const merges of [false, true]) {
  test(`Save leaves a name another item already has in its box in ${c.name}, and Enter ${merges ? "merges the two" : "after more letters renames"}, in ${engine.name}`, async t => {
    const opened = await open(t, engine, twins());
    const items = () => names(currentDocument().productionTags.filter(tag => tag.cat === c.cat)).sort();
    c.show();
    put(need(c.box));
    need(c.box).select();
    type(c.typed);
    const before = content();
    for (let i = 0; i < 2; i++) {
      opened.show.mock.resetCalls();
      await saveNow(opened);
      assert.equal(content(), before, "both items stay as they are");
      assert.equal(headerSays(), "Unsaved changes");
      assert.match(opened.show.mock.calls[0].arguments[0], new RegExp("already an item called " + c.typed + "\\."));
      assert.equal(document.activeElement, need(c.box));
      assert.equal(need(c.box).value, c.typed);
    }
    if (!merges) type(c.rest);
    const offered = t.mock.method(notices, "showAction", () => {});
    opened.show.mock.resetCalls();
    pressEnter(c.box);
    await settle();
    assert.deepEqual([...offered.mock.calls, ...opened.show.mock.calls].map(call => call.arguments[0]).filter(words => /item is gone/.test(words)), []);
    assert.deepEqual(items(), merges ? [c.typed] : [c.typed, c.typed + c.rest]);
    assert.equal(openBoxes.open(), false);
  });
}

const toasts = () => [...document.querySelectorAll("#toast-host .toast")].map(toast => toast.textContent);
const withId = made => ({ ...made, docId: "d" + (++restores).toString(16).padStart(32, "0") });
async function restoreFromHistory() {
  document.querySelectorAll("#toast-host .toast").forEach(toast => toast.remove());
  historyPanelControls().openHistoryPanel();
  assert.equal(need("#history-panel").hidden, false, "Version history opens in any case");
  await historyPanelControls().renderHistory();
  return historyPanelControls().restoreSnapshotFromCard(need('#history-panel [data-action="restore-snapshot"]'));
}

for (const engine of SOLO) for (const c of TWINS) for (const [how, finish] of [["given up with Escape", () => { press("Escape"); }], ["finished with Enter", () => { pressEnter(c.box); }]]) {
  test(`a name another item already has, left in ${c.name}, stops a restore by its name until it is ${how}, in ${engine.name}`, async t => {
    await open(t, engine, withId(twins()));
    await chosenVersion();
    c.show();
    put(need(c.box));
    need(c.box).select();
    type(c.typed);
    const before = content(), item = tagOf(currentDocument(), c.id).name;
    assert.equal(await restoreFromHistory(), "open-box");
    renderProduction();
    await redrawn();
    assert.equal(content(), before);
    assert.equal(await restoreFromHistory(), "open-box", "also after the panels are drawn again");
    assert.deepEqual(openBoxNames(), ["the new name for “" + item + "” in " + (c.name === "the side panel" ? "the item side panel" : "Production")]);
    assert.ok(toasts().some(text => text.includes(openBoxNames()[0])), "the notice names the box");
    if (c.name === "the Production panel") openProductionPanel();
    else if (c.name === "Gear") openGearPanel();
    else { openWorkspace("production", "items"); openWorkspaceInspector("prop mug"); openWorkspaceInspector("prop mugshot"); }
    assert.equal(need(c.box).value, c.typed, "the words are in their box again");
    need(c.box).focus();
    finish();
    await settle();
    assert.equal(openBoxes.open(), false);
    assert.equal(tagOf(currentDocument(), c.id)?.name === item, how !== "finished with Enter");
    assert.equal(await restoreFromHistory(), "restored");
  });
}

for (const engine of SOLO) test(`a refused name typed on in Production is held as it was last typed, in ${engine.name}`, async t => {
  const opened = await open(t, engine, twins()), c = TWINS[1];
  c.show();
  put(need(c.box));
  need(c.box).select();
  type(c.typed);
  await saveNow(opened);
  type(" rack");
  panelX("production")();
  await nextTurn();
  assert.equal(openBoxes.open(), true);
  await saveNow(opened);
  assert.equal(tagOf(currentDocument(), c.id).name, "Mug rack");
  assert.equal(openBoxes.open(), false);
});

for (const engine of SOLO) for (const c of TWINS) test(`replacing the rows on import keeps a refused name left in ${c.name}, in ${engine.name}`, async t => {
  await open(t, engine, withId(twins()));
  c.show();
  put(need(c.box));
  need(c.box).select();
  type(c.typed);
  historyPanelControls().openHistoryPanel();
  await settle();
  const named = openBoxNames();
  assert.equal(named.length, 1);
  importControls().openImportModal();
  need('input[name="import-split"][value="paragraph"]').checked = true;
  need("#import-textarea").value = "One new row";
  need("#import-replace").checked = true;
  click("#import-confirm");
  await redrawn();
  assert.deepEqual(currentDocument().rows.map(row => row.audioText), ["One new row"]);
  assert.deepEqual(openBoxNames(), named);
  if (c.name === "the Production panel") openProductionPanel();
  else if (c.name === "Gear") openGearPanel();
  else { openWorkspace("production", "items"); openWorkspaceInspector("prop mugshot"); }
  assert.equal(need(c.box).value, c.typed);
});

for (const engine of SOLO) test(`deleting an item in ${engine.name} keeps its refused name at the top of the list`, async t => {
  await open(t, engine, twins());
  const c = TWINS[2];
  c.show();
  put(need(c.box));
  need(c.box).select();
  type(c.typed);
  historyPanelControls().openHistoryPanel();
  openGearPanel();
  for (let i = 0; i < 2; i++) click('#gear-list .tag-entity[data-key="gear lens cap"] [data-action="tag-delete"]');
  await redrawn();
  assert.equal(tagOf(currentDocument(), "t_cap"), undefined);
  assert.equal(need("#gear-list .typed-unsaved-text").value, c.typed);
  assert.equal(openBoxes.open(), false);
  click('#gear-list [data-action="typed-unsaved-dismiss"]');
  assert.equal(find("#gear-list .typed-unsaved"), null);
});

for (const engine of SOLO) test(`a refused name goes with its script when another one is opened, in ${engine.name}`, async t => {
  await open(t, engine, twins());
  TWINS[1].show();
  put(need(TWINS[1].box));
  need(TWINS[1].box).select();
  type("Mug");
  historyPanelControls().openHistoryPanel();
  assert.equal(openBoxes.open(), true);
  adoptReplacement(migrateRows(twins()));
  assert.equal(openBoxes.open(), false);
  openProductionPanel();
  assert.equal(find("#production-list .typed-unsaved"), null);
});

const LONG = "Dock " + "g".repeat(220);
const longLine = '<span class="broll-key" data-broll-id="b2" contenteditable="false">B-roll:</span> ' + LONG;
function growLine(row = "r2") {
  const cell = need(`#rows .cell-editable[data-id="${row}"][data-field="visualText"]`);
  cell.focus();
  const { node, offset } = posToDom(cell, cell.textContent.length), data = " " + "g".repeat(220);
  document.getSelection().setBaseAndExtent(node, offset, node, offset);
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const before = new window.InputEvent("beforeinput", { inputType: "insertText", data, bubbles: true, cancelable: true });
  Object.defineProperty(before, "getTargetRanges", { value: () => [range.cloneRange()] });
  if (!cell.dispatchEvent(before)) return;
  range.insertNode(document.createTextNode(data));
  cell.dispatchEvent(new window.InputEvent("input", { inputType: "insertText", data, bubbles: true }));
}
const SHOT_NAMES = [
  { name: "the side panel", box: "#workspace .broll-insp-rename-input", where: "the B-roll side panel",
    show: () => { openWorkspace("production", "broll"); openWorkspaceInspector("b2"); }, rename: () => { click('#workspace [data-act="rename"]'); },
    leave: [["another shot", () => { openWorkspaceInspector("b1"); }], ["a closed side panel", byX], ["a closed workspace", closeWorkspace]] },
  { name: "the B-roll list", box: '#broll-panel .broll-rename-input[data-id="b2"]', where: "the B-roll list",
    show: () => { openBrollPanel(); productionFootage.open("b2"); },
    rename: () => { click('#broll-panel [data-action="broll-menu"][data-id="b2"]'); click('#broll-panel [data-action="broll-rename"][data-id="b2"]'); },
    leave: [["a closed panel", panelX("broll")]] }
];
const TOO_LONG = "The shot name is longer than the panel can show. Edit it in the script.";

for (const engine of ENGINES) for (const c of SHOT_NAMES) {
  test(`Rename in ${c.name} does not start on a line too long for it, in ${engine.name}`, async t => {
    const made = withId(script("Open boxes"));
    made.rows[1].visualText = longLine;
    const opened = await open(t, engine, made);
    c.show();
    opened.show.mock.resetCalls();
    c.rename();
    assert.deepEqual(opened.show.mock.calls.map(call => call.arguments), [[TOO_LONG, "warn"]]);
    assert.equal(find(c.box), null);
    assert.equal(openBoxes.open(), false);
  });
}

for (const engine of SOLO) for (const c of SHOT_NAMES) for (const [left, leave] of c.leave) {
  test(`a new name refused in ${c.name} because its line grew is named, and can be cancelled after ${left}, in ${engine.name}`, async t => {
    await open(t, engine, withId(script("Open boxes")));
    await chosenVersion();
    c.show();
    c.rename();
    growLine();
    await redrawn();
    put(need(c.box));
    need(c.box).select();
    type("Zed");
    pressEnter(c.box);
    await settle();
    assert.equal(need(c.box).value, "Zed");
    leave();
    await nextTurn();
    assert.equal(await restoreFromHistory(), "open-box");
    assert.equal(openBoxNames().length, 1);
    assert.ok(openBoxNames()[0].startsWith("the new name for “Dock ggg") && openBoxNames()[0].endsWith("…” in " + c.where), openBoxNames()[0]);
    assert.ok(toasts().some(text => text.includes(openBoxNames()[0])));
    c.show();
    assert.equal(need(c.box).value, "Zed", "the form is there again");
    need(c.box).focus();
    press("Escape");
    await settle();
    assert.equal(openBoxes.open(), false);
    assert.equal(await restoreFromHistory(), "restored");
  });
}

const heldNames = () => {
  const made = withId(twins());
  made.rows.push({ id: "r3", audioText: "Seven", visualText: '<span class="broll-key" data-broll-id="b3" contenteditable="false">B-roll:</span> Harbour', status: "todo" });
  return made;
};
const ITEMS = [{ id: "t_cap", key: "gear lens cap", name: "Lens cap", typed: "Lens" }, { id: "t_shot", key: "prop mugshot", name: "Mugshot", typed: "Mug" }];
const SHOTS = [{ id: "b2", row: "r2", name: "Dock", typed: "Zed" }, { id: "b3", row: "r3", name: "Harbour", typed: "Yam" }];
const itemPlace = {
  things: ITEMS, refuse: () => {},
  remove: ({ key }) => { production(key); for (let i = 0; i < 2; i++) click(`#production-list .tag-entity[data-key="${key}"] [data-action="tag-delete"]`); },
  peerRemove: ({ id }) => { assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "tags", ids: [id] }).kind, "written"); }
};
const shotPlace = {
  things: SHOTS, refuse: ({ row }) => { growLine(row); },
  remove: async ({ id, row }) => {
    for (let i = 0; i < 2; i++) menuItem(row, "delete-row")?.click();
    await redrawn();
    openBrollPanel();
    productionFootage.open(id);
    click(`#broll-panel [data-action="broll-menu"][data-id="${id}"]`);
    for (let i = 0; i < 2 && find(`#broll-panel [data-action="broll-delete"][data-id="${id}"]`); i++) click(`#broll-panel [data-action="broll-delete"][data-id="${id}"]`);
  },
  peerRemove: ({ id, row }) => {
    assert.equal(hook.nativePeer.removeBeat(row).kind, "written");
    assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "shots", ids: [id] }).kind, "written");
  }
};
const HELD_PLACES = [
  { ...itemPlace, name: "the item side panel", box: () => '#workspace .tag-insp [data-field="rename"]',
    show: ({ key }) => { openWorkspace("production", "items"); openWorkspaceInspector(key); }, rename: () => { click('#workspace .tag-insp [data-act="rename"]'); } },
  { ...itemPlace, name: "the Production panel", list: "#production-list", showList: () => { production(null); }, box: ({ key }) => `#production-list .tag-rename-input[data-key="${key}"]`,
    show: ({ key }) => { production(key); }, rename: ({ key }) => { tagPanelState.setTagRenaming(key); renderProduction(); } },
  { ...shotPlace, name: "the B-roll side panel", list: "#workspace .broll-sheet", showList: () => { openWorkspace("production", "broll"); }, box: () => "#workspace .broll-insp-rename-input",
    show: ({ id }) => { openWorkspace("production", "broll"); openWorkspaceInspector(id); }, rename: () => { click('#workspace [data-act="rename"]'); } },
  { ...shotPlace, name: "the B-roll list", list: "#broll-list", showList: () => { openBrollPanel(); }, box: ({ id }) => `#broll-panel .broll-rename-input[data-id="${id}"]`,
    show: ({ id }) => { openBrollPanel(); productionFootage.open(id); },
    rename: ({ id }) => { click(`#broll-panel [data-action="broll-menu"][data-id="${id}"]`); click(`#broll-panel [data-action="broll-rename"][data-id="${id}"]`); } }
];
const replacing = async engine => engine.shared ? writeOpenBoxes() ? "restored" : "open-box" : restoreFromHistory();

async function leaveRefused(place, thing) {
  place.show(thing);
  place.rename(thing);
  place.refuse(thing);
  await redrawn();
  put(need(place.box(thing)));
  need(place.box(thing)).select();
  type(thing.typed);
  if (place.things === SHOTS) pressEnter(place.box(thing));
  else writeOpenBoxes();
  await settle();
  assert.equal(need(place.box(thing)).value, thing.typed, "refused, and still in its box");
}
function goBackTo(place, thing) {
  place.show(thing);
  if (!find(place.box(thing))) place.rename(thing);
  assert.equal(need(place.box(thing)).value, thing.typed, "the words are in their box again");
  need(place.box(thing)).focus();
  need(place.box(thing)).select();
}
const HELD_ENDS = [
  ["emptied", place => { goBackTo(place, place.things[0]); eraseTo(""); }],
  ["typed back to the stored name", place => {
    goBackTo(place, place.things[0]);
    const box = document.activeElement, stored = box.defaultValue;
    eraseTo("");
    type(stored);
  }],
  ["left behind by an item deleted here", place => place.remove(place.things[0]), true],
  ["left behind by an item a co-writer deleted", place => { place.peerRemove(place.things[0]); }, true]
];
for (const engine of ENGINES) for (const place of HELD_PLACES) {
  for (const [how, end, removed] of HELD_ENDS) if (engine.shared || !how.includes("co-writer")) {
    test(`a name refused in ${place.name} and ${how} stops no restore, in ${engine.name}`, async t => {
      const opened = await open(t, engine, heldNames()), [thing] = place.things;
      const offered = t.mock.method(notices, "showAction", () => {});
      if (!engine.shared) await chosenVersion();
      await leaveRefused(place, thing);
      historyPanelControls().openHistoryPanel();
      await settle();
      assert.equal(await replacing(engine), "open-box");
      assert.equal(openBoxNames().length, 1);
      await end(place);
      await redrawn();
      if (removed) assert.equal((place.things === SHOTS ? shotOf : tagOf)(currentDocument(), thing.id), undefined, "the record is gone");
      if (removed && place.list) {
        place.showList();
        assert.equal(need(place.list + " .typed-unsaved-text").value, thing.typed, "the words are at the top of the list");
      }
      assert.equal(await replacing(engine), "restored");
      assert.deepEqual(openBoxNames(), []);
      if (!removed) return;
      const told = [...opened.show.mock.calls.map(call => call.arguments[0]), ...offered.mock.calls.map(call => call.arguments[0])];
      assert.equal(told.filter(text => /removed, so|item is gone/i.test(text)).length, 1, "one notice says so: " + told.join(" | "));
    });
  }
  test(`two names refused in ${place.name} both wait and can both be reached, in ${engine.name}`, async t => {
    await open(t, engine, heldNames());
    if (!engine.shared) await chosenVersion();
    for (const thing of place.things) await leaveRefused(place, thing);
    historyPanelControls().openHistoryPanel();
    await settle();
    assert.equal(await replacing(engine), "open-box");
    assert.equal(openBoxNames().length, 2, openBoxNames().join("; "));
    for (const thing of place.things) {
      assert.equal(await replacing(engine), "open-box");
      goBackTo(place, thing);
      press("Escape");
      await settle();
    }
    assert.deepEqual(openBoxNames(), []);
    assert.equal(await replacing(engine), "restored");
  });
}

for (const engine of ENGINES) test(`an item with a refused name that is deleted, put back, refused again and deleted again gives its name both times, in ${engine.name}`, async t => {
  await open(t, engine, heldNames());
  const offered = t.mock.method(notices, "showAction", () => {}), copied = t.mock.method(clipboard, "copyText", async () => true);
  const [place] = HELD_PLACES, [thing, other] = ITEMS;
  for (const typed of ["Lens", "LENS"]) {
    await leaveRefused(place, { ...thing, typed });
    place.show(other);
    offered.mock.resetCalls();
    copied.mock.resetCalls();
    place.remove(thing);
    await redrawn();
    assert.equal(tagOf(currentDocument(), thing.id), undefined, "the item is gone");
    assert.equal(writeOpenBoxes(), true);
    const told = offered.mock.calls.filter(call => /item is gone/.test(call.arguments[0]));
    assert.equal(told.length, 1, typed);
    told[0].arguments[3]();
    assert.deepEqual(copied.mock.calls.map(call => call.arguments[0]), [typed]);
    notifiedUndo.undo();
    await redrawn();
    assert.equal(tagOf(currentDocument(), thing.id)?.name, thing.name, "Undo puts it back");
  }
});

test("when a co-writer makes two items with refused names one, Save keeps the first name in the box and offers the other to copy", async t => {
  const made = heldNames();
  made.productionTags.push({ id: "t_a", cat: "prop", name: "Alpha", owner: "", notes: "One", status: "have" },
    { id: "t_b", cat: "prop", name: "Beta", owner: "", notes: "Two", status: "have" });
  const opened = await open(t, SHARED, made);
  const offered = t.mock.method(notices, "showAction", () => {}), copied = t.mock.method(clipboard, "copyText", async () => true);
  const [place] = HELD_PLACES;
  await leaveRefused(place, { key: "prop alpha", typed: "Mug" });
  await leaveRefused(place, { key: "prop beta", typed: "Mugshot" });
  place.show(ITEMS[0]);
  peerSet("tags", "t_a", { name: "Beta" });
  await redrawn();
  assert.equal(currentDocument().productionTags.filter(tag => tag.name === "Alpha" || tag.name === "Beta").length, 1, "the two are one item");
  offered.mock.resetCalls();
  for (let i = 0; i < 2; i++) await saveNow(opened);
  const told = offered.mock.calls.filter(call => /Two items became one/.test(call.arguments[0]));
  assert.equal(told.length, 1, "one notice, also after a second Save");
  told[0].arguments[3]();
  place.show({ key: "prop beta" });
  assert.deepEqual([need(place.box()).value, ...copied.mock.calls.map(call => call.arguments[0])].sort(), ["Mug", "Mugshot"], "neither name is lost");
});

for (const c of FIELDS.filter(field => !field.live)) {
  test(`${c.name} shows a co-writer's words once the letters typed over the old ones are taken back`, async t => {
    const opened = await open(t, SHARED);
    await c.show();
    const start = need(c.box).value;
    put(need(c.box), 2);
    type("x");
    assert.equal(c.peer("New " + start).kind, "written");
    await settle();
    assert.equal(need(c.box).value, start.slice(0, 2) + "x" + start.slice(2));
    // why: a slow computer must not reach the pause while the extra letter still stands
    Object.assign(opened.timing, { idle: 30, max: 5000 });
    const typed = need(c.box);
    typed.setRangeText("", 2, 3, "end");
    typed.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", isComposing: true }));
    assert.equal(need(c.box).value, start, "a word still being composed is left alone");
    // why: a pause that ends before this point stores the letters, which a slow machine would reach
    Object.assign(opened.timing, { idle: 30, max: 5000 });
    typed.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    assert.equal(need(c.box).value, "New " + start);
    assert.equal(need(c.box).selectionStart, 6, "between the same two letters");
    await new Promise(resolve => setTimeout(resolve, 60));
    elsewhere.focus();
    await nextTurn();
    assert.equal(c.read(currentDocument()), "New " + start);
    assert.equal(c.read(hook.read().peer), "New " + start);
    assert.equal(unsavedChanges(), false);
  });
}

for (const engine of ENGINES) {
  test(`Ctrl+S puts the cursor back in a scene name without scrolling to it, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    box("the scene name").show();
    type("Zed");
    const focus = t.mock.method(window.HTMLElement.prototype, "focus"), select = t.mock.method(window.HTMLInputElement.prototype, "select");
    await saveNow(opened);
    assert.equal(document.activeElement, need(box("the scene name").box));
    assert.ok(focus.mock.callCount() > 0);
    assert.ok(focus.mock.calls.every(call => call.arguments[0]?.preventScroll), "every focus leaves the page where it is");
    assert.equal(select.mock.callCount(), 0);
  });
}

const ANGLED = "if a<b & c>d <b-cam>", ATTACK = "<img src=x onerror=window.hit=1>", TYPED = ANGLED + " " + ATTACK;
const wordsOf = html => new window.DOMParser().parseFromString(html, "text/html").body.textContent;
const scriptShotWords = doc => wordsOf(doc.rows[1].visualText).replace("B-roll:", "").trim();
const PLAIN = [...new Map([...FIELDS, ...NAMES, ...ADDS].map(c => [c.name, c.read === scriptShot ? { ...c, read: scriptShotWords } : c])).values()];
const reopened = doc => migrateRows(JSON.parse(JSON.stringify(doc)));
const liveImages = () => [...document.querySelectorAll("img")].filter(img => img.getAttribute("src") === "x").length;

for (const engine of ENGINES) for (const c of PLAIN) {
  test(`angle brackets and markup typed in ${c.name} stay as typed on screen, in the file and after a reload, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    await c.show();
    put(need(c.box), 0, need(c.box).value.length);
    type(TYPED);
    if (c.live) { ctrlS(); if (opened.file) await until(() => !saveBusy() && opened.file.commits.length, "saved"); await settle(); }
    else await saveWith(opened, engine, ctrlS);
    const expected = c.had ? [...c.had, TYPED].sort() : TYPED;
    const read = doc => c.had ? [...c.read(doc)].sort() : c.read(doc);
    assert.deepEqual(read(currentDocument()), expected);
    if (opened.file) assert.deepEqual(read(saved(opened.file)), expected, "the file has the words");
    if (engine.shared) assert.deepEqual(read(hook.read().peer), expected, "the co-writer has the words");
    assert.deepEqual(read(reopened(opened.file ? saved(opened.file) : currentDocument())), expected, "they are there on the next open");
    await redrawn();
    assert.equal(liveImages(), 0);
    assert.equal(window.hit, undefined);
  });
}

for (const engine of ENGINES) {
  test(`the quick-add gear list keeps angle brackets, in ${engine.name}`, async t => {
    await open(t, engine);
    openGearPanel();
    put(need("#gear-quickadd-input"));
    type("\n" + ANGLED);
    click("#gear-quickadd-save");
    await settle();
    assert.deepEqual(names(currentDocument().productionTags.filter(tag => tag.cat === "gear")), ["Lens", ANGLED]);
    assert.deepEqual(names(reopened(currentDocument()).productionTags.filter(tag => tag.cat === "gear")), ["Lens", ANGLED]);
  });

  test(`Undo and Redo give back a note with angle brackets exactly, in ${engine.name}`, async t => {
    await open(t, engine);
    const c = PLAIN.find(field => field.name === "the B-roll side panel Notes");
    await c.show();
    put(need(c.box), 0, need(c.box).value.length);
    type(ANGLED);
    elsewhere.focus();
    await settle();
    assert.equal(c.read(currentDocument()), ANGLED);
    press("z", { ctrlKey: true, code: "KeyZ" });
    await settle();
    assert.equal(c.read(currentDocument()), "Blue");
    press("Z", { ctrlKey: true, shiftKey: true, code: "KeyZ" });
    await settle();
    assert.equal(c.read(currentDocument()), ANGLED);
  });

  test(`a script whose every plain value is markup draws no element from it, in ${engine.name}`, async t => {
    const base = script(ATTACK);
    const more = list => list.map((item, i) => ({ ...item, name: ATTACK + i }));
    const doc = { ...base, schema: SCHEMA_VERSION, titleOrigin: "user", sections: more(base.sections), people: more(base.people),
      productionTags: base.productionTags.map((tag, i) => ({ ...tag, name: tag.cat === "gear" ? ATTACK + i : tag.name, notes: ATTACK, path: ATTACK, owner: "p1" })),
      brollShots: [{ ...base.brollShots[0], name: ATTACK, notes: ATTACK, location: ATTACK, audioRef: ATTACK, owner: "p1", props: [{ id: "", name: ATTACK }] }],
      packaging: { thumbnails: more(base.packaging.thumbnails).map(item => ({ ...item, note: ATTACK })), titles: [{ id: "T1", text: ATTACK }], pairs: [] },
      comments: [{ id: "c1", rowId: "r1", field: "audioText", anchorId: "c1", kind: "anchor", quotedText: ATTACK, author: ATTACK, assignee: ATTACK, body: "x",
        createdAt: "2026-10-01T10:00:00Z", resolved: true, resolvedBy: ATTACK, replies: [{ id: "c2", author: ATTACK, body: "y", createdAt: "2026-10-01T10:00:00Z" }] }] };
    await open(t, engine, doc);
    const now = currentDocument();
    assert.deepEqual([now.title, now.sections[0].name, now.people[0].name, tagOf(now, "t_mug").notes, tagOf(now, "t_logo").path, shotOf(now).name, shotOf(now).audioRef,
      now.packaging.titles[0].text, now.packaging.thumbnails[0].note, now.comments[0].author, now.comments[0].quotedText, now.comments[0].assignee,
      now.comments[0].resolvedBy, now.comments[0].replies[0].author].map(text => text.replace(/\d$/, "")), Array(14).fill(ATTACK));
    const seen = [];
    const look = async where => { await redrawn(); assert.equal(liveImages(), 0, where); if (document.body.textContent.includes(ATTACK)) seen.push(where); };
    for (const [area, view] of [["production", "overview"], ["production", "items"], ["production", "people"], ["production", "packing"], ["production", "prep"],
      ["production", "broll"], ["post", "assets"], ["post", "vfx"]]) { openWorkspace(area, view); await look(area + " " + view); }
    for (const [view, key] of [["items", "prop mug"], ["broll", "b1"]]) { openWorkspace("production", view); openWorkspaceInspector(key); await look("the inspector of " + key); }
    await packaging();
    await look("packaging");
    showFlowStep("split");
    production("prop mug");
    await look("the Production panel");
    openGearPanel();
    await look("the Gear panel");
    openBrollPanel();
    productionFootage.open("b1");
    await look("the B-roll panel");
    setCommentFilterMode("all");
    openCommentsPanel();
    await look("the comments");
    assert.ok(seen.includes("the comments") && seen.includes("the B-roll panel") && seen.length >= 8, seen.join());
    assert.equal(window.hit, undefined);
  });
}

test("the desktop shell sees an open box as unsaved, and gets its words when it closes or quits", async t => {
  await open(t, ENGINES[0]);
  const states = [];
  let flush = null;
  useDesktopForTest({ ...makeFakeDesktopBackend(), setDocumentState: state => { states.push(state); }, onDraftFlush: run => { flush = run; } });
  t.after(async () => { restoreDesktop(); await rewireRunningApp({}); });
  await rewireRunningApp({});
  adoptReplacement(migrateRows(script("On the desktop")));
  confirmSavedNow();
  assert.equal(states.at(-1).dirty, false);
  const c = box("the Crew new person");
  c.show();
  put(need(c.box));
  type("Zed");
  assert.equal(states.at(-1).dirty, true);
  await flush({});
  assert.ok(holds(c, c.read(currentDocument())), "written before the draft was handed over");
});
