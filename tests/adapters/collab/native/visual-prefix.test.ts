import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import * as Y from "yjs";
import { readNativeOnce } from "../../../../src/adapters/collab/native/reader.ts";
import { declareNativeRoots } from "../../../../src/adapters/collab/native/roots.ts";
import { convertGalleryHead } from "../../../../src/adapters/collab/native/convert-gallery.ts";
import { prepareNativeHistoryRestore } from "../../../../src/adapters/collab/native/restore.ts";
import { parseSplitpageFile } from "../../../../src/adapters/formats/splitpage-file.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { convertJoinHead, returningJoinCopy } from "../../../../src/adapters/collab/native/convert-joins.ts";
import { writerEditPlan } from "../../../../src/bootstrap/wiring/native-writer-edit.ts";
import { setVisualForRange } from "../../../../src/core/flow/visual.ts";
import { beatPos, enterAt, joinWithPrevious, pasteText } from "../../../../src/core/flow/flow.ts";
import type { FlowDoc } from "../../../../src/core/flow/flow.ts";
import { createFlowLoadRuntime } from "../../../core/flow/load.ts";
import { anchor, open, receive, seed, written } from "./restore-harness.ts";
import type { RestoreTestSession } from "./restore-harness.ts";

const stamp = { by: "writer", at: "2026-12-02T00:00:00.000Z" };

function assign(writer: RestoreTestSession, id: string, to: number, label: string, from = 0) {
  assert.equal(tryAssignment(writer, id, to, label, from).kind, "written");
}

function tryAssignment(writer: RestoreTestSession, id: string, to: number, label: string, from: number) {
  const before: FlowDoc = { rows: writer.document().rows, comments: [] };
  const range = { anchor: beatPos(id, from), head: beatPos(id, to) };
  let i = 0;
  const ports = { ...createFlowLoadRuntime().ports, operations: { id: label, by: stamp.by }, newId: () => label + (++i) };
  const result = from === to ? enterAt(before, range, ports) : setVisualForRange(before, range, label, ports);
  assert.ok(result && "rows" in result);
  const plan = writerEditPlan(before, result, range, ports);
  assert.ok(plan);
  return writer.commands.writerEdit(plan, stamp);
}

function exchange(a: RestoreTestSession, b: RestoreTestSession) {
  const left = a.encodeState(), right = b.encodeState();
  receive(a, right);
  receive(b, left);
  receive(a, right);
  assert.deepEqual(a.document(), b.document());
  const copy = open(a.encodeState(), 1544);
  try { assert.deepEqual(copy.document(), a.document()); }
  finally { copy.close(); }
  return a.document().rows.filter(row => row.id !== "Z").map(row => [row.audioText, row.visualText || ""]);
}

for (const reverse of [false, true]) {
  for (const joined of [false, true]) for (const end of [2, 3, 5]) {
    test(`upgraded Visuals preserve the surviving prefix and split after Undo, joined=${joined}, end=${end}, reverse=${reverse}`, () => {
      const rows = joined ? [{ id: "A", audioText: "ab" }, { id: "B", audioText: "def" }] : [{ id: "A", audioText: "abcdef" }];
      if (reverse) rows.unshift({ id: "Z", audioText: "start" });
      const initial = open(convertJoinHead(seed({ rows })).state);
      if (joined) written(initial.commands.joinRow("B", "A", " "));
      const bytes = initial.encodeState(), text = joined ? "ab def" : "abcdef";
      initial.close();
      const a = open(bytes, reverse ? 1503 : 1502), b = open(bytes, reverse ? 1502 : 1503);
      try {
        assign(a, "A", 2, "Desk");
        assign(b, "A", end, "Window");
        const both = exchange(a, b);
        assert.equal(both.length, 3);
        assert.equal(both.map(pair => pair[0]).join(""), text);
        assert.deepEqual(both.map(pair => pair[1]).filter(Boolean).sort(), ["Desk", "Window"]);
        written(a.commands.undo());
        const remaining = [[text.slice(0, end), "Window"], [text.slice(end), ""]];
        assert.deepEqual(exchange(a, b), remaining);
        written(a.commands.redo());
        assert.deepEqual(exchange(a, b), both);
        written(a.commands.undo());
        assert.deepEqual(exchange(a, b), remaining);
        const window = a.document().rows.find(row => row.visualText === "Window");
        assert.ok(window);
        const point = a.narrationCaret(window.id, 0, true);
        assert.ok(point);
        written(a.commands.splitRow(anchor(a, point.offset, point.offset, point.beat)));
        const split = [["", "Window"], [text.slice(0, end), ""], [text.slice(end), ""]];
        assert.deepEqual(exchange(a, b), split);
        written(a.commands.undo());
        assert.deepEqual(exchange(a, b), remaining);
        written(a.commands.redo());
        assert.deepEqual(exchange(a, b), split);
      } finally { a.close(); b.close(); }
    });
  }

  test(`upgraded prefix keeps a simultaneous insertion at the start editable, reverse=${reverse}`, () => {
    const bytes = convertJoinHead(seed({ rows: [{ id: "A", audioText: "abcdef" }] })).state;
    const a = open(bytes, reverse ? 1503 : 1502), b = open(bytes, reverse ? 1502 : 1503);
    try {
      assign(a, "A", 2, "Desk");
      written(b.commands.typeText(anchor(b, 0), "X", {}));
      assert.deepEqual(exchange(a, b), [["Xab", "Desk"], ["cdef", ""]]);
      const desk = a.document().rows[0];
      assert.ok(desk);
      assign(a, desk.id, 1, "Again");
      assert.deepEqual(exchange(a, b), [["X", "Again"], ["ab", "Desk"], ["cdef", ""]]);
      written(a.commands.undo());
      assert.deepEqual(exchange(a, b), [["Xab", "Desk"], ["cdef", ""]]);
    } finally { a.close(); b.close(); }
  });
}

test("cross-member Visual assignment needs an upgraded copy and the original displayed Visual", () => {
  const older = open(seed({ rows: [{ id: "A", audioText: "ab" }, { id: "B", audioText: "cd" }] }));
  written(older.commands.joinRow("B", "A", " / "));
  assert.equal(older.captureJoinedRange("A", false, 0, 6, "assign-visual"), null);
  const bytes = convertJoinHead(older.encodeState()).state;
  older.close();
  const a = open(bytes, 1502), b = open(bytes, 1503);
  try {
    const range = a.captureJoinedRange("A", false, 0, 6, "assign-visual");
    assert.ok(range);
    assert.ok(range.locate());
    written(b.commands.replaceText(anchor(b, 0, 0, "B", "visual"), [{ text: "X", marks: {} }]));
    receive(a, b.encodeState());
    const current = a.encodeState();
    assert.equal(range.locate(), null);
    assert.deepEqual(a.encodeState(), current);
    assert.deepEqual(a.document(), b.document());
  } finally { a.close(); b.close(); }
});

for (const end of [2, 3, 4]) test(`Undo of a peer deletion keeps a Visual cut at ${end} beside a separator`, () => {
  const original = open(seed({ rows: [{ id: "A", audioText: "ab" }, { id: "B", audioText: "cd" }] }));
  written(original.commands.joinRow("B", "A", " / "));
  const bytes = convertJoinHead(original.encodeState()).state;
  original.close();
  const a = open(bytes, 1502), b = open(bytes, 1503);
  try {
    const text = "ab / cd";
    assign(a, "A", end, "Desk");
    written(b.commands.deleteText(anchor(b, 0, 2)));
    const deleted = [[text.slice(2, end), "Desk"], [text.slice(end), ""]];
    assert.deepEqual(exchange(a, b), deleted);
    written(b.commands.undo());
    const assigned = [[text.slice(0, end), "Desk"], [text.slice(end), ""]];
    assert.deepEqual(exchange(a, b), assigned);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), deleted);
    written(b.commands.undo());
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [[text, ""]]);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), assigned);
  } finally { a.close(); b.close(); }
});

for (const reverse of [false, true]) for (const embedded of [false, true]) {
  test(`deleting the suffix leaves peer text on the surviving Visual, reverse=${reverse}, embedded=${embedded}`, () => {
    const rows = [{ id: "A", audioText: "abcdef" }, { id: "B", audioText: "last" }];
    if (embedded) rows.unshift({ id: "Z", audioText: "first" });
    const bytes = convertJoinHead(seed({ rows })).state;
    const a = open(bytes, reverse ? 1503 : 1502), b = open(bytes, reverse ? 1502 : 1503);
    try {
      assign(a, "A", 2, "Desk");
      assign(b, "A", 4, "Window");
      exchange(a, b);
      const desk = b.document().rows.find(row => row.visualText === "Desk");
      assert.ok(desk);
      written(b.commands.replaceText(anchor(b, 0, 0, desk.id), [{ text: "X", marks: {} }]));
      exchange(a, b);
      written(a.commands.undo());
      const before = [["Xabcd", "Window"], ["ef", ""], ["last", ""]];
      assert.deepEqual(exchange(a, b), before);
      const suffix = b.readRow("A");
      assert.ok(suffix);
      written(b.commands.removeRows(suffix.members));
      const after = [["Xabcd", "Window"], ["last", ""]];
      assert.deepEqual(exchange(a, b), after);
      if (embedded) assert.equal(a.document().rows[0]?.audioText, "first");
      written(b.commands.undo());
      assert.deepEqual(exchange(a, b), before);
      written(b.commands.redo());
      assert.deepEqual(exchange(a, b), after);
    } finally { a.close(); b.close(); }
  });
}

for (const format of [1, 2]) test(`offline recovery and format ${format} history survive overlapping Visual edits`, () => {
  const bytes = seed({ rows: [{ id: "A", audioText: "ab" }, { id: "B", audioText: "cdef" }] });
  const source = open(format === 1 ? bytes : convertGalleryHead(bytes, []).state);
  written(source.commands.joinRow("B", "A", " / "));
  const input = source.encodeState(), marker = Y.encodeSnapshotV2(Y.snapshot(source.ydoc));
  const upgraded = convertJoinHead(input, [marker]);
  const a = open(upgraded.state, 1502), b = open(upgraded.state, 1503), device = open(input, 1504);
  try {
    written(device.commands.typeText(anchor(device, 0), "X", {}));
    assign(a, "A", 2, "Desk");
    assign(b, "A", 4, "Window");
    exchange(a, b);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [["ab /", "Window"], [" cdef", ""]]);
    const current = a.encodeState();
    const result = returningJoinCopy(current, device.encodeState());
    assert.equal(result.kind, "recover");
    assert.deepEqual(result.original, device.encodeState());
    const recovered = migrateRows(parseSplitpageFile(result.file));
    assert.notEqual(recovered.docId, device.document().docId);
    assert.equal(recovered.rows[0]?.audioText, "Xab / cdef");
    assert.equal(returningJoinCopy(current, input).kind, "covered");
    assert.deepEqual(a.encodeState(), current);
    const { update } = prepareNativeHistoryRestore(current, marker);
    assert.ok(update);
    receive(a, update);
    assert.deepEqual(exchange(a, b), [["ab / cdef", ""]]);
    assert.equal(a.ydoc.getMap("meta").get("format"), 3);
    assert.deepEqual(source.encodeState(), input);
  } finally { a.close(); b.close(); source.close(); device.close(); }
});

function setup(t: TestContext, reverse: boolean, words: string[], glue?: string, visuals: string[] = [], format: 1 | 2 = 1) {
  const rows = words.map((audioText, i) => ({ id: String.fromCharCode(65 + i), audioText, visualText: visuals[i] ?? "" }));
  const bytes = seed({ rows });
  const base = open(format === 1 ? bytes : convertGalleryHead(bytes, []).state);
  if (glue !== undefined) written(base.commands.joinRow("B", "A", glue));
  const state = convertJoinHead(base.encodeState()).state;
  base.close();
  const pair: [RestoreTestSession, RestoreTestSession] = [open(state, 1502), open(state, 1503)];
  t.after(() => pair.forEach(s => s.close()));
  return reverse ? [pair[1], pair[0]] as const : pair;
}

for (const middle of [false, true]) test("Reassigning a moved Visual with a concurrent remainder, middle=" + middle, t => {
  const [a, b] = setup(t, false, ["abc", "def", "ghi"]);
  const move = (writer: RestoreTestSession, id: string, before: string) =>
    written(writer.commands.moveBlocks([{ kind: "beat", id }], { kind: "beat", id: before }));
  written(a.commands.joinRow("B", "A", " / "));
  assign(a, "A", 5, "Desk", 3);
  move(a, "Desk1", "A");
  assert.deepEqual(exchange(a, b), [[" /", "Desk"], ["abc", ""], [" def", ""], ["ghi", ""]]);
  move(b, "A", "C");
  assign(a, "A", 1, "Lamp");
  move(a, "A", "Lamp1");
  const tail = [["a", "Lamp"], [" def", ""], ["", ""], ["ghi", ""]];
  const before = [[" /bc", "Desk"], ...tail];
  assert.deepEqual(exchange(a, b), before);
  assign(a, "Desk1", middle ? 2 : 3, "Next", middle ? 1 : 0);
  const parts = middle ? [[" ", "Desk"], ["/", "Next"], ["bc", ""]] : [[" /b", "Next"], ["c", "Desk"]];
  const after = [...parts, ...tail];
  assert.deepEqual(exchange(a, b), after);
  written(a.commands.undo());
  assert.deepEqual(exchange(a, b), before);
  written(a.commands.redo());
  assert.deepEqual(exchange(a, b), after);
});

for (const join of [false, true]) test(`A split after Undo of a competing Visual stays by its source, join=${join}`, t => {
  const [a, b] = setup(t, false, ["abc", "def", "ghi"], " / ");
  assign(b, "A", 2, "Top");
  written(b.commands.joinRow("A", "Top1", " "));
  exchange(a, b);
  assign(a, "Top1", 1, "Small");
  assign(b, "Top1", 2, "Wide");
  exchange(a, b);
  assign(b, "Wide1", 1, "Desk");
  written(a.commands.undo());
  written(b.commands.joinRow("Wide1", "Desk1", " "));
  const lower = [["a ", "Desk<br>Wide"], ["b", ""], ["ghi", ""]];
  const before = [[" c / def", "Top"], ...lower];
  assert.deepEqual(exchange(a, b), before);
  assign(b, "Top1", 1, "Split", 1);
  if (join) {
    const end = a.readRow("Top1")?.members.at(-1);
    assert.ok(end);
    written(a.commands.joinRow("Desk1", end, " "));
    assert.deepEqual(exchange(a, b), [["  a ", "Top<br>Desk<br>Wide"], ["b", ""], ["c / def", ""], ["ghi", ""]]);
    compareJoin(a, b, "C");
    return;
  }
  const after = [[" ", "Top"], ["c / def", ""], ...lower];
  assert.deepEqual(exchange(a, b), after);
  written(b.commands.undo());
  assert.deepEqual(exchange(a, b), before);
  written(b.commands.redo());
  assert.deepEqual(exchange(a, b), after);
});

test("Reassigning joined sibling splits keeps the inherited Visuals above both cuts", t => {
  const [a, b] = setup(t, false, ["abc", "def", "ghi"]);
  assign(b, "C", 1, "First");
  written(b.commands.joinRow("First1", "B", " "));
  exchange(a, b);
  assign(b, "B", 3, "Short", 2);
  assign(a, "B", 4, "Wide", 2);
  exchange(a, b);
  written(a.commands.joinRow("Short1", "Wide1", " "));
  assign(a, "B", 1, "Split", 1);
  exchange(a, b);
  written(b.commands.joinRow("Split1", "First1", " "));
  const last = b.readRow("B")?.members.at(-1);
  assert.ok(last);
  written(b.commands.joinRow("Wide1", last, " "));
  const label = "First<br>Wide<br>Short", lower = [[" ", ""], ["g", ""], ["hi", ""]];
  const before = [["abc", ""], ["d e f", label], ...lower];
  assert.deepEqual(exchange(a, b), before);
  assign(a, "B", 3, "New", 1);
  const after = [["abc", ""], ["d", label], [" e", "New"], [" f", ""], ...lower];
  assert.deepEqual(exchange(a, b), after);
  written(a.commands.undo());
  assert.deepEqual(exchange(a, b), before);
  written(a.commands.redo());
  assert.deepEqual(exchange(a, b), after);
});

test("Reassigning a competing Visual keeps both halves with the original row", t => {
  const [a, b] = setup(t, false, ["abc", "def"], " / ");
  assign(b, "A", 2, "Top");
  written(b.commands.joinRow("A", "Top1", " "));
  exchange(a, b);
  assign(a, "Top1", 1, "Small");
  assign(b, "Top1", 2, "Wide");
  const before = [["", "Small"], ["ab", "Wide"], [" c / def", "Top"]];
  assert.deepEqual(exchange(a, b), before);
  assign(b, "Wide1", 1, "Desk");
  const after = [["", "Small"], ["a", "Desk"], ["b", "Wide"], [" c / def", "Top"]];
  assert.deepEqual(exchange(a, b), after);
  written(b.commands.undo());
  assert.deepEqual(exchange(a, b), before);
  written(b.commands.redo());
  assert.deepEqual(exchange(a, b), after);
});

test("Splitting a Visual that overlaps another author's cut retains the entire separator", t => {
  const [a, b] = setup(t, false, ["abc", "def"], " / ");
  assign(b, "A", 8, "End", 8);
  exchange(a, b);
  assign(a, "A", 1, "First");
  assign(b, "A", 7, "Middle", 1);
  written(b.commands.insertAdjacentBeat("Middle2", "below"));
  assign(b, "Middle1", 4, "New");
  const upper = [["a", "First"], ["", ""]];
  const lower = [[" d", "Middle"], ["e", ""], ["", ""], ["f", ""]];
  const before = [...upper, ["bc /", "New"], ...lower];
  assert.deepEqual(exchange(a, b), before);
  assign(b, "New1", 1, "Next", 1);
  const after = [...upper, ["b", "New"], ["c /", ""], ...lower];
  assert.deepEqual(exchange(a, b), after);
  written(b.commands.undo());
  assert.deepEqual(exchange(a, b), before);
  written(b.commands.redo());
  assert.deepEqual(exchange(a, b), after);
});

test("Joining the second of two Visuals preserves the first one's links", t => {
  const [a, b] = setup(t, false, ["abc", "def", "ghi"], " / ");
  written(a.commands.joinRow("C", "B", " "));
  assign(a, "A", 3, "Top", 1);
  exchange(a, b);
  assign(a, "Top2", 3, "Middle", 1);
  assign(b, "Top2", 1, "Left");
  exchange(a, b);
  assign(b, "Top2", 1, "Desk");
  const end = b.readRow("Top2")?.members.at(-1);
  assert.ok(end);
  written(b.commands.joinRow("Middle2", end, ""));
  written(b.commands.joinRow("Middle1", "Left1", ""));
  compareJoin(a, b, "Top2");
});

function compareJoin(a: RestoreTestSession, b: RestoreTestSession, id: string) {
  const before = exchange(a, b);
  const doc: FlowDoc = { rows: a.document().rows, comments: [] };
  const previous = doc.rows[doc.rows.findIndex(row => row.id === id) - 1];
  const into = previous && a.readRow(previous.id)?.members.at(-1);
  assert.ok(into);
  const result = joinWithPrevious(doc, id, { ...createFlowLoadRuntime().ports, operations: { id: "join", by: stamp.by } });
  assert.ok(result && "rows" in result);
  const join = result.ops?.find(op => op.kind === "join");
  assert.ok(join);
  const after = result.rows.map(row => [row.audioText || "", row.visualText || ""]);
  written(a.commands.joinRow(id, into, join.glue));
  assert.deepEqual(exchange(a, b), after);
  written(a.commands.undo());
  assert.deepEqual(exchange(a, b), before);
  written(a.commands.redo());
  assert.deepEqual(exchange(a, b), after);
}

for (const format of [1, 2] as const) test("A peer's empty split between two cuts leaves the remaining narration movable after upgrading format " + format, t => {
  const [a, b] = setup(t, false, ["zabc", "def", "end"], " / ", [], format);
  assign(a, "A", 2, "Top", 1);
  assign(b, "A", 5, "Middle", 2);
  exchange(a, b);
  assign(b, "Middle1", 1, "One");
  assign(a, "Middle1", 2, "Two", 1);
  exchange(a, b);
  written(a.commands.moveBlocks([{ kind: "beat", id: "Two2" }], { kind: "beat", id: "C" }));
  const upper = [["z", ""], ["a", "Top"], ["", ""], ["b", "One"], ["", "Two"]];
  const rest = [[" ", ""], ["end", ""]];
  const before = [...upper, ["c", "Middle"], ["/ def", ""], ...rest];
  assert.deepEqual(exchange(a, b), before);
  written(a.commands.moveBlocks([{ kind: "beat", id: "Middle2" }], { kind: "beat", id: "Middle1" }));
  replayJoined(a, b, before, [...upper, ["/ def", ""], ["c", "Middle"], ...rest]);
});

