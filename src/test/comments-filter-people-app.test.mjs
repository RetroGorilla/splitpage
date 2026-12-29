import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { getEditorName } from "../bootstrap/wiring/preferences-owner.ts";
import { sharedUndoRoute, undoOwner } from "../bootstrap/wiring/undo.ts";
import { openBrollPanel } from "../features/broll/panel.ts";
import { openCommentsPanel, renderComments, setCommentAssigneeFilter } from "../features/comments/comments.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const names = () => Array.from(document.querySelectorAll("#comments-assignee-filter option")).map(option => option.value);
const menuNames = menu => Array.from(menu.options, option => option.value);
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

testOnBothEditors("an assignee named like a built-in filter still selects only that person's threads", t => {
  const assigned = ["me", "__unassigned__", "Cam"];
  openSoloDocument(script({ comments: assigned.map((assignee, i) => ({
    id: "c" + i, rowId: "r1", field: "audioText", quotedText: "", author: "Jo", body: "Note " + i, assignee, replies: []
  })) }));
  openCommentsPanel();
  t.after(() => setCommentAssigneeFilter(""));
  for (const [i, name] of assigned.entries()) {
    const select = document.getElementById("comments-assignee-filter");
    const option = Array.from(select.options).find(item => item.textContent === name + " (1)");
    assert.ok(option);
    option.selected = true;
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    assert.equal(select.selectedOptions[0].textContent, name + " (1)");
    assert.deepEqual(Array.from(document.querySelectorAll(".comment-assignee-select"), item => item.value), [assigned[i]]);
  }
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
  const initialMenu = document.querySelector(".comment-assignee-select");
  peer(() => window.__sharedTest.nativePeer.registry({ kind: "create", collection: "people", fields: { name: "Cam" } }));
  await wait(50);
  assert.ok(names().includes("Cam"));
  assert.ok(menuNames(initialMenu).includes("Cam"));
  setCommentAssigneeFilter("");
  const id = window.__sharedTest.read().app.people.find(person => person.name === "Cam").id;
  const drawn = document.querySelector("#comments-list .comment-card");
  const menu = drawn.querySelector(".comment-assignee-select");
  peer(() => window.__sharedTest.nativePeer.registry({ kind: "set", collection: "people", ids: [id], fields: { name: "Camille" } }));
  await wait(50);
  assert.ok(names().includes("Camille"));
  assert.equal(names().includes("Cam"), false);
  assert.equal(drawn.querySelector(".comment-assignee-select"), menu);
  assert.ok(menuNames(menu).includes("Camille"));
  assert.equal(menuNames(menu).includes("Cam"), false);
  assert.equal(document.querySelector("#comments-list .comment-card"), drawn, "the list was not drawn again");
  assert.equal(document.activeElement, box);
  assert.equal(box.textContent, "Half a thought");
  peer(() => window.__sharedTest.nativePeer.registry({ kind: "remove", collection: "people", ids: [id] }));
  await wait(50);
  assert.equal(names().includes("Camille"), false);
  assert.equal(menuNames(menu).includes("Camille"), false);
  assert.equal(document.querySelector("#comments-list .comment-card"), drawn, "the list was not drawn again");
  assert.equal(document.activeElement, box);
  assert.equal(box.textContent, "Half a thought");
});

test("a stored assignment stays selectable when a co-writer renames and removes the person", async t => {
  openSoloDocument(script({
    people: [{ id: "p1", name: "Cam" }],
    comments: [{ id: "c1", rowId: "r1", field: "audioText", quotedText: "", author: getEditorName(), body: "Note", assignee: "Cam", replies: [] }],
  }));
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  t.after(() => window.__sharedTest.leave());
  openCommentsPanel();
  const menu = document.querySelector(".comment-assignee-select");
  assert.equal(window.__sharedTest.nativePeer.registry({ kind: "set", collection: "people", ids: ["p1"], fields: { name: "Camille" } }).kind, "written");
  window.__sharedTest.nativePeer.deliver();
  await wait(50);
  assert.equal(document.querySelector(".comment-assignee-select"), menu);
  assert.equal(menu.value, "Cam");
  assert.ok(menuNames(menu).includes("Camille"));
  assert.ok(names().includes("Camille"));
  assert.equal(document.querySelector('#comments-assignee-filter option[value="Cam"]')?.textContent, "Cam (1)");
  renderComments();
  assert.ok(names().includes("Cam"));
  setCommentAssigneeFilter("Cam");
  const chosen = () => document.getElementById("comments-assignee-filter").value;
  assert.equal(chosen(), "Cam");
  assert.equal(window.__sharedTest.nativePeer.registry({ kind: "remove", collection: "people", ids: ["p1"] }).kind, "written");
  window.__sharedTest.nativePeer.deliver();
  await wait(50);
  const rebuilt = [chosen(), names()];
  assert.equal(chosen(), "Cam");
  assert.equal(names().includes("Camille"), false);
  renderComments();
  assert.deepEqual(rebuilt, [chosen(), names()]);
});
