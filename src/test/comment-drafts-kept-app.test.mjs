import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { testOnBothEditors } from "./_m4-solo.mjs";
import { splitCell } from "./_solo-format4.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptRestoredState } from "../bootstrap/startup/document-entry.ts";
import { applyMerge } from "../bootstrap/wiring/document-merge.ts";
import { getEditorName } from "../bootstrap/wiring/preferences-owner.ts";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { restoreMergeSnapshot } from "../bootstrap/wiring/session-merge.ts";
import { currentDocument, projectedSession } from "../bootstrap/wiring/session-owner.ts";
import { nativeEditorRecords } from "../bootstrap/wiring/shared-session.ts";
import { documentTransitions } from "../bootstrap/wiring/transition-owners.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { preferences } from "../bootstrap/wiring/preferences-owner.ts";
import { sharedEntry } from "../bootstrap/wiring/shared-entry.ts";
import { saveAuthorName } from "../application/comment-author.ts";
import { closeWriter, openWriter } from "../features/writer/writer.ts";
import { cloneState } from "../core/document/clone.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { openCommentComposer, openCommentsPanel, postComment, renderComments } from "../features/comments/comments.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const press = selector => document.querySelector(selector).click();
const shown = () => [...document.querySelectorAll("#comments-panel, #comment-modal, #toast-host")]
  .map(el => el.textContent + [...el.querySelectorAll("textarea")].map(box => box.value).join(" ")).join(" ");
const kept = () => [...document.querySelectorAll("#comments-list .typed-unsaved-text")].map(box => box.value);
const PICTURE = '<img src="data:image/png;base64,iVBORw0KGgo=" alt="">';

function type(box, html) {
  box.focus();
  box.innerHTML = html;
  box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "t" }));
}

const BOXES = {
  "a reply": async id => {
    press('#comments-list [data-action="toggle-reply"][data-id="' + id + '"]');
    return document.querySelector(".reply-composer .cell-editable");
  },
  "an edit of a posted comment": async () => {
    press('#comments-list [data-action="edit-comment-body"]:not([data-reply])');
    return document.querySelector(".comment-body-editor");
  },
  "a new comment": async id => {
    openCommentComposer({ id: "new" + id, rowId: "r1", field: "audioText", quotedText: "", anchorId: null });
    return document.getElementById("comment-body-editable");
  }
};

let opened = 0;
async function open(rows = [{ id: "r1", audioText: "One two three" }, { id: "r2", audioText: "Two" }]) {
  const id = "c" + ++opened;
  documentTransitions().open({ from: { document: migrateRows({ title: "Script " + id, rows,
    comments: [{ id, rowId: "r1", field: "audioText", quotedText: "", author: getEditorName(), body: "First note", replies: [] }] }) },
    reason: "comment drafts test", destination: { kind: "none" } });
  openCommentsPanel();
  await settle();
  renderComments();
  return id;
}

async function merged(change) {
  const base = cloneState(currentDocument()), theirs = cloneState(base);
  change(theirs);
  await applyMerge({ base, mine: cloneState(base), theirs, source: "stash", noAutoSave: true });
  await settle();
  renderComments();
}

const otherBeat = theirs => { theirs.rows[1].audioText = "Two, from the file"; };

async function typeIn(what, id, html = "Half a thought") {
  const box = await BOXES[what](id);
  assert.ok(box, "the box opened");
  type(box, html);
  return box;
}

const boxSelector = { "a reply": ".reply-composer .cell-editable", "an edit of a posted comment": ".comment-body-editor",
  "a new comment": "#comment-body-editable" };

const REPLACEMENTS = {
  "a changed file is merged in": () => merged(otherBeat),
  "an older version is restored": async () => {
    const version = cloneState(currentDocument());
    version.rows[1].audioText = "Two, as it was";
    adoptRestoredState(version);
    await settle();
    renderComments();
  },
  "the file is reloaded": async () => {
    const again = cloneState(currentDocument());
    again.rows[1].audioText = "Two, reloaded";
    documentTransitions().open({ from: { document: migrateRows(again) }, reason: "reload test", reload: true });
    await settle();
    renderComments();
  }
};

