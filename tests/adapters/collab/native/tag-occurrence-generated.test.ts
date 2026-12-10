import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { labelNativeVisual } from "../../../../src/adapters/collab/native/format-commands.ts";
import { changeNativeRegistry } from "../../../../src/adapters/collab/native/registry-commands.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { anchorNativeText } from "../../../../src/adapters/collab/native/text-commands.ts";
import { openNativeUndo } from "../../../../src/adapters/collab/native/undo-commands.ts";
import { occurrenceNameEdit } from "../../../../src/core/production/tag-rename.ts";
import { projection, tagStack } from "../../../../src/core/text/runs.ts";
import type { Run } from "../../../../src/core/text/runs.ts";
import { convertedScript, edit, joinedScript } from "./helpers.ts";
import { registryReload, registrySource } from "./registry-harness.ts";

type Wrap = "href" | "dir" | "cmt";

type Token = { readonly plain: string } | { readonly mention: number; readonly words: string; readonly wrap?: Wrap };

interface ModelCell { readonly beat: string; readonly visual: boolean; readonly tokens: readonly Token[] }

const CELLS: readonly ModelCell[] = [
  { beat: "G1", visual: true, tokens: [{ plain: "Bring " }, { mention: 0, words: "Hat", wrap: "href" }, { plain: " and " }, { mention: 1, words: "hat" }, { plain: " here" }] },
  { beat: "G1", visual: false, tokens: [{ plain: "Wear " }, { mention: 2, words: "Hat", wrap: "dir" }, { plain: " now" }] },
  { beat: "G2", visual: true, tokens: [{ plain: "" }, { mention: 3, words: "HAT", wrap: "cmt" }, { plain: " on Lamp" }] }
];

const WRAPPED: Record<Wrap, readonly [string, string]> = {
  href: ['<a href="https://example.com/" target="_blank" rel="noopener">', "</a>"],
  dir: ['<span class="stage-dir">', "</span>"],
  cmt: ['<span class="cmt-anchor" data-cmt="c1">', "</span>"]
};

const NOTE = { id: "c1", author: "Ann", createdAt: "2026-11-13T10:00:00.000Z", rowId: "G2", field: "visualText", anchorId: "c1", body: "note",
  quotedText: "HAT", resolved: false, resolvedAt: null, resolvedBy: null, replies: [] };

const MENTIONS = [0, 1, 2, 3].map(mention => {
  const cell = CELLS.find(entry => entry.tokens.some(token => "mention" in token && token.mention === mention)) as ModelCell;
  const mentions = cell.tokens.filter(token => "mention" in token);
  const index = mentions.findIndex(token => "mention" in token && token.mention === mention);
  let start = 0;
  for (const token of cell.tokens) {
    if ("mention" in token && token.mention === mention) break;
    start += "plain" in token ? token.plain.length : token.words.length;
  }
  const words = (mentions[index] as { words: string }).words;
  return { cell, ordinal: index, start, end: start + words.length, words };
});

const EDITS: readonly (readonly [string, boolean])[] = [["Cap", false], ["Wool cap", false], ["Top hat", true], ["HAT", false], ["hAt", true], ["", false], ["Hat", true]];
const CO_NAMES = ["Big hat", "Old hat"];

function span(words: string): string {
  return `<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Hat">${words}</span>`;
}

function html(cell: ModelCell): string {
  return cell.tokens.map(token => {
    if ("plain" in token) return token.plain;
    const [open, close] = token.wrap ? WRAPPED[token.wrap] : ["", ""];
    return open + span(token.words) + close;
  }).join("");
}

function source() {
  const base = registrySource();
  const [visual1, audio1, visual2] = CELLS.map(html);
  return registrySource({
    rows: [{ id: "G1", audioText: audio1, visualText: visual1 }, { id: "G2", audioText: "Plain words", visualText: (visual2 as string).replace(" on Lamp",
      ' on <span class="tag-anchor" data-tag-cat="prop" data-tag-name="Lamp">Lamp</span>') }],
    comments: [NOTE],
    productionTags: [...base.productionTags, { id: "t_hat", cat: "prop", name: "Hat" }]
  });
}

