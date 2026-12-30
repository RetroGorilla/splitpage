import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { writerEditPlan } from "../../../../src/bootstrap/wiring/native-writer-edit.ts";
import { setVisualForRange } from "../../../../src/core/flow/visual.ts";
import { beatPos, enterAt, joinWithPrevious } from "../../../../src/core/flow/flow.ts";
import type { FlowDoc } from "../../../../src/core/flow/flow.ts";
import { createFlowLoadRuntime } from "../../../core/flow/load.ts";
import { anchor, open as rawOpen, receive, relaySeed, written } from "../native/restore-harness.ts";
import type { RestoreTestSession } from "../native/restore-harness.ts";

// why: Format 4 joins onto the visible beat directly above, so the cases may name any beat merged into it
function open(state: Uint8Array, client?: number): RestoreTestSession {
  const session = rawOpen(state, client);
  const above = (id: string) => { const rows = session.document().rows; return rows[rows.findIndex(row => row.id === id) - 1]?.id ?? ""; };
  return { ...session, commands: { ...session.commands, joinRow: (id: string, _into: string, glue: string) => session.commands.joinRow(id, above(id), glue) } } as RestoreTestSession;
}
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
  receive(b, left);
  assert.deepEqual(a.document(), b.document());
  for (const session of [a, b]) {
    const copy = open(session.encodeState(), 1544);
    try { assert.deepEqual(copy.document(), session.document()); }
    finally { copy.close(); }
  }
  return a.document().rows.filter(row => row.id !== "Z").map(row => [row.audioText, row.visualText || ""]);
}

