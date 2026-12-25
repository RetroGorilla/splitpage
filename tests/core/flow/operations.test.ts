import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import * as flow from "../../../src/core/flow/flow.ts";
import { removeEmptyHeading } from "../../../src/core/flow/remove-empty-heading.ts";
import type { FlowDoc, FlowOutcome, FlowPorts, FlowPos, FlowRange, FlowRow } from "../../../src/core/flow/flow.ts";
import { createFlowLoadRuntime } from "./load.ts";
import { cellLength } from "../../../src/core/text/runs.ts";
import { flowOperationCoverage } from "../collab/coverage-fixture.ts";
import { applyFlowOperations } from "./operation-applier.ts";
import { flowBaseReference, readFlowBaseReference } from "../../../src/core/collab/base-reference.ts";
import { readOperation } from "./read-operation.ts";
import { cleanId } from "../../../src/core/document/text-policy.ts";
import { beatOffsets, galleryCase, referenceCase, seededDocument, typingCase } from "./operation-cases.ts";

const rt = createFlowLoadRuntime(), cells = rt.ports.cells;

type StructuralCase = { name: string; seed: string; doc: FlowDoc; range: FlowRange; pos: FlowPos; tick?: "delete" | "join"; end?: number | null };
const names = ["enterAt", "startParagraph", "startBeat", "lineBreakAt", "backspaceAt", "deleteForwardAt", "joinWithPrevious", "enterInHeading", "finalizeHeading", "removeEmptyHeading"] as const;
function run(input: StructuralCase, ports: FlowPorts): FlowOutcome {
  const { name, doc, range, pos } = input, id = pos.kind === "beat" ? pos.rowId : pos.sceneId;
  switch (name) {
    case "enterAt": return flow.enterAt(doc, range, ports);
    case "startParagraph": return flow.startParagraph(doc, pos, ports);
    case "startBeat": return flow.startBeat(doc, pos, ports);
    case "lineBreakAt": return flow.lineBreakAt(doc, range, ports);
    case "backspaceAt": return flow.backspaceAt(doc, pos, ports, { tick: input.tick ?? "delete" });
    case "deleteForwardAt": return flow.deleteForwardAt(doc, pos, ports);
    case "joinWithPrevious": return flow.joinWithPrevious(doc, id, ports);
    case "enterInHeading": return flow.enterInHeading(doc, pos, ports);
    case "finalizeHeading": return flow.finalizeHeading(doc, id, input.end ?? null, range, ports);
    case "removeEmptyHeading": return removeEmptyHeading(doc, id, range, ["above", "below", "keep"][Number(input.seed.replace(/\D/g, "")) % 3] as "above", ports);
    default: throw new Error(name);
  }
}
function ports(record: boolean): FlowPorts {
  let next = 0;
  return { cells, hasVisual: rt.ports.hasVisual, newId: () => "minted" + ++next,
    ...(record ? { operations: { id: "command", by: "Writer" } } : {}) };
}
function check(input: StructuralCase): { kinds: readonly string[]; changed: boolean } {
  const base = structuredClone(input.doc), before = structuredClone(base);
  const plain = run({ ...input, doc: base }, ports(false)), described = run({ ...input, doc: base }, ports(true));
  assert.deepEqual(base, before, "input mutation");
  if (!described || !("rows" in described)) { assert.deepEqual(described, plain); return { kinds: [], changed: false }; }
  const { ops, ...withoutOps } = described;
  assert.ok(ops);
  assert.ok(!plain || !("ops" in plain), "off path has no operations field");
  assert.deepEqual(withoutOps, plain, "operation recording changes standalone result");
  assert.equal(new Set(ops.map(op => op.id)).size, ops.length, "operation ids must be distinct within a command");
  for (const op of ops) assert.ok(readOperation(JSON.parse(JSON.stringify(op)) as unknown), "invalid wire operation " + op.kind);
  for (const op of ops) if (!["text-insert", "text-delete", "mark", "scalar", "status", "record-create", "record-set", "record-delete"].includes(op.kind)) {
    assert.equal(cleanId(op.id), op.id, "structural operation identity changes on load");
  }
  const applied = applyFlowOperations(base, ops, cells);
  assert.deepEqual(base, before, "reference applier mutates the base");
  assert.deepEqual(applied, { rows: described.rows, sections: described.sections, removedComments: described.removedComments });
  return { kinds: ops.map(op => op.kind), changed: !isDeepStrictEqual(described.rows, base.rows)
    || !isDeepStrictEqual(described.sections, base.sections) || described.removedComments.length > 0 };
}
function minimized(input: StructuralCase): StructuralCase {
  let current = structuredClone(input);
  const fails = (candidate: StructuralCase) => {
    const positions = [candidate.pos, candidate.range.anchor, candidate.range.head];
    if (!positions.every(pos => pos.kind === "beat" ? candidate.doc.rows.some(row => row.id === pos.rowId)
      : Array.isArray(candidate.doc.sections) && candidate.doc.sections.some((scene: { id: string }) => scene.id === pos.sceneId))) return false;
    try { check(candidate); return false; } catch { return true; }
  };
  for (const row of input.doc.rows) {
    const doc = { ...current.doc, rows: current.doc.rows.filter(item => item.id !== row.id),
      sections: Array.isArray(current.doc.sections) ? current.doc.sections.filter((scene: { firstSceneId: string }) => scene.firstSceneId !== row.id) : undefined };
    const next = { ...current, doc };
    if (doc.rows.length && fails(next)) current = next;
  }
  for (const comment of input.doc.comments) {
    const next = { ...current, doc: { ...current.doc, comments: current.doc.comments.filter(item => item.id !== comment.id) } };
    if (fails(next)) current = next;
  }
  return current;
}