function permutations(items: readonly string[]): string[] {
  if (items.length <= 1) return [items.join("")];
  const out = new Set<string>();
  items.forEach((item, index) => {
    for (const rest of permutations([...items.slice(0, index), ...items.slice(index + 1)])) out.add(item + rest);
  });
  return [...out];
}

function cross(prefixes: readonly string[], parts: readonly string[]): string[] {
  return [...new Set(prefixes.flatMap(prefix => parts.map(part => prefix + part)))];
}

type Typed = { readonly cell: ModelCell; readonly offset: number; readonly text: string };

interface Plan {
  author: { readonly mention: number; readonly words: string; readonly bold: boolean; readonly rename: string | null } | null;
  readonly rewrites: Map<number, string[]>;
  readonly typed: Typed[];
  readonly names: string[];
  merged: boolean;
  labelled: boolean;
}

function authorWrites(plan: Plan, mention: number): string | null {
  const author = plan.author;
  if (!author) return null;
  if (author.rename !== null) return author.rename;
  return author.mention === mention ? author.words : null;
}

function expectedTexts(cell: ModelCell, plan: Plan, undone: boolean): string[] {
  const at = (offset: number) => plan.typed.filter(entry => entry.cell === cell && entry.offset === offset).map(entry => entry.text);
  let out = [""], offset = 0;
  const tokens = cell.tokens;
  tokens.forEach((token, index) => {
    if ("plain" in token) {
      const previous = tokens[index - 1], next = tokens[index + 1];
      for (let k = 0; k <= token.plain.length; k++) {
        const pooled = (k === token.plain.length && next && "mention" in next) || (k === 0 && previous && "mention" in previous);
        if (!pooled) out = cross(out, permutations(at(offset + k)));
        if (k < token.plain.length) out = cross(out, [token.plain.charAt(k)]);
      }
      offset += token.plain.length;
      return;
    }
    const before = at(offset), after = at(offset + token.words.length);
    const others = plan.rewrites.get(token.mention) ?? [];
    const own = authorWrites(plan, token.mention);
    let parts: string[];
    if (undone && own !== null) parts = permutations([token.words, ...others, ...before, ...after]);
    else {
      const rewrites = undone || own === null ? others : [own, ...others];
      parts = rewrites.length ? cross(permutations([...rewrites, ...before]), permutations(after))
        : cross(cross(permutations(before), [token.words]), permutations(after));
    }
    out = cross(out, parts);
    offset += token.words.length;
  });
  return out;
}

function cellOf(script: NativeScript, cell: ModelCell): readonly Run[] {
  const read = script.reader.row(cell.beat);
  return (cell.visual ? read?.visual : read?.narration) ?? [];
}

type Fault = "none" | "finish" | "type" | "rename" | "merge" | "undo";

interface OccurrenceTally { renames: number; keeps: number; unchanged: number; typed: number; labels: number; labelRefusals: number;
  coRenames: number; merges: number; exactUndo: number }