for (const rev of [false, true]) {
  const check = (name: string, run: (t: TestContext) => void) => test(name + " / reversed IDs " + rev, run);
  function displacedCut(t: TestContext) {
    const [a, b] = setup(t, rev, ["ghi"]);
    assign(a, "A", 1, "One", 1);
    assign(a, "One1", 1, "Two", 1);
    exchange(a, b);
    assign(a, "A", 1, "Blank", 1);
    written(b.commands.joinRow("Two1", "One1", " "));
    assign(b, "One1", 1, "Lamp");
    exchange(a, b);
    return [a, b] as const;
  }

  for (const action of ["Enter", "insert", "move"]) check("Append past a displaced Visual cut with " + action, t => {
    const [a, b] = displacedCut(t);
    const upper = [["g", ""], ["h", "Lamp"]], blank = ["", ""], lower = [" i", ""];
    const before = [...upper, blank, lower];
    assert.deepEqual(exchange(a, b), before);
    const members = a.readRow("One1")?.members;
    assert.equal(members?.length, 3);
    let last = "Blank1";
    if (action === "move") {
      written(a.commands.moveBlocks([{ kind: "beat", id: last }], null));
    } else if (action === "insert") {
      const result = a.commands.insertAdjacentBeat("One1", "below");
      assert.equal(result.kind, "written");
      last = result.created;
    } else {
      assign(a, "One1", 2, "End", 2);
      last = "End1";
    }
    const top = action === "move" ? upper : [...upper, blank];
    const after = [...top, lower, blank];
    const first = action === "move" ? ["A", "Lamp1"] : ["A", "Lamp1", "Blank1"];
    assert.deepEqual(a.document().rows.map(row => row.id), [...first, "One1", last]);
    assert.deepEqual(a.readRow("One1")?.members, members);
    written(b.commands.typeText(anchor(b, 1, 1, "Lamp1"), "X", {}));
    const typed = ["hX", "Lamp"];
    const both = [upper[0], typed, ...after.slice(2)];
    assert.deepEqual(exchange(a, b), both);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [upper[0], typed, blank, lower]);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), both);
    assert.equal(a.document().rows.at(-1)?.id, last);
    assert.deepEqual(a.readRow("One1")?.members, members);
  });

  check("Moving a blank to the end keeps a peer's Visual on the separator", t => {
    const [a, b] = displacedCut(t);
    const top = [["g", ""], ["h", "Lamp"]], blank = ["", ""], lower = [" i", ""];
    const divided = [[" ", "Door"], ["i", ""]];
    const before = a.encodeState();
    const block = { kind: "beat", id: "Blank1" } as const;
    assert.deepEqual(a.commands.moveBlocks([block], { kind: "beat", id: "Lamp1" }), { kind: "refused", reason: "range" });
    assert.deepEqual(a.encodeState(), before);
    written(a.commands.moveBlocks([block], null));
    assign(b, "One1", 1, "Door");
    assert.deepEqual(exchange(a, b), [...top, ...divided, blank]);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), [...top, lower, blank]);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [...top, blank, lower]);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), [...top, blank, ...divided]);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), [...top, ...divided, blank]);
  });

  check("Competing moves past a Visual cut leave the blank rankless on winner Undo", t => {
    const [a, b] = displacedCut(t);
    const block = { kind: "beat", id: "Blank1" } as const;
    written(a.commands.moveBlocks([block], null));
    written(b.commands.moveBlocks([block], { kind: "beat", id: "A" }));
    const rows = [["g", ""], ["h", "Lamp"], [" i", ""]], blank = ["", ""];
    const merged = rev ? [...rows, blank] : [blank, ...rows];
    assert.deepEqual(exchange(a, b), merged);
    const winner = rev ? a : b;
    written(winner.commands.undo());
    assert.equal(declareNativeRoots(winner.ydoc).beats.get("Blank1")?.has("rank"), false);
    assert.deepEqual(exchange(a, b), [...rows, blank]);
    written(winner.commands.redo());
    assert.deepEqual(exchange(a, b), merged);
  });

  check("A new Visual cannot leave an empty member inside a different rejoined row", t => {
    const [a, b] = setup(t, rev, ["ghi", "def", "abc"]);
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "B", 3, "Desk", 1);
    written(a.commands.joinRow("B", "A", " "));
    written(a.commands.joinRow("Desk2", "Desk1", " "));
    const lower = ["ef  abc", "Desk"];
    const before = [["ghi d", ""], lower];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "A", 3, "New", 1);
    const after = [["g", ""], ["hi", "New"], [" d", ""], lower];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });

  check("Enter above an interrupted rejoin takes both empty members with the suffix", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 4, "Split", 4);
    assign(a, "Split1", 5, "Side", 3);
    exchange(a, b);
    written(b.commands.moveBlocks([{ kind: "beat", id: "Split1" }], { kind: "beat", id: "Side2" }));
    written(a.commands.joinRow("Side2", "Side1", " "));
    exchange(a, b);
    assign(a, "Split1", 2, "New", 1);
    const rest = [["ef", "Side"], ["/", ""], [" ", "New"], ["d", ""], [" ghi", ""]];
    const before = [["abc ", ""], ...rest];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "A", 2, "End", 2);
    const after = [["ab", ""], ["c ", ""], ...rest];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Splitting the separator after a rejoin keeps both cuts above the owner's earlier Visual", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 1, "First");
    assign(a, "A", 6, "Inner", 1);
    written(a.commands.joinRow("A", "First1", " "));
    const rest = [["c / d", "Inner"], ["ef ghi", ""]];
    const before = [["a b", "First"], ...rest];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "First1", 2, "Space", 1);
    const after = [["a", "First"], [" ", "Space"], ["b", ""], ...rest];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });

  check("Rejoining an earlier Visual leaves a moved tail separated after peer Undo", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    assign(a, "A", 5, "Mark", 4);
    written(a.commands.joinRow("C", "Mark2", " "));
    exchange(a, b);
    written(b.commands.joinRow("Mark2", "Mark1", " "));
    assign(b, "Mark1", 5, "Side", 3);
    exchange(a, b);
    written(a.commands.undo());
    exchange(a, b);
    assign(a, "Mark1", 1, "First");
    written(a.commands.moveBlocks([{ kind: "beat", id: "Side2" }], { kind: "beat", id: "Side1" }));
    const rest = [["f", ""], ["de", "Side"], ["", ""], ["ghi", ""]];
    const before = [["abc ", ""], ["/", "First"], ["  ", "Mark"], ...rest];
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.joinRow("Mark1", "First1", " "));
    const after = [["abc ", ""], ["/   ", "First<br>Mark"], ...rest];
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Assigning a Visual beside a rejoined separator keeps its label with the upper text", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 3, "Split", 3);
    assign(a, "Split1", 3, "One", 2);
    const last = a.readRow("Split1")?.members.at(-1);
    assert.ok(last);
    written(a.commands.joinRow("One1", last, " "));
    const before = [["abc", ""], [" /  ", "One"], ["def ghi", ""]];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "Split1", 2, "Last", 1);
    const after = [["abc", ""], [" ", "One"], ["/", "Last"], ["  ", ""], ["def ghi", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });

  check("An empty joined member stays with its split when a different row moved across its rank", t => {
    const [a, b] = setup(t, rev, ["ghi", "abc", "def", "jkl"], " ");
    written(a.commands.joinRow("C", "B", " / "));
    assign(a, "A", 7, "Top", 5);
    written(a.commands.moveBlocks([{ kind: "beat", id: "D" }], { kind: "beat", id: "Top2" }));
    const rest = [["bc", "Top"], ["jkl", ""], [" / def", ""]];
    const before = [["ghi a", ""], ...rest];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "A", 3, "New", 1);
    const after = [["g", ""], ["hi", "New"], [" a", ""], ...rest];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Reassigning a rejoined row keeps the next moved Visual below it", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", "jkl"]);
    assign(a, "A", 1, "First");
    written(a.commands.joinRow("C", "B", " "));
    exchange(a, b);
    assign(b, "A", 1, "Second");
    written(a.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: "D" }));
    exchange(a, b);
    written(a.commands.moveBlocks([{ kind: "beat", id: "First1" }], { kind: "beat", id: "A" }));
    exchange(a, b);
    assign(b, "B", 4, "Prefix");
    const last = b.readRow("Prefix1")?.members.at(-1);
    assert.ok(last);
    written(b.commands.joinRow("B", last, ""));
    const top = ["b", "Second"], rest = [["a", "First"], ["c", ""], ["jkl", ""]];
    const before = [top, ["def ghi", "Prefix"], ...rest];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "Prefix1", 6, "Last", 3);
    const after = [top, ["def", "Prefix"], [" gh", "Last"], ["i", ""], ...rest];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Enter stays below a moved row with an older cut at a lower rank", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", "jkl"]);
    assign(a, "A", 1, "First");
    written(a.commands.joinRow("C", "B", " "));
    exchange(a, b);
    assign(b, "A", 1, "Second");
    written(a.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: "D" }));
    exchange(a, b);
    written(a.commands.moveBlocks([{ kind: "beat", id: "First1" }], { kind: "beat", id: "A" }));
    const top = [["b", "Second"], ["def ghi", ""], ["a", "First"], ["c", ""]];
    const before = [...top, ["jkl", ""]];
    assert.deepEqual(exchange(a, b), before);
    assign(a, "A", 1, "New", 1);
    const after = [...top, ["", ""], ["jkl", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });

  check("Enter between two overlapping Visuals after peer Undo stays at the visible boundary", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " ");
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 2, "First");
    assign(a, "A", 2, "Second");
    exchange(a, b);
    assign(b, "Second1", 1, "Third");
    assign(b, "First1", 1, "Fourth");
    written(a.commands.undo());
    const top = [["a", "Fourth"], ["b", "First"]];
    const rest = [["", ""], ["c", "Third"], ["", ""], [" def", ""], [" ghi", ""]];
    const before = [...top, ...rest];
    assert.deepEqual(exchange(a, b), before);
    const result = b.commands.insertAdjacentBeat("First1", "below");
    assert.equal(result.kind, "written");
    const after = [...top, ["", ""], ...rest];
    assert.deepEqual(exchange(a, b), after);
    assert.equal(b.document().rows[2]?.id, result.created);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
    assert.equal(b.document().rows[2]?.id, result.created);
  });

  check("Enter below a displaced cut follows the cut at its owner's moved position", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", "jkl"], " / ");
    assign(a, "A", 1, "First");
    const last = a.readRow("A")?.members.at(-1);
    assert.ok(last);
    written(a.commands.joinRow("C", last, " "));
    written(b.commands.joinRow("C", "B", " "));
    assign(b, "A", 5, "Second");
    written(b.commands.moveBlocks([{ kind: "beat", id: "A" }], null));
    const top = [["", rev ? "Second" : "First"], ["a", rev ? "First" : "Second"], ["", ""], [" /", ""], ["jkl", ""], ["bc", ""]];
    const rest = rev ? [["", ""], [" def ghi", ""]] : [[" def ghi", ""]];
    const before = [...top, ...rest];
    assert.deepEqual(exchange(a, b), before);
    const cut = a.document().rows[5];
    assert.ok(cut);
    assign(a, cut.id, 2, "New", 2);
    const after = [...top, ["", ""], ...rest];
    assert.deepEqual(exchange(a, b), after);
    assert.equal(a.document().rows[6]?.id, "New1");
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const prefix of [false, true]) check("A Visual ending at a joined carrier leaves the previous labels above, prefix=" + prefix, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    function joinBelow(upper: string, lower: string) {
      const last = a.readRow(upper)?.members.at(-1);
      assert.ok(last);
      written(a.commands.joinRow(lower, last, " "));
    }
    if (prefix) {
      joinBelow("A", "C");
      assign(a, "A", 1, "First");
      assign(a, "A", 6, "Split", 6);
      assign(a, "A", 6, "Blank", 6);
      assign(a, "A", 4, "Next", 2);
      joinBelow("Next1", "Next2");
      joinBelow("First1", "A");
      joinBelow("First1", "Next1");
    } else {
      assign(a, "A", 3, "End", 3);
      assign(a, "A", 1, "Start", 1);
      joinBelow("Start1", "End1");
    }
    const before = prefix ? [["a bc  /  d", "First<br>Next"], ["", ""], ["ef ghi", ""]]
      : [["a", ""], ["bc  / def", ""], ["ghi", ""]];
    assert.deepEqual(exchange(a, b), before);
    assign(b, prefix ? "First1" : "Start1", prefix ? 4 : 2, "New", 1);
    const after = prefix ? [["a", "First<br>Next"], [" bc", "New"], ["  /  d", ""], ["", ""], ["ef ghi", ""]]
      : [["a", ""], ["b", ""], ["c", "New"], ["  / def", ""], ["ghi", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const from of [0, 1]) check("An earlier Visual joined elsewhere leaves the new selection in place, from=" + from, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", "end"], " / ");
    assign(a, "A", 1, "First");
    written(a.commands.moveBlocks([{ kind: "beat", id: "First1" }], { kind: "beat", id: "D" }));
    written(a.commands.joinRow("First1", "C", " "));
    assign(a, "A", 1, "Second");
    written(a.commands.joinRow("A", "Second1", " "));
    exchange(a, b);
    assign(b, "C", 1, "Third");
    const below = [["g", "Third"], ["hi a", "First"], ["end", ""]];
    const before = [["b c / def", "Second"], ...below];
    assert.deepEqual(exchange(a, b), before);
    assign(a, "Second1", from + 1, "Next", from);
    const upper = from ? [["b", "Second"], [" ", "Next"], ["c / def", ""]] : [["b", "Next"], [" c / def", "Second"]];
    const after = [...upper, ...below];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    const joined = [["ghi a", "First"], ["end", ""]];
    assert.deepEqual(exchange(a, b), [...upper, ...joined]);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [["b c / def", "Second"], ...joined]);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const visual of [false, true]) check("An empty tail from the upper split stays out of the lower row, visual=" + visual, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "B", 2, "Desk", 1);
    if (visual) assign(a, "Desk2", 2, "Space", 1);
    written(a.commands.joinRow("B", "A", " "));
    written(a.commands.joinRow("Desk1", "C", " "));
    const below = visual ? [["f", ""], [" ", "Space"], ["ghi", ""]] : [["f ghi", ""]];
    const before = [["abc d e", "Desk"], ...below];
    assert.deepEqual(exchange(a, b), before);
    assign(a, "A", 1, "Split", 1);
    const after = [["a", "Desk"], ["bc d e", ""], ...below];
    assert.deepEqual(exchange(a, b), after);
    const point = b.anchorProjectedCaret("Desk2", false, 1);
    assert.ok(point);
    written(b.commands.typeText(point, "X", {}));
    const edited = visual ? [["fX", ""], [" ", "Space"], ["ghi", ""]] : [["fX ghi", ""]];
    assert.deepEqual(exchange(a, b), [...after.slice(0, 2), ...edited]);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [before[0], ...edited]);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), [...after.slice(0, 2), ...edited]);
  });
  for (const to of [1, 3, 4]) check("Dividing a Visual above an interrupted rejoin leaves the remainder below, end=" + to, t => {
    const [a, b] = setup(t, rev, ["abcdef", "xyz", "mno"]);
    assign(a, "A", 4, "Lamp");
    exchange(a, b);
    written(a.commands.joinRow("A", "Lamp1", " "));
    written(b.commands.moveBlocks([{ kind: "beat", id: "C" }], { kind: "beat", id: "A" }));
    const below = [["mno", ""], ["ef", ""], ["xyz", ""]];
    const before = [["abcd", "Lamp"], ...below];
    assert.deepEqual(exchange(a, b), before);
    assign(a, "Lamp1", to, "Desk", 1);
    const suffix = to === 1 ? [["bcd", ""]] : to === 3 ? [["bc", "Desk"], ["d", ""]] : [["bcd", "Desk"]];
    const after = [["a", "Lamp"], ...suffix, ...below];
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), [["a ef", "Lamp"], ...suffix, ["xyz", ""], ["mno", ""]]);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const movePrefix of [false, true]) check("A new Visual respects an interrupted rejoin, move prefix=" + movePrefix, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    assign(a, "A", 1, "First");
    exchange(a, b);
    written(a.commands.joinRow("A", "First1", " "));
    written(b.commands.moveBlocks([{ kind: "beat", id: movePrefix ? "First1" : "C" }],
      { kind: "beat", id: movePrefix ? "C" : "A" }));
    const neighbours = [["a", "First"], ["ghi", ""]];
    const order = (middle: string[][]) => movePrefix ? [...middle, ...neighbours] : [...neighbours, ...middle];
    const before = order([["bc / def", ""]]);
    assert.deepEqual(exchange(a, b), before);
    assign(a, "A", 3, "Next", 1);
    const after = order([["b", ""], ["c ", "Next"], ["/ def", ""]]);
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Moving a split past its sibling keeps the next assignment together after rejoining", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 3, "Split", 3);
    assign(a, "A", 2, "Next", 1);
    const upper = [["a", ""], ["b", "Next"]];
    assert.deepEqual(exchange(a, b), [...upper, ["c", ""], [" / def ghi", ""]]);
    written(a.commands.moveBlocks([{ kind: "beat", id: "Next2" }], null));
    assert.deepEqual(exchange(a, b), [...upper, [" / def ghi", ""], ["c", ""]]);
    const last = b.readRow("Split1")?.members.at(-1);
    assert.ok(last);
    written(b.commands.joinRow("Next2", last, " "));
    const before = [...upper, [" / def ghi c", ""]];
    assert.deepEqual(exchange(a, b), before);
    assign(a, "Split1", 8, "Last", 5);
    const after = [...upper, [" / de", ""], ["f g", "Last"], ["hi c", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });

  for (const seam of [2, 4, 6]) for (const above of [false, true]) {
    check("Move a Visual's remainder past a concurrent split, seam=" + seam + ", above=" + above, t => {
      const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
      written(a.commands.joinRow("C", "B", " "));
      assign(a, "A", seam, "Split", seam);
      exchange(a, b);
      assign(b, "Split1", 8 - seam, "Tail", 8 - seam);
      const last = a.readRow("A")?.members.at(-1);
      assert.ok(last);
      written(a.commands.joinRow("Split1", last, seam === 2 ? " " : ""));
      exchange(a, b);
      assign(b, "A", 2, "Next", 1);
      const top = [["a", ""], ["b", "Next"]], middle = [seam === 2 ? " c / de" : "c / de", ""], end = ["f ghi", ""];
      const before = [...top, middle, end];
      assert.deepEqual(exchange(a, b), before);
      written(a.commands.moveBlocks([{ kind: "beat", id: "Next2" }], above ? { kind: "beat", id: "A" } : null));
      const after = above ? [middle, ...top, end] : [...top, end, middle];
      assert.deepEqual(exchange(a, b), after);
      written(a.commands.undo());
      assert.deepEqual(exchange(a, b), before);
      written(a.commands.redo());
      assert.deepEqual(exchange(a, b), after);
    });
  }
  check("Typing at the same boundary as Enter survives both writers' history", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 3, "Visual", 1);
    const rest = [["bc", "Visual"], [" / def ghi", ""]];
    assert.deepEqual(exchange(a, b), [["a", ""], ...rest]);
    const at = b.anchorProjectedCaret("A", false, 1);
    assert.ok(at);
    written(a.commands.insertAdjacentBeat("A", "below"));
    written(b.commands.typeText(at, "X", {}));
    const both = exchange(a, b);
    assert.deepEqual(both, both[0]?.[0] === "aX" ? [["aX", ""], ["", ""], ...rest] : [["a", ""], ["X", ""], ...rest]);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [["aX", ""], ...rest]);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), both);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), [["a", ""], ["", ""], ...rest]);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), both);
  });
  check("Enter below a new Visual when a peer has moved its rejoined owner", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    written(a.commands.moveBlocks([{ kind: "beat", id: "A" }], null));
    assign(a, "A", 1, "First");
    written(a.commands.joinRow("A", "First1", " "));
    assign(a, "First1", 2, "Tail", 2);
    exchange(a, b);
    assign(a, "First1", 1, "Second");
    written(b.commands.moveBlocks([{ kind: "beat", id: "First1" }], { kind: "beat", id: "C" }));
    const top = [["def", ""], ["a", "Second"]], rest = [[" ", "First"], ["ghi", ""], ["bc", ""]];
    assert.deepEqual(exchange(a, b), [...top, ...rest]);
    assign(a, "Second1", 1, "Blank", 1);
    const after = [...top, ["", ""], ...rest];
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [...top, ...rest]);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Rejoining above another Visual keeps a blank between the two split tails", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 1, "First");
    assign(a, "A", 6, "Tail", 6);
    assign(a, "A", 6, "Blank", 6);
    const tail = [["", ""], ["ef ghi", ""]];
    assert.deepEqual(exchange(a, b), [["a", "First"], ["bc / d", ""], ...tail]);
    assign(b, "A", 4, "Next", 2);
    written(b.commands.joinRow("Next2", "Next1", " "));
    const rest = [[" /  d", "Next"], ...tail];
    const before = [["a", "First"], ["bc", ""], ...rest];
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.joinRow("A", "First1", " "));
    const after = [["a bc", "First"], ...rest];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const to of [1, 3]) check("Divide plain text before a rejoined Visual, end=" + to, t => {
    const [a, b] = setup(t, rev, ["abc", "def"]);
    assign(a, "B", 1, "Desk");
    written(a.commands.joinRow("B", "Desk1", " "));
    written(a.commands.joinRow("Desk1", "A", " "));
    assert.deepEqual(exchange(a, b), [["abc d ef", "Desk"]]);
    const point = b.anchorProjectedCaret("A", false, 8);
    assert.ok(point);
    written(b.commands.typeText(point, "X", {}));
    assign(a, "A", to, "Screen", 1);
    const after = (suffix: string) => to === 1 ? [["a", "Desk"], ["bc d ef" + suffix, ""]]
      : [["a", "Desk"], ["bc", "Screen"], [" d ef" + suffix, ""]];
    assert.deepEqual(exchange(a, b), after("X"));
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [["abc d efX", "Desk"]]);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after("X"));
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), after(""));
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after("X"));
  });
  for (const middle of [false, true]) check("Divide an earlier Visual remainder before a rejoin, middle=" + middle, t => {
    const [a, b] = setup(t, rev, middle ? ["def", "abc", "ghi"] : ["def", "ghi"]);
    const later = middle ? "C" : "B";
    assign(a, later, middle ? 2 : 1, "Desk");
    written(a.commands.joinRow(later, "Desk1", " "));
    assign(a, "A", 1, "Door");
    if (middle) compareJoin(a, b, "B");
    compareJoin(a, b, "Desk1");
    const before = middle ? "ef abc gh i" : "ef g hi";
    const door = ["d", "Door"];
    assert.deepEqual(exchange(a, b), [door, [before, "Desk"]]);
    const point = b.anchorProjectedCaret("A", false, before.length);
    assert.ok(point);
    written(b.commands.typeText(point, "X", {}));
    assign(a, "A", middle ? 2 : 1, "Screen", 1);
    const after = (suffix: string) => middle ? [door, ["e", "Desk"], ["f", "Screen"], [" abc gh i" + suffix, ""]]
      : [door, ["e", "Desk"], ["f g hi" + suffix, ""]];
    assert.deepEqual(exchange(a, b), after("X"));
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [door, [before + "X", "Desk"]]);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after("X"));
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), after(""));
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after("X"));
  });
  for (const seam of [false, true]) check("Enter in a moved rejoin keeps empty tails together on reassignment, seam=" + seam, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", "end"]);
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "B", 5, "Desk");
    written(a.commands.joinRow("Desk1", "A", " "));
    const into = a.readRow("A")?.members.at(-1);
    assert.ok(into);
    const glue = seam ? " / " : " ";
    written(a.commands.joinRow("B", into, glue));
    const at = seam ? 9 : 5, text = "abc def g" + glue + "hi";
    const bytes = a.encodeState();
    assert.deepEqual(tryAssignment(a, "A", at, "Split", at), { kind: "refused", reason: "range" });
    assert.deepEqual(a.encodeState(), bytes);
    written(a.commands.moveBlocks([{ kind: "beat", id: "A" }], null));
    const end = ["end", ""];
    assert.deepEqual(exchange(a, b), [end, [text, "Desk"]]);
    assign(a, "A", at, "Split", at);
    const upper = [text.slice(0, at), "Desk"];
    const split = [end, upper, [text.slice(at), ""]];
    assert.deepEqual(exchange(a, b), split);
    const to = text.length - at - 2;
    assign(b, "Split1", to, "Window", 1);
    const after = [end, upper, [text.slice(at, at + 1), ""], [text.slice(at + 1, -2), "Window"], ["hi", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), split);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [end, [text, "Desk"]]);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), split);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const action of ["assign", "interrupt", "compete", "unjoin source"]) check("Move above a Visual with tied split tails below, " + action, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", ""], " / ");
    assign(a, "C", 2, "Lamp");
    if (action === "compete") {
      written(a.commands.moveBlocks([{ kind: "beat", id: "C" }], null));
      written(a.commands.removeRows(["D"]));
    }
    assign(a, "Lamp1", 1, "Desk");
    written(a.commands.joinRow("Lamp1", "Desk1", " "));
    written(a.commands.joinRow("Desk1", "B", " "));
    exchange(a, b);
    assign(b, "A", 1, "Door");
    exchange(a, b);
    assign(a, "A", 5, "Tail", 5);
    const door = ["a", "Door"], upper = ["bc / ", "Desk<br>Lamp"], blank = ["", ""], last = ["i", ""];
    const tail = [["def g h", ""], last, ...(action === "compete" ? [] : [blank])];
    const before = [door, upper, ...tail], moved = [upper, door, ...tail];
    assert.deepEqual(exchange(a, b), before);
    const members = a.readRow("Tail1")?.members;
    assert.equal(members?.length, 4);
    const move = (writer: RestoreTestSession) =>
      written(writer.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: "Door1" }));
    move(a);
    assert.deepEqual(a.readRow("Tail1")?.members, members);
    if (action === "compete") {
      move(b);
      assert.deepEqual(exchange(a, b), moved);
      const winner = rev ? a : b;
      written(winner.commands.undo());
      assert.equal(declareNativeRoots(winner.ydoc).beats.get("A")?.has("rank"), false);
      assert.deepEqual(exchange(a, b), before);
      written(winner.commands.redo());
      assert.deepEqual(exchange(a, b), moved);
    } else if (action === "unjoin source") {
      const source = b.readRow("A")?.members.at(-2);
      assert.ok(source);
      written(b.commands.unjoinRow(source));
      const both = [upper, blank, door, ...tail];
      assert.deepEqual(exchange(a, b), both);
      assert.deepEqual(a.readRow("Tail1")?.members, members);
      written(a.commands.undo());
      assert.deepEqual(exchange(a, b), [door, upper, ["def g", ""], [" h", ""], last, blank]);
      written(b.commands.undo());
      assert.deepEqual(exchange(a, b), before);
      written(a.commands.redo());
      assert.deepEqual(exchange(a, b), moved);
      written(b.commands.redo());
      assert.deepEqual(exchange(a, b), both);
    } else if (action === "interrupt") {
      const cut = members?.[2];
      assert.ok(cut);
      written(b.commands.unjoinRow(cut));
      written(b.commands.moveBlocks([{ kind: "beat", id: "D" }], { kind: "beat", id: cut }));
      const apart = [["def g", ""], blank, [" h", ""], last];
      assert.deepEqual(exchange(a, b), [upper, door, ...apart]);
      written(a.commands.undo());
      assert.deepEqual(exchange(a, b), [door, upper, ...apart]);
      written(b.commands.undo());
      assert.deepEqual(exchange(a, b), [door, upper, ["def g", ""], [" h", ""], last, blank]);
      written(b.commands.undo());
      assert.deepEqual(exchange(a, b), before);
      written(a.commands.redo());
      assert.deepEqual(exchange(a, b), moved);
      written(b.commands.redo());
      assert.deepEqual(exchange(a, b), [upper, door, ["def g", ""], [" h", ""], last, blank]);
      written(b.commands.redo());
      assert.deepEqual(exchange(a, b), [upper, door, ...apart]);
    } else {
      assert.deepEqual(exchange(a, b), moved);
      assign(b, "Tail1", 5, "Window", 2);
      const after = [upper, door, ["de", ""], ["f g", "Window"], [" h", ""], last, blank];
      assert.deepEqual(exchange(a, b), after);
      written(b.commands.undo());
      assert.deepEqual(exchange(a, b), moved);
      written(a.commands.undo());
      assert.deepEqual(exchange(a, b), before);
      written(a.commands.redo());
      assert.deepEqual(exchange(a, b), moved);
      written(b.commands.redo());
      assert.deepEqual(exchange(a, b), after);
    }
  });
  for (const middle of [false, true]) check("Move a Visual before the remainder without moving its sources, middle=" + middle, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], middle ? " " : " / ");
    if (middle) {
      written(a.commands.joinRow("C", "B", " "));
      assign(a, "A", 6, "Screen", 4);
      assign(a, "Screen2", 3, "Desk");
      assign(a, "Desk1", 3, "Blank", 3);
    } else {
      assign(a, "A", 1, "Desk");
      assign(a, "A", 6, "Door");
    }
    const target = middle ? "Screen2" : "A";
    const top = middle ? [["abc ", ""], ["de", "Screen"]] : [];
    const desk = middle ? ["f g", "Desk"] : ["a", "Desk"], other = middle ? ["", ""] : ["bc / d", "Door"];
    const tail = (text: string) => middle ? [["hi" + text, ""]] : [["ef" + text, ""], ["ghi", ""]];
    const before = (text: string) => [...top, desk, other, ...tail(text)];
    const after = (text: string) => [...top, other, desk, ...tail(text)];
    assert.deepEqual(exchange(a, b), before(""));
    const members = a.readRow(target)?.members;
    assert.ok(members);
    const roots = declareNativeRoots(a.ydoc);
    const ranks = () => members.slice(0, -1).map(id => roots.beats.get(id)?.get("rank"));
    const original = ranks();
    const point = b.anchorProjectedCaret(target, false, 2);
    assert.ok(point);
    written(b.commands.typeText(point, "X", {}));
    written(a.commands.moveBlocks([{ kind: "beat", id: "Desk1" }], { kind: "beat", id: target }));
    assert.deepEqual(exchange(a, b), after("X"));
    assert.deepEqual(a.readRow(target)?.members, members);
    assert.deepEqual(ranks(), original);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before("X"));
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after("X"));
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), after(""));
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after("X"));
  });
  for (const direct of [false, true]) check("Insert a blank before a rejoined Visual remainder, direct=" + direct, t => {
    const [a, b] = setup(t, rev, ["abc", "def"]);
    assign(a, "B", 1, "Desk");
    written(a.commands.joinRow("B", "Desk1", " "));
    written(a.commands.joinRow("Desk1", "A", " "));
    assign(a, "A", 6, "Door");
    const upper = ["abc d ", "Door"], lower = ["ef", "Desk"];
    assert.deepEqual(exchange(a, b), [upper, lower]);
    const order = () => ["Door1", "A"].map(id => a.readRow(id)?.members);
    const before = order();
    const point = b.anchorProjectedCaret("A", false, 1);
    assert.ok(point);
    written(b.commands.typeText(point, "X", {}));
    if (direct) written(a.commands.insertAdjacentBeat("A", "above"));
    else assign(a, "Door1", 6, "Blank", 6);
    const edited = ["eXf", "Desk"], blank = ["", ""];
    assert.deepEqual(exchange(a, b), [upper, blank, edited]);
    assert.deepEqual(order(), before);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [upper, edited]);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), [upper, blank, edited]);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), [upper, blank, lower]);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), [upper, blank, edited]);
    const id = a.document().rows[1]?.id;
    const at = id && a.anchorProjectedCaret(id, false, 0);
    assert.ok(at);
    written(a.commands.typeText(at, "New", {}));
    assert.deepEqual(exchange(a, b), [upper, ["New", ""], edited]);
    assert.deepEqual(order(), before);
  });
  for (const prefix of [true, false]) check("Divide a rejoined Visual beside its separator, prefix=" + prefix, t => {
    const [a, b] = setup(t, rev, ["abc", "def"]);
    assign(a, "B", prefix ? 1 : 2, "Desk");
    written(a.commands.joinRow("B", "Desk1", " "));
    written(a.commands.joinRow("Desk1", "A", " "));
    const before = prefix ? "abc d ef" : "abc de f";
    assert.deepEqual(exchange(a, b), [[before, "Desk"]]);
    const point = b.anchorProjectedCaret("A", false, before.length);
    assert.ok(point);
    written(b.commands.typeText(point, "X", {}));
    if (prefix) assign(a, "A", 6, "Screen");
    else assign(a, "A", 5, "Screen", 3);
    const after = (suffix: string) => prefix ? [["abc d ", "Screen"], ["ef" + suffix, "Desk"]]
      : [["abc", "Desk"], [" d", "Screen"], ["e f" + suffix, ""]];
    assert.deepEqual(exchange(a, b), after("X"));
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [[before + "X", "Desk"]]);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after("X"));
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), after(""));
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after("X"));
  });
  check("Reassign the last word before a carried separator without exposing an empty tail", t => {
    const [a, b] = setup(t, rev, ["ab", "cdefgh"]);
    assign(a, "B", 3, "Desk");
    written(a.commands.joinRow("B", "Desk1", " "));
    written(a.commands.joinRow("Desk1", "A", " "));
    assign(a, "A", 4, "Screen", 2);
    const upper = [["ab", "Desk"], [" c", "Screen"]];
    const before = [...upper, ["de fgh", ""]];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "Screen2", 2, "Window", 1);
    const after = [...upper, ["d", ""], ["e", "Window"], [" fgh", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const label of ["", "Window"]) check("Keep the entire rejoined separator on the new row, Visual=" + label, t => {
    const [a, b] = setup(t, rev, ["def", "ghi"]);
    assign(a, "A", 2, "Door", 1);
    assign(a, "B", 1, "Desk");
    written(a.commands.joinRow("Door2", "Door1", " "));
    written(a.commands.joinRow("Desk1", "Door2", " "));
    written(a.commands.joinRow("B", "Desk1", " "));
    const before = [["d", ""], ["e f g hi", "Door<br>Desk"]];
    assert.deepEqual(exchange(a, b), before);
    const bytes = a.encodeState();
    assert.deepEqual(tryAssignment(a, "Door1", 5, "Window", 0), { kind: "refused", reason: "range" });
    assert.deepEqual(a.encodeState(), bytes);
    const point = b.anchorProjectedCaret("Door1", false, 8);
    assert.ok(point);
    written(b.commands.typeText(point, "X", {}));
    assign(a, "Door1", label ? 8 : 5, label || "Split", 5);
    const after = (suffix: string) => [["d", ""], ["e f g", "Door<br>Desk"], [" hi" + suffix, label]];
    assert.deepEqual(exchange(a, b), after("X"));
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [["d", ""], ["e f g hiX", "Door<br>Desk"]]);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after(""));
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after("X"));
  });
  for (const above of [true, false]) check("Redo a peer move after Enter before a rejoined separator, above=" + above, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", "end"]);
    assign(a, "C", 1, "Desk");
    written(b.commands.moveBlocks([{ kind: "beat", id: "C" }], above ? { kind: "beat", id: "B" } : null));
    exchange(a, b);
    written(a.commands.joinRow("C", "Desk1", " / "));
    written(a.commands.joinRow("Desk1", "B", " "));
    const start = ["abc", ""], end = ["end", ""];
    const before = [start, ["def g / hi", "Desk"], end];
    assert.deepEqual(exchange(a, b), before);
    const bytes = a.encodeState();
    assert.deepEqual(tryAssignment(a, "B", 5, "Split", 5), { kind: "refused", reason: "range" });
    assert.deepEqual(a.encodeState(), bytes);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    assign(a, "B", 5, "Split", 5);
    const lower = [" / hi", ""], split = [start, ["def g", "Desk"], lower, end];
    assert.deepEqual(exchange(a, b), split);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), split);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), split);
    assign(a, "B", 1, "Next", 1);
    assert.deepEqual(exchange(a, b), [start, ["d", "Desk"], ["ef g", ""], lower, end]);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), split);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), split);
  });
  check("A partial separator must stay with its rejoined Visual", t => {
    const [a, b] = setup(t, rev, ["abc", "def"]);
    assign(a, "B", 1, "Desk");
    written(a.commands.joinRow("B", "Desk1", " / "));
    written(a.commands.joinRow("Desk1", "A", " "));
    const before = exchange(a, b), bytes = a.encodeState();
    assert.deepEqual(before, [["abc d / ef", "Desk"]]);
    assert.deepEqual(tryAssignment(a, "A", 7, "Screen", 4), { kind: "refused", reason: "range" });
    assert.deepEqual(a.encodeState(), bytes);
    assert.deepEqual(exchange(a, b), before);
  });
  for (const displaced of [false, true]) check("Protect the rejoined Visual at a crossing cut, displaced=" + displaced, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    assign(a, "C", 1, "Desk");
    if (displaced) written(b.commands.moveBlocks([{ kind: "beat", id: "C" }], { kind: "beat", id: "B" }));
    exchange(a, b);
    written(a.commands.joinRow("C", "Desk1", " "));
    written(a.commands.joinRow("Desk1", "B", " "));
    const before = exchange(a, b), bytes = a.encodeState();
    assert.deepEqual(before, [["abc", ""], ["def g hi", "Desk"]]);
    const result = displaced ? tryAssignment(a, "B", 1, "Blank", 1) : tryAssignment(a, "B", 5, "Screen", 4);
    assert.deepEqual(result, { kind: "refused", reason: "range" });
    assert.deepEqual(a.encodeState(), bytes);
    assert.deepEqual(exchange(a, b), before);
  });
  check("Undo of identical Visual moves keeps the joined remainder together when the winning rank disappears", t => {
    const [a, b] = setup(t, rev, ["abc", "def"]);
    written(a.commands.joinRow("B", "A", " "));
    assign(a, "A", 1, "Desk");
    assign(a, "Desk1", 1, "Blank", 1);
    const desk = ["a", "Desk"], blank = ["", ""], remainder = ["bc def", ""];
    assert.deepEqual(exchange(a, b), [desk, blank, remainder]);
    for (const writer of [a, b]) {
      written(writer.commands.moveBlocks([{ kind: "beat", id: "Desk1" }], { kind: "beat", id: "A" }));
    }
    const moved = [blank, desk, remainder], winner = rev ? a : b;
    assert.deepEqual(exchange(a, b), moved);
    written(winner.commands.undo());
    assert.equal(declareNativeRoots(winner.ydoc).beats.get("Desk1")?.has("rank"), false);
    assert.deepEqual(exchange(a, b), moved);
    written(winner.commands.redo());
    assert.deepEqual(exchange(a, b), moved);
  });
  for (const direct of [false, true]) check("Move a Visual below an inserted blank while a peer types, direct=" + direct, t => {
    const [a, b] = setup(t, rev, ["abc", "def"]);
    written(a.commands.joinRow("B", "A", " "));
    assign(a, "A", 1, "Desk");
    if (direct) written(a.commands.insertAdjacentBeat("A", "above"));
    else assign(a, "Desk1", 1, "Blank", 1);
    const visual = ["a", "Desk"], blank = ["", ""], rest = ["bc def", ""], edited = ["bc dXef", ""];
    assert.deepEqual(exchange(a, b), [visual, blank, rest]);
    const point = b.anchorProjectedCaret("A", false, 4);
    assert.ok(point);
    written(b.commands.typeText(point, "X", {}));
    written(a.commands.moveBlocks([{ kind: "beat", id: "Desk1" }], { kind: "beat", id: "A" }));
    assert.deepEqual(exchange(a, b), [blank, visual, edited]);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [visual, blank, edited]);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), [blank, visual, edited]);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), [blank, visual, rest]);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), [blank, visual, edited]);
  });
  check("Move a blank above a joined remainder whose cut precedes its first member", t => {
    const [a, b] = setup(t, rev, ["abc", "ghi", ""]);
    const blank = { kind: "beat", id: "C" } as const, owner = { kind: "beat", id: "A" } as const;
    written(a.commands.joinRow("B", "A", " "));
    exchange(a, b);
    written(a.commands.moveBlocks([blank], owner));
    assign(a, "A", 1, "Desk");
    written(a.commands.moveBlocks([{ kind: "beat", id: "Desk1" }], blank));
    written(b.commands.moveBlocks([owner], null));
    const visual = ["a", "Desk"], empty = ["", ""], rest = ["bc ghi", ""];
    assert.deepEqual(exchange(a, b), [visual, empty, rest]);
    written(a.commands.moveBlocks([blank], null));
    assert.deepEqual(exchange(a, b), [visual, rest, empty]);
    const point = b.anchorProjectedCaret("A", false, 1);
    assert.ok(point);
    written(b.commands.typeText(point, "X", {}));
    written(a.commands.moveBlocks([blank], owner));
    const edited = ["bXc ghi", ""];
    assert.deepEqual(exchange(a, b), [visual, empty, edited]);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [visual, edited, empty]);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), [visual, empty, edited]);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), [visual, empty, rest]);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), [visual, empty, edited]);
  });
  for (const peer of ["type", "swap"] as const) check("Move the middle of nested Visuals down while a peer acts, " + peer, t => {
    const [a, b] = setup(t, rev, ["def"]);
    assign(a, "A", 2, "Desk");
    assign(a, "Desk1", 1, "First");
    const first = ["d", "First"], middle = ["e", "Desk"], last = ["f", ""], edited = ["eX", "Desk"];
    const initial = [first, middle, last], moved = [first, last, middle];
    assert.deepEqual(exchange(a, b), initial);
    if (peer === "swap") written(b.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: "Desk1" }));
    else {
      const point = b.anchorProjectedCaret("Desk1", false, 1);
      assert.ok(point);
      written(b.commands.typeText(point, "X", {}));
    }
    written(a.commands.moveBlocks([{ kind: "beat", id: "Desk1" }], null));
    assert.deepEqual(a.document().rows.map(row => [row.audioText, row.visualText || ""]), moved);
    const merged = peer === "swap" ? moved : [first, last, edited];
    assert.deepEqual(exchange(a, b), merged);
    if (peer === "type") {
      written(a.commands.undo());
      assert.deepEqual(exchange(a, b), [first, edited, last]);
      written(a.commands.redo());
      assert.deepEqual(exchange(a, b), merged);
      written(b.commands.undo());
      assert.deepEqual(exchange(a, b), moved);
      written(b.commands.redo());
      assert.deepEqual(exchange(a, b), merged);
    }
  });
  for (const prefix of [false, true]) for (const direct of [false, true]) {
    check(`Enter after a joined split survives a simultaneous move of the remainder, prefix=${prefix}, direct=${direct}`, t => {
      const [a, b] = setup(t, rev, ["abc", "def", "g"], " / ");
      assign(a, "A", 2, "Start", 2);
      if (prefix) {
        assign(a, "A", 1, "First");
        written(a.commands.joinRow("A", "First1", " "));
      }
      const tail = a.readRow("Start1")?.members.at(-1);
      assert.ok(tail);
      written(a.commands.joinRow("C", tail, " "));
      assign(a, "Start1", 5, "Desk", 4);
      const top = [prefix ? ["a b", "First"] : ["ab", ""], ["c / ", ""]];
      const desk = ["d", "Desk"], rest = ["ef g", ""], blank = ["", ""];
      assert.deepEqual(exchange(a, b), [...top, desk, rest]);
      written(b.commands.moveBlocks([{ kind: "beat", id: "Desk2" }], { kind: "beat", id: "Desk1" }));
      if (direct) written(a.commands.insertAdjacentBeat("Desk1", "above"));
      else assign(a, "Start1", 4, "Blank", 4);
      const local = [...top, blank, desk, rest], merged = [...top, blank, rest, desk];
      assert.deepEqual(a.document().rows.map(row => [row.audioText, row.visualText || ""]), local);
      assert.deepEqual(exchange(a, b), merged);
      written(a.commands.undo());
      assert.deepEqual(exchange(a, b), [...top, rest, desk]);
      written(a.commands.redo());
      assert.deepEqual(exchange(a, b), merged);
      written(b.commands.undo());
      assert.deepEqual(exchange(a, b), local);
      written(b.commands.redo());
      assert.deepEqual(exchange(a, b), merged);
    });
  }
  for (const direct of [false, true]) check("Enter beside a split Visual preserves a peer's move, direct=" + direct, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 3, "Visual", 1);
    const first = ["a", ""], visual = ["bc", "Visual"], rest = [" / def ghi", ""], blank = ["", ""];
    assert.deepEqual(exchange(a, b), [first, visual, rest]);
    written(b.commands.moveBlocks([{ kind: "beat", id: "Visual1" }], null));
    if (direct) written(a.commands.insertAdjacentBeat("A", "below"));
    else assign(a, "A", 1, "New", 1);
    assert.deepEqual(a.document().rows.map(row => [row.audioText, row.visualText || ""]), [first, blank, visual, rest]);
    const moved = [first, blank, rest, visual];
    assert.deepEqual(exchange(a, b), moved);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [first, rest, visual]);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), moved);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), [first, blank, visual, rest]);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), moved);
  });
  check("Splitting nested rejoins follows their first member even when the head sorts later", t => {
    const [a, b] = setup(t, rev, ["abc", "def"]);
    assign(b, "A", 1, "First");
    written(b.commands.moveBlocks([{ kind: "beat", id: "First1" }], { kind: "beat", id: "B" }));
    assign(b, "A", 1, "Desk");
    const remainder = b.readRow("A")?.members.at(-1);
    assert.ok(remainder);
    written(b.commands.joinRow("First1", remainder, " "));
    written(b.commands.joinRow("A", "Desk1", " "));
    assign(b, "Desk1", 1, "Top");
    written(b.commands.joinRow("Desk1", "Top1", " "));
    const label = "Top<br>Desk<br>First";
    const before = [["b  c a", label], ["def", ""]];
    assert.deepEqual(exchange(a, b), before);
    assign(a, "Top1", 1, "New", 1);
    const after = [["b", label], ["  c a", ""], ["def", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Joining the earlier split leaves the peer's remaining boundaries in order", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    assign(b, "A", 5, "Desk", 4);
    written(a.commands.moveBlocks([{ kind: "beat", id: "A" }], null));
    exchange(a, b);
    assign(a, "A", 1, "Top");
    written(a.commands.joinRow("A", "Top1", " "));
    exchange(a, b);
    assign(a, "Top1", 3, "Left", 1);
    assign(b, "Top1", 4, "Right", 3);
    compareJoin(a, b, "Left1");
  });
  for (const visual of [false, true]) check(`A split of a rejoined row keeps older sources above the new cut, visual=${visual}`, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " ");
    written(a.commands.moveBlocks([{ kind: "beat", id: "A" }], null));
    assign(a, "A", visual ? 4 : 2, "Mid", 2);
    if (visual) written(a.commands.joinRow("A", "C", " "));
    written(a.commands.joinRow("Mid1", "B", " "));
    if (!visual) written(a.commands.joinRow("A", "C", " "));
    const suffix = visual ? [["def", ""]] : [];
    const end = visual ? " c " : " c def";
    const label = visual ? "Mid" : "";
    const before = [["ghi ab" + end, label], ...suffix];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "C", 6, "New", 4);
    const after = [["ghi ", label], ["ab", "New"], [end, ""], ...suffix];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const from of [0, 2]) check(`Assigning across a rejoined Visual after peer moves, from=${from}`, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " ");
    assign(a, "A", 3, "Desk");
    written(a.commands.joinRow("A", "Desk1", " "));
    written(b.commands.moveBlocks([{ kind: "beat", id: "C" }], { kind: "beat", id: "A" }));
    written(b.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: "C" }));
    const before = [["ghi", ""], ["abc  def", "Desk"]];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "Desk1", from ? 4 : 5, "Part", from);
    const parts = from ? [["ab", "Desk"], ["c ", "Part"], [" def", ""]] : [["abc  ", "Part"], ["def", "Desk"]];
    const after = [["ghi", ""], ...parts];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Splitting a rejoin after Undo of simultaneous moves preserves the preceding row", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    written(a.commands.moveBlocks([{ kind: "beat", id: "C" }], { kind: "beat", id: "B" }));
    assign(a, "B", 1, "First");
    exchange(a, b);
    for (const peer of [a, b]) written(peer.commands.moveBlocks([{ kind: "beat", id: "B" }], { kind: "beat", id: "First1" }));
    exchange(a, b);
    written((rev ? a : b).commands.undo());
    assert.deepEqual(exchange(a, b), [["abc", ""], ["ghi", ""], ["d", "First"], ["ef", ""]]);
    written(a.commands.joinRow("B", "First1", " "));
    const before = [["abc", ""], ["ghi", ""], ["d ef", "First"]];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "First1", 3, "Split", 3);
    const after = [["abc", ""], ["ghi", ""], ["d e", "First"], ["f", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const direct of [false, true]) check(`Splitting the last part of a nested Visual stays above its owner, direct=${direct}`, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 6, "Mid", 2);
    assign(a, "A", 1, "First");
    written(a.commands.joinRow("A", "First1", " "));
    assign(a, "First1", 2, "Top");
    const lower = [["b", "First"], ["c / ", "Mid"], ["def ghi", ""]];
    const before = [["a ", "Top"], ...lower];
    assert.deepEqual(exchange(a, b), before);
    if (direct) {
      const point = b.anchorProjectedCaret("Top1", false, 1);
      assert.ok(point);
      written(b.commands.splitRow(point));
    } else assign(b, "Top1", 1, "Split", 1);
    const after = [["a", "Top"], [" ", ""], ...lower];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Joining below a split cannot change the earlier Visuals or their text", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    assign(b, "A", 1, "First");
    assign(b, "A", 5, "End", 5);
    exchange(a, b);
    assign(b, "A", 3, "Short", 1);
    assign(a, "A", 3, "Long", 2);
    written(a.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: "Long2" }));
    written(b.commands.joinRow("A", "First1", " "));
    written(a.commands.insertAdjacentBeat("First1", "below"));
    const last = b.readRow("Short1")?.members.at(-1);
    assert.ok(last);
    written(b.commands.joinRow("Short2", last, " "));
    exchange(a, b);
    written(a.commands.joinRow("Short1", "Long1", ""));
    compareJoin(a, b, "C");
  });
  check("Joining a Visual keeps the visible tails of a simultaneous cut", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    assign(b, "A", 8, "End", 8);
    exchange(a, b);
    assign(a, "A", 1, "First");
    assign(b, "A", 7, "Middle", 1);
    written(b.commands.insertAdjacentBeat("Middle2", "below"));
    assign(b, "Middle1", 4, "New");
    compareJoin(b, a, "Middle1");
  });
  for (const middle of [false, true]) check(`Joining back a concurrent Visual preserves the earlier cut, middle=${middle}`, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    if (middle) {
      written(b.commands.joinRow("B", "A", " "));
      written(b.commands.joinRow("C", "B", " "));
      assign(a, "B", 1, "Mid");
      assign(b, "A", 1, "Top");
      written(b.commands.moveBlocks([{ kind: "beat", id: "Top1" }], null));
      exchange(a, b);
      written(b.commands.insertAdjacentBeat("B", "below"));
      const upper = b.document().rows.at(-2);
      assert.ok(upper);
      written(b.commands.joinRow("Top1", upper.id, " "));
    } else {
      written(a.commands.joinRow("B", "A", " / "));
      exchange(a, b);
      assign(b, "C", 2, "End");
      written(a.commands.joinRow("C", "B", " "));
      assign(a, "A", 1, "First");
      exchange(a, b);
      const upper = b.document().rows[2];
      const end = upper && b.readRow(upper.id)?.members.at(-1);
      assert.ok(end);
      written(b.commands.joinRow("End1", end, ""));
    }
    const upper = middle ? [["", ""], ["bc ", ""]] : [["a", "First"], ["", ""]];
    const lower = middle ? [["", ""], [" ghi a", "Top"]] : [];
    const pair = middle ? [["d", "Mid"], ["ef", ""]] : [["bc / def gh", "End"], ["i", ""]];
    const before = [...upper, ...pair, ...lower];
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.joinRow(middle ? "B" : "C", middle ? "Mid1" : "End1", " "));
    const after = [...upper, middle ? ["d ef", "Mid"] : ["bc / def gh i", "End"], ...lower];
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const to of [1, 2, 3]) check(`A blank above the remainder keeps its rejoined neighbour intact at cut ${to}`, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    written(a.commands.joinRow("C", "B", " "));
    exchange(a, b);
    assign(b, "A", 8, "Small", 7);
    assign(a, "A", 9, "Wide", 4);
    exchange(a, b);
    assign(a, "A", 1, "Top");
    exchange(a, b);
    written(b.commands.insertAdjacentBeat("Top1", "below"));
    written(b.commands.joinRow("Small1", "Wide1", " "));
    assign(b, "Wide1", 2, "Mid");
    written(b.commands.joinRow("Wide1", "Mid1", ""));
    const upper = [["a", "Top"], ["", ""], ["bc ", ""]];
    const lower = [["f", ""], [" ghi", ""]];
    const visual = "Mid<br>Wide<br>Small";
    const before = [...upper, ["/ d e", visual], ...lower];
    assert.deepEqual(exchange(a, b), before);
    assign(a, "Mid1", to, "Desk", 1);
    const assigned = to === 1 ? [] : [["/ d e".slice(1, to), "Desk"]];
    const after = [...upper, ["/", visual], ...assigned, ["/ d e".slice(to), ""], ...lower];
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Successive Visuals after a move retain all empty members of the split", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    assign(a, "A", 1, "Top");
    const end = a.readRow("A")?.members.at(-1);
    assert.ok(end);
    written(a.commands.joinRow("B", end, " "));
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 2, "Low", 2);
    assign(a, "A", 1, "High", 1);
    written(a.commands.moveBlocks([{ kind: "beat", id: "Top1" }], { kind: "beat", id: "High1" }));
    const upper = [["b", ""], ["a", "Top"], ["c", ""]];
    const text = " def ghi";
    for (const [i, author] of [a, b, a, b].entries()) {
      const before = [...upper, [text.slice(i), ""]];
      assert.deepEqual(exchange(a, b), before);
      const label = "Visual" + i;
      assign(author, "Low1", 1, label);
      upper.push([text.slice(i, i + 1), label]);
      const after = [...upper, [text.slice(i + 1), ""]];
      assert.deepEqual(exchange(a, b), after);
      written(author.commands.undo());
      assert.deepEqual(exchange(a, b), before);
      written(author.commands.redo());
      assert.deepEqual(exchange(a, b), after);
    }
  });
  for (const edit of ["Enter", "Split", "prefix", "suffix"]) check(`A split inside a nested Visual follows its owner, ${edit}`, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    assign(a, "A", 8, "First");
    exchange(a, b);
    assign(a, "First1", 7, "Part", 4);
    const above = b.readRow("First1")?.members.at(-1);
    assert.ok(above);
    written(b.commands.joinRow("A", above, " "));
    exchange(a, b);
    assign(a, "Part1", 2, "Edge");
    assign(b, "First1", 4, "Top", 2);
    const upper = [["ab", "First"], ["c ", "Top"], [" f", ""]];
    const lower = [["d", "Part"], ["e", ""], ["ghi", ""]];
    const before = [...upper, ["/ ", "Edge"], ...lower];
    assert.deepEqual(exchange(a, b), before);
    if (edit === "Split") written(b.commands.splitRow(anchor(b, 1, 1, "Edge1")));
    else assign(b, "Edge1", edit === "suffix" ? 2 : 1, "New", edit === "prefix" ? 0 : 1);
    const parts = edit === "prefix" ? [["/", "New"], [" ", "Edge"]] : [["/", "Edge"], [" ", edit === "suffix" ? "New" : ""]];
    const after = [...upper, ...parts, ...lower];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const middle of [false, true]) check(`Editing a rejoined split keeps its attached Visual, middle=${middle}`, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 9, "Scene", 8);
    assign(a, "A", 3, "Mid", 3);
    assign(a, "A", 1, "Top", 1);
    written(a.commands.joinRow("Scene1", "Mid1", " "));
    if (middle) written(a.commands.joinRow("Top1", "C", " "));
    const upper = middle ? [["a bc", ""]] : [["a", ""], ["bc", ""]];
    const before = [...upper, [" / de f", "Scene"], [" ghi", ""]];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "Mid1", middle ? 6 : 2, "New", middle ? 1 : 2);
    const edited = middle ? [[" ", "Scene"], ["/ de ", "New"], ["f", ""]] : [[" /", "Scene"], [" de f", ""]];
    const after = [...upper, ...edited, [" ghi", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Splitting a rejoined pair after moving a blank retains the separator above the split", t => {
    const [a, b] = setup(t, rev, ["abc", "def"], " / ");
    assign(a, "A", 2, "Low", 2);
    assign(a, "A", 1, "High", 1);
    assign(a, "High1", 1, "Blank", 1);
    assign(a, "Low1", 1, "Suffix", 1);
    written(a.commands.moveBlocks([{ kind: "beat", id: "Blank1" }], { kind: "beat", id: "High1" }));
    written(a.commands.joinRow("Low1", "High1", " "));
    const before = [["a", ""], ["", ""], ["b c", ""], [" / def", ""]];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "High1", 2, "Cut", 2);
    const after = [["a", ""], ["", ""], ["b ", ""], ["c", ""], [" / def", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const adjacent of [false, true]) check(`Enter keeps a blank above the moved remainder, adjacent=${adjacent}`, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    assign(a, "A", 2, "First");
    written(b.commands.moveBlocks([{ kind: "beat", id: "A" }], null));
    const before = [["ab", "First"], ["c", ""], ["def", ""], ["ghi", ""]];
    assert.deepEqual(exchange(a, b), before);
    if (adjacent) written(a.commands.insertAdjacentBeat("First1", "below"));
    else assign(a, "First1", 2, "Blank", 2);
    const after = [["ab", "First"], ["", ""], ["c", ""], ["def", ""], ["ghi", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const at of [0, 3]) check(`Enter on row ${at} keeps both concurrent cuts of rejoined Visuals`, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    assign(b, "A", 1, "One");
    assign(b, "A", 1, "Two");
    written(b.commands.joinRow("Two1", "One1", " "));
    assert.deepEqual(exchange(a, b), [["a b", "One<br>Two"], ["c", ""], ["def", ""], ["ghi", ""]]);
    assign(a, "One1", 1, "Left");
    assign(b, "One1", 1, "Right");
    const before = [["", rev ? "Right" : "Left"], ["a", rev ? "Left" : "Right"], ["", ""],
      [" b", "One<br>Two"], ["c", ""], ["def", ""], ["ghi", ""]];
    assert.deepEqual(exchange(a, b), before);
    const row = a.document().rows[at];
    assert.ok(row);
    const end = row.audioText?.length ?? 0;
    assign(a, row.id, end, "Blank", end);
    const after = before.slice();
    after.splice(at + 1, 0, ["", ""]);
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Joining the remainder after a peer move leaves the earlier Visual and all its words above it", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    written(a.commands.joinRow("B", "A", " "));
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 3, "Tail", 3);
    written(a.commands.moveBlocks([{ kind: "beat", id: "Tail1" }], { kind: "beat", id: "A" }));
    assert.deepEqual(exchange(a, b), [[" def ghi", ""], ["abc", ""]]);
    written(b.commands.moveBlocks([{ kind: "beat", id: "Tail1" }], null));
    assign(b, "A", 1, "Left");
    assign(a, "Tail1", 1, "Right");
    const first = ["  ghi", "Right"];
    assert.deepEqual(exchange(a, b), [first, ["a", "Left"], ["bc", ""], ["def", ""]]);
    const into = b.readRow("A")?.members.at(-1);
    assert.ok(into);
    written(b.commands.joinRow("Tail1", into, " "));
    const before = [first, ["a", "Left"], ["bc def", ""]];
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.joinRow("A", "Left1", " "));
    const after = [first, ["a bc def", "Left"]];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Writer Enter starts a paragraph across an interrupted join and Undo restores the join", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", "jkl", ""]);
    written(a.commands.joinRow("B", "A", " "));
    written(a.commands.joinRow("D", "C", " "));
    assert.deepEqual(exchange(a, b), [["abc def", ""], ["ghi jkl", ""], ["", ""]]);
    written(a.commands.joinRow("C", "B", " / "));
    written(b.commands.moveBlocks([{ kind: "beat", id: "E" }], { kind: "beat", id: "C" }));
    assert.deepEqual(exchange(a, b), [["abc def", ""], ["", ""], ["ghi jkl", ""]]);
    assign(b, "E", 0, "Paragraph");
    const point = a.narrationCaret("C", 5);
    assert.ok(point);
    written(a.commands.typeText(anchor(a, point.offset, point.offset, point.beat), "X", {}));
    const separate = [["abc def", ""], ["ghi jXkl", ""]];
    const blank = [["abc def", ""], ["", ""], ["ghi jXkl", ""]];
    assert.deepEqual(exchange(a, b), separate);
    assert.equal(a.document().rows[1]?.paragraphStart, true);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), blank);
    assert.ok(!a.document().rows[2]?.paragraphStart);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), separate);
    assert.equal(a.document().rows[1]?.paragraphStart, true);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), blank);
    written(b.commands.removeRows(["E"]));
    assert.deepEqual(exchange(a, b), [["abc def / ghi jXkl", ""]]);
  });
  for (const from of [1, 2, 3]) check(`A Visual from ${from} through the first separator space stays above the suffix`, t => {
    const [a, b] = setup(t, rev, ["abc", "def"], " / ");
    assign(a, "A", 4, "First");
    const last = a.readRow("First1")?.members.at(-1);
    assert.ok(last);
    written(a.commands.joinRow("A", last, ""));
    const before = [["abc / def", "First"]];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "First1", 4, "Next", from);
    const after = [["abc".slice(0, from), "First"], ["abc ".slice(from), "Next"], ["/ def", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const extra of [false, true]) check(`Rejoining the cut of a moved Visual stays below the first letter, extra=${extra}`, t => {
    const [a, b] = setup(t, rev, ["abc", "def"], " / ");
    assign(b, "A", 1, "Top", 1);
    exchange(a, b);
    assign(a, "Top1", 5, "Gap", 2);
    assign(b, "A", 1, "Blank", 1);
    const last = a.readRow("Top1")?.members.at(-1);
    assert.ok(last);
    written(a.commands.joinRow("Gap1", last, " "));
    exchange(a, b);
    assign(b, "Top1", 1, "Letter");
    written(a.commands.undo());
    written(b.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: "Letter1" }));
    if (extra) assign(a, "Gap1", 1, "Slash");
    assert.deepEqual(exchange(a, b).slice(1, 4), [["a", ""], ["b", "Letter"], ["c", ""]]);
    const cut = a.document().rows[3];
    assert.ok(cut);
    compareJoin(a, b, cut.id);
    const joined = exchange(a, b);
    const lower = a.document().rows.findIndex(row => row.id === "Top1");
    assert.equal(lower, 3);
    assert.deepEqual(joined[lower], ["", ""]);
    const removed = joined.slice();
    removed.splice(lower, 1);
    assign(b, "Top1", 0, "Next", 0);
    assert.deepEqual(exchange(a, b), removed);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), joined);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), removed);
  });
  for (const extra of [false, true]) check(`Typing into an empty remainder with a split tail stays in that row, extra=${extra}`, t => {
    const [a, b] = setup(t, rev, ["abc", "def"], " / ");
    assign(b, "A", 1, "Top", 1);
    exchange(a, b);
    assign(a, "Top1", 5, "Gap", 2);
    assign(b, "A", 1, "Blank", 1);
    const last = a.readRow("Top1")?.members.at(-1);
    assert.ok(last);
    written(a.commands.joinRow("Gap1", last, " "));
    exchange(a, b);
    assign(b, "Top1", 1, "Letter");
    written(a.commands.undo());
    written(b.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: "Letter1" }));
    if (extra) assign(a, "Gap1", 1, "Slash");
    exchange(a, b);
    const cut = a.document().rows[3];
    assert.ok(cut);
    written(a.commands.joinRow(cut.id, "Letter1", " "));
    const joined = exchange(a, b);
    assert.deepEqual(joined.slice(0, 4), [["", ""], ["a", ""], ["b c", "Letter"], ["", ""]]);
    const caret = a.anchorProjectedCaret("Top1", false, 0);
    assert.ok(caret);
    written(a.commands.typeText(caret, "X", {}));
    const typed = joined.slice();
    typed[3] = ["X", ""];
    assert.deepEqual(a.document().rows.map(row => [row.audioText, row.visualText]), typed);
    assign(b, "Top1", 0, "Next", 0);
    const removed = joined.slice();
    removed.splice(3, 1);
    const combined = exchange(a, b);
    assert.deepEqual(combined[0], ["", ""]);
    assert.deepEqual(combined[1], ["aX", ""]);
    assert.deepEqual(combined[2], ["b c", "Letter"]);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), typed);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), combined);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), removed);
  });
  check("Nested Visual inside a moved prefix keeps its earlier-ranked cut below intervening rows", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", "jkl"], " / ");
    assign(a, "A", 4, "Gap", 3);
    const last = a.readRow("Gap2")?.members.at(-1);
    assert.ok(last);
    written(a.commands.joinRow("C", last, " "));
    exchange(a, b);
    assign(a, "Gap2", 2, "First");
    written(b.commands.moveBlocks([{ kind: "beat", id: "Gap2" }], null));
    exchange(a, b);
    written(a.commands.moveBlocks([{ kind: "beat", id: "First1" }], { kind: "beat", id: "Gap2" }));
    const before = exchange(a, b);
    assert.deepEqual(before, [["abc", ""], [" ", "Gap"], ["jkl", ""], ["/  ghi", "First"], ["def", ""]]);
    assign(a, "First1", 1, "Second");
    const after = exchange(a, b);
    assert.deepEqual(after.slice(0, 3), [["abc", ""], [" ", "Gap"], ["jkl", ""]]);
    assert.ok(after.some(([audio]) => audio === "def"));
    assert.ok(after.findIndex(([audio]) => audio === "jkl") < after.findIndex(([audio]) => audio === "def"));
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Splitting a Visual above a dormant split-child join keeps the intervening blank and sibling order", t => {
    const [a, b] = setup(t, rev, ["ghi", "abc", "def", ""]);
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "B", 3, "Later", 2);
    written(a.commands.joinRow("Later1", "C", " "));
    exchange(a, b);
    written(a.commands.joinRow("Later2", "Later1", " "));
    written(b.commands.moveBlocks([{ kind: "beat", id: "Later2" }], null));
    exchange(a, b);
    assign(a, "B", 1, "Lower");
    written(a.commands.joinRow("B", "Lower1", " "));
    exchange(a, b);
    assign(a, "A", 1, "Upper");
    written(a.commands.joinRow("A", "Upper1", " "));
    written(b.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: "D" }));
    const before = exchange(a, b);
    assert.deepEqual(before, [["g hi", "Upper"], ["a b c", "Lower<br>Later"], ["", ""], [" def", ""]]);
    assign(a, "Upper1", 3, "Mid", 2);
    const after = [["g ", "Upper"], ["h", "Mid"], ["i", ""], ["a b c", "Lower<br>Later"], ["", ""], [" def", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Splitting the lower tail of a rejoined Visual keeps it below earlier sibling rows", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 2, "First");
    written(a.commands.joinRow("A", "First1", " "));
    assign(a, "First1", 6, "Mid", 5);
    const before = exchange(a, b);
    assert.deepEqual(before, [["ab c ", "First"], ["/", "Mid"], [" def ghi", ""]]);
    assign(a, "Mid2", 2, "Inner", 1);
    const after = [["ab c ", "First"], ["/", "Mid"], [" ", ""], ["d", "Inner"], ["ef ghi", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Assigning a leading Visual on a rejoined prefix keeps the inner owner label with the remainder", t => {
    const [a, b] = setup(t, rev, ["ghi"]);
    assign(a, "A", 2, "Outer");
    assign(a, "Outer1", 1, "Inner");
    written(a.commands.joinRow("Outer1", "Inner1", " "));
    const before = exchange(a, b);
    assert.deepEqual(before, [["g h", "Inner<br>Outer"], ["i", ""]]);
    assign(a, "Inner1", 1, "Lead");
    const after = [["g", "Lead"], [" h", "Inner<br>Outer"], ["i", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Nested leading Visual on a second consecutive prefix stays after the first prefix", t => {
    const [a, b] = setup(t, rev, ["abc", "def"], " / ");
    assign(a, "A", 4, "First");
    const last = a.readRow("First1")?.members.at(-1);
    assert.ok(last);
    written(a.commands.joinRow("A", last, " "));
    assign(a, "First1", 6, "Slash", 5);
    assign(a, "Slash2", 1, "Space");
    assign(a, "Slash2", 2, "Pair");
    const before = exchange(a, b);
    assert.deepEqual(before, [["abc  ", "First"], ["/", "Slash"], [" ", "Space"], ["de", "Pair"], ["f", ""]]);
    assign(a, "Pair1", 1, "Lead");
    const after = [["abc  ", "First"], ["/", "Slash"], [" ", "Space"], ["d", "Lead"], ["e", "Pair"], ["f", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Splitting a moved rejoined Visual below a blank keeps the blank above it", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", ""]);
    written(a.commands.joinRow("B", "A", " "));
    assign(a, "A", 5, "First");
    assign(a, "A", 1, "Second");
    written(a.commands.joinRow("A", "Second1", " "));
    exchange(a, b);
    written(b.commands.moveBlocks([{ kind: "beat", id: "Second1" }], null));
    const before = exchange(a, b);
    assert.deepEqual(before, [["abc d", "First"], ["ghi", ""], ["", ""], ["e f", "Second"]]);
    assign(a, "Second1", 1, "Cut", 1);
    const after = [["abc d", "First"], ["ghi", ""], ["", ""], ["e", "Second"], [" f", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("A competing split tail stays in the joined narration when a peer rejoins the Visual", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    assign(b, "C", 2, "End", 1);
    written(b.commands.joinRow("C", "B", " "));
    exchange(a, b);
    assign(a, "A", 1, "Split", 1);
    assign(b, "A", 1, "Start");
    const last = a.readRow("Split1")?.members.at(-1);
    assert.ok(last);
    written(a.commands.joinRow("End1", last, " "));
    written(b.commands.joinRow("A", "Start1", " "));
    const expected = rev ? [["a ", "Start"], ["bc / def g h", "End"], ["i", ""]]
      : [["a bc / def g", "Start"], [" h", "End"], ["i", ""]];
    assert.deepEqual(exchange(a, b), expected);
  });
  for (const extend of [false, true]) for (const move of [false, true]) {
    check(`Joining back the Visual keeps a peer's divided suffix, extend=${extend}, move=${move}`, t => {
      const [a, b] = setup(t, rev, ["abc", "def", "ghi", ""]);
      written(a.commands.moveBlocks([{ kind: "beat", id: "B" }], { kind: "beat", id: "A" }));
      written(a.commands.joinRow("C", "A", " "));
      assign(a, "A", 4, "Gap", 3);
      assign(a, "B", 1, "First", 1);
      written(b.commands.joinRow("B", "A", " "));
      written(b.commands.joinRow("C", "B", " "));
      assign(b, "A", 3, "Words");
      exchange(a, b);
      if (extend) written(b.commands.joinRow("Words1", "First1", " "));
      if (move) written(b.commands.moveBlocks([{ kind: "beat", id: "Gap2" }], null));
      compareJoin(a, b, "A");
    });
  }
  for (const end of [1, 2]) check(`Reassigning 0..${end} on the second rejoined Visual keeps the first above it`, t => {
    const [a, b] = setup(t, rev, ["abc", "def"], " / ");
    assign(a, "A", 1, "One");
    assign(a, "A", 5, "Space", 2);
    assign(a, "A", 1, "Two");
    written(a.commands.joinRow("A", "Two1", " "));
    const text = "b c", rest = [[" / ", "Space"], ["def", ""]];
    const before = [["a", "One"], [text, "Two"], ...rest];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "Two1", end, "Next");
    const after = [["a", "One"], [text.slice(0, end), "Next"], [text.slice(end), "Two"], ...rest];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Moving a concurrent split after its source keeps the peer's joined narration", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", ""], " / ");
    written(b.commands.joinRow("C", "B", " "));
    assign(a, "A", 7, "Later", 7);
    written(a.commands.joinRow("C", "Later1", " "));
    assign(b, "A", 4, "Early", 4);
    written(b.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: "D" }));
    const middle = rev ? [["abc ", ""], ["", ""]] : [["abc ", ""]];
    const before = [["/ d", ""], ["ef ghi", ""], ...middle, ["", ""]];
    assert.deepEqual(exchange(a, b), before);
    const members = b.readRow("Later1")?.members;
    written(b.commands.moveBlocks([{ kind: "beat", id: "Later1" }], { kind: "beat", id: "D" }));
    assert.deepEqual(exchange(a, b), [["/ d", ""], ...middle, ["ef ghi", ""], ["", ""]]);
    assert.deepEqual(a.readRow("Later1")?.members, members);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
  });
  check("Moving a competing Visual above a split leaves the other writer's tails together", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", ""], " / ");
    assign(a, "A", 4, "Desk", 2);
    assign(b, "A", 2, "Peer", 2);
    exchange(a, b);
    const filled = rev ? "Desk1" : "Peer1", empty = rev ? "Peer1" : "Desk1";
    const last = b.readRow(filled)?.members.at(-1);
    assert.ok(last);
    written(b.commands.joinRow("Desk2", last, ""));
    const before = exchange(a, b), members = b.readRow(filled)?.members;
    written(b.commands.moveBlocks([{ kind: "beat", id: empty }], { kind: "beat", id: "A" }));
    assert.deepEqual(exchange(a, b), [["", rev ? "" : "Desk"], ["ab", ""], ["c / def", rev ? "Desk" : ""], ["ghi", ""], ["", ""]]);
    assert.deepEqual(a.readRow(filled)?.members, members);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
  });
  for (const end of [1, 2]) check(`A split ending at ${end} leaves a displaced space below the new words`, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", ""], " / ");
    assign(a, "A", 4, "Wide", 2);
    exchange(a, b);
    written(b.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: "Wide2" }));
    exchange(a, b);
    written(a.commands.moveBlocks([{ kind: "beat", id: "Wide1" }], { kind: "beat", id: "Wide2" }));
    assign(a, "A", 1, "Short");
    exchange(a, b);
    written(a.commands.undo());
    written(b.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: "Short1" }));
    written(a.commands.undo());
    const lower = [[" ", ""], ["/ def", ""], ["ghi", ""], ["", ""]];
    const before = [["c", "Wide"], ["ab", ""], ...lower];
    assert.deepEqual(exchange(a, b), before);
    assign(a, "A", end, "Next", 1);
    const after = [["c", "Wide"], ["a", ""], ["b", end === 1 ? "" : "Next"], ...lower];
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const end of [1, 2, 3]) check(`A split ending at ${end} leaves the displaced narration and its separator intact`, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", ""]);
    written(a.commands.joinRow("C", "B", " "));
    written(a.commands.joinRow("B", "A", " "));
    assign(b, "C", 2, "Low", 2);
    assign(a, "A", 3, "Upper", 3);
    exchange(a, b);
    assign(b, "Low1", 1, "Blank", 1);
    written(a.commands.joinRow("Upper1", "C", " "));
    const last = b.readRow("Upper1")?.members.at(-1);
    assert.ok(last);
    written(b.commands.joinRow("Low1", last, " "));
    exchange(a, b);
    written(a.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: "D" }));
    written(a.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: "Blank1" }));
    assign(b, "A", 4, "Moved", 4);
    const lower = [[" gh i", ""], [" ", ""], ["", ""], ["", ""]];
    const before = [[" def", ""], ["abc", ""], ...lower];
    assert.deepEqual(exchange(a, b), before);
    assign(a, "A", end, "Next", 1);
    const after = [[" def", ""], ["a", ""]];
    if (end > 1) after.push(["abc".slice(1, end), "Next"]);
    if (end < 3) after.push(["abc".slice(end), ""]);
    after.push(...lower);
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const from of [1, 2, 3, 4]) check(`Selecting from ${from} before two sibling tails keeps both with their rejoin`, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", ""], " / ");
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 11, "Wide");
    exchange(a, b);
    assign(b, "Wide1", 7, "Right", 5);
    assign(a, "Wide1", 2, "Left", 1);
    exchange(a, b);
    written(a.commands.joinRow("Right2", "Right1", " "));
    written(b.commands.moveBlocks([{ kind: "beat", id: "D" }], { kind: "beat", id: "Left1" }));
    const upper = [["a", "Wide"], ["", ""], ["b", "Left"], ["c /", ""]];
    const text = " d ef g", before = [...upper, [text, "Right"], ["hi", ""]];
    assert.deepEqual(exchange(a, b), before);
    const members = a.readRow("Right1")?.members;
    assert.equal(members?.length, 4);
    assign(a, "Right1", 5, "New", from);
    const after = [...upper, [text.slice(0, from), "Right"], [text.slice(from, 5), "New"], [" g", ""], ["hi", ""]];
    assert.deepEqual(exchange(a, b), after);
    assert.deepEqual(b.readRow("Right1")?.members, members);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
    assert.deepEqual(a.readRow("Right1")?.members, members);
  });
  for (const [from, to] of [[1, 1], [1, 2], [1, 3], [2, 2], [2, 3]] as const) {
    check(`Splitting at ${from}..${to} above a peer's nested Visual leaves no blank between its words`, t => {
      const [a, b] = setup(t, rev, ["abc", "def"], " / ");
      assign(a, "A", 5, "First", 1);
      exchange(a, b);
      written(a.commands.joinRow("First1", "B", " "));
      assign(b, "First1", 3, "Second", 1);
      assign(b, "Second1", 1, "Third");
      const lower = [["c", "Third"], [" ", "Second"], ["/", ""], [" def", ""]];
      const text = "a b", before = [[text, "First"], ...lower];
      assert.deepEqual(exchange(a, b), before);
      assign(a, "A", to, "Next", from);
      const after = [[text.slice(0, from), "First"]];
      if (from !== to) after.push([text.slice(from, to), "Next"]);
      if (to < text.length) after.push([text.slice(to), ""]);
      after.push(...lower);
      assert.deepEqual(exchange(a, b), after);
      written(a.commands.undo());
      assert.deepEqual(exchange(a, b), before);
      written(a.commands.redo());
      assert.deepEqual(exchange(a, b), after);
    });
  }
  for (const end of [1, 2, 3]) check(`A Visual on a split moved above its source leaves the lower join intact at ${end}`, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", ""]);
    written(a.commands.joinRow("C", "B", " "));
    written(a.commands.joinRow("B", "A", " "));
    assign(a, "A", 3, "Upper", 3);
    written(a.commands.joinRow("Upper1", "C", " "));
    exchange(a, b);
    written(a.commands.moveBlocks([{ kind: "beat", id: "A" }], null));
    written(a.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: "D" }));
    assign(b, "A", 4, "Moved", 4);
    const text = " def", lower = [["abc", ""], [" ghi", ""], [" ", ""], ["", ""]];
    const before = [[text, ""], ...lower];
    assert.deepEqual(exchange(a, b), before);
    const members = a.readRow("B")?.members;
    assert.ok(members?.includes("Upper1"));
    assign(a, "Moved1", end, "Desk");
    const after = [[text.slice(0, end), "Desk"], [text.slice(end), ""], ...lower];
    assert.deepEqual(exchange(a, b), after);
    assert.deepEqual(a.readRow("B")?.members, members);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
    assert.deepEqual(b.readRow("B")?.members, members);
  });
  for (const end of [1, 2, 5]) check(`A third Visual on the remainder of overlapping cuts keeps the suffix at ${end}`, t => {
    const [a, b] = setup(t, rev, ["abc", "def"], " / ");
    assign(a, "A", 2, "First");
    written(a.commands.joinRow("A", "First1", " "));
    assert.deepEqual(exchange(a, b), [["ab c / def", "First"]]);
    assign(a, "First1", 1, "Left");
    assign(b, "First1", 2, "Right");
    const first = ["", rev ? "Right" : "Left"], second = ["ab", rev ? "Left" : "Right"];
    const text = " c / def";
    const before = [first, second, [text, "First"]];
    assert.deepEqual(exchange(a, b), before);
    assign(a, "First1", end, "Next");
    const suffix = [[text.slice(0, end), "Next"], [text.slice(end), "First"]];
    const after = [first, second, ...suffix];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), [["ab", "Left"], ...suffix]);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const end of [2, 3, 4]) check(`Reassigning a letter after overlapping Visuals to offset ${end} keeps the rest together`, t => {
    const across = end === 4, text = across ? "abc / def ghi" : "abc / def";
    const [a, b] = setup(t, rev, across ? ["abc", "def", "ghi"] : ["abc", "def"], " / ");
    if (across) {
      written(a.commands.joinRow("C", "B", " "));
      assert.deepEqual(exchange(a, b), [[text, ""]]);
    }
    assign(a, "A", across && !rev ? 1 : end, "Desk");
    assign(b, "A", across && rev ? 1 : end, "Lamp");
    const empty = ["", rev ? "Lamp" : "Desk"], label = rev ? "Desk" : "Lamp";
    const tail = [text.slice(end), ""];
    const before = [empty, [text.slice(0, end), label], tail];
    assert.deepEqual(exchange(a, b), before);
    assign(b, label + "1", 1, "Next");
    const after = [empty, ["a", "Next"], [text.slice(1, end), label], tail];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const [cut, second, at] of [[1, "", 2], [1, "", 4], [2, " ", 4]] as const) {
    check(`Concurrent Enter at 1 and ${at} divides a rejoined separator at both carets, cut=${cut}`, t => {
      const [a, b] = setup(t, rev, ["ghij"]);
      assign(a, "A", 1, "First");
      written(a.commands.joinRow("A", "First1", " / "));
      assign(a, "First1", cut, "Second");
      const into = a.readRow("Second1")?.members.at(-1);
      assert.ok(into);
      written(a.commands.joinRow("First1", into, second));
      const text = second ? "g  / hij" : "g / hij", label = "Second<br>First";
      const before = [[text, label]];
      assert.deepEqual(exchange(a, b), before);
      assign(a, "Second1", 1, "Left", 1);
      assign(b, "Second1", at, "Right", at);
      const after = [["g", label], [text.slice(1, at), ""], [text.slice(at), ""]];
      assert.deepEqual(exchange(a, b), after);
      written(a.commands.undo());
      assert.deepEqual(exchange(a, b), [[text.slice(0, at), label], [text.slice(at), ""]]);
      written(b.commands.undo());
      assert.deepEqual(exchange(a, b), before);
      written(a.commands.redo());
      assert.deepEqual(exchange(a, b), [["g", label], [text.slice(1), ""]]);
      written(b.commands.redo());
      assert.deepEqual(exchange(a, b), after);
    });
  }
  for (const [glue, cut, second, end] of [["", 2, "", 1], ["", 2, "", 3], [" / ", 2, " ", 2], [" ", 1, " ", 2]] as const) {
    check(`Dividing two rejoined Visuals at 1..${end} keeps the pieces ordered, cut=${cut}, glue=${glue}`, t => {
      const [a, b] = setup(t, rev, ["ghij"]);
      assign(a, "A", 1, "First");
      written(a.commands.joinRow("A", "First1", glue));
      assign(a, "First1", cut, "Second");
      const into = a.readRow("Second1")?.members.at(-1);
      assert.ok(into);
      written(a.commands.joinRow("First1", into, second));
      const first = "g" + glue + "hij", text = first.slice(0, cut) + second + first.slice(cut);
      const before = [[text, "Second<br>First"]];
      assert.deepEqual(exchange(a, b), before);
      assign(b, "Second1", end, "Third", 1);
      const after = [["g", "Second<br>First"], [text.slice(end), ""]];
      if (end > 1) after.splice(1, 0, [text.slice(1, end), "Third"]);
      assert.deepEqual(exchange(a, b), after);
      written(b.commands.undo());
      assert.deepEqual(exchange(a, b), before);
      written(b.commands.redo());
      assert.deepEqual(exchange(a, b), after);
    });
  }
  for (const end of [1, 3]) check(`A new prefix above two rejoined Visuals stays first, end=${end}`, t => {
    const [a, b] = setup(t, rev, ["ghi"]);
    assign(a, "A", 1, "First");
    written(a.commands.joinRow("A", "First1", " "));
    assert.deepEqual(exchange(a, b), [["g hi", "First"]]);
    assign(b, "First1", end, "Second");
    const into = b.readRow("Second1")?.members.at(-1);
    assert.ok(into);
    written(b.commands.joinRow("First1", into, end === 1 ? "" : " "));
    const rest = end === 1 ? " hi" : " h i";
    const before = [["g" + rest, "Second<br>First"]];
    assert.deepEqual(exchange(a, b), before);
    assign(a, "Second1", 1, "Third");
    const after = [["g", "Third"], [rest, "Second<br>First"]];
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const moved of [false, true]) check(`Rejoining a split keeps its later Visual below it, moved=${moved}`, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", ""], " / ");
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 4, "First");
    const into = a.readRow("First1")?.members.at(-1);
    assert.ok(into);
    written(a.commands.joinRow("A", into, ""));
    assign(a, "First1", 4, "Mid", 2);
    if (moved) written(a.commands.moveBlocks([{ kind: "beat", id: "First1" }], { kind: "beat", id: "D" }));
    assign(a, "Mid2", 5, "Last", 4);
    const first = ["ab", "First"], rest = [["f", "Last"], [" ghi", ""]];
    const rows = (...middle: string[][]) => [
      ...moved ? [] : [first], ...middle, ...rest, ...moved ? [first] : [], ["", ""],
    ];
    const before = rows(["c ", "Mid"], ["/ de", ""]);
    assert.deepEqual(exchange(a, b), before);
    const tail = b.readRow("Mid1")?.members.at(-1);
    assert.ok(tail);
    written(b.commands.joinRow("Mid2", tail, ""));
    const after = rows(["c / de", "Mid"]);
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const [start, end] of [[1, 2], [3, 4], [5, 9]] as const) {
    check(`Assigning ${start} to ${end} inside a twice rejoined Visual keeps the selected words in order`, t => {
      const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
      const join = (upper: string, lower: string, glue: string) => {
        const into = a.readRow(upper)?.members.at(-1);
        assert.ok(into);
        written(a.commands.joinRow(lower, into, glue));
      };
      assign(a, "A", 4, "First");
      join("First1", "A", "");
      join("First1", "C", " ");
      assign(a, "First1", 10, "Next", 1);
      join("Next1", "Next2", "");
      const rest = "bc / def ghi", before = [["a", "First"], [rest, "Next"]];
      assert.deepEqual(exchange(a, b), before);
      assign(b, "Next1", end, "Third", start);
      const after = [["a", "First"], [rest.slice(0, start), "Next"], [rest.slice(start, end), "Third"], [rest.slice(end), ""]];
      assert.deepEqual(exchange(a, b), after);
      written(b.commands.undo());
      assert.deepEqual(exchange(a, b), before);
      written(b.commands.redo());
      assert.deepEqual(exchange(a, b), after);
    });
  }
  for (const seam of [2, 4]) check(`Assigning above a concurrent split and rejoin at ${seam} leaves its suffix intact`, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    written(a.commands.joinRow("B", "A", " / "));
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", seam, "Split", seam);
    const text = "abc / def ghi";
    assert.deepEqual(exchange(a, b), [[text.slice(0, seam), ""], [text.slice(seam), ""]]);
    assign(b, "Split1", 8 - seam, "Tail", 8 - seam);
    written(a.commands.joinRow("Split1", "C", seam === 2 ? " " : ""));
    const rest = seam === 2 ? " c / de" : "c / de";
    const before = [["ab" + rest, ""], ["f ghi", ""]];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "A", 2, "Next", 1);
    const after = [["a", ""], ["b", "Next"], [rest, ""], ["f ghi", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const seam of [3, 4]) check(`Joining the remainders of overlapping assignments at ${seam} leaves the preceding Visuals in place`, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    const join = (session: RestoreTestSession, upper: string, lower: string, glue = " ") => {
      const into = session.readRow(upper)?.members.at(-1);
      assert.ok(into);
      written(session.commands.joinRow(lower, into, glue));
    };
    join(a, "A", "B");
    join(a, "A", "C");
    const upper = "abc def ghi".slice(0, seam), tail = "abc def ghi".slice(seam);
    assign(a, "A", seam, "Split", seam);
    assert.deepEqual(exchange(a, b), [[upper, ""], [tail, ""]]);
    const glue = upper.endsWith(" ") ? "" : " ";
    join(b, "A", "Split1", glue);
    written(a.commands.moveBlocks([{ kind: "beat", id: "Split1" }], { kind: "beat", id: "A" }));
    assert.deepEqual(exchange(a, b), [[tail, ""], [upper, ""]]);
    written(b.commands.moveBlocks([{ kind: "beat", id: "Split1" }], null));
    assign(b, "A", 1, "Lamp");
    assign(a, "Split1", 1, "Desk");
    const before = exchange(a, b);
    const rest = seam === 3 ? "def" : "ef";
    assert.deepEqual(before.slice(1, 4), [["a", "Lamp"], [upper.slice(1), ""], [rest, ""]]);
    const lower = b.document().rows[3];
    assert.ok(lower);
    join(b, "A", lower.id, glue);
    const after = before.slice();
    after.splice(2, 2, ["bc " + rest, ""]);
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const end of [1, 2]) check(`A middle Visual stays above the neighbour after a peer moves the owner of a ${end}-letter prefix`, t => {
    const [a, b] = setup(t, rev, ["abc", "keep", "ghi"]);
    assign(a, "A", end, "Desk");
    written(b.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: "C" }));
    assert.deepEqual(exchange(a, b), [["abc".slice(0, end), "Desk"], ["abc".slice(end), ""], ["keep", ""], ["ghi", ""]]);
    written(a.commands.joinRow("A", "Desk1", " "));
    const before = [["abc".slice(0, end) + " " + "abc".slice(end), "Desk"], ["keep", ""], ["ghi", ""]];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "Desk1", end + 1, "Next", 1);
    const first = [["a", "Desk"], ["abc".slice(1, end) + " ", "Next"]];
    const tail = ["abc".slice(end), ""];
    const after = [...first, tail, ["keep", ""], ["ghi", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
    written(a.commands.moveBlocks([{ kind: "beat", id: "Next2" }], { kind: "beat", id: "C" }));
    assert.deepEqual(exchange(a, b), [...first, ["keep", ""], tail, ["ghi", ""]]);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.moveBlocks([{ kind: "beat", id: "Next1" }], null));
    assert.deepEqual(exchange(a, b), [first[0], tail, ["keep", ""], ["ghi", ""], first[1]]);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const enter of [false, true]) check(`A ${enter ? "split" : "Visual"} above a rejoined peer row leaves its Visuals together`, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    written(a.commands.joinRow("B", "A", " "));
    written(b.commands.joinRow("C", "B", " "));
    assign(b, "B", 4, "Lamp", 2);
    assert.deepEqual(exchange(a, b), [["abc de", ""], ["f ", "Lamp"], ["ghi", ""]]);
    assign(a, "Lamp1", 1, "Desk");
    written(a.commands.joinRow("Lamp1", "Desk1", " "));
    const lower = [["f  ", "Desk<br>Lamp"], ["ghi", ""]];
    const before = [["abc de", ""], ...lower];
    assert.deepEqual(exchange(a, b), before);
    if (enter) assign(b, "A", 1, "New", 1);
    else assign(b, "A", 4, "New", 2);
    const upper = enter ? [["a", ""], ["bc de", ""]] : [["ab", ""], ["c ", "New"], ["de", ""]];
    assert.deepEqual(exchange(a, b), [...upper, ...lower]);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), [...upper, ...lower]);
  });
  check("A later Visual on the first letter keeps both tails of an earlier middle assignment in order", t => {
    const [a, b] = setup(t, rev, ["abc", "def"], " / ");
    assign(b, "A", 8, "Desk");
    const end = b.narrationCaret("Desk1", 8);
    assert.ok(end);
    written(b.commands.joinRow("A", end.beat, " "));
    assert.deepEqual(exchange(a, b), [["abc / de f", "Desk"]]);
    assign(a, "Desk1", 4, "Lamp", 2);
    const before = [["ab", "Desk"], ["c ", "Lamp"], ["/ de f", ""]];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "Desk1", 1, "New");
    const after = [["a", "New"], ["b", "Desk"], ["c ", "Lamp"], ["/ de f", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const from of [1, 2]) check(`A cut from ${from} in the second rejoined Visual stays below the first`, t => {
    const [a, b] = setup(t, rev, ["abcdef"]);
    assign(a, "A", 1, "First");
    assign(a, "A", 1, "Desk");
    const end = a.narrationCaret("Desk1", 1);
    assert.ok(end);
    written(a.commands.joinRow("A", end.beat, " "));
    const before = [["a", "First"], ["b cdef", "Desk"]];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "Desk1", 2, "New", from);
    const after = from === 2 ? [["a", "First"], ["b ", "Desk"], ["cdef", ""]]
      : [["a", "First"], ["b", "Desk"], [" ", "New"], ["cdef", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("A Visual across a rejoin keeps a later joined member's Visual above the cut", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ", ["VA", "VB", "VC"]);
    assign(a, "A", 1, "Desk");
    for (const [id, offset] of [["A", 1], ["C", 10]] as const) {
      const end = a.narrationCaret("Desk1", offset);
      assert.ok(end);
      written(a.commands.joinRow(id, end.beat, " "));
    }
    const visuals = "Desk<br>VA<br>VB<br>VC";
    const before = [["a bc / def ghi", visuals]];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "Desk1", 7, "Lamp", 3);
    const after = [["a b", visuals], ["c / ", "Lamp"], ["def ghi", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  check("Splitting a second assigned Visual keeps its new tail below both Visuals", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 5, "Desk");
    const point = a.narrationCaret("Desk1", 5);
    assert.ok(point);
    written(a.commands.joinRow("A", point.beat, " "));
    assign(a, "Desk1", 4, "First");
    assert.deepEqual(exchange(a, b), [["abc ", "First"], ["/  def ghi", "Desk"]]);
    assign(b, "Desk1", 2, "Second");
    const before = [["abc ", "First"], ["/ ", "Second"], [" def ghi", "Desk"]];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "Second1", 1, "Enter", 1);
    const after = [["abc ", "First"], ["/", "Second"], [" ", ""], [" def ghi", "Desk"]];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const joined of [false, true]) for (const width of [1, 2]) {
    check(`Repeated Visuals on a rejoin keep the assigned words in order, joined ${joined}, width ${width}`, t => {
      const [a, b] = joined ? setup(t, rev, ["abcd", "efghij"], " / ") : setup(t, rev, ["abcdefghij"]);
      assign(a, "A", 1, "First");
      assign(a, "A", 2, "Desk");
      const end = a.narrationCaret("Desk1", 2);
      assert.ok(end);
      written(a.commands.joinRow("A", end.beat, " "));
      const text = joined ? "bc d / efghij" : "bc defghij";
      const parts = [["a", "First"]];
      let before = [...parts, [text, "Desk"]];
      assert.deepEqual(exchange(a, b), before);
      for (const [i, author] of [a, b, a].entries()) {
        const label = "Light" + i;
        assign(author, "Desk1", width, label);
        parts.push([text.slice(i * width, (i + 1) * width), label]);
        const after = [...parts, [text.slice((i + 1) * width), "Desk"]];
        assert.deepEqual(exchange(a, b), after);
        written(author.commands.undo());
        assert.deepEqual(exchange(a, b), before);
        written(author.commands.redo());
        assert.deepEqual(exchange(a, b), after);
        before = after;
      }
    });
  }
  for (const action of ["Enter", "Visual", "Split"]) {
    check(`${action} on a rejoin stays above the peer's concurrent middle Visual`, t => {
      const [a, b] = setup(t, rev, ["abc", "def"], " / ");
      assign(b, "A", 8, "Desk");
      assert.deepEqual(exchange(a, b), [["abc / de", "Desk"], ["f", ""]]);
      assign(a, "Desk1", 7, "Lamp", 4);
      const end = b.narrationCaret("Desk1", 8);
      assert.ok(end);
      written(b.commands.joinRow("A", end.beat, " "));
      const lower = [["/ d", "Lamp"], ["e", ""]], joined = [["abc  f", "Desk"], ...lower];
      assert.deepEqual(exchange(a, b), joined);
      if (action === "Split") {
        const point = b.anchorProjectedCaret("Desk1", false, 5);
        assert.ok(point);
        written(b.commands.splitRow(point));
      } else assign(b, "Desk1", 4, "New", action === "Enter" ? 4 : 2);
      const upper = action === "Visual" ? [["ab", "Desk"], ["c ", "New"], [" f", ""]]
        : action === "Split" ? [["abc  ", "Desk"], ["f", ""]] : [["abc ", "Desk"], [" f", ""]];
      assert.deepEqual(exchange(a, b), [...upper, ...lower]);
      written(b.commands.undo());
      assert.deepEqual(exchange(a, b), joined);
      written(b.commands.redo());
      assert.deepEqual(exchange(a, b), [...upper, ...lower]);
    });
  }
  check("A middle Visual after a rejoined beat was split keeps the earlier suffix below it", t => {
    const [a, b] = setup(t, rev, ["abc", "def"], " / ");
    assign(a, "A", 8, "Desk");
    const end = a.narrationCaret("Desk1", 8);
    assert.ok(end);
    written(a.commands.joinRow("A", end.beat, " "));
    assign(a, "Desk1", 9, "First", 9);
    const before = [["abc / de ", "Desk"], ["f", ""]];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "Desk1", 7, "Lamp", 4);
    const after = [["abc ", "Desk"], ["/ d", "Lamp"], ["e ", ""], ["f", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });
  for (const from of [0, 1]) check(`A Visual from ${from} after simultaneous middle cuts leaves no extra row`, t => {
    const [a, b] = setup(t, rev, ["abc", "def"], " / ", ["VA", "VB"]);
    assign(a, "A", 4, "Desk", 1);
    assign(b, "A", 7, "Window", 1);
    const [empty, full] = rev ? ["Window", "Desk"] : ["Desk", "Window"];
    const head = [["a", "VA<br>VB"], ["", empty]], tail = [["/ d", ""], ["ef", ""]];
    const both = [...head, ["bc ", full], ...tail];
    assert.deepEqual(exchange(a, b), both);
    assign(b, full + "1", 2, "Lamp", from);
    const middle = from ? [["b", full], ["c", "Lamp"], [" ", ""]] : [["bc", "Lamp"], [" ", full]];
    const divided = [...head, ...middle, ...tail];
    assert.deepEqual(exchange(a, b), divided);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), both);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), divided);
  });
  for (const glue of ["", " ", " / "]) for (const third of [false, true]) {
    check(`A middle Visual ending before a join keeps the original Visuals together, glue ${JSON.stringify(glue)}, third ${third}`, t => {
      const [a, b] = setup(t, rev, third ? ["abc", "def", "ghi"] : ["abc", "def"], glue, ["VA", "VB", "VC"]);
      if (third) {
        written(b.commands.joinRow("C", "B", glue));
        exchange(a, b);
      }
      const middle = third ? "bc" + glue + "def" : "bc", last = third ? "ghi" : "def";
      const visuals = third ? "VA<br>VB<br>VC" : "VA<br>VB";
      assign(a, "A", 1 + middle.length, "Desk", 1);
      const divided = (suffix: string) => [["a", visuals], [middle, "Desk"], [glue + suffix, ""]];
      assert.deepEqual(a.document().rows.map(row => [row.audioText, row.visualText || ""]), divided(last));
      const point = b.anchorProjectedCaret("A", false, 1 + middle.length + glue.length + 1);
      assert.ok(point);
      written(b.commands.typeText(point, "X", {}));
      const typed = last.slice(0, 1) + "X" + last.slice(1);
      assert.deepEqual(exchange(a, b), divided(typed));
      written(a.commands.undo());
      assert.deepEqual(exchange(a, b), [["a" + middle + glue + typed, visuals]]);
      written(a.commands.redo());
      assert.deepEqual(exchange(a, b), divided(typed));
      written(b.commands.undo());
      assert.deepEqual(exchange(a, b), divided(last));
    });
  }
  for (const prefix of [false, true]) for (const joined of [false, true]) {
    check(`A Visual ending before a rejoined selection keeps its empty sources above, prefix ${prefix}, joined ${joined}`, t => {
      const [a, b] = setup(t, rev, joined ? ["abc", "def", "ghi"] : ["def", "ghi"], joined ? " / " : undefined);
      const lower = joined ? "C" : "B", upper = joined ? "B" : "A";
      const lead = joined ? "abc / " : "", end = lead.length + 3;
      if (prefix) assign(a, lower, 2, "Desk");
      const source = prefix ? "Desk1" : lower;
      written(a.commands.joinRow(source, upper, " "));
      assign(a, "A", end + 2, "Lamp", end);
      written(a.commands.joinRow("Lamp1", source, " "));
      const visuals = prefix ? "Desk<br>Lamp" : "Lamp", rest = prefix ? [["h", ""], ["i", ""]] : [["hi", ""]];
      const before = [[lead + "def  g", visuals], ...rest];
      assert.deepEqual(exchange(a, b), before);
      assign(a, "A", end, "Window", end - 1);
      const divided = (suffix: string) => [[lead + "de", visuals], ["f", "Window"], [suffix, ""], ...rest];
      assert.deepEqual(exchange(a, b), divided("  g"));
      written(a.commands.undo());
      assert.deepEqual(exchange(a, b), before);
      const point = b.anchorProjectedCaret("A", false, end + 2);
      assert.ok(point);
      written(b.commands.typeText(point, "X", {}));
      written(a.commands.redo());
      assert.deepEqual(exchange(a, b), divided("  Xg"));
      written(b.commands.undo());
      assert.deepEqual(exchange(a, b), divided("  g"));
      written(b.commands.redo());
      assert.deepEqual(exchange(a, b), divided("  Xg"));
    });
  }
  check("Moving the rejoined row during a Visual assignment keeps its label with the moved words", t => {
    const [a, b] = setup(t, rev, ["def", "ghi"]);
    written(a.commands.joinRow("B", "A", " "));
    assign(a, "A", 5, "Lamp", 3);
    written(a.commands.joinRow("Lamp1", "B", " "));
    const before = [["def  g", "Lamp"], ["hi", ""]];
    assert.deepEqual(exchange(a, b), before);
    assign(a, "A", 3, "Window", 2);
    written(b.commands.moveBlocks([{ kind: "beat", id: "A" }], null));
    assert.deepEqual(b.document().rows.map(row => [row.audioText, row.visualText || ""]), before.toReversed());
    const head = ["de", "Lamp"], rest = [["f", "Window"], ["  g", ""], ["hi", ""]];
    const moved = [...rest, head];
    assert.deepEqual(exchange(a, b), moved);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), [head, ...rest]);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), before.toReversed());
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), moved);
  });
  check("Undo keeps the later Visual on its selected words", t => {
    const [a, b] = setup(t, rev, ["abcdef", "ghi"]);
    assign(a, "A", 3, "Desk");
    exchange(a, b);
    assign(b, "A", 2, "Window");
    const both = exchange(a, b);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [["abc", ""], ["de", "Window"], ["f", ""], ["ghi", ""]]);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), both);
  });
  check("Visuals in adjacent beats preserve script order", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    assign(a, "A", 1, "Desk");
    assign(a, "A", 1, "Lamp");
    assign(b, "B", 1, "Window");
    assert.deepEqual(exchange(a, b), [["a", "Desk"], ["b", "Lamp"], ["c", ""], ["d", "Window"], ["ef", ""], ["ghi", ""]]);
  });
  check("Joined and ordinary splits keep g before hi", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    written(a.commands.joinRow("C", "B", ""));
    written(a.commands.splitRow(anchor(a, 0, 0, "C")));
    written(b.commands.splitRow(anchor(b, 1, 1, "C")));
    assert.deepEqual(exchange(a, b).map(r => r[0]), ["abc", "def", "g", "hi"]);
  });
  check("Concurrent Enter and cross-member Visual preserve word order", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " ");
    written(a.commands.splitRow(anchor(a, 2)));
    assign(b, "A", 5, "Desk");
    const rows = exchange(a, b);
    assert.equal(rows.map(r => r[0]).join(""), "abc defghi");
    assert.deepEqual(rows.map(r => r[1]).filter(Boolean), ["Desk"]);
    assert.deepEqual(rows, [["ab", "Desk"], ["c d", ""], ["ef", ""], ["ghi", ""]]);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [["abc d", "Desk"], ["ef", ""], ["ghi", ""]]);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), rows);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), [["ab", ""], ["c def", ""], ["ghi", ""]]);
  });
  for (const [kind, from, to, expected] of [
    ["Split", 4, 4, [["ab", "Desk"], ["cd", ""], ["ef", ""]]],
    ["Enter", 4, 4, [["ab", "Desk"], ["cd", ""], ["ef", ""]]],
    ["suffix", 4, 6, [["ab", "Desk"], ["cd", ""], ["ef", "Window"]]],
    ["middle", 3, 5, [["ab", "Desk"], ["c", ""], ["de", "Window"], ["f", ""]]],
    ["overlap", 1, 4, [["a", "Desk"], ["b", "Window"], ["cd", ""], ["ef", ""]]]
  ] as const) check("Prefix Visual vs " + kind, t => {
    const [a, b] = setup(t, rev, ["abcdef"]);
    assign(a, "A", 2, "Desk");
    if (kind === "Split") written(b.commands.splitRow(anchor(b, 4)));
    else assign(b, "A", to, "Window", from);
    assert.deepEqual(exchange(a, b), expected);
  });
  for (const kind of ["Split", "Enter", "Visual"]) check("Removing the other row after " + kind + " preserves separators", t => {
    const [a, b] = setup(t, rev, ["ab", "cd"], " / ", ["V1", "V2"]);
    if (kind === "Split") written(a.commands.splitRow(anchor(a, 1)));
    else if (kind === "Enter") assign(a, "A", 1, "Enter", 1);
    else assign(a, "A", 6, "Desk");
    const before = exchange(a, b);
    const expected = kind === "Visual" ? [["ab / c", "Desk"]] : [["b / cd", ""]];
    assert.deepEqual([before[kind === "Visual" ? 0 : 1]], expected);
    const original = a.readRow("A");
    assert.ok(original);
    written(a.commands.removeRows(original.members));
    assert.deepEqual(exchange(a, b), expected);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), expected);
  });
  for (const undo of [true, false]) check("Rejoin after separator replacement and " + (undo ? "Undo" : "Unjoin"), t => {
    const [a, b] = setup(t, rev, ["ab", "cd"]);
    written(a.commands.joinRow("B", "A", " / "));
    exchange(a, b);
    written(b.commands.replaceText(anchor(b, 0, 3, "B"), [{ text: " - ", marks: {} }]));
    exchange(a, b);
    written(undo ? a.commands.undo() : a.commands.unjoinRow("B"));
    assert.deepEqual(exchange(a, b), [["ab", ""], [" - cd", ""]]);
    written(a.commands.joinRow("B", "A", " "));
    assert.deepEqual(exchange(a, b), [["ab  - cd", ""]]);
  });
  for (const empty of [true, false]) check("Leading insertion remains before Visual, empty head " + empty, t => {
    const [a, b] = empty ? setup(t, rev, ["", "abcdef"], " ") : setup(t, rev, ["abcdefgh"]);
    if (!empty) { assign(a, "A", 2, "First"); exchange(a, b); }
    const p = b.narrationCaret("A", 0, true);
    assign(a, "A", 2, "Desk");
    assert.ok(p);
    written(b.commands.typeText(anchor(b, p.offset, p.offset, p.beat), "X", {}));
    assert.deepEqual(exchange(a, b), empty ? [["Xab", "Desk"], ["cdef", ""]] : [["ab", "First"], ["Xcd", "Desk"], ["efgh", ""]]);
  });
  check("Moving another beat before a new Visual keeps both halves of the original together", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    assign(a, "A", 1, "Desk");
    const before = exchange(a, b), desk = b.document().rows[0];
    assert.ok(desk);
    written(b.commands.moveBlocks([{ kind: "beat", id: "C" }], { kind: "beat", id: desk.id }));
    const moved = [["ghi", ""], ["a", "Desk"], ["bc", ""], ["def", ""]];
    assert.deepEqual(exchange(a, b), moved);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), moved);
  });
  check("Intentional moves still work", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    written(a.commands.moveBlocks([{ kind: "beat", id: "C" }], { kind: "beat", id: "A" }));
    assert.deepEqual(exchange(a, b).map(r => r[0]), ["ghi", "abc", "def"]);
  });
}

