import assert from "node:assert/strict";
import { after, test } from "node:test";
import { dom } from "../../../../src/test/_dom.mjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { createNativeComment, createNativeReply } from "../../../../src/adapters/collab/native/comment-commands.ts";
import type { NativeNewComment } from "../../../../src/adapters/collab/native/comment-commands.ts";
import { convertedScript, joinedScript } from "./helpers.ts";

after(() => { dom.window.close(); });

const ports = { sanitize: (html: string) => html };
const titleComment: NativeNewComment = {
  field: "title", rowId: null, anchorId: null, quotedText: "", author: "Ann", body: "Name the episode", createdAt: "2026-12-11T09:00:00.000Z"
};

test("the comments root holds a title comment and its reply, and a late copy reads the same thread", () => {
  const script = convertedScript(migrateRows({ schema: 2, title: "Pilot", rows: [{ id: "r1", audioText: "Hello" }] }));
  const late = joinedScript(script, 2);
  try {
    const made = createNativeComment(script, titleComment, ports);
    assert.equal(made.kind, "written");
    if (made.kind !== "written") return;
    const reply = createNativeReply(script, made.created, { author: "Bo", body: "Pilot it is", createdAt: "2026-12-11T09:05:00.000Z" }, ports);
    assert.equal(reply.kind, "written");
    const joined = joinedScript(script, 3);
    try {
      for (const copy of [script, joined]) {
        const comments = copy.reader.document().comments ?? [];
        assert.equal(comments.length, 1);
        const [comment] = comments;
        assert.ok(comment);
        assert.deepEqual([comment.id, comment.field, comment.rowId, comment.anchorId, comment.body, comment.author],
          [made.created, "title", null, null, "Name the episode", "Ann"]);
        assert.deepEqual(comment.replies?.map(item => [item.author, item.body]), [["Bo", "Pilot it is"]]);
      }
      assert.deepEqual(joined.reader.document().comments, script.reader.document().comments);
      assert.deepEqual(late.reader.document().comments, []);
    } finally { joined.doc.destroy(); }
  } finally {
    late.doc.destroy();
    script.doc.destroy();
  }
});

test("a title comment names no beat and no anchor", () => {
  const script = convertedScript(migrateRows({ schema: 2, title: "Pilot", rows: [{ id: "r1", audioText: "Hello" }] }));
  try {
    assert.deepEqual(createNativeComment(script, { ...titleComment, rowId: "r1" }, ports), { kind: "refused", reason: "missing" });
    assert.deepEqual(createNativeComment(script, { ...titleComment, anchorId: "c-anchor" }, ports), { kind: "refused", reason: "missing" });
    assert.deepEqual(script.reader.document().comments, []);
  } finally { script.doc.destroy(); }
});
