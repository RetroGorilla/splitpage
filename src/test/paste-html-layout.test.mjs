import "./_dom.mjs";
import "./_copy-paste-mounted.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { cellFromClipboard } from "../features/clipboard/cell-clipboard.ts";
import { projection } from "../core/text/runs.ts";

const HEADINGS = '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1">' +
  '<h1 dir="ltr"><span>Cold open</span></h1><p dir="ltr"><span>We start here.</span></p></b>';
const LIST = "<ul><li>Buy milk</li><li>Film intro</li></ul>";
const TABLE = "<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>C</td><td>D</td></tr></tbody></table>";

test("pasted headings and paragraphs occupy separate lines", { timeout: 5000 }, () => {
  assert.deepEqual(projection(cellFromClipboard(HEADINGS, "Cold open\nWe start here.").cell).split("\n").slice(0, 2),
    ["Cold open", "We start here."]);
  assert.equal(projection(cellFromClipboard("Intro<h2>Cold open</h2>", "").cell), "Intro\nCold open");
});

test("pasted list items occupy separate lines", { timeout: 5000 }, () => {
  assert.equal(projection(cellFromClipboard(LIST, "Buy milk\nFilm intro").cell), "Buy milk\nFilm intro");
  const docsList = '<ol><li dir="ltr"><p dir="ltr"><span>One</span></p></li>' +
    '<li dir="ltr"><p dir="ltr"><span>Two</span></p></li></ol>';
  assert.equal(projection(cellFromClipboard(docsList, "One\nTwo").cell), "One\nTwo");
  const nested = "<ul><li>Buy milk<ul><li>Get oat milk</li></ul></li><li>Film intro</li></ul>";
  assert.equal(projection(cellFromClipboard(nested, "").cell), "Buy milk\nGet oat milk\nFilm intro");
  assert.equal(projection(cellFromClipboard("one<br><ul></ul>", "").cell), "one\n");
});

test("pasted table cells are tab-separated and rows occupy separate lines", { timeout: 5000 }, () => {
  assert.equal(projection(cellFromClipboard(TABLE, "A\tB\nC\tD").cell), "A\tB\nC\tD");
});

const ONE_CELL_TABLE = "<table><tr><td>a</td></tr></table>";
const TWO_CELL_TABLE = "<table><tr><td>a</td><td>b</td></tr></table>";
const TABLE_BOUNDARIES = [
  ["before a paragraph", TWO_CELL_TABLE + "<p>after</p>", "a\tb\nafter"],
  ["between plain text", "before" + ONE_CELL_TABLE + "after", "before\na\nafter"],
  ["before a heading", ONE_CELL_TABLE + "<h2>after</h2>", "a\nafter"],
  ["before a list", ONE_CELL_TABLE + "<ul><li>after</li></ul>", "a\nafter"],
  ["before a blockquote", ONE_CELL_TABLE + "<blockquote>after</blockquote>", "a\nafter"],
  ["before plain text", ONE_CELL_TABLE + "after", "a\nafter"],
  ["at the end", "before" + ONE_CELL_TABLE, "before\na"],
  ["alone at the end", ONE_CELL_TABLE + "<!-- EndFragment -->\n", "a"],
  ["before empty formatting at the end", ONE_CELL_TABLE + "<em></em>", "a"],
  ["before another table", ONE_CELL_TABLE + TABLE, "a\nA\tB\nC\tD"],
  ["inside a list item", "<ul><li>before" + ONE_CELL_TABLE + "after</li><li>next</li></ul>", "before\na\nafter\nnext"],
  ["at the end of a list item", "<ul><li>" + ONE_CELL_TABLE + "</li><li>next</li></ul>", "a\nnext"],
  ["between existing breaks", "<strong>before<br></strong>" + ONE_CELL_TABLE + "<br>after", "before\na\nafter"]
];

for (const [context, html, expected] of TABLE_BOUNDARIES) {
  test("a pasted table separates lines " + context, { timeout: 5000 }, () => {
    assert.equal(projection(cellFromClipboard(html, "").cell), expected);
  });
}

const WORD_PARAGRAPHS = '<html><body>\r\n<!--StartFragment-->\r\n\r\n<p class="MsoNormal">One<o:p></o:p></p>' +
  '\r\n\r\n<p class="MsoNormal">Two<o:p></o:p></p>\r\n\r\n<!--EndFragment-->\r\n</body></html>';

test("formatted Word and web paragraph markup does not add line-start spaces", { timeout: 5000 }, () => {
  const cases = [
    [WORD_PARAGRAPHS, "One\r\n\r\nTwo"],
    ["<p>One</p>\n  <p>Two</p>\n", "One\nTwo"],
    ["<div>\n  <div>One</div>\n  <div>Two</div>\n</div>", "One\nTwo"]
  ];
  for (const [html, plain] of cases) {
    const lines = projection(cellFromClipboard(html, plain).cell).split("\n");
    assert.deepEqual(lines.slice(0, 2), ["One", "Two"], html);
  }
});

test("spacing between inline runs and nonbreaking spaces next to a block are kept", { timeout: 5000 }, () => {
  assert.equal(projection(cellFromClipboard("<strong>One</strong>\n<em>two</em>", "").cell), "One two");
  assert.equal(projection(cellFromClipboard("<p>three</p>&nbsp;<p>four</p>", "").cell), "three\n\u00a0four");
});