for (const upgraded of [false, true]) test("Hidden join beside an empty beat, upgraded " + upgraded, t => {
  const bytes = seed({ rows: [{ id: "A", audioText: "ab" }, { id: "B", audioText: "" }] });
  const a = open(bytes, 1502), b = open(bytes, 1503);
  t.after(() => { a.close(); b.close(); });
  written(a.commands.joinRow("B", "A", " / "));
  const { created } = written(b.commands.splitRow(anchor(b, 2)));
  exchange(a, b);
  const state = upgraded ? convertJoinHead(a.encodeState()).state : a.encodeState();
  const c = open(state, 1602), d = open(state, 1603);
  t.after(() => { c.close(); d.close(); });
  written(c.commands.removeRows([created]));
  assert.deepEqual(exchange(c, d), [["ab", ""]]);
});

for (const removeSpace of [false, true]) for (const end of [1, 2, 3]) {
  test(`Hidden separators stay with their beat through a Writer cut at ${end}, deleted space ${removeSpace}`, t => {
    const [a, b] = setup(t, false, ["ab", "cd"], undefined, ["V1", "V2"]);
    written(a.commands.joinRow("B", "A", " / "));
    written(a.commands.unjoinRow("B"));
    written(a.commands.joinRow("B", "A", removeSpace ? " " : ""));
    if (removeSpace) written(a.commands.deleteText(anchor(a, 0, 1, "B")));
    const original = [["abcd", "V1<br>V2"]];
    assert.deepEqual(exchange(a, b), original);
    assign(a, "A", end, "Desk", end === 1 ? 1 : 0);
    const expected = end === 1 ? [["a", "V1<br>V2"], ["bcd", ""]] :
      [["abcd".slice(0, end), "Desk"], ["abcd".slice(end), "V1<br>V2"]];
    assert.deepEqual(exchange(a, b), expected);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), original);
    written(a.commands.redo());
    assert.deepEqual(exchange(a, b), expected);
  });
}

