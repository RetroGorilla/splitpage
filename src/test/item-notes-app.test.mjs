import { bootApp, closeApp } from "./_app-boot.mjs";
import { testOnBothEditors, openSoloDocument } from "./_m4-solo.mjs";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { migrateDocument } from "../bootstrap/startup/document-entry.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { closeWorkspace, openWorkspace, openWorkspaceInspector } from "../bootstrap/wiring/ports/workspace.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { galleryOverflowNotice } from "../application/effects/gallery-overflow.ts";
import { openProductionPanel } from "../features/tags/panels.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const settled = () => new Promise(setImmediate);
const FULL = "This note is full (2,000 characters). The rest was not added.";
const label = (cat, name) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}">${name}</span>`;
const source = () => ({
  schema: 2, title: "Item notes", paragraphsDecided: true,
  rows: [{ id: "r1", audioText: "Line one", visualText: label("prop", "Rope") }, { id: "r2", audioText: "Line two", visualText: label("vfx", "Glow") }],
  productionTags: [{ id: "t_rope", cat: "prop", name: "Rope" }, { id: "t_tripod", cat: "prop", name: "Tripod" },
    { id: "t_glow", cat: "vfx", name: "Glow" }],
  brollShots: [{ id: "bs1", name: "Pier", origin: "list", notes: "", audioRef: "" }]
});

function open(t) {
  openSoloDocument(migrateRows(source()));
  document.getElementById("toast-host").replaceChildren();
  t.after(() => {
    closeWorkspace();
    if (!document.getElementById("production-panel").hidden) document.getElementById("production-close").click();
  });
}

function need(selector) {
  const found = document.querySelector(selector);
  assert.ok(found, selector);
  return found;
}

const toasts = () => [...document.querySelectorAll("#toast-host .toast:not(.is-leaving)")].map(el => el.firstChild.textContent);
const NOTES = '#workspace .tag-insp [data-field="notes"]';

function insert(box, inputType, data) {
  box.dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data }));
}

async function type(selector, words) {
  need(selector).focus();
  for (const letter of words) {
    const box = need(selector);
    box.value += letter;
    box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: letter }));
    await settled();
  }
}

test("every note box stops at 2,000 characters and says so when a paste would be cut", async t => {
  open(t);
  const boxes = [
    () => { openWorkspace("production", "prep"); openWorkspaceInspector("prop tripod"); return NOTES; },
    () => { openWorkspace("post", "vfx"); openWorkspaceInspector("vfx glow"); return NOTES; },
    () => { openWorkspace("production", "broll"); openWorkspaceInspector("bs1"); return "#workspace .broll-insp-notes"; },
    () => {
      closeWorkspace();
      openProductionPanel();
      need('#production-modes [data-group="cat"]').click();
      need('#production-list .tag-entity[data-key="prop rope"] .tag-entity-head').click();
      return "#production-list .tag-notes-input";
    }
  ];
  for (const show of boxes) {
    const selector = show(), box = need(selector);
    assert.equal(box.getAttribute("maxlength"), "2000", selector);
    document.getElementById("toast-host").replaceChildren();
    box.value = "a".repeat(1990);
    box.setSelectionRange(1990, 1990);
    insert(box, "insertText", "b".repeat(10));
    assert.deepEqual(toasts(), [], selector);
    insert(box, "insertFromPaste", "b".repeat(11));
    assert.deepEqual(toasts(), [FULL], selector);
    box.value = box.defaultValue;
  }
});

test("opening a file whose note is longer than 2,000 characters says that it was cut", () => {
  const long = "x".repeat(2500), overflow = [];
  const doc = source();
  doc.productionTags[1].notes = long;
  Object.assign(doc.brollShots[0], { notes: long, audioRef: long });
  const opened = migrateDocument(doc, { kind: "file" }, found => overflow.push(found));
  assert.equal(opened.productionTags.find(tag => tag.name === "Tripod").notes.length, 2000);
  assert.equal(galleryOverflowNotice(opened, overflow), [
    "The note on “Tripod” was longer than 2,000 characters and was cut to fit.",
    "The note on “Pier” was longer than 2,000 characters and was cut to fit.",
    "The “Cuts against” line on “Pier” was longer than 2,000 characters and was cut to fit."
  ].join(" "));
});

const filmed = () => currentDocument().rows[0].status;
const rope = () => currentDocument().productionTags.find(tag => tag.name === "Rope").status;
const PREP = {
  "Filmed": { read: filmed, act: () => need("#production-list .prep-film-input").click() },
  "Have it": { read: rope, act: () => need('#production-list [data-prep="ready"]').click() },
  "the status list": {
    read: rope,
    act: () => {
      const select = need("#production-list .prep-status-select");
      select.value = "sourcing";
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
    }
  }
};

