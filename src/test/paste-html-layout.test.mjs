import "./_dom.mjs";
import "./_copy-paste-mounted.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { cellFromClipboard, clipboardOfCell } from "../features/clipboard/cell-clipboard.ts";
import { projection } from "../core/text/runs.ts";
import { toHtml } from "../core/text/html.ts";
import { fromHtml } from "../bootstrap/richtext.ts";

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
  assert.equal(projection(cellFromClipboard(LIST, "Buy milk\nFilm intro").cell), "• Buy milk\n• Film intro");
  const docsList = '<ol><li dir="ltr"><p dir="ltr"><span>One</span></p></li>' +
    '<li dir="ltr"><p dir="ltr"><span>Two</span></p></li></ol>';
  assert.equal(projection(cellFromClipboard(docsList, "One\nTwo").cell), "1. One\n2. Two");
  const nested = "<ul><li>Buy milk<ul><li>Get oat milk</li></ul></li><li>Film intro</li></ul>";
  assert.equal(projection(cellFromClipboard(nested, "").cell), "• Buy milk\n• Get oat milk\n• Film intro");
  assert.equal(projection(cellFromClipboard("one<br><ul></ul>", "").cell), "one\n");
});

const NUMBERED_LISTS = [
  ["a numbered list", "<ol><li>Open</li><li>Close</li></ol>", "1. Open\n2. Close"],
  ["a list starting at 3", '<ol start="3"><li>Open</li><li>Close</li></ol>', "3. Open\n4. Close"],
  ["an item with its own number", '<ol><li>Open</li><li value="7">Close</li><li>Lock</li></ol>', "1. Open\n7. Close\n8. Lock"],
  ["a list nested in a numbered item", "<ol><li>Open<ol><li>Door</li><li>Window</li></ol></li><li>Close</li></ol>",
    "1. Open\n1. Door\n2. Window\n2. Close"],
  ["a bulleted list inside a numbered one", "<ol><li>Open<ul><li>Door</li></ul></li></ol>", "1. Open\n• Door"],
  ["a reversed list", "<ol reversed><li>Three</li><li>Two</li><li>One</li></ol>", "3. Three\n2. Two\n1. One"],
  ["a reversed list starting at 10", '<ol reversed start="10"><li>Ten</li><li>Nine</li></ol>', "10. Ten\n9. Nine"],
  ["a reversed list with an item of its own number", '<ol reversed><li>Open</li><li value="7">Close</li><li>Lock</li></ol>',
    "3. Open\n7. Close\n6. Lock"],
  ["a reversed list nested in a reversed one", "<ol reversed><li>Open<ol reversed><li>Door</li><li>Window</li></ol></li><li>Close</li></ol>",
    "2. Open\n2. Door\n1. Window\n1. Close"]
];

for (const [source, html, expected] of NUMBERED_LISTS) {
  test(`${source} pastes with its item numbers`, { timeout: 5000 }, () => {
    assert.equal(projection(cellFromClipboard(html, "").cell), expected);
  });
}

test("a list item that already starts with its number keeps it once, formatting and all", { timeout: 5000 }, () => {
  const html = "<ol><li><strong>1. </strong>Already</li><li><em>2</em>) Also</li><li>Plain</li></ol>";
  assert.equal(toHtml(cellFromClipboard(html, "").cell), "<strong>1. </strong>Already<br><em>2</em>) Also<br>3. Plain");
});

const ITEMS_WITH_NUMBERS_OF_THEIR_OWN = [
  ["a first item that starts with a year", "<ol><li>1984. Orwell</li><li>Two</li></ol>", "1. 1984. Orwell\n2. Two"],
  ["a first item that starts with its own number", "<ol><li>1. One</li><li>Two</li></ol>", "1. One\n2. Two"],
  ["items that all start with their own numbers", "<ol><li>1. One</li><li>2. Two</li></ol>", "1. One\n2. Two"],
  ["a later item that starts with another number", "<ol><li>Open</li><li>3. Close</li></ol>", "1. Open\n2. 3. Close"],
  ["an item with another number and a bracket", "<ol><li>2) Two</li></ol>", "1. 2) Two"],
  ["a list starting at the item's own number", '<ol start="1984"><li>1984. Orwell</li><li>1985. Next</li></ol>',
    "1984. Orwell\n1985. Next"]
];

for (const [source, html, expected] of ITEMS_WITH_NUMBERS_OF_THEIR_OWN) {
  test(`${source} gets the list's number unless it already shows it`, { timeout: 5000 }, () => {
    assert.equal(projection(cellFromClipboard(html, "").cell), expected);
  });
}