test("A peer receiving Unjoin and a prefix together orders the same beats as a new reader", t => {
  const [a, b] = setup(t, false, ["abc", "def"], " ");
  assert.deepEqual(exchange(a, b), [["abc def", ""]]);
  written(a.commands.unjoinRow("B"));
  assign(a, "B", 1, "Desk");
  assert.deepEqual(exchange(a, b), [["abc", ""], ["d", "Desk"], ["ef", ""]]);
});

for (const undo of [true, false]) test("Removing a prefix leaves the original join intact, peer Undo " + undo, t => {
  const [a, b] = setup(t, false, ["zz", "abcdef"], " / ", ["V1", "V2"]);
  written(a.commands.unjoinRow("B"));
  exchange(a, b);
  assign(b, "B", 2, "Desk");
  exchange(a, b);
  if (undo) {
    written(a.commands.undo());
    exchange(a, b);
  }
  written(b.commands.removeRows(["Desk1"]));
  if (!undo) written(b.commands.joinRow("B", "A", " / "));
  assert.deepEqual(exchange(a, b), [["zz / cdef", "V1<br>V2"]]);
});

for (const action of ["type", "enter"]) test("An emptied Visual remainder accepts " + action + " in place", t => {
  const [a, b] = setup(t, false, ["abcdef"], undefined, ["Orig"]);
  assign(a, "A", 3, "Desk");
  const point = a.narrationCaret("A", 0, true);
  assert.ok(point);
  written(a.commands.deleteText(anchor(a, 0, 3, point.beat)));
  const empty = [["abc", "Desk"], ["", "Orig"]];
  assert.deepEqual(exchange(a, b), empty);
  if (action === "type") {
    for (const [offset, letter] of ["Y", "Z"].entries()) {
      const range = b.anchorProjectedCaret("A", false, offset);
      assert.ok(range);
      written(b.commands.typeText(range, letter, {}));
      assert.deepEqual(exchange(a, b), [["abc", "Desk"], ["YZ".slice(0, offset + 1), "Orig"]]);
    }
  } else {
    assign(b, "A", 0, "Enter");
    assert.deepEqual(exchange(a, b), [...empty, ["", ""]]);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), empty);
  }
});