for (const what of Object.keys(BOXES)) {
  const run = what.startsWith("an edit") ? test : testOnBothEditors;
  for (const [when, replace] of Object.entries(REPLACEMENTS)) {
    run(`${what} being typed stays in its box when ${when}`, async () => {
      const id = await open();
      await typeIn(what, id, "Half a thought" + PICTURE);
      await replace();
      const box = document.querySelector(boxSelector[what]);
      assert.equal(box?.textContent, "Half a thought");
      assert.ok(box.querySelector("img"), "the pasted picture is still in the box");
      assert.equal(box.closest("[hidden]"), null);
    });
  }
  run(`${what} being typed never follows into another script`, async () => {
    const id = await open();
    await typeIn(what, id);
    await open();
    assert.ok(!shown().includes("Half a thought"));
    assert.equal(document.getElementById("comment-modal").hidden, true);
    postComment();
    assert.equal(currentDocument().comments.length, 1);
  });
}

for (const what of ["a reply", "an edit of a posted comment"]) {
  const run = what.startsWith("an edit") ? test : testOnBothEditors;
  run(`${what} is kept at the top of the list when the merged copy no longer has the thread`, async () => {
    const id = await open();
    await typeIn(what, id);
    await merged(theirs => { theirs.comments = []; otherBeat(theirs); });
    assert.equal(currentDocument().comments.length, 0);
    assert.deepEqual(kept(), ["Half a thought"]);
    assert.ok(shown().includes("The text is kept at the top of the comments list."));
  });
}

async function restoreVersion(change) {
  const version = cloneState(currentDocument());
  change(version);
  const ticket = historyOwner().captureSnapshot("Comment drafts test", version);
  assert.equal((await ticket.done).stored, true);
  assert.equal(await restoreMergeSnapshot(ticket.id), "restored");
  await settle();
  renderComments();
}

async function undo() {
  document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
  await settle();
  renderComments();
}

for (const what of Object.keys(BOXES)) {
  const run = what.startsWith("an edit") ? test : testOnBothEditors;
  run(`${what} being typed stays through a Version history restore and the Undo after it`, async () => {
    const id = await open();
    await typeIn(what, id);
    await restoreVersion(version => { version.rows[1].audioText = "Two, earlier"; });
    assert.equal(currentDocument().rows[1].audioText, "Two, earlier");
    assert.equal(document.querySelector(boxSelector[what])?.textContent, "Half a thought");
    await undo();
    assert.equal(document.querySelector(boxSelector[what])?.textContent, "Half a thought");
  });
}

for (const what of ["a reply", "an edit of a posted comment"]) {
  const run = what.startsWith("an edit") ? test : testOnBothEditors;
  run(`${what} is kept at the top of the list when the restored version never had the thread`, async () => {
    const id = await open();
    await typeIn(what, id);
    await restoreVersion(version => { version.comments = []; });
    assert.deepEqual(kept(), ["Half a thought"]);
    assert.ok(shown().includes("The text is kept at the top of the comments list."));
    await undo();
    assert.ok(shown().includes("Half a thought"));
  });

  test(`${what} is kept at the top of the list when a co-writer deletes the thread`, async t => {
    const id = await open();
    await share(t);
    await typeIn(what, id);
    window.__sharedTest.nativePeer.removeComment(id);
    window.__sharedTest.nativePeer.deliver();
    await settle();
    renderComments();
    assert.deepEqual(kept(), ["Half a thought"]);
  });
}

testOnBothEditors("a reply is kept in sight when the merged copy has resolved the thread", async () => {
  const id = await open();
  await typeIn("a reply", id);
  await merged(theirs => { theirs.comments[0].resolved = true; otherBeat(theirs); });
  assert.deepEqual(kept(), ["Half a thought"]);
});

async function commentOn(words) {
  assert.equal(projectedSession(), true);
  const cell = splitCell("r1"), from = cell.textContent.indexOf(words);
  cell.focus();
  setCellSelection(cell, from, from + words.length);
  const id = "picked" + opened;
  assert.equal(nativeEditorRecords().anchor(id, "r1", "audioText", from, from + words.length, currentDocument().rows[0].audioText), true);
  openCommentComposer({ id, rowId: "r1", field: "audioText", quotedText: words });
  type(document.getElementById("comment-body-editable"), "About those words");
}

