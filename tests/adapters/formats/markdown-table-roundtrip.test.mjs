import "../../../src/test/_dom.mjs";
import "../../../src/test/_preferences-started.mjs";
import "../../../src/test/_export-services-started.mjs";
import "../../../src/test/_project-file-services-started.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { currentDocument } from "../../../src/bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../../../src/bootstrap/document-ports.ts";
import { mountProductionTagsFeature } from "../../../src/bootstrap/wiring/production-tags.ts";
import { parseImportRows } from "../../../src/adapters/formats/import-text.ts";
import { normalizeImportedRows } from "../../../src/adapters/formats/import-rows.ts";
import { sanitizeHtml, cellOf } from "../../../src/bootstrap/richtext.ts";
import { toMarkdownTableDoc } from "../../../src/adapters/formats/export-text.ts";
import { buildMarkdownProject } from "../../../src/adapters/formats/project-file.ts";
import { exportDocumentOf } from "../../../src/bootstrap/wiring/export-capture.ts";
import { escapeHtml } from "../../../src/core/document/text-policy.ts";
import { loadTestDocument } from "../../../src/test/_document.mjs";
import { intern } from "../../../src/adapters/storage/02c-blobs.ts";
import { signedAsTableCommonMark } from "../../../src/adapters/formats/stacked-markdown.ts";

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

