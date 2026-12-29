import { deriveDocumentNumbering } from "../../core/document/numbering.ts";
import "../../test/_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import type { CommentStatePorts } from "./ports.ts";
import { startComments, captureCommentComposer, openCommentComposer, postComment, postReply, toggleReplyComposer, renderComments, armDeleteComment, closeCommentComposer } from "./comments.ts";
import { noFreeze } from "../../core/document/freeze.ts";
import { migrateRows } from "../../core/migrate.ts";
import { createProductionReaders } from "../../core/production/readers.ts";
import { fakeMigration } from "../../../tests/core/migrate-ports.ts";

test("tagging help listeners stop on disposal and install once on remount", () => {
  const fake = fixture();
  const card = document.createElement("div");
  card.id = "tagging-help";
  const dismiss = document.createElement("button");
  dismiss.id = "tagging-help-dismiss";
  card.append(dismiss);
  document.body.append(card);
  const owner = startComments(fake.ports);
  dismiss.click();
  assert.equal(card.hidden, true);
  owner.dispose();
  card.hidden = false;
  dismiss.click();
  assert.equal(card.hidden, false);
  const next = startComments(fake.ports);
  dismiss.click();
  assert.equal(card.hidden, true);
  next.dispose();
});

test("Comments disposes its preference subscription", () => {
  const fake = fixture();
  let active = 0;
  const owner = startComments({ ...fake.ports, changes: { onChange: () => { active++; return () => { active--; }; } } });
  assert.equal(active, 1);
  owner.dispose();
  owner.dispose();
  assert.equal(active, 0);
});

function fixture() {
  document.body.innerHTML = '<div id="comment-modal" hidden><div id="comment-modal-quote"></div><input id="comment-name"><div id="comment-body-editable"></div></div><div id="comments-panel" hidden></div>';
  const calls: string[] = [];
  const clock = { nowIso: () => "2026-10-23T12:00:00.000Z" };
  const ports: CommentStatePorts = {
    sort: { current: () => "position", choose: (value) => value === "recent" ? "recent" : "position" },
    document: { numbering: () => deriveDocumentNumbering({ rows: [] }), current: () => null, read: (select) => select(null) },
    edits: { edit: () => { calls.push("edit"); return true; },
      stamps: { clock, editor: { name: () => "Ada" } } },
    notices: { show: () => { calls.push("notice"); return { isConnected: false, dismiss: () => {}, removeEventListener: () => {} }; } },
    preferences: {
      clock: () => "24", commentAuthor: () => "Ada", rememberCommentAuthor: () => {},
      commentsSort: () => "position", setCommentsSort: () => {},
      commentFilter: () => ({ mode: "open", assignee: "" }), setCommentFilter: () => {},
      taggingHelpShown: () => {}, taggingHelpDismissed: () => {}
    },
    changes: { onChange: () => () => {} },
    sidePanels: { open: () => {}, close: () => {} },
    text: {
      inertBody: (html) => { const body = document.createElement("div"); body.innerHTML = String(html); return body; },
      sanitizeHtml: (html) => String(html),
      productionReaders: createProductionReaders(() => [], noFreeze)
    },
    ids: { id: (prefix) => prefix + "_new" },
    clock,
    saves: { dueNow: () => { calls.push("dueNow"); } },
    selection: { dropLink: () => {}, heldLink: () => null, holdLink: () => {} },
    deletion: { armedId: () => null, arm: () => {}, disarm: () => {} },
    ownership: {
      capture: () => ({ epoch: 1, docId: "d1", destination: null, destinationGeneration: 1, generation: 1 }),
      stillOwns: () => true
    },
    history: { keep: () => {} },
    personColors: { personColor: () => "#000000" },
    shots: { reveal: () => {} },
    pictures: { imgHtml: () => "" },
    clearDraftUndo: () => {},
    anchors: { words: () => null, put: () => false },
  };
  return { ports, calls };
}

for (const size of [100, 200, 400]) test("one repaint shares assignee choices across " + size + " threads", t => {
  const { ports } = fixture();
  let authors = 0, replies = 0;
  const comments = Array.from({ length: size }, (_, i) => ({
    id: "C" + i, rowId: "r1", field: "audioText", body: "First",
    get author() { authors++; return "Ann"; },
    replies: [{ id: "R" + i, body: "Reply", get author() { replies++; return "Bob"; } }]
  }));
  const doc = { ...migrateRows({}, fakeMigration().ports), comments };
  const panel = document.getElementById("comments-panel") as HTMLElement;
  panel.hidden = false;
  panel.innerHTML = '<select id="comments-assignee-filter"></select><div id="comments-list"></div>';
  const owner = startComments({ ...ports, document: { ...ports.document, current: () => doc, read: select => select(doc) } });
  t.after(() => owner.dispose());
  renderComments();
  const menus = panel.querySelectorAll<HTMLSelectElement>(".comment-assignee-select");
  assert.equal(menus.length, size);
  assert.ok(authors <= size * 3, authors + " thread author reads");
  assert.ok(replies <= size * 3, replies + " reply author reads");
  assert.deepEqual(Array.from(menus.item(0).options, option => option.value), ["", "Ann", "Bob"]);
});

