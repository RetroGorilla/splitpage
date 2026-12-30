import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { exportComments } from "../adapters/formats/export-kit.ts";
import { toMarkdownDoc } from "../adapters/formats/export-text.ts";
import { parseSplitpageFile } from "../adapters/formats/splitpage-file.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { captureExportDocument } from "../bootstrap/wiring/export-capture.ts";
import { adoptReplacement, sharedRecoverySession } from "../bootstrap/wiring/session-owner.ts";
import { addPersonForTag, applyGearQuickAdd, armDeleteTag, armPersonDelete, bulkDeleteSelected, changeProductionOutline, clickProductionOutline, openGearPanel,
  openProductionPanel, saveTagRename, setTagNotes, setTagStatus, toggleCardSelection } from "../features/tags/panels.ts";
import { findOrAddPerson, registerProductionTag } from "../features/tags/production-tags.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { currentBrollRecords } from "../bootstrap/wiring/broll.ts";
import { closeWorkspace, openWorkspace } from "../bootstrap/wiring/ports/workspace.ts";
import { undoOwner } from "../bootstrap/wiring/undo.ts";
import { openBrollPanel } from "../features/broll/panel.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { namedTagId } from "../core/text/runs.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);

const hook = window.__sharedTest;

async function enter(t, fields = {}) {
  adoptReplacement(migrateRows({ schema: 2, paragraphsDecided: true, title: "Registries",
    rows: [{ id: "r1", audioText: "Hello", visualText: "Look" }], ...fields }));
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => assert.deepEqual(hook.leave(), { ok: true }));
}

function copies(read, expected) {
  const { app, peer } = hook.read();
  assert.deepEqual(read(app), expected);
  assert.deepEqual(read(peer), expected);
}

function key(target, key, ctrlKey = false) {
  target.dispatchEvent(new window.KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true }));
}

const $ = selector => document.querySelector(selector);
const tags = doc => doc.productionTags;
const tag = (doc, name) => tags(doc).find(entry => entry.name === name);

function production(group = "cat") {
  openProductionPanel();
  $(`#production-modes [data-group="${group}"]`).click();
}

function tagCard(key) {
  return $(`#production-list .tag-entity[data-key="${key}"]`);
}

const shot = (doc, id) => doc.brollShots.find(entry => entry.id === id);
const shotRow = id => $(`#broll-list .broll-row[data-id="${id}"]`);
const shotCard = id => $(`#broll-list .broll-card[data-id="${id}"]`);
function shotButton(id, action) {
  const selector = `[data-action="broll-${action}"]`;
  return shotRow(id).querySelector(selector) ?? shotCard(id)?.querySelector(selector);
}
const shotBox = (id, box) => shotCard(id).querySelector(`.broll-${box}-input`);

test("creating a person flushes pending typing and each registry action has its own undo step", async t => {
  await enter(t);
  const narration = document.querySelector('#rows .cell-editable[data-field="audioText"]');
  narration.focus();
  setCellSelection(narration, 2);
  const input = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "x" });
  narration.dispatchEvent(input);
  assert.equal(input.defaultPrevented, true);
  assert.equal(hook.read().app.rows[0].audioText, "Hello");
  const at = cellSelection(narration);
  const id = findOrAddPerson("  Sam  ");
  assert.ok(id);
  assert.equal(findOrAddPerson("sam"), id);
  assert.equal(hook.read().app.rows[0].audioText, "Hexllo");
  await Promise.resolve();
  const people = doc => doc.people.map(({ id, name }) => ({ id, name }));
  copies(people, [{ id, name: "Sam" }]);
  const button = document.createElement("button");
  armPersonDelete(button, id);
  armPersonDelete(button, id);
  await Promise.resolve();
  copies(people, []);
  key(narration, "z", true);
  await Promise.resolve();
  copies(people, [{ id, name: "Sam" }]);
  key(narration, "z", true);
  await Promise.resolve();
  copies(people, []);
  copies(doc => doc.rows[0].audioText, "Hexllo");
  assert.deepEqual(cellSelection(narration), at);
  key(narration, "y", true);
  await Promise.resolve();
  copies(people, [{ id, name: "Sam" }]);
});

test("native production actions create, cycle, assign, write notes, rename and delete", async t => {
  await enter(t);
  production();
  assert.equal(registerProductionTag("prop", "  Lens  "), true);
  await Promise.resolve();
  const id = tag(hook.read().app, "Lens").id;
  assert.ok(tagCard("prop lens"));
  setTagStatus("prop lens", null);
  await Promise.resolve();
  const status = tag(hook.read().app, "Lens").status;
  assert.notEqual(status, "needed");
  copies(doc => tag(doc, "Lens").status, status);
  assert.deepEqual(addPersonForTag("prop lens", "  Cam  "), { changed: true, held: false });
  await Promise.resolve();
  const owner = hook.read().app.people[0].id;
  copies(doc => tag(doc, "Lens").owner, owner);
  assert.match(tagCard("prop lens").textContent, /Cam/);
  setTagNotes("prop lens", "Bring a spare");
  await Promise.resolve();
  copies(doc => tag(doc, "Lens").notes, "Bring a spare");
  assert.equal(saveTagRename("prop lens", "Wide Lens"), "prop wide lens");
  await Promise.resolve();
  assert.ok(tagCard("prop wide lens"));
  copies(doc => tag(doc, "Wide Lens").id, id);
  const button = document.createElement("button");
  armDeleteTag(button, "prop wide lens");
  armDeleteTag(button, "prop wide lens");
  await Promise.resolve();
  copies(tags, []);
  key($('#rows .cell-editable[data-field="audioText"]'), "z", true);
  await Promise.resolve();
  copies(doc => tag(doc, "Wide Lens").id, id);
  assert.ok(tagCard("prop wide lens"));
});