for (const writer of [true, false]) test("After Enter, Unjoin and rejoin keep both Visuals above, Writer " + writer, t => {
  const [a, b] = setup(t, false, ["abc", "def"], " ", ["VA", "VB"]);
  if (writer) assign(a, "A", 1, "Enter", 1);
  else written(a.commands.splitRow(anchor(a, 1)));
  const before = [["a", "VA<br>VB"], ["bc def", ""]];
  assert.deepEqual(exchange(a, b), before);
  const tail = a.document().rows[1]?.id;
  assert.ok(tail);
  const part = a.readRow(tail)?.members[1];
  assert.ok(part);
  written(a.commands.unjoinRow(part));
  const separated = [before[0], ["bc", ""], [" def", ""]];
  assert.deepEqual(exchange(a, b), separated);
  written(b.commands.joinRow(part, tail, ""));
  assert.deepEqual(exchange(a, b), before);
  written(b.commands.undo());
  assert.deepEqual(exchange(a, b), separated);
  written(b.commands.redo());
  assert.deepEqual(exchange(a, b), before);
});

for (const reversed of [false, true]) for (const [desk, window] of [[1, 2], [3, 5]] as const) {
  test(`Original Visual follows the last cut across overlapping prefixes ${desk}, reversed ${reversed}`, t => {
    const [a, b] = setup(t, reversed, ["abcdef"], undefined, ["Orig"]);
    assign(a, "A", desk, "Desk");
    assign(a, "A", 1, "Lamp");
    assign(b, "A", window, "Window");
    const both = exchange(a, b);
    assert.equal(both.map(pair => pair[0]).join(""), "abcdef");
    assert.deepEqual(both.filter(pair => pair[1]).map(pair => pair[1]).sort(), ["Desk", "Lamp", "Orig", "Window"]);
    assert.deepEqual(both.at(-1), ["abcdef".slice(window), "Orig"]);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b).at(-1), ["abcdef".slice(desk + 1), "Orig"]);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), both);
  });
}