const marked = () => {
  const holder = document.createElement("div");
  holder.innerHTML = currentDocument().rows[0].audioText;
  return [...holder.querySelectorAll(".cmt-anchor")].map(span => span.textContent);
};

async function share(t) {
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  t.after(() => window.__sharedTest.leave());
  await settle();
  renderComments();
}

const SWAPS = {
  "a merge": () => merged(otherBeat),
  "a merge that moves them along the beat": () => merged(theirs => { theirs.rows[0].audioText = "And now one two three"; }),
  "sharing": share,
  "sharing and leaving again": async t => {
    await share(t);
    assert.equal(window.__sharedTest.leave().ok, true);
    await settle();
    renderComments();
  }
};

for (const [name, swap] of Object.entries(SWAPS)) {
  test(`a new comment still lands on the picked words after ${name}`, async t => {
    await open();
    await commentOn("two");
    await swap(t);
    assert.equal(document.getElementById("comment-modal").hidden, false);
    assert.ok(!document.getElementById("comment-modal-quote").textContent.includes("No longer in script"));
    postComment();
    await settle();
    const posted = currentDocument().comments.at(-1);
    assert.equal(posted.body, "About those words");
    assert.equal(posted.rowId, "r1");
    assert.deepEqual(marked(), ["two"]);
  });
}

test("a new comment on a repeated word lands on the same one", async () => {
  await open([{ id: "r1", audioText: "two and two" }, { id: "r2", audioText: "Two" }]);
  const cell = splitCell("r1");
  cell.focus();
  setCellSelection(cell, 8, 11);
  assert.equal(nativeEditorRecords().anchor("second", "r1", "audioText", 8, 11, currentDocument().rows[0].audioText), true);
  openCommentComposer({ id: "second", rowId: "r1", field: "audioText", quotedText: "two" });
  type(document.getElementById("comment-body-editable"), "The second one");
  await merged(otherBeat);
  postComment();
  await settle();
  assert.match(currentDocument().rows[0].audioText, /^two and <span[^>]*>two<\/span>$/);
});

for (const [name, change] of Object.entries({
  "changed": theirs => { theirs.rows[0].audioText = "One, three"; },
  "deleted with their beat": theirs => { theirs.rows.splice(0, 1); }
})) {
  test(`a new comment whose words were ${name} says so and keeps the typed words`, async () => {
    await open();
    await commentOn("two");
    await merged(change);
    if (name === "changed") {
      assert.equal(document.getElementById("comment-modal").hidden, false);
      assert.ok(document.getElementById("comment-modal-quote").textContent.includes("No longer in script"));
    }
    postComment();
    await settle();
    renderComments();
    assert.ok(!currentDocument().comments.some(comment => comment.body === "About those words"));
    assert.deepEqual(kept(), ["About those words"]);
    assert.ok(shown().includes("The text is kept at the top of the comments list."));
  });
}

const withoutId = (title, words) => ({ title, rows: [{ id: "r1", audioText: "One" }, { id: "r2", audioText: words }],
  comments: [{ id: "noid", rowId: "r1", field: "audioText", quotedText: "", author: getEditorName(), body: "First note", replies: [] }] });

async function openRaw(raw, reload) {
  documentTransitions().open({ from: { raw }, reason: "file without an id", ...(reload ? { reload: true } : { destination: { kind: "none" } }) });
  openCommentsPanel();
  await settle();
  renderComments();
}

for (const what of Object.keys(BOXES)) {
  const run = what.startsWith("an edit") ? test : testOnBothEditors;
  run(`${what} being typed stays when a file with no id of its own is reloaded changed`, async () => {
    await openRaw(withoutId("No id " + what, "Two"));
    const before = currentDocument().docId;
    await typeIn(what, "noid");
    await openRaw(withoutId("No id " + what, "Two, changed on disk"), true);
    assert.notEqual(currentDocument().docId, before, "setup: the id moved with the file's text");
    assert.equal(document.querySelector(boxSelector[what])?.textContent, "Half a thought");
  });
  run(`${what} being typed is dropped when another file with no id is opened`, async () => {
    await openRaw(withoutId("First " + what, "Two"));
    await typeIn(what, "noid");
    await openRaw(withoutId("Second " + what, "Two"));
    assert.ok(!shown().includes("Half a thought"));
    assert.equal(document.getElementById("comment-modal").hidden, true);
  });
}

