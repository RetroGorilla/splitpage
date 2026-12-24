import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { getEditorName, preferences } from "../bootstrap/wiring/preferences-owner.ts";
import { render } from "../features/rows/render.ts";
import { openCommentComposer, openCommentsPanel, renderComments, setCommentAssignee } from "../features/comments/comments.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const el = id => document.getElementById(id);
const AUTHOR = "Ann <DP>", BODY = "if a<b and c>d <b-cam>", QUOTED = "One <b-cam> two";

testOnBothEditors("a comment keeps angle brackets in its name, quote, words and assignee", async () => {
  openSoloDocument(migrateRows({ schema: 2, title: "Comments", rows: [{ id: "r1", audioText: "One &lt;b-cam&gt; two", visualText: "", status: "todo" }] }));
  render();
  openCommentComposer({ id: "c_typed", rowId: "r1", field: "audioText", quotedText: QUOTED });
  el("comment-name").value = AUTHOR;
  el("comment-body-editable").textContent = BODY;
  el("comment-post").click();
  await new Promise(resolve => setTimeout(resolve, 20));
  const [comment] = currentDocument().comments;
  assert.ok(comment, "the comment was posted");
  setCommentAssignee(comment.id, AUTHOR);
  for (const doc of [currentDocument(), migrateRows(JSON.parse(JSON.stringify(currentDocument())))]) {
    const [kept] = doc.comments, words = document.createElement("div");
    words.innerHTML = kept.body;
    assert.deepEqual([kept.author, kept.quotedText, kept.assignee, words.textContent], [AUTHOR, QUOTED, AUTHOR, BODY]);
    assert.equal(doc.rows[0].audioText.replace(/<[^>]*>/g, ""), "One &lt;b-cam&gt; two");
  }
  renderComments();
  assert.ok(document.body.textContent.includes(AUTHOR), "the name is on screen");
  assert.equal(document.querySelectorAll("dp, b-cam").length, 0);
});

function caretToEnd(box) {
  box.focus();
  const range = document.createRange();
  range.selectNodeContents(box);
  range.collapse(false);
  getSelection().removeAllRanges();
  getSelection().addRange(range);
}

const enter = (box, shiftKey = false) => box.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", shiftKey, bubbles: true, cancelable: true }));
const press = selector => document.querySelector(selector).click();
const wait = () => new Promise(resolve => setTimeout(resolve, 20));

async function openThread() {
  preferences().rememberCommentAuthor("Ann");
  openSoloDocument(migrateRows({ schema: 2, title: "Lines", rows: [{ id: "r1", audioText: "One two", visualText: "", status: "todo" }],
    comments: [{ id: "c_one", rowId: "r1", field: "audioText", quotedText: "One", author: getEditorName(), body: "first note",
      replies: [{ id: "rp_one", author: getEditorName(), body: "first reply" }] }] }));
  render();
  openCommentsPanel();
  await wait();
  renderComments();
}

for (const [what, open, saved] of [
  ["comment", ':not([data-reply])', doc => doc.comments[0].body],
  ["reply", '[data-reply="rp_one"]', doc => doc.comments[0].replies[0].body]
]) test(`Enter, Shift+Enter and pasted lines stay apart when a ${what} is edited`, async () => {
  await openThread();
  press(`#comments-list [data-action="edit-comment-body"]${open}`);
  const box = document.querySelector(".comment-body-editor");
  const first = box.textContent;
  caretToEnd(box);
  enter(box);
  box.lastChild.before("two");
  box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "two" }));
  assert.ok(box.hasAttribute("data-unsaved"), "the edit counts as unsaved");
  setCellSelection(box, first.length + 4);
  enter(box, true);
  const data = { getData: type => type === "text/plain" ? "three\r\nfour" : "", files: [], types: ["text/plain"] };
  const paste = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", { value: data });
  box.dispatchEvent(paste);
  await wait();
  const shown = box.innerHTML;
  press('#comments-list [data-action="save-comment-body"]');
  await wait();
  assert.equal(saved(currentDocument()), shown, "what the box showed is what was saved");
  const holder = document.createElement("div");
  holder.innerHTML = saved(currentDocument()).replace(/<br>/g, "\n");
  assert.equal(holder.textContent.replace(/\n+$/, ""), first + "\ntwo\nthree\nfour");
});

test("Cancel on a reply discards what was typed", async () => {
  await openThread();
  press('#comments-list [data-action="toggle-reply"][data-id="c_one"]');
  const box = () => document.querySelector(".reply-composer .cell-editable");
  box().textContent = "cancelled words";
  box().dispatchEvent(new window.Event("input", { bubbles: true }));
  press('#comments-list [data-action="reply-cancel"]');
  await wait();
  assert.equal(document.querySelector(".typed-unsaved"), null);
  press('#comments-list [data-action="toggle-reply"][data-id="c_one"]');
  assert.equal(box().textContent, "");
});