const LETTERED_AND_ROMAN_LISTS = [
  ["a lettered list", '<ol type="a"><li>Open</li><li>Close</li></ol>', "a. Open\nb. Close"],
  ["a capital-lettered list starting at 3", '<ol type="A" start="3"><li>Open</li><li>Close</li></ol>', "C. Open\nD. Close"],
  ["a Roman list with an item of its own number", '<ol type="i"><li>One</li><li>Two</li><li>Three</li><li value="9">Nine</li>' +
    "<li>Ten</li></ol>", "i. One\nii. Two\niii. Three\nix. Nine\nx. Ten"],
  ["a capital Roman list starting at 4", '<ol type="I" start="4"><li>Four</li><li>Five</li></ol>', "IV. Four\nV. Five"],
  ["a lower-alpha style past z", '<ol style="list-style-type: lower-alpha" start="26"><li>Last</li><li>Past</li></ol>',
    "z. Last\naa. Past"],
  ["an upper-alpha style", '<ol style="list-style-type: upper-alpha"><li>Open</li><li>Close</li></ol>', "A. Open\nB. Close"],
  ["a lower-latin style", '<ol style="list-style-type:lower-latin"><li>Open</li><li>Close</li></ol>', "a. Open\nb. Close"],
  ["an upper-latin style with an item of its own number", '<ol style="list-style-type:upper-latin"><li>Open</li><li value="5">Close</li>' +
    "<li>Lock</li></ol>", "A. Open\nE. Close\nF. Lock"],
  ["a lower-roman style", '<ol style="list-style-type: lower-roman"><li>Open</li><li>Close</li></ol>', "i. Open\nii. Close"],
  ["an upper-roman style starting at 1999", '<ol style="list-style-type: upper-roman" start="1999"><li>Open</li><li>Close</li></ol>',
    "MCMXCIX. Open\nMM. Close"],
  ["the list-style shorthand", '<ol style="list-style: lower-roman inside"><li>Open</li><li>Close</li></ol>', "i. Open\nii. Close"],
  ["a reversed lettered list", '<ol type="a" reversed><li>Three</li><li>Two</li><li>One</li></ol>', "c. Three\nb. Two\na. One"],
  ["a lettered list starting at 0", '<ol type="a" start="0"><li>Zero</li><li>One</li></ol>', "0. Zero\na. One"],
  ["an item styled apart from its list", '<ol><li>One</li><li style="list-style-type: lower-alpha">Two</li><li type="i">Three</li></ol>',
    "1. One\nb. Two\niii. Three"],
  ["a style that overrides the type attribute", '<ol type="a" style="list-style-type: decimal"><li>Open</li></ol>', "1. Open"],
  ["a lettered item that already shows its letter", '<ol type="a"><li>a. Apple</li><li>Banana</li><li>d. Date</li></ol>',
    "a. Apple\nb. Banana\nc. d. Date"],
  ["a list style without a letter or Roman form", '<ol style="list-style-type: lower-greek"><li>Open</li><li>Close</li></ol>',
    "1. Open\n2. Close"],
  ["a decimal list with leading zeros", '<ol style="list-style-type: decimal-leading-zero"><li>Open</li></ol>', "1. Open"]
];

for (const [source, html, expected] of LETTERED_AND_ROMAN_LISTS) {
  test(`${source} pastes with the markers its source shows`, { timeout: 5000 }, () => {
    assert.equal(projection(cellFromClipboard(html, "").cell), expected);
  });
}