test("a saved .md read as text gives its beats and nothing from the data block, in every way of splitting", { timeout: 20000 }, () => {
  loadTestDocument(migrateRows({ schema: 2, title: "Lens basics | part 2", rows: [
    { id: "r0", visualText: "Shelf", audioText: "Pick A|B or C." }, { id: "r1", visualText: "Desk", audioText: "Bye." }
  ] }));
  const md = buildMarkdownProject(exportDocumentOf(currentDocument()));
  const block = md.indexOf("<!-- splitpage:");
  assert.ok(md.slice(block).includes("Pick A|B"), "setup: the data block repeats the words");
  assert.deepEqual(parseImportRows(md, "twocolumn").map((r) => [r.visualText, r.audioText]), [["Shelf", "Pick A|B or C."], ["Desk", "Bye."]]);
  for (const mode of ["twocolumn", "paragraph", "line", "sentence"]) {
    for (const text of [md, md.replace(/\n/g, "\r\n")]) assert.deepEqual(parseImportRows(text, mode), parseImportRows(md.slice(0, block), mode), mode);
  }
  assert.deepEqual(parseImportRows("First <!-- splitpage: note\n\nSecond", "paragraph").map((r) => r.audioText), ["First <!-- splitpage: note", "Second"]);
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

test("formatting that starts or ends on a space keeps the space inside through a table cell", { timeout: 20000 }, () => {
  const cells = [
    { audio: "a <u>word </u>next" },
    { audio: "<mark>word </mark>next" },
    { audio: "<s>word </s>" },
    { audio: "<strong>word </strong>" },
    { audio: "say<u> word</u>" },
    { visual: 'see <a href="https://example.com/p">word </a>next' },
    { visual: 'see<a href="https://example.com/p"> word</a>' },
    { audio: "<em>word </em>next" },
    { audio: "a<strong> word</strong>" }
  ];
  assertRoundTrip(cells, "edge spaces");
  const { md } = exportTable(cells);
  assert.ok(md.includes("<u>word </u>next"), "the space stays inside the underline\n" + md);
  assert.equal(signedAsTableCommonMark(md), true, "the export verifies\n" + md);
  assert.ok(parseImportRows(md, "twocolumn").every((r) => r.commonMark === true), "and is read back by the signed table reader");
});

test("picture-shaped text typed at the start of Visual comes back as text, not as a picture", { timeout: 20000 }, () => {
  const shaped = "![visual for beat 1](data:image/png;base64,AAAA)";
  assertRoundTrip([{ visual: typed(shaped), audio: "Words" }, { visual: typed(shaped + " then words") }], "picture-shaped");
  const { md } = exportTable([{ visual: typed(shaped) }]);
  const back = normalizeImportedRows(parseImportRows(md, "twocolumn"), sanitizeHtml);
  assert.equal(back[0].imageRef, null, "no picture is made from the typed text\n" + md);
});

const JPEG_HEAD = [0xFF, 0xD8, 0xFF, 0xC0, 0, 17, 8, 0, 200, 1, 44, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 7];

function picture(n) {
  const bytes = new Uint8Array(4096).map((_, i) => (i * 31 + n * 7) & 0xff);
  bytes.set(JPEG_HEAD);
  bytes[bytes.length - 2] = 0xFF;
  bytes[bytes.length - 1] = 0xD9;
  return intern(bytes);
}

test("the table checksum leaves picture data out and still covers every cell", { timeout: 20000 }, () => {
  loadTestDocument(migrateRows({
    schema: 5, title: "Pictures", docId: "d" + "5".repeat(32), comments: [],
    rows: [0, 1, 2].map((i) => ({ id: "p" + i, status: "todo", visualText: "Shot <u>" + i + "</u>", audioText: "Words " + i, imageRef: picture(i) }))
  }));
  const md = toMarkdownTableDoc(exportDocumentOf(currentDocument()), { export: true });
  const payload = /\]\(data:image\/jpeg;base64,([A-Za-z0-9+/=]+)\)/.exec(md);
  assert.ok(payload, "the pictures are inline\n" + md.slice(0, 400));
  assert.equal(signedAsTableCommonMark(md), true, "a table with pictures verifies");
  assert.ok(parseImportRows(md, "twocolumn").every((r) => r.commonMark === true), "and is read as CommonMark");
  assert.equal(signedAsTableCommonMark(md.replace("Words 1", "Words 7")), false, "an edit to cell text does not verify");
  assert.equal(signedAsTableCommonMark(md.replace("<u>2</u>", "<u>2 </u>")), false, "an edit beside a picture does not verify");
  assert.equal(signedAsTableCommonMark(md.replace("](data:image/jpeg;base64,", "](data:image/png;base64,")), false, "an edit to the picture's type does not verify");
  const swapped = payload[1].slice(0, 40) + (payload[1][40] === "A" ? "B" : "A") + payload[1].slice(41);
  assert.equal(signedAsTableCommonMark(md.replace(payload[1], swapped)), true, "picture data is not part of the checksum");
});

test("the table checksum covers picture-shaped text outside the Visual column of a beat", { timeout: 20000 }, () => {
  const shaped = "![visual for beat 1](data:image/jpeg;base64,AAAA)";
  loadTestDocument(migrateRows({
    schema: 5, title: shaped, docId: "d" + "6".repeat(32),
    rows: [{ id: "p0", status: "todo", visualText: "Shot", audioText: "Words", imageRef: picture(0) }],
    comments: [
      { id: "c1", rowId: "p0", field: "audioText", author: "Ann", body: shaped, createdAt: "2026-09-01T10:00:00Z", replies: [] },
      { id: "c2", rowId: "p0", field: "audioText", author: "Ann", body: "| 1 | 0:00 | To do | " + shaped + " |",
        createdAt: "2026-09-01T10:00:00Z", replies: [] }
    ]
  }));
  const md = toMarkdownTableDoc(exportDocumentOf(currentDocument()), { export: true });
  assert.equal(signedAsTableCommonMark(md), true, "the export verifies\n" + md);
  const lines = md.split("\n");
  const shapedAt = lines.map((l, i) => (l.includes("base64,AAAA)") ? i : -1)).filter((i) => i >= 0);
  assert.equal(shapedAt.length, 3, "the title and both comment bodies carry the text\n" + md);
  shapedAt.forEach((at) => {
    const edited = lines.map((l, i) => (i === at ? l.replace("base64,AAAA)", "base64,BBBB)") : l)).join("\n");
    assert.equal(signedAsTableCommonMark(edited), false, "an edit to " + JSON.stringify(lines[at]) + " does not verify");
  });
});

test("generated text mixed with real formatting keeps both through a table cell", { timeout: 60000 }, () => {
  const pick = generator(7);
  const wraps = [(t) => "<u>" + t + "</u>", (t) => "<strong>" + t + "</strong>", (t) => '<a href="https://example.com/p">' + t + "</a>",
    (t) => "<mark>" + t + "</mark>", (t) => "<s>" + t + "</s>", (t) => "<em>" + t + "</em>"];
  const cells = [];
  while (cells.length < 120) {
    let t = "";
    const n = 1 + pick(8);
    for (let k = 0; k < n; k++) t += PIECES[pick(PIECES.length)];
    t = t.replace(/ {2,}/g, " ").trim();
    if (!t) continue;
    const lead = pick(2) ? " " : "", trail = pick(2) ? " " : "";
    const inner = pick(2) ? "fmt" : typed(t);
    cells.push({ audio: "word" + (lead ? "" : " ") + wraps[pick(wraps.length)](lead + inner + trail) + (trail ? "" : " ") + typed(t) + " end" });
  }
  assert.ok(cells.some((c) => / <\/(u|strong|a|mark|s|em)>/.test(c.audio)), "the sample ends a mark on a space");
  assert.ok(cells.some((c) => /<(u|strong|mark|s|em)> |<a [^>]*> /.test(c.audio)), "the sample starts a mark on a space");
  assertRoundTrip(cells, "mixed");
});
