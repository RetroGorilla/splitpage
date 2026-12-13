import { countInTags, findInCell } from "../core/text/search.ts";
import "./_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { cellOf, scriptCellOf } from "../bootstrap/richtext.ts";
import { projection } from "../core/text/runs.ts";
import { inertBody, sanitizeHtml } from "../bootstrap/richtext.ts";
import { findInRows, noMatchLabel, replaceInHtml } from "../features/find/find.ts";
import { domProjection, domRangeFor } from "../features/common/find-dom.ts";
import { startFind } from "../features/find/find.ts";
startFind({ text: { cellOf, scriptCellOf } });
import { STORED, rng, tagSpan } from "./_stored-cells.mjs";

const find = (html, needle, matchCase) => findInCell(cellOf(html), needle, !!matchCase);
const replace = (html, needle, text, nth, matchCase) => replaceInHtml(html, needle, text, nth === undefined ? -1 : nth, !!matchCase);
const cmt = (id, inner) => `<span class="cmt-anchor" data-cmt="${id}">${inner}</span>`;
const BROLL = '<span class="broll-key" data-broll-id="bs_1" contenteditable="false">B-roll:</span>';

test("find: a match may run across formatting", () => {
  assert.deepEqual(find("bo<strong>ld</strong> move", "bold"), [{ from: 0, to: 4 }]);
  assert.deepEqual(find("<em>wid</em><strong>get</strong>", "widget"), [{ from: 0, to: 6 }]);
  assert.deepEqual(find('<a href="https://e.x/">click</a> here', "click here"), [{ from: 0, to: 10 }]);
});

test("find: a match may run into, out of and inside a comment", () => {
  const html = "say " + cmt("c1", "hello <strong>there</strong>") + " world";
  assert.deepEqual(find(html, "say hello"), [{ from: 0, to: 9 }]);
  assert.deepEqual(find(html, "there world"), [{ from: 10, to: 21 }]);
  assert.deepEqual(find(html, "hello"), [{ from: 4, to: 9 }]);
});

test("find: never inside a tag, never across one or across a b-roll key", () => {
  const html = "the " + tagSpan("prop", "Gaffer tape", "gaffer tape") + " today";
  assert.deepEqual(find(html, "gaffer"), []);
  assert.deepEqual(find(html, "the gaffer"), []);
  assert.deepEqual(find(html, "tape today"), []);
  assert.deepEqual(find(html, "today"), [{ from: 16, to: 21 }]);
  assert.equal(countInTags(cellOf(html), "gaffer", false), 1);
  assert.equal(countInTags(cellOf(html), "the", false), 0);
  assert.deepEqual(find("x" + BROLL + " drone", "roll"), []);
  assert.deepEqual(find("roll" + BROLL + "roll", "roll"), [{ from: 0, to: 4 }, { from: 5, to: 9 }]);
  const two = tagSpan("prop", "Ab", "ab") + tagSpan("prop", "Cd", "cd");
  assert.equal(countInTags(cellOf(two), "bc", false), 0);
});

test("find count: occurrences only inside tags are counted, never matched", () => {
  const rows = [
    { id: "r1", visualText: "the " + tagSpan("prop", "Gaffer tape", "gaffer tape"), audioText: "no gaffer here? " + tagSpan("prop", "Gaffer", "Gaffer") },
    { id: "r2", visualText: tagSpan("location", "Gaffer shed", "gaffer shed"), audioText: "" },
  ];
  const all = findInRows(rows, "gaffer", false);
  assert.deepEqual(all.matches, [{ rowId: "r1", field: "audioText", nth: 0, from: 3, to: 9 }]);
  assert.equal(all.inTags, 3);
  const tagged = findInRows(rows, "shed", false);
  assert.deepEqual(tagged.matches, []);
  assert.equal(tagged.inTags, 1);
  assert.equal(noMatchLabel(tagged.inTags), "No matches · 1 in a tag");
  assert.equal(noMatchLabel(findInRows(rows, "tape", false).inTags), "No matches · 1 in a tag");
  assert.equal(findInRows(rows, "Gaffer", true).inTags, 1);
  assert.equal(noMatchLabel(2), "No matches · 2 in tags");
  assert.equal(noMatchLabel(0), "No matches");
  assert.deepEqual(findInRows(rows, "zzz", false), { matches: [], inTags: 0 });
  assert.deepEqual(findInRows(rows, "", false), { matches: [], inTags: 0 });
  assert.equal(replace(rows[1].visualText, "shed", "barn").changed, 0);
});