const BULLETED_LISTS = [
  ["a bulleted list", "<ul><li>Open</li><li>Close</li></ul>", "• Open\n• Close"],
  ["a bulleted list nested in a bulleted item", "<ul><li>Open<ul><li>Door</li><li>Window</li></ul></li><li>Close</li></ul>",
    "• Open\n• Door\n• Window\n• Close"],
  ["a numbered list nested in a bulleted item", "<ul><li>Open<ol><li>Door</li><li>Window</li></ol></li><li>Close</li></ul>",
    "• Open\n1. Door\n2. Window\n• Close"],
  ["a bulleted list of circles", '<ul type="circle"><li>Open</li></ul>', "• Open"],
  ["a numbered list styled with squares", '<ol style="list-style-type: square"><li>Open</li><li>Close</li></ol>', "• Open\n• Close"],
  ["a bulleted list styled with numbers", '<ul style="list-style-type: decimal"><li>Open</li><li>Close</li></ul>', "1. Open\n2. Close"],
  ["a list with no markers", '<ul style="list-style-type: none"><li>Home</li><li>About</li></ul>', "Home\nAbout"],
  ["a list with no markers by the shorthand", '<ul style="margin: 0px; list-style: none; padding: 0px;"><li>Home</li><li>About</li></ul>',
    "Home\nAbout"],
  ["a numbered list with no markers", '<ol style="list-style:none"><li>Home</li><li>About</li></ol>', "Home\nAbout"],
  ["an item with no marker in a bulleted list", '<ul><li style="list-style-type:none">Open</li><li>Close</li></ul>', "Open\n• Close"],
  ["items that start with a bullet or a dash of their own", "<ul><li>• Open</li><li>- Close</li><li>– Lock</li><li>— Leave</li>" +
    "<li>◦ Door</li><li>▪ Wall</li><li>•Tight</li></ul>",
    "• Open\n- Close\n– Lock\n— Leave\n◦ Door\n▪ Wall\n•Tight"],
  ["items that start with a minus sign or a hyphenated word", "<ul><li>-5 degrees</li><li>Well-lit</li></ul>",
    "• -5 degrees\n• Well-lit"],
  ["a bulleted item that starts with a number", "<ul><li>1. Open</li></ul>", "• 1. Open"],
  ["a navigation menu", '<nav><ul style="list-style: none; margin: 0px; padding: 0px;"><li><a href="https://example.com/">Home</a></li>' +
    '<li><a href="https://example.com/about">About</a></li></ul></nav>', "Home\nAbout"],
  ["a web article list", '<h2 style="color: rgb(32, 33, 36); font-family: Georgia, serif;">Shot list</h2><ul style="color: rgb(32, 33, 36); ' +
    'font-family: Georgia, serif; font-size: 18px; margin: 0px 0px 1em; padding: 0px 0px 0px 1.5em;"><li style="margin-bottom: 0.5em;">' +
    'Wide of the street</li><li style="margin-bottom: 0.5em;">Close on the sign</li></ul>', "Shot list\n• Wide of the street\n• Close on the sign"]
];

for (const [source, html, expected] of BULLETED_LISTS) {
  test(`${source} pastes with the markers its source shows`, { timeout: 5000 }, () => {
    assert.equal(projection(cellFromClipboard(html, "").cell), expected);
  });
}

test("a bulleted item whose own bullet is formatted keeps it once, formatting and all", { timeout: 5000 }, () => {
  const html = "<ul><li><strong>•</strong> Bold</li><li><em>-</em> Slanted</li><li><em>Plain</em></li></ul>";
  assert.equal(toHtml(cellFromClipboard(html, "").cell), "<strong>•</strong> Bold<br><em>-</em> Slanted<br>• <em>Plain</em>");
});

const DOCS_LIST_RUN = "font-size:11pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;font-weight:400;" +
  "font-style:normal;font-variant:normal;text-decoration:none;vertical-align:baseline;white-space:pre;";
const docsListItem = (type, level, text) => `<li dir="ltr" style="list-style-type:${type};${DOCS_LIST_RUN}" aria-level="${level}">` +
  '<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;" role="presentation"><span style="' + DOCS_LIST_RUN + '">' +
  text + "</span></p></li>";
const docsList = (tag, inner) => `<${tag} style="margin-top:0;margin-bottom:0;padding-inline-start:48px;">${inner}</${tag}>`;
const docsClipboard = (inner) => '<meta charset="utf-8"><b style="font-weight:normal;" ' +
  'id="docs-internal-guid-2b7e1c4a-7fff-63d1-0a9e-6f3c2d1b4e5a">' + inner + "</b>";

const DOCS_LISTS = [
  ["a bulleted list three levels deep", docsClipboard(docsList("ul", docsListItem("disc", 1, "One") +
    docsList("ul", docsListItem("circle", 2, "Sub") + docsList("ul", docsListItem("square", 3, "Deep"))) + docsListItem("disc", 1, "Two"))),
    "• One\n• Sub\n• Deep\n• Two"],
  ["a numbered list three levels deep", docsClipboard(docsList("ol", docsListItem("decimal", 1, "One") +
    docsList("ol", docsListItem("lower-alpha", 2, "Sub") + docsListItem("lower-alpha", 2, "Next") +
      docsList("ol", docsListItem("lower-roman", 3, "Deep"))) + docsListItem("decimal", 1, "Two"))),
    "1. One\na. Sub\nb. Next\ni. Deep\n2. Two"],
  ["a selection that starts inside a nested level", docsClipboard(docsList("ul", '<li dir="ltr" style="list-style-type:none;' + DOCS_LIST_RUN +
    '">' + docsList("ul", docsListItem("circle", 2, "Sub")) + "</li>" + docsListItem("disc", 1, "Two"))), "• Sub\n• Two"],
  ["a paragraph before a bulleted list", docsClipboard('<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;"><span style="' +
    DOCS_LIST_RUN + '">Intro</span></p>' + docsList("ul", docsListItem("disc", 1, "One"))), "Intro\n• One"]
];

