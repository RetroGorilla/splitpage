import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo } from "./_solo-format4.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { fromHtml } from "../bootstrap/richtext.ts";
import { currentCapabilities, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { enterSharedSession, leaveRunningSharedSession, nativeEditorRecords } from "../bootstrap/wiring/shared-session.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { sharedCommandRefusalNotice } from "../bootstrap/wiring/ports/shared-command-notices.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { openingStatus } from "../bootstrap/wiring/ports/transitions.ts";
import { closeWorkspace, openWorkspace, openWorkspaceInspector } from "../bootstrap/wiring/ports/workspace.ts";
import { tagKey } from "../core/document/tags.ts";
import { openProductionPanel } from "../features/tags/panels.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const label = (name, words) => `<span class="tag-anchor" data-tag-cat="vfx" data-tag-name="${name}">${words}</span>`;
const source = () => ({
  schema: 2, title: "Places", paragraphsDecided: true,
  rows: ["r1", "r2", "r3"].map(id => ({ id, audioText: "Line " + id, visualText: "a " + label("rapi", "rapid zoom") + " here" })),
  productionTags: [{ id: "t_rapi", cat: "vfx", name: "rapi", notes: "Keep it fast" }, { id: "t_lut", cat: "vfx", name: "LUT grade" }]
});

async function share(t) {
  const capabilities = currentCapabilities(), errors = [];
  let serial = 0;
  const ports = {
    opening: openingStatus, commandRefused: sharedCommandRefusalNotice(notices), refusal: () => null, settle: () => {}, detach: () => {},
    bindings: { enter: () => {}, settle: () => null, leave: () => {} },
    common: { edit: capabilities.edit, comment: capabilities.edit }, standalone: capabilities, migrate: migrateRows,
    docId: () => "d" + String(++serial).padStart(32, "0"), editor: () => "Editor", structure: { cells: fromHtml },
    report: error => errors.push(error), timers: { now: Date.now, start: setTimeout, stop: clearTimeout }, now: Date.now
  };
  assert.deepEqual(await enterSharedSession(ports, (doc, failed) => openNativeEditor(ports, doc, failed).backend), { ok: true });
  t.after(() => {
    closeWorkspace();
    if (sharedSession()) assert.deepEqual(leaveRunningSharedSession(), { ok: true });
    assert.deepEqual(errors, []);
  });
}

const rows = () => [...document.querySelectorAll("#workspace tr.srow")];
const column = id => rows().map(row => row.querySelector(`[data-col="${id}"]`).textContent);
async function shows(id, expected) {
  const until = Date.now() + 2000;
  while (column(id).join("|") !== expected.join("|") && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(column(id), expected);
}

const click = (row, selector) => rows()[row].querySelector(selector).click();
const need = selector => {
  const found = document.querySelector(selector);
  assert.ok(found, selector);
  return found;
};
const undo = () => assert.equal(sharedUndoRoute().actions.undo().ok, true);

function typeInto(selector, value) {
  const box = need(selector);
  box.focus();
  for (let end = box.value.length + 1; end <= value.length; end++) {
    const live = need(selector);
    assert.equal(document.activeElement, live, "the box keeps focus");
    live.value = value.slice(0, end);
    live.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText" }));
  }
}

for (const mode of ["solo", "shared"]) {
  const start = async t => {
    openSolo(t, source());
    t.after(closeWorkspace);
    if (mode === "shared") await share(t);
    openWorkspace("post", "vfx");
  };

  test(`${mode}: one effect in three beats is marked done three times, and one Undo takes back one mark`, { timeout: 20000 }, async t => {
    await start(t);
    await shows("element", ["rapid zoom", "rapid zoom", "rapid zoom", "LUT grade"]);
    await shows("beats", ["A.1", "A.2", "A.3", "Not in script"]);
    const keys = rows().map(row => row.dataset.key);
    click(1, "[data-status-key]");
    await shows("status", ["Needed", "Sourcing", "Needed", "Needed"]);
    click(0, "[data-status-key]");
    click(2, "[data-status-key]");
    await shows("status", ["Sourcing", "Sourcing", "Sourcing", "Needed"]);
    assert.deepEqual(rows().map(row => row.dataset.key), keys, "rows keep their identity");
    await shows("notes", ["Keep it fast", "Keep it fast", "Keep it fast", ""]);
    undo();
    await shows("status", ["Sourcing", "Sourcing", "Needed", "Needed"]);
  });

  test(`${mode}: notes typed for one beat stay with it, letter by letter, and the other beats keep theirs`, { timeout: 20000 }, async t => {
    await start(t);
    click(1, '[data-col="element"]');
    const box = '#workspace .tag-insp [data-field="notes"]', inspector = document.querySelector("#workspace .tag-insp");
    typeInto(box, "Keep it fast, then hold");
    assert.equal(need(box).value, "Keep it fast, then hold");
    assert.equal(document.querySelector("#workspace .tag-insp"), inspector, "the inspector stays open");
    need(box).blur();
    await shows("notes", ["Keep it fast", "Keep it fast, then hold", "Keep it fast", ""]);
    assert.equal(currentDocument().productionTags.length, 3);
  });

  test(`${mode}: marking two beats at once is one Undo, and marking every beat keeps the one item`, { timeout: 20000 }, async t => {
    await start(t);
    const select = [...document.querySelectorAll("#workspace .sheet-bar button")].find(button => button.textContent === "Select");
    select.click();
    click(0, "[data-select-key]");
    click(2, "[data-select-key]");
    need('#workspace [data-bulk="have"]').click();
    await shows("status", ["Have it", "Needed", "Have it", "Needed"]);
    undo();
    await shows("status", ["Needed", "Needed", "Needed", "Needed"]);
    assert.equal(currentDocument().productionTags.length, 2);
    click(1, "[data-select-key]");
    need('#workspace [data-bulk="have"]').click();
    await shows("status", ["Have it", "Have it", "Have it", "Needed"]);
    assert.equal(currentDocument().productionTags.length, 2);
  });

  test(`${mode}: removing the label from one beat leaves the words and the other beats`, { timeout: 20000 }, async t => {
    await start(t);
    click(0, '[data-col="element"]');
    need('#workspace [data-act="remove"]').click();
    need('#workspace [data-act="remove"]').click();
    await shows("beats", ["A.2", "A.3", "Not in script"]);
    assert.equal(currentDocument().rows[0].visualText, "a rapid zoom here");
  });

  test(`${mode}: a beat with its own details opens from the side panel and shows no stored key anywhere`, { timeout: 20000 }, async t => {
    await start(t);
    click(1, "[data-status-key]");
    await shows("status", ["Needed", "Sourcing", "Needed", "Needed"]);
    const item = currentDocument().productionTags.find(tag => tag.name.includes(" ~"));
    assert.ok(item, "the second beat has its own item");
    openWorkspaceInspector(tagKey("vfx", item.name));
    assert.match(need("#workspace .tag-insp").textContent, /A\.2/);
    closeWorkspace();
    openProductionPanel();
    need('#production-panel [data-group="cat"]').click();
    const listed = [...document.querySelectorAll("#production-list .tag-entity-name")].map(name => name.textContent);
    assert.deepEqual(listed.filter(name => name === "rapid zoom").length, 2, "two items, both named by their words");
    const key = item.name.split(" ~")[1];
    for (const group of ["cat", "scene", "person", "shoot", "prep"]) {
      need(`#production-panel [data-group="${group}"]`).click();
      const spoken = [...document.querySelectorAll("*")].flatMap(node => ["title", "aria-label", "placeholder"].map(name => node.getAttribute(name) ?? ""));
      assert.equal((document.body.textContent + spoken.join(" ")).includes(key), false, group);
    }
  });

  test(`${mode}: editing the tagged words in the script changes that row and keeps its status`, { timeout: 20000 }, async t => {
    await start(t);
    click(0, "[data-status-key]");
    await shows("status", ["Sourcing", "Needed", "Needed", "Needed"]);
    const original = currentDocument().rows[0].visualText, name = /data-tag-name="([^"]+)"/.exec(original)[1];
    assert.notEqual(name, "rapi");
    const occurrence = {
      rowId: "r1", field: "visualText", ordinal: 0, original, before: fromHtml("rapid zoom"), edited: fromHtml("rapid-fire zoom")
    };
    assert.equal(nativeEditorRecords().registry.keepTagOccurrence({ cat: "vfx", name }, occurrence).changed, true);
    await shows("element", ["rapid-fire zoom", "rapid zoom", "rapid zoom", "LUT grade"]);
    await shows("status", ["Sourcing", "Needed", "Needed", "Needed"]);
  });
}