function openPrep() {
  openProductionPanel();
  need('#production-modes [data-group="prep"]').click();
  for (const step of ["scene", "beat"]) {
    for (const button of document.querySelectorAll(`#production-list [data-prep="${step}"][aria-expanded="false"]`)) {
      if (!document.querySelector("#production-list .prep-status-select")) button.click();
    }
  }
}

for (const [name, { read, act }] of Object.entries(PREP)) {
  testOnBothEditors(`Undo on the Scene prep notice takes back ${name}`, async t => {
    open(t);
    openPrep();
    const before = read();
    act();
    await settled();
    assert.notEqual(read(), before);
    need("#toast-host .toast-action").click();
    await settled();
    assert.equal(read(), before);
  });

  testOnBothEditors(`Undo on the Scene prep notice for ${name} says so when something else changed since`, async t => {
    open(t);
    openPrep();
    act();
    await settled();
    const changed = read(), undo = need("#toast-host .toast-action");
    openWorkspace("production", "prep");
    openWorkspaceInspector("prop tripod");
    await type(NOTES, "a");
    need(NOTES).blur();
    await settled();
    undo.click();
    await settled();
    assert.equal(read(), changed);
    assert.ok(toasts().includes("Something else has changed since — Ctrl+Z undoes one step at a time."), toasts().join("|"));
  });
}

for (const [place, { key, show, field }] of Object.entries({
  "Production notes": { key: "prop tripod", field: "notes", show: () => openWorkspace("production", "prep") },
  "Post notes": { key: "vfx glow", field: "notes", show: () => openWorkspace("post", "vfx") },
  "Post file path": { key: "vfx glow", field: "path", show: () => openWorkspace("post", "vfx") }
})) {
  testOnBothEditors(`typing in ${place} keeps the same box, so the browser can still undo it`, async t => {
    open(t);
    show();
    openWorkspaceInspector(key);
    const selector = `#workspace .tag-insp [data-field="${field}"]`, box = need(selector);
    await type(selector, "low far ");
    assert.equal(need(selector), box);
    assert.equal(document.activeElement, box);
    assert.deepEqual([box.value, box.selectionStart], ["low far ", 8]);
  });
}

for (const [workspace, key, name] of [["production", "prop tripod", "Delete from list"], ["post", "vfx glow", "Remove label"]]) {
  testOnBothEditors(`${name} does not warn that the item is gone`, async t => {
    open(t);
    openWorkspace(workspace, workspace === "post" ? "vfx" : "prep");
    openWorkspaceInspector(key);
    need('#workspace .tag-insp [data-act="remove"]').click();
    assert.match(need('#workspace .tag-insp [data-act="remove"]').textContent, /Confirm/);
    need('#workspace .tag-insp [data-act="remove"]').click();
    await settled();
    assert.equal(toasts().filter(text => text.includes("is gone")).length, 0, toasts().join("|"));
  });
}

const ropeNote = () => currentDocument().productionTags.find(tag => tag.name === "Rope").notes ?? "";
const NOTHING = {
  "the status list": () => need("#production-list .prep-status-select"),
  "Filmed": () => need("#production-list .prep-film-input")
};

for (const [name, control] of Object.entries(NOTHING)) {
  testOnBothEditors(`${name} that changes nothing offers no Undo of the note typed before it`, async t => {
    open(t);
    openWorkspace("production", "prep");
    openWorkspaceInspector("prop rope");
    await type(NOTES, "keep me");
    need(NOTES).blur();
    await settled();
    closeWorkspace();
    openPrep();
    document.getElementById("toast-host").replaceChildren();
    control().dispatchEvent(new window.Event("change", { bubbles: true }));
    await settled();
    assert.equal(toasts().length, 1, toasts().join("|"));
    assert.equal(document.querySelector("#toast-host .toast-action"), null);
    assert.equal(ropeNote(), "keep me");
  });
}

test("the limit counts an emoji as one character, as storage does", t => {
  open(t);
  openWorkspace("production", "prep");
  openWorkspaceInspector("prop tripod");
  const box = need(NOTES), face = "\u{1F600}";
  const put = (value, inputType, data) => {
    document.getElementById("toast-host").replaceChildren();
    box.value = value;
    box.setSelectionRange(value.length, value.length);
    insert(box, inputType, data);
    return [box.maxLength, toasts()];
  };
  assert.deepEqual(put("a".repeat(1999), "insertText", face), [2001, []]);
  assert.deepEqual(put("a".repeat(2000), "insertText", face), [2000, [FULL]]);
  assert.deepEqual(put("a".repeat(1999) + face, "insertText", "b"), [2001, [FULL]]);
  assert.deepEqual(put("a".repeat(1998), "insertFromPaste", face.repeat(5)), [2002, [FULL]]);
  assert.deepEqual(put("", "insertFromPaste", "a".repeat(2000) + face.repeat(5)), [2000, [FULL]]);
  box.value = box.defaultValue;
});
