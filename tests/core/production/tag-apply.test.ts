import { test } from "node:test";
import assert from "node:assert/strict";
import { deepFreeze } from "../../../src/core/document/freeze.ts";
import { normalizeTagName } from "../../../src/core/document/tags.ts";
import { bulkTagCell, tagFieldOccurrences } from "../../../src/core/production/tags.ts";
import type { MediaTagWriter } from "../../../src/core/production/tags.ts";
import type { TextSpan } from "../../../src/core/text/edits.ts";
import { toHtml } from "../../../src/core/text/html.ts";
import { normalizeCell, projection } from "../../../src/core/text/runs.ts";
import type { Marks, Run } from "../../../src/core/text/runs.ts";
import { T, mapDecoder, readersOver, tag } from "./cells.ts";

const cells = mapDecoder();
const readers = readersOver(cells);
const scripted = new Map<string, readonly Run[]>();
const tagReaders = { cellOf: readers.cellOf, scriptCellOf: (html: string) => deepFreeze(scripted.get(html) ?? readers.cellOf(html)) };

const NO_MEDIA: MediaTagWriter = function () { throw new Error("no cell here holds media"); };

function applied(cell: readonly Run[], span: TextSpan, cat: string, name: string) {
  const text = projection(normalizeCell(cell));
  const phrase = text.slice(span.from, span.to).trim();
  return tagFieldOccurrences(cells.html(cell), phrase, cat, name, false, span, tagReaders, NO_MEDIA);
}

function spanOf(cell: readonly Run[], words: string, nth = 0): TextSpan {
  const text = projection(normalizeCell(cell));
  let at = -1;
  for (let i = 0; i <= nth; i++) at = text.indexOf(words, at + 1);
  assert.notEqual(at, -1, words);
  return { from: at, to: at + words.length };
}

const PICTURE: Run = { atom: "image", ref: { sha256: "d".repeat(64) }, text: "", marks: {} };

test("applying a Prop to words that differ from its name writes the name and labels it", () => {
  const cell = [T("Maya picks up the cup.")];
  assert.deepEqual(applied(cell, spanOf(cell, "cup"), "prop", "blue mug"),
    { hits: 1, html: toHtml([T("Maya picks up the "), tag("prop", "blue mug"), T(".")]) });
  const she = [T("she walks in")];
  assert.deepEqual(applied(she, spanOf(she, "she"), "cast", "Maya Lopez"),
    { hits: 1, html: toHtml([tag("cast", "Maya Lopez"), T(" walks in")]) });
});

test("the free twins: Music/SFX and VFX keep the selected words", () => {
  const cell = [T("Maya picks up the cup.")];
  for (const cat of ["sound", "vfx"]) {
    assert.deepEqual(applied(cell, spanOf(cell, "cup"), cat, "blue mug"),
      { hits: 1, html: toHtml([T("Maya picks up the "), tag(cat, "blue mug", "cup"), T(".")]) }, cat);
  }
});

test("words that differ only in letter case or spacing are left as typed", () => {
  const cell = [T("a BLUE MUG and a Blue  mug")];
  assert.deepEqual(applied(cell, spanOf(cell, "BLUE MUG"), "prop", "blue mug"),
    { hits: 1, html: toHtml([T("a "), tag("prop", "blue mug", "BLUE MUG"), T(" and a Blue  mug")]) });
  assert.deepEqual(applied(cell, spanOf(cell, "Blue  mug"), "prop", "blue mug"),
    { hits: 1, html: toHtml([T("a BLUE MUG and a "), tag("prop", "blue mug", "Blue  mug")]) });
});

