import assert from "node:assert/strict";
import { after, test } from "node:test";
import { dom } from "../../../../src/test/_dom.mjs";
import { removeNativeHeading } from "../../../../src/adapters/collab/native/heading-commands.ts";
import { moveNativeBlocks, moveNativeHeading } from "../../../../src/adapters/collab/native/move-commands.ts";
import type { NativeMoveBlock } from "../../../../src/adapters/collab/native/move-commands.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { typeNativeText } from "../../../../src/adapters/collab/native/text-commands.ts";
import { sceneFirstBeatId, scenesInOrder } from "../../../../src/core/document/scenes.ts";
import { caret, copiesOf, join, press, split, stateOf, structureScript } from "./structure-harness.ts";

after(() => { dom.window.close(); });

const heading = (id: string): NativeMoveBlock => ({ kind: "heading", id });
const beat = (id: string): NativeMoveBlock => ({ kind: "beat", id });
const rows = { A: "a", B: "b", C: "c", D: "d", E: "e", F: "f", G: "g" };
const scenes = [{ id: "P", name: "One", before: "C" }, { id: "Q", name: "Two", before: "E" }, { id: "R", name: "Three", before: "G" }];

function outlineIds(script: NativeScript): string[] {
  return script.reader.outline().map(entry => (entry.kind === "heading" ? "#" : "") + entry.id);
}

function beatIds(script: NativeScript): string[] {
  return script.reader.outline().flatMap(entry => entry.kind === "row" ? script.reader.row(entry.id)?.members ?? [entry.id] : []);
}

test("moving a scene carries its heading and every beat before another scene, after it and to the end, in one transaction", () => {
  const { net, all: [a, b] } = copiesOf(structureScript(rows, {}, scenes));
  assert.ok(a && b);
  let transactions = 0;
  a.doc.on("afterTransaction", () => { transactions++; });
  assert.deepEqual(moveNativeHeading(a, "R", heading("P")), { kind: "written" });
  assert.equal(transactions, 1);
  assert.deepEqual(outlineIds(a), ["A", "B", "#R", "G", "#P", "C", "D", "#Q", "E", "F"]);
  assert.deepEqual(moveNativeHeading(a, "P", null), { kind: "written" });
  assert.deepEqual(outlineIds(a), ["A", "B", "#R", "G", "#Q", "E", "F", "#P", "C", "D"]);
  assert.deepEqual(moveNativeHeading(a, "R", heading("P")), { kind: "written" });
  assert.deepEqual(outlineIds(a), ["A", "B", "#Q", "E", "F", "#R", "G", "#P", "C", "D"]);
  net.settle();
  assert.deepEqual(outlineIds(b), outlineIds(a));
  assert.deepEqual(scenesInOrder(b.reader.document())?.map(scene => [scene.id, sceneFirstBeatId(scene)]), [["Q", "E"], ["R", "G"], ["P", "C"]]);
  net.agree();
});

test("a joined row in the scene moves with all its members", () => {
  const { net, all: [a, b] } = copiesOf(structureScript(rows, {}, scenes));
  assert.ok(a && b);
  join(a, "D", "C", " ");
  net.settle();
  assert.deepEqual(moveNativeHeading(a, "P", null), { kind: "written" });
  assert.deepEqual(outlineIds(a), ["A", "B", "#Q", "E", "F", "#R", "G", "#P", "C"]);
  assert.deepEqual(a.reader.row("C")?.members, ["C", "D"]);
  net.settle();
  assert.deepEqual(net.agree().at(-1), "C: c d / ");
});

