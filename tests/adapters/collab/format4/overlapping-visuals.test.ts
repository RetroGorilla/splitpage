import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { writerEditPlan } from "../../../../src/bootstrap/wiring/native-writer-edit.ts";
import { beatPos, caretAt, enterAt, pasteText, replaceRange } from "../../../../src/core/flow/flow.ts";
import type { FlowDoc, FlowOutcome, FlowPorts, FlowRange } from "../../../../src/core/flow/flow.ts";
import { setVisualForRange } from "../../../../src/core/flow/visual.ts";
import { prng } from "../../../../src/test/_paste-gen.mjs";
import { createFlowLoadRuntime } from "../../../core/flow/load.ts";
import { anchor, open, receive, relaySeed, written } from "../native/restore-harness.ts";
import type { RestoreTestSession } from "../native/restore-harness.ts";

const stamp = { by: "writer", at: "2026-12-02T00:00:00.000Z" };
const { ports: flowPorts } = createFlowLoadRuntime();
type Edit = (doc: FlowDoc, range: FlowRange, ports: FlowPorts) => FlowOutcome;

const enter: Edit = enterAt;
const visual = (label: string): Edit => (doc, range, ports) => setVisualForRange(doc, range, label, ports);
const paste = (...beats: string[]): Edit => (doc, range, ports) => pasteText(doc, range, beats, ports);
const type = (text: string): Edit => (doc, range, ports) => replaceRange(doc, range, [{ text, marks: {} }], ports);
const span = (id: string, from: number, to = from, last = id): FlowRange => ({ anchor: beatPos(id, from), head: beatPos(last, to) });

function cells(rows: FlowDoc["rows"]) {
  return rows.map(row => [row.audioText ?? "", row.visualText || ""]);
}

function shown(session: RestoreTestSession) {
  return cells(session.document().rows);
}

function edit(session: RestoreTestSession, range: FlowRange, label: string, change: Edit) {
  const doc: FlowDoc = { rows: session.document().rows, comments: [] };
  let made = 0;
  const ports = { ...flowPorts, operations: { id: label, by: stamp.by }, newId: () => label + ++made };
  const result = change(doc, range, ports);
  if (!result || !("rows" in result)) return null;
  const plan = writerEditPlan(doc, result, range, ports);
  assert.ok(plan);
  return { kind: session.commands.writerEdit(plan, stamp).kind, want: cells(result.rows) };
}

function change(session: RestoreTestSession, range: FlowRange, label: string, how: Edit) {
  const done = edit(session, range, label, how);
  assert.equal(done?.kind, "written");
  assert.deepEqual(shown(session), done.want);
}

function sync(...sessions: RestoreTestSession[]) {
  for (let round = 0; round < 2; round++) {
    const states = sessions.map(session => session.encodeState());
    for (const session of sessions) for (const state of states) receive(session, state);
  }
  const [first, ...others] = sessions.map(session => session.document());
  for (const other of others) assert.deepEqual(other, first);
  return shown(sessions[0] as RestoreTestSession);
}

function copies(t: TestContext, reverse: boolean, rows = [{ id: "A", audioText: "abcdef" }, { id: "B", audioText: "last" }]) {
  const state = relaySeed({ rows });
  const sessions = (reverse ? [1503, 1502, 1504] : [1502, 1503, 1504]).map(client => open(state, client));
  t.after(() => { for (const session of sessions) session.close(); });
  return sessions as [RestoreTestSession, RestoreTestSession, RestoreTestSession];
}

function overlapping(t: TestContext, reverse: boolean, desk = 1, window = 3) {
  const [a, b, c] = copies(t, reverse);
  change(a, span("A", 0, desk), "Desk", visual("Desk"));
  change(b, span("A", 0, window), "Window", visual("Window"));
  const [upper, lower] = reverse ? ["Window", "Desk"] : ["Desk", "Window"];
  const least = Math.min(desk, window);
  assert.deepEqual(sync(a, b, c), [["", upper], ["abcdef".slice(0, least), lower], ["abcdef".slice(least), ""], ["last", ""]]);
  return [a, b, c] as const;
}

