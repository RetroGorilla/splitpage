import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { convertedScript, edit } from "./helpers.ts";
import {
  createNativeComment as createComment, removeNativeComment, reopenNativeComment, resolveNativeComment
} from "../../../../src/adapters/collab/native/comment-commands.ts";
import {
  AT, AUTHOR, BODY_PORTS, COMMENT, REPLY, RESOLUTION, checkRecordStep, commentInput, createNativeComment, createNativeReply, expectedMint, recordCopies, recordRead, recordSnapshot, replyId, replyInput, setNativeCommentBody, threadSteps, unchangedRecord, recordScript
} from "./record-harness.ts";
import type { RecordStep, RecordTestRead } from "./record-harness.ts";
import { anchorNativeText } from "../../../../src/adapters/collab/native/text-commands.ts";

const WRITTEN = { kind: "written" };

test("a comment range must name the same beat and cell as the comment", () => {
  const script = recordScript(7);
  try {
    const anchored = anchorNativeText(script, { beat: "A", cell: "narration" }, 0, 3);
    assert.equal(anchored.kind, "anchored");
    for (const target of [{ rowId: "B", field: "audioText" }, { rowId: "A", field: "visualText" }] as const) {
      const input = { ...commentInput("fresh"), ...target, range: anchored.range };
      unchangedRecord(script, () => createNativeComment(script, input), "anchor");
    }
  } finally { script.doc.destroy(); }
});

test("every thread command changes precisely its stored keys and its projection on writer and receiver", () => {
  const { scripts: [writer, receiver], net } = recordCopies();
  assert.ok(writer && receiver);
  const events: unknown[] = [];
  writer.doc.on("update", (_update: Uint8Array, origin: unknown) => { events.push(origin); });
  const steps: RecordStep[] = [
    ...threadSteps("new-thread", "000012V", "A &amp; B &lt; C\n<strong>bold</strong>")
  ];
  for (const step of steps) {
    const expectedStored = recordSnapshot(receiver), expectedRead: RecordTestRead = structuredClone(recordRead(receiver));
    step.expect(expectedStored, expectedRead, writer);
    events.length = 0;
    checkRecordStep(writer, step);
    assert.deepEqual(events, [writer.origin], step.name);
    net.settle("twice");
    assert.deepEqual(recordSnapshot(receiver), expectedStored, step.name);
    assert.deepEqual(recordRead(receiver), expectedRead, step.name);
    const document = structuredClone(expectedRead.document);
    const reimported = convertedScript(migrateRows(structuredClone(document)), 20);
    try {
      for (const row of document.rows) {
        if (!Object.hasOwn(row, "status")) row.status = "todo";
      }
      assert.deepEqual(reimported.reader.document(), document, step.name + ": file round trip");
    } finally { reimported.doc.destroy(); }
  }
  for (const script of [writer, receiver]) script.doc.destroy();
});

test("equal bodies and repeated resolutions emit no update", () => {
  const script = recordScript(5);
  unchangedRecord(script, () => setNativeCommentBody(script, COMMENT, AUTHOR, "original"));
  unchangedRecord(script, () => setNativeCommentBody(script, REPLY, AUTHOR, "reply"));
  unchangedRecord(script, () => reopenNativeComment(script, COMMENT));
  unchangedRecord(script, () => reopenNativeComment(script, REPLY));
  assert.deepEqual(resolveNativeComment(script, COMMENT, RESOLUTION), WRITTEN);
  unchangedRecord(script, () => resolveNativeComment(script, COMMENT, { ...RESOLUTION, by: "Carol" }));
  const document = script.reader.document();
  assert.ok(Object.isFrozen(document.comments) && Object.isFrozen(document.comments[0]?.replies?.[0]));
  script.doc.destroy();
});

