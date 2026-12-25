import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { splitCell } from "./_solo-format4.mjs";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { activeBackend } from "../bootstrap/wiring/shared-session.ts";
import { soloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { getEditorName, preferences } from "../bootstrap/wiring/preferences-owner.ts";
import { render } from "../features/rows/render.ts";
import { openCommentComposer, openCommentsPanel, renderComments, setCommentAssignee } from "../features/comments/comments.ts";

await bootApp(undefined, { onboarded: true });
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

function typeAtEndOf(cell, selector, text) {
  cell.focus();
  const words = document.createTreeWalker(selector ? cell.querySelector(selector) : cell, NodeFilter.SHOW_TEXT);
  let last = null;
  while (words.nextNode()) last = words.currentNode;
  getSelection().collapse(last, last.length);
  const range = getSelection().getRangeAt(0).cloneRange();
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: text });
  Object.defineProperty(event, "getTargetRanges", { value: () => [range.cloneRange()] });
  if (!cell.dispatchEvent(event)) return;
  last.appendData(text);
  getSelection().collapse(last, last.length);
  cell.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
}

function storedNarration() {
  assert.equal(activeBackend()?.flushForCapture() ?? null, null);
  const holder = document.createElement("div");
  holder.innerHTML = currentDocument().rows[0].audioText;
  return holder;
}

for (const [what, selector, html] of [
  ["comment", ".cmt-anchor", '<strong>Say <span class="cmt-anchor" data-cmt="c1">cat</span></strong>'],
  ["stage direction", ".stage-dir", '<strong>Say <span class="stage-dir">cat</span></strong>']
]) testOnBothEditors(`typing at the end of a ${what} keeps the formatting and the last space`, async () => {
  const open = () => {
    document.activeElement?.blur();
    openSoloDocument(migrateRows({ schema: 2, title: "Edges", rows: [{ id: "r1", audioText: html, visualText: "", status: "todo" }],
      comments: what === "comment" ? [{ id: "c1", rowId: "r1", field: "audioText", anchorId: "c1", quotedText: "cat", author: "Ann", body: "Why?" }] : [] }));
    render();
  };
  const bold = now => [...now.querySelectorAll("strong, b")].map(part => part.textContent).join("");
  open();
  typeAtEndOf(splitCell("r1"), selector, "s");
  let now = storedNarration();
  assert.equal(now.querySelector(selector).textContent, "cat", "the new letter is outside");
  assert.equal(bold(now), "Say cats", "and keeps the bold");
  open();
  typeAtEndOf(splitCell("r1"), selector, " ");
  now = storedNarration();
  assert.equal(now.querySelector(selector).textContent, "cat", "the space is outside");
  // why: only the old engine paints the cell without pre-wrap, where a plain last space would not show
  assert.equal(bold(now), "Say cat" + (soloFormat4Enabled() ? " " : "\u00a0"), "the last space is kept, in bold");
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