for (const reverse of [false, true]) {
  for (const joined of [false, true]) for (const end of [2, 3, 5]) {
    test(`Visuals preserve the surviving prefix and split after Undo, joined=${joined}, end=${end}, reverse=${reverse}`, () => {
      const rows = joined ? [{ id: "A", audioText: "ab" }, { id: "B", audioText: "def" }] : [{ id: "A", audioText: "abcdef" }];
      if (reverse) rows.unshift({ id: "Z", audioText: "start" });
      const initial = open(relaySeed({ rows }));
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
        replayJoined(a, b, remaining, split);
      } finally { a.close(); b.close(); }
    });
  }

  test(`A Visual prefix keeps a simultaneous insertion at the start editable, reverse=${reverse}`, () => {
    const bytes = relaySeed({ rows: [{ id: "A", audioText: "abcdef" }] });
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

for (const end of [2, 3, 4]) test(`Undo of a peer deletion keeps a Visual cut at ${end} beside a separator`, () => {
  const original = open(relaySeed({ rows: [{ id: "A", audioText: "ab" }, { id: "B", audioText: "cd" }] }));
  written(original.commands.joinRow("B", "A", " / "));
  const bytes = original.encodeState();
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

function setup(t: TestContext, reverse: boolean, words: string[], glue?: string, visuals: string[] = []) {
  const rows = words.map((audioText, i) => ({ id: String.fromCharCode(65 + i), audioText, visualText: visuals[i] ?? "" }));
  const base = open(relaySeed({ rows }));
  if (glue !== undefined) written(base.commands.joinRow("B", "A", glue));
  const state = base.encodeState();
  base.close();
  const pair: [RestoreTestSession, RestoreTestSession] = [open(state, 1502), open(state, 1503)];
  t.after(() => pair.forEach(s => s.close()));
  return reverse ? [pair[1], pair[0]] as const : pair;
}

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
  replayJoined(b, a, before, after);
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
  joinBelow(b, "Top2", "Middle2", "");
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
  replayJoined(a, b, before, after);
}

test("A peer's empty split between two cuts leaves the remaining narration movable", t => {
  const [a, b] = setup(t, false, ["zabc", "def", "end"], " / ");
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
    replayJoined(b, a, before, after);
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
    replayJoined(b, a, before, after);
  });
  check("Assigning a Visual beside a rejoined separator keeps its label with the upper text", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 3, "Split", 3);
    assign(a, "Split1", 3, "One", 2);
    joinBelow(a, "Split1", "One1");
    const before = [["abc", ""], [" /  ", "One"], ["def ghi", ""]];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "Split1", 2, "Last", 1);
    const after = [["abc", ""], [" ", "One"], ["/", "Last"], ["  ", ""], ["def ghi", ""]];
    replayJoined(b, a, before, after);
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
    replayJoined(b, a, before, after);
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
    joinBelow(b, "Prefix1", "B", "");
    const top = ["b", "Second"], rest = [["a", "First"], ["c", ""], ["jkl", ""]];
    const before = [top, ["def ghi", "Prefix"], ...rest];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "Prefix1", 6, "Last", 3);
    const after = [top, ["def", "Prefix"], [" gh", "Last"], ["i", ""], ...rest];
    replayJoined(b, a, before, after);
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
    replayJoined(a, b, before, after);
  });
  for (const prefix of [false, true]) check("A Visual ending at a joined carrier leaves the previous labels above, prefix=" + prefix, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    if (prefix) {
      joinBelow(a, "A", "C");
      assign(a, "A", 1, "First");
      assign(a, "A", 6, "Split", 6);
      assign(a, "A", 6, "Blank", 6);
      assign(a, "A", 4, "Next", 2);
      joinBelow(a, "Next1", "Next2");
      joinBelow(a, "First1", "A");
      joinBelow(a, "First1", "Next1");
    } else {
      assign(a, "A", 3, "End", 3);
      assign(a, "A", 1, "Start", 1);
      joinBelow(a, "Start1", "End1");
    }
    const before = prefix ? [["a bc  /  d", "First<br>Next"], ["", ""], ["ef ghi", ""]]
      : [["a", ""], ["bc  / def", ""], ["ghi", ""]];
    assert.deepEqual(exchange(a, b), before);
    assign(b, prefix ? "First1" : "Start1", prefix ? 4 : 2, "New", 1);
    const after = prefix ? [["a", "First<br>Next"], [" bc", "New"], ["  /  d", ""], ["", ""], ["ef ghi", ""]]
      : [["a", ""], ["b", ""], ["c", "New"], ["  / def", ""], ["ghi", ""]];
    replayJoined(b, a, before, after);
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
    typeAt(b, "Desk2", 1, "X");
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
  check("Moving a split past its sibling keeps the next assignment together after rejoining", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 3, "Split", 3);
    assign(a, "A", 2, "Next", 1);
    const upper = [["a", ""], ["b", "Next"]];
    assert.deepEqual(exchange(a, b), [...upper, ["c", ""], [" / def ghi", ""]]);
    written(a.commands.moveBlocks([{ kind: "beat", id: "Next2" }], null));
    assert.deepEqual(exchange(a, b), [...upper, [" / def ghi", ""], ["c", ""]]);
    joinBelow(b, "Split1", "Next2");
    const before = [...upper, [" / def ghi c", ""]];
    assert.deepEqual(exchange(a, b), before);
    assign(a, "Split1", 8, "Last", 5);
    const after = [...upper, [" / de", ""], ["f g", "Last"], ["hi c", ""]];
    replayJoined(a, b, before, after);
  });

  for (const seam of [2, 4, 6]) for (const above of [false, true]) {
    check("Move a Visual's remainder past a concurrent split, seam=" + seam + ", above=" + above, t => {
      const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
      written(a.commands.joinRow("C", "B", " "));
      assign(a, "A", seam, "Split", seam);
      exchange(a, b);
      assign(b, "Split1", 8 - seam, "Tail", 8 - seam);
      joinBelow(a, "A", "Split1", seam === 2 ? " " : "");
      exchange(a, b);
      assign(b, "A", 2, "Next", 1);
      const top = [["a", ""], ["b", "Next"]], middle = [seam === 2 ? " c / de" : "c / de", ""], end = ["f ghi", ""];
      const before = [...top, middle, end];
      assert.deepEqual(exchange(a, b), before);
      written(a.commands.moveBlocks([{ kind: "beat", id: "Next2" }], above ? { kind: "beat", id: "A" } : null));
      const after = above ? [middle, ...top, end] : [...top, end, middle];
      replayJoined(a, b, before, after);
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
    replayJoined(b, a, [["a", ""], ["", ""], ...rest], both);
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
    replayJoined(b, a, before, after);
  });
  for (const to of [1, 3]) check("Divide plain text before a rejoined Visual, end=" + to, t => {
    const [a, b] = setup(t, rev, ["abc", "def"]);
    assign(a, "B", 1, "Desk");
    written(a.commands.joinRow("B", "Desk1", " "));
    written(a.commands.joinRow("Desk1", "A", " "));
    assert.deepEqual(exchange(a, b), [["abc d ef", "Desk"]]);
    typeAt(b, "A", 8, "X");
    assign(a, "A", to, "Screen", 1);
    const after = (suffix: string) => to === 1 ? [["a", "Desk"], ["bc d ef" + suffix, ""]]
      : [["a", "Desk"], ["bc", "Screen"], [" d ef" + suffix, ""]];
    replayJoined(a, b, [["abc d efX", "Desk"]], after("X"));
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
    typeAt(b, "A", before.length, "X");
    assign(a, "A", middle ? 2 : 1, "Screen", 1);
    const after = (suffix: string) => middle ? [door, ["e", "Desk"], ["f", "Screen"], [" abc gh i" + suffix, ""]]
      : [door, ["e", "Desk"], ["f g hi" + suffix, ""]];
    replayJoined(a, b, [door, [before + "X", "Desk"]], after("X"));
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), after(""));
    written(b.commands.redo());
    assert.deepEqual(exchange(a, b), after("X"));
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
    typeAt(b, target, 2, "X");
    written(a.commands.moveBlocks([{ kind: "beat", id: "Desk1" }], { kind: "beat", id: target }));
    assert.deepEqual(exchange(a, b), after("X"));
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), before("X"));
    written(a.commands.redo());
    replayJoined(b, a, after(""), after("X"));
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
    typeAt(b, "A", 1, "X");
    if (direct) written(a.commands.insertAdjacentBeat("A", "above"));
    else assign(a, "Door1", 6, "Blank", 6);
    const edited = ["eXf", "Desk"], blank = ["", ""];
    assert.deepEqual(exchange(a, b), [upper, blank, edited]);
    assert.deepEqual(order(), before);
    written(a.commands.undo());
    assert.deepEqual(exchange(a, b), [upper, edited]);
    written(a.commands.redo());
    replayJoined(b, a, [upper, blank, lower], [upper, blank, edited]);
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
    typeAt(b, "A", before.length, "X");
    if (prefix) assign(a, "A", 6, "Screen");
    else assign(a, "A", 5, "Screen", 3);
    const after = (suffix: string) => prefix ? [["abc d ", "Screen"], ["ef" + suffix, "Desk"]]
      : [["abc", "Desk"], [" d", "Screen"], ["e f" + suffix, ""]];
    replayJoined(a, b, [[before + "X", "Desk"]], after("X"));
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
    replayJoined(b, a, before, after);
  });
  for (const direct of [false, true]) check("Move a Visual below an inserted blank while a peer types, direct=" + direct, t => {
    const [a, b] = setup(t, rev, ["abc", "def"]);
    written(a.commands.joinRow("B", "A", " "));
    assign(a, "A", 1, "Desk");
    if (direct) written(a.commands.insertAdjacentBeat("A", "above"));
    else assign(a, "Desk1", 1, "Blank", 1);
    const visual = ["a", "Desk"], blank = ["", ""], rest = ["bc def", ""], edited = ["bc dXef", ""];
    assert.deepEqual(exchange(a, b), [visual, blank, rest]);
    typeAt(b, "A", 4, "X");
    written(a.commands.moveBlocks([{ kind: "beat", id: "Desk1" }], { kind: "beat", id: "A" }));
    replayJoined(a, b, [visual, blank, edited], [blank, visual, edited]);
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
    typeAt(b, "A", 1, "X");
    written(a.commands.moveBlocks([blank], owner));
    const edited = ["bXc ghi", ""];
    replayJoined(a, b, [visual, edited, empty], [visual, empty, edited]);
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
      typeAt(b, "Desk1", 1, "X");
    }
    written(a.commands.moveBlocks([{ kind: "beat", id: "Desk1" }], null));
    assert.deepEqual(a.document().rows.map(row => [row.audioText, row.visualText || ""]), moved);
    const merged = peer === "swap" ? moved : [first, last, edited];
    assert.deepEqual(exchange(a, b), merged);
    if (peer === "type") {
      written(a.commands.undo());
      assert.deepEqual(exchange(a, b), [first, edited, last]);
      written(a.commands.redo());
      replayJoined(b, a, moved, merged);
    }
  });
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
    replayJoined(a, b, [first, rest, visual], moved);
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
    joinBelow(b, "A", "First1");
    written(b.commands.joinRow("A", "Desk1", " "));
    assign(b, "Desk1", 1, "Top");
    written(b.commands.joinRow("Desk1", "Top1", " "));
    const label = "Top<br>Desk<br>First";
    const before = [["b  c a", label], ["def", ""]];
    assert.deepEqual(exchange(a, b), before);
    assign(a, "Top1", 1, "New", 1);
    const after = [["b", label], ["  c a", ""], ["def", ""]];
    replayJoined(a, b, before, after);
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
    replayJoined(b, a, before, after);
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
    replayJoined(b, a, before, after);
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
    joinBelow(b, "Short1", "Short2");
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
    replayJoined(a, b, before, after);
  });
  check("Successive Visuals after a move retain all empty members of the split", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    assign(a, "A", 1, "Top");
    joinBelow(a, "A", "B");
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
    replayJoined(b, a, before, after);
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
    replayJoined(b, a, before, after);
  });
  for (const from of [1, 2, 3]) check(`A Visual from ${from} through the first separator space stays above the suffix`, t => {
    const [a, b] = setup(t, rev, ["abc", "def"], " / ");
    assign(a, "A", 4, "First");
    joinBelow(a, "First1", "A", "");
    const before = [["abc / def", "First"]];
    assert.deepEqual(exchange(a, b), before);
    assign(b, "First1", 4, "Next", from);
    const after = [["abc".slice(0, from), "First"], ["abc ".slice(from), "Next"], ["/ def", ""]];
    replayJoined(b, a, before, after);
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
    replayJoined(a, b, before, after);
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
    replayJoined(a, b, before, after);
  });
  check("Nested leading Visual on a second consecutive prefix stays after the first prefix", t => {
    const [a, b] = setup(t, rev, ["abc", "def"], " / ");
    assign(a, "A", 4, "First");
    joinBelow(a, "First1", "A");
    assign(a, "First1", 6, "Slash", 5);
    assign(a, "Slash2", 1, "Space");
    assign(a, "Slash2", 2, "Pair");
    const before = exchange(a, b);
    assert.deepEqual(before, [["abc  ", "First"], ["/", "Slash"], [" ", "Space"], ["de", "Pair"], ["f", ""]]);
    assign(a, "Pair1", 1, "Lead");
    const after = [["abc  ", "First"], ["/", "Slash"], [" ", "Space"], ["d", "Lead"], ["e", "Pair"], ["f", ""]];
    replayJoined(a, b, before, after);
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
    replayJoined(a, b, before, after);
  });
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
    replayJoined(b, a, before, after);
  });
  check("Moving a competing Visual above a split leaves the other writer's tails together", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", ""], " / ");
    assign(a, "A", 4, "Desk", 2);
    assign(b, "A", 2, "Peer", 2);
    exchange(a, b);
    const filled = rev ? "Desk1" : "Peer1", empty = rev ? "Peer1" : "Desk1";
    joinBelow(b, filled, "Desk2", "");
    const before = exchange(a, b), members = b.readRow(filled)?.members;
    written(b.commands.moveBlocks([{ kind: "beat", id: empty }], { kind: "beat", id: "A" }));
    assert.deepEqual(exchange(a, b), [["", rev ? "" : "Desk"], ["ab", ""], ["c / def", rev ? "Desk" : ""], ["ghi", ""], ["", ""]]);
    assert.deepEqual(a.readRow(filled)?.members, members);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), before);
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
      replayJoined(a, b, before, after);
    });
  }
  for (const [cut, second, at] of [[1, "", 2], [1, "", 4], [2, " ", 4]] as const) {
    check(`Concurrent Enter at 1 and ${at} divides a rejoined separator at both carets, cut=${cut}`, t => {
      const [a, b] = setup(t, rev, ["ghij"]);
      assign(a, "A", 1, "First");
      written(a.commands.joinRow("A", "First1", " / "));
      assign(a, "First1", cut, "Second");
      joinBelow(a, "Second1", "First1", second);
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
      joinBelow(a, "Second1", "First1", second);
      const first = "g" + glue + "hij", text = first.slice(0, cut) + second + first.slice(cut);
      const before = [[text, "Second<br>First"]];
      assert.deepEqual(exchange(a, b), before);
      assign(b, "Second1", end, "Third", 1);
      const after = [["g", "Second<br>First"], [text.slice(end), ""]];
      if (end > 1) after.splice(1, 0, [text.slice(1, end), "Third"]);
      replayJoined(b, a, before, after);
    });
  }
  for (const end of [1, 3]) check(`A new prefix above two rejoined Visuals stays first, end=${end}`, t => {
    const [a, b] = setup(t, rev, ["ghi"]);
    assign(a, "A", 1, "First");
    written(a.commands.joinRow("A", "First1", " "));
    assert.deepEqual(exchange(a, b), [["g hi", "First"]]);
    assign(b, "First1", end, "Second");
    joinBelow(b, "Second1", "First1", end === 1 ? "" : " ");
    const rest = end === 1 ? " hi" : " h i";
    const before = [["g" + rest, "Second<br>First"]];
    assert.deepEqual(exchange(a, b), before);
    assign(a, "Second1", 1, "Third");
    const after = [["g", "Third"], [rest, "Second<br>First"]];
    replayJoined(a, b, before, after);
  });
  for (const moved of [false, true]) check(`Rejoining a split keeps its later Visual below it, moved=${moved}`, t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi", ""], " / ");
    written(a.commands.joinRow("C", "B", " "));
    assign(a, "A", 4, "First");
    joinBelow(a, "First1", "A", "");
    assign(a, "First1", 4, "Mid", 2);
    if (moved) written(a.commands.moveBlocks([{ kind: "beat", id: "First1" }], { kind: "beat", id: "D" }));
    assign(a, "Mid2", 5, "Last", 4);
    const first = ["ab", "First"], rest = [["f", "Last"], [" ghi", ""]];
    const rows = (...middle: string[][]) => [
      ...moved ? [] : [first], ...middle, ...rest, ...moved ? [first] : [], ["", ""],
    ];
    const before = rows(["c ", "Mid"], ["/ de", ""]);
    assert.deepEqual(exchange(a, b), before);
    joinBelow(b, "Mid1", "Mid2", "");
    const after = rows(["c / de", "Mid"]);
    replayJoined(b, a, before, after);
  });
  for (const [start, end] of [[1, 2], [3, 4], [5, 9]] as const) {
    check(`Assigning ${start} to ${end} inside a twice rejoined Visual keeps the selected words in order`, t => {
      const [a, b] = setup(t, rev, ["abc", "def", "ghi"], " / ");
      assign(a, "A", 4, "First");
      joinBelow(a, "First1", "A", "");
      joinBelow(a, "First1", "C");
      assign(a, "First1", 10, "Next", 1);
      joinBelow(a, "Next1", "Next2", "");
      const rest = "bc / def ghi", before = [["a", "First"], [rest, "Next"]];
      assert.deepEqual(exchange(a, b), before);
      assign(b, "Next1", end, "Third", start);
      const after = [["a", "First"], [rest.slice(0, start), "Next"], [rest.slice(start, end), "Third"], [rest.slice(end), ""]];
      replayJoined(b, a, before, after);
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
    replayJoined(b, a, before, after);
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
    replayJoined(b, a, before, [...upper, ...lower]);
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
    replayJoined(b, a, before, after);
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
    replayJoined(b, a, before, after);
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
    replayJoined(b, a, before, after);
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
    replayJoined(b, a, before, after);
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
    replayJoined(b, a, before, after);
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
    replayJoined(b, a, both, divided);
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
      typeAt(b, "A", 1 + middle.length + glue.length + 1, "X");
      const typed = last.slice(0, 1) + "X" + last.slice(1);
      replayJoined(a, b, [["a" + middle + glue + typed, visuals]], divided(typed));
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
      typeAt(b, "A", end + 2, "X");
      written(a.commands.redo());
      replayJoined(b, a, divided("  g"), divided("  Xg"));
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
  check("Visuals in adjacent beats preserve script order", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    assign(a, "A", 1, "Desk");
    assign(a, "A", 1, "Lamp");
    assign(b, "B", 1, "Window");
    assert.deepEqual(exchange(a, b), [["a", "Desk"], ["b", "Lamp"], ["c", ""], ["d", "Window"], ["ef", ""], ["ghi", ""]]);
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
    replayJoined(a, b, before, expected);
  });
  check("Moving another beat before a new Visual keeps both halves of the original together", t => {
    const [a, b] = setup(t, rev, ["abc", "def", "ghi"]);
    assign(a, "A", 1, "Desk");
    const before = exchange(a, b), desk = b.document().rows[0];
    assert.ok(desk);
    written(b.commands.moveBlocks([{ kind: "beat", id: "C" }], { kind: "beat", id: desk.id }));
    const moved = [["ghi", ""], ["a", "Desk"], ["bc", ""], ["def", ""]];
    replayJoined(b, a, before, moved);
  });
}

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
      typeAt(b, "A", offset, letter);
      assert.deepEqual(exchange(a, b), [["abc", "Desk"], ["YZ".slice(0, offset + 1), "Orig"]]);
    }
  } else {
    assign(b, "A", 0, "Enter");
    assert.deepEqual(exchange(a, b), [...empty, ["", ""]]);
    written(b.commands.undo());
    assert.deepEqual(exchange(a, b), empty);
  }
});

function replayJoined(a: RestoreTestSession, b: RestoreTestSession, before: ReturnType<typeof exchange>, after: ReturnType<typeof exchange>) {
  assert.deepEqual(exchange(a, b), after);
  written(a.commands.undo());
  assert.deepEqual(exchange(a, b), before);
  written(a.commands.redo());
  assert.deepEqual(exchange(a, b), after);
}

function joinBelow(writer: RestoreTestSession, upper: string, lower: string, glue = " ") {
  const last = writer.readRow(upper)?.members.at(-1);
  assert.ok(last);
  written(writer.commands.joinRow(lower, last, glue));
}

function typeAt(writer: RestoreTestSession, id: string, offset: number, text: string) {
  const point = writer.anchorProjectedCaret(id, false, offset);
  assert.ok(point);
  written(writer.commands.typeText(point, text, {}));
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
