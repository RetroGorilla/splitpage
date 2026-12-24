import assert from "node:assert/strict";
import { test } from "node:test";
import {
  removeNativeComment, resolveNativeComment, setNativeCommentAssignee
} from "../../../../src/adapters/collab/native/comment-commands.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import type { Delivery } from "./helpers.ts";
import {
  AUTHOR, COMMENT, RESOLUTION, fileKey, freshRecordRead, recordCopies, recordRead, recordSnapshot, recordUndo, setNativeCommentBody,
  unchangedRecord
} from "./record-harness.ts";

const WRITTEN = { kind: "written" };
const orders: readonly Delivery[] = ["forward", "reverse", "twice", "shuffled", "state"];

function assigneeOf(script: NativeScript): unknown {
  return script.reader.document().comments.find(comment => comment.id === COMMENT.comment)?.assignee;
}

function copies(ids: readonly number[] = [4, 9]) {
  const { scripts, net } = recordCopies(ids), [left, right] = scripts;
  assert.ok(left && right);
  return { left, right, scripts, net, close: () => { for (const script of scripts) script.doc.destroy(); } };
}

function agree(scripts: readonly NativeScript[]): void {
  const [first] = scripts;
  assert.ok(first);
  for (const script of scripts) {
    assert.deepEqual(recordSnapshot(script), recordSnapshot(first));
    assert.deepEqual(recordRead(script), recordRead(first));
    assert.deepEqual(recordRead(script), freshRecordRead(script));
  }
}

test("an assignment writes the converted comment's assignee key on both copies, and clearing it stores an empty name", () => {
  const { left, right, scripts, net, close } = copies();
  try {
    assert.equal(left.roots.comments.get(COMMENT.comment)?.get(fileKey("assignee")), JSON.stringify(""));
    assert.equal(assigneeOf(left), "");
    unchangedRecord(left, () => setNativeCommentAssignee(left, COMMENT.comment, ""));
    assert.deepEqual(setNativeCommentAssignee(left, COMMENT.comment, "Bob"), WRITTEN);
    unchangedRecord(left, () => setNativeCommentAssignee(left, COMMENT.comment, "Bob"));
    net.settle();
    assert.equal(assigneeOf(right), "Bob");
    agree(scripts);
    assert.deepEqual(setNativeCommentAssignee(right, COMMENT.comment, ""), WRITTEN);
    net.settle();
    assert.equal(assigneeOf(left), "");
    assert.equal(left.roots.comments.get(COMMENT.comment)?.get(fileKey("assignee")), JSON.stringify(""));
    agree(scripts);
  } finally { close(); }
});

test("a stored comment with no assignee key reads as unassigned and gains the key on its first assignment", () => {
  const { left, right, scripts, net, close } = copies();
  try {
    left.doc.transact(() => { left.roots.comments.get(COMMENT.comment)?.delete(fileKey("assignee")); }, "older-writer");
    net.settle();
    for (const script of scripts) assert.equal(assigneeOf(script), undefined);
    unchangedRecord(left, () => setNativeCommentAssignee(left, COMMENT.comment, ""));
    assert.deepEqual(setNativeCommentAssignee(right, COMMENT.comment, "Bob"), WRITTEN);
    net.settle();
    for (const script of scripts) assert.equal(assigneeOf(script), "Bob");
    agree(scripts);
  } finally { close(); }
});

test("assignment refuses names the core would change, malformed arguments and missing or removed threads", () => {
  const { left, close } = copies();
  try {
    for (const name of [" Bob", "Bob ", "A".repeat(81), "Bob\u0007", "\uD800"]) {
      unchangedRecord(left, () => setNativeCommentAssignee(left, COMMENT.comment, name), "value");
    }
    unchangedRecord(left, () => setNativeCommentAssignee(left, COMMENT.comment, null as unknown as string), "value");
    unchangedRecord(left, () => setNativeCommentAssignee(left, "absent", "Bob"), "missing");
    unchangedRecord(left, () => setNativeCommentAssignee(left, { toString: () => COMMENT.comment } as unknown as string, "Bob"), "missing");
    assert.deepEqual(setNativeCommentAssignee(left, COMMENT.comment, "A".repeat(80)), WRITTEN);
    assert.deepEqual(setNativeCommentAssignee(left, COMMENT.comment, "Bob <b-cam>"), WRITTEN);
    assert.equal(assigneeOf(left), "Bob <b-cam>");
    assert.deepEqual(removeNativeComment(left, COMMENT), WRITTEN);
    unchangedRecord(left, () => setNativeCommentAssignee(left, COMMENT.comment, "Bob"), "missing");
  } finally { close(); }
});

test("the author's Undo restores the previous assignee as one step, Redo reapplies it, and a co-writer's edit stays", () => {
  for (const delivery of orders) {
    const { left, right, scripts, net, close } = copies();
    const history = recordUndo(left);
    try {
      assert.deepEqual(setNativeCommentAssignee(left, COMMENT.comment, "Bob"), WRITTEN);
      assert.deepEqual(setNativeCommentAssignee(left, COMMENT.comment, "Carol"), WRITTEN);
      assert.deepEqual(setNativeCommentBody(right, COMMENT, AUTHOR, "peer body"), WRITTEN);
      net.settle(delivery);
      assert.ok(history.undo());
      net.settle(delivery);
      for (const script of scripts) {
        assert.equal(assigneeOf(script), "Bob");
        assert.equal(script.reader.document().comments[0]?.body, "peer body");
      }
      assert.ok(history.undo());
      net.settle(delivery);
      for (const script of scripts) assert.equal(assigneeOf(script), "");
      assert.ok(history.redo());
      net.settle(delivery);
      for (const script of scripts) assert.equal(assigneeOf(script), "Bob");
      agree(scripts);
    } finally { history.destroy(); close(); }
  }
});

test("concurrent assignments end on one name on every copy, and other writers' thread edits keep the assignee", () => {
  for (const ids of [[4, 9], [9, 4], [4, 9, 7]]) for (const delivery of orders) {
    const { scripts, net, close } = copies(ids);
    try {
      for (const [index, script] of scripts.entries()) {
        assert.deepEqual(setNativeCommentAssignee(script, COMMENT.comment, "Person " + index), WRITTEN);
      }
      net.settle(delivery);
      const winner = scripts.findIndex(script => script.doc.clientID === Math.max(...scripts.map(item => item.doc.clientID)));
      for (const script of scripts) assert.equal(assigneeOf(script), "Person " + winner);
      agree(scripts);

      const [left, right] = scripts;
      assert.ok(left && right);
      assert.deepEqual(setNativeCommentAssignee(left, COMMENT.comment, "Dana"), WRITTEN);
      assert.deepEqual(resolveNativeComment(right, COMMENT, RESOLUTION), WRITTEN);
      assert.deepEqual(setNativeCommentBody(right, COMMENT, AUTHOR, "edited elsewhere"), WRITTEN);
      net.settle(delivery);
      for (const script of scripts) {
        const comment = script.reader.document().comments[0];
        assert.deepEqual([comment?.assignee, comment?.resolved, comment?.body], ["Dana", true, "edited elsewhere"]);
      }
      agree(scripts);
    } finally { close(); }
  }
});
