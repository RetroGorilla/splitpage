import { test } from "node:test";
import assert from "node:assert/strict";
import { beatPos, caretAt, headingPos, pasteText, replaceRange } from "../../../src/core/flow/flow.ts";
import type { FlowDoc, FlowOutcome, FlowPorts, FlowPos, FlowRange, FlowRow } from "../../../src/core/flow/flow.ts";
import type { DocumentScene } from "../../../src/core/document/scenes.ts";
import { cellLength } from "../../../src/core/text/runs.ts";
import type { Run } from "../../../src/core/text/runs.ts";
import { toHtml } from "../../../src/core/text/html.ts";
import { createFlowLoadRuntime } from "./load.ts";
import { steppedPasteText, steppedReplaceRange } from "./stepped-paste.ts";

const rt = createFlowLoadRuntime();
const PASTES: readonly (readonly (string | readonly Run[])[])[] = [
  ["One"], ["", "Two"], ["One", ""], ["", "", ""], ["One", "", "Three"], ["One", "Two", "Three", "Four"], [" lead", "trail ", " "],
  ["See https://example.com/a", "www.example.com", "and https://example.com/b."], ["A😀", "\u200bB", "x\ny"], ["<b>&amp;", "# Title", "**bold**"],
  ["n".repeat(201), "after"], [],
  [[{ text: "The ", marks: {} }, { text: "harbour", marks: { b: true } }], [{ text: "the tides", marks: { href: "https://example.com/tides" } }], [{ text: "Rope", marks: { tag: "t:props:Rope" } }, { text: " in", marks: {} }]],
  [[{ text: "Bold", marks: { b: true } }], "Plain", [], [{ text: "Last", marks: { i: true, href: "https://example.com/" } }]]
];
const PIECES: readonly (readonly Run[])[] = [[], [{ text: "X", marks: {} }], [{ text: "marked", marks: { b: true, cmt: ["quote"] } }], [{ text: "n".repeat(201), marks: {} }]];

function ports(record: boolean): FlowPorts {
  let next = 0;
  return { ...rt.ports, newId: () => "minted" + ++next, ...(record ? { operations: { id: "paste", by: "Writer" } } : {}) };
}

function generated(seed: number): { doc: FlowDoc; pick: (limit: number) => number } {
  let state = seed;
  const pick = (limit: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return (state >>> 8) % limit; };
  const rows = Array.from({ length: 1 + pick(8) }, (_, i): FlowRow => {
    const text = ["", "Alpha beta.", "Third!", "x\ny", " leading ", "A😀B?"][pick(6)] as string;
    const marks = { ...(pick(2) ? { b: true as const } : {}), ...(pick(2) ? { cmt: ["c" + i] } : {}), ...(pick(4) ? {} : { tag: "t:props:Box" }) };
    return { id: "r" + i, audioText: toHtml(text ? [{ text, marks }, { text: "end", marks: {} }] : []), visualText: pick(2) ? "Street" : "",
      status: ["todo", "ready", "shot"][pick(3)], ...(pick(3) ? {} : { paragraphStart: true }) };
  });
  const sections = rows.filter(() => !pick(3)).map((row, i) => ({ id: "s" + i, name: "Scene " + i, firstSceneId: row.id }));
  return { pick, doc: { rows, ...(sections.length ? { sections } : {}), comments: rows.map((row, i) => ({ id: "c" + i, anchorId: "c" + i, rowId: row.id })) } };
}

function positionsOf(doc: FlowDoc): FlowPos[] {
  const scenes = (doc.sections ?? []) as readonly DocumentScene[];
  return [...doc.rows.flatMap(row => [0, 1, 2, cellLength(rt.cells(row.audioText))].filter((at, i, all) => at <= (all[3] ?? 0)).map(offset => beatPos(row.id, offset))),
    ...scenes.flatMap(scene => [0, 1, scene.name.length].map(offset => headingPos(scene.id, offset)))];
}

