import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { fromHtml } from "../bootstrap/richtext.ts";
import { adoptReplacement, currentCapabilities, currentDocument, sharedRecoverySession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { enterSharedSession, leaveRunningSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { sanitizeHtml } from "../bootstrap/richtext.ts";
import { documentTransitions, openDocument } from "../bootstrap/wiring/transition-owners.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { sharedCommandRefusalNotice } from "../bootstrap/wiring/ports/shared-command-notices.ts";
import { openingStatus } from "../bootstrap/wiring/ports/transitions.ts";
import { closeWorkspace, openWorkspace, openWorkspaceInspector, workspaceScopePort } from "../bootstrap/wiring/ports/workspace.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const visualText = '<span class="broll-key" data-broll-id="b1" contenteditable="false">B-roll:</span> City';
const source = {
  schema: 2, title: "Workspace drafts", paragraphsDecided: true,
  rows: [{ id: "r1", audioText: "First", visualText }, { id: "r2", audioText: "Second" }],
  productionTags: [{ id: "t_mug", cat: "prop", name: "Mug" }, { id: "t_lamp", cat: "prop", name: "Lamp" }, { id: "t_logo", cat: "vfx", name: "Logo", path: "logo.png" }],
  brollShots: [
    { id: "b1", name: "City", origin: "script", status: "unshot", notes: "Original" },
    { id: "b2", name: "Harbour", origin: "list", status: "unshot" }
  ]
};
const refused = "This is not available in a shared session yet.";
const find = selector => document.querySelector(selector);
function need(selector) {
  const target = find(selector);
  assert.ok(target, selector);
  return target;
}
const click = selector => need(selector).click();
const sheetNote = '#workspace .broll-sheet-notes-input[data-id="b1"]';
const note = doc => doc.brollShots.find(record => record.id === "b1").notes;

function standalone() {
  adoptReplacement(migrateRows(structuredClone(source)));
}

async function enter(t) {
  const show = t.mock.method(notices, "show", () => {});
  const capabilities = currentCapabilities(), errors = [];
  let serial = 0;
  const ports = {
    opening: openingStatus, commandRefused: sharedCommandRefusalNotice(notices),
    refusal: () => null, settle: () => {}, detach: () => {},
    bindings: { enter: () => {}, settle: () => null, leave: () => {} },
    common: { edit: capabilities.edit, comment: capabilities.edit }, standalone: capabilities, migrate: migrateRows,
    docId: () => "d" + String(++serial).padStart(32, "0"), editor: () => "Editor", structure: { cells: fromHtml },
    report: error => errors.push(error), timers: { now: Date.now, start: setTimeout, stop: clearTimeout }, now: Date.now
  };
  let native;
  assert.deepEqual(await enterSharedSession(ports, (doc, failed) => {
    const opened = openNativeEditor(ports, doc, failed);
    native = opened.native;
    return opened.backend;
  }), { ok: true });
  t.after(() => {
    if (sharedSession()) assert.deepEqual(leaveRunningSharedSession(), { ok: true });
    document.activeElement?.blur();
    closeWorkspace();
    assert.deepEqual(errors, []);
  });
  return { show, native };
}

function leave() {
  assert.deepEqual(leaveRunningSharedSession(), { ok: true });
}

function type(selector, value) {
  const box = need(selector);
  box.focus();
  box.value = value;
  box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText" }));
  return box;
}

function select() {
  const button = [...document.querySelectorAll("#workspace .sheet-bar button")].find(el => el.textContent === "Select");
  assert.ok(button, "Select");
  button.click();
}

function openBroll() {
  openWorkspace("production", "broll");
  need(sheetNote);
}

test("a B-roll sheet note typed in a shared session keeps its text and focus when the session ends, and saves on blur", { timeout: 20000 }, async t => {
  standalone();
  await enter(t);
  openBroll();
  type(sheetNote, "Typed while shared");
  leave();
  assert.equal(need(sheetNote).value, "Typed while shared");
  assert.equal(document.activeElement, need(sheetNote));
  assert.equal(note(currentDocument()), "Original");
  need(sheetNote).blur();
  assert.equal(note(currentDocument()), "Typed while shared");
});

test("a B-roll sheet note the shared session refused stays unsaved through leaving the session and saves afterwards", { timeout: 20000 }, async t => {
  standalone();
  const f = await enter(t);
  openBroll();
  const release = sharedRecoverySession().hold("test-hold");
  type(sheetNote, "Refused note").blur();
  release();
  assert.ok(f.show.mock.calls.some(call => call.arguments[0] === refused && call.arguments[1] === "warn"));
  assert.equal(need(sheetNote).getAttribute("data-unsaved"), "true");
  leave();
  assert.equal(need(sheetNote).value, "Refused note");
  assert.equal(need(sheetNote).getAttribute("data-unsaved"), "true");
  assert.equal(note(currentDocument()), "Original");
  const box = need(sheetNote);
  box.focus();
  box.blur();
  assert.equal(note(currentDocument()), "Refused note");
});

test("the Overview reads a shared script's items and B-roll shots", { timeout: 20000 }, async t => {
  standalone();
  await enter(t);
  openWorkspace("production", "overview");
  assert.ok(sharedSession());
  assert.equal(need("#workspace .ov-head h2").textContent, "2 things still to prep");
  assert.equal(need('#workspace [data-ov-row="prop"] .ov-track').getAttribute("aria-label"), "2 needed");
  assert.equal(need('#workspace [data-ov-row="broll"] .ov-track').getAttribute("aria-label"), "2 to film");
  assert.deepEqual([...document.querySelectorAll('#workspace [data-ov-row="broll"] [data-ov-open]')].map(chip => chip.getAttribute("data-ov-open")), ["b1", "b2"]);
});

for (const way of ["transition", "source"]) {
  test(`opening another file with the same shot through the ${way} delivers the focused B-roll note to the shared session first`, { timeout: 20000 }, async t => {
    standalone();
    const f = await enter(t);
    openBroll();
    type(sheetNote, "Shared before leaving");
    const peer = openNativeSession({ kind: "state", state: f.native.encodeState() }, { actor: "Peer", sanitize: sanitizeHtml });
    t.after(() => peer.close());
    const incoming = { ...structuredClone(source), title: "Incoming", brollShots: [{ id: "b1", name: "City", origin: "script", status: "unshot", notes: "Incoming" }] };
    const file = new File([JSON.stringify(incoming)], "Incoming.splitpage");
    if (way === "source") await openDocument({ kind: "file", file, handle: null, options: { skipSnapshot: true } });
    else documentTransitions().open({ from: { raw: incoming }, reason: "same-shot-open" });
    assert.equal(sharedSession(), false);
    assert.equal(currentDocument().title, "Incoming");
    assert.equal(note(currentDocument()), "Incoming");
    assert.equal(applyNativePeerUpdate(peer, f.native.encodeState()), true);
    assert.equal(note(peer.document()), "Shared before leaving");
  });
}

const kept = [
  {
    name: "a focused B-roll sheet note",
    arrange: () => { openBroll(); type(sheetNote, "Sheet draft"); },
    held: () => need(sheetNote).value === "Sheet draft" && document.activeElement === need(sheetNote),
    reset: () => find(sheetNote)?.value === "Original"
  },
  {
    name: "the B-roll add form",
    arrange: () => { openBroll(); click("#workspace .broll-sheet-add"); type("#workspace .broll-sheet-add-input", "New shot"); },
    held: () => find("#workspace .broll-sheet-add-input")?.value === "New shot",
    reset: () => find("#workspace .broll-sheet-add-input") === null
  },
  {
    name: "the People add form",
    arrange: () => { openWorkspace("production", "people"); click('#workspace [data-add="start"]'); type("#workspace .sheet-person-name", "Sam"); },
    held: () => find("#workspace .sheet-person-name")?.value === "Sam",
    reset: () => find("#workspace [data-add-form]") === null
  },
  {
    name: "the Overview crew field",
    arrange: () => { openWorkspace("production", "overview"); click('#workspace [data-ov-crew="start"]'); type("#workspace [data-ov-crew-form] .sheet-person-name", "Sam"); },
    held: () => find("#workspace [data-ov-crew-form] .sheet-person-name")?.value === "Sam",
    reset: () => find("#workspace [data-ov-crew-form]") === null
  },
  {
    name: "the Packing add form",
    arrange: () => { openWorkspace("production", "packing"); click('#workspace [data-add="start"]'); type("#workspace .sheet-add-name", "Tripod"); },
    held: () => find("#workspace .sheet-add-name")?.value === "Tripod",
    reset: () => find("#workspace [data-add-form]") === null
  },
  {
    name: "the Post add form",
    arrange: () => {
      openWorkspace("post", "vfx"); click('#workspace [data-add="start"]');
      type("#workspace .sheet-add-name", "Lower third"); type("#workspace .sheet-add-path", "gfx/lower.png");
    },
    held: () => find("#workspace .sheet-add-name")?.value === "Lower third" && find("#workspace .sheet-add-path")?.value === "gfx/lower.png",
    reset: () => find("#workspace [data-add-form]") === null
  },
  {
    name: "a B-roll inspector note draft",
    arrange: () => { openBroll(); click('#workspace tr.srow[data-id="b1"] .broll-sheet-c-desc'); type("#workspace .broll-insp-notes", "Inspector draft"); },
    held: () => find("#workspace .broll-insp-notes")?.value === "Inspector draft",
    reset: () => find("#workspace .broll-insp-notes") === null
  },
  {
    name: "a tag inspector's armed remove",
    arrange: () => { openWorkspace("production", "items"); openWorkspaceInspector("prop mug"); click('#workspace [data-act="remove"]'); },
    held: () => find('#workspace [data-act="remove"]')?.textContent === "Confirm remove",
    reset: () => find('#workspace [data-act="remove"]')?.textContent !== "Confirm remove"
  },
  {
    name: "a workspace selection",
    arrange: () => { openWorkspace("production", "items"); select(); click('#workspace [data-select-key="prop mug"]'); },
    held: () => find("#workspace .bulk-bar strong")?.textContent === "1 selected",
    reset: () => find("#workspace .bulk-bar, #workspace .is-picked") === null
  },
  {
    name: "an inspected Post asset",
    arrange: () => { openWorkspace("post", "assets"); openWorkspaceInspector("vfx logo"); },
    held: () => find("#workspace .sheet-insp")?.textContent.includes("Logo") === true,
    reset: () => find("#workspace .sheet-insp") === null
  },
  {
    name: "the workspace beat filter",
    arrange: () => { openWorkspace("production", "broll"); assert.equal(workspaceScopePort.selectBeat("r1"), true); },
    held: () => workspaceScopePort.selected() !== null,
    reset: () => workspaceScopePort.selected() === null
  }
];

for (const c of kept) {
  test(`${c.name} survives entering and leaving a shared session, and a script replacement clears it`, { timeout: 20000 }, async t => {
    standalone();
    c.arrange();
    assert.equal(c.held(), true, "arranged");
    await enter(t);
    assert.equal(c.held(), true, "after entering");
    leave();
    assert.equal(c.held(), true, "after leaving");
    standalone();
    assert.equal(c.reset(), true, "after a replacement");
  });
}
