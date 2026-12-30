import assert from "node:assert/strict";
import test from "node:test";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { openLive } from "../format4/fixtures.ts";
import { sharedState } from "./helpers.ts";
import { AT, AUTHOR, COMMENT, REPLY, RESOLUTION, beatField, commentInput, replyInput } from "./record-harness.ts";
import { anchor, written } from "./restore-harness.ts";

const base = sharedState(migrateRows({
  schema: 2, title: "Records", docId: "records", rev: 0,
  rows: Object.entries({ A: "alpha", B: "bravo", C: "charlie", D: "delta", E: "echo", F: "foxtrot" })
    .map(([id, audioText]) => ({ id, audioText, visualText: "", ...id === "A" ? { lengthSeconds: 12 } : {} })),
  sections: [{ id: "H", name: "Scene", firstSceneId: "C" }],
  comments: [
    { ...commentInput("thread"), replies: [{ ...replyInput("answer"), resolved: true, resolvedBy: "Bob", resolvedAt: AT }], resolved: false, kind: "anchor" },
    { ...commentInput("conflict", "mine"), rowId: "B", anchorId: null, quotedText: "", kind: "conflict", resolved: false, replies: [] }
  ],
  people: [], productionTags: [], brollShots: []
}));
type Result = { kind: string; reason?: string };

function commands() {
  const session = openLive(base, 2), { commands: on } = session;
  written(on.createHeading(anchor(session, 0, 0, "D"), "J", "Deleted"));
  written(on.removeHeading("J"));
  written(on.typeText(anchor(session, 0), "x", {}));
  session.stopCapturing();
  written(on.typeText(anchor(session, 0), "y", {}));
  written(on.undo());
  const audio = anchor(session, 0, 1), name = anchor(session, 0, 1, "H", "name");
  const audioCaret = anchor(session, 1, 1, "B"), headingCaret = anchor(session, 0, 0, "C");
  const all: Readonly<Record<string, () => Result>> = {
    type: () => on.typeText(audioCaret, "z", {}),
    replace: () => on.replaceText(audio, [{ text: "z", marks: {} }]),
    deleteText: () => on.deleteText(audio),
    format: () => on.formatText(audio, { kind: "plain", mark: "b", on: true }),
    createHeading: () => on.createHeading(headingCaret, "K", "New"),
    renameHeading: () => on.renameHeading(name, "N"),
    removeHeading: () => on.removeHeading("H"),
    restoreHeading: () => on.restoreHeading("J"),
    move: () => on.moveBlocks([{ kind: "beat", id: "E" }], { kind: "beat", id: "A" }),
    moveHeading: () => on.moveHeading("H", { kind: "beat", id: "A" }),
    setField: () => on.setField(beatField("A", "status"), "ready"),
    clearField: () => on.clearField(beatField("A", "lengthSeconds")),
    createComment: () => on.createComment(commentInput("new-comment")),
    createReply: () => on.createReply(COMMENT.comment, replyInput("new-reply")),
    setCommentBody: () => on.setCommentBody(COMMENT, "new body", AUTHOR),
    resolveComment: () => on.resolveComment(COMMENT, RESOLUTION),
    reopenComment: () => on.reopenComment(REPLY),
    setCommentAssignee: () => on.setCommentAssignee(COMMENT.comment, "Bob"),
    restoreConflict: () => on.restoreConflict("conflict", { kind: "text", runs: [{ text: "mine", marks: {} }] }),
    removeComment: () => on.removeComment(COMMENT),
    split: () => on.splitRow(audioCaret),
    join: () => on.joinRow("B", "A", " "),
    removeRows: () => on.removeRows(["B"]),
    undo: on.undo,
    redo: on.redo
  };
  return { session, all };
}

function checkBusy(result: Result, name: string): void {
  const text = ["type", "replace", "deleteText"].includes(name);
  assert.equal(result.kind, text ? "recovery" : "refused", name);
  assert.equal(result.reason, "busy", name);
}

for (const phase of ["beforeAllTransactions", "afterAllTransactions"] as const) {
  test(`every editing command refuses as callee and holds admission as caller in ${phase}`, () => {
    const run = (which: "caller" | "callee", name: string): void => {
      const { session, all } = commands();
      let atEvent: (() => void) | undefined, calls = 0;
      session.ydoc.on(phase, () => {
        if (!atEvent) return;
        const run = atEvent;
        atEvent = undefined;
        calls++;
        run();
      });
      const invoke = (command: string) => {
        const act = all[command];
        assert.ok(act, command);
        return act();
      };
      const caller = which === "caller" ? name : "type", callee = which === "callee" ? name : "undo";
      const outerBefore = session.encodeState();
      atEvent = () => {
        const before = session.encodeState();
        checkBusy(invoke(callee), callee);
        assert.deepEqual(session.encodeState(), before);
      };
      try {
        assert.equal(invoke(caller).kind, "written", caller);
        assert.equal(calls, 1, caller);
        assert.notDeepEqual(session.encodeState(), outerBefore, caller);
      } finally { session.close(); }
    };
    const listing = commands(), names = Object.keys(listing.all);
    listing.session.close();
    for (const name of names) {
      run("caller", name);
      run("callee", name);
    }
  });
}
