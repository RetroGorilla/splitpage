import "./_dom.mjs";
import "./_copy-paste-mounted.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { attachToGallery } from "../application/commands/clipboard.ts";
import {
  brollIdsTaken, cellFromClipboard, clipboardOfCell, cutNonceIn, freshBrollIds, stripComments,
  videoLink, videoLinksInText
} from "../features/clipboard/cell-clipboard.ts";
import { commentIds, projection } from "../core/text/runs.ts";
import { fromHtml } from "../bootstrap/richtext.ts";
import { sliceCell } from "../core/text/edits.ts";
import { toHtml } from "../core/text/html.ts";

const cmt = (id, inner) => `<span class="cmt-anchor" data-cmt="${id}">${inner}</span>`;
const tag = (name) => `<span class="tag-anchor" data-tag-cat="prop" data-tag-name="${name}" contenteditable="false">${name}</span>`;
const CELL = fromHtml("pick up the " + cmt("c1", "<strong>red</strong> " + tag("mug")) + " now<br>then go");

test("a copy carries the words and their formatting, never a comment", () => {
  const out = clipboardOfCell(sliceCell(CELL, 5, 23));
  assert.equal(out.html, "up the <strong>red</strong> " + tag("mug") + " now");
  assert.equal(out.text, "up the red mug now");
  assert.equal(out.html.indexOf("cmt-anchor"), -1);
  assert.equal(cutNonceIn(out.html), null, "a copy is never a cut");
});

test("a cut keeps its comment marks and names this tab's nonce", () => {
  const out = clipboardOfCell(sliceCell(CELL, 5, 23), { keepComments: true, nonce: "abc123" });
  assert.equal(out.html, '<span data-splitpage-cut="abc123">up the ' + cmt("c1", "<strong>red</strong> " + tag("mug")) + " now</span>");
  assert.equal(cutNonceIn(out.html), "abc123");
  assert.equal(out.text, "up the red mug now");
  assert.equal(clipboardOfCell(fromHtml("a&nbsp;b<br>c")).text, "a b\nc");
});

test("stripComments takes every comment mark and nothing else", () => {
  const cell = stripComments(CELL);
  assert.deepEqual(commentIds(cell), []);
  assert.equal(projection(cell), projection(CELL));
  assert.equal(toHtml(cell), "pick up the <strong>red</strong> " + tag("mug") + " now<br>then go");
});

test("cutNonceIn reads the marker however the clipboard wrapped it", () => {
  assert.equal(cutNonceIn('<meta charset="utf-8"><span data-splitpage-cut="f00d">x</span>'), "f00d");
  assert.equal(cutNonceIn("<html><body><!--StartFragment--><span data-splitpage-cut='beef'>x</span><!--EndFragment--></body></html>"), "beef");
  assert.equal(cutNonceIn("<span>no marker</span>"), null);
  assert.equal(cutNonceIn(""), null);
  assert.equal(cutNonceIn(null), null);
});

test("a paste keeps comments only from this tab's live cut, for comments that exist", () => {
  const cut = clipboardOfCell(sliceCell(CELL, 5, 23), { keepComments: true, nonce: "n1" });
  const have = (id) => id === "c1";
  const mine = cellFromClipboard(cut.html, cut.text, { nonce: "n1", hasComment: have });
  assert.equal(mine.fromCut, true);
  assert.deepEqual(mine.comments, ["c1"]);
  assert.deepEqual(commentIds(mine.cell), ["c1"]);
  assert.equal(mine.text, null, "HTML goes in as a cell, not as typing");
  const other = cellFromClipboard(cut.html, cut.text, { nonce: "n2", hasComment: have });
  assert.equal(other.fromCut, false);
  assert.deepEqual(commentIds(other.cell), []);
  assert.equal(projection(other.cell), projection(mine.cell), "the words come all the same");
  const spent = cellFromClipboard(cut.html, cut.text, { nonce: null, hasComment: have });
  assert.deepEqual(commentIds(spent.cell), []);
  const gone = cellFromClipboard(cut.html, cut.text, { nonce: "n1", hasComment: () => false });
  assert.equal(gone.fromCut, true);
  assert.deepEqual(gone.comments, []);
  assert.deepEqual(commentIds(gone.cell), []);
  const foreign = cellFromClipboard(cmt("c1", "hi"), "hi", { nonce: "n1", hasComment: have });
  assert.deepEqual(commentIds(foreign.cell), []);
});