for (const writer of [true, false]) for (const offset of [0, 1]) {
  test(`Enter at separator offset ${offset} leaves the original member joinable, Writer ${writer}`, t => {
    const [a, b] = setup(t, false, ["abc", "def"], " / ", ["VA", "VB"]);
    if (writer) assign(a, "A", 3 + offset, "Enter", 3 + offset);
    else written(a.commands.splitRow(anchor(a, offset, offset, "B")));
    const tail = [" / def".slice(offset), ""];
    assert.deepEqual(exchange(a, b), [["abc" + " / ".slice(0, offset), "VA<br>VB"], tail]);
    written(b.commands.unjoinRow("B"));
    const apart = [["abc", "VA"], ["", "VB"], tail];
    assert.deepEqual(exchange(a, b), apart);
    written(a.commands.joinRow("B", "A", ""));
    assert.deepEqual(exchange(a, b), [["abc", "VA<br>VB"], tail]);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), apart);
  });
}

test("A Visual on a letter typed inside a former separator leaves its original beat joinable", t => {
  const [a, b] = setup(t, false, ["abc", "def"], " / ");
  written(a.commands.typeText(anchor(a, 1, 1, "B"), "X", {}));
  written(a.commands.unjoinRow("B"));
  assert.deepEqual(exchange(a, b), [["abc", ""], ["Xdef", ""]]);
  assign(b, "B", 1, "Desk");
  assert.deepEqual(exchange(a, b), [["abc", ""], ["X", "Desk"], ["def", ""]]);
  written(a.commands.joinRow("B", "Desk1", " "));
  assert.deepEqual(exchange(a, b), [["abc", ""], ["X def", "Desk"]]);
});

for (const glue of [" ", " / "]) for (const lowerFirst of [true, false]) {
  test(`An empty join chain interrupted twice restores its separator once, glue ${JSON.stringify(glue)}, lower first ${lowerFirst}`, t => {
    const old = open(seed({ rows: [{ id: "B", audioText: "cd" }, { id: "C", audioText: "" }, { id: "D", audioText: "ef" }] }));
    t.after(() => old.close());
    written(old.commands.joinRow("C", "B", glue));
    written(old.commands.joinRow("D", "C", glue));
    const upper = written(old.commands.splitRow(anchor(old, 2, 2, "B"))).created;
    const lower = written(old.commands.splitRow(anchor(old, 0, 0, "C"))).created;
    const state = convertJoinHead(old.encodeState()).state;
    const a = open(state, 1502), b = open(state, 1503);
    t.after(() => { a.close(); b.close(); });
    assert.deepEqual(exchange(a, b), [["cd", ""], ["", ""], ["", ""], ["", ""], ["ef", ""]]);
    for (const session of [old, a]) written(session.commands.removeRows([lowerFirst ? lower : upper]));
    const partial = exchange(a, b);
    assert.deepEqual(partial, [["cd", ""], ["", ""], ["ef", ""]]);
    assert.deepEqual(a.document(), old.document());
    for (const session of [old, a]) written(session.commands.removeRows([lowerFirst ? upper : lower]));
    assert.deepEqual(a.document(), old.document());
    replayJoined(a, b, partial, [["cd" + glue + "ef", ""]]);
  });
}

test("Unjoining above an empty member preserves a visible separator on the next member", t => {
  const old = open(seed({ rows: [{ id: "A", audioText: "cd" }, { id: "B", audioText: "" }, { id: "C", audioText: "ef" }] }));
  t.after(() => old.close());
  written(old.commands.joinRow("B", "A", " / "));
  written(old.commands.joinRow("C", "B", " / "));
  const state = convertJoinHead(old.encodeState()).state;
  const a = open(state, 1502), b = open(state, 1503);
  t.after(() => { a.close(); b.close(); });
  const before = exchange(a, b);
  assert.deepEqual(before, [["cd / ef", ""]]);
  written(a.commands.unjoinRow("B"));
  replayJoined(a, b, before, [["cd", ""], [" / ef", ""]]);
});

test("An inactive join after an empty member uses the text of the entire upper row on conversion", t => {
  const initial = open(seed({ rows: [{ id: "P", audioText: "zz" }, { id: "A", audioText: "" }, { id: "B", audioText: "cd" }] }));
  written(initial.commands.joinRow("A", "P", " "));
  const a = open(initial.encodeState(), 1502), b = open(initial.encodeState(), 1503);
  t.after(() => { initial.close(); a.close(); b.close(); });
  written(a.commands.joinRow("B", "A", " / "));
  const { created } = written(b.commands.splitRow(anchor(b, 2, 2, "P")));
  exchange(a, b);
  const converted = open(convertJoinHead(a.encodeState()).state);
  t.after(() => converted.close());
  for (const session of [a, converted]) {
    written(session.commands.typeText(anchor(session, 0, 0, "A"), "hi", {}));
    assert.deepEqual(session.document().rows.map(r => r.audioText), ["zz", "", "hi / cd"]);
    const copy = open(session.encodeState());
    try { assert.deepEqual(copy.document(), session.document()); } finally { copy.close(); }
    written(session.commands.undo());
    assert.deepEqual(session.document().rows.map(r => r.audioText), ["zz", "", "cd"]);
    written(session.commands.removeRows([created]));
    assert.deepEqual(session.document().rows.map(r => r.audioText), ["zz / cd"]);
  }
});

for (const restore of [true, false]) for (const adjacent of [false, true]) test(`Rejoin after removal, restore ${restore}, adjacent ${adjacent}`, t => {
  const [a, b] = setup(t, false, adjacent ? ["ab"] : ["ab", "cd"]);
  const id = adjacent ? written(a.commands.insertAdjacentBeat("A", "below")).created : "B";
  if (adjacent) written(a.commands.typeText(anchor(a, 0, 0, id), "cd", {}));
  const original = exchange(a, b);
  const marker = Y.encodeSnapshotV2(Y.snapshot(a.ydoc));
  written(a.commands.removeRows([id]));
  if (restore) {
    const { update } = prepareNativeHistoryRestore(a.encodeState(), marker);
    assert.ok(update);
    receive(a, update);
  } else written(a.commands.undo());
  assert.deepEqual(exchange(a, b), original);
  written(a.commands.joinRow(id, "A", " / "));
  written(a.commands.replaceText(anchor(a, 0, 3, id), [{ text: " - ", marks: {} }]));
  written(a.commands.unjoinRow(id));
  assert.deepEqual(exchange(a, b), [["ab", ""], [" - cd", ""]]);
  written(b.commands.joinRow(id, "A", " "));
  assert.deepEqual(exchange(a, b), [["ab  - cd", ""]]);
});

test("Restoring across the upgrade rejects a legacy cut that could not pass conversion", t => {
  const old = open(seed({ rows: [{ id: "A", audioText: "g" }, { id: "B", audioText: "" }, { id: "C", audioText: "i" }] }));
  t.after(() => old.close());
  const records = old.ydoc.getMap<Y.Map<unknown>>("beats"), rank = records.get("B")?.get("rank");
  records.delete("B");
  written(old.commands.joinRow("C", "A", ""));
  const cut = Y.encodeSnapshotV2(Y.snapshot(old.ydoc));
  const incomplete = old.encodeState();
  assert.throws(() => convertJoinHead(incomplete), /malformed/);
  assert.deepEqual(old.encodeState(), incomplete);
  const record = new Y.Map<unknown>();
  records.set("B", record);
  record.set("rank", rank);
  const bytes = old.encodeState();
  assert.throws(() => convertJoinHead(bytes, [cut]), /malformed/);
  const converted = convertJoinHead(bytes);
  assert.throws(() => prepareNativeHistoryRestore(converted.state, cut), /malformed/);
});

