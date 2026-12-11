import assert from "node:assert/strict";
import { test } from "node:test";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { removeNativeComment, restoreNativeConflict } from "../../../../src/adapters/collab/native/comment-commands.ts";
import type { NativeConflictValue } from "../../../../src/adapters/collab/native/comment-commands.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { joinNativeRow, removeNativeRows } from "../../../../src/adapters/collab/native/structure-commands.ts";
import type { Delivery } from "./helpers.ts";
import { cells, convertedScript, edit, joinedScript, ScriptNet } from "./helpers.ts";
import { freshRecordRead, recordRead, recordSnapshot, recordUndo, unchangedRecord } from "./record-harness.ts";

const AT = "2026-12-11T10:00:00.000Z";
const STAMP = { by: "Alice", at: AT };
const MINE = 'mine <em>own</em> <span class="tag-anchor" data-tag-cat="cast" data-tag-name="Ann" contenteditable="false">Ann</span> words';
const BEFORE = 'one <strong>two</strong> <span class="cmt-anchor" data-cmt="note">three</span>';
const orders: readonly Delivery[] = ["forward", "reverse", "twice", "shuffled", "state"];

function conflict(id: string, rowId: string | null, field: string, extra: Record<string, unknown>) {
  return { id, rowId, field, anchorId: null, quotedText: "", author: "Ann", body: "", resolved: false, createdAt: AT, updatedAt: AT,
    kind: "conflict", replies: [], ...extra };
}

function copies(ids: readonly number[] = [4, 9]) {
  const seed = convertedScript(migrateRows({
    schema: 2, title: "Theirs title", docId: "conflicts", rev: 0,
    rows: [{ id: "A", audioText: BEFORE, visualText: "pictures" }, { id: "B", audioText: "bravo", visualText: "" }, { id: "C", audioText: "", visualText: "" }],
    comments: [
      { id: "note", rowId: "A", field: "audioText", anchorId: "note", quotedText: "three", author: "Ann", body: "note", resolved: false,
        createdAt: AT, updatedAt: AT, kind: "anchor", replies: [] },
      conflict("audio", "A", "audioText", { body: MINE, conflictField: "Audio", emptyValue: false }),
      conflict("visual", "A", "visualText", { body: "", conflictField: "Visual", emptyValue: true }),
      conflict("empty", "C", "audioText", { body: "", conflictField: "Audio", emptyValue: true }),
      conflict("title", null, "title", { body: "Mine title", conflictField: "Title", emptyValue: false, titleValue: "Mine title" })
    ],
    people: [], productionTags: [{ id: "t:cast:Ann", cat: "cast", name: "Ann" }], brollShots: []
  }));
  const scripts = ids.map(id => joinedScript(seed, id));
  seed.doc.destroy();
  return { scripts, net: new ScriptNet(scripts), close: () => { for (const script of scripts) script.doc.destroy(); } };
}

const text = (html: string) => ({ kind: "text", runs: cells(html) }) as const;
const row = (script: NativeScript, id: string) => script.reader.document().rows.find(item => item.id === id);
const ids = (script: NativeScript) => script.reader.document().comments.map(comment => comment.id);

function agree(scripts: readonly NativeScript[]): void {
  const [first] = scripts;
  assert.ok(first);
  for (const script of scripts) {
    assert.deepEqual(recordSnapshot(script), recordSnapshot(first));
    assert.deepEqual(recordRead(script), recordRead(first));
    assert.deepEqual(recordRead(script), freshRecordRead(script));
  }
}

test("Use my version writes the person's cell with its formatting and tags and removes the card on every copy", () => {
  const { scripts, net, close } = copies();
  const [left, right] = scripts;
  assert.ok(left && right);
  try {
    assert.deepEqual(restoreNativeConflict(left, "audio", text(MINE), STAMP), { kind: "written" });
    net.settle();
    for (const script of scripts) {
      assert.equal(row(script, "A")?.audioText, MINE);
      assert.equal(row(script, "A")?.updatedBy, "Alice");
      assert.deepEqual(ids(script), ["note", "visual", "empty", "title"]);
    }
    agree(scripts);
    assert.deepEqual(restoreNativeConflict(right, "visual", text(""), STAMP), { kind: "written" });
    assert.deepEqual(restoreNativeConflict(right, "empty", text(""), STAMP), { kind: "written" });
    net.settle();
    for (const script of scripts) {
      assert.equal(row(script, "A")?.visualText, "");
      assert.equal(row(script, "C")?.audioText, "");
      assert.deepEqual(ids(script), ["note", "title"]);
    }
    agree(scripts);
  } finally { close(); }
});

test("Use my version on a title card writes the title and removes the card in one step", () => {
  const { scripts, net, close } = copies();
  const [left] = scripts;
  assert.ok(left);
  try {
    assert.deepEqual(restoreNativeConflict(left, "title", { kind: "title", title: "Mine title" }), { kind: "written" });
    net.settle();
    for (const script of scripts) {
      assert.equal(script.reader.document().title, "Mine title");
      assert.deepEqual(ids(script), ["note", "audio", "visual", "empty"]);
    }
    agree(scripts);
  } finally { close(); }
});