test("the native rename notice uses the name stored after applying the length cap", async t => {
  await enter(t, { productionTags: [{ cat: "prop", name: "Lens" }] });
  production();
  const show = t.mock.method(notices, "show", () => {});
  const capped = "x".repeat(80);
  assert.equal(saveTagRename("prop lens", capped + "y"), "prop " + capped);
  await Promise.resolve();
  copies(doc => tags(doc).map(entry => entry.name), [capped]);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["Renamed to " + capped, "ok"]]);
});

test("a native rename of a Prop in use rewrites its mentions on both copies, says how many, and one Ctrl+Z restores words and name", async t => {
  const mug = words => '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Mug" contenteditable="false">' + words + "</span>";
  await enter(t, { productionTags: [{ cat: "prop", name: "Mug" }],
    rows: [{ id: "r1", audioText: "Lift " + mug("the mug"), visualText: "A " + mug("mug") }] });
  production();
  const show = t.mock.method(notices, "show", () => {});
  const before = hook.read().app;
  assert.equal(saveTagRename("prop mug", "Blue cup"), "prop blue cup");
  await Promise.resolve();
  const cup = words => '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Blue cup" contenteditable="false">' + words + "</span>";
  copies(doc => [doc.rows[0].audioText, doc.rows[0].visualText, tags(doc).map(entry => entry.name)], ["Lift " + cup("Blue cup"), "A " + cup("Blue cup"), ["Blue cup"]]);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["Renamed to Blue cup and updated 2 mentions", "ok"]]);
  key($('#rows .cell-editable[data-field="audioText"]'), "z", true);
  await Promise.resolve();
  copies(doc => [doc.rows[0].audioText, doc.rows[0].visualText, tags(doc).map(entry => entry.name)],
    [before.rows[0].audioText, before.rows[0].visualText, ["Mug"]]);
});

test("a tag derived from cell markup reaches the panel and takes registry edits", async t => {
  await enter(t, { rows: [{ id: "r1", audioText: "Hello",
    visualText: 'A <span class="tag-anchor" data-tag-cat="prop" data-tag-name="Mug" contenteditable="false">Mug</span>' }] });
  production();
  assert.ok(tagCard("prop mug"));
  const narration = $('#rows .cell-editable[data-field="audioText"]'), initial = hook.read().app.rows[0].audioText;
  narration.focus();
  setCellSelection(narration, 5);
  narration.dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "!" }));
  const id = tag(hook.read().app, "Mug").id;
  assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "tags", ids: [id] }).kind, "written");
  await Promise.resolve();
  assert.ok(tagCard("prop mug"));
  copies(doc => tag(doc, "Mug").status, "needed");
  const unedited = hook.read().app;
  setTagNotes("prop mug", "Handle with care");
  await Promise.resolve();
  copies(doc => tag(doc, "Mug").notes, "Handle with care");
  const typed = hook.read().app.rows[0].audioText;
  assert.notEqual(typed, initial);
  const show = t.mock.method(notices, "show", () => {});
  const before = hook.read().app;
  toggleCardSelection("prop mug");
  bulkDeleteSelected();
  await Promise.resolve();
  copies(doc => [doc.rows[0].visualText, tags(doc).length], ["A Mug", 0]);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["Deleted 1 item and removed 1 label from the script", "ok"]]);
  key(narration, "z", true);
  await Promise.resolve();
  copies(doc => [doc.rows[0].visualText, tags(doc)], [before.rows[0].visualText, tags(before)]);
  key(narration, "z", true);
  await Promise.resolve();
  copies(doc => [doc.rows[0].audioText, tag(doc, "Mug").notes], [typed, tag(unedited, "Mug").notes]);
  assert.ok(tagCard("prop mug"));
  key(narration, "z", true);
  await Promise.resolve();
  copies(doc => doc.rows[0].audioText, initial);
});

test("gear quick add undo restores omitted orphaned gear and keeps new gear", async t => {
  await enter(t);
  assert.equal(registerProductionTag("gear", "Tripod"), true);
  await Promise.resolve();
  openGearPanel();
  $("#gear-quickadd-input").value = "Lens\nlens\nBoom";
  applyGearQuickAdd();
  await Promise.resolve();
  copies(doc => tags(doc).map(entry => entry.name), ["Lens", "Boom"]);
  assert.match($("#gear-list").textContent, /Lens/);
  assert.doesNotMatch($("#gear-list").textContent, /Tripod/);
  key($('#rows .cell-editable[data-field="audioText"]'), "z", true);
  await Promise.resolve();
  copies(doc => tags(doc).map(entry => entry.name), ["Tripod", "Lens", "Boom"]);
});

