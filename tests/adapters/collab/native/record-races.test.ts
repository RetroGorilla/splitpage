import assert from "node:assert/strict";
import { test } from "node:test";
import {
  removeNativeComment, resolveNativeComment
} from "../../../../src/adapters/collab/native/comment-commands.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import type { Delivery } from "./helpers.ts";
import {
  AUTHOR, COMMENT, REPLY, RESOLUTION, commentInput, createNativeComment, createNativeReply, expectedMint, freshRecordRead, recordCopies, recordRead, recordSnapshot, recordUndo, replyId, replyInput, setNativeCommentBody, unchangedRecord
} from "./record-harness.ts";

const WRITTEN = { kind: "written" };
const orders: readonly Delivery[] = ["forward", "reverse", "twice", "shuffled", "state"];
const clients = [[4, 9], [9, 4], [4, 9, 7], [4, 7, 9], [9, 4, 7], [9, 7, 4], [7, 4, 9], [7, 9, 4]];

function races(run: (left: NativeScript, right: NativeScript, settle: (check: (script: NativeScript) => void) => void, third?: NativeScript) => void): void {
  for (const ids of clients) for (const delivery of orders) {
    const { scripts, net } = recordCopies(ids), [left, right, third] = scripts;
    assert.ok(left && right);
    const settle = (check: (script: NativeScript) => void): void => {
      const deliverers = delivery === "reverse" ? [...scripts].reverse() : scripts;
      for (const from of deliverers) for (const to of scripts) if (from !== to) net.deliver(from, to, delivery);
      for (const script of scripts) {
        check(script);
        assert.deepEqual(recordSnapshot(script), recordSnapshot(left));
        assert.deepEqual(recordRead(script), recordRead(left));
        assert.deepEqual(recordRead(script), freshRecordRead(script));
      }
    };
    try {
      for (const [index, script] of scripts.entries()) script.doc.transact(() => { script.roots.births.set("writer-" + index, true); }, script.origin);
      run(left, right, settle, third);
    } finally { for (const script of scripts) script.doc.destroy(); }
  }
}

test("concurrent whole bodies keep the highest client value on two and three author devices", () => {
  races((left, right, settle, third) => {
    const writers = third ? [left, right, third] : [left, right];
    for (const [index, script] of writers.entries()) {
      assert.deepEqual(setNativeCommentBody(script, COMMENT, AUTHOR, "body " + index), WRITTEN);
      assert.deepEqual(setNativeCommentBody(script, REPLY, AUTHOR, "reply " + index), WRITTEN);
    }
    const winner = writers.findIndex(script => script.doc.clientID === Math.max(...writers.map(writer => writer.doc.clientID)));
    settle(script => {
      const [comment] = script.reader.document().comments;
      assert.equal(comment?.body, "body " + winner);
      assert.equal(comment?.replies?.[0]?.body, "reply " + winner);
    });
  });
});

test("removing a comment hides a concurrent resolution and reply until removal is undone", () => {
  races((left, right, settle) => {
    const undo = recordUndo(right);
    assert.deepEqual(resolveNativeComment(left, COMMENT, RESOLUTION), WRITTEN);
    const reply = expectedMint(left, "rp");
    assert.deepEqual(createNativeReply(left, COMMENT.comment, replyInput("unseen")), { ...WRITTEN, created: reply });
    assert.deepEqual(removeNativeComment(right, COMMENT), WRITTEN);
    settle(script => {
      assert.deepEqual(script.reader.document().comments, []);
      assert.equal(script.roots.comments.get(COMMENT.comment)?.get("removed"), true);
      assert.ok(script.roots.replies.has(replyId(COMMENT.comment, reply)));
      unchangedRecord(script, () => removeNativeComment(script, { ...COMMENT, reply }), "missing");
    });
    assert.ok(undo.undo());
    settle(script => {
      const [comment] = script.reader.document().comments;
      assert.equal(comment?.resolved, true);
      assert.equal(comment.resolvedBy, RESOLUTION.by);
      assert.deepEqual(comment?.replies?.map(item => item.id), ["answer", reply]);
    });
  });
});

test("concurrent creations mint distinct comments and replies stay under the intended parent", () => {
  races((left, right, settle) => {
    const expected = [left, right].map((script, index) => {
      const id = expectedMint(script, "c"), body = "thread " + index;
      assert.deepEqual(createNativeComment(script, commentInput("same", body)), { ...WRITTEN, created: id });
      const reply = expectedMint(script, "rp"), answer = "answer " + index;
      assert.deepEqual(createNativeReply(script, id, replyInput("same", answer)), { ...WRITTEN, created: reply });
      return { id, body, reply, answer };
    });
    assert.notEqual(expected[0]?.id, expected[1]?.id);
    assert.notEqual(expected[0]?.reply, expected[1]?.reply);
    settle(script => {
      const comments = script.reader.document().comments;
      assert.equal(comments.length, 3);
      for (const { id, body, reply, answer } of expected) {
        const record = comments.find(comment => comment.id === id);
        assert.equal(record?.body, body);
        assert.deepEqual(record?.replies?.map(item => [item.id, item.body]), [[reply, answer]]);
      }
    });
  });
});

test("a body edit and a resolution on different copies keep both values", () => {
  races((left, right, settle) => {
    for (const target of [COMMENT, REPLY]) {
      assert.deepEqual(setNativeCommentBody(left, target, AUTHOR, "edited"), WRITTEN);
      assert.deepEqual(resolveNativeComment(right, target, RESOLUTION), WRITTEN);
    }
    settle(script => {
      const [comment] = script.reader.document().comments;
      for (const record of [comment, comment?.replies?.[0]]) {
        assert.equal(record?.body, "edited");
        assert.equal(record?.resolved, true);
        assert.equal(record?.resolvedBy, RESOLUTION.by);
        assert.equal(record?.resolvedAt, RESOLUTION.at);
      }
    });
  });
});
