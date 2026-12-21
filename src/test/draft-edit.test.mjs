import { domToPos, posToDom } from "../features/common/cell-dom.ts";
import "./_dom.mjs";
import "./_copy-paste-mounted.mjs";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { cellFromClipboard, clipboardOfCell } from "../features/clipboard/cell-clipboard.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { toHtml } from "../core/text/html.ts";
import {
  draftUndo,
  historyCommit,
  historyNoteSelection,
  historyPush,
  historyRedo,
  historyUndo,
  liftMedia,
  markThroughoutText,
  mediaTable,
  newHistory,
  pasteIntoDraft,
  stripMediaMarks
} from "../features/editing/draft-edit.ts";
import { cellLength, projection } from "../core/text/runs.ts";
import { fromHtml } from "../bootstrap/richtext.ts";
import { setMark } from "../core/text/edits.ts";
import { mountDraftEditFeature, stopDraftEditFeature } from "../bootstrap/wiring/draft-edit.ts";

before(mountDraftEditFeature);
after(stopDraftEditFeature);

const SHA = "a".repeat(64);
const SHA2 = "b".repeat(64);
const img = (sha) => `<img class="comment-img" data-blob="${sha}" data-w="4" data-h="3" data-mime="image/png">`;
const CARD = '<a class="video-embed-card" href="https://youtube.com/watch?v=x" target="_blank" rel="noopener">' +
  '<span class="vec-play">\u25B6</span><span>Watch video</span><span class="vec-host">\u00B7 youtube.com</span></a>';

function roundTrip(html, fn) {
  const t = mediaTable([html]);
  const cell = t.cell(html);
  return t.html(fn ? fn(cell, t) : cell);
}

test("a picture and a video card come back as themselves", () => {
  const html = "look " + img(SHA) + "<br>" + CARD + "<br>and " + img(SHA2);
  assert.equal(roundTrip(html), html);
  const t = mediaTable([html]);
  const cell = t.cell(html);
  assert.equal(cellLength(cell), "look ".length + 1 + 1 + 1 + 1 + "and ".length + 1);
  assert.equal(Object.keys(t.media).length, 3);
});

test("a placeholder is never a character the box already holds", () => {
  const html = "icon \uE000 and \uE001 " + img(SHA);
  const t = mediaTable([html]);
  const lifted = liftMedia(html, t);
  const ch = Object.keys(t.media)[0];
  assert.ok(ch !== "\uE000" && ch !== "\uE001");
  assert.ok(lifted.indexOf(ch) !== -1);
  assert.equal(roundTrip(html), html);
});

test("a paste's own characters are reserved too", () => {
  const t = mediaTable(["x " + img(SHA), "pasted \uE000"]);
  t.cell("x " + img(SHA));
  assert.ok(!t.isMedia("\uE000"));
});

const OFFICE_CLIPBOARD_HTML = {
  sheets: '<meta charset="utf-8"><google-sheets-html-origin>' +
    '<style type="text/css"><!--td {border: 1px solid #cccccc;}--></style>' +
    '<table><tr><td>Shot list item</td></tr></table></google-sheets-html-origin>',
  word: '<html><head><title>Script draft</title><style>p.MsoNormal {margin:0in;}</style>' +
    '<script>void 0</script></head><body><b>Read this line</b></body></html>'
};

function pastedDraftHtml(html, text) {
  const box = document.createElement("div");
  box.className = "cell-editable";
  box.setAttribute("contenteditable", "true");
  document.body.appendChild(box);
  try {
    box.focus();
    pasteIntoDraft(box, html, text);
    return box.innerHTML;
  } finally {
    box.remove();
  }
}

test("a Sheets paste into a comment box inserts cell text without its stylesheet", { timeout: 5000 }, () => {
  assert.equal(pastedDraftHtml(OFFICE_CLIPBOARD_HTML.sheets, "Shot list item"), "Shot list item");
});

test("a Word paste into a comment box inserts formatted content without document metadata", { timeout: 5000 }, () => {
  assert.equal(pastedDraftHtml(OFFICE_CLIPBOARD_HTML.word, "Read this line"), "<strong>Read this line</strong>");
});