test("words the matcher folds to the name, final sigma included, are left as typed on apply, Tag all and reopen", () => {
  const cell = [T("on the ΟΔΟΣ and the οδος")];
  assert.deepEqual(applied(cell, spanOf(cell, "ΟΔΟΣ"), "location", "οδοσ"),
    { hits: 1, html: toHtml([T("on the "), tag("location", "οδοσ", "ΟΔΟΣ"), T(" and the οδος")]) });
  const both = toHtml([T("on the "), tag("location", "οδοσ", "ΟΔΟΣ"), T(" and the "), tag("location", "οδοσ", "οδος")]);
  assert.equal(bulkTagCell(cells.html(cell), "οδοσ", "location", "οδοσ", false, false, tagReaders, NO_MEDIA).html, both);
  assert.deepEqual(tagFieldOccurrences(cells.html(cell), "οδοσ", "location", "οδοσ", false, undefined, tagReaders, NO_MEDIA), { hits: 2, html: both });
});

test("a plural is different text and is rewritten whole", () => {
  const cell = [T("two mugs here")];
  assert.deepEqual(applied(cell, spanOf(cell, "mugs"), "prop", "blue mug"),
    { hits: 1, html: toHtml([T("two "), tag("prop", "blue mug"), T(" here")]) });
  assert.deepEqual(applied(cell, spanOf(cell, "mugs"), "sound", "blue mug"),
    { hits: 1, html: toHtml([T("two "), tag("sound", "blue mug", "mugs"), T(" here")]) });
});

test("only the selected occurrence is rewritten; text outside it is untouched", () => {
  const cell = [T("cup, "), T("cup", { i: true }), T(" and cup")];
  assert.deepEqual(applied(cell, spanOf(cell, "cup", 1), "gear", "Tripod"),
    { hits: 1, html: toHtml([T("cup, "), tag("gear", "Tripod", "Tripod", { i: true }), T(" and cup")]) });
});

test("the new words take the formatting of the first selected letter", () => {
  const cell = [T("the "), T("c", { b: true }), T("u", { i: true }), T("p"), T(" now")];
  assert.deepEqual(applied(cell, { from: 4, to: 7 }, "prop", "kettle"),
    { hits: 1, html: toHtml([T("the "), tag("prop", "kettle", "kettle", { b: true }), T(" now")]) });
});

test("a comment covering the mention, or the mention and its neighbours, still covers the new words", () => {
  const exact = [T("the "), T("cup", { cmt: ["c1"] }), T(" now")];
  assert.deepEqual(applied(exact, spanOf(exact, "cup"), "prop", "kettle"),
    { hits: 1, html: toHtml([T("the "), tag("prop", "kettle", "kettle", { cmt: ["c1"] }), T(" now")]) });
  const wide = [T("the cup now", { cmt: ["c1"] })];
  assert.deepEqual(applied(wide, spanOf(wide, "cup"), "prop", "kettle"),
    { hits: 1, html: toHtml([T("the ", { cmt: ["c1"] }), tag("prop", "kettle", "kettle", { cmt: ["c1"] }), T(" now", { cmt: ["c1"] })]) });
});

test("words inside a link or across a comment edge are not labelled, as before, so nothing is rewritten", () => {
  const linked = [T("the "), T("cup", { href: "https://e.x/" }), T(" now")];
  const html = cells.html(linked);
  assert.deepEqual(applied(linked, spanOf(linked, "cup"), "prop", "kettle"), { hits: 0, html });
  const edge = [T("the c"), T("up now", { cmt: ["c1"] })];
  assert.deepEqual(applied(edge, spanOf(edge, "cup"), "prop", "kettle"), { hits: 0, html: cells.html(edge) });
});