test("a paste is sanitised, keeps formatting and tags, and drops pictures and video cards", () => {
  const html = '<meta charset="utf-8"><style>p { color: red }</style><b>bold</b> <script>alert(1)</script><i onclick="x()">it</i> ' +
    '<img src="data:image/png;base64,AAAA"> ' + tag("mug") +
    ' <a class="video-embed-card" href="https://youtu.be/x">Watch video</a><a href="javascript:alert(1)">bad</a>';
  const got = cellFromClipboard(html, "ignored", {});
  assert.equal(got.media, 2);
  assert.equal(toHtml(got.cell), "<strong>bold</strong> <em>it</em>  " + tag("mug") + " bad");
  const onlyPic = cellFromClipboard('<img src="data:image/png;base64,AAAA">', "", {});
  assert.equal(onlyPic.media, 1);
  assert.equal(projection(onlyPic.cell), "");
});

const BACKGROUND_CLIPBOARD_HTML = [
  ["Chrome web page", '<meta charset="utf-8"><span style="color: rgb(32, 33, 36); font-family: arial, sans-serif; ' +
    'font-size: 14px; font-weight: 400; white-space: normal; background-color: rgb(255, 255, 255); ' +
    'display: inline !important; float: none;">Plain words from a web page</span>', "Plain words from a web page"],
  ["dark web page", '<span style="color: rgb(230, 230, 230); background-color: rgb(32, 33, 36); ' +
    'font-style: italic;">dark page text</span>', "<em>dark page text</em>"],
  ["Word", '<p class="MsoNormal"><span style="background:white">Word text</span></p>', "Word text"],
  ["dark fragment", '<span style="background:#202124">one</span><span style="background-color:rgb(32,33,36)"><b>two</b></span>',
    "one<strong>two</strong>"],
  ["transparent span", '<span style="background-color:rgba(255,0,0,0)">clear</span>', "clear"],
  ["matching named and numeric colours", '<p style="background:midnightblue">' +
    '<span style="background-color:#191970">plain</span></p>', "plain"],
  ["coloured containers", '<body style="background:red"><div style="background:green">plain ' +
    '<table><tr><td style="background:blue">cell</td></tr></table></div></body>', "plain<br>cell"]
];

for (const [source, html, expected] of BACKGROUND_CLIPBOARD_HTML) {
  test(`a ${source} background does not highlight pasted script text`, { timeout: 5000 }, () => {
    assert.equal(toHtml(cellFromClipboard(html, "").cell), expected);
  });
}

const HIGHLIGHT_CLIPBOARD_HTML = [
  ["Google Docs", '<span style="background-color:#ffff00">yellow</span>plain', "<mark>yellow</mark>plain"],
  ["Word", '<span style="background:yellow;mso-highlight:yellow">wordhl</span> rest', "<mark>wordhl</mark> rest"],
  ["Word explicit", '<span style="background:white;mso-highlight:yellow">wordhl</span>', "<mark>wordhl</mark>"],
  ["dark body", '<body style="background:#202124"><span style="background-color:rgb(32,33,36)">plain</span>' +
    '<span style="background-color:#ffff00">yellow</span></body>', "plain<mark>yellow</mark>"],
  ["coloured div", '<div style="background:#235"><span style="background:#223355">plain</span>' +
    '<span style="background:yellow">yellow</span></div>', "plain<mark>yellow</mark>"],
  ["coloured paragraph", '<p style="background:#ffd"><span style="background:#ffffdd">plain</span>' +
    '<span style="background:#bbf">blue</span></p>', "plain<mark>blue</mark>"],
  ["coloured table cell", '<table><tr><td style="background:#fee"><span style="background:#ffeeee">plain</span>' +
    '<span style="background:yellow">yellow</span></td></tr></table>', "plain<mark>yellow</mark>"],
  ["explicit mark", "<mark>marked</mark> rest", "<mark>marked</mark> rest"]
];

for (const [source, html, expected] of HIGHLIGHT_CLIPBOARD_HTML) {
  test(`a ${source} highlight survives pasting into a script cell`, { timeout: 5000 }, () => {
    assert.equal(toHtml(cellFromClipboard(html, "").cell), expected);
  });
}