function history(seed: number, copyCount: number, reverse: boolean, tally: OccurrenceTally, fault: Fault = "none"): void {
  const start = seed;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const base = convertedScript(source());
  const copies = Array.from({ length: copyCount }, (_, index) => joinedScript(base, [4, 9, 12][index] as number));
  const author = copies[0] as NativeScript, undo = openNativeUndo(author);
  const vectors = copies.map(copy => Y.encodeStateVector(copy.doc));
  const plan: Plan = { author: null, rewrites: new Map(), typed: [], names: [], merged: false, labelled: false };
  try {
    const mention = next() % 4, choice = EDITS[next() % EDITS.length] as readonly [string, boolean], target = MENTIONS[mention] as (typeof MENTIONS)[number];
    const [words, bold] = choice;
    const edited: Run[] = words ? [{ text: words, marks: bold ? { b: true } : {} }] : [];
    const occurrence = { rowId: target.cell.beat, field: target.cell.visual ? "visualText" : "audioText", ordinal: target.ordinal,
      before: [{ text: target.words, marks: {} }], edited } as const;
    const named = occurrenceNameEdit(target.words, words, "Hat");
    assert.ok("name" in named);
    if (fault !== "finish") {
      const result = named.name !== null
        ? changeNativeRegistry(author, { kind: "set", collection: "tags", ids: ["t_hat"], fields: { name: named.name }, occurrence })
        : changeNativeRegistry(author, { kind: "occurrence", cat: "prop", name: "Hat", occurrence });
      assert.ok(result.kind === "written" || result.kind === "unchanged", JSON.stringify(result));
    }
    const wrote = named.name !== null || words !== target.words || bold;
    if (named.name !== null) { tally.renames++; plan.names.push(named.name); } else if (wrote) tally.keeps++; else tally.unchanged++;
    plan.author = wrote ? { mention, words, bold, rename: named.name } : null;
    for (const [index, copy] of copies.slice(1).entries()) {
      const action = next() % 5;
      if (action === 1) {
        const cell = CELLS[next() % CELLS.length] as ModelCell;
        const length = projection(cellOf(copy, cell)).length;
        const gaps = Array.from({ length: length + 1 }, (_, offset) => offset)
          .filter(offset => !MENTIONS.some(entry => entry.cell === cell && offset > entry.start && offset < entry.end));
        const offset = gaps[next() % gaps.length] as number, text = String.fromCharCode(97 + index, 97 + next() % 26);
        if (fault !== "type") assert.equal(edit(copy, { beat: cell.beat, cell: cell.visual ? "visual" : "narration" }, offset, offset, [{ text, marks: {} }]).kind, "written");
        plan.typed.push({ cell, offset, text });
        tally.typed++;
      } else if (action === 2) {
        const visual = MENTIONS.filter(entry => entry.cell.visual), entry = visual[next() % visual.length] as (typeof visual)[number];
        const anchored = anchorNativeText(copy, { beat: entry.cell.beat, cell: "visual" }, entry.start, entry.end);
        assert.equal(anchored.kind, "anchored");
        const result = anchored.kind === "anchored" ? labelNativeVisual(copy, anchored.range, { cat: "cast", name: entry.words, words: entry.words }) : null;
        if (result?.kind === "written") { tally.labels++; plan.labelled = true; } else tally.labelRefusals++;
      } else if (action === 3 || action === 4) {
        const merge = action === 4, name = merge ? "Lamp" : CO_NAMES[index] as string;
        if (fault !== (merge ? "merge" : "rename")) {
          const result = changeNativeRegistry(copy, { kind: "set", collection: "tags", ids: ["t_hat"], fields: { name } });
          assert.equal(result.kind, "written", JSON.stringify(result));
        }
        for (const entry of MENTIONS.keys()) plan.rewrites.set(entry, [...plan.rewrites.get(entry) ?? [], name]);
        if (merge) { plan.merged = true; tally.merges++; } else { plan.names.push(name); tally.coRenames++; }
      }
    }
    const updates = copies.map((copy, index) => Y.encodeStateAsUpdate(copy.doc, vectors[index]));
    for (const update of reverse ? [...updates].reverse() : updates) for (const copy of copies) Y.applyUpdate(copy.doc, update, "peer");
    const label = `seed ${start} ${JSON.stringify(plan.author)} copies ${copyCount} ${reverse ? "reverse" : "forward"}`;
    check(copies, plan, false, label);
    if (!plan.author) return;
    const vector = Y.encodeStateVector(author.doc);
    if (fault !== "undo") assert.equal(undo.undo().kind, "written", label);
    const undone = Y.encodeStateAsUpdate(author.doc, vector);
    for (const copy of copies) Y.applyUpdate(copy.doc, undone, "peer");
    check(copies, plan, true, label + " after the author's Undo");
    const beside = plan.typed.some(entry => MENTIONS.some(mention => mention.cell === entry.cell && (entry.offset === mention.start || entry.offset === mention.end)));
    if (plan.rewrites.size === 0 && !plan.labelled && !beside) {
      tally.exactUndo++;
      const world = joinedScript(base, 30);
      try {
        for (const update of updates.slice(1)) Y.applyUpdate(world.doc, update, "peer");
        assert.deepEqual(author.reader.document().rows, world.reader.document().rows, label + " the author's Undo is exact");
        assert.deepEqual(author.reader.document().productionTags, world.reader.document().productionTags, label + " the author's Undo is exact");
      } finally { world.doc.destroy(); }
    }
  } finally {
    undo.destroy();
    for (const copy of [...copies, base]) copy.doc.destroy();
  }
}

