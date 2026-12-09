import "../../../src/test/_dom.mjs";
import "../../../src/test/_preferences-started.mjs";
import "../../../src/test/_export-services-started.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { currentDocument } from "../../../src/bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../../../src/bootstrap/document-ports.ts";
import { mountProductionTagsFeature } from "../../../src/bootstrap/wiring/production-tags.ts";
import { parseImportRows } from "../../../src/adapters/formats/import-text.ts";
import { normalizeImportedRows } from "../../../src/adapters/formats/import-rows.ts";
import { sanitizeHtml, cellOf } from "../../../src/bootstrap/richtext.ts";
import { toMarkdownTableDoc } from "../../../src/adapters/formats/export-text.ts";
import { exportDocumentOf } from "../../../src/bootstrap/wiring/export-capture.ts";
import { escapeHtml } from "../../../src/core/document/text-policy.ts";
import { loadTestDocument } from "../../../src/test/_document.mjs";

mountProductionTagsFeature();

function exportTable(cells) {
  loadTestDocument(migrateRows({
    schema: 2, title: "Round trip",
    rows: cells.map((c, i) => ({ id: "r" + i, status: "todo", visualText: c.visual ?? "", audioText: c.audio ?? "" }))
  }));
  return { md: toMarkdownTableDoc(exportDocumentOf(currentDocument()), { export: true }), rows: currentDocument().rows };
}

function runs(html) {
  return cellOf(html).map((r) => [r.text, { ...r.marks }]);
}

function assertRoundTrip(cells, label) {
  const { md, rows } = exportTable(cells);
  const back = normalizeImportedRows(parseImportRows(md, "twocolumn"), sanitizeHtml);
  assert.equal(back.length, rows.length, label + ": rows\n" + md);
  rows.forEach((row, i) => {
    for (const field of ["visualText", "audioText"]) {
      assert.deepEqual(runs(back[i][field]), runs(row[field]), label + ": " + field + " of " + JSON.stringify(cells[i]) + "\n" + md.split("\n").filter((l) => l.startsWith("| " + (i + 1) + " ") || l.startsWith("| 0" + (i + 1) + " ")).join("\n"));
    }
  });
}

const typed = (text) => escapeHtml(text);

test("typed angle-bracket tags in a two-column Markdown export come back as the same text", { timeout: 20000 }, () => {
  assertRoundTrip([
    { audio: typed("typed <u>x</u> here") },
    { visual: typed("a <mark>hl</mark> and <strong>b</strong>"), audio: typed("<em>i</em> <s>s</s>") }
  ], "tags");
});

test("ampersands, angle brackets, pipes, backslashes, backticks and a typed <br> survive a table cell", { timeout: 20000 }, () => {
  const texts = ["Tom & Jerry &amp; co", "a > b and a < b", "left | right", "a\\b and c\\", "a\\|b", "`code` and ``x``",
    "one <br> two", "line<br/>end", "**not bold** and *not italic*", "~~not struck~~", "[not](a link)", "#not a heading",
    "_under_ score", "((not a direction))"];
  assertRoundTrip(texts.map((t) => ({ visual: typed(t), audio: typed(t) })), "specials");
});

test("real formatting still comes back formatted beside escaped text", { timeout: 20000 }, () => {
  assertRoundTrip([
    { audio: "<u>under</u> and " + typed("<u>typed</u>") },
    { audio: "<strong>bold</strong> " + typed("**typed**") },
    { visual: '<a href="https://example.com/a">a link</a> ' + typed("[typed](https://example.com)") },
    { audio: "first<br>second " + typed("<br>") + " third" }
  ], "controls");
  const { md } = exportTable([{ audio: "<u>under</u>" }]);
  const back = normalizeImportedRows(parseImportRows(md, "twocolumn"), sanitizeHtml);
  assert.ok(cellOf(back[0].audioText).some((r) => r.marks.u), "a real underline is still an underline");
});

function generator(seed) {
  let s = seed >>> 0;
  return function next(n) {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296 * n) | 0;
  };
}

const PIECES = ["<", ">", "&", "|", "\\", "`", "*", "_", "~", "[", "]", "(", ")", "#", "!", "-", "+", ".", ":", "a", "b", "x", " ",
  "<br>", "<u>", "</u>", "<strong>", "**", "&amp;", "\\|", "](", "((", "))"];

test("generated typed text over Markdown-special characters round-trips through a table cell", { timeout: 60000 }, () => {
  const pick = generator(20261208);
  const texts = [];
  while (texts.length < 300) {
    let t = "";
    const n = 1 + pick(10);
    for (let k = 0; k < n; k++) t += PIECES[pick(PIECES.length)];
    t = t.replace(/ {2,}/g, " ").trim();
    if (t) texts.push(t);
  }
  for (const piece of ["<u>", "<br>", "\\|", "**", "&amp;", "`", "](", "(("]) assert.ok(texts.some((t) => t.includes(piece)), "the sample holds " + piece);
  assertRoundTrip(texts.map((t, i) => (i % 2 ? { audio: typed(t) } : { visual: typed(t), audio: typed(t) })), "generated");
});

test("generated text mixed with real formatting keeps both through a table cell", { timeout: 60000 }, () => {
  const pick = generator(7);
  const wraps = [(t) => "<u>" + t + "</u>", (t) => "<strong>" + t + "</strong>", (t) => '<a href="https://example.com/p">' + t + "</a>"];
  const cells = [];
  while (cells.length < 120) {
    let t = "";
    const n = 1 + pick(8);
    for (let k = 0; k < n; k++) t += PIECES[pick(PIECES.length)];
    t = t.replace(/ {2,}/g, " ").trim();
    if (!t) continue;
    cells.push({ audio: "word " + wraps[pick(wraps.length)]("fmt") + " " + typed(t) + " end" });
  }
  assertRoundTrip(cells, "mixed");
});