test("untouched focused gear quick add refreshes across peer additions and saves nothing", async t => {
  await enter(t, { productionTags: [{ cat: "gear", name: "Tripod" }] });
  openGearPanel();
  const box = $("#gear-quickadd-input");
  box.focus();
  assert.equal(box.value, "Tripod");
  assert.equal(hook.nativePeer.registry({ kind: "create", collection: "tags", fields: { cat: "gear", name: "Boom" } }).kind, "written");
  applyGearQuickAdd();
  await Promise.resolve();
  const names = doc => tags(doc).map(entry => entry.name).sort();
  copies(names, ["Boom", "Tripod"]);
  assert.match($("#gear-list").textContent, /Boom/);
  assert.equal(document.activeElement, box);
  assert.equal(box.value, "Boom\nTripod");
  assert.equal(box.defaultValue, box.value);
  applyGearQuickAdd();
  await Promise.resolve();
  copies(names, ["Boom", "Tripod"]);
  assert.equal(hook.nativePeer.step("undo").kind, "unchanged");
});

test("Scene prep keeps a removed tag's draft away from its same-name replacement", async t => {
  await enter(t, { rows: [{ id: "r1", audioText: "Hello",
    visualText: '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Mug" contenteditable="false">Mug</span>' }],
  productionTags: [{ id: "t_source", cat: "prop", name: "Mug" }] });
  production("prep");
  $('.prep-resource-name [data-prep="notes"]').click();
  const original = $(".prep-notes .tag-notes-input");
  const id = original.getAttribute("data-registry-id");
  assert.equal(id, tag(hook.read().app, "Mug").id);
  original.focus();
  original.value = "Notes for the removed record";
  assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "tags", ids: [id] }).kind, "written");
  await Promise.resolve();
  const replacement = $(".prep-notes .tag-notes-input");
  assert.notEqual(replacement, original);
  assert.notEqual(replacement.getAttribute("data-registry-id"), id);
  assert.equal(replacement.value, "");
  assert.notEqual(document.activeElement, replacement);
  assert.equal($("#production-list .typed-unsaved-text").value, original.value);
  replacement.focus();
  replacement.blur();
  await Promise.resolve();
  copies(doc => tag(doc, "Mug").notes, "");
});

async function openPrepNotes(t) {
  await enter(t, { rows: [{ id: "r1", audioText: "Hello",
    visualText: '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Mug" contenteditable="false">Mug</span>' }],
  productionTags: [{ cat: "prop", name: "Mug", notes: "Original" }] });
  production("prep");
  $('.prep-resource-name [data-prep="notes"]').click();
  return $(".prep-notes .tag-notes-input");
}

test("a clean focused Scene prep textarea takes a peer's notes without writing the old value back", async t => {
  const original = await openPrepNotes(t);
  assert.equal(original.value, "Original");
  original.focus();
  const id = original.getAttribute("data-registry-id");
  assert.equal(hook.nativePeer.registry({ kind: "set", collection: "tags", ids: [id], fields: { notes: "Peer edit" } }).kind, "written");
  await Promise.resolve();
  const replacement = $(".prep-notes .tag-notes-input");
  assert.notEqual(replacement, original);
  assert.equal(document.activeElement, replacement);
  const shown = replacement.value;
  replacement.blur();
  await Promise.resolve();
  copies(doc => tag(doc, "Mug").notes, "Peer edit");
  assert.equal(shown, "Peer edit");
});

test("a peer rename with its mark rewrite keeps the Scene prep draft open on the same record", async t => {
  const original = await openPrepNotes(t);
  const id = original.getAttribute("data-registry-id");
  original.focus();
  original.value = "Keep this draft";
  original.setSelectionRange(2, 7, "backward");
  const target = { beat: "r1", cell: "visual" };
  hook.nativePeer.hold();
  assert.equal(hook.nativePeer.format(target, 0, 3, { kind: "tag", id: namedTagId("prop", "Mug"), on: false }).kind, "written");
  assert.equal(hook.nativePeer.registry({ kind: "set", collection: "tags", ids: [id], fields: { name: "Cup" } }).kind, "written");
  assert.equal(hook.nativePeer.format(target, 0, 3, { kind: "tag", id: namedTagId("prop", "Cup"), on: true }).kind, "written");
  hook.nativePeer.deliver();
  await Promise.resolve();
  copies(doc => tags(doc).map(({ id, name, notes }) => [id, name, notes]), [[id, "Cup", "Original"]]);
  assert.match(hook.read().app.rows[0].visualText, /data-tag-name="Cup"/);
  const replacement = $(".prep-notes .tag-notes-input");
  assert.ok(replacement);
  assert.notEqual(replacement, original);
  assert.equal(replacement.getAttribute("data-registry-id"), id);
  assert.equal(replacement.getAttribute("data-key"), "prop cup");
  assert.equal(document.activeElement, replacement);
  assert.equal(replacement.value, "Keep this draft");
  assert.deepEqual([replacement.selectionStart, replacement.selectionEnd, replacement.selectionDirection], [2, 7, "backward"]);
});