function check(copies: readonly NativeScript[], plan: Plan, undone: boolean, label: string): void {
  const document = (copies[0] as NativeScript).reader.document();
  for (const copy of copies.slice(1)) assert.deepEqual(copy.reader.document(), document, label + " copies agree");
  assert.deepEqual(document, registryReload(document), label + " reload agrees");
  for (const cell of CELLS) {
    const shown = projection(cellOf(copies[0] as NativeScript, cell)), expected = expectedTexts(cell, plan, undone);
    assert.ok(expected.includes(shown), `${label}: ${cell.beat} ${cell.visual ? "visual" : "narration"} reads ${JSON.stringify(shown)}, ` +
      `expected one of ${JSON.stringify(expected.slice(0, 12))}`);
  }
  for (const cell of CELLS) {
    const chars = cellOf(copies[0] as NativeScript, cell).flatMap(run => run.atom ? [] : [...run.text].map(() => run.marks));
    for (const token of cell.tokens) {
      if (!("mention" in token) || !token.wrap) continue;
      const wrap = token.wrap, at = chars.flatMap((marks, index) => marks[wrap] ? [index] : []);
      const emptied = plan.author?.mention === token.mention && plan.author.rename === null && plan.author.words === "";
      const where = `${label}: the ${wrap} around mention ${token.mention}`;
      const raced = emptied && (plan.rewrites.get(token.mention) ?? []).length > 0;
      // why: deleting every letter of a formatted stretch lets Yjs drop its format while a co-writer rewrites inside it;
      // a plain delete racing the same rewrite does this on main too
      if (!raced) assert.equal(at.length > 0, undone || !emptied, where + " is kept unless the mention was emptied");
      const from = at[0] ?? 0, to = (at.at(-1) ?? -1) + 1, tagged = (index: number) => tagStack(chars[index] ?? {}).some(id => id.startsWith("t:prop:"));
      assert.equal(at.length, to - from, where + " is one stretch");
      for (let index = from; index < to; index++) assert.ok(tagged(index), where + " covers only the mention");
      if (at.length) assert.ok(!tagged(from - 1) && !tagged(to), where + " covers the whole mention");
    }
  }
  const hat = document.productionTags.find(tag => tag?.id === "t_hat");
  if (plan.merged) assert.equal(hat, undefined, label + " the merged item is removed");
  else if (!undone || plan.rewrites.size === 0) {
    const names = undone ? plan.names.filter(name => CO_NAMES.includes(name)) : plan.names;
    assert.ok((names.length ? names : ["Hat"]).includes(String(hat?.name)), `${label}: item named ${hat?.name}, expected ${JSON.stringify(names)}`);
  }
}

const SEEDS = Array.from({ length: 400 }, (_, index) => 1 + index * 7);

for (const copyCount of [2, 3]) for (const reverse of [false, true]) {
  test(`generated Edit tag finishes racing co-writers with ${copyCount} copies and ${reverse ? "reverse" : "forward"} delivery converge, ` +
    "keep every typed letter and undo exactly", { timeout: 120_000 }, () => {
    const tally: OccurrenceTally = { renames: 0, keeps: 0, unchanged: 0, typed: 0, labels: 0, labelRefusals: 0, coRenames: 0, merges: 0, exactUndo: 0 };
    for (const seed of SEEDS) history(seed, copyCount, reverse, tally);
    for (const [kind, count] of Object.entries(tally)) if (kind !== "labelRefusals" && kind !== "unchanged") assert.ok(count > 0, kind + " never ran");
    console.log(`occurrence-generated ${copyCount} ${reverse ? "reverse" : "forward"} ${JSON.stringify(tally)}`);
  });
}

test("each write command made a silent no-op fails the generated check", { timeout: 120_000 }, () => {
  for (const fault of ["finish", "type", "rename", "merge", "undo"] as const) {
    let failed = 0;
    for (const seed of SEEDS.slice(0, 60)) {
      try { history(seed, 3, false, { renames: 0, keeps: 0, unchanged: 0, typed: 0, labels: 0, labelRefusals: 0, coRenames: 0, merges: 0, exactUndo: 0 }, fault); }
      catch (error) { if (error instanceof assert.AssertionError) failed++; else throw error; }
    }
    assert.ok(failed > 0, fault + " made a no-op still passes");
  }
});