for (const [source, html, expected] of DOCS_LISTS) {
  test(`${source} from Google Docs pastes with the markers Docs shows`, { timeout: 5000 }, () => {
    assert.equal(projection(cellFromClipboard(html, "").cell), expected);
  });
}

const wordListMarker = (font, glyph, padding) => "<!--[if !supportLists]--><span\r\nstyle='font-family:" + font +
  ";mso-fareast-font-family:" + font + ";mso-bidi-font-family:\r\n" + font + "'><span style='mso-list:Ignore'>" + glyph +
  "<span style='font:7.0pt \"Times New Roman\"'>" + padding + "\r\n</span></span></span><!--[endif]-->";
const wordListParagraph = (place, level, marker, text) => `<p class=MsoListParagraphCxSp${place} style='margin-left:${level / 2}in;` +
  `mso-add-space:auto;text-indent:-.25in;mso-list:l0 level${level} lfo1'>` + marker + "<span lang=EN-US>" + text + "<o:p></o:p></span></p>\r\n\r\n";
const wordClipboard = (inner) => '<html xmlns:o="urn:schemas-microsoft-com:office:office" ' +
  'xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"><head>' +
  "<meta name=ProgId content=Word.Document><style><!-- p.MsoListParagraph {margin-left:.5in;} --></style></head>" +
  "<body lang=EN-US style='tab-interval:.5in;word-wrap:break-word'>\r\n<!--StartFragment-->\r\n\r\n" + inner +
  "<!--EndFragment-->\r\n</body>\r\n</html>";
const NBSP = "&nbsp;";

test("a Word bulleted list pastes with a bullet in place of its Symbol, Courier and Wingdings glyphs", { timeout: 5000 }, () => {
  const html = wordClipboard(wordListParagraph("First", 1, wordListMarker("Symbol", "·", NBSP.repeat(7)), "One") +
    wordListParagraph("Middle", 2, wordListMarker('"Courier New"', "o", NBSP.repeat(2)), "Sub") +
    wordListParagraph("Middle", 3, wordListMarker("Wingdings", "§", NBSP), "Deep") +
    wordListParagraph("Last", 1, wordListMarker("Symbol", "·", NBSP.repeat(7)), "Two"));
  assert.equal(projection(cellFromClipboard(html, "").cell), "• One\n• Sub\n• Deep\n• Two");
});

test("a Word numbered list pastes with its own numbers as before", { timeout: 5000 }, () => {
  const html = wordClipboard(wordListParagraph("First", 1, wordListMarker("Calibri", "1.", NBSP.repeat(5)), "One") +
    wordListParagraph("Middle", 2, wordListMarker("Calibri", "a.", NBSP.repeat(5)), "Sub") +
    wordListParagraph("Last", 1, wordListMarker("Calibri", "2.", NBSP.repeat(5)), "Two"));
  assert.equal(toHtml(cellFromClipboard(html, "").cell),
    "1.&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; One<br>a.&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; Sub<br>2.&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; Two");
});

test("a Word numbered list in the Symbol font keeps its numbers", { timeout: 5000 }, () => {
  const html = wordClipboard(wordListParagraph("First", 1, wordListMarker("Symbol", "1", NBSP), "One") +
    wordListParagraph("Last", 1, wordListMarker("Symbol", "2", NBSP), "Two"));
  assert.equal(toHtml(cellFromClipboard(html, "").cell), "1&nbsp; One<br>2&nbsp; Two");
});

const wordLabel = (glyph) => "<span style='mso-list:Ignore'>" + glyph + "<span style='font:7.0pt \"Times New Roman\"'>" +
  NBSP.repeat(2) + "</span></span>";
const WORD_LABELS_IN_ITEMS = [
  ["a bulleted item", "<ul><li>" + wordLabel("o") + "One</li></ul>", "o&nbsp;&nbsp;One"],
  ["a Courier bulleted item", "<ul><li><span style='font-family:\"Courier New\"'>" + wordLabel("o") + "</span>One</li></ul>",
    "• One"],
  ["a numbered item", "<ol><li>" + wordLabel("a.") + "One</li><li>" + wordLabel("b.") + "Two</li></ol>",
    "a.&nbsp;&nbsp;One<br>b.&nbsp;&nbsp;Two"],
  ["a numbered item in a paragraph", "<ol><li><p class=MsoListParagraph><!--[if !supportLists]-->" + wordLabel("i.") +
    "<!--[endif]-->One</p></li></ol>", "i.&nbsp;&nbsp;One"]
];

for (const [source, html, expected] of WORD_LABELS_IN_ITEMS) {
  test(`${source} with a Word list label pastes with that label alone`, { timeout: 5000 }, () => {
    assert.equal(toHtml(cellFromClipboard(html, "").cell), expected);
  });
}

