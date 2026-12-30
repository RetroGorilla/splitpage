import assert from "node:assert/strict";
import test from "node:test";
import { click, hook, need, nextTurn, open, script, SHARED } from "./_open-boxes.mjs";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { replay } from "./_m4-solo.mjs";

const CELL = '#rows .cell-editable[data-id="r1"][data-field="audioText"]';

test("words a co-writer cut and pasted lose their highlight when the comment on them is undone, and get it back with Redo", async t => {
  const source = script("Moved words");
  source.rows[0].audioText = "gulls";
  source.rows[1].audioText = "Then ";
  await open(t, SHARED, source);
  need(CELL).focus();
  window.getSelection().selectAllChildren(need(CELL));
  need(CELL).parentElement.querySelector('button[data-cmd="comment"]').click();
  need("#comment-body-editable").textContent = "Which ones?";
  need("#comment-body-editable").dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText" }));
  click("#comment-post");
  await nextTurn();
  const highlight = currentDocument().rows[0].audioText;
  assert.match(highlight, /class="cmt-anchor"[^>]*>gulls<\/span>/);
  assert.equal(hook.nativePeer.replaceHtml({ beat: "r1", cell: "narration" }, 0, 5, "").kind, "written");
  assert.equal(hook.nativePeer.replaceHtml({ beat: "r2", cell: "narration" }, 5, 5, highlight).kind, "written");
  await nextTurn();
  const shows = (comments, classes) => {
    const { app, peer } = hook.read();
    assert.deepEqual(app, peer);
    assert.equal(app.comments.length, comments);
    assert.equal(app.rows[1].audioText, "Then " + highlight);
    assert.deepEqual([...document.querySelectorAll('#rows .row[data-id="r2"] .cmt-anchor, #writer-doc .wr-beat[data-id="r2"] .cmt-anchor')]
      .map(el => [el.textContent, el.className]), Array(writerControls().writerFlowControl() ? 2 : 1).fill(["gulls", classes]));
  };
  for (const write of [false, true]) {
    if (write) writerControls().openWriter();
    await nextTurn();
    shows(1, "cmt-anchor");
    replay();
    await nextTurn();
    shows(0, "cmt-anchor stray");
    hook.nativePeer.type("r2", 0, "And ");
    hook.nativePeer.delete("r2", 0, 4);
    await nextTurn();
    shows(0, "cmt-anchor stray");
    replay("redo");
    await nextTurn();
    shows(1, "cmt-anchor");
  }
  writerControls().closeWriter();
});