test("body edits require the stored author and thread mutations refuse invalid or removed targets", () => {
  const script = recordScript(5);
  for (const target of [COMMENT, REPLY]) {
    unchangedRecord(script, () => setNativeCommentBody(script, target, "Bob", "foreign"), "author");
    unchangedRecord(script, () => setNativeCommentBody(script, target, AUTHOR, "\ud800"), "value");
    unchangedRecord(script, () => resolveNativeComment(script, target, { ...RESOLUTION, at: "invalid" }), "value");
  }
  unchangedRecord(script, () => createNativeComment(script, { ...commentInput("bad"), rowId: "gone" }), "missing");
  unchangedRecord(script, () => createNativeReply(script, "thread", { ...replyInput("bad"), createdAt: "invalid" }), "value");
  assert.deepEqual(resolveNativeComment(script, COMMENT, RESOLUTION), WRITTEN);
  assert.deepEqual(removeNativeComment(script, COMMENT), WRITTEN);
  unchangedRecord(script, () => createNativeReply(script, "thread", replyInput("late")), "missing");
  for (const target of [COMMENT, REPLY]) {
    unchangedRecord(script, () => setNativeCommentBody(script, target, AUTHOR, "late"), "missing");
    unchangedRecord(script, () => reopenNativeComment(script, target), "missing");
    unchangedRecord(script, () => removeNativeComment(script, target), "missing");
  }
  script.doc.destroy();
});

test("caller objects are read once, in order", () => {
  const script = recordScript(5);
  const reads: string[] = [], read = <T>(key: string, value: T): T => { reads.push(key); return value; };
  const reply = {
    get author() { return read("author", AUTHOR); },
    get body() { return read("body", "body"); }, get createdAt() { return read("createdAt", AT); }
  };
  const created = expectedMint(script, "rp");
  assert.deepEqual(createNativeReply(script, "thread", reply), { ...WRITTEN, created });
  assert.deepEqual(reads.splice(0), ["author", "body", "createdAt"]);
  const target = {
    get comment() { return read("comment", "thread"); },
    get reply() { return read("reply", created); }
  };
  assert.deepEqual(resolveNativeComment(script, target, {
    get by() { return read("by", "Bob"); }, get at() { return read("at", AT); }
  }), WRITTEN);
  assert.deepEqual(reads, ["comment", "reply", "by", "at"]);
  script.doc.destroy();
});

test("throwing accessors refuse and reentrant accessors run before the command's checks", () => {
  const script = recordScript(5);
  const fail = (): never => { throw new Error("accessor"); };
  unchangedRecord(script, () => createNativeComment(script, { ...commentInput("throw"), get quotedText() { return fail(); } }), "value");
  unchangedRecord(script, () => setNativeCommentBody(script, { get comment() { return fail(); } }, AUTHOR, "text"), "value");
  assert.deepEqual(setNativeCommentBody(script, {
    get comment() {
      assert.deepEqual(resolveNativeComment(script, COMMENT, RESOLUTION), WRITTEN);
      return COMMENT.comment;
    }
  }, AUTHOR, "after inner"), WRITTEN);
  assert.equal(script.reader.document().comments[0]?.resolved, true);
  assert.equal(script.reader.document().comments[0]?.body, "after inner");
  script.doc.destroy();
});

test("busy and closed, including closure by a later accessor or beforeTransaction, refuse unwritten", () => {
  const { scripts: [first, second, third] } = recordCopies([5, 6, 7]);
  assert.ok(first && second && third);
  first.doc.transact(() => {
    unchangedRecord(first, () => setNativeCommentBody(first, COMMENT, AUTHOR, "busy"), "busy");
    unchangedRecord(first, () => createNativeReply(first, "thread", replyInput("busy")), "busy");
  });
  unchangedRecord(first, () => setNativeCommentBody(first, { get comment() { first.close(); return COMMENT.comment; } }, AUTHOR, "late"), "closed");
  unchangedRecord(first, () => removeNativeComment(first, COMMENT), "closed");
  unchangedRecord(second, () => createNativeComment(second, {
    ...commentInput(""), get quotedText() { second.close(); return ""; }
  }), "closed");
  third.doc.once("beforeTransaction", () => third.close());
  unchangedRecord(third, () => setNativeCommentBody(third, COMMENT, AUTHOR, "late"), "closed");
  let transactions = 0;
  first.doc.on("beforeTransaction", () => { transactions++; });
  unchangedRecord(first, () => setNativeCommentBody(first, COMMENT, AUTHOR, "late"), "closed");
  assert.equal(transactions, 0);
  for (const script of [first, second, third]) script.doc.destroy();
});