test("racing renames agree and the focused notes draft follows the tag ID", async t => {
  await enter(t);
  production();
  registerProductionTag("prop", "Lens");
  await Promise.resolve();
  const id = tag(hook.read().app, "Lens").id;
  tagCard("prop lens").querySelector("[data-action=tag-expand]").click();
  const notes = $(".tag-notes-input");
  notes.focus();
  notes.value = "A local draft";
  notes.setSelectionRange(2, 5);
  hook.nativePeer.hold();
  assert.equal(saveTagRename("prop lens", "Wide Lens"), "prop wide lens");
  assert.equal(hook.nativePeer.registry({ kind: "set", collection: "tags", ids: [id], fields: { name: "Long Lens" } }).kind, "written");
  hook.nativePeer.deliver();
  await Promise.resolve();
  const chosen = tags(hook.read().app)[0].name;
  assert.ok(["Wide Lens", "Long Lens"].includes(chosen));
  copies(doc => tags(doc).map(entry => [entry.id, entry.name, entry.notes]), [[id, chosen, ""]]);
  const card = tagCard("prop " + chosen.toLowerCase());
  assert.ok(card);
  const next = card.querySelector(".tag-notes-input");
  assert.equal(next, document.activeElement);
  assert.equal(next.value, "A local draft");
  assert.deepEqual([next.selectionStart, next.selectionEnd], [2, 5]);
});

test("a native tag notes draft survives input replacement and a second peer rename without its old input", async t => {
  await enter(t, { productionTags: [{ cat: "prop", name: "Lens" }] });
  production();
  const id = tag(hook.read().app, "Lens").id;
  tagCard("prop lens").querySelector("[data-action=tag-expand]").click();
  const original = tagCard("prop lens").querySelector(".tag-notes-input");
  original.focus();
  original.value = "Draft for this record";
  original.setSelectionRange(2, 7);
  assert.equal(hook.nativePeer.registry({ kind: "set", collection: "tags", ids: [id], fields: { name: "Wide" } }).kind, "written");
  await Promise.resolve();
  const replacement = tagCard("prop wide").querySelector(".tag-notes-input");
  assert.ok(replacement);
  assert.notEqual(replacement, original);
  assert.equal(document.activeElement, replacement);
  assert.equal(replacement.value, original.value);
  assert.deepEqual([replacement.selectionStart, replacement.selectionEnd], [2, 7]);
  replacement.remove();
  assert.equal(document.querySelector(".tag-notes-input"), null);
  assert.equal(hook.nativePeer.registry({ kind: "set", collection: "tags", ids: [id], fields: { name: "Very Wide" } }).kind, "written");
  await Promise.resolve();
  const restored = tagCard("prop very wide").querySelector(".tag-notes-input");
  assert.ok(restored);
  assert.equal(restored.getAttribute("data-registry-id"), id);
  assert.equal(restored.value, original.value);
  copies(doc => tag(doc, "Very Wide").notes, "");
});

test("concurrent same-name tags show one production card with the other writer's notes", async t => {
  await enter(t);
  production();
  hook.nativePeer.hold();
  assert.equal(registerProductionTag("prop", "Lens"), true);
  await Promise.resolve();
  const local = tag(hook.read().app, "Lens").id;
  setTagNotes("prop lens", "Bring the spare");
  const remote = hook.nativePeer.registry({ kind: "create", collection: "tags", fields: { cat: "prop", name: "Lens", notes: "Check & pack the case" } });
  assert.equal(remote.kind, "written");
  assert.notEqual(remote.created, local);
  hook.nativePeer.deliver();
  await Promise.resolve();
  const id = [local, remote.created].sort()[0];
  const other = "Check & pack the case";
  const expected = [{ id, cat: "prop", name: "Lens", notes: "Bring the spare", status: "needed", owner: "", sharedFold: true, unmergedEdits: [{ field: "notes", value: other }] }];
  copies(tags, expected);
  assert.equal(document.querySelectorAll('#production-list .tag-entity[data-key="prop lens"]').length, 1);
  const expand = tagCard("prop lens").querySelector('[data-action="tag-expand"]');
  if (expand.getAttribute("aria-expanded") === "false") expand.click();
  assert.match(tagCard("prop lens").textContent, /Unmerged edit/u);
  assert.ok(tagCard("prop lens").textContent.includes(other));
  const exported = captureExportDocument();
  assert.deepEqual(exported.production.map(entry => entry.id), [id]);
  assert.deepEqual(migrateRows(parseSplitpageFile(buildSplitpageFile(exported))).productionTags, expected);
  assert.deepEqual(exportComments(exported).map(({ where, author, body }) => ({ where, author, body })),
    [{ where: "Lens · Notes", author: "Unmerged edit", body: other }]);
  assert.ok(toMarkdownDoc(exported).includes(other));
});

test("racing person removal and assignment agree on empty owners and restore the kept assignment", async t => {
  await enter(t);
  const person = findOrAddPerson("Cam");
  registerProductionTag("prop", "Lens");
  registerProductionTag("prop", "Tripod");
  await Promise.resolve();
  addPersonForTag("prop lens", "Cam");
  await Promise.resolve();
  production("person");
  const tripod = tag(hook.read().app, "Tripod").id;
  hook.nativePeer.hold();
  const remove = () => $(`#production-list [data-action="person-delete"][data-person="${person}"]`);
  remove().click();
  remove().click();
  assert.equal(hook.nativePeer.registry({ kind: "set", collection: "tags", ids: [tripod], fields: { owner: person } }).kind, "written");
  hook.nativePeer.deliver();
  await Promise.resolve();
  copies(doc => doc.people, []);
  copies(doc => tags(doc).map(entry => entry.owner), ["", ""]);
  assert.equal(remove(), null);
  assert.match($("#production-list").textContent, /Unassigned/);
  key($('#rows .cell-editable[data-field="audioText"]'), "z", true);
  await Promise.resolve();
  copies(doc => tags(doc).map(entry => entry.owner), [person, person]);
  assert.ok(remove());
});