test("names with pattern characters, emoji and combining marks are written exactly", () => {
  const coffee = String.fromCodePoint(0x2615), grin = String.fromCodePoint(0x1f600);
  const acute = String.fromCharCode(0x301), precomposed = "caf" + String.fromCharCode(0xe9);
  for (const name of ["mug (red) [x]*+?", "$1 \\d mug", coffee + " mug", "mug " + grin, precomposed]) {
    const cell = [T("the cup now")];
    assert.deepEqual(applied(cell, spanOf(cell, "cup"), "prop", name),
      { hits: 1, html: toHtml([T("the "), tag("prop", name), T(" now")]) }, name);
  }
  const emoji = [T("a " + grin + " here")];
  assert.deepEqual(applied(emoji, spanOf(emoji, grin), "prop", "smiley"),
    { hits: 1, html: toHtml([T("a "), tag("prop", "smiley"), T(" here")]) });
  const decomposed = [T("the cafe" + acute + " now")];
  assert.deepEqual(applied(decomposed, spanOf(decomposed, "cafe" + acute), "location", precomposed),
    { hits: 1, html: toHtml([T("the "), tag("location", precomposed), T(" now")]) }, "a different encoding of the same letters is different text");
  const shouted = [T("the CAFE" + acute + " now")];
  assert.deepEqual(applied(shouted, spanOf(shouted, "CAFE" + acute), "location", "cafe" + acute),
    { hits: 1, html: toHtml([T("the "), tag("location", "cafe" + acute, "CAFE" + acute), T(" now")]) });
});

test("spaces selected around the words stay outside the mention", () => {
  const cell = [T("pour  the cup  now")];
  assert.deepEqual(applied(cell, { from: 9, to: 15 }, "prop", "kettle"),
    { hits: 1, html: toHtml([T("pour  the "), tag("prop", "kettle"), T("  now")]) });
});

test("a selection equal to the whole cell becomes the name", () => {
  const cell = [T("cup")];
  assert.deepEqual(applied(cell, { from: 0, to: 3 }, "prop", "blue mug"), { hits: 1, html: toHtml([tag("prop", "blue mug")]) });
});

test("an 80-character name is written in full; a longer one is cut to 80 as the label is", () => {
  const eighty = "m".repeat(79) + "g", long = eighty + "xyz";
  const cell = [T("a cup")];
  assert.deepEqual(applied(cell, spanOf(cell, "cup"), "prop", eighty), { hits: 1, html: toHtml([T("a "), tag("prop", eighty)]) });
  assert.deepEqual(applied(cell, spanOf(cell, "cup"), "prop", long), { hits: 1, html: toHtml([T("a "), tag("prop", eighty)]) });
});

test("labelling every mention rewrites each one that differs, and leaves a case-only one", () => {
  const cell = [T("cup, "), T("Cup", { b: true }), T(" and CUP")];
  const html = cells.html(cell);
  assert.deepEqual(tagFieldOccurrences(html, "cup", "prop", "blue mug", false, undefined, tagReaders, NO_MEDIA), {
    hits: 3, html: toHtml([tag("prop", "blue mug"), T(", "), tag("prop", "blue mug", "blue mug", { b: true }), T(" and "), tag("prop", "blue mug")])
  });
  assert.deepEqual(tagFieldOccurrences(html, "cup", "prop", "CUP", false, undefined, tagReaders, NO_MEDIA), {
    hits: 3, html: toHtml([tag("prop", "CUP", "cup"), T(", "), tag("prop", "CUP", "Cup", { b: true }), T(" and "), tag("prop", "CUP", "CUP")])
  });
  assert.deepEqual(tagFieldOccurrences(html, "cup", "sound", "blue mug", false, undefined, tagReaders, NO_MEDIA), {
    hits: 3, html: toHtml([tag("sound", "blue mug", "cup"), T(", "), tag("sound", "blue mug", "Cup", { b: true }), T(" and "), tag("sound", "blue mug", "CUP")])
  });
});

test("Find's Tag all names the item after the search words, so every match keeps its words", () => {
  const cell = [T("a drone, a Drone, a DRONE")];
  const html = cells.html(cell);
  assert.deepEqual(bulkTagCell(html, "drone", "gear", "drone", false, false, tagReaders, NO_MEDIA), {
    hits: 3, inTags: 0, skipped: 0,
    html: toHtml([T("a "), tag("gear", "drone"), T(", a "), tag("gear", "drone", "Drone"), T(", a "), tag("gear", "drone", "DRONE")])
  });
});

