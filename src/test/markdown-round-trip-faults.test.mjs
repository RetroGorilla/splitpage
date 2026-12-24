import "./_dom.mjs";
import "fake-indexeddb/auto";
import "./_preferences-started.mjs";
import "./_export-kit-started.mjs";
import "./_export-services-started.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import markdownit from "markdown-it";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { sanitizeHtml } from "../bootstrap/richtext.ts";
import { exportAssetsNow } from "../adapters/formats/export-assets.ts";
import { toMarkdownDoc, toMarkdownTableDoc } from "../adapters/formats/export-text.ts";
import { detectTwoColumnFormat, parseImportRows } from "../adapters/formats/import-text.ts";
import { normalizeImportedRows } from "../adapters/formats/import-rows.ts";
import { signStackedMarkdown } from "../adapters/formats/stacked-markdown.ts";

const documentOf = (cells, comments = []) => exportDocumentOf(migrateRows({ schema: 5, title: "T", docId: "d" + "7".repeat(32),
  rows: cells.map(([visualText, audioText], i) => ({ id: "r" + i, status: "todo", visualText, audioText })), comments, wordsPerMinute: 150 }));
const exports = {
  stacked: (doc) => toMarkdownDoc(doc, { assets: exportAssetsNow(doc) }),
  table: (doc) => toMarkdownTableDoc(doc, { export: true, assets: exportAssetsNow(doc) })
};
const imported = (md) => normalizeImportedRows(parseImportRows(md, detectTwoColumnFormat(md) ? "twocolumn" : "paragraph"), sanitizeHtml)
  .map(r => [r.visualText, r.audioText]);
const reader = markdownit({ html: true });
const shown = (md) => {
  const page = new window.DOMParser().parseFromString(reader.render(md), "text/html");
  page.querySelectorAll("br").forEach(br => br.replaceWith("\n"));
  return page.body;
};
const escaped = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function roundTrips(cells, comments) {
  for (const [name, write] of Object.entries(exports)) {
    assert.deepEqual(imported(write(documentOf(cells, comments))), cells.map(c => c.map(x => x.replace(/<span class="cmt-anchor"[^>]*>(.*?)<\/span>/g, "$1"))), name);
  }
}

const TYPED = ["- dash", "-", "+ plus", "1. one", "7) seven", "> quote", "---", "x", "---", "x", "===", "```", "`code` here",
  "| a | b |", "|---|---|", "x", "--|--", "[a]: b", "&lt; &amp; &#32;", "&#9;x", "* star", "~~~", "# hash", "\\- kept", "___"];

test("a Markdown viewer shows the typed characters, and they import back", () => {
  const lines = TYPED.map(escaped);
  const cells = [["a", lines.join("<br>")], ["b", lines.join("<br><br>")], [lines.join("<br>"), "c"], ["d", "top<br><br>    four<br><br>\tdeep<br>    on"]];
  roundTrips(cells);
  const stacked = exports.stacked(documentOf(cells));
  const body = shown(stacked);
  assert.equal(body.querySelectorAll("h3").length, cells.length, "no beat is swallowed");
  assert.equal(body.querySelectorAll("ul, ol, blockquote, pre, code, table").length, 0);
  assert.equal(body.querySelectorAll("h1").length, 1, "no line became a heading");
  const words = body.textContent.replace(/\s+/g, " ");
  for (const line of TYPED) assert.ok(words.includes(line), line);
});

