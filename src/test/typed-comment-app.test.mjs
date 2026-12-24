import assert from "node:assert/strict";
import { after } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { render } from "../features/rows/render.ts";
import { openCommentComposer, renderComments, setCommentAssignee } from "../features/comments/comments.ts";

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
