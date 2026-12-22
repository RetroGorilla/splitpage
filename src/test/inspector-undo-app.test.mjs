import { bootApp, closeApp } from "./_app-boot.mjs";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { closeWorkspace, openWorkspace, openWorkspaceInspector } from "../bootstrap/wiring/ports/workspace.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { openProductionPanel } from "../features/tags/panels.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const settled = () => new Promise(setImmediate);
const label = (cat, name) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}">${name}</span>`;

async function open(t, shared) {
  writerControls().closeWriter();
  adoptReplacement(migrateRows({ schema: 2, title: "Inspectors", paragraphsDecided: true,
    rows: ["r1", "r2"].map(id => ({ id, audioText: "Line " + id, visualText: label("vfx", "Glow") + (id === "r1" ? " " + label("prop", "Rope") : "") })),
    productionTags: [
      { id: "t_lamp", cat: "prop", name: "Lamp" }, { id: "t_glow", cat: "vfx", name: "Glow" }, { id: "t_grade", cat: "vfx", name: "Grade" }
    ],
    people: [{ id: "p_ann", name: "Ann" }, { id: "p_bo", name: "Bo" }],
    brollShots: [{ id: "bs1", name: "Pier", origin: "list" }, { id: "bs2", name: "Dawn", origin: "list", location: "Harbour" }]
  }));
  t.after(closeWorkspace);
  if (!shared) return;
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true }); });
}

function need(selector) {
  const found = document.querySelector(selector);
  assert.ok(found, selector);
  return found;
}

async function press(key, extra = {}) {
  document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true, ...extra }));
  await settled();
}
const undo = () => press("z");
const redo = () => press("Z", { shiftKey: true });

async function letters(selector, value) {
  need(selector).focus();
  for (const letter of value) {
    const box = need(selector);
    assert.equal(document.activeElement, box, "the box keeps the focus");
    box.value += letter;
    box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: letter }));
    await settled();
  }
}

async function leave(selector) {
  need(selector).blur();
  await settled();
}

const NOTES = '#workspace .tag-insp [data-field="notes"]';
const noteOf = name => currentDocument().productionTags.filter(tag => tag.name.startsWith(name)).map(tag => tag.notes ?? "").join("|");
const PLACES = {
  "the Production Inspector": { selector: NOTES, name: "Lamp", start() { openWorkspace("production", "prep"); openWorkspaceInspector("prop lamp"); } },
  "the Post Inspector": { selector: NOTES, name: "Grade", start() { openWorkspace("post", "vfx"); openWorkspaceInspector("vfx grade"); } },
  "the Production side panel": {
    selector: "#production-list .tag-notes-input", name: "Lamp",
    start(t) {
      openProductionPanel();
      t.after(() => need("#production-close").click());
      need('#production-modes [data-group="cat"]').click();
      if (!document.querySelector("#production-list .tag-notes-input")) need('#production-list .tag-entity[data-key="prop lamp"] .tag-entity-head').click();
    }
  }
};

const ownerOf = name => currentDocument().productionTags.find(tag => tag.name === name).owner ?? "";
const pier = () => currentDocument().brollShots.find(shot => shot.id === "bs1");
const DROPDOWNS = {
  "the Production Inspector's Owner": { ...PLACES["the Production Inspector"], selector: '#workspace .tag-insp select[data-field="owner"]', value: "p_bo", read: () => ownerOf("Lamp") },
  "the Post Inspector's Owner": { ...PLACES["the Post Inspector"], selector: '#workspace .tag-insp select[data-field="owner"]', value: "p_bo", read: () => ownerOf("Grade") },
  "the B-roll Inspector's Owner": { selector: "#workspace .broll-insp-owner", value: "p_bo", read: () => pier().owner ?? "", start: openPier },
  "the B-roll Inspector's Location": { selector: "#workspace .broll-insp-location", value: "Harbour", read: () => pier().location ?? "", start: openPier }
};

function openPier() {
  openWorkspace("production", "broll");
  openWorkspaceInspector("bs1");
}

for (const shared of [false, true]) {
  const mode = shared ? "shared" : "own script";

  for (const [place, { selector, value, read, start }] of Object.entries(DROPDOWNS)) {
    test(`${mode}: Ctrl+Z right after a choice in ${place} takes it back, and the dropdown keeps the focus`, { timeout: 20000 }, async t => {
      await open(t, shared);
      start(t);
      need(selector).focus();
      need(selector).value = value;
      need(selector).dispatchEvent(new window.Event("change", { bubbles: true }));
      await settled();
      const seen = () => [read(), need(selector).value, document.activeElement === need(selector)];
      assert.deepEqual(seen(), [value, value, true]);
      await undo();
      assert.deepEqual(seen(), ["", "", true]);
      await redo();
      assert.deepEqual(seen(), [value, value, true]);
    });
  }

  for (const [place, { selector, name, start }] of Object.entries(PLACES)) {
    test(`${mode}: a note typed in ${place} is undone and redone word by word`, { timeout: 20000 }, async t => {
      await open(t, shared);
      start(t);
      await letters(selector, "low and far");
      await leave(selector);
      const seen = [noteOf(name)];
      for (let i = 0; i < 3; i++) { await undo(); seen.push(noteOf(name)); }
      for (let i = 0; i < 3; i++) { await redo(); seen.push(noteOf(name)); }
      assert.deepEqual(seen, ["low and far", "low and ", "low ", "", "low ", "low and ", "low and far"]);
    });
  }

  test(`${mode}: a note typed for one beat's effect is undone word by word`, { timeout: 20000 }, async t => {
    await open(t, shared);
    openWorkspace("post", "vfx");
    need('#workspace tr.srow [data-col="element"]').click();
    await letters(NOTES, "low and");
    await leave(NOTES);
    assert.deepEqual(noteOf("Glow"), "|low and");
    await undo();
    assert.deepEqual(noteOf("Glow"), "|low ");
    await undo();
    assert.deepEqual(noteOf("Glow"), "");
  });

  test(`${mode}: the first note on a tag that has no item yet is undone in one press`, { timeout: 20000 }, async t => {
    await open(t, shared);
    openWorkspace("production", "prep");
    openWorkspaceInspector("prop rope");
    await letters(NOTES, "thick");
    await leave(NOTES);
    assert.equal(noteOf("Rope"), "thick");
    await undo();
    assert.equal(noteOf("Rope"), "");
  });

  test(`${mode}: a status picked between two words of a note is a step of its own`, { timeout: 20000 }, async t => {
    await open(t, shared);
    openWorkspace("production", "prep");
    openWorkspaceInspector("prop lamp");
    await letters(NOTES, "low");
    need('#workspace .tag-insp [data-status="have"]').click();
    await settled();
    await letters(NOTES, "er");
    await leave(NOTES);
    const item = () => { const { notes, status } = currentDocument().productionTags.find(tag => tag.name === "Lamp"); return [notes ?? "", status]; };
    const seen = [item()];
    for (let i = 0; i < 3; i++) { await undo(); seen.push(item()); }
    assert.deepEqual(seen, [["lower", "have"], ["low", "have"], ["low", "needed"], ["", "needed"]]);
  });
}