const DARK_OFFICE_HIGHLIGHT_HTML = [
  ["Google Docs dark blue sentence", '<b style="font-weight:normal" id="docs-internal-guid-x">' +
    '<span style="background-color:#003366">A whole sentence.</span></b>', "<mark>A whole sentence.</mark>"],
  ["Google Docs dark green word", '<b style="font-weight:normal" id="docs-internal-guid-x">' +
    '<span style="background-color:#006600">Word</span></b>', "<mark>Word</mark>"],
  ["Word dark blue sentence", '<p class="MsoNormal"><span style="background:#003366">A whole sentence.</span></p>',
    "<mark>A whole sentence.</mark>"]
];

for (const [source, html, expected] of DARK_OFFICE_HIGHLIGHT_HTML) {
  test(`a whole-selection ${source} highlight survives pasting into a script cell`, { timeout: 5000 }, () => {
    assert.equal(toHtml(cellFromClipboard(html, "").cell), expected);
  });
}

test("a dark-mode web page paste still loses its page colour next to Office highlights", { timeout: 5000 }, () => {
  const html = '<meta charset="utf-8"><span style="color: rgb(232, 234, 237); font-family: arial, sans-serif; ' +
    'background-color: rgb(0, 51, 102); display: inline !important;">Dark page words</span>';
  assert.equal(toHtml(cellFromClipboard(html, "").cell), "Dark page words");
});

test("copying and pasting a Splitpage cell keeps its highlight and final line break", { timeout: 5000 }, () => {
  const html = "one <mark><strong>two</strong></mark><br>";
  const copied = clipboardOfCell(fromHtml(html));
  assert.equal(toHtml(cellFromClipboard(copied.html, copied.text).cell), html);
});

test("cutting and pasting a Splitpage cell keeps its highlight and final line break", { timeout: 5000 }, () => {
  const html = "one <mark><strong>two</strong></mark><br>";
  const nonce = "cut123";
  const cut = clipboardOfCell(fromHtml(html), { keepComments: true, nonce });
  assert.equal(cut.html, `<span data-splitpage-cut="${nonce}">${html}</span>`);
  assert.equal(cut.text, "one two\n");
  const pasted = cellFromClipboard(cut.html, cut.text, { nonce });
  assert.equal(pasted.fromCut, true);
  assert.equal(toHtml(pasted.cell), html);
});

test("a Google Docs fragment's font-weight:normal wrapper cancels its own <b>, not its bold spans (#121)", () => {
  const html = '<b style="font-weight:normal;" id="docs-internal-guid-x">' +
    '<span style="font-weight:700;">GBOLD</span>' +
    '<span style="font-weight:400;"> plain </span>' +
    '<span style="font-style:italic;font-weight:400;">GITAL</span></b>';
  const got = cellFromClipboard(html, "ignored", {});
  assert.equal(toHtml(got.cell), "<strong>GBOLD</strong> plain <em>GITAL</em>");
});

test("what a paste attaches to its scene (#124): video links, cards, <video>, pictures", () => {
  assert.equal(videoLink("https://www.youtube.com/watch?v=abc"), "https://www.youtube.com/watch?v=abc");
  assert.equal(videoLink("https://youtu.be/abc"), "https://youtu.be/abc");
  assert.equal(videoLink("https://player.vimeo.com/video/1"), "https://player.vimeo.com/video/1");
  assert.equal(videoLink("https://example.com/clip.MP4"), "https://example.com/clip.MP4");
  assert.equal(videoLink("https://example.com/page"), null);
  assert.equal(videoLink("https://notyoutube.com/x"), null);
  assert.equal(videoLink("javascript:alert(1)//youtube.com"), null);
  assert.deepEqual(videoLinksInText("  https://youtu.be/abc \n"), { text: "", links: ["https://youtu.be/abc"] });
  assert.deepEqual(videoLinksInText("see https://youtu.be/abc."), { text: "see https://youtu.be/abc.", links: ["https://youtu.be/abc"] });
  assert.deepEqual(videoLinksInText("see https://example.com"), { text: "see https://example.com", links: [] });
  const got = cellFromClipboard(
    "Before <a class=\"video-embed-card\" href=\"https://vimeo.com/1\">Watch video</a>" +
    "<a href=\"https://youtu.be/abc\">youtu.be/abc</a> <a href=\"https://youtu.be/abc\">the take</a> " +
    "<video src=\"https://cdn.example.com/a.webm\"></video><img src=\"https://example.com/p.png\"> after", "", {});
  assert.equal(projection(got.cell), "Before  the take  after");
  assert.deepEqual(got.attach, [
    { kind: "video", href: "https://vimeo.com/1" },
    { kind: "video", href: "https://youtu.be/abc" },
    { kind: "video", href: "https://cdn.example.com/a.webm" }
  ]);
  assert.equal(got.lost, 1);
  const bare = cellFromClipboard("<a href=\"https://youtu.be/abc\">https://youtu.be/abc</a>", "https://youtu.be/abc", {});
  assert.equal(projection(bare.cell), "");
  assert.deepEqual(bare.attach, [{ kind: "video", href: "https://youtu.be/abc" }]);
  assert.equal(cellFromClipboard("<img src=\"https://example.com/p.png\">x", "", { skipImages: true }).lost, 0);
});

