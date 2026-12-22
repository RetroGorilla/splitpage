import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp, rewireRunningApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { menuItem } from "./_row-menu.mjs";
import { restoreDesktop, useDesktopForTest } from "../adapters/desktop/desktop-port.ts";
import { makeFakeDesktopBackend } from "../adapters/desktop/fake-desktop.ts";
import { REFRESH_TIMING } from "../application/session/effects.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { productionFootage } from "../bootstrap/wiring/broll.ts";
import { showFlowStep } from "../bootstrap/wiring/flow.ts";
import { startNewScript } from "../bootstrap/wiring/file-menu-controls.ts";
import { setHome } from "../bootstrap/wiring/location-owner.ts";
import { clearProductionSelection } from "../bootstrap/wiring/production-editing-owners.ts";
import { notifiedUndo } from "../bootstrap/wiring/ports/editing.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { panelControl } from "../bootstrap/wiring/ports/panels.ts";
import { tagPanelState } from "../bootstrap/wiring/ports/production.ts";
import { transitions } from "../bootstrap/wiring/ports/transitions.ts";
import { closeWorkspace, openWorkspace, openWorkspaceInspector } from "../bootstrap/wiring/ports/workspace.ts";
import { autoSavePolicy, confirmSavedNow, openBoxes, saveBusy, saveDoc, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { adoptReplacement, currentDocument, onDocumentReplaced, onSessionChange, projectedSession, sharedRecoverySession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { setSoloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { closeBrollPage, openBrollPanel } from "../features/broll/panel.ts";
import { openProductionPanel, renderProduction } from "../features/tags/panels.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.HTMLCanvasElement.prototype.getContext = () => null;
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);
after(() => { setSoloFormat4Enabled(null); });

const hook = window.__sharedTest;
const elsewhere = document.body.appendChild(document.createElement("button"));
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

async function open(t, engine) {
  engine.start();
  clearProductionSelection();
  adoptReplacement(migrateRows(script("Open boxes")));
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
    box.setRangeText(letter, box.selectionStart, box.selectionEnd, "end");
    box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: letter }));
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
  { name: "the B-roll sheet Notes", box: '#workspace .broll-sheet-notes-input[data-id="b1"]', show: () => { openWorkspace("production", "broll"); },
    read: doc => shotOf(doc).notes, peer: text => hook.nativePeer.registry({ kind: "set", collection: "shots", ids: ["b1"], fields: { notes: text } }), escape: true },
  { name: "the B-roll side panel Notes", box: "#workspace .broll-insp-notes", show: brollInspector,
    read: doc => shotOf(doc).notes, peer: text => hook.nativePeer.registry({ kind: "set", collection: "shots", ids: ["b1"], fields: { notes: text } }) },
  { name: "the B-roll list Note", box: '#broll-panel .broll-notes-input[data-id="b1"]', show: () => { openBrollPanel(); productionFootage.open("b1"); },
    read: doc => shotOf(doc).notes, peer: text => hook.nativePeer.registry({ kind: "set", collection: "shots", ids: ["b1"], fields: { notes: text } }) },
  { name: "the thumbnail note", box: '#workspace .pk-tile[data-id="K1"] .pk-tile-note', show: packaging,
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
  { name: "the B-roll side panel new prop", box: "#workspace .broll-insp-prop-input", show: brollInspector, read: doc => names(shotOf(doc).props ?? []), had: [] },
  { name: "the B-roll list new shot", box: "#broll-add-input", show: () => { openBrollPanel(); }, read: doc => names(doc.brollShots), had: ["City", "Dock"] },
  { name: "the B-roll list new prop", box: '#broll-panel .broll-prop-input[data-id="b1"]', show: () => { openBrollPanel(); productionFootage.open("b1"); }, read: doc => names(shotOf(doc).props ?? []), had: [] },
  { name: "the Production new person", box: '#production-list .tag-person-input[data-key="prop mug"]',
    show: () => { production("prop mug"); click('#production-list [data-action="tag-person-new"][data-key="prop mug"]'); }, read: doc => names(doc.people), had: ["Ann"] },
  { name: "the Crew new person", box: "#workspace .sheet-person-name",
    show: () => { openWorkspace("production", "people"); click('#workspace [data-add="start"]'); }, read: doc => names(doc.people), had: ["Ann"] },
  { name: "the Overview new crew member", box: "#workspace [data-ov-crew-form] .sheet-person-name",
    show: () => { openWorkspace("production", "overview"); click('#workspace [data-ov-crew="start"]'); }, read: doc => names(doc.people), had: ["Ann"] },
  { name: "the Packing new item", box: "#workspace .sheet-add-name",
    show: () => { openWorkspace("production", "packing"); click('#workspace [data-add="start"]'); }, read: doc => names(doc.productionTags.filter(tag => tag.cat === "gear")), had: ["Lens"] },
  { name: "the Post new item", box: "#workspace .sheet-add-name",
    show: () => { openWorkspace("post", "assets"); click('#workspace [data-add="start"]'); }, read: doc => names(doc.productionTags.filter(tag => tag.cat === "vfx")), had: ["Logo"] },
  { name: "the packaging new title", box: "#workspace .pk-title-input", show: packaging, read: doc => doc.packaging.titles.map(title => title.text), had: ["Best mugs"] }
];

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
    await new Promise(resolve => setTimeout(resolve, REFRESH_TIMING.idleMs + 20));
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
    assert.equal(c.read(currentDocument()), start + "!");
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
