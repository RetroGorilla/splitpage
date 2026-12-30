import assert from "node:assert/strict";
import { test } from "node:test";
import { applyUpdate } from "yjs";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { seed } from "../native/restore-harness.ts";

const path = "D:\\private-shoot\\take.mp4";

for (const solo of [false, true]) {
  test(`a caption pasted with a video file ${solo ? "keeps its local place in a solo script" : "sends no local place in a shared script"}`, t => {
    const state = upgradeNativeToFormat4(seed());
    const open = (standalone?: () => void) => {
      const session = openFormat4LiveSession({ kind: "state", state }, { actor: "Ann", sanitize: String, noticeJournal: true }, standalone);
      t.after(session.close);
      return session;
    };
    const mine = open(solo ? () => {} : undefined), theirs = open();
    assert.equal(mine.commands.writerEdit({
      splices: [{ id: "A", name: false, from: 5, to: 5, insert: [{ runs: [{ text: " Desk", marks: {} }] }] }],
      pastedVideoFiles: [{ kind: "videoFile", name: "take.mp4", size: 42, path }],
      marks: [], create: [], order: [], paragraphs: [], removeBeats: [], removeHeadings: [], removeComments: [], stamped: ["A"]
    }, { by: "Ann", at: "2026-12-30T10:00:00.000Z" }).kind, "written");
    applyUpdate(theirs.ydoc, mine.encodeState());

    const link = { name: "take.mp4", size: 42, poster: true };
    const row = theirs.document().rows[0];
    assert.equal(row?.audioText, "alpha Desk");
    assert.deepEqual(row.imageLinks, [link]);
    assert.deepEqual(mine.document().rows[0]?.imageLinks, [solo ? { ...link, location: { kind: "path", path } } : link]);
    assert.equal(Buffer.from(mine.encodeState()).includes("private-shoot"), solo);
  });
}