test("undoing a new owner clears that item only, and the person stays while a co-writer's item and shot use them", async t => {
  await enter(t, { brollShots: [{ id: "bs1", name: "Pier", origin: "list" }],
    productionTags: [{ id: "t_rope", cat: "prop", name: "Rope" }, { id: "t_lamp", cat: "prop", name: "Lamp" }] });
  production("person");
  addPersonForTag("prop rope", "Cy");
  await Promise.resolve();
  const cy = hook.read().app.people[0].id;
  for (const [collection, id] of [["tags", "t_lamp"], ["shots", "bs1"]]) {
    assert.equal(hook.nativePeer.registry({ kind: "set", collection, ids: [id], fields: { owner: cy } }).kind, "written");
  }
  await Promise.resolve();
  const owners = doc => [doc.people.map(person => person.name), tag(doc, "Rope").owner, tag(doc, "Lamp").owner, shot(doc, "bs1").owner];
  const narration = $('#rows .cell-editable[data-field="audioText"]');
  key(narration, "z", true);
  await Promise.resolve();
  copies(owners, [["Cy"], "", cy, cy]);
  assert.match($("#production-list .tag-person-name").textContent, /^Cy$/);
  key(narration, "y", true);
  await Promise.resolve();
  copies(owners, [["Cy"], cy, cy, cy]);
});

test("a people-only peer write redraws the production crew list", async t => {
  await enter(t, { people: [{ id: "p1", name: "Cam" }], productionTags: [{ cat: "prop", name: "Lens" }] });
  production("person");
  assert.match($("#production-list").textContent, /Cam/);
  const original = tags(hook.read().app);
  assert.equal(hook.nativePeer.registry({ kind: "set", collection: "people", ids: ["p1"], fields: { name: "Camera Crew" } }).kind, "written");
  await Promise.resolve();
  copies(tags, original);
  copies(doc => doc.people.map(person => person.name), ["Camera Crew"]);
  assert.match($("#production-list .tag-person-name").textContent, /^Camera Crew$/);
});

test("a native shot can be added, edited, assigned, unpropped, deleted and restored with undo", async t => {
  await enter(t);
  openBrollPanel();
  const add = $("#broll-add-input");
  add.value = "  Wide  ";
  key(add, "Enter");
  await Promise.resolve();
  const { id, name } = hook.read().app.brollShots[0];
  assert.equal(name, "Wide");
  assert.ok(shotRow(id).classList.contains("is-open"));
  assert.equal(add.value, "");
  shotButton(id, "status-toggle").click();
  await Promise.resolve();
  assert.equal(shotButton(id, "status-toggle").getAttribute("aria-checked"), "true");
  copies(doc => shot(doc, id).status, "shot");
  shotButton(id, "reshoot-toggle").click();
  await Promise.resolve();
  copies(doc => shot(doc, id).reshoot, true);
  const notes = shotBox(id, "notes");
  notes.focus();
  notes.value = "Second take";
  notes.blur();
  await Promise.resolve();
  copies(doc => shot(doc, id).notes, "Second take");
  shotButton(id, "person-new").click();
  shotBox(id, "person").value = "  Cam  ";
  shotButton(id, "person-save").click();
  await Promise.resolve();
  copies(doc => doc.people.find(p => p.id === shot(doc, id).owner)?.name, "Cam");
  shotBox(id, "prop").value = "  Lens  ";
  key(shotBox(id, "prop"), "Enter");
  await Promise.resolve();
  copies(doc => shot(doc, id).props.map(prop => prop.name), ["Lens"]);
  shotButton(id, "prop-remove").click();
  await Promise.resolve();
  copies(doc => shot(doc, id).props, []);
  shotButton(id, "menu").click();
  shotButton(id, "delete").click();
  await Promise.resolve();
  copies(doc => doc.brollShots, []);
  assert.equal(shotRow(id), null);
  key($('#rows .cell-editable[data-field="audioText"]'), "z", true);
  await Promise.resolve();
  copies(doc => shot(doc, id).name, name);
  assert.ok(shotRow(id));
});

test("a renamed keyed shot is projected again with its new name after removal", async t => {
  await enter(t, { rows: [{ id: "r1", audioText: "Hello",
    visualText: '<span class="broll-key" data-broll-id="bs1" contenteditable="false">B-roll:</span> Wide' }] });
  const show = t.mock.method(notices, "show", () => {});
  openBrollPanel();
  assert.match(shotRow("bs1").textContent, /Wide/);
  if (!shotCard("bs1")) shotButton("bs1", "expand").click();
  shotButton("bs1", "menu").click();
  shotButton("bs1", "rename").click();
  const rename = shotBox("bs1", "rename");
  rename.value = "Close-up";
  key(rename, "Enter");
  await Promise.resolve();
  assert.equal(shotBox("bs1", "rename"), null);
  copies(doc => shot(doc, "bs1").name, "Close-up");
  assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  shotButton("bs1", "status-toggle").click();
  await Promise.resolve();
  copies(doc => shot(doc, "bs1").status, "shot");
  assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "shots", ids: ["bs1"] }).kind, "written");
  await Promise.resolve();
  copies(doc => [shot(doc, "bs1").name, shot(doc, "bs1").status], ["Close-up", "unshot"]);
  assert.equal(shotButton("bs1", "status-toggle").getAttribute("aria-checked"), "false");
});