test("what a paste attaches goes into the scene's gallery, each its own item (#135)", () => {
  const P1 = { sha256: "a".repeat(64), width: 4, height: 3, mime: "image/png" };
  const P2 = { sha256: "b".repeat(64), width: 4, height: 3, mime: "image/png" };
  const row = { id: "r1", imageRef: null };
  let got = attachToGallery(row, [{ kind: "video", href: "https://youtu.be/abc" }]);
  assert.deepEqual(got, { pictures: 0, videos: 1, links: ["https://youtu.be/abc"] });
  assert.equal(row.imageRef, null);
  assert.deepEqual(row.imageLinks, [{ href: "https://youtu.be/abc", poster: true }]);
  attachToGallery(row, [{ kind: "image", ref: P1 }]);
  assert.equal(row.imageRef, null);
  assert.deepEqual(row.moreImages, [{ imageRef: P1 }]);
  got = attachToGallery(row, [{ kind: "image", ref: P2 }, { kind: "videoFile", name: "<b>take</b>.mp4", size: 3 }]);
  assert.deepEqual(got, { pictures: 1, videos: 1, links: [] });
  assert.deepEqual(row.moreImages, [{ imageRef: P1 }, { imageRef: P2 }, { links: [{ name: "take.mp4", size: 3, poster: true }] }]);
  attachToGallery(row, [{ kind: "image", ref: P2 }, { kind: "video", href: "https://youtu.be/abc" }]);
  assert.equal(row.moreImages.length, 3);
  const row2 = { id: "r2", imageRef: P1 };
  attachToGallery(row2, [{ kind: "videoFile", name: "b.mov", size: 9, poster: P2 }]);
  assert.equal(row2.imageRef.sha256, P1.sha256);
  assert.deepEqual(row2.moreImages, [{ imageRef: P2, links: [{ name: "b.mov", size: 9, poster: true }] }]);
});

test("an attachment the gallery already holds is counted as had, not added, and leaves the row as it was (#1894)", () => {
  const P1 = { sha256: "a".repeat(64), width: 4, height: 3, mime: "image/png" };
  const P2 = { sha256: "b".repeat(64), width: 4, height: 3, mime: "image/png" };
  const row = { id: "r1", imageRef: null };
  attachToGallery(row, [{ kind: "video", href: "https://youtu.be/abc" }, { kind: "image", ref: P1 }, { kind: "file", name: "notes.pdf", size: 4 }]);
  const before = JSON.stringify(row);
  assert.deepEqual(attachToGallery(row, [{ kind: "video", href: "https://youtu.be/abc" }]),
    { pictures: 0, videos: 0, links: ["https://youtu.be/abc"], had: { pictures: 0, videos: 1, files: 0 } });
  assert.deepEqual(attachToGallery(row, [{ kind: "image", ref: P1 }]),
    { pictures: 0, videos: 0, links: [], had: { pictures: 1, videos: 0, files: 0 } });
  assert.deepEqual(attachToGallery(row, [{ kind: "file", name: "notes.pdf", size: 4 }]),
    { pictures: 0, videos: 0, links: [], had: { pictures: 0, videos: 0, files: 1 } });
  assert.equal(JSON.stringify(row), before);
  assert.deepEqual(attachToGallery(row, [
    { kind: "image", ref: P1 }, { kind: "image", ref: P2 }, { kind: "video", href: "https://youtu.be/abc" }, { kind: "video", href: "https://youtu.be/new" }
  ]), { pictures: 1, videos: 1, links: ["https://youtu.be/abc", "https://youtu.be/new"], had: { pictures: 1, videos: 1, files: 0 } });
});

