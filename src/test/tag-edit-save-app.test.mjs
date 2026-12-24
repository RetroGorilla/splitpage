import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { setHome } from "../bootstrap/wiring/location-owner.ts";
import { writeOpenBoxes } from "../bootstrap/wiring/ports/open-boxes.ts";
import { undoControl } from "../bootstrap/wiring/ports/editing.ts";
import { autoSavePolicy, confirmSavedNow, openBoxes, saveBusy, setAutoSaveEnabled, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { setSoloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { render } from "../features/rows/render.ts";

const RECT = { left: 0, right: 4, top: 0, bottom: 10, width: 4, height: 10 };
window.Element.prototype.scrollTo = () => {};
window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Element.prototype.getClientRects = () => [RECT];
window.Range.prototype.getClientRects = () => [RECT];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(() => { setSoloFormat4Enabled(null); closeApp(); });

const hook = window.__sharedTest;
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };
const span = (cat, name) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}">${name}</span>`;
const short = html => (html ?? "").replace(/<span class="tag-anchor" data-tag-cat="[^"]*" data-tag-name="([^"]*)"[^>]*>(.*?)<\/span>/g, "{$1|$2}");
const audio = (id = "r1") => short(currentDocument().rows.find(row => row.id === id).audioText);
const names = () => currentDocument().productionTags.map(tag => tag.name).sort();
const openTag = () => document.querySelector("[data-tag-editing]");
const button = () => document.getElementById("tag-edit-action");
const changed = () => document.dispatchEvent(new window.Event("selectionchange"));
const asked = () => !window.dispatchEvent(new window.Event("beforeunload", { cancelable: true }));
const header = () => document.getElementById("btn-save").getAttribute("data-status");

const SPLIT = { name: "Split", cell: () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]') };
const WRITER = { name: "the Writer", cell: () => document.querySelector('#writer-doc .wr-beat[data-id="r1"]') };
const ENGINES = [{ name: "legacy", format4: false }, { name: "Format 4", format4: true }, { name: "a shared script", format4: true, shared: true }];

async function open(t, surface, engine, rows = ["Alpha " + span("prop", "mug") + " one"]) {
  setSoloFormat4Enabled(engine.format4);
  adoptReplacement(migrateRows({ schema: 5, title: "Edit tag", paragraphsDecided: true, productionTags: [],
    rows: rows.map((audioText, i) => ({ id: "r" + (i + 1), audioText, visualText: "Wide" })) }));
  if (engine.shared) assert.deepEqual(await hook.enter(), { ok: true });
  assert.equal(sharedSession(), !!engine.shared);
  let file = null;
  if (!engine.shared) {
    file = createHeldFileHandle({ name: "Tags.splitpage", text: "" });
    setHome("file", { handle: file.handle, format: "splitpage", name: "Tags.splitpage" });
    confirmSavedNow();
    setAutoSaveEnabled(true);
  }
  render();
  if (surface === WRITER) writerControls().openWriter();
  await settle();
  t.after(async () => {
    autoSavePolicy().clear();
    if (!engine.shared) setAutoSaveEnabled(false);
    document.activeElement?.blur?.();
    writerControls().closeWriter();
    if (sharedSession()) { hook.leave(); await settle(); }
    setHome("none");
    adoptReplacement(migrateRows({ title: "Between", rows: [{ id: "z" }] }));
    confirmSavedNow();
    setSoloFormat4Enabled(null);
    await settle();
  });
  return file;
}

function press(surface, tag) {
  const down = new window.MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 1 });
  if (tag.dispatchEvent(down)) {
    (surface === WRITER ? document.getElementById("writer-doc") : surface.cell()).focus();
    document.getSelection().collapse(tag.firstChild, 1);
  }
  tag.dispatchEvent(new window.MouseEvent("mouseup", { bubbles: true, detail: 1 }));
  changed();
}

function edit(surface) {
  press(surface, surface.cell().querySelector(".tag-anchor"));
  button().click();
  assert.ok(openTag(), "Edit tag is open");
}

function write(text, at = text.length) {
  openTag().textContent = text;
  setCellSelection(openTag(), at);
  openTag().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: text.at(-1) ?? "" }));
}

function key(name, init = {}) {
  const event = new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
  document.activeElement.dispatchEvent(event);
  return event;
}

async function save(file) {
  const before = file?.commits.length;
  assert.equal(key("s", { ctrlKey: true, code: "KeyS" }).defaultPrevented, true);
  for (let i = 0; i < 200 && file && (file.commits.length === before || saveBusy()); i++) await new Promise(resolve => setTimeout(resolve, 2));
  await settle();
}

function stillEditing(words, at, what) {
  assert.ok(openTag(), what + ": Edit tag is still open");
  assert.equal(openTag().textContent, words, what);
  assert.deepEqual(cellSelection(openTag()), { from: at, to: at }, what + ": the caret");
}