test("a page background does not highlight text pasted into a comment box", { timeout: 5000 }, () => {
  const html = '<span style="color: rgb(32, 33, 36); font-weight: 400; ' +
    'background-color: rgb(255, 255, 255); display: inline !important;">Plain words</span>';
  assert.equal(pastedDraftHtml(html, "Plain words"), "Plain words");
});

test("pasting into a comment box keeps highlights from Google Docs, Word and Splitpage", { timeout: 5000 }, () => {
  const html = '<div style="background:#202124"><span style="background:#202124">plain</span> ' +
    '<span style="background-color:#ffff00">Docs</span> <span style="background:white;mso-highlight:yellow">Word</span> ' +
    '<mark>Splitpage</mark></div>';
  assert.equal(pastedDraftHtml(html, ""), "plain <mark>Docs</mark> <mark>Word</mark> <mark>Splitpage</mark>");
});

const DARK_OFFICE_HIGHLIGHT_HTML = [
  ["Google Docs dark blue sentence", '<b style="font-weight:normal" id="docs-internal-guid-x">' +
    '<span style="background-color:#003366">A whole sentence.</span></b>', "<mark>A whole sentence.</mark>"],
  ["Google Docs dark green word", '<b style="font-weight:normal" id="docs-internal-guid-x">' +
    '<span style="background-color:#006600">Word</span></b>', "<mark>Word</mark>"],
  ["Word dark blue sentence", '<p class="MsoNormal"><span style="background:#003366">A whole sentence.</span></p>',
    "<mark>A whole sentence.</mark>"]
];

for (const [source, html, expected] of DARK_OFFICE_HIGHLIGHT_HTML) {
  test(`a whole-selection ${source} highlight survives pasting into a comment box`, { timeout: 5000 }, () => {
    assert.equal(pastedDraftHtml(html, ""), expected);
  });
}

test("a dark-mode web page paste into a comment box still loses its page colour", { timeout: 5000 }, () => {
  const html = '<span style="color: rgb(232, 234, 237); background-color: rgb(0, 51, 102); ' +
    'display: inline !important;">Dark page words</span>';
  assert.equal(pastedDraftHtml(html, "Dark page words"), "Dark page words");
});

test("a comment box paste puts headings, list items and table rows on their own lines", { timeout: 5000 }, () => {
  const html = "<h2>One</h2><ul><li>Two</li></ul><table><tr><td><p>A</p></td><td><p>B</p></td></tr></table>";
  assert.equal(pastedDraftHtml(html, ""), "One<br>• Two<br>A\tB");
});

test("a numbered list pasted into a comment box keeps its item numbers", { timeout: 5000 }, () => {
  assert.equal(pastedDraftHtml("<ol><li>Open</li><li>Close</li></ol>", "Open\nClose"), "1. Open<br>2. Close");
});

test("bulleted and lettered lists pasted into a comment box keep their markers", { timeout: 5000 }, () => {
  assert.equal(pastedDraftHtml("<ul><li>Open</li><li>Close</li></ul>", "Open\nClose"), "• Open<br>• Close");
  assert.equal(pastedDraftHtml('<ol type="a"><li>Open</li><li>Close</li></ol>', "Open\nClose"), "a. Open<br>b. Close");
});

const DRAFT_ENDING_IN_A_LINE = [
  ["a list", "<ul><li>a</li><li>b</li></ul>", "• a<br>• b"],
  ["a list item that ends in its own break", "<ul><li>First<br></li><li>Second</li></ul>", "• First<br>• Second"],
  ["a heading", "<p>Intro</p><h2>Head</h2>", "Intro<br>Head"]
];

for (const [ending, html, expected] of DRAFT_ENDING_IN_A_LINE) {
  test(`a comment box paste that ends in ${ending} adds no empty last line`, { timeout: 5000 }, () => {
    assert.equal(pastedDraftHtml(html, ""), expected);
  });
}

const SAME_AS_SCRIPT_CELL = [
  ["two Google Docs paragraphs", '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1">' +
    '<p dir="ltr"><span>One</span></p><p dir="ltr"><span>Two</span></p></b><br class="Apple-interchange-newline">', "One<br>Two<br>"],
  ["a Word paragraph", '<p class="MsoNormal">One<o:p></o:p></p>', "One"],
  ["nested divs", "<div><div>One</div><div>Two</div></div>", "One<br>Two"],
  ["a quote and code", "<blockquote><p>Quoted line</p></blockquote>\n   <pre>function x() {\n  return 1;\n}</pre>",
    "Quoted line<br>function x() {<br>  return 1;<br>}"]
];