test("find: case sensitivity, and characters whose lowercase is longer", () => {
  assert.equal(find("Mug mug MUG", "mug").length, 3);
  assert.deepEqual(find("Mug mug MUG", "mug", true), [{ from: 4, to: 7 }]);
  assert.deepEqual(find("İx mug", "mug"), [{ from: 3, to: 6 }]);
});

test("find: a needle's lone surrogate never matches half of an emoji", () => {
  const emoji = String.fromCharCode(0xd83d, 0xde00);
  const high = String.fromCharCode(0xd83d);
  const low = String.fromCharCode(0xde00);
  const cell = "a" + emoji + "b";
  assert.deepEqual(find(cell, high), []);
  assert.deepEqual(find(cell, low), []);
  assert.deepEqual(find(cell, high, true), []);
  assert.deepEqual(find(cell, low, true), []);
  assert.deepEqual(find(cell, emoji), [{ from: 1, to: 3 }]);
  assert.deepEqual(find(cell, "a" + high + "b"), []);
  assert.deepEqual(find("ab a" + emoji + "b", "a" + high + "b"), [{ from: 0, to: 2 }]);
  assert.deepEqual(find(cell, high + high + emoji), [{ from: 1, to: 3 }]);
  const tag = tagSpan("prop", "Smile", "smile " + emoji);
  const rows = [
    { id: "r1", visualText: cell, audioText: "x" + emoji },
    { id: "r2", visualText: "the " + tag, audioText: "" }
  ];
  assert.deepEqual(findInRows(rows, high, false), { matches: [], inTags: 0 });
  assert.deepEqual(findInRows(rows, low, true), { matches: [], inTags: 0 });
  assert.equal(countInTags(cellOf(tag), high, false), 0);
  assert.equal(countInTags(cellOf(tag), low, true), 0);
  assert.equal(countInTags(cellOf(tag), emoji, false), 1);
  assert.equal(countInTags(cellOf(tag), "smile " + high, false), 1);
  assert.deepEqual(findInRows(rows, emoji, false).inTags, 1);
});

test("replace: a needle's lone surrogate changes nothing, for one match or for all", () => {
  const emoji = String.fromCharCode(0xd83d, 0xde00);
  const high = String.fromCharCode(0xd83d);
  const low = String.fromCharCode(0xde00);
  const html = "a" + emoji + "b " + emoji;
  assert.deepEqual(replace(html, high, "X"), { html, changed: 0 });
  assert.deepEqual(replace(html, low, "X"), { html, changed: 0 });
  assert.deepEqual(replace(html, high, "X", 0), { html, changed: 0 });
  assert.deepEqual(replace(html, high, "X", -1, true), { html, changed: 0 });
  assert.deepEqual(replace(html, emoji, "X"), { html: "aXb X", changed: 2 });
  const pic = '<img class="comment-img" data-blob="' + "a".repeat(64) + '">';
  assert.deepEqual(replace(pic + html, low, "X"), { html: pic + html, changed: 0 });
});

test("find: case folding stays simple, so s does not match the long s", () => {
  assert.deepEqual(find("ſ s S", "s"), [{ from: 2, to: 3 }, { from: 4, to: 5 }]);
  assert.deepEqual(find("ſ", "s"), []);
  assert.deepEqual(find("s", "ſ"), []);
  assert.deepEqual(replace("ſ s", "s", "x"), { html: "ſ x", changed: 1 });
});

test("replace keeps the marks of the first replaced character", () => {
  assert.equal(replace("<strong>bold</strong> text", "bold", "heavy").html, "<strong>heavy</strong> text");
  assert.equal(replace("bo<strong>ld</strong> move", "bold", "brave").html, "brave move");
  assert.equal(replace("<strong>bo</strong>ld move", "bold", "brave").html, "<strong>brave</strong> move");
  const inComment = replace("say " + cmt("c1", "two words") + ".", "two", "three").html;
  assert.equal(inComment, "say " + cmt("c1", "three words") + ".");
  assert.equal(replace("say " + cmt("c1", "hi") + ".", "say hi", "hello").html, "hello.");
});

test("replace never touches a tag, and writes the stored markup", () => {
  const tag = tagSpan("prop", "Red mug", "red mug");
  const res = replace("a mug and " + tag + ", mug", "mug", "cup");
  assert.equal(res.changed, 2);
  assert.equal(res.html, "a cup and " + tag + ", cup");
  assert.equal(sanitizeHtml(res.html), res.html);
});