const saved = file => short(JSON.stringify(JSON.parse(new TextDecoder().decode(file.commits.at(-1).bytes))).replaceAll('\\"', '"'));

function undo() {
  const native = sharedUndoRoute();
  if (native) native.replay("undo");
  else undoControl.undo();
}

for (const surface of [SPLIT, WRITER]) for (const engine of ENGINES) {
  const where = ` in ${surface.name}, ${engine.name}`;

  test("Save writes the name typed in an open Edit tag and leaves it open" + where, async t => {
    const file = await open(t, surface, engine);
    edit(surface);
    write("cup", 2);
    await settle();
    assert.equal(unsavedChanges(), true);
    assert.equal(asked(), true, "closing the tab asks");
    if (!engine.shared) assert.notEqual(header(), "saved");
    await save(file);
    assert.equal(audio(), "Alpha {cup|cup} one");
    assert.deepEqual(names(), ["cup"]);
    if (file) assert.match(saved(file), /\{cup\|cup\}/);
    stillEditing("cup", 2, "after Save");
    if (!engine.shared) assert.equal(unsavedChanges(), false);
    write("cups");
    key("Enter");
    await settle();
    assert.equal(openTag(), null);
    assert.deepEqual(names(), ["cups"]);
  });

  test("Save does not merge a half-typed name into another item" + where, async t => {
    const file = await open(t, surface, engine, ["Alpha " + span("prop", "mug") + " one", "Two " + span("prop", "cup")]);
    edit(surface);
    write("cup");
    await save(file);
    assert.equal(audio(), "Alpha {mug|mug} one");
    assert.deepEqual(names(), ["cup", "mug"]);
    stillEditing("cup", 3, "after Save");
    assert.equal(unsavedChanges(), true);
    assert.equal(writeOpenBoxes(), false, "words that cannot be written stop a replacement");
    stillEditing("cup", 3, "after the replacement was stopped");
    write("cups");
    await save(file);
    assert.deepEqual(names(), ["cup", "cups"]);
  });

  test("Save does not delete a tag whose name is emptied" + where, async t => {
    const file = await open(t, surface, engine);
    edit(surface);
    openTag().textContent = "";
    openTag().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    await save(file);
    assert.deepEqual(names(), ["mug"]);
    assert.equal(audio(), "Alpha {mug|mug} one");
    assert.ok(openTag(), "Edit tag is still open");
    assert.equal(openBoxes.open(), false);
    write("cup");
    key("Enter");
    await settle();
    assert.deepEqual(names(), ["cup"]);
  });

  test("Undo after a Save during Edit tag takes the rename back in one step" + where, async t => {
    const file = await open(t, surface, engine);
    edit(surface);
    write("cup");
    await save(file);
    key("Enter");
    await settle();
    undo();
    await settle();
    assert.deepEqual(names(), ["mug"]);
    assert.equal(audio(), "Alpha {mug|mug} one");
  });

  test("a character still being composed in Edit tag is not broken off" + where, async t => {
    await open(t, surface, engine);
    edit(surface);
    openTag().dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true }));
    openTag().textContent = "cu";
    const node = openTag().firstChild;
    openBoxes.commit();
    assert.equal(openTag()?.firstChild, node);
    assert.deepEqual(names(), ["mug"]);
    assert.equal(openBoxes.open(), true);
    openTag().dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true }));
  });

  test("leaving the page writes the name in an open Edit tag" + where, async t => {
    await open(t, surface, engine);
    edit(surface);
    write("cup");
    window.dispatchEvent(new window.Event("pagehide"));
    await settle();
    assert.deepEqual(names(), ["cup"]);
  });
}

for (const engine of ENGINES) test("Save writes the name typed in Edit tag in the Writer's Visual box, " + engine.name, async t => {
  setSoloFormat4Enabled(engine.format4);
  adoptReplacement(migrateRows({ schema: 5, title: "Edit tag", paragraphsDecided: true, productionTags: [],
    rows: [{ id: "r1", audioText: "Words", visualText: "Alpha " + span("prop", "mug") + " one" }] }));
  if (engine.shared) assert.deepEqual(await hook.enter(), { ok: true });
  render();
  writerControls().openWriter();
  writerControls().writerFlowControl().openVisual("r1");
  await settle();
  t.after(async () => {
    writerControls().closeWriter();
    if (sharedSession()) { hook.leave(); await settle(); }
    adoptReplacement(migrateRows({ title: "Between", rows: [{ id: "z" }] }));
    confirmSavedNow();
    setSoloFormat4Enabled(null);
    await settle();
  });
  const cell = () => document.querySelector(".wr-flow-visual-text");
  press({ cell }, cell().querySelector(".tag-anchor"));
  button().click();
  write("cup", 2);
  assert.equal(openBoxes.open(), true);
  openBoxes.commit();
  await settle();
  assert.deepEqual(names(), ["cup"]);
  stillEditing("cup", 2, "after Save");
});