test("racing prop additions keep both props and a peer redraw keeps the editor's shot notes draft", async t => {
  await enter(t, { brollShots: [{ id: "bs1", name: "Wide", origin: "list" }] });
  openBrollPanel();
  if (!shotCard("bs1")) shotButton("bs1", "expand").click();
  hook.nativePeer.hold();
  const prop = shotBox("bs1", "prop");
  prop.value = "Lens";
  key(prop, "Enter");
  const notes = shotBox("bs1", "notes");
  notes.focus();
  notes.value = "A shot draft";
  notes.setSelectionRange(1, 4);
  assert.equal(hook.nativePeer.registry({ kind: "addProp", id: "bs1", prop: "Tripod" }).kind, "written");
  hook.nativePeer.deliver();
  await Promise.resolve();
  const props = shot(hook.read().app, "bs1").props.map(prop => prop.name);
  assert.deepEqual(props.toSorted(), ["Lens", "Tripod"]);
  copies(doc => shot(doc, "bs1").props.map(prop => prop.name), props);
  copies(doc => tags(doc).map(entry => entry.name).sort(), ["Lens", "Tripod"]);
  assert.match(shotCard("bs1").textContent, /Lens/);
  assert.match(shotCard("bs1").textContent, /Tripod/);
  const retained = shotBox("bs1", "notes");
  assert.equal(retained.value, "A shot draft");
  assert.equal(retained, document.activeElement);
  assert.deepEqual([retained.selectionStart, retained.selectionEnd], [1, 4]);
  copies(doc => shot(doc, "bs1").notes, "");
});

test("shot-only peer redraws replace the notes input and retain its unsaved draft", async t => {
  await enter(t, { brollShots: [{ id: "bs1", name: "Wide", origin: "list" }] });
  openBrollPanel();
  if (!shotCard("bs1")) shotButton("bs1", "expand").click();
  $("#broll-add-input").focus();
  const original = shotBox("bs1", "notes");
  original.value = "Keep the wide take";
  assert.notEqual(document.activeElement, original);
  assert.equal(hook.nativePeer.registry({ kind: "set", collection: "shots", ids: ["bs1"], fields: { status: "shot" } }).kind, "written");
  await Promise.resolve();
  assert.equal(shotButton("bs1", "status-toggle").getAttribute("aria-checked"), "true");
  const replacement = shotBox("bs1", "notes");
  assert.notEqual(replacement, original);
  assert.equal(replacement.value, original.value);
  replacement.remove();
  assert.equal(shotBox("bs1", "notes"), null);
  assert.equal(hook.nativePeer.registry({ kind: "set", collection: "shots", ids: ["bs1"], fields: { status: "unshot" } }).kind, "written");
  await Promise.resolve();
  assert.equal(shotButton("bs1", "status-toggle").getAttribute("aria-checked"), "false");
  assert.equal(shotBox("bs1", "notes").value, original.value);
  copies(doc => [shot(doc, "bs1").status, shot(doc, "bs1").notes, tags(doc).length], ["unshot", "", 0]);
});

test("a stale tag edit refuses instead of creating a duplicate of the old tag name", async t => {
  await enter(t);
  production();
  registerProductionTag("prop", "Lens");
  await Promise.resolve();
  const id = tag(hook.read().app, "Lens").id;
  const show = t.mock.method(notices, "show", () => {});
  assert.equal(hook.nativePeer.registry({ kind: "set", collection: "tags", ids: [id], fields: { name: "Wide" } }).kind, "written");
  assert.ok(tagCard("prop lens"));
  assert.deepEqual(addPersonForTag("prop lens", "Cam"), { changed: false, held: true });
  await Promise.resolve();
  copies(doc => tags(doc).map(entry => [entry.name, entry.owner]), [["Wide", ""]]);
  copies(doc => doc.people, []);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["This is not available in a shared session yet.", "warn"]]);
});

function assertRefusedOwnerChoice(select) {
  select.focus();
  select.value = "p1";
  assert.equal(select.value, "p1");
  select.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(select.value, "");
  assert.equal(select.isConnected, true);
  assert.equal(document.activeElement, select);
}

test("a refused native shot owner change restores the published selection and keeps focus", async t => {
  await enter(t, { rows: [{ id: "r1", audioText: "Hello",
    visualText: '<span class="broll-key" data-broll-id="bs1" contenteditable="false">B-roll:</span> Wide' }],
  people: [{ id: "p1", name: "Cam" }] });
  const show = t.mock.method(notices, "show", () => {});
  openBrollPanel();
  if (!shotCard("bs1")) shotButton("bs1", "expand").click();
  assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "shots", ids: ["bs1"] }).kind, "written");
  await Promise.resolve();
  assertRefusedOwnerChoice(shotCard("bs1").querySelector(".broll-owner-select"));
  copies(doc => shot(doc, "bs1").owner, "");
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["This is not available in a shared session yet.", "warn"]]);
});