test("assignee counts use the current mode while choices include assignments in other modes", t => {
  const { ports } = fixture();
  const thread = { rowId: "r1", field: "audioText", author: "Ada", body: "Note", replies: [] };
  const doc = { ...migrateRows({}, fakeMigration().ports), comments: [
    { ...thread, id: "C1", assignee: "ADA" },
    { ...thread, id: "C2", assignee: "Ada" },
    { ...thread, id: "C3", assignee: "A & B", resolved: true },
    { ...thread, id: "C4" }
  ] };
  const panel = document.getElementById("comments-panel") as HTMLElement;
  panel.hidden = false;
  panel.innerHTML = '<select id="comments-assignee-filter"></select><div id="comments-list"></div>';
  const owner = startComments({ ...ports, document: { ...ports.document, current: () => doc, read: select => select(doc) } });
  t.after(() => owner.dispose());
  renderComments();
  const filter = panel.querySelector<HTMLSelectElement>("#comments-assignee-filter");
  assert.ok(filter);
  assert.deepEqual(Array.from(filter.options, option => option.text), [
    "Everyone (3)", "Assigned to me (2)", "Unassigned (1)", "A & B (0)", "Ada (2)"
  ]);
  assert.equal(panel.querySelector<HTMLSelectElement>(".comment-assignee-select")?.value, "Ada");
});

test("posting requests an immediate save", () => {
  const fake = fixture();
  const owner = startComments(fake.ports);
  try {
    openCommentComposer({ id: "c_new", rowId: "r1", field: "audioText", quotedText: "Words" });
    const body = document.getElementById("comment-body-editable");
    assert.ok(body);
    body.innerHTML = "A comment";
    postComment();
    assert.deepEqual(fake.calls, ["edit", "dueNow"]);
    assert.equal(document.getElementById("comment-modal")?.hidden, true);
    assert.equal(body.innerHTML, "");
  } finally {
    owner.dispose();
  }
});

test("standalone reply removes composer state before synchronous repaint and sends immediately after the edit, as on main", () => {
  const fake = fixture();
  const doc = { ...migrateRows({}, fakeMigration().ports), comments: [{ id: "C1", rowId: "r1", field: "audioText", anchorId: "C1", author: "Ann", body: "First", replies: [] }] };
  const panel = document.getElementById("comments-panel") as HTMLElement;
  panel.hidden = false;
  panel.innerHTML = '<div id="comments-list"></div>';
  const calls: unknown[] = [];
  const owner = startComments({ ...fake.ports,
    document: { ...fake.ports.document, current: () => doc },
    edits: { ...fake.ports.edits, edit: () => {
      renderComments();
      calls.push(["edit repaint", document.querySelector(".reply-composer") !== null]);
      return true;
    } },
    saves: { dueNow: () => { calls.push(["send", document.querySelector(".reply-composer") !== null]); } }
  });
  try {
    toggleReplyComposer("C1");
    const body = document.querySelector(".reply-composer .cell-editable") as HTMLElement;
    body.innerHTML = "Reply";
    postReply("C1");
    assert.deepEqual(calls, [["edit repaint", false], ["send", false]]);
  } finally { owner.dispose(); }
});

test("standalone comment cancellation hides the modal before editing the anchor and clears its draft afterward", () => {
  const fake = fixture();
  const calls: unknown[] = [];
  const owner = startComments({ ...fake.ports, edits: { ...fake.ports.edits, edit: () => {
    calls.push(["edit", document.getElementById("comment-modal")?.hidden, document.getElementById("comment-body-editable")?.textContent]);
    return true;
  } } });
  try {
    openCommentComposer({ id: "C1", rowId: "r1", field: "audioText", quotedText: "Words" });
    const body = document.getElementById("comment-body-editable");
    assert.ok(body);
    body.textContent = "Draft";
    closeCommentComposer(true);
    assert.deepEqual(calls, [["edit", true, "Draft"]]);
    assert.equal(body.textContent, "");
  } finally { owner.dispose(); }
});

test("standalone deletion removes reply state before synchronous repaint, as on main", () => {
  const fake = fixture();
  const doc = { ...migrateRows({}, fakeMigration().ports), comments: [{ id: "C1", rowId: "r1", field: "audioText", anchorId: "C1", author: "Ann", body: "First", replies: [] }] };
  const panel = document.getElementById("comments-panel") as HTMLElement;
  panel.hidden = false; panel.innerHTML = '<div id="comments-list"></div>';
  const calls: unknown[] = [];
  const owner = startComments({ ...fake.ports,
    document: { ...fake.ports.document, current: () => doc },
    deletion: { ...fake.ports.deletion, armedId: () => "C1" },
    edits: { ...fake.ports.edits, edit: () => { renderComments(); calls.push(document.querySelector(".reply-composer") !== null); return true; } }
  });
  try {
    toggleReplyComposer("C1");
    armDeleteComment(document.createElement("button"), "C1");
    assert.deepEqual(calls, [false]);
  } finally { owner.dispose(); }
});

test("disposing cancels composer focus, then remounts once", async () => {
  const fake = fixture();
  const owner = startComments(fake.ports);
  openCommentComposer({ id: "c_new", rowId: "r1", field: "audioText", quotedText: "Words" });
  const resolveComposer = captureCommentComposer();
  owner.dispose();
  owner.dispose();
  assert.equal(resolveComposer(), null);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(document.getElementById("comment-modal")?.hidden, true);
  assert.notEqual(document.activeElement?.id, "comment-body-editable");
  const next = startComments(fake.ports);
  next.dispose();
});
