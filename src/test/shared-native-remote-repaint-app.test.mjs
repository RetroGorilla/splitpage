import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { deleteConfirmation } from "../bootstrap/wiring/production-editing-owners.ts";
import { openCommentsPanel } from "../features/comments/comments.ts";
import { openProductionPanel } from "../features/tags/panels.ts";
import { getEditorName } from "../bootstrap/wiring/preferences-owner.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const $ = selector => document.querySelector(selector);
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
const ids = () => currentDocument().rows.map(row => row.id);
const armed = area => deleteConfirmation().armedId(area);
const ROWS = [{ id: "r1", audioText: "Hello", visualText: "Look" }, { id: "r2", audioText: "Second beat", visualText: "Wide" }];

async function enter(t, fields = {}) {
  adoptReplacement(migrateRows({ schema: 2, paragraphsDecided: true, title: "Remote repaint", rows: ROWS, ...fields }));
  t.mock.method(notices, "show", () => {});
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { if (sharedSession()) hook.leave(); });
}

async function coWriterTypes() {
  const before = currentDocument().rows[0].audioText;
  assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
  await settle();
  assert.notEqual(currentDocument().rows[0].audioText, before, "the co-writer's keystroke landed");
}

function startNaming(beat = "r2") {
  const add = $(`#rows .row[data-id="${beat}"] [data-action="add-section"]`);
  assert.ok(add, "the beat menu has Add Scene Header");
  add.click();
  const input = $("#rows .section-rename input");
  assert.ok(input, "the scene-name box opened");
  assert.equal(document.activeElement, input);
  input.value = "Cold open";
  input.setSelectionRange(4, 4);
  return input;
}

test("a co-writer's keystroke keeps the new scene-name box, its text, caret and focus, and the name commits", async t => {
  await enter(t);
  const input = startNaming();
  await coWriterTypes();
  const box = $("#rows .section-rename input");
  assert.equal(box, input, "the same box is still open");
  assert.equal(box.value, "Cold open");
  assert.equal(document.activeElement, box);
  assert.deepEqual([box.selectionStart, box.selectionEnd], [4, 4]);
  assert.equal(box.form.nextElementSibling?.getAttribute("data-id"), "r2", "the box still sits above its beat");
  box.form.requestSubmit();
  await settle();
  assert.deepEqual(currentDocument().sections.map(scene => scene.name), ["Cold open"]);
  assert.equal($("#rows .section-rename"), null);
});

test("the new scene-name box is cancelled when the co-writer deletes its beat", async t => {
  await enter(t);
  startNaming();
  assert.equal(hook.nativePeer.removeBeat("r2").kind, "written");
  await settle();
  assert.deepEqual(ids(), ["r1"]);
  assert.equal($("#rows .section-rename"), null);
  assert.deepEqual(currentDocument().sections ?? [], []);
});

const deleteButton = id => $(`#rows .row[data-id="${id}"] [data-action="delete-row"]`);

test("a beat's Delete confirmation survives a co-writer's keystroke and the second press deletes", async t => {
  await enter(t);
  deleteButton("r2").click();
  assert.deepEqual(ids(), ["r1", "r2"], "the first press only asks for confirmation");
  await coWriterTypes();
  assert.equal(armed("row"), "r2");
  assert.equal(deleteButton("r2").classList.contains("armed"), true);
  deleteButton("r2").click();
  await settle();
  assert.deepEqual(ids(), ["r1"]);
});

test("a beat's Delete confirmation is disarmed when the co-writer deletes that beat", async t => {
  await enter(t);
  deleteButton("r2").click();
  assert.equal(armed("row"), "r2");
  assert.equal(hook.nativePeer.removeBeat("r2").kind, "written");
  await settle();
  assert.deepEqual(ids(), ["r1"]);
  assert.equal(armed("row"), null);
  assert.equal(document.querySelectorAll("#rows .armed").length, 0);
});

