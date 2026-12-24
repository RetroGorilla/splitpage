import { after } from "node:test";
import assert from "node:assert/strict";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { splitCell } from "./_solo-format4.mjs";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { archiveBeatCommand, deleteBeatCommand, moveBeatCommand } from "../application/commands/rows.ts";
import { moveSceneCommand, removeSceneCommand } from "../application/commands/scenes.ts";

window.Element.prototype.scrollIntoView = function () {};
await bootApp();
after(closeApp);

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { currentDocument, liveSession } = await import("../bootstrap/wiring/session-owner.ts");
const { jumpToAnchor, openCommentsPanel, renderComments } = await import("../features/comments/comments.ts");
const { openWriter, closeWriter } = await import("../features/writer/writer.ts");
const { render } = await import("../features/rows/render.ts");

const rows = (...ids) => ids.map(id => ({ id, audioText: id, visualText: "", status: "todo" }));
const ids = () => currentDocument().rows.map(row => row.id);
const run = command => assert.equal(liveSession().run(command).kind, "applied");
const quote = () => document.querySelector("#comments-list .comment-quote-words")?.textContent;
const badge = () => document.querySelector("#comments-list .comment-state-tag")?.textContent;
const location = () => document.querySelector("#comments-list .comment-loc")?.textContent;

function openScenes() {
  openSoloDocument(migrateRows({ title: "Locations", rows: rows("opening", "first", "middle", "last", "yard"), sections: [
    { id: "hall", name: "Hall", firstSceneId: "first" }, { id: "yard-scene", name: "Yard", firstSceneId: "yard" }
  ] }));
}

for (const beat of ["first", "middle", "last"]) {
  testOnBothEditors("restoring Hall's " + beat + " beat after moving the scene", () => {
    openScenes();
    run(archiveBeatCommand(beat));
    run(moveSceneCommand("hall", "yard-scene", true));
    run(archiveBeatCommand(beat, true));
    assert.deepEqual(ids(), ["opening", "yard", "first", "middle", "last"]);
    assert.equal(currentDocument().sections.find(scene => scene.id === "hall")?.firstSceneId, "first");
  });
}

testOnBothEditors("restoring a beat after removing its scene uses the old position", () => {
  openScenes();
  run(archiveBeatCommand("first"));
  run(removeSceneCommand("hall"));
  run(archiveBeatCommand("first", true));
  assert.deepEqual(ids(), ["opening", "first", "middle", "last", "yard"]);
  assert.deepEqual(currentDocument().sections.map(scene => scene.id), ["yard-scene"]);
});

function openComment(words = "Red green blue", before = "") {
  const beats = rows("commented", "other", "end");
  beats[0].audioText = before + '<span class="cmt-anchor" data-cmt="c_comment">' + words + '</span>';
  openSoloDocument(migrateRows({ schema: 2, title: "Reviewed script", paragraphsDecided: true, rows: beats, comments: [{
    id: "c_comment", anchorId: "c_comment", rowId: "commented", field: "audioText", kind: "anchor",
    quotedText: "Red green blue", author: "Ada", body: "Note", replies: []
  }] }));
  render();
  openCommentsPanel();
  assert.equal(quote(), "Red green blue");
  assert.equal(badge(), undefined);
}

function splitAt(offset) {
  const cell = splitCell("commented");
  cell.focus();
  setCellSelection(cell, offset, offset);
  cell.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true, cancelable: true }));
  assert.equal(ids().length, 4);
  renderComments();
  return ids()[1];
}

function joinBack(id) {
  openWriter();
  try {
    const writer = document.getElementById("writer-doc");
    const beat = writer.querySelector('[data-id="' + id + '"]');
    writer.focus();
    setCellSelection(beat, 0, 0);
    writer.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Backspace", altKey: true, bubbles: true, cancelable: true }));
  } finally {
    closeWriter();
  }
  assert.deepEqual(ids(), ["commented", "other", "end"]);
  renderComments();
}

testOnBothEditors("the comment card quotes both parts of a split and a subsequent join", () => {
  openComment();
  const second = splitAt(4);
  assert.equal(quote(), "Red green blue");
  assert.equal(badge(), undefined);
  joinBack(second);
  assert.equal(quote(), "Red green blue");
  assert.equal(badge(), undefined);
});

testOnBothEditors("a split inside a formatted word keeps the quote, and moving a part changes its reading order", () => {
  openComment("Red <strong>green</strong> blue");
  const second = splitAt(6);
  assert.equal(quote(), "Red green blue");
  assert.equal(badge(), undefined);
  run(moveBeatCommand(second, "other", true));
  renderComments();
  assert.equal(quote(), "Red green blue");
  assert.equal(badge(), undefined);
  run(moveBeatCommand(second, "commented", false));
  renderComments();
  assert.equal(quote(), "een blueRed gr");
  assert.equal(badge(), "Changed");
});

testOnBothEditors("moving a marked piece into a different existing beat keeps the whole quote", () => {
  openComment();
  const second = splitAt(4);
  run(moveBeatCommand(second, "other", true));
  joinBack(second);
  const beats = currentDocument().rows;
  assert.match(beats.find(row => row.id === "other").audioText, /data-cmt="c_comment">green blue/);
  assert.equal(quote(), "Red green blue");
  assert.equal(badge(), undefined);
});

testOnBothEditors("a comment shows when its beat is archived, restored or deleted", () => {
  openComment();
  run(archiveBeatCommand("commented"));
  renderComments();
  assert.equal(location(), "Archived beat · Audio");
  assert.equal(quote(), "Red green blue");
  assert.equal(badge(), undefined);
  assert.equal(document.querySelector("#comments-list .jump-link"), null);
  run(archiveBeatCommand("commented", true));
  renderComments();
  assert.ok(document.querySelector("#comments-list .jump-link"));
  assert.equal(quote(), "Red green blue");
  run(deleteBeatCommand("commented"));
  renderComments();
  assert.equal(location(), "Deleted beat · Audio");
  assert.equal(badge(), "No longer in script");
});

function jumpedTo() {
  for (const flashed of document.querySelectorAll(".cmt-anchor.flash")) flashed.classList.remove("flash");
  assert.ok(document.querySelector("#comments-list .jump-link"), "the card offers the jump");
  jumpToAnchor("c_comment");
  return document.querySelector("#rows .cmt-anchor.flash")?.closest(".row").dataset.id;
}

for (const moved of [false, true]) {
  testOnBothEditors("a comment whose words were split off" + (moved ? " and moved" : "") + " follows that beat into the archive and back", () => {
    openComment("Red green blue", "Intro ");
    const second = splitAt(6);
    if (moved) run(moveBeatCommand(second, "other", true));
    run(archiveBeatCommand(second));
    renderComments();
    assert.equal(location(), "Archived beat · Audio");
    assert.equal(quote(), "Red green blue");
    assert.equal(badge(), undefined);
    assert.equal(document.querySelector("#comments-list .jump-link"), null);
    run(archiveBeatCommand(second, true));
    renderComments();
    assert.match(location(), moved ? /^Beat \D*3 · Audio$/ : /^Beat \D*2 · Audio$/);
    assert.equal(jumpedTo(), second);
  });
}

for (const part of ["first", "second"]) {
  testOnBothEditors("archiving the " + part + " part of a split comment leaves the jump on the other", () => {
    openComment();
    const second = splitAt(4);
    run(archiveBeatCommand(part === "first" ? "commented" : second));
    renderComments();
    assert.match(location(), /^Beat \D*1 · Audio$/);
    assert.equal(jumpedTo(), part === "first" ? second : "commented");
  });
}