test("thread targeting rejects identities the core would rewrite", () => {
  const script = recordScript(5);
  script.roots.comments.set(" thread ", new Y.Map());
  script.roots.replies.set(replyId("thread", " answer "), new Y.Map([["commentId", "thread"]]));
  unchangedRecord(script, () => removeNativeComment(script, { comment: " thread " }), "missing");
  unchangedRecord(script, () => removeNativeComment(script, { comment: "thread", reply: " answer " }), "missing");
  for (const placement of [{ rowId: " A " }, { anchorId: " anchor " }]) {
    unchangedRecord(script, () => createNativeComment(script, { ...commentInput("anchor"), ...placement }), "missing");
  }
  script.doc.destroy();
});

test("body commands keep only bodies that survive core reload unchanged", () => {
  const script = recordScript(5);
  const refused = [
    "a & b", "<b>bold</b>", "x<y", "<p>para</p>", "<script>alert(1)</script>",
    '<img src="bad" onerror="alert(1)">', '<a href="javascript:alert(1)">link</a>', "nul\u0000x"
  ];
  const kept = ["plain", "line\nbreak", "  spaced  ", "", "&amp;", "&lt; <strong>bold</strong>\nline"];
  try {
    for (const body of refused) {
      unchangedRecord(script, () => createNativeComment(script, commentInput("anchor", body)), "value");
      unchangedRecord(script, () => createNativeReply(script, COMMENT.comment, replyInput("unused", body)), "value");
      for (const target of [COMMENT, REPLY]) unchangedRecord(script, () => setNativeCommentBody(script, target, AUTHOR, body), "value");
    }
    for (const body of kept) {
      const comment = expectedMint(script, "c");
      assert.deepEqual(createNativeComment(script, commentInput("anchor", body)), { ...WRITTEN, created: comment }, JSON.stringify(body));
      const reply = expectedMint(script, "rp");
      assert.deepEqual(createNativeReply(script, comment, replyInput("unused", body)), { ...WRITTEN, created: reply }, JSON.stringify(body));
      for (const target of [COMMENT, REPLY]) assert.deepEqual(setNativeCommentBody(script, target, AUTHOR, body), WRITTEN, JSON.stringify(body));
      const document = script.reader.document(), imported = convertedScript(migrateRows(structuredClone(document)), 20);
      try { assert.deepEqual(imported.reader.document(), document, JSON.stringify(body)); } finally { imported.doc.destroy(); }
    }
  } finally { script.doc.destroy(); }
});

test("new comments must name the first projected location of an existing inline anchor", () => {
  const script = recordScript(5);
  try {
    assert.equal(script.reader.commentAnchor("thread"), null);
    assert.deepEqual(edit(script, { beat: "A", cell: "narration" }, 0, 0, [{ text: "a", marks: { cmt: ["thread"] } }]), WRITTEN);
    const input = commentInput("thread");
    unchangedRecord(script, () => createNativeComment(script, { ...input, rowId: "B", field: "visualText" }), "anchor");
    assert.deepEqual(edit(script, { beat: "B", cell: "visual" }, 0, 0, [{ text: "b", marks: { cmt: ["thread"] } }]), WRITTEN);
    unchangedRecord(script, () => createNativeComment(script, { ...input, rowId: "B", field: "visualText" }), "anchor");
    unchangedRecord(script, () => createNativeComment(script, { ...input, field: "visualText" }), "anchor");
    const created = expectedMint(script, "c");
    assert.deepEqual(createNativeComment(script, input), { ...WRITTEN, created });
    const document = script.reader.document(), imported = convertedScript(migrateRows(structuredClone(document)), 20);
    try {
      assert.deepEqual(imported.reader.document(), document);
      assert.deepEqual(imported.reader.commentAnchor("thread"), { rowId: "A", field: "audioText" });
    } finally { imported.doc.destroy(); }
    assert.deepEqual(edit(script, { beat: "A", cell: "narration" }, 0, 1, []), WRITTEN);
    assert.deepEqual(script.reader.commentAnchor("thread"), { rowId: "B", field: "visualText" });
  } finally { script.doc.destroy(); }
});