test("plain text goes in as typing, a line break as a line break", () => {
  const got = cellFromClipboard("", "one\r\ntwo", {});
  assert.equal(got.text, "one\r\ntwo");
  assert.equal(projection(got.cell), "one\ntwo");
  assert.equal(got.fromCut, false);
});

test("a copied paragraph does not bring a line break with it", () => {
  assert.equal(projection(cellFromClipboard("<p>one sentence</p>", "", {}).cell), "one sentence");
  assert.equal(projection(cellFromClipboard("<p>a</p><p>b</p>\n<!--EndFragment-->", "", {}).cell), "a\nb");
  assert.equal(projection(cellFromClipboard("line<br>", "", {}).cell), "line\n");
});

const KEY = (id) => `<span class="broll-key" data-broll-id="${id}" contenteditable="false">B-roll:</span>`;
const keyIds = (cell) => cell.filter((r) => r.atom).map((r) => r.id);
const counter = () => { let n = 0; return () => "bsNew" + (++n); };

test("moving a cut label cannot reuse a key held by an archived beat", () => {
  const state = { rows: [], archivedBeats: [{ id: "a", visualText: KEY("bsA"), audioText: KEY("bsB") }] };
  const taken = brollIdsTaken(state, "r1", "visualText", [], true);
  assert.deepEqual(Object.keys(taken).sort(), ["bsA", "bsB"]);
});

test("brollIdsTaken: every key in the script, and the list's records unless a cut is moving it", () => {
  const state = {
    rows: [
      { id: "r1", visualText: KEY("bsA") + " the gulls<br>" + KEY("bsB") + " drone", audioText: "said " + KEY("bsC") },
      { id: "r2", visualText: "two", audioText: "" }
    ],
    brollShots: [{ id: "bsA" }, { id: "bsGone" }]
  };
  const ids = (t) => Object.keys(t).sort();
  assert.deepEqual(ids(brollIdsTaken(state, "r2", "visualText", fromHtml("two"), false)), ["bsA", "bsB", "bsC", "bsGone"]);
  assert.deepEqual(ids(brollIdsTaken(state, "r2", "visualText", fromHtml("two"), true)), ["bsA", "bsB", "bsC"]);
  assert.deepEqual(ids(brollIdsTaken(state, "r1", "visualText", fromHtml(KEY("bsA") + " the gulls"), true)), ["bsA", "bsC"]);
});

test("freshBrollIds: a key keeps its id only when nothing has it, and never twice in one paste", () => {
  const pasted = fromHtml(KEY("bsA") + " one<br>" + KEY("bsZ") + " two<br>" + KEY("bsZ") + " three");
  const out = freshBrollIds(pasted, { bsA: true }, counter());
  assert.deepEqual(keyIds(out.cell), ["bsNew1", "bsZ", "bsNew2"]);
  assert.deepEqual(out.minted, ["bsNew1", "bsNew2"]);
  assert.equal(toHtml(out.cell), KEY("bsNew1") + " one<br>" + KEY("bsZ") + " two<br>" + KEY("bsNew2") + " three");
  assert.equal(projection(out.cell), projection(pasted));
  const one = fromHtml(KEY("bsA") + " one");
  const same = freshBrollIds(one, {}, counter());
  assert.deepEqual(same.minted, []);
  assert.equal(toHtml(same.cell), toHtml(one));
  const again = freshBrollIds(fromHtml(KEY("bsA")), { bsA: true, bsNew1: true }, counter());
  assert.deepEqual(keyIds(again.cell), ["bsNew2"]);
  const real = freshBrollIds(fromHtml(KEY("bsA")), { bsA: true });
  assert.match(keyIds(real.cell)[0], /^bs[a-z0-9]+$/);
  assert.notEqual(keyIds(real.cell)[0], "bsA");
  const cut = clipboardOfCell(one, { keepComments: true, nonce: "n1" });
  const got = cellFromClipboard(cut.html, cut.text, { nonce: "n1" });
  assert.equal(got.fromCut, true);
  assert.deepEqual(keyIds(got.cell), ["bsA"]);
});