for (const [source, html, expected] of SAME_AS_SCRIPT_CELL) {
  test(`${source} paste into a comment box as into a script cell`, { timeout: 5000 }, () => {
    assert.deepEqual([pastedDraftHtml(html, ""), toHtml(cellFromClipboard(html, "").cell)], [expected, expected]);
  });
}

const DOCS_LIST_ITEM_BREAK = '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1">' +
  '<ul><li dir="ltr">One</li><li dir="ltr">Two<br></li></ul></b>';

const KEPT_AS_ON_MAIN = [
  ["text before a paragraph keeps its space", "First <div>Second</div>", "First Second"],
  ["a word before a paragraph keeps the space after it", "<span>First</span> <div>Second</div>", "First Second"],
  ["text before a quote ends its line", "First <blockquote>Second</blockquote>", "First<br>Second"],
  ["preserved spaces after the last paragraph stay", '<div style="white-space:pre-wrap"><p>One</p>  <p>Two</p>    </div>',
    "One<br>  Two<br>    "],
  ["a Google Docs list item keeps its own last break", DOCS_LIST_ITEM_BREAK, "• One<br>• Two<br>"],
  ["a heading keeps its own last break", "<h2>Title<br></h2>", "Title<br>"]
];

for (const [source, html, expected] of KEPT_AS_ON_MAIN) {
  test(`pasting into a comment box: ${source}`, { timeout: 5000 }, () => {
    assert.equal(pastedDraftHtml(html, ""), expected);
  });
}

function pastedIntoText(html, existing, at) {
  const box = document.createElement("div");
  box.className = "cell-editable";
  box.setAttribute("contenteditable", "true");
  box.innerHTML = existing;
  document.body.appendChild(box);
  try {
    box.focus();
    setCellSelection(box, at, at);
    pasteIntoDraft(box, html, "");
    const pasted = { html: box.innerHTML, caret: cellSelection(box) };
    draftUndo(box);
    return { ...pasted, undone: box.innerHTML };
  } finally {
    box.remove();
  }
}

const BLOCKS_IN_A_LINE = [
  ["a list before text", "<ul><li>a</li><li>b</li></ul>", 0, "• a<br>• b<br>Hello there", 7],
  ["a table after text", "<table><tr><td>A</td><td>B</td></tr></table>", 11, "Hello there<br>A\tB", 15],
  ["a heading inside a word", "<h2>Scene</h2>", 5, "Hello<br>Scene<br> there", 11],
  ["a list between lines", "<ul><li>a</li></ul>", 6, "Hello<br>• a<br>there", 9]
];

for (const [block, html, at, expected, caret] of BLOCKS_IN_A_LINE) {
  test(`${block} pasted into a comment box sits on its own line, and one undo restores the box`, { timeout: 5000 }, () => {
    const existing = at === 6 ? "Hello<br>there" : "Hello there";
    const got = pastedIntoText(html, existing, at);
    assert.equal(got.html, expected);
    assert.deepEqual(got.caret, { from: caret, to: caret });
    assert.equal(got.undone, existing);
  });
}

const OWN_CELL = 'Say <strong>hi</strong> to <span class="tag-anchor" data-tag-cat="prop" data-tag-name="mug" ' +
  'contenteditable="false">mug</span> <span class="cmt-anchor" data-cmt="c1">here</span><br>' +
  'see <a href="https://example.com/" target="_blank" rel="noopener">site</a> <mark>now</mark>';

test("a copied or cut Splitpage cell pastes into the middle of a comment box as before", { timeout: 5000 }, () => {
  const copied = clipboardOfCell(fromHtml(OWN_CELL));
  const cut = clipboardOfCell(fromHtml(OWN_CELL), { keepComments: true, nonce: "n1" });
  const caret = { from: 37, to: 37 };
  assert.deepEqual([pastedIntoText(copied.html, "Hello there", 6), pastedIntoText(cut.html, "Hello there", 6)], [
    { html: "Hello " + OWN_CELL.replace('<span class="cmt-anchor" data-cmt="c1">here</span>', "here") + "there", caret, undone: "Hello there" },
    { html: "Hello " + OWN_CELL + "there", caret, undone: "Hello there" }
  ]);
});