test("an unknown or removed heading, a drop inside the scene or a bad drop refuses unwritten; an unchanged move writes nothing", () => {
  const { all: [copy] } = copiesOf(structureScript(rows, {}, scenes), [2]);
  assert.ok(copy);
  assert.equal(removeNativeHeading(copy, "R").kind, "written");
  const before = stateOf(copy);
  for (const [id, drop, outcome] of [
    ["X", null, { kind: "refused", reason: "missing" }],
    ["R", heading("P"), { kind: "refused", reason: "missing" }],
    ["", null, { kind: "refused", reason: "list" }],
    ["P", heading("X"), { kind: "refused", reason: "missing" }],
    ["P", heading("P"), { kind: "refused", reason: "drop" }],
    ["P", beat("D"), { kind: "refused", reason: "drop" }],
    ["P", "Q", { kind: "refused", reason: "drop" }],
    ["P", heading("Q"), { kind: "unchanged" }],
    ["Q", null, { kind: "unchanged" }]
  ] as const) {
    assert.deepEqual(moveNativeHeading(copy, id, drop as unknown as NativeMoveBlock | null), outcome, `${id} -> ${JSON.stringify(drop)}`);
  }
  assert.deepEqual(stateOf(copy), before);
});

test("the author's undo puts the scene back in one step and keeps a co-writer's typing; redo moves it again", () => {
  const { net, all: [a, b], undo: [undoA] } = copiesOf(structureScript(rows, {}, scenes));
  assert.ok(a && b && undoA);
  assert.deepEqual(moveNativeHeading(a, "P", null), { kind: "written" });
  net.settle();
  assert.equal(typeNativeText(b, caret(b, "D", 1), "!", {}).kind, "written");
  net.settle();
  press(undoA, a);
  assert.deepEqual(outlineIds(a), ["A", "B", "#P", "C", "D", "#Q", "E", "F", "#R", "G"]);
  net.settle();
  assert.equal(b.reader.row("D")?.audioText, "d!");
  press(undoA, a, true);
  assert.deepEqual(outlineIds(a), ["A", "B", "#Q", "E", "F", "#R", "G", "#P", "C", "D"]);
  net.settle();
  assert.equal(net.agree().at(-1), "D: d! / ");
});

test("a beat a co-writer added to the scene before the press moves with it", () => {
  const { net, all: [a, b] } = copiesOf(structureScript(rows, {}, scenes));
  assert.ok(a && b);
  const created = split(b, "D", 1);
  net.settle();
  assert.deepEqual(moveNativeHeading(a, "P", heading("Q")), { kind: "unchanged" });
  assert.deepEqual(moveNativeHeading(a, "P", null), { kind: "written" });
  assert.deepEqual(outlineIds(a), ["A", "B", "#Q", "E", "F", "#R", "G", "#P", "C", "D", created]);
  net.settle();
  net.agree();
});

for (const clients of [[2, 3], [3, 2]] as const) for (const order of ["forward", "reverse"] as const) {
  test(`a beat a co-writer splits into the moving scene at the same moment survives once on both copies, clients ${clients}, ${order}`, () => {
    const { net, all: [a, b] } = copiesOf(structureScript(rows, {}, scenes), clients);
    assert.ok(a && b);
    assert.deepEqual(moveNativeHeading(a, "P", null), { kind: "written" });
    const created = split(b, "C", 1);
    net.settle(order);
    const shown = net.agree();
    assert.deepEqual(beatIds(a).toSorted(), [...Object.keys(rows), created].toSorted());
    assert.equal(shown.filter(row => row.startsWith(created + ":")).length, 1);
    assert.deepEqual(outlineIds(a), ["A", "B", created, "#Q", "E", "F", "#R", "G", "#P", "C", "D"]);
  });

  test(`a beat a co-writer moves out of the moving scene at the same moment survives once on both copies, clients ${clients}, ${order}`, () => {
    const { net, all: [a, b] } = copiesOf(structureScript(rows, {}, scenes), clients);
    assert.ok(a && b);
    assert.deepEqual(moveNativeHeading(a, "P", null), { kind: "written" });
    assert.deepEqual(moveNativeBlocks(b, [beat("D")], heading("R")), { kind: "written" });
    net.settle(order);
    net.agree();
    assert.deepEqual(beatIds(a).toSorted(), Object.keys(rows));
    assert.deepEqual(outlineIds(a).filter(id => id !== "D"), ["A", "B", "#Q", "E", "F", "#R", "G", "#P", "C"]);
  });
}