const edits: [string, FlowRange, Edit, string[][]][] = [
  ["Enter in the first stored piece", span("A", 1), enter, [["b", ""], ["cdef", ""], ["last", ""]]],
  ["Enter where the two pieces meet", span("A", 2), enter, [["bc", ""], ["def", ""], ["last", ""]]],
  ["Enter in the second piece", span("A", 3), enter, [["bcd", ""], ["ef", ""], ["last", ""]]],
  ["Enter over a selection across both pieces", span("A", 1, 3), enter, [["b", ""], ["ef", ""], ["last", ""]]],
  ["a Visual in the middle", span("A", 1, 3), visual("Shelf"), [["b", ""], ["cd", "Shelf"], ["ef", ""], ["last", ""]]],
  ["pasting beats", span("A", 1), paste("X", "Y", "Z"), [["bX", ""], ["Y", ""], ["Zcdef", ""], ["last", ""]]],
  ["pasting beats over a selection", span("A", 1, 3), paste("X", "Y"), [["bX", ""], ["Yef", ""], ["last", ""]]],
  ["pasting beats over a beat boundary", span("A", 1, 2, "B"), paste("X", "Y"), [["bX", ""], ["Y", ""], ["st", ""]]],
  ["typing over a beat boundary", span("A", 1, 2, "B"), type("X"), [["bX", ""], ["st", ""]]]
];

for (const reverse of [false, true]) for (const [name, range, how, after] of edits) {
  test(`${name} after overlapping Visuals keeps the words in order, reverse=${reverse}`, t => {
    for (const actor of [0, 1, 2]) {
      const sessions = overlapping(t, reverse), session = sessions[actor] as RestoreTestSession;
      const before = shown(session), done = [...before.slice(0, 2), ...after];
      const result = edit(session, range, "Edit", how);
      assert.equal(result?.kind, "written");
      assert.deepEqual(sync(...sessions).filter(([words, picture]) => words || picture), done);
      written(session.commands.undo());
      assert.deepEqual(sync(...sessions), before);
      written(session.commands.redo());
      assert.deepEqual(sync(...sessions).filter(([words, picture]) => words || picture), done);
    }
  });
}

for (const reverse of [false, true]) for (const undoer of [0, 1] as const) for (const [desk, window] of [[2, 4], [4, 2], [3, 3]] as const) {
  test(`Undo of one overlapping Visual keeps the words in order, undoer=${undoer}, ${desk} and ${window}, reverse=${reverse}`, t => {
    for (const typed of ["", "X"]) {
      const sessions = overlapping(t, reverse, desk, window), peer = sessions[1 - undoer] as RestoreTestSession;
      const top = peer.document().rows[0]?.id;
      assert.ok(top);
      if (typed) written(peer.commands.replaceText(anchor(peer, 0, 0, top), [{ text: typed, marks: {} }]));
      sync(...sessions);
      written(sessions[undoer].commands.undo());
      const [label, length] = undoer ? ["Desk", desk] : ["Window", window];
      const undone = [[typed + "abcdef".slice(0, length), label], ["abcdef".slice(length), ""], ["last", ""]];
      assert.deepEqual(sync(...sessions), undone);

      const id = peer.document().rows[0]?.id;
      assert.ok(id);
      change(peer, span(id, 0), "Paste", paste("P", "Q"));
      assert.deepEqual(sync(...sessions), [["P", label], ["Q" + undone[0]?.[0], ""], ...undone.slice(1)]);
      written(peer.commands.undo());
      assert.deepEqual(sync(...sessions), undone);
      written(peer.commands.splitRow(anchor(peer, typed.length, typed.length, id)));
      assert.deepEqual(sync(...sessions), [[typed, label], ["abcdef".slice(0, length), ""], ...undone.slice(1)]);
      written(peer.commands.undo());
      written(peer.commands.joinRow("A", id, " "));
      assert.deepEqual(sync(...sessions), [[undone[0]?.[0] + " " + undone[1]?.[0], label], ["last", ""]]);
    }
  });
}