test("a refused native production owner change restores the published selection and keeps focus", async t => {
  await enter(t, { people: [{ id: "p1", name: "Cam" }], productionTags: [{ cat: "prop", name: "Lens" }] });
  const show = t.mock.method(notices, "show", () => {});
  production();
  const card = tagCard("prop lens");
  if (!card.querySelector(".tag-owner-select")) card.querySelector("[data-action=tag-expand]").click();
  const select = tagCard("prop lens").querySelector(".tag-owner-select");
  select.focus();
  const narration = $('#rows .cell-editable[data-field="audioText"]');
  setCellSelection(narration, 2);
  narration.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, cancelable: true }));
  try {
    assertRefusedOwnerChoice(select);
    copies(doc => tag(doc, "Lens").owner, "");
  } finally {
    narration.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true }));
  }
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["An edit is still in progress. Finish it before trying again.", "warn"]]);
});

for (const panel of ["production", "b-roll"]) test(`an accepted native ${panel} owner choice stays visible until publication`, async t => {
  await enter(t, { people: [{ id: "p1", name: "Cam" }], productionTags: [{ cat: "prop", name: "Lens" }],
    brollShots: [{ id: "bs1", name: "Wide", origin: "list" }] });
  const isTag = panel === "production";
  if (isTag) {
    production();
    const card = tagCard("prop lens");
    if (!card.querySelector(".tag-owner-select")) card.querySelector("[data-action=tag-expand]").click();
  } else {
    openBrollPanel();
    if (!shotCard("bs1")) shotButton("bs1", "expand").click();
  }
  const select = () => isTag ? tagCard("prop lens").querySelector(".tag-owner-select")
    : shotCard("bs1").querySelector(".broll-owner-select");
  const original = select();
  original.focus();
  assert.equal(original.value, "");
  const owner = doc => (isTag ? tag(doc, "Lens") : shot(doc, "bs1")).owner;
  assert.equal(hook.nativePeer.registry({ kind: "set", collection: isTag ? "tags" : "shots",
    ids: [isTag ? tag(hook.read().app, "Lens").id : "bs1"], fields: { notes: "Peer edit" } }).kind, "written");
  original.value = "p1";
  original.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(select().value, "p1");
  assert.equal(select(), original);
  assert.equal(document.activeElement, original);
  assert.equal(owner(hook.read().app), "");
  await Promise.resolve();
  copies(owner, "p1");
  assert.equal(select().value, "p1");
});

const heldOwnerCalls = [
  { name: "registering a production tag", act: () => assert.equal(registerProductionTag("location", "Park"), false) },
  { name: "finding or adding a person", act: () => assert.equal(findOrAddPerson("Cy"), "") },
  { name: "adding a prop to a shot", act: () => assert.deepEqual(currentBrollRecords().addBrollProp("b1", "Lamp"), { changed: false, held: true }) }
];

for (const caller of heldOwnerCalls) for (const [admission, order] of [["held", "forward"], ["held", "reverse"], ["announced", "forward"]]) {
  test(caller.name + " writes nothing and warns once when " + admission + ", " + order, async t => {
    await enter(t, { brollShots: [{ id: "b1", name: "City", origin: "panel" }] });
    const warning = ["This is not available in a shared session yet.", "warn"];
    const show = t.mock.method(notices, "show", () => {});
    hook.nativePeer.hold("updates");
    assert.equal(hook.nativePeer.type("r1", 0, "Z").kind, "written");
    assert.equal(hook.nativePeer.type("r1", 6, "!").kind, "written");
    const session = sharedRecoverySession();
    const release = admission === "held" ? session.hold("owner-call-held") : session.beforeCommand(() => {
      notices.show(...warning);
      return "announced";
    });
    try {
      const before = [session.generation(), hook.read(), undoOwner().sizes(), hook.nativePeer.queuedUpdates()];
      caller.act();
      assert.deepEqual(show.mock.calls.map(call => call.arguments), [warning]);
      assert.deepEqual([session.generation(), hook.read(), undoOwner().sizes(), hook.nativePeer.queuedUpdates()], before);
    } finally { release(); }
    assert.deepEqual(hook.nativePeer.release(order).map(packet => packet.to), ["app", "app"]);
    await Promise.resolve();
    copies(doc => doc.rows[0].audioText, "ZHello!");
    assert.deepEqual(hook.nativePeer.freshSnapshot("app"), hook.read().app);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [warning]);
  });
}

const prepChoices = [
  { name: "Ready", notice: "Marked as Have it", act: () => {
    const button = $("#production-list").appendChild(document.createElement("button"));
    button.dataset.prep = "ready";
    button.dataset.id = "prop mug";
    try { assert.equal(clickProductionOutline({ target: button }), true); } finally { button.remove(); }
  } },
  { name: "status choice", notice: "Requirement status updated", act: () => {
    const select = $("#production-list").appendChild(document.createElement("select"));
    select.className = "prep-status-select";
    select.dataset.key = "prop mug";
    select.add(new window.Option("Have it", "have", true, true));
    try { changeProductionOutline(select); } finally { select.remove(); }
  } }
];