const WORD_WITH_COMMENTS = '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word">' +
  "<head><meta name=ProgId content=Word.Document></head><body lang=EN-US>\r\n<!--StartFragment-->\r\n" +
  "<p class=MsoNormal>Hello <span style='mso-comment-continuation:1'>big</span>" +
  "<a style='mso-comment-reference:AS_1;mso-comment-date:20261208T1012'></a><span class=MsoCommentReference>" +
  "<span style='font-size:8.0pt'><![if !supportAnnotations]><a class=msocomanchor id=\"_anchor_1\" href=\"#_msocom_1\" " +
  "name=\"_msoanchor_1\">[AS1]</a><![endif]><span style='mso-special-character:comment'>&nbsp;</span></span></span>" +
  " world<o:p></o:p></p>\r\n\r\n<div style='mso-element:comment-list'><![if !supportAnnotations]>" +
  "<hr class=msocomoff align=left size=1 width=\"33%\"><![endif]><div style='mso-element:comment'>" +
  "<![if !supportAnnotations]><div id=\"_com_1\" class=msocomtxt><![endif]><div><p class=MsoCommentText>" +
  "<span class=MsoCommentReference><span style='font-size:8.0pt'><span style='mso-special-character:comment'>&nbsp;" +
  "<a name=\"_msocom_1\"></a></span></span></span>Reviewer note</p></div><![if !supportAnnotations]></div><![endif]>" +
  "</div></div>\r\n<!--EndFragment-->\r\n</body></html>";

const WORD_COMMENT_SPANS = '<html><body><!--StartFragment--><p class=MsoNormal>Hello<span class=MsoCommentReference>' +
  '<span style="mso-special-character:comment">&nbsp;<a style="mso-comment-reference:AS_1">[AS1]</a></span></span> world</p>' +
  '<div style="mso-element:comment-list"><div style="mso-element:comment"><p class=MsoCommentText>Reviewer note</p></div></div>' +
  "<!--EndFragment--></body></html>";

const WORD_COMMENT_PASTES = [
  ["with review comments", WORD_WITH_COMMENTS, "Hello big world"],
  ["with a comment reference span", WORD_COMMENT_SPANS, "Hello world"]
];

for (const [source, html, expected] of WORD_COMMENT_PASTES) {
  test(`a Word paste ${source} brings in neither the comment marks nor the comments`, { timeout: 5000 }, () => {
    assert.equal(projection(cellFromClipboard(html, expected).cell), expected);
  });
}

test("a Word clipboard that holds only review comments pastes nothing", { timeout: 5000 }, () => {
  const html = '<html><body><!--StartFragment--><p class=MsoNormal><span class=MsoCommentReference>' +
    '<span style="mso-special-character:comment">&nbsp;<a style="mso-comment-reference:AS_1">[AS1]</a></span></span></p>' +
    '<div style="mso-element:comment-list"><div style="mso-element:comment"><p class=MsoCommentText>Reviewer note</p></div></div>' +
    "<!--EndFragment--></body></html>";
  const got = cellFromClipboard(html, "[AS1]Reviewer note https://youtu.be/dQw4w9WgXcQ");
  assert.equal(projection(got.cell), "");
  assert.deepEqual(got.attach, []);
  assert.equal(projection(cellFromClipboard("<p class=MsoNormal></p>", "Plain words").cell), "Plain words");
});

test("a Word comment written in upper case with spaces is still left out", { timeout: 5000 }, () => {
  const html = '<p class=MsoNormal>Hello world</p><div style="MSO-ELEMENT: Comment-List"><div style="MSO-ELEMENT : COMMENT">' +
    "<p class=MsoCommentText>Reviewer note</p></div></div>";
  assert.equal(projection(cellFromClipboard(html, "").cell), "Hello world");
});

const NOT_WORD_COMMENTS = [
  ["a web page span named like a Word comment", '<p>Read <span class="msocomtxt">this note</span> now</p>', "Read this note now"],
  ["a Google Docs link named like a Word comment anchor", '<meta charset="utf-8"><b style="font-weight:normal;" ' +
    'id="docs-internal-guid-1"><p dir="ltr"><a class="msocomanchor" href="https://example.com/">Example</a></p></b>', "Example"]
];

for (const [source, html, expected] of NOT_WORD_COMMENTS) {
  test(`${source} keeps its text`, { timeout: 5000 }, () => {
    assert.equal(projection(cellFromClipboard(html, "").cell), expected);
  });
}