test("thread arguments refuse nonplain inputs and values normalized by the core", () => {
  const script = recordScript(5);
  const input = commentInput("anchor");
  for (const invalid of [
    { ...input, author: " Alice " }, { ...input, quotedText: "\ud800" }, { ...input, quotedText: "quote\u0007" },
    { ...input, field: "status" as typeof input.field }
  ]) unchangedRecord(script, () => createNativeComment(script, invalid), "value");
  unchangedRecord(script, () => createNativeReply(script, COMMENT.comment, Object.assign([], replyInput("unused"))), "value");
  unchangedRecord(script, () => removeNativeComment(script, Object.assign([], COMMENT)), "value");
  unchangedRecord(script, () => resolveNativeComment(script, COMMENT, Object.assign([], RESOLUTION)), "value");
  for (const by of ["", "A".repeat(81)]) unchangedRecord(script, () => resolveNativeComment(script, COMMENT, { by, at: AT }), "value");
  let read = 0;
  unchangedRecord(script, () => createComment(script, { ...input, get body(): string { throw new Error("accessor"); } }, {
    get sanitize() { read++; return BODY_PORTS.sanitize; }
  }), "value");
  assert.equal(read, 1);
  const kept = createNativeComment(script, { ...input, quotedText: "if a<b and c>d" });
  assert.equal(kept.kind, "written");
  assert.equal(script.reader.document().comments.find(comment => kept.kind === "written" && comment.id === kept.created)?.quotedText, "if a<b and c>d");
  script.doc.destroy();
});

test("copying a second argument still runs its accessors when the first throws", () => {
  const script = recordScript(5);
  const fail = (): never => { throw new Error("accessor"); }, reads: string[] = [];
  unchangedRecord(script, () => resolveNativeComment(script, { get comment() { return fail(); } }, {
    get by() { reads.push("by"); return "Bob"; },
    get at() { reads.push("at"); return AT; }
  }), "value");
  assert.deepEqual(reads, ["by", "at"]);
  script.doc.destroy();
});

test("creation refuses invalid input, noncanonical stamps, title placement and corrupt sibling ranks", () => {
  const script = recordScript(5);
  const input = commentInput("anchor");
  unchangedRecord(script, () => createNativeComment(script, { ...input, body: "\ud800" }), "value");
  unchangedRecord(script, () => createNativeComment(script, { ...input, createdAt: "12" }), "value");
  unchangedRecord(script, () => createNativeReply(script, COMMENT.comment, { ...replyInput("unused"), createdAt: "12" }), "value");
  unchangedRecord(script, () => resolveNativeComment(script, COMMENT, { ...RESOLUTION, at: "12" }), "value");
  unchangedRecord(script, () => createNativeComment(script, { ...input, field: "title" }), "missing");
  const title = { ...input, field: "title" as const, rowId: null, anchorId: null };
  const created = expectedMint(script, "c");
  assert.deepEqual(createNativeComment(script, title), { ...WRITTEN, created });
  script.roots.meta.delete("title");
  unchangedRecord(script, () => createNativeComment(script, title), "missing");
  script.roots.comments.get(COMMENT.comment)?.set("rank", "0");
  unchangedRecord(script, () => createNativeComment(script, input), "stored");
  script.doc.destroy();
});