const HUGE_STARTS = [
  ["a numbered list", '<ol start="999999999999"><li>One</li></ol>', "2147483647. One"],
  ["a lettered list", '<ol type="a" start="999999999999"><li>One</li></ol>', "fxshrxw. One"],
  ["a numbered list far below zero", '<ol start="-999999999999"><li>One</li></ol>', "-2147483648. One"],
  ["an item of its own huge number", '<ol><li value="99999999999999999999">One</li></ol>', "2147483647. One"]
];

for (const [source, html, expected] of HUGE_STARTS) {
  test(`${source} with a number past what a browser counts stops where the browser does`, { timeout: 5000 }, () => {
    assert.equal(projection(cellFromClipboard(html, "").cell), expected);
  });
}

test("Splitpage's own copied lines paste back without a list marker", { timeout: 5000 }, () => {
  const cell = fromHtml("1. Open<br>• Close<br>- Lock<br>a. Door<br><strong>Plain</strong> line<br>&lt;ul&gt;&lt;li&gt;text<br>");
  for (const copied of [clipboardOfCell(cell), clipboardOfCell(cell, { keepComments: true, nonce: "n1" })]) {
    assert.doesNotMatch(copied.html, /<(ul|ol|li)\b/i);
    assert.equal(toHtml(cellFromClipboard(copied.html, copied.text).cell), toHtml(cell));
  }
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
  ["before a list", ONE_CELL_TABLE + "<ul><li>after</li></ul>", "a\n• after"],
  ["before a blockquote", ONE_CELL_TABLE + "<blockquote>after</blockquote>", "a\nafter"],
  ["before plain text", ONE_CELL_TABLE + "after", "a\nafter"],
  ["at the end", "before" + ONE_CELL_TABLE, "before\na"],
  ["alone at the end", ONE_CELL_TABLE + "<!-- EndFragment -->\n", "a"],
  ["before empty formatting at the end", ONE_CELL_TABLE + "<em></em>", "a"],
  ["before another table", ONE_CELL_TABLE + TABLE, "a\nA\tB\nC\tD"],
  ["inside a list item", "<ul><li>before" + ONE_CELL_TABLE + "after</li><li>next</li></ul>", "• before\na\nafter\n• next"],
  ["at the end of a list item", "<ul><li>" + ONE_CELL_TABLE + "</li><li>next</li></ul>", "•\na\n• next"],
  ["between existing breaks", "<strong>before<br></strong>" + ONE_CELL_TABLE + "<br>after", "before\na\nafter"],
  ["around a nested table", "before<table><tr><td>" + ONE_CELL_TABLE + "</td></tr></table>after", "before\na\nafter"],
  ["after a nested table", "<table><tr><td>" + TWO_CELL_TABLE + "</td></tr></table><p>after</p>", "a\tb\nafter"],
  ["at the end after a nested table", "before<table><tr><td>" + ONE_CELL_TABLE + "</td></tr></table>", "before\na"]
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

test("spaces between blocks are kept where the source preserves white space", { timeout: 5000 }, () => {
  assert.equal(toHtml(cellFromClipboard('<div style="white-space:pre-wrap"><div>One</div>  <div>Two</div></div>', "").cell),
    "One<br>  Two");
  assert.equal(toHtml(cellFromClipboard("<pre><p>One</p>  <p>Two</p></pre>", "").cell), "One<br>  Two");
});

const WEB_BLOCKS = [
  ["a quote before indented code", "<blockquote><p>Quoted line</p></blockquote>\n   <pre>function x() {\n  return 1;\n}</pre>",
    "Quoted line<br>function x() {<br>  return 1;<br>}"],
  ["an article with a section", "<article>\n  <section>\n    <h2>Head</h2>\n    <p>Body</p>\n  </section>\n</article>",
    "Head<br>Body"],
  ["a quote before plain text", "<blockquote>Quote</blockquote>after", "Quote<br>after"],
  ["code before a paragraph", "<pre>  a\n    b  </pre><p>c</p>", "  a<br>    b  <br>c"],
  ["code alone", "<pre>  a\n    b  </pre>", "  a<br>    b  "],
  ["a list item with a nested list after spaces", "<ul><li>One       <ul><li>One-a</li></ul></li></ul>", "• One<br>• One-a"],
  ["text indented after a paragraph", "<p>One</p>\n  Two", "One<br>Two"]
];

for (const [source, html, expected] of WEB_BLOCKS) {
  test(`${source} pastes on separate lines without markup indentation`, { timeout: 5000 }, () => {
    assert.equal(toHtml(cellFromClipboard(html, "").cell), expected);
  });
}

const KEPT_AS_ON_MAIN = [
  ["text before a paragraph keeps its space", "First <div>Second</div>", "First Second"],
  ["a word before a paragraph keeps the space after it", "<span>First</span> <div>Second</div>", "First Second"],
  ["text before a quote ends its line", "First <blockquote>Second</blockquote>", "First<br>Second"],
  ["preserved spaces after the last paragraph stay", '<div style="white-space:pre-wrap"><p>One</p>  <p>Two</p>    </div>',
    "One<br>  Two<br>    "],
  ["a Google Docs list item keeps its own last break", '<meta charset="utf-8"><b style="font-weight:normal;" ' +
    'id="docs-internal-guid-1"><ul><li dir="ltr">One</li><li dir="ltr">Two<br></li></ul></b>', "• One<br>• Two<br>"],
  ["a heading keeps its own last break", "<h2>Title<br></h2>", "Title<br>"]
];

for (const [source, html, expected] of KEPT_AS_ON_MAIN) {
  test(`pasting into a script cell: ${source}`, { timeout: 5000 }, () => {
    assert.equal(toHtml(cellFromClipboard(html, "").cell), expected);
  });
}

const NESTED_BLOCKS = [
  ["nested divs", "<div><div>One</div><div>Two</div></div>", "One<br>Two"],
  ["a nested div before a div", "<div><div>A</div></div><div>B</div>", "A<br>B"],
  ["paragraphs inside divs", "<div><p>One</p></div><div><p>Two</p></div>", "One<br>Two"],
  ["a list inside a div before a paragraph", "<div><ul><li>a</li><li>b</li></ul></div><p>c</p>", "• a<br>• b<br>c"],
  ["a Google Docs selection ending in a list", '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1">' +
    '<p dir="ltr"><span>Intro</span></p><ul><li dir="ltr"><p dir="ltr"><span>One</span></p></li>' +
    '<li dir="ltr"><p dir="ltr"><span>Two</span></p></li></ul></b>', "Intro<br>• One<br>• Two"]
];

for (const [source, html, expected] of NESTED_BLOCKS) {
  test(`${source} paste without an empty line`, { timeout: 5000 }, () => {
    assert.equal(toHtml(cellFromClipboard(html, "").cell), expected);
  });
}

const BLOCK_EDGES = [
  ["a quote inside a quote", "x<blockquote><blockquote>deep</blockquote></blockquote>y", "x<br>deep<br>y"],
  ["a quote inside a quote with more text", "x<blockquote><blockquote>deep</blockquote>more</blockquote>y", "x<br>deep<br>more<br>y"],
  ["a quote after text inside a quote", "x<blockquote>a<blockquote>deep</blockquote></blockquote>y", "x<br>a<br>deep<br>y"],
  ["a paragraph that ends in a line break", "<p>A<br></p><p>B</p>", "A<br>B"],
  ["a paragraph that ends in formatted line break", "<p><strong>A<br></strong></p><p>B</p>", "<strong>A</strong><br>B"],
  ["a paragraph that ends in two line breaks", "<p>A<br><br></p><p>B</p>", "A<br><br>B"],
  ["an empty paragraph between two", "<p>A</p><p><br></p><p>B</p>", "A<br><br>B"],
  ["a div that ends in a line break", "<div>A<br></div>B", "A<br>B"]
];

for (const [source, html, expected] of BLOCK_EDGES) {
  test(`${source} pastes the lines a browser shows`, { timeout: 5000 }, () => {
    assert.equal(toHtml(cellFromClipboard(html, "").cell), expected);
  });
}

const BLOCKS_OF_BREAKS = [
  ["two breaks in a div after text", "A<div><br><br></div>B", "A<br><br><br>B"],
  ["two breaks in a div alone", "<div><br><br></div>", "<br><br>"],
  ["a break after a div inside a div", "<div><div>A</div><br></div><div>B</div>", "A<br><br><br>B"],
  ["two breaks in a div between divs", "<div>A</div><div><br><br></div><div>B</div>", "A<br><br><br><br>B"],
  ["two breaks in a paragraph", "<p><br><br></p><p>B</p>", "<br><br><br>B"],
  ["two breaks in a quote", "<blockquote><br><br></blockquote>", "<br><br>"]
];

for (const [source, html, expected] of BLOCKS_OF_BREAKS) {
  test(`${source} keeps every empty line it pasted with before`, { timeout: 5000 }, () => {
    assert.equal(toHtml(cellFromClipboard(html, "").cell), expected);
  });
}

for (const tag of ["header", "footer", "main", "aside", "nav", "figure"]) {
  test(`a ${tag} pastes on a line of its own`, { timeout: 5000 }, () => {
    assert.equal(toHtml(cellFromClipboard(`before<${tag}>inside</${tag}>after`, "").cell), "before<br>inside<br>after");
  });
}

const CODE_BLOCKS = [
  ["two lines", "<pre>line1\nline2</pre>", "line1<br>line2"],
  ["Windows line ends", "<pre>line1\r\nline2\rline3</pre>", "line1<br>line2<br>line3"],
  ["a line ending the block", "<pre>a\nb\n</pre><p>c</p>", "a<br>b<br>c"],
  ["an empty line", "<pre>a\n\nb</pre>", "a<br><br>b"],
  ["formatted lines", "<pre><strong>a\nb</strong></pre>", "<strong>a<br>b</strong>"],
  ["a div that keeps white space", '<div style="white-space: pre-wrap">a\nb</div>', "a<br>b"]
];

for (const [source, html, expected] of CODE_BLOCKS) {
  test(`code with ${source} keeps its line breaks`, { timeout: 5000 }, () => {
    assert.equal(toHtml(cellFromClipboard(html, "").cell), expected);
  });
}

test("a heading or list item that ends in a line break does not add a blank line", { timeout: 5000 }, () => {
  assert.equal(toHtml(cellFromClipboard("<h1>First<br></h1><p>Second</p>", "").cell), "First<br>Second");
  assert.equal(toHtml(cellFromClipboard("<ul><li>First<br></li><li>Second</li></ul>", "").cell), "• First<br>• Second");
});

const DOCS_CELL = '<td style="border-left:solid #000000 1pt;border-right:solid #000000 1pt;border-bottom:solid #000000 1pt;' +
  'border-top:solid #000000 1pt;vertical-align:top;padding:5pt 5pt 5pt 5pt;overflow:hidden;overflow-wrap:break-word;">';
const docsParagraph = (text) => '<p dir="ltr" style="line-height:1.2;margin-top:0pt;margin-bottom:0pt;">' +
  '<span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;font-weight:400;' +
  'font-style:normal;font-variant:normal;text-decoration:none;vertical-align:baseline;white-space:pre;white-space:pre-wrap;">' +
  text + "</span></p>";
const docsTable = (rows) => '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-5c1f2a3b-7fff-4e2d-8a90-1b2c3d4e5f60">' +
  '<div dir="ltr" style="margin-left:0pt;" align="left"><table style="border:none;border-collapse:collapse;">' +
  '<colgroup><col width="301" /><col width="301" /></colgroup><tbody>' +
  rows.map(cells => '<tr style="height:0pt">' + cells.map(texts => DOCS_CELL + texts.map(docsParagraph).join("") + "</td>").join("") +
    "</tr>").join("") + "</tbody></table></div></b>";

const WORD_CELL = "<td width=312 valign=top style='width:233.75pt;border:solid windowtext 1.0pt;\r\n" +
  "  mso-border-alt:solid windowtext .5pt;padding:0in 5.4pt 0in 5.4pt'>\r\n";
const wordParagraph = (text) => "  <p class=MsoNormal style='margin-bottom:0in;line-height:normal'><span\r\n" +
  "  lang=EN-US>" + text + "<o:p></o:p></span></p>\r\n";
const wordTable = (rows) => '<html xmlns:o="urn:schemas-microsoft-com:office:office" ' +
  'xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"><head>' +
  '<meta http-equiv=Content-Type content="text/html; charset=utf-8"><meta name=ProgId content=Word.Document>' +
  "<style><!-- p.MsoNormal {margin:0in;} --></style></head><body lang=EN-US style='tab-interval:.5in;word-wrap:break-word'>\r\n" +
  "<!--StartFragment-->\r\n\r\n<table class=MsoTableGrid border=1 cellspacing=0 cellpadding=0\r\n" +
  " style='border-collapse:collapse;border:none;mso-border-alt:solid windowtext .5pt;\r\n" +
  " mso-yfti-tbllook:1184;mso-padding-alt:0in 5.4pt 0in 5.4pt'>\r\n" +
  rows.map((cells, r) => ` <tr style='mso-yfti-irow:${r}'>\r\n` +
    cells.map(texts => "  " + WORD_CELL + texts.map(wordParagraph).join("") + "  </td>\r\n").join("") + " </tr>\r\n").join("") +
  "</table>\r\n\r\n<!--EndFragment-->\r\n</body>\r\n</html>";

const PARAGRAPH_CELL_TABLES = [
  ["plain HTML", "<table><tr><td><p>A</p></td><td><p>B</p></td></tr><tr><td><p>C</p></td><td><p>D</p></td></tr></table>",
    "A\tB<br>C\tD"],
  ["Google Docs", docsTable([[["A"], ["B"]], [["C"], ["D"]]]), "A\tB<br>C\tD"],
  ["Word", wordTable([[["A"], ["B"]], [["C"], ["D"]]]), "A\tB<br>C\tD"],
  ["Google Docs, two paragraphs in a cell", docsTable([[["A1", "A2"], ["B"]], [["C"], ["D"]]]), "A1<br>A2\tB<br>C\tD"],
  ["Word, two paragraphs in a cell", wordTable([[["A1", "A2"], ["B"]], [["C"], ["D"]]]), "A1<br>A2\tB<br>C\tD"]
];

for (const [source, html, expected] of PARAGRAPH_CELL_TABLES) {
  test(`a table with paragraph cells pastes one tab-separated line per row (${source})`, { timeout: 5000 }, () => {
    assert.equal(toHtml(cellFromClipboard(html, "").cell), expected);
  });
}

const EMPTY_CELL_TABLES = [
  ["rows ending in empty cells and an empty row",
    "<table><tr><td>A</td><td></td></tr><tr><td></td><td></td></tr><tr><td>C</td><td>D</td></tr></table>", "A<br><br>C\tD"],
  ["a Google Docs row ending in an empty paragraph cell", docsTable([[["A"], [""]], [["C"], ["D"]]]), "A<br>C\tD"],
  ["a row with an empty cell in the middle", "<table><tr><td>A</td><td></td><td>C</td><td></td></tr></table>", "A\t\tC"],
  ["a row starting with an empty cell", "<table><tr><td>A</td><td>B</td></tr><tr><td></td><td>D</td></tr></table>", "A\tB<br>\tD"]
];

for (const [source, html, expected] of EMPTY_CELL_TABLES) {
  test(`a pasted table keeps no tab after its last filled cell (${source})`, { timeout: 5000 }, () => {
    assert.equal(toHtml(cellFromClipboard(html, "").cell), expected);
  });
}

const excelTable = (cell) => '<html xmlns:o="urn:schemas-microsoft-com:office:office" ' +
  'xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40"><head>' +
  "<meta name=ProgId content=Excel.Sheet><style><!--.xl65 {white-space:normal;}--></style></head><body link=\"#0563C1\">\r\n" +
  "<table border=0 cellpadding=0 cellspacing=0 width=128 style='border-collapse:collapse;width:96pt'>\r\n" +
  "<!--StartFragment-->\r\n <col width=64 span=2 style='width:48pt'>\r\n <tr height=40 style='height:30.0pt'>\r\n" +
  "  <td height=40 class=xl65 width=64 style='height:30.0pt;width:48pt'>" + cell + "</td>\r\n" +
  "  <td width=64 style='width:48pt'>B</td>\r\n </tr>\r\n<!--EndFragment-->\r\n</table>\r\n</body>\r\n</html>";

const CELL_LINE_BREAKS = [
  ["an Excel cell with a line break", excelTable("Line one<br>\r\n    indented"), "Line one<br>indented\tB"],
  ["an Excel cell with a same-cell break", excelTable("Line one<br style='mso-data-placement:same-cell' />\r\n    indented"),
    "Line one<br>indented\tB"],
  ["a cell indented with nonbreaking spaces", excelTable("Line one<br>&nbsp;&nbsp;indented"), "Line one<br>&nbsp;&nbsp;indented\tB"],
  ["a cell that preserves white space", '<table><tr><td style="white-space:pre-wrap">Line one<br>    indented</td><td>B</td></tr></table>',
    "Line one<br>    indented\tB"],
  ["code in a cell", "<table><tr><td><pre>Line one<br>    indented</pre></td><td>B</td></tr></table>", "Line one<br>    indented\tB"]
];

for (const [source, html, expected] of CELL_LINE_BREAKS) {
  test(`a pasted table cell keeps its lines without markup indentation (${source})`, { timeout: 5000 }, () => {
    assert.equal(toHtml(cellFromClipboard(html, "").cell), expected);
  });
}

test("inline spacing follows the plain selection while block and image padding stay out", () => {
  const paste = (html, plain) => toHtml(cellFromClipboard(html, plain).cell);
  assert.equal(paste("<strong>Desk</strong> ", "Desk "), "<strong>Desk</strong> ");
  assert.equal(paste("<em>Desk</em>  <!--EndFragment-->", "Desk  "), "<em>Desk</em>  ");
  assert.equal(paste("<strong>Desk</strong> ", "Desk"), "<strong>Desk</strong>");
  assert.equal(paste("<p>Desk</p> ", "Desk "), "Desk");
  for (const control of ["\u200b", "\u0001"]) assert.equal(paste("<span>" + control + "</span> ", "Desk "), "Desk ");
  assert.equal(paste('<img src="cid:desk"> ', "Desk "), "Desk ");
});
