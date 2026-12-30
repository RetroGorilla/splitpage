import "../../../../src/test/_dom.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { NativeMoveBlock } from "../../../../src/adapters/collab/native/session-edits.ts";
import type { NativeTextRange } from "../../../../src/adapters/collab/native/text-commands.ts";
import { sharedState } from "../native/helpers.ts";
import { anchor, open, receive, written } from "../native/restore-harness.ts";
import type { RestoreTestSession } from "../native/restore-harness.ts";
import { beat, structureScript } from "../native/structure-harness.ts";

type Commands = RestoreTestSession["commands"];
const state = sharedState(structureScript({ A: "one", B: "two", C: "three", D: "four" }, { B: "lamp" }, [{ id: "H", name: "Scene", before: "C" }]));

const REASONS = { splitting: "range", joining: "above", removing: "missing", adding: "missing", moving: "missing" } as const;
const REFUSED: Record<`${keyof typeof REASONS} ${string}`, (commands: Commands, session: RestoreTestSession) => object> = {
  "splitting at a selection": (c, s) => c.splitRow(anchor(s, 0, 2)),
  "splitting narration at a caret in the Visual": (c, s) => c.splitRow(anchor(s, 1, 1, "B", "visual")),
  "splitting at a malformed caret": c => c.splitRow({} as NativeTextRange),
  "joining a beat to one that is not directly above": c => c.joinRow("D", "A", " "),
  "joining across a scene header": c => c.joinRow("C", "B", " "),
  "joining a beat to the one below": c => c.joinRow("A", "B", " "),
  "joining a beat to itself": c => c.joinRow("B", "B", " "),
  "joining a beat that is gone": c => c.joinRow("gone", "A", " "),
  "removing a beat that is there with one that is gone": c => c.removeRows(["B", "gone"]),
  "removing one beat twice": c => c.removeRows(["B", "B"]),
  "removing no beat": c => c.removeRows([]),
  "adding a beat beside one that is gone": c => c.insertAdjacentBeat("gone", "below"),
  "removing a scene header that is gone": c => c.removeHeading("gone"),
  "moving a scene that is gone": c => c.moveHeading("gone", beat("A"))
};

for (const [what, run] of Object.entries(REFUSED)) test(`${what} is refused and writes nothing`, t => {
  const session = open(state, 5001);
  t.after(session.close);
  const before = session.encodeState();
  assert.deepEqual(run(session.commands, session), { kind: "refused", reason: REASONS[what.split(" ")[0] as keyof typeof REASONS] });
  assert.deepEqual(session.encodeState(), before);
  assert.equal(session.commands.undo().kind, "unchanged");
});

const UNMOVED: Record<string, readonly [readonly NativeMoveBlock[], NativeMoveBlock | null]> = {
  "a beat that is gone": [[beat("B"), beat("gone")], beat("A")],
  "one beat named twice": [[beat("B"), beat("B")], beat("A")],
  "no beat": [[], beat("A")],
  "a drop beside a beat that is gone": [[beat("B")], beat("gone")],
  "a beat to where it already stands": [[beat("A")], beat("B")],
  "the last beat to the end": [[beat("D")], null],
  "a scene header and its beats to where they stand": [[{ kind: "heading", id: "H" }, beat("C"), beat("D")], null],
  "a beat to the end of the scene above it": [[beat("B")], { kind: "heading", id: "H" }]
};

for (const [what, [blocks, target]] of Object.entries(UNMOVED)) test(`moving ${what} writes nothing`, t => {
  const session = open(state, 5001);
  t.after(session.close);
  const before = session.encodeState();
  assert.deepEqual(session.commands.moveBlocks(blocks, target), { kind: "unchanged" });
  assert.deepEqual(session.encodeState(), before);
});

test("moving a scene to where it stands writes nothing", t => {
  const session = open(state, 5001);
  t.after(session.close);
  const before = session.encodeState();
  assert.deepEqual(session.commands.moveHeading("H", null), { kind: "unchanged" });
  assert.deepEqual(session.encodeState(), before);
});

test("structural commands refuse inside another write and on a closed script", t => {
  const session = open(state, 5001), { commands } = session, caret = anchor(session, 1);
  t.after(session.close);
  const before = session.encodeState();
  const all = () => [
    commands.splitRow(caret), commands.joinRow("B", "A", " "), commands.removeRows(["B"]), commands.insertAdjacentBeat("A", "below"),
    commands.moveBlocks([beat("A")], beat("C")), commands.moveHeading("H", beat("A")), commands.removeHeading("H")
  ];
  assert.deepEqual(session.ydoc.transact(all), Array.from({ length: 7 }, () => ({ kind: "refused", reason: "busy" })));
  assert.deepEqual(session.encodeState(), before);
  session.close();
  assert.deepEqual(all(), Array.from({ length: 7 }, () => ({ kind: "refused", reason: "closed" })));
  assert.deepEqual(session.encodeState(), before);
});

test("a split whose caret letter a co-writer deleted splits where that letter stood", t => {
  const writer = open(state, 5001), peer = open(state, 5002);
  t.after(() => { writer.close(); peer.close(); });
  const caret = anchor(writer, 2, 2, "C");
  written(peer.commands.deleteText(anchor(peer, 1, 3, "C")));
  receive(writer, peer.encodeState());
  const { created } = written(writer.commands.splitRow(caret));
  assert.deepEqual(writer.document().rows.map(row => [row.id, row.audioText]),
    [["A", "one"], ["B", "two"], ["C", "t"], [created, "ee"], ["D", "four"]]);
});