test("Restoring a cut with an orphaned boundary keeps the old joined row intact", t => {
  const [a, b] = setup(t, false, ["g", "", "i"]);
  const records = a.ydoc.getMap<Y.Map<unknown>>("beats");
  const rank = records.get("B")?.get("rank");
  records.delete("B");
  written(a.commands.joinRow("C", "A", ""));
  const cut = Y.encodeSnapshotV2(Y.snapshot(a.ydoc));
  assert.deepEqual(exchange(a, b), [["gi", ""]]);
  const record = new Y.Map<unknown>();
  records.set("B", record);
  record.set("rank", rank);
  assert.deepEqual(exchange(a, b), [["g", ""], ["", ""], ["i", ""]]);
  const { update } = prepareNativeHistoryRestore(a.encodeState(), cut);
  assert.ok(update);
  receive(a, update);
  assert.deepEqual(exchange(a, b), [["gi", ""]]);
});

for (const reverse of [false, true]) {
  for (const former of [false, true]) test(`Peer typing stays on the selected prefix before its start, former separator ${former}, reverse ${reverse}`, t => {
    const [a, b] = setup(t, reverse, ["abc", "def"], " / ", ["VA", "VB"]);
    if (former) {
      written(a.commands.typeText(anchor(a, 1, 1, "B"), "X", {}));
      written(a.commands.unjoinRow("B"));
    } else written(a.commands.deleteText(anchor(a, 0, 3)));
    const prior = exchange(a, b);
    const id = former ? "B" : "A";
    const point = a.narrationCaret(id, 0, true);
    assert.ok(point);
    written(a.commands.typeText(anchor(a, point.offset, point.offset, point.beat), "Y", {}));
    assign(b, id, former ? 1 : 3, "Desk");
    const both = former ? [["abc", "VA"], ["YX", "Desk"], ["def", "VB"]] : [["Y / ", "Desk"], ["def", "VA<br>VB"]];
    assert.deepEqual(exchange(a, b), both);
    written(b.commands.undo());
    const last = prior.at(-1);
    assert.ok(last);
    assert.deepEqual(exchange(a, b), [...prior.slice(0, -1), ["Y" + last[0], last[1]]]);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), both);
    if (former) {
      written(b.commands.removeRows(["Desk1"]));
      assert.deepEqual(exchange(a, b), [["abc", "VA"], ["def", "VB"]]);
      written(a.commands.joinRow("B", "A", " "));
      assert.deepEqual(exchange(a, b), [["abc def", "VA<br>VB"]]);
    }
  });

  test("Rejoin after two splits inside the same separator, reverse " + reverse, t => {
    const [a, b] = setup(t, reverse, ["abc", "def"], " / ", ["VA", "VB"]);
    written(a.commands.splitRow(anchor(a, 1, 1, "B")));
    written(b.commands.splitRow(anchor(b, 2, 2, "B")));
    const rows = exchange(a, b);
    assert.equal(rows.map(r => r[0]).join(""), "abc / def");
    written(a.commands.replaceText(anchor(a, 0, 1, "B"), [{ text: "-", marks: {} }]));
    written(a.commands.unjoinRow("B"));
    exchange(a, b);
    written(b.commands.joinRow("B", "A", " "));
    assert.deepEqual(exchange(a, b), [["abc -", "VA<br>VB"], ...rows.slice(1)]);
  });

  test("Rejoin after assigning a Visual across a carried separator, reverse " + reverse, t => {
    const [a, b] = setup(t, reverse, ["ab", "cd"], " / ");
    written(a.commands.splitRow(anchor(a, 1)));
    written(b.commands.unjoinRow("B"));
    written(b.commands.joinRow("B", "A", " * "));
    exchange(a, b);
    const tail = a.document().rows[1]?.id;
    assert.ok(tail);
    assign(a, tail, 2, "Desk");
    assert.deepEqual(exchange(a, b), [["a", ""], ["b ", "Desk"], ["*  / cd", ""]]);
    written(a.commands.unjoinRow("B"));
    const before = exchange(a, b);
    const above = b.readRow("Desk1")?.members.at(-1);
    assert.ok(above);
    written(b.commands.joinRow("B", above, " "));
    const after = [["a", ""], ["b", "Desk"], [" ", ""], ["*  / cd", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });

  test("Split the emptied beat after a concurrent rejoin and join it again, reverse " + reverse, t => {
    const [a, b] = setup(t, reverse, ["ab", "cd"], " / ");
    written(a.commands.splitRow(anchor(a, 1)));
    written(b.commands.unjoinRow("B"));
    written(b.commands.joinRow("B", "A", " * "));
    assert.deepEqual(exchange(a, b), [["a", ""], ["b *  / cd", ""]]);
    written(a.commands.unjoinRow("B"));
    const above = a.document().rows[1]?.id;
    assert.ok(above);
    assert.deepEqual(a.narrationCaret("B", 0, true), { beat: "B", offset: 0 });
    written(a.commands.splitRow(anchor(a, 0, 0, "B")));
    const before = exchange(a, b);
    assert.deepEqual(before, [["a", ""], ["b", ""], ["", ""], ["", ""], [" / cd", ""]]);
    written(b.commands.joinRow("B", above, " "));
    const after = [["a", ""], ["b", ""], ["", ""], [" / cd", ""]];
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
  });

  for (const split of [true, false]) test(`A concurrent rejoin stays after the upper words, split ${split}, reverse ${reverse}`, t => {
    const [a, b] = setup(t, reverse, ["ab", "cd"], " / ", ["VA", "VB"]);
    if (split) written(a.commands.splitRow(anchor(a, 1)));
    else assign(a, "A", 1, "Desk");
    written(b.commands.unjoinRow("B"));
    written(b.commands.joinRow("B", "A", " * "));
    const rows = exchange(a, b);
    assert.deepEqual(rows, [["a", split ? "VA<br>VB" : "Desk"], ["b *  / cd", split ? "" : "VA<br>VB"]]);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b).map(r => r[0]).join(""), "ab / cd");
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), rows);
  });
}

for (const writer of [true, false]) for (const move of [true, false]) {
  test(`The first half keeps its Visuals after a split part leaves, Writer ${writer}, move ${move}`, t => {
    const [a, b] = setup(t, false, ["abc", "def"], " ", ["VA", "VB"]);
    if (writer) assign(a, "A", 1, "Enter", 1);
    else written(a.commands.splitRow(anchor(a, 1)));
    const tail = a.document().rows[1]?.id;
    assert.ok(tail);
    const part = a.readRow(tail)?.members[1];
    assert.ok(part);
    written(a.commands.unjoinRow(part));
    const before = exchange(a, b);
    if (move) written(b.commands.moveBlocks([{ kind: "beat", id: part }], { kind: "beat", id: "A" }));
    else written(b.commands.removeRows([part]));
    const expected = [...(move ? [[" def", ""]] : []), ["a", "VA<br>VB"], ["bc", ""]];
    assert.deepEqual(exchange(a, b), expected);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), expected);
  });
}

function replayJoined(a: RestoreTestSession, b: RestoreTestSession, before: ReturnType<typeof exchange>, after: string[][]) {
  assert.deepEqual(exchange(a, b), after);
  written(a.commands.undo());
  assert.deepEqual(exchange(a, b), before);
  written(a.commands.redo());
  assert.deepEqual(exchange(a, b), after);
}

for (const reverse of [false, true]) {
  for (const writer of [true, false]) test(`Later narration stays with the rejoined member, Writer ${writer}, reverse ${reverse}`, t => {
    const [a, b] = setup(t, reverse, ["ab", "cd"], " / ", ["VA", "VB"]);
    if (writer) assign(a, "A", 1, "Enter", 1);
    else written(a.commands.splitRow(anchor(a, 1)));
    const tail = a.document().rows[1]?.id;
    assert.ok(tail);
    written(a.commands.unjoinRow("B"));
    written(a.commands.typeText(anchor(a, 0, 0, "B"), "hello", {}));
    const before = exchange(a, b);
    written(a.commands.joinRow("B", tail, " + "));
    replayJoined(a, b, before, [["a", "VA"], ["b + hello", "VB"], [" / cd", ""]]);
  });

  test("Replace a later separator after assigning a displaced prefix, reverse " + reverse, t => {
    const [a, b] = setup(t, reverse, ["abc", "def"], " / ", ["VA", "VB"]);
    written(a.commands.typeText(anchor(a, 1, 1, "B"), "X", {}));
    written(a.commands.unjoinRow("B"));
    assign(a, "B", 1, "Desk");
    written(a.commands.joinRow("B", "Desk1", " * "));
    const before = exchange(a, b);
    assert.deepEqual(before, [["abc", "VA"], ["X * def", "Desk<br>VB"]]);
    written(a.commands.replaceText(anchor(a, 0, 3, "B"), [{ text: " - ", marks: {} }]));
    replayJoined(a, b, before, [["abc", "VA"], ["X - def", "Desk<br>VB"]]);
    written(b.commands.unjoinRow("B"));
    replayJoined(b, a, [["abc", "VA"], ["X - def", "Desk<br>VB"]], [["abc", "VA"], ["X", "Desk"], [" - def", "VB"]]);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), [["abc", "VA"], ["X - def", "Desk<br>VB"]]);
    written(a.commands.removeRows(["B"]));
    assert.deepEqual(exchange(a, b), [["abc", "VA"], ["X", "Desk"], ["def", ""]]);
  });

  for (const remove of [true, false]) test(`Split and concurrent rejoin followed by removal ${remove}, reverse ${reverse}`, t => {
    const [a, b] = setup(t, reverse, ["ab", "cd"], " / ", ["VA", "VB"]);
    written(a.commands.splitRow(anchor(a, 1)));
    written(b.commands.unjoinRow("B"));
    written(b.commands.joinRow("B", "A", " * "));
    const tail = a.document().rows[1]?.id;
    assert.ok(tail);
    assert.deepEqual(exchange(a, b), [["a", "VA<br>VB"], ["b *  / cd", ""]]);
    if (remove) {
      written(a.commands.unjoinRow("B"));
      written(a.commands.typeText(anchor(a, 0, 0, "B"), "hello", {}));
      const before = exchange(a, b);
      written(a.commands.removeRows(["B"]));
      replayJoined(a, b, before, [["a", "VA"], ["b / cd", ""]]);
    } else {
      written(a.commands.typeText(anchor(a, 1), "z", {}));
      assign(a, "A", 1, "Enter", 1);
      assert.deepEqual(exchange(a, b), [["a", "VA<br>VB"], ["z", ""], ["b *  / cd", ""]]);
      const part = a.readRow(tail)?.members[1];
      assert.ok(part);
      written(a.commands.unjoinRow("B"));
      written(a.commands.joinRow("B", tail, " "));
      const before = exchange(a, b);
      written(a.commands.joinRow(part, "B", " "));
      replayJoined(a, b, before, [["a", "VA"], ["z", ""], ["b  / cd", "VB"]]);
    }
  });

  test("Carrying an empty member keeps the next Visual's peer insertion, reverse " + reverse, t => {
    const [a, b] = setup(t, reverse, ["abc", "def"], " / ", ["VA", "VB"]);
    written(a.commands.deleteText(anchor(a, 0, 3)));
    exchange(a, b);
    const point = a.narrationCaret("A", 0, true);
    assert.ok(point);
    written(a.commands.typeText(anchor(a, point.offset, point.offset, point.beat), "Y", {}));
    assign(b, "A", 3, "Desk");
    exchange(a, b);
    written(a.commands.typeText(anchor(a, 0), "pq", {}));
    const before = exchange(a, b);
    assign(a, "A", 1, "Enter", 1);
    replayJoined(a, b, before, [["p", "VA<br>VB"], ["q", ""], ["Y / ", "Desk"], ["def", ""]]);
    written(a.commands.unjoinRow("B"));
    written(a.commands.joinRow("B", "Enter1", " "));
    assert.deepEqual(exchange(a, b), [["p", "VA"], ["q", "VB"], ["", ""], ["Y / ", "Desk"], ["def", ""]]);
  });

  for (const lead of ["Y", "YQ"]) test(`Enter after the first letter of peer prefix ${lead}, reverse ${reverse}`, t => {
    const [a, b] = setup(t, reverse, ["abc", "def"], " / ", ["VA", "VB"]);
    written(a.commands.typeText(anchor(a, 1, 1, "B"), "X", {}));
    written(a.commands.unjoinRow("B"));
    exchange(a, b);
    written(a.commands.typeText(anchor(a, 0, 0, "B"), lead, {}));
    assign(b, "B", 1, "Desk");
    const before = exchange(a, b);
    assert.deepEqual(before, [["abc", "VA"], [lead + "X", "Desk"], ["def", "VB"]]);
    assign(a, "Desk1", 1, "Enter", 1);
    const after = [["abc", "VA"], ["Y", "Desk"], [lead.slice(1) + "X", ""], ["def", "VB"]];
    replayJoined(a, b, before, after);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), [["abc", "VA"], ["Y", "VB"], [lead.slice(1) + "Xdef", ""]]);
    assert.deepEqual(readNativeOnce(declareNativeRoots(a.ydoc), reader => reader.problems()), []);
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after);
    written(b.commands.removeRows(["Enter1"]));
    replayJoined(b, a, after, [["abc", "VA"], ["Y", "Desk"], ["def", "VB"]]);
  });
}

for (const writer of [true, false]) for (const move of [true, false]) {
  test(`A later joined split survives moving or removing the first tail, Writer ${writer}, move ${move}`, t => {
    const [a, b] = setup(t, false, ["abcd", "ef"], " ", ["VA", "VB"]);
    if (writer) assign(a, "A", 1, "First", 1);
    else written(a.commands.splitRow(anchor(a, 1)));
    const tail = a.document().rows[1]?.id;
    assert.ok(tail);
    if (writer) assign(a, tail, 1, "Second", 1);
    else written(a.commands.splitRow(anchor(a, 1, 1, tail)));
    const before = exchange(a, b);
    assert.deepEqual(before, [["a", "VA<br>VB"], ["b", ""], ["cd ef", ""]]);
    const members = a.readRow(tail)?.members;
    assert.ok(members);
    if (move) written(b.commands.moveBlocks([{ kind: "beat", id: tail }], { kind: "beat", id: "A" }));
    else written(b.commands.removeRows(members));
    replayJoined(b, a, before, [...(move ? [["b", ""]] : []), ["a", "VA<br>VB"], ["cd ef", ""]]);
  });
}

for (const reverse of [false, true]) {
  test("Removing a split tail keeps the original Visual joinable, reverse " + reverse, t => {
    const [a, b] = setup(t, reverse, ["abcdef"], undefined, ["VA"]);
    written(a.commands.typeText(anchor(a, 0), "YQ", {}));
    assign(b, "A", 2, "Desk");
    assert.deepEqual(exchange(a, b), [["YQab", "Desk"], ["cdef", "VA"]]);
    assign(a, "Desk1", 1, "Enter", 1);
    const before = exchange(a, b);
    assert.deepEqual(before, [["Y", "Desk"], ["Qab", ""], ["cdef", "VA"]]);
    written(a.commands.removeRows(["Enter1"]));
    replayJoined(a, b, before, [["Y", "Desk"], ["cdef", "VA"]]);
    written(b.commands.joinRow("A", "Desk1", " "));
    assert.deepEqual(exchange(a, b), [["Y cdef", "Desk<br>VA"]]);
  });

  for (const writer of [true, false]) test(`Undoing a Visual after Enter keeps the original beat joinable, Writer ${writer}, reverse ${reverse}`, t => {
    const [a, b] = setup(t, reverse, ["abc", "def"], " / ", ["VA", "VB"]);
    written(a.commands.typeText(anchor(a, 1, 1, "B"), "X", {}));
    written(a.commands.unjoinRow("B"));
    exchange(a, b);
    written(a.commands.typeText(anchor(a, 0, 0, "B"), "Y", {}));
    assign(b, "B", 1, "Desk");
    exchange(a, b);
    if (writer) assign(a, "Desk1", 1, "Enter", 1);
    else written(a.commands.splitRow(anchor(a, 1, 1, "Desk1")));
    exchange(a, b);
    written(b.commands.undo());
    const before = exchange(a, b);
    assert.deepEqual(before, [["abc", "VA"], ["Y", "VB"], ["Xdef", ""]]);
    written(a.commands.joinRow("B", "A", " * "));
    replayJoined(a, b, before, [["abc * Y", "VA<br>VB"], ["Xdef", ""]]);
  });

  test("Replacing a later separator on a multi-member Visual keeps its suffix below it, reverse " + reverse, t => {
    const [a, b] = setup(t, reverse, ["abc", "def"], " / ", ["VA", "VB"]);
    assign(a, "A", 7, "Desk");
    const last = a.readRow("Desk1")?.members.at(-1);
    assert.ok(last);
    written(a.commands.joinRow("A", last, " * "));
    const before = exchange(a, b);
    assert.deepEqual(before, [["abc / d * ef", "Desk<br>VA<br>VB"]]);
    written(b.commands.replaceText(anchor(b, 0, 3), [{ text: " - ", marks: {} }]));
    const after = [["abc / d - ef", "Desk<br>VA<br>VB"]];
    replayJoined(b, a, before, after);
    written(a.commands.unjoinRow("A"));
    replayJoined(a, b, after, [["abc / d", "Desk"], [" - ef", "VA<br>VB"]]);
  });

  for (const writer of [true, false]) test(`Second split keeps the peer's leading text, Writer ${writer}, reverse ${reverse}`, t => {
    const [a, b] = setup(t, reverse, ["abc", "def"], " / ", ["VA", "VB"]);
    written(a.commands.deleteText(anchor(a, 0, 3)));
    exchange(a, b);
    const point = a.narrationCaret("A", 0, true);
    assert.ok(point);
    written(a.commands.typeText(anchor(a, point.offset, point.offset, point.beat), "Y", {}));
    assign(b, "A", 3, "Desk");
    exchange(a, b);
    written(a.commands.typeText(anchor(a, 0), "pqr", {}));
    assign(a, "A", 1, "Enter", 1);
    const before = exchange(a, b);
    assert.deepEqual(before, [["p", "VA<br>VB"], ["qr", ""], ["Y / ", "Desk"], ["def", ""]]);
    if (writer) assign(a, "Enter1", 1, "Second", 1);
    else written(a.commands.splitRow(anchor(a, 1, 1, "Enter1")));
    const after = [["p", "VA<br>VB"], ["q", ""], ["r", ""], ["Y / ", "Desk"], ["def", ""]];
    replayJoined(a, b, before, after);
    const members = b.readRow("Enter1")?.members;
    assert.ok(members);
    written(b.commands.removeRows(members));
    replayJoined(b, a, after, [["p", "VA<br>VB"], ["r", ""], ["Y / ", "Desk"], ["def", ""]]);
  });
}

test("A Visual on the split tail preserves the upper Visuals after removing the remainder", t => {
  const [a, b] = setup(t, false, ["abcd", "ef"], " ", ["VA", "VB"]);
  const tail = written(a.commands.splitRow(anchor(a, 1))).created;
  assign(a, tail, 1, "Desk");
  const before = exchange(a, b);
  assert.deepEqual(before, [["a", "VA<br>VB"], ["b", "Desk"], ["cd ef", ""]]);
  const members = a.readRow(tail)?.members;
  assert.ok(members);
  written(b.commands.removeRows(members));
  replayJoined(b, a, before, [["a", "VA<br>VB"], ["b", "Desk"]]);
});

for (const writer of [true, false]) for (const move of [true, false]) {
  test(`Splitting after Unjoin keeps the original Visuals above, Writer ${writer}, move ${move}`, t => {
    const [a, b] = setup(t, false, ["abcd", "ef"], " ", ["VA", "VB"]);
    const tail = written(a.commands.splitRow(anchor(a, 1))).created;
    const part = a.readRow(tail)?.members[1];
    assert.ok(part);
    written(a.commands.unjoinRow(part));
    if (writer) assign(a, tail, 1, "Second", 1);
    else written(a.commands.splitRow(anchor(a, 1, 1, tail)));
    const before = exchange(a, b);
    assert.deepEqual(before, [["a", "VA<br>VB"], ["b", ""], ["cd", ""], [" ef", ""]]);
    if (move) written(b.commands.moveBlocks([{ kind: "beat", id: tail }], { kind: "beat", id: "A" }));
    else written(b.commands.removeRows([tail]));
    replayJoined(b, a, before, [...(move ? [["b", ""]] : []), ["a", "VA<br>VB"], ["cd", ""], [" ef", ""]]);
  });
}

for (const reverse of [false, true]) {
  test("A later join after a split at the start uses the newly typed words, reverse " + reverse, t => {
    const [a, b] = setup(t, reverse, ["ab", "cd"], " ", ["VA", "VB"]);
    const tail = written(a.commands.splitRow(anchor(a, 0))).created;
    written(a.commands.unjoinRow("B"));
    written(a.commands.typeText(anchor(a, 0, 0, "B"), "X", {}));
    const before = exchange(a, b);
    assert.deepEqual(before, [["", "VA"], ["ab", ""], ["X", "VB"], [" cd", ""]]);
    written(a.commands.joinRow("B", tail, " / "));
    replayJoined(a, b, before, [["", "VA"], ["ab / X", "VB"], [" cd", ""]]);
  });

  test("Rejoin after a peer split leaves only the original separator on its tail, reverse " + reverse, t => {
    const [a, b] = setup(t, reverse, ["ab", "cd"], " / ", ["VA", "VB"]);
    written(a.commands.unjoinRow("B"));
    written(b.commands.splitRow(anchor(b, 2)));
    assign(a, "B", 1, "Desk");
    const before = exchange(a, b);
    assert.deepEqual(before, [["ab", "VA"], [" / ", ""], ["c", "Desk"], ["d", "VB"]]);
    written(a.commands.joinRow("B", "Desk1", " * "));
    replayJoined(a, b, before, [["ab", "VA"], [" / ", ""], ["c * d", "Desk<br>VB"]]);
  });
}

test("Rejoining an empty Visual member cannot revive an earlier join above newly typed words", t => {
  const [a, b] = setup(t, false, ["", "cd"], " / ", ["", "VB"]);
  assign(a, "A", 1, "L");
  written(a.commands.joinRow("A", "L1", " / "));
  written(a.commands.unjoinRow("B"));
  written(a.commands.typeText(anchor(a, 0), "bx", {}));
  written(a.commands.joinRow("L1", "B", " "));
  const before = exchange(a, b);
  assert.deepEqual(before, [["bx", ""], ["c", "VB<br>L"], ["d", ""]]);
  written(a.commands.joinRow("B", "A", " "));
  replayJoined(a, b, before, [["bx c", "VB<br>L"], ["d", ""]]);
});

for (const reverse of [false, true]) for (const joined of [false, true]) {
  for (const action of ["Split", "Enter", "Visual"]) {
    test(`${action} after overlapping prefixes keeps the empty Visual and no extra beat, joined ${joined}, reverse ${reverse}`, t => {
      const [a, b] = joined ? setup(t, reverse, ["ab", "def"], " ") : setup(t, reverse, ["abcdef"]);
      assign(a, "A", 1, "Desk");
      assign(b, "A", joined ? 1 : 3, "Window");
      const before = exchange(a, b), tail = joined ? " def" : "cdef";
      const visuals = reverse ? [["", "Window"], ["a", "Desk"]] : [["", "Desk"], ["a", "Window"]];
      assert.deepEqual(before, [...visuals, ["b" + tail, ""]]);
      if (action === "Split") {
        const point = a.anchorProjectedCaret("A", false, 1);
        assert.ok(point);
        written(a.commands.splitRow(point));
      } else assign(a, "A", 1, "Again", action === "Enter" ? 1 : 0);
      replayJoined(a, b, before, [...visuals, ["b", action === "Visual" ? "Again" : ""], [tail, ""]]);
      written(a.commands.undo());
      written(b.commands.undo());
      assert.deepEqual(exchange(a, b), [["a", "Desk"], ["b" + tail, ""]]);
      written(b.commands.redo());
      assert.deepEqual(exchange(a, b), before);
    });
  }
}

function rejoinedDesk(t: TestContext, reverse: boolean, replace: boolean) {
  const [a, b] = setup(t, reverse, ["abc", "def"], " / ", ["VA", "VB"]);
  rejoinDesk(a, replace);
  return [a, b] as const;
}

