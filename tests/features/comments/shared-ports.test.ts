import "../../../src/test/_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { deriveDocumentNumbering } from "../../../src/core/document/numbering.ts";
import type { CommentStatePorts } from "../../../src/features/comments/ports.ts";
import type { Command } from "../../../src/application/session/document-session.ts";
import { createSessionCapabilities } from "../../../src/application/session/capabilities.ts";
import type { ValidatedDocument } from "../../../src/core/document/validated.ts";
import { armDeleteComment, closeCommentComposer, openCommentComposer, postComment, postReply, restoreConflictValue, setCommentAssignee, startComments,
  toggleResolve } from "../../../src/features/comments/comments.ts";
import { noFreeze } from "../../../src/core/document/freeze.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { createProductionReaders } from "../../../src/core/production/readers.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";

const AT = "2026-11-13T10:00:00.000Z";
const SOURCE: Record<string, unknown> = {
  rows: [{ id: "R1", audioText: 'a<span class="cmt-anchor" data-cmt="C1">bc</span>d', visualText: "" }],
  comments: [{ id: "C1", rowId: "R1", field: "audioText", anchorId: "C1", quotedText: "bc", author: "Ann", body: "note", resolved: false, resolvedBy: null,
    resolvedAt: null, assignee: "", createdAt: AT, updatedAt: AT, kind: "anchor", replies: [] },
  { id: "C2", rowId: "R1", field: "audioText", anchorId: null, quotedText: "", author: "Ann", body: "<b>mine</b>", resolved: false, createdAt: AT,
    updatedAt: AT, kind: "conflict", conflictField: "Audio", emptyValue: false, replies: [] },
  { id: "C3", rowId: null, field: "title", anchorId: null, quotedText: "", author: "Ann", body: "Mine", resolved: false, createdAt: AT,
    updatedAt: AT, kind: "conflict", conflictField: "Title", emptyValue: false, titleValue: "Mine", replies: [] }]
};
const DOC: ValidatedDocument = { ...migrateRows({}, fakeMigration().ports), ...SOURCE };

function fixture() {
  document.body.innerHTML = '<div id="comment-modal" hidden><div id="comment-modal-quote"></div><input id="comment-name"><div id="comment-body-editable"></div></div>'
    + '<div id="comments-panel" hidden></div>';
  const commands: Command[] = [];
  const clock = { nowIso: () => AT };
  const ports: CommentStatePorts = {
    sort: { current: () => "position", choose: () => "position" },
    document: { numbering: () => deriveDocumentNumbering({ rows: [] }), current: () => DOC, read: (select) => select(DOC) },
    edits: { edit: (command) => { commands.push(command); return true; },
      stamps: { clock, editor: { name: () => "Ada" } } },
    notices: { show: () => ({ isConnected: false, dismiss: () => {}, removeEventListener: () => {} }) },
    preferences: {
      clock: () => "24", commentAuthor: () => "Ada", rememberCommentAuthor: () => {}, commentsSort: () => "position", setCommentsSort: () => {},
      commentFilter: () => ({ mode: "open", assignee: "" }), setCommentFilter: () => {}, taggingHelpShown: () => {}, taggingHelpDismissed: () => {}
    },
    changes: { onChange: () => () => {} },
    sidePanels: { open: () => {}, close: () => {} },
    text: { inertBody: (html) => { const body = document.createElement("div"); body.innerHTML = String(html); return body; }, sanitizeHtml: (html) => String(html), productionReaders: createProductionReaders(() => [], noFreeze) },
    ids: { id: (prefix) => prefix + "_new" },
    clock,
    saves: { dueNow: () => {} },
    selection: { dropLink: () => {}, heldLink: () => null, holdLink: () => {} },
    deletion: { armedId: () => "C1", arm: () => {}, disarm: () => {} },
    ownership: { capture: () => ({ epoch: 1, docId: "d1", destination: null, destinationGeneration: 1, generation: 1 }), stillOwns: () => true },
    history: { keep: () => {} },
    personColors: { personColor: () => "#000000" },
    shots: { reveal: () => {} },
    pictures: { imgHtml: () => "" },
    clearDraftUndo: () => {},
    anchors: { words: () => null, put: () => false },
  };
  return { ports, commands };
}

function planned(commands: readonly Command[]) {
  const capabilities = createSessionCapabilities("standalone", { edit: () => ({ allowed: true }), comment: () => ({ allowed: true }) });
  return commands.map(command => {
    const plan = command.plan(structuredClone(DOC), capabilities);
    assert.ok(plan && !("refused" in plan));
    return command.name;
  });
}

function drive() {
  toggleResolve("C1");
  setCommentAssignee("C1", "Bob");
  armDeleteComment(document.createElement("button"), "C1");
  openCommentComposer({ id: "C1", rowId: "R1", field: "audioText", quotedText: "bc" });
  closeCommentComposer(true);
}

test("D26: standalone comment controls plan resolve, assignment, removal and unwrap", () => {
  const fake = fixture();
  const owner = startComments(fake.ports);
  try {
    drive();
    assert.deepEqual(planned(fake.commands), ["toggle-resolve-comment", "set-comment-assignee", "delete-comment", "unwrap-comment-anchor"]);
  } finally { owner.dispose(); }
});

test("the native comment owner receives each edit without calling a standalone command", () => {
  const fake = fixture(), calls: unknown[] = [];
  const changed = { changed: true, held: false };
  const owner = startComments({ ...fake.ports, nativeComments: () => ({
    author: "Ada",
    owns: author => author === "Ada",
    add: comment => { calls.push(["add", comment.body]); return changed; },
    cancel: id => { calls.push(["cancel", id]); },
    reply: (id, reply) => { calls.push(["reply", id, reply.body]); return changed; },
    body: () => { assert.fail("unexpected body edit"); },
    resolve: (id, resolved) => { calls.push(["resolve", id, resolved]); return changed; },
    assign: (id, name) => { calls.push(["assign", id, name]); return changed; },
    restore: (id, value, done) => { calls.push(["restore", id, value, done]); return changed; },
    remove: id => { calls.push(["remove", id]); return changed; }
  }) });
  try {
    restoreConflictValue("C2");
    restoreConflictValue("C3");
    assert.deepEqual(calls.splice(0), [
      ["restore", "C2", { kind: "text", html: "<b>mine</b>" }, "Restored your version of Audio"],
      ["restore", "C3", { kind: "title", title: "Mine" }, "Restored your version of the title"]
    ]);
    toggleResolve("C1");
    setCommentAssignee("C1", "Bob");
    armDeleteComment(document.createElement("button"), "C1");
    openCommentComposer({ id: "C1", rowId: "R1", field: "audioText", quotedText: "bc" });
    closeCommentComposer(true);
    openCommentComposer({ id: "C1", rowId: "R1", field: "audioText", quotedText: "bc" });
    const body = document.getElementById("comment-body-editable");
    assert.ok(body);
    body.textContent = "New note";
    postComment();
    const panel = document.getElementById("comments-panel");
    assert.ok(panel);
    panel.innerHTML = '<div class="reply-composer" data-for="C1"><input class="reply-name-input" value="Ada"><div class="cell-editable">First</div></div>';
    postReply("C1");
    assert.deepEqual(calls, [["resolve", "C1", true], ["assign", "C1", "Bob"], ["remove", "C1"], ["cancel", "C1"], ["add", "New note"], ["reply", "C1", "First"]]);
    assert.deepEqual(fake.commands, []);
  } finally { owner.dispose(); }
});