test("a cell holding a picture is rewritten around the picture, which stays", () => {
  const text = [T("cup  and cup")];
  const media = cells.put(toHtml(text) + "<!-- picture -->", text);
  scripted.set(media, normalizeCell([T("cup "), PICTURE, T(" and cup")]));
  const result = tagFieldOccurrences(media, "cup", "prop", "kettle", false, { from: 10, to: 13 }, tagReaders, NO_MEDIA);
  assert.deepEqual(result, { hits: 1, html: toHtml([T("cup "), PICTURE, T(" and "), tag("prop", "kettle")]) });
  const free: unknown[] = [];
  const writer: MediaTagWriter = function (_html, _cell, found) { free.push(found); return "wrapped"; };
  assert.deepEqual(tagFieldOccurrences(media, "cup", "sound", "kettle", false, { from: 10, to: 13 }, tagReaders, writer), { hits: 1, html: "wrapped" });
  assert.deepEqual(free, [[{ from: 9, to: 12 }]]);
});

test("words that run across a picture are not rewritten: the cell is left as it was", () => {
  const text = [T("blue mug")];
  const media = cells.put(toHtml(text) + "<!-- split -->", text);
  scripted.set(media, normalizeCell([T("blue "), PICTURE, T("mug")]));
  assert.deepEqual(tagFieldOccurrences(media, "blue mug", "prop", "kettle", false, undefined, tagReaders, NO_MEDIA), { hits: 0, html: media });
});

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

const WORDS = ["cup", "Cup", "mug", "blue mug", "BLUE MUG", "Maya", "pier", "the", "and"];
const NAMES = [["prop", "blue mug"], ["prop", "Cup"], ["cast", "Maya Lopez"], ["location", "Pier"], ["gear", "drone"], ["sound", "rain"], ["vfx", "glow"]] as const;
const LOOKS: readonly Marks[] = [{}, {}, { b: true }, { i: true }, { cmt: ["c1"] }];

test("generated: one selected mention is labelled; ruled words read the name up to case; everything else is byte-identical", () => {
  const seen = { rewritten: 0, caseOnly: 0, free: 0 };
  for (let seed = 1; seed <= 300; seed++) {
    const r = rng(seed * 104729);
    const pick = <V>(list: readonly V[]) => list[Math.floor(r() * list.length)] as V;
    const cell: Run[] = [];
    const count = 2 + Math.floor(r() * 6);
    for (let i = 0; i < count; i++) {
      if (i) cell.push(T(pick([" ", ", ", "  "])));
      cell.push(T(pick(WORDS), pick(LOOKS)));
    }
    const runs = normalizeCell(cell);
    const text = projection(runs);
    const words = text.split(/[ ,]+/).filter(Boolean);
    const target = pick(words);
    const span = spanOf(runs, target, Math.floor(r() * (text.split(target).length - 1)));
    const [cat, name] = pick(NAMES);
    const html = cells.html(runs);
    const out = tagFieldOccurrences(html, target, cat, name, false, span, tagReaders, NO_MEDIA);
    const where = JSON.stringify({ seed, text, span, cat, name });
    if (!out.hits) {
      assert.equal(out.html, html, where);
      continue;
    }
    const result = (out.html as string).replace(/<[^>]*>/g, "");
    assert.equal(((out.html as string).match(/class="tag-anchor"/g) || []).length, 1, where);
    const caseOnly = normalizeTagName(text.slice(span.from, span.to)) === normalizeTagName(name);
    const ruled = cat !== "sound" && cat !== "vfx";
    const written = ruled && !caseOnly ? name : text.slice(span.from, span.to);
    assert.equal(result, text.slice(0, span.from) + written + text.slice(span.to), where);
    if (!ruled) seen.free++;
    else if (caseOnly) seen.caseOnly++;
    else seen.rewritten++;
  }
  for (const [what, n] of Object.entries(seen)) assert.ok(n > 0, "the seeds exercise " + what + ": " + JSON.stringify(seen));
});
