import assert from "node:assert/strict";
import { test } from "node:test";
import { scriptCellOf } from "../../../../src/bootstrap/richtext.ts";
import { replaceFlowMatches } from "../../../../src/core/flow/find-replace.ts";
import { beatPos, findInFlow, logicalText } from "../../../../src/core/flow/flow.ts";
import type { FlowDoc, FlowPorts } from "../../../../src/core/flow/flow.ts";
import { cellLength } from "../../../../src/core/text/runs.ts";
import type { NativeReplaceAllRange } from "../../../../src/adapters/collab/native/replace-all-input.ts";
import { joinReplacementTails } from "../../../../src/adapters/collab/native/replacement-tails.ts";
import type { NativeEditingScript } from "../../../../src/adapters/collab/native/script.ts";
import { compoundSeed, settleCompound } from "./compound-harness.ts";
import { noticeCopy } from "./notice-harness.ts";

type Rows = Readonly<Record<string, string>>;
const ports: FlowPorts = { cells: html => scriptCellOf(html), newId: () => "unused", hasVisual: () => false };
const flowDoc = (rows: Rows): FlowDoc => ({ rows: Object.entries(rows).map(([id, audioText]) => ({ id, audioText })), comments: [] });

function shown(rows: readonly (string | null | undefined)[]): string {
  const doc = flowDoc(Object.fromEntries(rows.map((text, index) => [String(index), text ?? ""])));
  const last = doc.rows.at(-1);
  assert.ok(last);
  return logicalText(doc, { anchor: beatPos("0", 0), head: beatPos(last.id, cellLength(ports.cells(last.audioText))) }, ports);
}

function matchesIn(rows: Rows, needle: string) {
  return findInFlow(flowDoc(rows), needle, false, ports).map(({ range }) => ({ kind: "narration" as const, range }));
}

function nativeRanges(rows: Rows, needle: string): NativeReplaceAllRange[] {
  const ids = Object.keys(rows);
  return matchesIn(rows, needle).flatMap(({ range: { anchor, head } }) => {
    assert.ok(anchor.kind === "beat" && head.kind === "beat");
    const first = ids.indexOf(anchor.rowId), last = ids.indexOf(head.rowId);
    return ids.slice(first, last + 1).filter(id => rows[id]).map((row, index): NativeReplaceAllRange => ({
      row, cell: "narration", start: index ? 0 : anchor.offset, end: row === head.rowId ? head.offset : cellLength(ports.cells(rows[row])),
      ...(index > 0 && { continuation: true as const })
    }));
  });
}

function check(rows: Rows, needle: string, text: string, expected: readonly string[]): void {
  const plain = replaceFlowMatches(flowDoc(rows), matchesIn(rows, needle), text, ports);
  assert.ok(plain && "rows" in plain);
  assert.deepEqual(plain.rows.map(row => row.audioText), expected, "old engine");
  const seed = compoundSeed(rows), writer = noticeCopy(seed, 2), peer = noticeCopy(seed, 3);
  try {
    const before = writer.document();
    assert.deepEqual(writer.commands.replaceAll(nativeRanges(rows, needle), text), { kind: "written" });
    settleCompound(writer, peer, expected);
    assert.equal(writer.commands.undo().kind, "written");
    assert.deepEqual(writer.document(), before);
    assert.deepEqual(writer.commands.undo(), { kind: "unchanged" });
    assert.equal(writer.commands.redo().kind, "written");
    settleCompound(writer, peer, expected);
  } finally { writer.close(); peer.close(); }
}

const TAG = '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Mug" contenteditable="false">Mug</span>';
const NOTE = (text: string) => `<span class="cmt-anchor" data-cmt="c1">${text}</span>`;
const cases: readonly (readonly [string, Rows, string, readonly string[]])[] = [
  ["closing punctuation", { A: "The red", B: "fox." }, "cat", ["The cat.", ""]],
  ["a word ending", { A: "The red", B: "foxes ran" }, "box", ["The boxes", " ran"]],
  ["only the touching text", { A: "The red", B: "fox, he said" }, "cat", ["The cat,", " he said"]],
  ["a following space", { A: "The red", B: "fox ran" }, "cat", ["The cat", " ran"]],
  ["a line break", { A: "The red", B: "fox.<br>Next" }, "cat", ["The cat.", "<br>Next"]],
  ["a replacement ending in a space", { A: "The red", B: "foxes" }, "cat ", ["The cat ", "es"]],
  ["a deletion after a space", { A: "The red", B: "foxes" }, "", ["The ", "es"]],
  ["a deletion inside a word", { A: "Infrared", B: "foxes" }, "", ["Infraes", ""]],
  ["a deletion of a whole first beat", { A: "Big", B: "red", C: "foxes" }, "", ["Big", "", "es"]],
  ["formatting and comments", { A: "The red", B: `fox<strong>${NOTE("es")}</strong> ran` }, "box", [`The box${NOTE("<strong>es</strong>")}`, " ran"]],
  ["an attached tag", { A: "The red", B: `fox${TAG}.` }, "cat", ["The cat", `${TAG}.`]],
  ["text attached to a tag", { A: "The red", B: `fox-${TAG}` }, "cat", ["The cat", `-${TAG}`]],
  ["a match inside the attached text", { A: "The red", B: "foxred fox. End" }, "cat", ["The catcat.", " End"]],
  ["a chain of matches", { A: "The red", B: "foxred", C: "fox. End" }, "cat", ["The catcat.", "", " End"]],
  ["a chained replacement with a space", { A: "The red", B: "foxred", C: "foxes" }, "a b", ["The a ba", " bes", ""]]
];
for (const [name, rows, text, expected] of cases) {
  test("replacing across beats handles " + name + " in both engines", () => check(rows, "red fox", text, expected));
}

