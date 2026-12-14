import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import * as Y from "yjs";
import { convertGalleryHead } from "../../../../src/adapters/collab/native/convert-gallery.ts";
import { prepareNativeHistoryRestore } from "../../../../src/adapters/collab/native/restore.ts";
import { parseSplitpageFile } from "../../../../src/adapters/formats/splitpage-file.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { convertJoinHead, returningJoinCopy } from "../../../../src/adapters/collab/native/convert-joins.ts";
import { writerEditPlan } from "../../../../src/bootstrap/wiring/native-writer-edit.ts";
import { setVisualForRange } from "../../../../src/core/flow/visual.ts";
import { beatPos, enterAt } from "../../../../src/core/flow/flow.ts";
import type { FlowDoc } from "../../../../src/core/flow/flow.ts";
import { createFlowLoadRuntime } from "../../../core/flow/load.ts";
import { anchor, open, receive, seed, written } from "./restore-harness.ts";
import type { RestoreTestSession } from "./restore-harness.ts";

const stamp = { by: "writer", at: "2026-12-02T00:00:00.000Z" };

function assign(writer: RestoreTestSession, id: string, to: number, label: string, from = 0) {
  const before: FlowDoc = { rows: writer.document().rows, comments: [] };
  const range = { anchor: beatPos(id, from), head: beatPos(id, to) };
  let i = 0;
  const ports = { ...createFlowLoadRuntime().ports, operations: { id: label, by: stamp.by }, newId: () => label + (++i) };
  const result = from === to ? enterAt(before, range, ports) : setVisualForRange(before, range, label, ports);
  assert.ok(result && "rows" in result);
  const plan = writerEditPlan(before, result, range, ports);
  assert.ok(plan);
  assert.equal(writer.commands.writerEdit(plan, stamp).kind, "written");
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

function setup(t: TestContext, reverse: boolean, words: string[], glue?: string, visuals: string[] = []) {
  const rows = words.map((audioText, i) => ({ id: String.fromCharCode(65 + i), audioText, visualText: visuals[i] ?? "" }));
  const base = open(seed({ rows }));
  if (glue !== undefined) written(base.commands.joinRow("B", "A", glue));
  const state = convertJoinHead(base.encodeState()).state;
  base.close();
  const pair: [RestoreTestSession, RestoreTestSession] = [open(state, 1502), open(state, 1503)];
  t.after(() => pair.forEach(s => s.close()));
  return reverse ? [pair[1], pair[0]] as const : pair;
}

for (const rev of [false, true]) {
  const check = (name: string, run: (t: TestContext) => void) => test(name + " / reversed IDs " + rev, run);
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
