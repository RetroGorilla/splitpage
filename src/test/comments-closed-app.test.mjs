import assert from "node:assert/strict";
import { after, test } from "node:test";
import { addBeatCommand, deleteBeatCommand } from "../application/commands/rows.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { sidePanels } from "../bootstrap/wiring/ports/panels.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { getEditorName } from "../bootstrap/wiring/preferences-owner.ts";
import { runCommand, sessionStamps, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { closeCommentComposer, openCommentComposer, openCommentsPanel, toggleReplyComposer, withholdComments } from "../features/comments/comments.ts";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { settleRows } from "./_rows-reference.mjs";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const list = document.getElementById("comments-list"), badge = document.getElementById("comments-badge");
const REPLY = '.reply-composer[data-for="c1"] .cell-editable';
const thread = (id, rowId, author) => ({ id, anchorId: id, rowId, field: "audioText", quotedText: "Two", author, body: "Note " + id,
  createdAt: "2026-01-01T00:00:00.000Z", replies: [] });
const anchored = id => '<span class="cmt-anchor" data-cmt="' + id + '">Two</span> spoken words';

function open(author = "Sam") {
  document.activeElement?.blur();
  openSoloDocument(migrateRows({ schema: 5, title: "Closed comments", paragraphsDecided: true,
    rows: ["c1", "c2"].map((id, i) => ({ id: "r" + (i + 1), audioText: anchored(id), visualText: "Wide", status: "todo" })),
    comments: [thread("c1", "r1", author), thread("c2", "r2", author)] }));
}

let made = 0;
const addBeat = async afterId => { runCommand(addBeatCommand(afterId, "made" + ++made, sessionStamps)); await settleRows(); };
const close = () => { sidePanels().close("comments-panel"); };
const shownCards = () => [...list.querySelectorAll(".comment-card")].map(card => card.dataset.id);
const where = () => list.querySelector('.comment-card[data-id="c2"]').textContent;

function typeReply(text) {
  toggleReplyComposer("c1");
  const box = list.querySelector(REPLY);
  box.textContent = text;
  box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText" }));
}

async function share(t) {
  open();
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  t.after(() => { if (sharedSession()) window.__sharedTest.leave(); });
}

testOnBothEditors("a closed comments list is drawn when it opens, not after every edit", async () => {
  open();
  openCommentsPanel();
  assert.deepEqual(shownCards(), ["c1", "c2"]);
  const before = where();
  await addBeat("r1");
  const moved = where();
  assert.notEqual(moved, before, "an open list follows the beat's new number");
  close();
  await addBeat("r1");
  assert.equal(list.childElementCount, 0);
  assert.equal(badge.textContent, "2");
  openCommentsPanel();
  assert.deepEqual(shownCards(), ["c1", "c2"]);
  assert.notEqual(where(), moved);
  close();
});

testOnBothEditors("a reply typed before the panel closed is still there after an edit", async () => {
  open();
  openCommentsPanel();
  typeReply("Half a reply");
  close();
  await addBeat("r1");
  openCommentsPanel();
  assert.equal(list.querySelector(REPLY).textContent, "Half a reply");
  toggleReplyComposer("c1");
  close();
});

test("a co-writer's removal still warns about an unsaved reply while the panel is closed", async t => {
  await share(t);
  openCommentsPanel();
  typeReply("Half a reply");
  close();
  const said = [];
  t.mock.method(notices, "show", message => { said.push(message); });
  assert.equal(window.__sharedTest.nativePeer.removeComment("c1").kind, "written");
  await settleRows();
  assert.ok(said.some(message => message.includes("your reply was not saved")), JSON.stringify(said));
  await addBeat("r2");
  assert.equal(list.childElementCount, 0);
  openCommentsPanel();
  assert.ok(list.textContent.includes("Half a reply"));
  close();
});

test("a reply left in a shared script is not offered in the next one", async t => {
  await share(t);
  openCommentsPanel();
  typeReply("Said in the shared script");
  close();
  window.__sharedTest.leave();
  open();
  await addBeat("r1");
  openCommentsPanel();
  toggleReplyComposer("c1");
  assert.equal(list.querySelector(REPLY).textContent, "");
  toggleReplyComposer("c1");
  close();
});

test("an edit of a posted comment typed before the panel closed is still there after an edit", async () => {
  open(getEditorName());
  openCommentsPanel();
  list.querySelector('.comment-card[data-id="c1"] [data-action="edit-comment-body"]').click();
  const box = list.querySelector(".comment-body-editor");
  box.textContent = "Half an edit";
  box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText" }));
  close();
  await addBeat("r1");
  openCommentsPanel();
  assert.equal(list.querySelector(".comment-body-editor").textContent, "Half an edit");
  close();
});

test("an open comment box says its words are gone while the panel is closed", async t => {
  await share(t);
  openCommentComposer({ id: "c9", rowId: "r1", field: "audioText", quotedText: "spoken" });
  window.__sharedTest.leave();
  await addBeat("r1");
  const modal = document.getElementById("comment-modal"), quote = document.getElementById("comment-modal-quote");
  assert.ok(!modal.hidden);
  assert.ok(!quote.textContent.includes("No longer in script"));
  runCommand(deleteBeatCommand("r1"));
  await settleRows();
  assert.ok(quote.textContent.includes("No longer in script"));
  closeCommentComposer();
});

test("a closed comments list and an open comment box wait while a join is not certain", async t => {
  await share(t);
  openCommentsPanel();
  close();
  openCommentComposer({ id: "c9", rowId: "r1", field: "audioText", quotedText: "spoken" });
  window.__sharedTest.leave();
  await settleRows();
  openCommentsPanel();
  close();
  const quote = document.getElementById("comment-modal-quote"), release = withholdComments();
  t.after(release);
  runCommand(deleteBeatCommand("r1"));
  await settleRows();
  assert.deepEqual(shownCards(), ["c1", "c2"]);
  assert.ok(!quote.textContent.includes("No longer in script"));
  release();
  assert.ok(quote.textContent.includes("No longer in script"));
  closeCommentComposer();
});