test("structural flow operations reproduce exact rows, sections and comment removals over the retained generators", t => {
  const kinds = new Map(names.map(name => [name, new Set<string>()])), counts = new Map(names.map(name => [name, 0]));
  const edits = new Map(names.map(name => [name, 0]));
  function counted(input: StructuralCase): void {
    const name = input.name as typeof names[number];
    try {
      const result = check(input);
      for (const kind of result.kinds) kinds.get(name)?.add(kind);
      counts.set(name, (counts.get(name) ?? 0) + 1);
      if (result.changed) edits.set(name, (edits.get(name) ?? 0) + 1);
    } catch (cause) { throw new Error("seed=" + input.seed + " row=" + name + " minimized=" + JSON.stringify(minimized(input)), { cause }); }
  }
  function exercise(doc: FlowDoc, positions: FlowPos[], range: FlowRange, seed: string): void {
    for (const name of names) for (const pos of positions) for (const tick of name === "backspaceAt" ? ["delete", "join"] as const : ["delete"] as const) {
      const input = { name, doc, pos, range: name === "enterAt" || name === "lineBreakAt" ? range : flow.caretAt(pos), seed, tick };
      counted(input);
    }
  }
  for (let seed = 1; seed <= 240; seed++) {
    const { doc, pick } = seededDocument(seed), a = pick(doc.rows.length), b = a + pick(doc.rows.length - a);
    const first = doc.rows[a] as FlowRow, last = doc.rows[b] as FlowRow, starts = beatOffsets(first, cells), from = starts[pick(starts.length)] as number;
    const ends = beatOffsets(last, cells).filter(offset => a !== b || offset >= from), to = ends[pick(ends.length)] as number;
    const range = pick(2) ? { anchor: flow.beatPos(first.id, from), head: flow.beatPos(last.id, to) } : { anchor: flow.beatPos(last.id, to), head: flow.beatPos(first.id, from) };
    exercise(doc, doc.rows.flatMap(row => [0, Math.floor(cellLength(cells(row.audioText)) / 2), cellLength(cells(row.audioText))].map(offset => flow.beatPos(row.id, offset))), range, "fuzz:" + seed);
  }
  for (let seed = 1; seed <= 300; seed++) {
    const { doc, positions, pick } = referenceCase(seed, cells);
    for (let operation = 0; operation < 6; operation++) {
      const range = { anchor: positions[pick(positions.length)] as FlowPos, head: positions[pick(positions.length)] as FlowPos };
      exercise(doc, operation ? [positions[operation % positions.length] as FlowPos] : positions, range, "reference:" + seed + ":" + operation);
    }
  }
  for (let seed = 1; seed <= 160; seed++) {
    const heading = ["# Title", "#  Title  \nTail", "# ", "# <strong>Title</strong>", '# <span class="cmt-anchor" data-cmt="c">Title</span>', "# " + "x".repeat(201), "# A😀B\nTail"][seed % 7] as string;
    const doc: FlowDoc = { rows: [{ id: "p", audioText: "Before" }, { id: "a", audioText: heading, paragraphStart: true, visualText: seed % 3 ? "" : "Visual" },
      ...(seed % 4 ? [{ id: "z", audioText: "After", ...(seed % 2 ? { paragraphStart: true } : {}) }] : [])],
      sections: seed % 5 ? undefined : [{ id: "s", name: "Old", firstSceneId: "a" }], comments: [] };
    exercise(doc, [flow.beatPos("a", 0), flow.headingPos("s", 0)], { anchor: flow.beatPos("a", 1), head: flow.beatPos("a", 4) }, "heading:" + seed);
    for (const end of [2, 4, 5, 8]) {
      const input = { name: "finalizeHeading", doc, pos: flow.beatPos("a", 0), range: flow.caretAt(flow.beatPos("a", end)), seed: "heading:" + seed, end };
      counted(input);
    }
  }
  let typingSeed = 371;
  for (let i = 0; i < 160; i++) {
    typingSeed = (Math.imul(typingSeed, 1664525) + 1013904223) >>> 0;
    const generated = typingCase(typingSeed);
    exercise({ rows: generated.rows, sections: [{ id: "s", name: "Scene", firstSceneId: "a" }], comments: [] }, [generated.from, generated.to],
      i % 2 ? { anchor: generated.to, head: generated.from } : { anchor: generated.from, head: generated.to }, "typing:" + typingSeed);
  }
  for (let seed = 1; seed <= 140; seed++) {
    const { doc } = galleryCase(seed, rt.load);
    const input = { name: "joinWithPrevious", doc, pos: flow.beatPos("b", 0), range: flow.caretAt(flow.beatPos("b", 0)), seed: "gallery:" + seed };
    counted(input);
  }
  const reviewDoc: FlowDoc = { rows: [{ id: "a", audioText: "Body" }], sections: [{ id: "s", name: "A😀B", firstSceneId: "a" }], comments: [] };
  counted({ name: "lineBreakAt", doc: reviewDoc, range: { anchor: flow.headingPos("s", 2), head: flow.headingPos("s", 3) }, pos: flow.headingPos("s", 2), seed: "review-insert-delete" });
  counted({ name: "enterInHeading", doc: reviewDoc, range: flow.caretAt(flow.headingPos("s", 2)), pos: flow.headingPos("s", 2), seed: "review-split" });
  for (const prefix of ["", "A", "AB", "word "]) {
    const name = prefix + "😀B", inside = prefix.length + 1;
    const doc: FlowDoc = { rows: [{ id: "a", audioText: "# " + name + "\nTail" }, { id: "b", audioText: "Body", paragraphStart: true }],
      sections: [{ id: "s", name, firstSceneId: "a" }], comments: [] };
    const ranges = [flow.caretAt(flow.headingPos("s", inside)),
      { anchor: flow.headingPos("s", inside), head: flow.headingPos("s", inside + 1) },
      { anchor: flow.headingPos("s", inside - 1), head: flow.headingPos("s", inside) }];
    for (const range of [...ranges, ...ranges.slice(1).map(range => ({ anchor: range.head, head: range.anchor }))]) {
      for (const operation of names) {
        const pos = operation === "finalizeHeading" ? flow.beatPos("a", inside + 2)
          : operation === "joinWithPrevious" ? flow.beatPos("b", 0) : range.head;
        counted({ name: operation, doc, range, pos, seed: "heading-surrogate:" + prefix.length, end: inside + 2 });
      }
    }
    for (const offset of [0, name.length]) for (const operation of ["backspaceAt", "deleteForwardAt", "enterInHeading"] as const) {
      const pos = flow.headingPos("s", offset);
      counted({ name: operation, doc, range: flow.caretAt(pos), pos, seed: "heading-edge:" + prefix.length });
    }
  }
  const changingFloors = { enterAt: 11000, startParagraph: 9000, startBeat: 5300, lineBreakAt: 11100, backspaceAt: 5100,
    deleteForwardAt: 2100, joinWithPrevious: 5100, enterInHeading: 950, finalizeHeading: 800, removeEmptyHeading: 1400 };
  for (const name of names) {
    const row = flowOperationCoverage.find(item => item[0] === name);
    assert.ok(row, name);
    assert.deepEqual([...kinds.get(name) ?? []].sort(), row[2].split(",").sort(), "coverage row " + name);
    assert.ok((edits.get(name) ?? 0) >= changingFloors[name], "changing edit floor: " + name);
    t.diagnostic(name + ": " + counts.get(name) + " calls, " + edits.get(name) + " changing edits, 0 mismatches; " + [...kinds.get(name) ?? []].sort().join(","));
  }
});

test("base references distinguish UTF-16 spans, repeated words, fields and hostile ids", () => {
  for (const owner of ["beat", '["flow-base",0]', "a\u0000b"]) {
    const ref = flowBaseReference(owner, "audioText", 1, 3);
    assert.deepEqual(readFlowBaseReference(ref), { owner, field: "audioText", from: 1, to: 3 });
    assert.notEqual(ref, flowBaseReference(owner, "heading", 1, 3));
    assert.notEqual(ref, flowBaseReference(owner, "audioText", 3, 5));
  }
});

test("heading and beat ids may coincide without mixing their base ranges", () => {
  const doc: FlowDoc = { rows: [{ id: "a", audioText: "Repeat repeat" }, { id: "b", audioText: "Tail" }],
    sections: [{ id: "a", name: "Scene name", firstSceneId: "a" }], comments: [] };
  const range = { anchor: flow.headingPos("a", 3), head: flow.beatPos("a", 4) };
  for (const name of ["enterAt", "lineBreakAt"]) check({ name, seed: "same-id", doc, pos: range.head, range });
});