function rejoinDesk(a: RestoreTestSession, replace: boolean) {
  assign(a, "A", 7, "Desk");
  const last = a.readRow("Desk1")?.members.at(-1);
  assert.ok(last);
  written(a.commands.joinRow("A", last, " * "));
  if (replace) written(a.commands.replaceText(anchor(a, 0, 3), [{ text: "here", marks: {} }]));
}

const deskVisuals = "Desk<br>VA<br>VB";

for (const reverse of [false, true]) for (const joined of [false, true]) {
  test(`Moving the remainder above concurrent Visuals keeps its joins until Unjoin, joined ${joined}, reverse ${reverse}`, t => {
    const [a, b] = setup(t, reverse, ["abcdef", "ghi", "end"], joined ? " / " : undefined, ["VA", "VB"]);
    assign(a, "A", 1, "Desk");
    assign(b, "A", 2, "Window");
    const before = exchange(a, b), first = a.document().rows[0], members = a.readRow("A")?.members;
    assert.ok(first && members);
    const visuals = [["", reverse ? "Window" : "Desk"], [joined ? "ab" : "a", reverse ? "Desk" : "Window"]];
    const tail = joined ? ["cdef / ghi", "VA<br>VB"] : ["bcdef", "VA"];
    const rest = [...(joined ? [] : [["ghi", "VB"]]), ["end", ""]];
    assert.deepEqual(before, [...visuals, tail, ...rest]);
    written(a.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: first.id }));
    const moved = [tail, ...visuals, ...rest];
    replayJoined(a, b, before, moved);
    assert.deepEqual(b.readRow("A")?.members, members);
    const last = members.at(-1);
    assert.ok(last);
    written(b.commands.unjoinRow(last));
    const separate = joined ? [["cdef", "VA<br>VB"], [" / ghi", ""]] : [["b", "VA"], ["cdef", ""]];
    replayJoined(b, a, moved, [...separate, ...visuals, ...rest]);
  });
}

for (const reverse of [false, true]) for (const move of ["prefix", "neighbour"]) {
  for (const edit of ["Split", "Enter", "Visual"]) for (const concurrent of [false, true]) {
    test(`${edit} on a joined suffix while moving the ${move}, concurrent ${concurrent}, reverse ${reverse}`, t => {
      const [a, b] = setup(t, reverse, ["abc", "def", "end"], " / ", ["VA", "VB", "VC"]);
      assign(a, "A", 1, "Desk");
      const desk = ["a", "Desk"], end = ["end", "VC"], tail = ["bc / def", "VA<br>VB"];
      assert.deepEqual(exchange(a, b), [desk, tail, end]);
      const prefix = move === "prefix";
      written(a.commands.moveBlocks([{ kind: "beat", id: prefix ? "Desk1" : "C" }], prefix ? null : { kind: "beat", id: "A" }));
      const moved = prefix ? [tail, end, desk] : [desk, end, tail];
      if (!concurrent) assert.deepEqual(exchange(a, b), moved);
      if (edit === "Split") {
        const point = b.anchorProjectedCaret("A", false, 1);
        assert.ok(point);
        written(b.commands.splitRow(point));
      } else assign(b, "A", 1, "Again", edit === "Enter" ? 1 : 0);
      const divided = edit === "Visual" ? [["b", "Again"], ["c / def", "VA<br>VB"]] : [["b", "VA<br>VB"], ["c / def", ""]];
      const after = prefix ? [...divided, end, desk] : [desk, end, ...divided];
      replayJoined(b, a, moved, after);
      written(a.commands.undo());
      assert.deepEqual(exchange(a, b), [desk, ...divided, end]);
      written(a.commands.redo());
      assert.deepEqual(exchange(a, b), after);
    });
  }

  test(`Moving the ${move} keeps the joined suffix after a short Visual, reverse ${reverse}`, t => {
    const [a, b] = setup(t, reverse, ["abc", "def", "end", "next"], " / ", ["VA", "VB", "VC"]);
    assign(a, "A", 1, "Desk");
    const before = exchange(a, b), members = a.readRow("A")?.members;
    const desk = ["a", "Desk"], tail = ["bc / def", "VA<br>VB"], end = ["end", "VC"], next = ["next", ""];
    assert.deepEqual(before, [desk, tail, end, next]);
    assert.ok(members && members.length === 4);
    const point = b.anchorProjectedCaret("A", false, 1);
    assert.ok(point);
    const prefix = move === "prefix";
    written(a.commands.moveBlocks([{ kind: "beat", id: prefix ? "Desk1" : "C" }], prefix ? null : { kind: "beat", id: "A" }));
    const moved = prefix ? [tail, end, next, desk] : [desk, end, tail, next];
    replayJoined(a, b, before, moved);
    assert.deepEqual(b.readRow("A")?.members, members);
    written(b.commands.typeText(point, "X", {}));
    const typed = ["bXc / def", "VA<br>VB"];
    assert.deepEqual(exchange(a, b), prefix ? [typed, end, next, desk] : [desk, end, typed, next]);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [desk, typed, end, next]);
    written(a.commands.redo());
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), moved);
    const last = members.at(-1);
    assert.ok(last);
    written(b.commands.unjoinRow(last));
    const separate = [["bc", "VA<br>VB"], [" / def", ""]];
    replayJoined(b, a, moved, prefix ? [...separate, end, next, desk] : [desk, end, ...separate, next]);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), moved);
    const cut = members[2];
    assert.ok(cut);
    written(b.commands.unjoinRow(cut));
    const unjoined = [["", "VA<br>VB"], ["bc / def", ""]];
    replayJoined(b, a, moved, prefix ? [...unjoined, end, next, desk] : [desk, end, ...unjoined, next]);
  });
}

function dividedDesk(from: number, to: number) {
  const text = "abc / dhereef";
  if (from === to) return [[text.slice(0, from), deskVisuals], [text.slice(to), ""]];
  if (from === 0) return [[text.slice(0, to), "Again"], [text.slice(to), deskVisuals]];
  return [[text.slice(0, from), deskVisuals], [text.slice(from, to), "Again"], [text.slice(to), ""]];
}

for (const reverse of [false, true]) {
  for (const [from, to, moved] of [[1, 1, 0], [9, 9, 1], [0, 8, 0], [0, 8, 1], [1, 9, 0], [1, 9, 1], [1, 9, 2]] as const) {
    test(`Moving row ${moved} after dividing a rejoin at ${from}..${to} keeps the other rows intact, reverse ${reverse}`, t => {
      const [a, b] = setup(t, reverse, ["abc", "def", "end", "next"], " / ", ["VA", "VB", "VC"]);
      rejoinDesk(a, true);
      assign(a, "Desk1", to, "Again", from);
      const beats = a.ydoc.getMap<Y.Map<unknown>>("beats"), last = beats.get("D"), rank = beats.get("C")?.get("rank");
      assert.ok(last && typeof rank === "string");
      last.set("rank", rank);
      const before = [...dividedDesk(from, to), ["end", "VC"], ["next", ""]];
      assert.deepEqual(exchange(a, b), before);
      const row = b.document().rows[moved], part = before[moved];
      assert.ok(row?.audioText && part);
      const caret = a.anchorProjectedCaret(row.id, false, 1);
      assert.ok(caret);
      const selection = a.resolveTextSelection(caret);
      assert.ok(selection);
      written(b.commands.moveBlocks([{ kind: "beat", id: row.id }], null));
      const after = [...before.toSpliced(moved, 1), part];
      replayJoined(b, a, before, after);
      assert.equal(last.get("rank"), rank);
      assert.equal(beats.get("C")?.get("rank"), rank);
      assert.deepEqual(a.resolveTextSelection(caret), selection);
      written(a.commands.typeText(caret, "X", {}));
      assert.deepEqual(exchange(a, b), [...after.slice(0, -1), [row.audioText.slice(0, 1) + "X" + row.audioText.slice(1), part[1]]]);
    });
  }

  test(`Moving a divided rejoin past a second Visual leaves its joined remainder intact, reverse ${reverse}`, t => {
    const [a, b] = setup(t, reverse, ["abc", "def", "ghi", "jkl"], " / ", ["VA", "VB", "VC", "VD"]);
    written(a.commands.joinRow("D", "C", " / "));
    assign(a, "C", 7, "Window");
    rejoinDesk(a, true);
    assign(a, "Desk1", 1, "Again", 1);
    const upper = ["a", deskVisuals], lower = ["bc / dhereef", ""];
    const other = [["ghi / j", "Window"], ["kl", "VC<br>VD"]];
    const before = [upper, lower, ...other];
    assert.deepEqual(exchange(a, b), before);
    written(b.commands.moveBlocks([{ kind: "beat", id: "Desk1" }], null));
    replayJoined(b, a, before, [lower, ...other, upper]);
  });

  for (const [from, to, moved, edited] of [[1, 1, 0, 0], [4, 8, 2, 0], [11, 11, 0, 2], [0, 8, 1, 2], [1, 7, 0, 1]] as const) {
    for (const action of ["Split", "Enter", "Visual"]) {
      test(`${action} after moving row ${moved} of a rejoin at ${from}..${to} divides only row ${edited}, reverse ${reverse}`, t => {
        const [a, b] = setup(t, reverse, ["abc", "def", "end"], " / ", ["VA", "VB"]);
        rejoinDesk(a, true);
        assign(a, "Desk1", to, "Again", from);
        const original = [...dividedDesk(from, to), ["end", ""]];
        const id = a.document().rows[moved]?.id, part = original[moved];
        assert.ok(id && part);
        written(a.commands.moveBlocks([{ kind: "beat", id }], null));
        const before = [...original.toSpliced(moved, 1), part];
        assert.deepEqual(exchange(a, b), before);
        const row = b.document().rows[edited], words = before[edited]?.[0], visual = before[edited]?.[1];
        assert.ok(row && words && visual !== undefined);
        if (action === "Split") {
          const caret = b.anchorProjectedCaret(row.id, false, 1);
          assert.ok(caret);
          written(b.commands.splitRow(caret));
        } else assign(b, row.id, 1, "New", action === "Enter" ? 1 : 0);
        const first = [words.slice(0, 1), action === "Visual" ? "New" : visual];
        const rest = [words.slice(1), action === "Visual" ? visual : ""];
        replayJoined(b, a, before, before.toSpliced(edited, 1, first, rest));
      });
    }
  }

  for (const [from, to] of [[1, 1], [0, 8], [1, 9]] as const) {
    test(`Concurrent moves of different parts of a rejoin at ${from}..${to} replay independently, reverse ${reverse}`, t => {
      const [a, b] = setup(t, reverse, ["abc", "def", "end", "next"], " / ", ["VA", "VB"]);
      rejoinDesk(a, true);
      assign(a, "Desk1", to, "Again", from);
      const [first, second, ...rest] = dividedDesk(from, to), end = ["end", ""], next = ["next", ""];
      assert.ok(first && second);
      const before = [first, second, ...rest, end, next];
      assert.deepEqual(exchange(a, b), before);
      const [upper, lower] = a.document().rows;
      assert.ok(upper && lower);
      written(a.commands.moveBlocks([{ kind: "beat", id: lower.id }], null));
      written(b.commands.moveBlocks([{ kind: "beat", id: upper.id }], { kind: "beat", id: "D" }));
      const both = [...rest, end, first, next, second];
      replayJoined(a, b, [second, ...rest, end, first, next], both);
      replayJoined(b, a, [first, ...rest, end, next, second], both);
    });

    test(`Dropping between the parts of a rejoin at ${from}..${to} leaves the Visuals on their words, reverse ${reverse}`, t => {
      const [a, b] = setup(t, reverse, ["abc", "def", "end"], " / ", ["VA", "VB"]);
      rejoinDesk(a, true);
      assign(a, "Desk1", to, "Again", from);
      const divided = dividedDesk(from, to), end = ["end", ""], before = [...divided, end];
      assert.deepEqual(exchange(a, b), before);
      const last = b.document().rows[divided.length - 1];
      assert.ok(last);
      written(b.commands.moveBlocks([{ kind: "beat", id: "C" }], { kind: "beat", id: last.id }));
      replayJoined(b, a, before, divided.toSpliced(divided.length - 1, 0, end));
    });
  }
}

for (const reverse of [false, true]) {
  for (const [from, to, removed] of [[1, 1, 0], [9, 9, 1], [0, 1, 0], [0, 8, 1], [1, 2, 0], [1, 2, 2], [6, 7, 0], [1, 9, 0], [1, 9, 2]] as const) {
    test(`Removing row ${removed} after dividing a rejoin at ${from}..${to} keeps the surviving words, reverse ${reverse}`, t => {
      const [a, b] = rejoinedDesk(t, reverse, true);
      assign(a, "Desk1", to, "Again", from);
      const before = exchange(a, b), expected = dividedDesk(from, to);
      assert.deepEqual(before, expected);
      const id = b.document().rows[removed]?.id;
      const row = id && b.readRow(id);
      assert.ok(row);
      written(b.commands.removeRows(row.members));
      replayJoined(b, a, before, expected.toSpliced(removed, 1));
    });
  }
}

for (const reverse of [false, true]) {
  for (const replace of [false, true]) for (const action of ["Split", "Enter", "prefix", "suffix"]) {
    test(`${action} keeps a later join in reading order, replacement ${replace}, reverse ${reverse}`, t => {
      const [a, b] = rejoinedDesk(t, reverse, replace);
      const before = exchange(a, b), text = replace ? "abc / dhereef" : "abc / d * ef";
      assert.deepEqual(before, [[text, deskVisuals]]);
      for (const cut of [1, 4, 7, 9, text.length - 1]) {
        if (action === "Split") {
          const point = a.anchorProjectedCaret("Desk1", false, cut);
          assert.ok(point);
          written(a.commands.splitRow(point));
        } else {
          assign(a, "Desk1", action === "suffix" ? text.length : cut, "Again", action === "prefix" ? 0 : cut);
        }
        const after = [[text.slice(0, cut), action === "prefix" ? "Again" : deskVisuals],
          [text.slice(cut), action === "prefix" ? deskVisuals : action === "suffix" ? "Again" : ""]];
        replayJoined(a, b, before, after);
        written(a.commands.undo());
        assert.deepEqual(exchange(a, b), before);
      }
      if (replace) {
        written(a.commands.undo());
        assert.deepEqual(exchange(a, b), [["abc / d * ef", deskVisuals]]);
        written(a.commands.redo());
        assert.deepEqual(exchange(a, b), before);
      }
    });
  }

  for (const action of ["Split", "Enter", "prefix", "suffix"]) {
    test(`${action} divides replacement words after Unjoin, reverse ${reverse}`, t => {
      const [a, b] = rejoinedDesk(t, reverse, true);
      written(a.commands.unjoinRow("A"));
      const before = exchange(a, b);
      assert.deepEqual(before, [["abc / d", "Desk"], ["hereef", "VA<br>VB"]]);
      if (action === "Split") written(a.commands.splitRow(anchor(a, 1)));
      else assign(a, "A", action === "suffix" ? 6 : 1, "Again", action === "prefix" ? 0 : 1);
      replayJoined(a, b, before, [["abc / d", "Desk"], ["h", action === "prefix" ? "Again" : "VA<br>VB"],
        ["ereef", action === "prefix" ? "VA<br>VB" : action === "suffix" ? "Again" : ""]]);
    });
  }

  for (const offset of [1, 3]) {
    test(`Enter inside a rejoin keeps peer typing at ${offset} across both histories, reverse ${reverse}`, t => {
      const [a, b] = rejoinedDesk(t, reverse, true);
      const before = exchange(a, b);
      assign(a, "Desk1", 9, "Again", 9);
      written(b.commands.typeText(anchor(b, offset), "X", {}));
      const after = [[offset === 1 ? "abc / dhXe" : "abc / dhe", deskVisuals], [offset === 1 ? "reef" : "rXeef", ""]];
      assert.deepEqual(exchange(a, b), after);
      written(a.commands.undo());
      assert.deepEqual(exchange(a, b), [[offset === 1 ? "abc / dhXereef" : "abc / dherXeef", deskVisuals]]);
      written(b.commands.undo());
      assert.deepEqual(exchange(a, b), before);
      written(a.commands.redo());
      assert.deepEqual(exchange(a, b), [["abc / dhe", deskVisuals], ["reef", ""]]);
      written(b.commands.redo());
      assert.deepEqual(exchange(a, b), after);
      const marker = Y.encodeSnapshotV2(Y.snapshot(a.ydoc));
      written(a.commands.undo());
      const { update } = prepareNativeHistoryRestore(a.encodeState(), marker);
      assert.ok(update);
      receive(a, update);
      assert.deepEqual(exchange(a, b), after);
    });
  }
}

for (const reverse of [false, true]) {
  for (const end of [3, 8, 11]) {
    test(`A middle Visual through offset ${end} leaves the original Visuals above both cuts, reverse ${reverse}`, t => {
      const [a, b] = rejoinedDesk(t, reverse, true);
      const before = exchange(a, b), text = "abc / dhereef";
      assign(a, "Desk1", end, "Again", 1);
      replayJoined(a, b, before, [["a", deskVisuals], [text.slice(1, end), "Again"], [text.slice(end), ""]]);
    });
  }
}

function editAcrossRejoin(a: RestoreTestSession, from: number, to: number, lines?: string[]) {
  const flow: FlowDoc = { rows: a.document().rows, comments: [] };
  const range = { anchor: beatPos("Desk1", from), head: beatPos("Desk1", to) };
  let i = 0;
  const ports = { ...createFlowLoadRuntime().ports, operations: { id: "next", by: stamp.by }, newId: () => "next" + (++i) };
  const result = lines ? pasteText(flow, range, lines, ports) : enterAt(flow, range, ports);
  assert.ok(result && "rows" in result);
  const plan = writerEditPlan(flow, result, range, ports);
  assert.ok(plan);
  return a.commands.writerEdit(plan, stamp);
}

for (const reverse of [false, true]) {
  test("Enter deletes a backwards selection across the later join, reverse " + reverse, t => {
    const [a, b] = rejoinedDesk(t, reverse, true);
    const before = exchange(a, b);
    assert.deepEqual(editAcrossRejoin(a, 9, 1), { kind: "written" });
    replayJoined(a, b, before, [["a", deskVisuals], ["reef", ""]]);
  });

  for (const replace of [false, true]) {
    test(`Multiline paste divides a rejoin and keeps empty paragraphs, replacement ${replace}, reverse ${reverse}`, t => {
      const [a, b] = rejoinedDesk(t, reverse, replace);
      const before = exchange(a, b), text = replace ? "abc / dhereef" : "abc / d * ef";
      for (const [from, to] of [[0, 0], [7, 7], [8, 8], [9, 1], [6, 8], [0, text.length]] as const) {
        assert.deepEqual(editAcrossRejoin(a, from, to, ["one", "", "two", "three"]), { kind: "written" });
        replayJoined(a, b, before, [[text.slice(0, Math.min(from, to)) + "one", deskVisuals],
          ["", ""], ["two", ""], ["three" + text.slice(Math.max(from, to)), ""]]);
        written(a.commands.undo());
        assert.deepEqual(exchange(a, b), before);
      }
    });
  }

  test("Undo of a multiline paste across a rejoin keeps typing in the suffix, reverse " + reverse, t => {
    const [a, b] = rejoinedDesk(t, reverse, true);
    exchange(a, b);
    const point = b.anchorProjectedCaret("Desk1", false, 12);
    assert.ok(point);
    written(b.commands.typeText(point, "X", {}));
    assert.deepEqual(editAcrossRejoin(a, 9, 1, ["one", "two"]), { kind: "written" });
    replayJoined(a, b, [["abc / dhereeXf", deskVisuals]], [["aone", deskVisuals], ["tworeeXf", ""]]);
  });

  test("Split deletes selected replacement letters in the same step, reverse " + reverse, t => {
    const [a, b] = rejoinedDesk(t, reverse, true);
    const before = exchange(a, b);
    written(a.commands.deleteAndSplit(anchor(a, 1, 3)));
    replayJoined(a, b, before, [["abc / dh", deskVisuals], ["eef", ""]]);
  });
}

test("A detached suffix cannot authorize a split of the rejoined words", t => {
  const [a, b] = rejoinedDesk(t, false, true);
  const cut = a.readRow("Desk1")?.members.at(-1);
  assert.ok(cut);
  written(a.commands.unjoinRow(cut));
  const before = exchange(a, b), bytes = a.encodeState();
  assert.deepEqual(before, [["abc / dhere", deskVisuals], ["ef", ""]]);
  assert.deepEqual(a.commands.splitRow(anchor(a, 1, 1, "Desk1")), { kind: "refused", reason: "range" });
  assert.deepEqual(a.encodeState(), bytes);
  assert.deepEqual(a.commands.deleteAndSplit(anchor(a, 1, 2)), { kind: "refused", reason: "range" });
  assert.deepEqual(a.encodeState(), bytes);
  assert.deepEqual(editAcrossRejoin(a, 1, 9), { kind: "refused", reason: "range" });
  assert.deepEqual(a.encodeState(), bytes);
  assert.deepEqual(editAcrossRejoin(a, 9, 1, ["one", "two", "three"]), { kind: "refused", reason: "range" });
  assert.deepEqual(a.encodeState(), bytes);
  assert.deepEqual(exchange(a, b), before);
  written(a.commands.undo());
  assert.deepEqual(exchange(a, b), [["abc / dhereef", deskVisuals]]);
  written(a.commands.redo());
  assert.deepEqual(exchange(a, b), before);
});

for (const reverse of [false, true]) for (const displaced of [false, true]) {
  test(`Joining a Visual places the separator before peer text, former separator ${displaced}, reverse ${reverse}`, t => {
    const [a, b] = setup(t, reverse, ["ab", "cdef"], displaced ? " / " : undefined, ["VA", "VB"]);
    if (displaced) {
      written(a.commands.typeText(anchor(a, 1, 1, "B"), "X", {}));
      written(a.commands.unjoinRow("B"));
      exchange(a, b);
    }
    written(a.commands.typeText(anchor(a, 0, 0, "B"), "Y", {}));
    assign(b, "B", displaced ? 3 : 2, "Desk");
    const words = displaced ? "YXcd" : "Ycd";
    const before = exchange(a, b);
    assert.deepEqual(before, [["ab", "VA"], [words, "Desk"], ["ef", "VB"]]);
    written(a.commands.joinRow("Desk1", "A", " / "));
    const joined = [["ab / " + words, "VA<br>Desk"], ["ef", "VB"]];
    replayJoined(a, b, before, joined);
    written(b.commands.unjoinRow("Desk1"));
    replayJoined(b, a, joined, before);
    written(a.commands.joinRow("Desk1", "A", " "));
    const again = [["ab " + words, "VA<br>Desk"], ["ef", "VB"]];
    replayJoined(a, b, before, again);
    written(b.commands.replaceText(anchor(b, 0, 1, "Desk1"), [{ text: "-", marks: {} }]));
    replayJoined(b, a, again, [["ab-" + words, "VA<br>Desk"], ["ef", "VB"]]);
  });
}

for (const reverse of [false, true]) for (const embedded of [false, true]) {
  test(`Concurrent removal and Undo leave the Visual remainder joinable, embedded ${embedded}, reverse ${reverse}`, t => {
    const [a, b] = setup(t, reverse, ["XY"]);
    let id = "A";
    if (embedded) {
      written(b.commands.typeText(anchor(b, 0), "gh", {}));
      assign(b, id, 2, "First");
      const part = b.readRow(id)?.members.at(-1);
      assert.ok(part && part !== id);
      id = part;
      written(b.commands.unjoinRow(id));
      exchange(a, b);
    }
    assign(a, id, 1, "Desk");
    const lower = a.readRow(id)?.members;
    assert.ok(lower);
    written(a.commands.removeRows(lower));
    written(b.commands.removeRows([id]));
    exchange(a, b);
    written(a.commands.undo());
    const before = exchange(a, b);
    const earlier = embedded ? [["gh", "First"], ["", ""]] : [];
    assert.deepEqual(before, [...earlier, ["", "Desk"], ["Y", ""]]);
    written(a.commands.joinRow(id, "Desk1", " "));
    replayJoined(a, b, before, [...earlier, ["Y", "Desk"]]);
  });
}