test("generated replacements read as the same phrase replaced in the whole paragraph", () => {
  const words = ["red", "red fox", "fox", "foxred", "foxes", "fox.", "The red", "fox ran", "foxred fox, ok"];
  let state = 97, crossing = 0;
  const pick = () => words[(state = (Math.imul(state, 1664525) + 1013904223) >>> 0) % words.length] as string;
  for (let turn = 0; turn < 150; turn++) {
    const rows: Rows = { A: pick(), B: pick(), C: pick(), D: pick() }, message = JSON.stringify(rows);
    const matches = matchesIn(rows, "red fox");
    if (!matches.length) continue;
    const ranges = nativeRanges(rows, "red fox");
    if (ranges.some(range => range.continuation)) crossing++;
    const plain = replaceFlowMatches(flowDoc(rows), matches, "cat", ports), copy = noticeCopy(compoundSeed(rows), 2);
    try {
      assert.ok(plain && "rows" in plain);
      const expected = shown(Object.values(rows)).replaceAll("red fox", "cat");
      assert.equal(shown(plain.rows.map(row => row.audioText)), expected, "old engine " + message);
      assert.equal(copy.commands.replaceAll(ranges, "cat").kind, "written", message);
      assert.deepEqual(copy.document().rows.map(row => row.audioText), plain.rows.map(row => row.audioText), message);
    } finally { copy.close(); }
  }
  assert.ok(crossing > 50, "crossing cases " + crossing);
});

test("a chain of 4,000 matches across beats is replaced in one step without exhausting the stack", () => {
  const count = 4000, seed: Record<string, string> = { r0: "red" }, ranges: NativeReplaceAllRange[] = [];
  for (let index = 1; index <= count; index++) {
    seed["r" + index] = index === count ? "foxes" : "foxred";
    ranges.push({ row: "r" + (index - 1), cell: "narration", start: index === 1 ? 0 : 3, end: index === 1 ? 3 : 6 },
      { row: "r" + index, cell: "narration", start: 0, end: 3, continuation: true });
  }
  const copy = noticeCopy(compoundSeed(seed), 2);
  try {
    assert.equal(copy.commands.replaceAll(ranges, "box").kind, "written");
    const [first, ...rest] = copy.document().rows.map(row => row.audioText);
    assert.equal(first, "box".repeat(count) + "es");
    assert.ok(rest.every(text => text === ""));
    assert.equal(copy.commands.undo().kind, "written");
    assert.deepEqual(copy.document().rows.map(row => row.audioText), Object.values(seed));
  } finally { copy.close(); }
});

test("planning the attached text reads each row once and each unit a bounded number of times", () => {
  for (const count of [400, 1600]) {
    const cells = new Map([["A", "red"], ["B", "fox" + "red fox".repeat(count) + "es"]]);
    let rowReads = 0, unitReads = 0;
    const rows = new Map([...cells].map(([id, text]) => {
      const run = { get text() { unitReads += text.length; return text; }, marks: {} };
      return [id, { id, narration: [run] }] as const;
    }));
    const reader = {
      rowMembers: (id: string) => [{ id, glue: "", visualGlue: "" }],
      row: (id: string) => { rowReads++; return rows.get(id) ?? null; },
      rows: () => [...rows.values()]
    };
    const ranges: NativeReplaceAllRange[] = [{ row: "A", cell: "narration", start: 0, end: 3 },
      { row: "B", cell: "narration", start: 0, end: 3, continuation: true }];
    for (let index = 0; index < count; index++) ranges.push({ row: "B", cell: "narration", start: 3 + index * 7, end: 10 + index * 7 });
    const plan = joinReplacementTails({ reader } as unknown as NativeEditingScript, ranges, "box");
    const [head] = ranges;
    assert.ok(head);
    assert.deepEqual(plan.inserts.get(head), [{ text: "box".repeat(count + 1) + "es", marks: {} }]);
    assert.equal(rowReads, 2);
    assert.ok(unitReads <= 10 * (3 + 5 + count * 7), "units read " + unitReads);
  }
});

test("text after a match in a joined beat moves up from either side of the join", () => {
  const seed = compoundSeed({ A: "The red", B: "fox", C: "red foxes. End" });
  const writer = noticeCopy(seed, 2), peer = noticeCopy(seed, 3);
  try {
    assert.equal(writer.commands.joinRow("C", "B", " ").kind, "written");
    settleCompound(writer, peer, ["The red", "fox red foxes. End"]);
    const joined = writer.document();
    assert.equal(writer.commands.replaceAll([
      { row: "A", cell: "narration", start: 4, end: 7 },
      { row: "B", cell: "narration", start: 0, end: 11, projected: true, continuation: true }
    ], "box").kind, "written");
    settleCompound(writer, peer, ["The boxes.", " End"]);
    assert.equal(writer.commands.undo().kind, "written");
    assert.deepEqual(writer.document(), joined);
    assert.equal(writer.commands.replaceAll([
      { row: "A", cell: "narration", start: 4, end: 7 },
      { row: "B", cell: "narration", start: 0, end: 2, continuation: true }
    ], "bo").kind, "written");
    settleCompound(writer, peer, ["The box", " red foxes. End"]);
  } finally { writer.close(); peer.close(); }
});
