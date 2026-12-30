import "../../../src/test/_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { syncAnchorResolvedClasses } from "../../../src/features/common/comment-anchors.ts";

const AREAS = ["rows", "writer-doc", "prompter-content"];

function states(comments: { id: string; anchorId?: string | null; resolved: boolean }[], marks: string[]) {
  const spans = marks.map((id) => '<span class="cmt-anchor" data-cmt="' + id + '">x</span>').join("");
  document.body.innerHTML = AREAS.map((area) => '<div id="' + area + '">' + spans + "</div>").join("");
  syncAnchorResolvedClasses({ comments } as unknown as Parameters<typeof syncAnchorResolvedClasses>[0], document);
  const drawn = AREAS.map((area) => Array.from(document.querySelectorAll("#" + area + " .cmt-anchor"),
    (el) => el.classList.contains("resolved") ? "resolved" : el.classList.contains("stray") ? "stray" : "open"));
  assert.deepEqual(drawn[1], drawn[0]);
  assert.deepEqual(drawn[2], drawn[0]);
  document.body.innerHTML = "";
  return drawn[0];
}

test("comment anchors: a mark under a comment's own anchor id follows that comment's state", () => {
  assert.deepEqual(states([
    { id: "c1", anchorId: "a1", resolved: true },
    { id: "c2", anchorId: "a2", resolved: false }
  ], ["a1", "a2", "c1", "c2", "gone"]), ["resolved", "open", "resolved", "open", "stray"]);
});

test("comment anchors: a mark shared by several comments stays open while one of them is", () => {
  const open = { id: "c1", anchorId: "a1", resolved: false }, done = { id: "c2", anchorId: "a1", resolved: true };
  assert.deepEqual(states([open, done], ["a1"]), ["open"]);
  assert.deepEqual(states([done, open], ["a1"]), ["open"]);
  assert.deepEqual(states([{ ...open, resolved: true }, done], ["a1"]), ["resolved"]);
});