test("removed or mismatched reply records refuse", () => {
  const script = recordScript(5);
  const reply = script.roots.replies.get(replyId(REPLY.comment, REPLY.reply));
  assert.ok(reply);
  reply.set("commentId", "different-parent");
  unchangedRecord(script, () => removeNativeComment(script, REPLY), "missing");
  reply.set("commentId", COMMENT.comment);
  assert.deepEqual(removeNativeComment(script, REPLY), WRITTEN);
  unchangedRecord(script, () => setNativeCommentBody(script, REPLY, AUTHOR, "hidden"), "missing");
  script.doc.destroy();
});

test("closing only the reader at transaction entry refuses an unwritten thread command", () => {
  const script = recordScript(5);
  script.doc.once("beforeTransaction", () => script.reader.close());
  unchangedRecord(script, () => setNativeCommentBody(script, COMMENT, AUTHOR, "late"), "closed");
  assert.equal(script.closed(), false);
  script.doc.destroy();
});

test("a minted ID already held by a flagged record refuses for both comments and replies", () => {
  const { scripts: [writer, peer], net } = recordCopies();
  assert.ok(writer && peer);
  peer.roots.comments.set(expectedMint(writer, "c"), new Y.Map([["removed", true]]));
  peer.roots.replies.set(replyId(COMMENT.comment, expectedMint(writer, "rp")), new Y.Map([["removed", true]]));
  net.settle();
  unchangedRecord(writer, () => createNativeComment(writer, commentInput("anchor")), "taken");
  unchangedRecord(writer, () => createNativeReply(writer, COMMENT.comment, replyInput("unused")), "taken");
  for (const script of [writer, peer]) script.doc.destroy();
});

test("removing a comment hides its inline mark in projections and keeps the original anchor", () => {
  const script = recordScript(5);
  try {
    assert.deepEqual(edit(script, { beat: "A", cell: "narration" }, 0, 5, [{ text: "alpha", marks: { cmt: ["thread"] } }]), WRITTEN);
    assert.deepEqual(edit(script, { beat: "B", cell: "visual" }, 0, 0, [{ text: "note", marks: { cmt: ["vis-anchor"] } }]), WRITTEN);
    const second = expectedMint(script, "c");
    assert.deepEqual(createNativeComment(script, { ...commentInput("vis-anchor", "kept"), rowId: "B", field: "visualText" }), { ...WRITTEN, created: second });
    assert.deepEqual(removeNativeComment(script, COMMENT), WRITTEN);
    const withSibling = script.reader.document();
    assert.deepEqual(withSibling.comments.map(comment => comment.id), [second]);
    assert.equal(withSibling.rows[0]?.audioText, "alpha");
    assert.deepEqual(script.reader.commentAnchor("thread"), { rowId: "A", field: "audioText" });
    assert.equal(withSibling.rows[1]?.visualText, '<span class="cmt-anchor" data-cmt="vis-anchor">note</span>');
    const reloadedWithSibling = migrateRows(structuredClone(withSibling));
    assert.deepEqual(reloadedWithSibling, withSibling);
    assert.equal(reloadedWithSibling.rows[0]?.audioText, "alpha");

    assert.deepEqual(removeNativeComment(script, { comment: second }), WRITTEN);
    const withoutComments = script.reader.document();
    assert.deepEqual(withoutComments.comments, []);
    assert.equal(withoutComments.rows[0]?.audioText, "alpha");
    assert.equal(withoutComments.rows[1]?.visualText, "note");
    assert.deepEqual(script.reader.commentAnchor("vis-anchor"), { rowId: "B", field: "visualText" });
    const reloadedEmpty = migrateRows(structuredClone(withoutComments));
    assert.deepEqual(reloadedEmpty, withoutComments);
    const reimported = convertedScript(reloadedEmpty, 20);
    try {
      assert.deepEqual(reimported.reader.document(), withoutComments);
    } finally { reimported.doc.destroy(); }
  } finally { script.doc.destroy(); }
});