test("replace: the nth match only, or every one", () => {
  assert.deepEqual(replace("a a a", "a", "b", 1), { html: "a b a", changed: 1 });
  assert.deepEqual(replace("a a a", "a", "b"), { html: "b b b", changed: 3 });
  assert.deepEqual(replace("a a a", "a", "b", 5), { html: "a a a", changed: 0 });
  assert.deepEqual(replace("a a", "z", "b"), { html: "a a", changed: 0 });
  assert.equal(replace("one two", "one ", "").html, "two");
});

test("replace: a cell holding a pasted picture keeps it and the first matched character's marks", () => {
  const img = `<img class="comment-img" data-blob="${"a".repeat(64)}">`;
  const html = sanitizeHtml("hello " + img + " <strong>world</strong> world");
  const res = replace(html, "world", "earth");
  assert.equal(res.changed, 2);
  assert.ok(res.html.indexOf('data-blob="' + "a".repeat(64) + '"') !== -1, res.html);
  assert.equal(res.html, sanitizeHtml("hello " + img + " <strong>earth</strong> earth"));
  const res2 = replace(sanitizeHtml(img + "bo<strong>ld</strong>!"), "bold", "X");
  assert.equal(res2.html, sanitizeHtml(img + "X!"));
  const startsBold = replace(sanitizeHtml(img + " <strong>bo</strong>ld!"), "bold", "X");
  assert.equal(startsBold.html, sanitizeHtml(img + " <strong>X</strong>!"));
});

test("replace one or all keeps media, comments and links when a match crosses formatting", () => {
  const img = '<img class="comment-img" data-blob="' + "a".repeat(64) + '" data-w="50" data-h="40" data-mime="image/png">';
  const card = sanitizeHtml('<a class="video-embed-card" href="https://youtu.be/abc">Watch</a>');
  const link = text => '<a href="https://e.x/" target="_blank" rel="noopener">' + text + "</a>";
  const first = cmt("c1", "<strong>cu</strong>") + "p";
  const second = link("c") + "up";
  const html = first + img + second + card + "cup";
  const marked = cmt("c1", "<strong>mug</strong>");
  assert.deepEqual(replace(html, "cup", "mug", 1), { html: first + img + link("mug") + card + "cup", changed: 1 });
  assert.deepEqual(replace(html, "cup", "mug"), { html: marked + img + link("mug") + card + "mug", changed: 3 });
  assert.deepEqual(replace(html, "cup", ""), { html: img + card, changed: 3 });
});

test("replace: every stored cell, every match, comes out as the model says", () => {
  const r = rng(9);
  for (const html of STORED) {
    const text = projection(cellOf(html));
    const ms = find(html, "e");
    if (!ms.length) continue;
    const nth = Math.floor(r() * ms.length);
    const res = replace(html, "e", "EE", nth);
    const m = ms[nth];
    assert.equal(projection(cellOf(res.html)), text.slice(0, m.from) + "EE" + text.slice(m.to), html);
    assert.equal(sanitizeHtml(res.html), res.html);
  }
});

test("the DOM mapping reads a cell's DOM as the model reads its HTML", () => {
  for (const html of STORED) {
    const want = projection(cellOf(html));
    const body = inertBody(html);
    assert.equal(domProjection(body).map((c) => c.text).join(""), want, html);
    body.appendChild(body.ownerDocument.createTextNode("\u200B"));
    assert.equal(domProjection(body).map((c) => c.text).join(""), want, html);
  }
  assert.equal(domProjection(inertBody("a\r\nb")).map((c) => c.text).join(""), projection(cellOf("a\r\nb")));
  const para = "<div>one</div><div><br></div><div>two</div>";
  assert.equal(domProjection(inertBody(para)).map((c) => c.text).join(""), projection(cellOf(para)));
});

test("the DOM range over a match holds exactly the matched words", () => {
  for (const html of STORED) {
    const body = inertBody(html);
    const want = projection(cellOf(html));
    for (const needle of ["e", "the", "d m", "o\u00a0"]) {
      for (const m of find(html, needle)) {
        const range = domRangeFor(body, m.from, m.to, want);
        assert.ok(range, html);
        assert.equal(range.toString().replace(/\n/g, " "), want.slice(m.from, m.to), html);
      }
    }
  }
  assert.equal(domRangeFor(inertBody("abc"), 0, 1, "xbc"), null);
});