for (const choice of prepChoices) for (const order of ["forward", "reverse"]) {
  test("Scene prep " + choice.name + " refuses once and offers no standalone Undo after retry, " + order, async t => {
    await enter(t, { productionTags: [{ cat: "prop", name: "Mug" }] });
    production("prep");
    const show = t.mock.method(notices, "show");
    const showAction = t.mock.method(notices, "showAction");
    const session = sharedRecoverySession();
    const release = session.hold("scene-prep-held");
    hook.nativePeer.hold("updates");
    assert.equal(hook.nativePeer.type("r1", 0, "Z").kind, "written");
    const before = hook.read(), standalone = undoOwner().sizes();
    try {
      choice.act();
      assert.deepEqual(show.mock.calls.map(call => call.arguments), [["This is not available in a shared session yet.", "warn"]]);
      assert.deepEqual(hook.read(), before);
    } finally { release(); }
    assert.doesNotThrow(choice.act);
    assert.deepEqual(show.mock.calls.map(call => call.arguments).slice(1), [[choice.notice, "ok"]]);
    assert.equal(showAction.mock.callCount(), 0);
    const toast = [...document.querySelectorAll("#toast-host .toast")].find(item => item.firstChild.textContent === choice.notice);
    assert.ok(toast);
    assert.equal(toast.querySelector(".toast-action"), null);
    hook.nativePeer.release(order);
    await Promise.resolve();
    copies(doc => [doc.rows[0].audioText, tag(doc, "Mug").status], ["ZHello", "have"]);
    assert.deepEqual(undoOwner().sizes(), standalone);
  });
}

for (const label of ["bold", "typed prefix"]) test("a " + label + " key keeps its filmed record through shared edits", async t => {
  const marker = '<span class="broll-key" data-broll-id="bs1" contenteditable="false">B-roll:</span>';
  const prefix = "<em>FX / </em>" + (label === "bold" ? "<strong>" + marker + "</strong>" : "B-roll: " + marker);
  await enter(t, { rows: [{ id: "r1", audioText: "Sea", visualText: prefix + " gulls<br>at dawn" }],
    brollShots: [{ id: "bs1", name: "gulls", status: "shot", notes: "Keep", origin: "script" }] });
  const before = hook.read().app.rows[0].visualText;
  assert.equal(before, prefix + " gulls<br>at dawn");
  const end = "FX / ".length + (label === "bold" ? 0 : "B-roll: ".length) + 1 + " gulls".length;
  assert.equal(hook.nativePeer.type("r1", end, "!", "visualText").kind, "written");
  await Promise.resolve();
  const entries = () => currentBrollRecords().brollEntries().map(({ id, name, status, notes }) => [id, name, status, notes]);
  assert.deepEqual(entries(), [["bs1", "gulls!", "shot", "Keep"]]);
  openBrollPanel();
  if (!shotCard("bs1")) shotButton("bs1", "expand").click();
  shotButton("bs1", "menu").click();
  shotButton("bs1", "rename").click();
  const input = shotBox("bs1", "rename");
  input.value = "terns";
  key(input, "Enter");
  await Promise.resolve();
  const read = doc => [doc.rows[0].visualText, doc.brollShots.map(({ id, name, status, notes }) => [id, name, status, notes])];
  const expected = [before.replace("gulls", "terns"), [["bs1", "terns", "shot", "Keep"]]];
  copies(read, expected);
  assert.deepEqual(read(migrateRows(structuredClone(hook.read().app))), expected);
  assert.equal(hook.nativePeer.step("undo").kind, "written");
  await Promise.resolve();
  copies(doc => doc.rows[0].visualText, before.replace("gulls", "gulls!"));
  assert.deepEqual(entries(), [["bs1", "gulls!", "shot", "Keep"]]);
});

test("a stored shot linked by a typed inline marker is renamed with its record", async t => {
  await enter(t, { rows: [{ id: "r1", audioText: "Sea", visualText: "Rain / B-roll: gulls" }],
    brollShots: [{ id: "bs1", name: "gulls", status: "shot", notes: "Keep", origin: "script" }] });
  const entry = currentBrollRecords().brollEntries()[0];
  assert.equal(entry.id, "bs1");
  assert.deepEqual(currentBrollRecords().renameBrollInScript(entry, "terns"), { changed: true, held: false });
  await Promise.resolve();
  copies(doc => [doc.rows[0].visualText, doc.brollShots.map(({ id, name, status, notes }) => [id, name, status, notes])],
    ['Rain / <span class="broll-key" data-broll-id="bs1" contenteditable="false">B-roll:</span> terns', [["bs1", "terns", "shot", "Keep"]]]);
  assert.equal(hook.nativePeer.step("undo").kind, "written");
  await Promise.resolve();
  copies(doc => [doc.rows[0].visualText, doc.brollShots.map(({ id, name }) => [id, name])], ["Rain / B-roll: gulls", [["bs1", "gulls"]]]);
});

test("typing a file path in the post inspector shows each character to the co-writer at once", async t => {
  await enter(t, { productionTags: [{ id: "t_glow", cat: "vfx", name: "Glow", status: "needed" }] });
  t.after(closeWorkspace);
  openWorkspace("post", "vfx");
  document.querySelector('#workspace tr.srow [data-col="element"]').click();
  const pathBox = () => document.querySelector('#workspace .tag-insp [data-field="path"]');
  assert.ok(pathBox());
  pathBox().focus();
  for (const ch of "edit/glow.mov") {
    const box = pathBox();
    box.value += ch;
    box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: ch }));
    await Promise.resolve();
    copies(doc => tag(doc, "Glow").path, box.value);
  }
});