for (const reverse of [false, true]) for (const embedded of [false, true]) {
  test(`deleting the rest of the beat leaves a co-writer's words on the surviving Visual, reverse=${reverse}, embedded=${embedded}`, t => {
    const rows = [{ id: "A", audioText: "abcdef" }, { id: "B", audioText: "last" }];
    const [a, b] = copies(t, reverse, embedded ? [{ id: "Z", audioText: "first" }, ...rows] : rows);
    change(a, span("A", 0, 2), "Desk", visual("Desk"));
    change(b, span("A", 0, 4), "Window", visual("Window"));
    sync(a, b);
    const desk = b.document().rows.find(row => row.visualText === "Desk");
    assert.ok(desk);
    written(b.commands.replaceText(anchor(b, 0, 0, desk.id), [{ text: "X", marks: {} }]));
    sync(a, b);
    written(a.commands.undo());
    // why: with a beat stored above, words typed at the start of the undone Visual stay on that beat, still in order
    const above = embedded && !reverse, lead = embedded ? [[above ? "firstX" : "first", ""]] : [];
    const kept = [...lead, [above ? "abcd" : "Xabcd", "Window"]], before = [...kept, ["ef", ""], ["last", ""]];
    assert.deepEqual(sync(a, b), before);
    written(b.commands.removeRows(["A"]));
    assert.deepEqual(sync(a, b), [...kept, ["last", ""]]);
    written(b.commands.undo());
    assert.deepEqual(sync(a, b), before);
    written(b.commands.redo());
    assert.deepEqual(sync(a, b), [...kept, ["last", ""]]);
  });
}

for (const people of [2, 3]) test(`random edits after overlapping Visuals keep every word in order, ${people} people`, t => {
  for (let seed = 1; seed <= 60; seed++) {
    const rand = prng(seed * 7919 + people), pick = (count: number) => Math.floor(rand() * count);
    const rows = [{ id: "A", audioText: "abcdef" }, { id: "B", audioText: "ghijkl" }];
    const sessions = copies(t, seed % 2 === 1, rows).slice(0, people), log: string[] = [];
    for (const [i, session] of sessions.entries()) change(session, span("A", 0, 1 + pick(5)), "V" + i, visual("V" + i));
    sync(...sessions);
    const words = (list: string[][]) => list.map(([text]) => text).filter(Boolean).join("|");
    try {
      for (let step = 0; step < 8; step++) {
        const session = sessions[pick(people)] as RestoreTestSession, list = session.document().rows;
        const at = pick(list.length), row = list[at], end = pick(3) ? row : list[at + 1] ?? row;
        assert.ok(row && end);
        const from = pick((row.audioText ?? "").length + 1), low = end === row ? from : 0;
        const range = span(row.id, from, low + pick((end.audioText ?? "").length + 1 - low), end.id);
        const fresh = [0, 1, 2].map(n => String.fromCharCode(0x4e00 + step * 3 + n));
        const kinds: [string, FlowRange, Edit][] = [["enter", caretAt(range.anchor), enter], ["enter over", range, enter],
          ["visual", range, visual("S" + step)], ["paste", caretAt(range.anchor), paste(...fresh)],
          ["paste over", range, paste(...fresh.slice(1))], ["type over", range, type(fresh[0] as string)]];
        const [name, place, how] = kinds[pick(kinds.length)] as (typeof kinds)[number], before = words(shown(session));
        const done = edit(session, place, `E${step}-`, how);
        log.push(`${name} ${JSON.stringify(place)} ${JSON.stringify(shown(session))}`);
        if (done?.kind !== "written") continue;
        assert.equal(words(shown(session)), words(done.want));
        assert.equal(words(sync(...sessions)), words(done.want));
        written(session.commands.undo());
        assert.equal(words(sync(...sessions)), before);
        if (!pick(4)) continue;
        written(session.commands.redo());
        assert.equal(words(sync(...sessions)), words(done.want));
      }
    } catch (cause) { throw new Error(`seed ${seed}\n${log.join("\n")}`, { cause }); }
  }
});