test("copied scenes pasted into a comment box keep their rows and columns apart", { timeout: 5000 }, () => {
  const html = '<table data-splitpage-scenes="x"><tr><th>Visual</th><th>Audio</th></tr>' +
    "<tr><td>Wide<br>shot<br></td><td>Hello <strong>there</strong></td></tr><tr><td></td><td>Line<br>two</td></tr></table>";
  assert.equal(pastedDraftHtml(html, ""), "Visual\tAudio<br>Wide<br>shot\tHello <strong>there</strong><br>\tLine<br>two");
});

test("a table pasted into a comment box keeps no tab after a row's last filled cell or markup indentation in a cell", { timeout: 5000 }, () => {
  const html = "<table><tr><td>A</td><td></td></tr><tr><td></td><td></td></tr><tr><td>Line one<br>\r\n    indented</td><td>B</td></tr></table>";
  assert.equal(pastedDraftHtml(html, ""), "A<br><br>Line one<br>indented\tB");
});

test("code in a table cell keeps its indentation in a comment box", { timeout: 5000 }, () => {
  const html = "<table><tr><td><pre>Line one<br>    indented</pre></td><td>B</td></tr></table>";
  assert.equal(pastedDraftHtml(html, ""), "Line one<br>    indented\tB");
});

test("copied scenes keep spaces typed after a line break in a comment box", { timeout: 5000 }, () => {
  const html = '<table data-splitpage-scenes="x"><tr><th>Visual</th><th>Audio</th></tr>' +
    "<tr><td>Wide<br>  shot</td><td>Hello</td></tr></table>";
  assert.equal(pastedDraftHtml(html, ""), "Visual\tAudio<br>Wide<br>  shot\tHello");
});

const SCENE_WITH_EMPTY_AUDIO = '<table data-splitpage-scenes="x"><tr><th>Visual</th><th>Audio</th></tr>' +
  "<tr><td>Wide<br>  shot</td><td></td></tr></table>";

test("copied scenes pasted into the middle of a comment box go in at the caret as before", { timeout: 5000 }, () => {
  assert.deepEqual(pastedIntoText(SCENE_WITH_EMPTY_AUDIO, "Hello there", 6), {
    html: "Hello Visual\tAudio<br>Wide<br>  shot\tthere", caret: { from: 31, to: 31 }, undone: "Hello there"
  });
});

test("formatting over a picture leaves the picture out of it", () => {
  const html = "one " + img(SHA) + " two";
  const bold = roundTrip(html, (cell) => setMark(cell, 0, cellLength(cell), "b", true));
  assert.equal(bold, "<strong>one </strong>" + img(SHA) + "<strong> two</strong>");
  const linked = roundTrip("a " + CARD + " b", (cell) => setMark(cell, 0, cellLength(cell), "href", "https://e.com/"));
  assert.ok(linked.indexOf(CARD) !== -1);
  assert.equal((linked.match(/<a /g) || []).length, 3, linked);
  assert.ok(!/<a href="https:\/\/e\.com\/"[^>]*>[^<]*<a /.test(linked), linked);
});

test("an old body with a picture inside <strong> comes out with it outside", () => {
  assert.equal(roundTrip("<strong>a " + img(SHA) + " b</strong>"),
    "<strong>a </strong>" + img(SHA) + "<strong> b</strong>");
});

test("bold throughout ignores pictures, as it ignores line breaks", () => {
  const t = mediaTable([]);
  const html = "<strong>one </strong>" + img(SHA) + "<strong> two</strong><br>" + img(SHA2);
  const cell = t.cell(html);
  const n = cellLength(cell);
  assert.equal(markThroughoutText(cell, 0, n, "b", t.isMedia), true);
  assert.equal(t.markThroughout(cell, 0, n, "b"), true);
  const at = projection(cell).indexOf(Object.keys(t.media)[0]);
  assert.equal(markThroughoutText(cell, at, at + 1, "b", t.isMedia), false);
  const off = t.html(t.toggleMark(cell, 0, n, "b"));
  assert.equal(off.indexOf("<strong>"), -1);
  assert.equal((off.match(/<img /g) || []).length, 2);
});

test("stripMediaMarks leaves every other run alone", () => {
  const cell = fromHtml("<em>a\uE000b</em>");
  const out = stripMediaMarks(cell, (ch) => ch === "\uE000");
  assert.deepEqual(out, [
    { text: "a", marks: { i: true } },
    { text: "\uE000", marks: {} },
    { text: "b", marks: { i: true } }
  ]);
});

