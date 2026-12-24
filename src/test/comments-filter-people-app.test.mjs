import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { getEditorName } from "../bootstrap/wiring/preferences-owner.ts";
import { sharedUndoRoute, undoOwner } from "../bootstrap/wiring/undo.ts";
import { openBrollPanel } from "../features/broll/panel.ts";
import { openCommentsPanel, renderComments, setCommentAssigneeFilter } from "../features/comments/comments.ts";

localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
window.Element.prototype.scrollIntoView = () => {};
window.Element.prototype.scrollBy = () => {};
await bootApp();
after(closeApp);

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const names = () => Array.from(document.querySelectorAll("#comments-assignee-filter option")).map(option => option.value);
const script = extra => migrateRows({ schema: 5, title: "People", rows: [{ id: "r1", audioText: "One" }], ...extra });

testOnBothEditors("undoing a new person takes the name out of the open Comments filter", async () => {
  openSoloDocument(script({ brollShots: [{ id: "b1", name: "City", origin: "list" }] }));
  openBrollPanel();
  if (!document.querySelector('#broll-list .broll-person-input[data-id="b1"]')) document.querySelector('#broll-list [data-action="broll-expand"][data-id="b1"]').click();
  document.querySelector('#broll-list [data-action="broll-person-new"][data-id="b1"]').click();
  const input = document.querySelector('#broll-list .broll-person-input[data-id="b1"]');
  input.focus();
  input.value = "Cam";
  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await wait(50);
  openCommentsPanel();
  assert.ok(names().includes("Cam"));
  assert.equal((sharedUndoRoute()?.actions ?? undoOwner()).undo().ok, true);
  await wait(1500);
  assert.equal(names().includes("Cam"), false);
});

test("a co-writer's people reach the open filter without redrawing the list or a half-written reply", async t => {
  openSoloDocument(script({ comments: [{ id: "c1", rowId: "r1", field: "audioText", quotedText: "", author: getEditorName(), body: "Note", replies: [] }] }));
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  t.after(() => window.__sharedTest.leave());
  const peer = change => {
    assert.equal(change().kind, "written");
    window.__sharedTest.nativePeer.deliver();
  };
  openCommentsPanel();
  renderComments();
  document.querySelector('#comments-list [data-action="toggle-reply"]').click();
  const box = document.querySelector(".reply-composer .cell-editable");
  box.textContent = "Half a thought";
  box.focus();
  peer(() => window.__sharedTest.nativePeer.registry({ kind: "create", collection: "people", fields: { name: "Cam" } }));
  await wait(50);
  assert.ok(names().includes("Cam"));
  setCommentAssigneeFilter("");
  const id = window.__sharedTest.read().app.people.find(person => person.name === "Cam").id;
  const drawn = document.querySelector("#comments-list .comment-card");
  peer(() => window.__sharedTest.nativePeer.registry({ kind: "set", collection: "people", ids: [id], fields: { name: "Camille" } }));
  await wait(50);
  assert.ok(names().includes("Camille"));
  assert.equal(names().includes("Cam"), false);
  assert.equal(document.querySelector("#comments-list .comment-card"), drawn, "the list was not drawn again");
  assert.equal(document.activeElement, box);
  assert.equal(box.textContent, "Half a thought");
  peer(() => window.__sharedTest.nativePeer.registry({ kind: "remove", collection: "people", ids: [id] }));
  await wait(50);
  assert.equal(names().includes("Camille"), false);
  assert.equal(document.querySelector("#comments-list .comment-card"), drawn, "the list was not drawn again");
  assert.equal(document.activeElement, box);
  assert.equal(box.textContent, "Half a thought");
});

test("the filter falls back as a full redraw does when a co-writer removes the chosen person", async t => {
  openSoloDocument(script({
    people: [{ id: "p1", name: "Cam" }],
    comments: [{ id: "c1", rowId: "r1", field: "audioText", quotedText: "", author: getEditorName(), body: "Note", assignee: "Cam", replies: [] }],
  }));
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  t.after(() => window.__sharedTest.leave());
  openCommentsPanel();
  setCommentAssigneeFilter("Cam");
  const chosen = () => document.getElementById("comments-assignee-filter").value;
  assert.equal(chosen(), "Cam");
  assert.equal(window.__sharedTest.nativePeer.registry({ kind: "remove", collection: "people", ids: ["p1"] }).kind, "written");
  window.__sharedTest.nativePeer.deliver();
  await wait(50);
  const rebuilt = [chosen(), names()];
  renderComments();
  assert.deepEqual(rebuilt, [chosen(), names()]);
});