const clearToasts = () => { document.getElementById("toast-host").textContent = ""; };
const theirs = () => migrateRows({ title: "Their script", rows: [{ id: "t1", audioText: "Theirs" }] });
const joinTheirs = finish => sharedEntry().enter(undefined, undefined, undefined, ports => (doc, failed) => {
  const { backend } = openNativeEditor(ports, theirs(), failed);
  return { ...backend, unconfirmedEdits: () => false, ...(finish && { finishEntry: finish }) };
});

for (const what of ["a reply", "an edit of a posted comment"]) {
  test(`joining another script drops ${what} without calling the comment removed`, async t => {
    const id = await open();
    await typeIn(what, id);
    clearToasts();
    assert.deepEqual(await joinTheirs(), { ok: true });
    t.after(() => sharedEntry().leave());
    await settle();
    assert.ok(!shown().includes("was not saved"), shown());
    assert.ok(!shown().includes("Half a thought"));
  });

  test(`a refused join keeps ${what} in its box`, async () => {
    const id = await open();
    await typeIn(what, id);
    clearToasts();
    await joinTheirs(async () => { throw new Error("The shared script did not start."); }).catch(() => {});
    await settle();
    assert.equal(document.querySelector(boxSelector[what])?.textContent, "Half a thought");
    assert.ok(!shown().includes("was not saved"), shown());
  });
}

testOnBothEditors("opening another script does not call a half-written reply's comment removed", async () => {
  const id = await open();
  await typeIn("a reply", id);
  clearToasts();
  await open();
  assert.ok(!shown().includes("was not saved"), shown());
});

for (const what of Object.keys(BOXES)) {
  test(`${what} typed after sharing and leaving stays through a restore and a reload`, async t => {
    const id = await open();
    await share(t);
    assert.equal(window.__sharedTest.leave().ok, true);
    await settle();
    renderComments();
    await typeIn(what, id);
    await restoreVersion(version => { version.rows[1].audioText = "Two, earlier"; });
    assert.equal(document.querySelector(boxSelector[what])?.textContent, "Half a thought");
    await REPLACEMENTS["the file is reloaded"]();
    assert.equal(document.querySelector(boxSelector[what])?.textContent, "Half a thought");
  });
}

for (const [name, swap] of [["a merge", () => merged(otherBeat)], ["sharing", share]]) {
  test(`a new comment on a repeated word in the Writer lands on the same one after ${name}`, async t => {
    await open([{ id: "r1", audioText: "two and two" }, { id: "r2", audioText: "Two" }]);
    openWriter();
    t.after(() => closeWriter());
    const beat = document.querySelector('#writer-doc .wr-beat[data-id="r1"]');
    beat.focus();
    setCellSelection(beat, 8, 11);
    const id = "writer" + opened;
    assert.equal(nativeEditorRecords().anchor(id, "r1", "audioText", 8, 11, currentDocument().rows[0].audioText), true);
    openCommentComposer({ id, rowId: "r1", field: "audioText", quotedText: "two" });
    type(document.getElementById("comment-body-editable"), "The second one");
    await swap(t);
    assert.ok(!document.getElementById("comment-modal-quote").textContent.includes("No longer in script"));
    postComment();
    await settle();
    assert.match(currentDocument().rows[0].audioText, /^two and <span[^>]*>two<\/span>$/);
  });
}

test("an edit of your own comment stays in sight after you change your name and merge", async () => {
  const id = await open();
  await typeIn("an edit of a posted comment", id);
  const before = preferences().commentAuthor();
  saveAuthorName(preferences(), "Someone else");
  try {
    await merged(otherBeat);
    assert.deepEqual(kept(), ["Half a thought"]);
  } finally { preferences().rememberCommentAuthor(before); }
});