test("a paste or replacement gives the result of the paragraph by paragraph edit it replaced", t => {
  const seen = { edits: 0, refused: 0, across: 0, headings: 0, removedComments: 0, notices: 0 };
  function same(label: string, doc: FlowDoc, range: FlowRange, now: (ports: FlowPorts) => FlowOutcome, before: (ports: FlowPorts) => FlowOutcome): void {
    for (const record of [false, true]) {
      const result = now(ports(record));
      assert.deepStrictEqual(result, before(ports(record)), label + " " + JSON.stringify(range));
      if (!result) continue;
      if ("refused" in result) seen.refused++;
      if (!("rows" in result)) continue;
      seen.edits++;
      if (JSON.stringify(range.anchor) !== JSON.stringify(range.head)) seen.across++;
      if (range.anchor.kind === "heading" || range.head.kind === "heading") seen.headings++;
      if (result.removedComments.length) seen.removedComments++;
      if (result.notice) seen.notices++;
    }
  }
  function compare(seed: string, doc: FlowDoc, range: FlowRange, index: number): void {
    const paragraphs = PASTES[index % PASTES.length] ?? [], piece = PIECES[index % PIECES.length] as readonly Run[];
    const before = structuredClone(doc);
    same(seed + " paste " + index, doc, range, given => pasteText(doc, range, paragraphs, given), given => steppedPasteText(doc, range, paragraphs, given));
    for (const whole of [false, true]) same(seed + " replace " + index, doc, range,
      given => replaceRange(doc, range, piece, given, whole), given => steppedReplaceRange(doc, range, piece, given, whole));
    assert.deepEqual(doc, before, "input mutation");
  }
  for (let seed = 1; seed <= 600; seed++) {
    const { doc, pick } = generated(seed);
    const positions = positionsOf(doc), any = () => positions[pick(positions.length)] as FlowPos;
    for (let step = 0; step < 4; step++) {
      const anchor = any();
      compare("seed " + seed, doc, step ? { anchor, head: any() } : caretAt(anchor), seed + step * 5);
    }
  }
  const tagged = toHtml([{ text: "SFX: Red", marks: { cue: true, tag: "t:props:Box", innerTags: ["t:props:Red"] } }, { atom: "who", name: "Sam", text: "@Sam", marks: { cmt: ["quote"] } }, { text: " tail", marks: { href: "https://example.com/" } }]);
  const shapes: FlowDoc[] = [
    { rows: [{ id: "a", audioText: "" }], comments: [] },
    { rows: [{ id: "a", audioText: "", visualText: "Wide" }], comments: [] },
    { rows: [{ id: "a", audioText: "" }], sections: [{ id: "s", name: "Opening", firstSceneId: "a" }], comments: [] },
    { rows: [{ id: "a", audioText: tagged }, { id: "b", audioText: tagged, paragraphStart: true, status: "shot" }], sections: [{ id: "s", name: "Opening", firstSceneId: "b" }],
      comments: [{ id: "quote", anchorId: "quote", rowId: "a" }] }
  ];
  for (const [shape, doc] of shapes.entries()) {
    const positions = positionsOf(doc);
    for (const [i, anchor] of positions.entries()) for (const head of [anchor, positions.at(-1 - i) as FlowPos])
      for (let index = 0; index < PASTES.length; index++) compare("shape " + shape, doc, { anchor, head }, index);
  }
  t.diagnostic(JSON.stringify(seen));
  for (const [name, count] of Object.entries(seen)) assert.ok(count > 100, name + " is exercised: " + count);
});

type Paste = typeof pasteText;
type Replace = typeof replaceRange;

function counted(size: number, run: (doc: FlowDoc, given: FlowPorts) => FlowOutcome): number {
  let reads = 0;
  const rows = Array.from({ length: size }, (_, i): FlowRow => ({ get id() { reads++; return "r" + i; }, audioText: "Beat " + i, paragraphStart: true }));
  const given = ports(true);
  const outcome = run({ rows, comments: [] }, { ...given, cells: html => { reads++; return given.cells(html); } });
  assert.ok(outcome && "rows" in outcome);
  return reads;
}

const paragraphs = (count: number) => Array.from({ length: count }, (_, i) => "Paragraph " + i);
const LONG_EDITS: Readonly<Record<string, (size: number, paste: Paste, replace: Replace) => number>> = {
  "a paste into a short script": (size, paste) => counted(1, (doc, given) => paste(doc, caretAt(beatPos("r0", 2)), paragraphs(size), given)),
  "a paste at the end of a long script": (size, paste) => counted(size, (doc, given) => paste(doc, caretAt(beatPos("r" + (size - 1), 2)), paragraphs(size), given)),
  "a paste over a long selection": (size, paste) => counted(size, (doc, given) =>
    paste(doc, { anchor: beatPos("r1", 2), head: beatPos("r" + (size - 2), 2) }, paragraphs(size), given)),
  "a deletion of a long selection": (size, _, replace) => counted(size, (doc, given) =>
    replace(doc, { anchor: beatPos("r1", 0), head: beatPos("r" + (size - 2), 6) }, [], given))
};

for (const [name, run] of Object.entries(LONG_EDITS)) test("row lookups grow in step with the size of " + name, () => {
  const small = run(40, pasteText, replaceRange), large = run(160, pasteText, replaceRange);
  assert.ok(large <= small * 4.4, `${small} lookups for 40, ${large} for 160`);
  const steppedSmall = run(40, steppedPasteText, steppedReplaceRange), steppedLarge = run(160, steppedPasteText, steppedReplaceRange);
  assert.ok(steppedLarge > steppedSmall * 8, `the count must show the old growth: ${steppedSmall}, then ${steppedLarge}`);
});