test('"!" before a link is not read as a picture', () => {
  const cells = [['go!<a href="https://example.com/x" target="_blank" rel="noopener">here</a>', ""]];
  roundTrips(cells);
  for (const write of Object.values(exports)) assert.equal(shown(write(documentOf(cells))).querySelector("img"), null);
  const links = [['<a href="https://example.com/x" target="_blank" rel="noopener">go!</a><a href="https://example.com/y" target="_blank" rel="noopener">on</a>', ""]];
  for (const write of Object.values(exports)) assert.match(write(documentOf(links)), /\[go!\]\(/);
});

test("blank lines in a cell come back as many as there were", () => {
  roundTrips([["a<br><br><br>b", "c<br><br><br><br>d"], ["e<br><br>f", "g"]]);
});

test("sound cues come back upright, also from a file that writes them in italic", () => {
  const cue = '<span class="audio-cue">SFX: boom</span>';
  roundTrips([["", cue], ["", "MUSIC: none"].map(x => x.replace("MUSIC: none", '<span class="audio-cue">MUSIC: low</span><br>hi <em>you</em>'))]);
  assert.match(exports.stacked(documentOf([["", cue]])), /^\*SFX: boom\*$/m);
  const lines = ["# T", "", "_1 beat · 0:01 running time · 0 of 1 filmed · November 30, 2026_", "", "### Beat A.1 · 00:00", "", "**To do** · Read 0:00", "", "*SFX: boom*", "", "---", ""];
  const older = signStackedMarkdown(lines, 2);
  assert.deepEqual(imported(older), [["", cue]]);
  const trailing = [["", '<span class="audio-cue">SFX: boom </span><br>hi']];
  assert.deepEqual(imported(exports.stacked(documentOf(trailing))), trailing);
});

test("a comment number beside formatting leaves no markup in the words", () => {
  const anchor = (inner) => '<span class="cmt-anchor" data-cmt="c1">' + inner + "</span>";
  const comments = [{ id: "c1", rowId: "r0", field: "visualText", author: "A", quotedText: "w", body: "note", createdAt: "2026-10-01T09:00:00.000Z", replies: [] }];
  for (const visual of [anchor("word*") + "<br>next", anchor("word") + "<s>]gone</s>", anchor("<strong><em><s>a</s></em></strong>") + "b"]) {
    const md = exports.stacked(documentOf([[visual, ""]], comments));
    assert.equal(imported(md)[0][0], visual.replace(/<span class="cmt-anchor"[^>]*>(.*?)<\/span>/g, "$1"));
  }
});

test("an edited export does not show the writer's escapes", () => {
  const link = 'Watch this!<a href="https://example.com/x" target="_blank" rel="noopener">here</a>';
  const cells = [["a", "- x<br>1. y<br>&gt; q<br>---<br>Say `npm test` &amp;amp; go!<br>" + link]];
  for (const [name, write] of Object.entries(exports)) {
    const md = write(documentOf(cells)).replace("go!", "go on!");
    assert.equal(imported(md)[0][1], cells[0][1].replace("go!", "go on!"), name);
  }
});

test('an edited export shows no backslash after a formatted "!" before a link', () => {
  const link = '<a href="https://example.com/x" target="_blank" rel="noopener">here</a>';
  const cells = [["a", "go!"], ...["strong", "em", "s", "u"].map(tag => ["b", "<" + tag + ">Watch!</" + tag + ">" + link])];
  for (const [name, write] of Object.entries(exports)) {
    const md = write(documentOf(cells)).replace("go!", "go on!");
    assert.deepEqual(imported(md), [["a", "go on!"], ...cells.slice(1)], name);
  }
});

test("an edited export keeps a Visual cell's blank lines", () => {
  const md = exports.stacked(documentOf([["a<br><br><br>go!", "x"]])).replace("go!", "go on!");
  assert.equal(imported(md)[0][0], "a<br><br><br>go on!");
});

test("table-like and link-like lines export without stalling", () => {
  const write = (line) => {
    const doc = documentOf([["", "Scene | Lens<br>" + line]]), started = performance.now();
    exports.stacked(doc);
    return performance.now() - started;
  };
  for (const line of ["[<br><br>".repeat(8000), "| - |" + "      |".repeat(200) + " wide |", "| -" + " ".repeat(40000) + "x"]) assert.ok(write(line) < 500, line.slice(0, 20));
});

test('a link whose words hold "]:" stays a link', () => {
  const link = '<a href="https://example.com/x" target="_blank" rel="noopener">Trailer [4K]: intro</a>';
  const cells = [["a", link], [link + "<br><br>" + link, "b"]];
  roundTrips(cells);
  assert.equal(shown(exports.stacked(documentOf(cells))).querySelectorAll("a").length, 3);
});

test('typed "[" and "]:" on two lines are not read as a link definition', () => {
  const cells = [["a", "[one<br>two]:"], ["b", "x<br><br>[one<br>]:two"]];
  roundTrips(cells);
  const words = shown(exports.stacked(documentOf(cells))).textContent.replace(/\s+/g, " ");
  for (const typed of ["[one two]:", "[one ]:two"]) assert.ok(words.includes(typed), typed);
});

test('"&#32;" and "&#9;" in an older export are words, not an indent', () => {
  const lines = ["# T", "", "_1 beat · 0:01 running time · 0 of 1 filmed · November 30, 2026_", "", "### Beat A.1 · 00:00", "", "**To do** · Read 0:00", "", "&#32;a  ", "&#9;b", "", "---", ""];
  assert.deepEqual(imported(signStackedMarkdown(lines, 2)), [["", "&amp;#32;a<br>&amp;#9;b"]]);
});

test("a rule under a blank line in the Visual is no heading", () => {
  const cells = ["--", "==", "|---|"].map(rule => ["Title<br><br>" + rule, "x"]);
  roundTrips(cells);
  const body = shown(exports.stacked(documentOf(cells)));
  assert.equal(body.querySelectorAll("h2").length, 1, "only the section heading");
  assert.equal(body.querySelectorAll("table").length, 0);
});