test("a beat that replaces the armed one at the same position is not deleted by the second press", async t => {
  await enter(t);
  deleteButton("r2").click();
  assert.equal(hook.nativePeer.removeBeat("r2").kind, "written");
  await settle();
  assert.equal(hook.nativePeer.split("r1", 2).kind, "written");
  await settle();
  const [, replacement] = ids();
  assert.ok(replacement && replacement !== "r2", "a new beat sits where r2 was");
  deleteButton(replacement).click();
  await settle();
  assert.deepEqual(ids(), ["r1", replacement], "the press only arms the new beat");
  assert.equal(armed("row"), replacement);
});

const COMMENTS = () => [{ id: "c1", rowId: "r2", field: "audioText", author: getEditorName(), body: "Cut this?" }];
const commentDelete = () => $('#comments-list [data-action="delete-comment"][data-id="c1"]');

function armComment() {
  openCommentsPanel();
  $('#comments-filter-seg [data-filter="all"]').click();
  if (!commentDelete()) $('#comments-list [data-action="comment-menu"][data-id="c1"]').click();
  commentDelete().click();
  assert.equal(armed("comment"), "c1");
}

test("a comment's Delete confirmation survives a co-writer's keystroke and the second press deletes", async t => {
  await enter(t, { comments: COMMENTS() });
  armComment();
  await coWriterTypes();
  assert.equal(armed("comment"), "c1");
  assert.equal(commentDelete().classList.contains("armed"), true);
  commentDelete().click();
  await settle();
  assert.deepEqual(currentDocument().comments.map(comment => comment.id), []);
});

test("a comment's Delete confirmation is disarmed when the co-writer deletes that comment", async t => {
  await enter(t, { comments: COMMENTS() });
  armComment();
  assert.equal(hook.nativePeer.removeComment("c1").kind, "written");
  await settle();
  assert.deepEqual(currentDocument().comments.map(comment => comment.id), []);
  assert.equal(armed("comment"), null);
});

const TAGS = { people: [{ id: "p1", name: "Cam" }], productionTags: [{ cat: "prop", name: "Lens", owner: "p1" }] };
const tagDelete = () => $('#production-list [data-action="tag-delete"][data-key="prop lens"]');
const personDelete = () => $('#production-list [data-action="person-delete"][data-person="p1"]');

function production(group) {
  openProductionPanel();
  $(`#production-modes [data-group="${group}"]`).click();
}

function expandedLens() {
  production("cat");
  if (!$('#production-list .tag-entity.is-expanded[data-key="prop lens"]')) $('#production-list [data-action="tag-expand"][data-key="prop lens"]').click();
}

test("a tag's Delete confirmation survives a co-writer's keystroke and the second press deletes", async t => {
  await enter(t, TAGS);
  expandedLens();
  tagDelete().click();
  assert.equal(armed("tag"), "prop lens");
  await coWriterTypes();
  assert.equal(armed("tag"), "prop lens");
  assert.equal(tagDelete().classList.contains("armed"), true);
  assert.match(tagDelete().textContent, /Confirm\?/);
  tagDelete().click();
  await settle();
  assert.deepEqual(currentDocument().productionTags, []);
});

test("a tag's Delete confirmation is disarmed when the co-writer deletes that tag", async t => {
  await enter(t, TAGS);
  expandedLens();
  tagDelete().click();
  const id = currentDocument().productionTags[0].id;
  assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "tags", ids: [id] }).kind, "written");
  await settle();
  assert.deepEqual(currentDocument().productionTags, []);
  assert.equal(armed("tag"), null);
});

test("a crew member's Remove confirmation survives a co-writer's keystroke and the second press removes", async t => {
  await enter(t, TAGS);
  production("person");
  personDelete().click();
  assert.equal(armed("tag"), "person:p1");
  await coWriterTypes();
  assert.equal(armed("tag"), "person:p1");
  assert.equal(personDelete().classList.contains("armed"), true);
  personDelete().click();
  await settle();
  assert.deepEqual(currentDocument().people, []);
});

test("a crew member's Remove confirmation is disarmed when the co-writer removes that person", async t => {
  await enter(t, TAGS);
  production("person");
  personDelete().click();
  assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "people", ids: ["p1"] }).kind, "written");
  await settle();
  assert.deepEqual(currentDocument().people, []);
  assert.equal(armed("tag"), null);
});