test("Use my version refuses cards that are not conflicts, values of the wrong kind, and gone cards or beats", () => {
  const { scripts, close } = copies();
  const [left] = scripts;
  assert.ok(left);
  try {
    unchangedRecord(left, () => restoreNativeConflict(left, "note", text("x")), "value");
    unchangedRecord(left, () => restoreNativeConflict(left, "audio", { kind: "title", title: "x" }), "value");
    unchangedRecord(left, () => restoreNativeConflict(left, "title", text("x")), "value");
    unchangedRecord(left, () => restoreNativeConflict(left, "absent", text("x")), "missing");
    unchangedRecord(left, () => restoreNativeConflict(left, "audio", { kind: "image" } as unknown as NativeConflictValue), "value");
    assert.deepEqual(removeNativeComment(left, { comment: "visual" }), { kind: "written" });
    unchangedRecord(left, () => restoreNativeConflict(left, "visual", text("")), "missing");
    assert.equal(removeNativeRows(left, ["A"]).kind, "written");
    unchangedRecord(left, () => restoreNativeConflict(left, "audio", text(MINE)), "missing");
  } finally { close(); }
});

test("the author's Undo puts the cell and the card back as one step, Redo reapplies, and a co-writer's edit stays", () => {
  for (const delivery of orders) {
    const { scripts, net, close } = copies();
    const [left, right] = scripts;
    assert.ok(left && right);
    const history = recordUndo(left);
    try {
      const before = row(left, "A")?.audioText;
      assert.deepEqual(restoreNativeConflict(left, "audio", text(MINE), STAMP), { kind: "written" });
      assert.equal(history.undoStack.length, 1);
      assert.equal(edit(right, { beat: "B", cell: "narration" }, 5, 5, cells("!")).kind, "written");
      net.settle(delivery);
      assert.ok(history.undo());
      net.settle(delivery);
      for (const script of scripts) {
        assert.equal(row(script, "A")?.audioText, before);
        assert.equal(row(script, "B")?.audioText, "bravo!");
        assert.deepEqual(ids(script), ["note", "audio", "visual", "empty", "title"]);
      }
      agree(scripts);
      assert.ok(history.redo());
      net.settle(delivery);
      for (const script of scripts) {
        assert.equal(row(script, "A")?.audioText, MINE);
        assert.deepEqual(ids(script), ["note", "visual", "empty", "title"]);
      }
      agree(scripts);
    } finally { history.destroy(); close(); }
  }
});

function joinedCopies(members: 2 | 3) {
  const seed = convertedScript(migrateRows({
    schema: 2, title: "Joined", docId: "joined", rev: 0,
    rows: [{ id: "A", audioText: "Upper", visualText: "UpperVisual" }, { id: "B", audioText: "Middle", visualText: "MiddleVisual" },
      { id: "C", audioText: "Lower", visualText: "LowerVisual" }, { id: "D", audioText: "Next", visualText: "" }],
    comments: [conflict("audio", "A", "audioText", { body: "Mine" }), conflict("visual", "A", "visualText", { body: "Mine" }),
      conflict("member", "B", "audioText", { body: "Mine" })],
    people: [], productionTags: [], brollShots: []
  }));
  const scripts = [4, 9].map(id => joinedScript(seed, id));
  seed.doc.destroy();
  const net = new ScriptNet(scripts), [left] = scripts;
  assert.ok(left);
  assert.equal(joinNativeRow(left, "B", "A", " ").kind, "written");
  if (members === 3) assert.equal(joinNativeRow(left, "C", "B", " ").kind, "written");
  net.settle();
  return { scripts, net, close: () => { for (const script of scripts) script.doc.destroy(); } };
}

test("on a joined row Use my version replaces the whole shown cell of every member in one step, and a card on a joined member is refused", () => {
  for (const members of [2, 3] as const) for (const [card, field] of [["audio", "audioText"], ["visual", "visualText"]] as const) {
    const { scripts, net, close } = joinedCopies(members);
    const [left, right] = scripts;
    assert.ok(left && right);
    const history = recordUndo(left);
    try {
      const before = row(left, "A");
      assert.equal(before?.audioText, members === 3 ? "Upper Middle Lower" : "Upper Middle");
      unchangedRecord(left, () => restoreNativeConflict(left, "member", text("Mine"), STAMP), "missing");
      assert.deepEqual(restoreNativeConflict(left, card, text("Mine <strong>own</strong>"), STAMP), { kind: "written" });
      assert.equal(history.undoStack.length, 1);
      net.settle();
      for (const script of scripts) {
        assert.equal(row(script, "A")?.[field], "Mine <strong>own</strong>");
        assert.equal(row(script, "A")?.[field === "audioText" ? "visualText" : "audioText"], before?.[field === "audioText" ? "visualText" : "audioText"]);
        assert.equal(row(script, "D")?.audioText, "Next");
        assert.ok(!ids(script).includes(card));
      }
      agree(scripts);
      assert.ok(history.undo());
      net.settle();
      for (const script of scripts) {
        assert.equal(row(script, "A")?.[field], before?.[field]);
        assert.ok(ids(script).includes(card));
      }
      agree(scripts);
    } finally { history.destroy(); close(); }
  }
});

test("a co-writer typing in the cell at the same moment keeps every letter, and the copies agree", () => {
  for (const order of [[4, 9], [9, 4]]) for (const delivery of orders) {
    const { scripts, net, close } = copies(order);
    const [left, right] = scripts;
    assert.ok(left && right);
    try {
      assert.equal(edit(right, { beat: "A", cell: "narration" }, 3, 3, cells("XYZ")).kind, "written");
      assert.deepEqual(restoreNativeConflict(left, "audio", text(MINE), STAMP), { kind: "written" });
      net.settle(delivery);
      const audio = row(left, "A")?.audioText ?? "";
      assert.match(audio, /XYZ/);
      assert.equal(audio.replace("XYZ", ""), MINE);
      for (const script of scripts) assert.deepEqual(ids(script), ["note", "visual", "empty", "title"]);
      agree(scripts);
    } finally { close(); }
  }
});