test("the DOM walk counts a picture and a video card as one position each", () => {
  const html = "ab" + img(SHA) + "cd<br>" + CARD + "ef";
  const el = document.createElement("div");
  el.innerHTML = html;
  document.body.appendChild(el);
  const t = mediaTable([html]);
  const n = cellLength(t.cell(html));
  assert.equal(n, 2 + 1 + 2 + 1 + 1 + 2);
  for (let pos = 0; pos <= n; pos++) {
    const pt = posToDom(el, pos);
    assert.equal(domToPos(el, pt.node, pt.offset), pos, "pos " + pos);
  }
  const inCard = el.querySelector(".video-embed-card span:nth-child(2)").firstChild;
  assert.equal(domToPos(el, inCard, 0), 7);
  assert.equal(domToPos(el, inCard, 3), 7);
  el.remove();
});

const snap = (html, from) => ({ html, sel: from === undefined ? null : { from, to: from } });

test("typing is one entry, closed when undone", () => {
  const h = newHistory(snap("", 0));
  h.pending = true;
  const back = historyUndo(h, snap("hello", 5));
  assert.equal(back.html, "");
  assert.equal(h.index, 0);
  const again = historyRedo(h, snap("", 0));
  assert.equal(again.html, "hello");
  assert.equal(historyRedo(h, snap("hello", 5)), null);
});

test("a structural edit is an entry of its own and ends the redo branch", () => {
  const h = newHistory(snap("a", 1));
  historyPush(h, snap("<strong>a</strong>", 1));
  historyPush(h, snap("<strong>a</strong><br><br>", 2));
  assert.equal(historyUndo(h, snap("<strong>a</strong><br><br>", 2)).html, "<strong>a</strong>");
  historyPush(h, snap("<em>x</em>", 1));
  assert.equal(historyRedo(h, snap("<em>x</em>", 1)), null);
  assert.equal(historyUndo(h, snap("<em>x</em>", 1)).html, "<strong>a</strong>");
  assert.equal(historyUndo(h, snap("<strong>a</strong>", 1)).html, "a");
  assert.equal(historyUndo(h, snap("a", 1)), null);
});

test("typing after an undo ends the redo branch", () => {
  const h = newHistory(snap("", 0));
  historyPush(h, snap("one", 3));
  historyUndo(h, snap("one", 3));
  h.pending = true;
  assert.equal(historyRedo(h, snap("two", 3)), null);
  assert.equal(h.stack.length, 2);
  assert.equal(h.stack[1].html, "two");
});

test("a burst that changed nothing leaves no entry, and the selection an entry restores is where the next change began", () => {
  const h = newHistory(snap("abc", 3));
  h.pending = true;
  assert.equal(historyCommit(h, snap("abc", 1)), false);
  assert.equal(h.stack.length, 1);
  historyNoteSelection(h, { from: 0, to: 3 });
  historyPush(h, snap("<strong>abc</strong>", 0));
  assert.deepEqual(historyUndo(h, snap("<strong>abc</strong>", 0)).sel, { from: 0, to: 3 });
});

test("the history keeps its last 200 entries", () => {
  const h = newHistory(snap("", 0));
  for (let i = 1; i <= 250; i++) historyPush(h, snap("v" + i, 0));
  assert.equal(h.stack.length, 200);
  assert.equal(h.stack[h.index].html, "v250");
  assert.equal(h.stack[0].html, "v51");
});

test("a Word paste with review comments brings neither the comment marks nor the comments into a comment box", { timeout: 5000 }, () => {
  const html = '<html><body><!--StartFragment--><p class=MsoNormal>Hello<span class=MsoCommentReference>' +
    '<span style="mso-special-character:comment">&nbsp;<a style="mso-comment-reference:AS_1">[AS1]</a></span></span> world</p>' +
    '<div style="mso-element:comment-list"><div style="mso-element:comment"><p class=MsoCommentText>Reviewer note</p></div></div>' +
    "<!--EndFragment--></body></html>";
  assert.equal(pastedDraftHtml(html, "Hello world"), pastedDraftHtml("<p class=MsoNormal>Hello world</p>", "Hello world"));
});
