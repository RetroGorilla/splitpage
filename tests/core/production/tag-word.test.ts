import { test } from "node:test";
import assert from "node:assert/strict";
import { changeTaggedSpan, nameRunAround, tagChangeBlock, taggedSpanAt, taggedSpanCovering, tagWordAt, tagWordAtCaret, untaggedStretch } from "../../../src/core/production/tag-word.ts";
import type { TaggedSpan } from "../../../src/core/production/tag-word.ts";
import { toHtml } from "../../../src/core/text/html.ts";
import { projection, withTagStack } from "../../../src/core/text/runs.ts";
import type { Marks, Run } from "../../../src/core/text/runs.ts";

const T = (text: string, marks: Marks = {}): Run => ({ text, marks });
const word = (text: string, at: number) => {
  const span = tagWordAt(text, at);
  return span ? text.slice(span.from, span.to) : null;
};

test("a word is letters and digits, in any script", () => {
  assert.equal(word("the coffee cup", 6), "coffee");
  assert.equal(word("Ångström units", 3), "Ångström");
  assert.equal(word("кофе и чай", 2), "кофе");
  assert.equal(word("東京 tower", 1), "東京");
  assert.equal(word("take 42 mugs", 6), "42");
  assert.equal(word("mug2go now", 2), "mug2go");
});

test("letters outside the basic plane and combining accents stay in the word", () => {
  const math = "\u{1D49C}\u{1D49E} rule";
  assert.equal(word(math, 2), "\u{1D49C}\u{1D49E}");
  assert.equal(word(math, 4), "\u{1D49C}\u{1D49E}");
  const accented = "café au lait";
  assert.equal(word(accented, 5), "café");
  assert.equal(word(accented, 3), "café");
});

test("an inner hyphen joins a word; a hyphen at either end does not", () => {
  assert.equal(word("a well-known mug", 4), "well-known");
  assert.equal(word("a well-known mug", 9), "well-known");
  assert.equal(word("x-ray-proof box", 0), "x-ray-proof");
  assert.equal(word("pre- and post-", 2), "pre");
  assert.equal(word("pre- and post-", 12), "post");
  assert.equal(word("a -- b", 3), null);
});

test("a word ends at an apostrophe", () => {
  assert.equal(word("Maya's kitchen", 2), "Maya");
  assert.equal(word("Maya's kitchen", 4), "Maya");
  assert.equal(word("Maya's kitchen", 5), "s");
  assert.equal(word("Maya’s kitchen", 1), "Maya");
});

test("a cursor touching a word's start or end picks that word", () => {
  assert.equal(word("coffee grinder", 0), "coffee");
  assert.equal(word("coffee grinder", 6), "coffee");
  assert.equal(word("coffee grinder", 7), "grinder");
  assert.equal(word("coffee grinder", 14), "grinder");
  assert.equal(word("(mug)", 1), "mug");
  assert.equal(word("(mug)", 4), "mug");
});

test("punctuation, emoji, spaces and line ends are never a word", () => {
  assert.equal(word("Before  after", 7), null, "between two spaces");
  assert.equal(word("", 0), null);
  assert.equal(word("one, two", 3), "one");
  assert.equal(word("one, two", 4), null);
  assert.equal(word("a ... b", 3), null);
  assert.equal(word("tea ☕ now", 5), null);
  assert.equal(word("tea ☕️ now", 6), null, "a variation selector is not a word");
  assert.equal(word("tea☕", 4), null);
  assert.equal(word("tea☕", 3), "tea");
  assert.equal(word("one\ntwo", 3), "one");
  assert.equal(word("one\ntwo", 4), "two");
  assert.equal(word("a￼b", 1), "a");
});

test("the word at a caret stops at a comment or link edge and says when it is tagged", () => {
  const cell = [T("big "), T("cof", { cmt: ["c1"] }), T("fee mug")];
  assert.deepEqual(tagWordAtCaret(cell, 5), { from: 4, to: 7 });
  assert.deepEqual(tagWordAtCaret(cell, 8), { from: 7, to: 10 });
  assert.deepEqual(tagWordAtCaret(cell, 0), { from: 0, to: 3 });
  assert.deepEqual(tagWordAtCaret(cell, 7), { from: 7, to: 10 }, "at the comment edge the word after the caret is picked");
  assert.deepEqual(tagWordAtCaret(cell, 3), { from: 0, to: 3 });
  assert.equal(tagWordAtCaret([T("big  mug")], 4), null);
  const tagged = [T("a "), T("Maya", { tag: "t:cast:Maya" }), T("'s kitchen")];
  assert.equal(tagWordAtCaret(tagged, 4), "tagged");
  assert.equal(tagWordAtCaret(tagged, 6), "tagged", "right after the tag picks the tagged word");
  assert.equal(tagWordAtCaret(tagged, 2), "tagged", "right before the tag picks the tagged word");
  assert.deepEqual(tagWordAtCaret(tagged, 8), { from: 7, to: 8 });
  const spaced = [T("x "), T("blue  mug", { tag: "t:prop:blue mug" })];
  assert.equal(tagWordAtCaret(spaced, 7), "tagged", "a caret between two spaces inside a tag is in the tag");
});

test("a caret where an untagged word runs into a tag or a link picks the untagged word on the left", () => {
  const tagged = [T("foo"), T("bar", { tag: "t:prop:bar" }), T(" end")];
  assert.deepEqual(tagWordAtCaret(tagged, 3), { from: 0, to: 3 });
  assert.equal(tagWordAtCaret(tagged, 4), "tagged");
  assert.equal(tagWordAtCaret(tagged, 6), "tagged");
  const linked = [T("foo"), T("bar", { href: "https://e.x/" }), T(" end")];
  assert.deepEqual(tagWordAtCaret(linked, 3), { from: 0, to: 3 });
  assert.equal(tagWordAtCaret(linked, 4), "link");
  assert.equal(tagWordAtCaret(linked, 6), "link");
  const after = [T("bar", { tag: "t:prop:bar" }), T("foo")];
  assert.deepEqual(tagWordAtCaret(after, 3), { from: 3, to: 6 }, "an untagged word on the right is still picked first");
  assert.equal(tagWordAtCaret([T("see "), T("site", { href: "https://e.x/" })], 6), "link");
});

test("inside an opened tag the word is found among its words", () => {
  const outer = "t:location:Maya's kitchen";
  const cell = [T("at "), T("Maya's kitchen", { tag: outer })];
  assert.equal(tagWordAtCaret(cell, 5), "tagged");
  assert.deepEqual(tagWordAtCaret(cell, 5, [outer]), { from: 3, to: 7 });
  assert.deepEqual(tagWordAtCaret(cell, 3, [outer]), { from: 3, to: 7 });
  assert.equal(tagWordAtCaret(cell, 1, [outer]), null, "words outside the opened tag are not picked");
});

test("the untagged stretch stops at tags, comments, links, atoms and lines", () => {
  const cell: Run[] = [T("a "), T("mug", { tag: "t:prop:mug" }), T(" red cup "), T("note", { cmt: ["c"] }), T(" and "), T("site", { href: "https://e.x/" }),
    { atom: "broll", id: "bs1", text: "B-roll:", marks: {} }, T(" one\ntwo")];
  const text = "a mug red cup note and site￼ one\ntwo";
  const stretch = (from: number, to: number) => {
    const span = untaggedStretch(cell, from, to);
    return span ? text.slice(span.from, span.to) : null;
  };
  assert.equal(stretch(6, 9), " red cup ");
  assert.equal(stretch(14, 18), "note");
  assert.equal(stretch(18, 21), " and ");
  assert.equal(stretch(28, 31), " one");
  assert.equal(stretch(33, 35), "two");
  assert.equal(stretch(2, 5), null, "a tag is never a stretch");
  assert.equal(stretch(12, 15), null, "a selection across a comment edge has no stretch");
});

test("a picked name that already reads around the selection covers that run: forwards, backwards and both", () => {
  const cell = [T("the coffee grinder hums")];
  assert.deepEqual(nameRunAround(cell, 4, 10, "coffee grinder"), { from: 4, to: 18 });
  assert.deepEqual(nameRunAround(cell, 11, 18, "coffee grinder"), { from: 4, to: 18 });
  assert.deepEqual(nameRunAround(cell, 11, 18, "the coffee grinder hums"), { from: 0, to: 23 });
  assert.deepEqual(nameRunAround(cell, 4, 10, "Coffee  Grinder"), { from: 4, to: 18 }, "letter case and spacing do not matter");
  assert.equal(nameRunAround(cell, 4, 10, "coffee"), null, "the same words need no run");
  assert.equal(nameRunAround(cell, 4, 10, "coffee mill"), null);
  assert.equal(nameRunAround(cell, 4, 10, "grinder"), null, "the run must cover the selection");
});

test("a run never ends inside a word", () => {
  assert.equal(nameRunAround([T("the coffee grinders")], 4, 10, "coffee grinder"), null);
  assert.equal(nameRunAround([T("decoffee grinder")], 2, 8, "coffee grinder"), null);
  assert.deepEqual(nameRunAround([T("coffee grinder, now")], 0, 6, "coffee grinder"), { from: 0, to: 14 });
});

test("repeated spaces in the script still match a name with one space, and the run covers the text as it stands", () => {
  const cell = [T("the coffee  grinder hums")];
  assert.deepEqual(nameRunAround(cell, 4, 10, "coffee grinder"), { from: 4, to: 19 });
  assert.deepEqual(nameRunAround(cell, 12, 19, "Coffee Grinder"), { from: 4, to: 19 });
  assert.deepEqual(nameRunAround([T("coffee \t grinder")], 0, 6, "coffee grinder"), { from: 0, to: 16 });
  assert.deepEqual(nameRunAround([T("a  coffee   grinder")], 3, 9, "coffee  grinder"), { from: 3, to: 19 });
  assert.equal(nameRunAround([T("coffee  grinders")], 0, 6, "coffee grinder"), null);
});

test("a run takes the trimmed selection", () => {
  assert.deepEqual(nameRunAround([T("a coffee grinder")], 1, 9, "coffee grinder"), { from: 2, to: 16 });
});

test("a run stops at tag, comment, link and line edges", () => {
  const tagged = [T("coffee "), T("grinder", { tag: "t:prop:grinder" })];
  assert.equal(nameRunAround(tagged, 0, 6, "coffee grinder"), null);
  const commented = [T("coffee "), T("grinder", { cmt: ["c1"] })];
  assert.equal(nameRunAround(commented, 0, 6, "coffee grinder"), null);
  const linked = [T("coffee "), T("grinder", { href: "https://e.x/" })];
  assert.equal(nameRunAround(linked, 0, 6, "coffee grinder"), null);
  assert.equal(nameRunAround([T("coffee\ngrinder")], 0, 6, "coffee grinder"), null);
  const bold = [T("coffee "), T("grinder", { b: true })];
  assert.deepEqual(nameRunAround(bold, 0, 6, "coffee grinder"), { from: 0, to: 14 }, "formatting is not an edge");
  assert.equal(nameRunAround([T("coffee"), T(" grinder", { tag: "t:prop:x" })], 0, 6, "coffee grinder"), null);
});

test("a selection that is not plain untagged text never runs on", () => {
  const cell = [T("coffee ", { tag: "t:prop:coffee" }), T("grinder")];
  assert.equal(nameRunAround(cell, 0, 6, "coffee grinder"), null);
});

const CAST = "t:cast:Maya";
const KITCHEN = "t:location:Maya's kitchen";
const stacked = (text: string, ids: readonly string[], marks: Marks = {}): Run => T(text, withTagStack(marks, ids));
const NESTED = [T("at "), stacked("Maya", [KITCHEN, CAST]), stacked("'s kitchen", [KITCHEN]), T(" now")];
const spanAt = (cell: readonly Run[], at: number): TaggedSpan => {
  const span = taggedSpanAt(cell, at);
  assert.ok(span);
  return span;
};
const change = (cell: readonly Run[], span: TaggedSpan, id: string, name: string | null): Run[] => {
  const changed = changeTaggedSpan(cell, span, id, name);
  assert.ok(changed);
  return changed;
};

test("the tag at a caret is the one the caret is in or touches, the one before it first", () => {
  const cell = [T("a "), T("Maya", { tag: CAST }), T("'s kitchen")];
  const maya = { from: 2, to: 6, depth: 0, id: CAST };
  assert.deepEqual(taggedSpanAt(cell, 4), maya);
  assert.deepEqual(taggedSpanAt(cell, 2), maya, "right before the tag");
  assert.deepEqual(taggedSpanAt(cell, 6), maya, "right after the tag");
  assert.equal(taggedSpanAt(cell, 1), null);
  assert.equal(taggedSpanAt(cell, 9), null);
  const twin = [T("mug", { tag: "t:prop:mug" }), T("cup", { tag: "t:prop:cup" })];
  assert.deepEqual(taggedSpanAt(twin, 3), { from: 0, to: 3, depth: 0, id: "t:prop:mug" });
});

test("the tag at a caret is the innermost one, and a whole tag is found by its exact extent", () => {
  assert.deepEqual(taggedSpanAt(NESTED, 5), { from: 3, to: 7, depth: 1, id: CAST });
  assert.deepEqual(taggedSpanAt(NESTED, 10), { from: 3, to: 17, depth: 0, id: KITCHEN });
  assert.deepEqual(taggedSpanCovering(NESTED, 3, 17), { from: 3, to: 17, depth: 0, id: KITCHEN });
  assert.deepEqual(taggedSpanCovering(NESTED, 3, 7), { from: 3, to: 7, depth: 1, id: CAST });
  assert.equal(taggedSpanCovering(NESTED, 2, 7), null);
  assert.equal(taggedSpanCovering(NESTED, 3, 6), null);
  assert.equal(taggedSpanCovering(NESTED, 0, 2), null);
});

test("two mentions of one item in a cell are separate tags, and changing one leaves the other", () => {
  const cell = [T("mug", { tag: "t:prop:mug" }), T(" and "), T("mug", { tag: "t:prop:mug" })];
  const first = spanAt(cell, 1);
  assert.deepEqual(first, { from: 0, to: 3, depth: 0, id: "t:prop:mug" });
  const changed = change(cell, first, "t:sound:mug", null);
  assert.deepEqual(changed, [T("mug", { tag: "t:sound:mug" }), T(" and "), T("mug", { tag: "t:prop:mug" })]);
});

test("a change that keeps the words keeps their formatting, comment and inner tags", () => {
  const cell = [T("see "), T("Pen", { tag: "t:gear:Pentax K1000", b: true, cmt: ["c1"] }), T("tax K1000", { tag: "t:gear:Pentax K1000", cmt: ["c1"] }), T(".")];
  const changed = change(cell, spanAt(cell, 6), "t:prop:Pentax K1000", null);
  assert.deepEqual(changed, [T("see "), T("Pen", { tag: "t:prop:Pentax K1000", b: true, cmt: ["c1"] }), T("tax K1000", { tag: "t:prop:Pentax K1000", cmt: ["c1"] }), T(".")]);
  const outer = change(NESTED, spanAt(NESTED, 10), "t:sound:Maya's kitchen", null);
  assert.deepEqual(outer, [T("at "), stacked("Maya", ["t:sound:Maya's kitchen", CAST]), stacked("'s kitchen", ["t:sound:Maya's kitchen"]), T(" now")]);
  const inner = change(NESTED, spanAt(NESTED, 5), "t:prop:Maya", null);
  assert.deepEqual(inner, [T("at "), stacked("Maya", [KITCHEN, "t:prop:Maya"]), stacked("'s kitchen", [KITCHEN]), T(" now")]);
});

test("a rewriting change writes the name with the first word's marks, as tagging does", () => {
  const cell = [T("hear the "), T("Rain", { tag: "t:sound:rain on umbrella", i: true, cmt: ["c1"] }), T(" fall")];
  const changed = change(cell, spanAt(cell, 10), "t:prop:rain on umbrella", "rain on umbrella");
  assert.equal(projection(changed), "hear the rain on umbrella fall");
  assert.equal(toHtml(changed), toHtml([T("hear the "), T("rain on umbrella", { tag: "t:prop:rain on umbrella", i: true, cmt: ["c1"] }), T(" fall")]));
});

test("a change that would rewrite a tag holding another tag, or put a tag inside its own item, is refused", () => {
  assert.equal(changeTaggedSpan(NESTED, spanAt(NESTED, 10), "t:prop:kitchen", "kitchen"), null);
  assert.equal(changeTaggedSpan(NESTED, spanAt(NESTED, 5), KITCHEN, null), null);
  assert.equal(changeTaggedSpan(NESTED, spanAt(NESTED, 10), CAST, null), null);
  assert.equal(changeTaggedSpan(NESTED, { from: 3, to: 17, depth: 0, id: CAST }, "t:prop:x", null), null, "a stale span changes nothing");
});

test("a span that is only part of the found tag changes nothing", () => {
  const cell = [T("catcat", { tag: "t:prop:cat" })];
  assert.equal(changeTaggedSpan(cell, { from: 3, to: 6, depth: 0, id: "t:prop:cat" }, "t:sound:cat", null), null);
  assert.equal(changeTaggedSpan(cell, { from: 0, to: 3, depth: 0, id: "t:prop:cat" }, "t:sound:cat", null), null);
  assert.deepEqual(tagChangeBlock(cell, { from: 3, to: 6, depth: 0, id: "t:prop:cat" }, "t:sound:cat", null), { reason: "stale" });
});

const LOC = "t:location:Maya's drip kitchen", NOISE = "t:sound:kitchen noise", DROP = "t:sound:drip drop";
const DRIPS = [T("in "), stacked("Maya's ", [LOC]), stacked("drip", [LOC, NOISE, DROP]), stacked(" kitchen", [LOC, NOISE]), T(" now")];

test("a rewrite is refused under a ruled tag at any depth above, and over a tag at any depth below", () => {
  const drip = spanAt(DRIPS, 12);
  assert.deepEqual(drip, { from: 10, to: 14, depth: 2, id: DROP });
  assert.deepEqual(tagChangeBlock(DRIPS, drip, "t:prop:drip drop", "drip drop"), { reason: "around", id: LOC });
  assert.equal(changeTaggedSpan(DRIPS, drip, "t:prop:drip drop", "drip drop"), null);
  assert.equal(tagChangeBlock(DRIPS, drip, "t:vfx:drip drop", null), null, "keeping the words is fine under a ruled tag");
  const location = taggedSpanCovering(DRIPS, 3, 22);
  assert.ok(location);
  assert.deepEqual(tagChangeBlock(DRIPS, location, "t:prop:kitchen", "kitchen"), { reason: "inside", id: NOISE });
  const deep = [T("at "), stacked("Maya", ["t:sound:noise", "t:vfx:steam", "t:cast:Maya"]), stacked("'s steam", ["t:sound:noise", "t:vfx:steam"]), stacked(" kitchen", ["t:sound:noise"])];
  const outer = taggedSpanCovering(deep, 3, 23);
  assert.ok(outer);
  assert.deepEqual(tagChangeBlock(deep, outer, "t:gear:noise", "noise"), { reason: "inside", id: "t:vfx:steam" });
  assert.equal(changeTaggedSpan(deep, outer, "t:gear:noise", "noise"), null);
});

test("a tag can't move inside the same item, and a ruled tag can't keep words that differ from its name", () => {
  const cell = [T("hear "), stacked("Maya", ["t:sound:Maya", "t:cast:Maya"]), stacked(" sighs", ["t:sound:Maya"])];
  assert.deepEqual(tagChangeBlock(cell, spanAt(cell, 6), "t:sound:Maya", null), { reason: "same-item", id: "t:sound:Maya" });
  assert.equal(changeTaggedSpan(cell, spanAt(cell, 6), "t:sound:Maya", null), null);
  const mugs = [T("the "), T("mugs", { tag: "t:sound:clink" })];
  assert.deepEqual(tagChangeBlock(mugs, spanAt(mugs, 6), "t:prop:blue mug", null), { reason: "words" });
  assert.equal(changeTaggedSpan(mugs, spanAt(mugs, 6), "t:prop:blue mug", null), null);
  assert.equal(tagChangeBlock(mugs, spanAt(mugs, 6), "t:prop:Mugs", null), null, "letter case alone is fine");
});

test("a change that would join a touching tag of the same item at the same depth is refused", () => {
  const hats = [T("see "), T("hat", { tag: "t:prop:hat" }), T("hat", { tag: "t:sound:hat" }), T(" here")];
  const second = spanAt(hats, 8);
  assert.deepEqual(second, { from: 7, to: 10, depth: 0, id: "t:sound:hat" });
  assert.deepEqual(tagChangeBlock(hats, second, "t:prop:hat", null), { reason: "joins", id: "t:prop:hat" });
  assert.equal(changeTaggedSpan(hats, second, "t:prop:hat", null), null);
  const before = [T("hat", { tag: "t:sound:hat" }), T("hat", { tag: "t:prop:hat", cmt: ["c1"] })];
  assert.deepEqual(tagChangeBlock(before, spanAt(before, 1), "t:prop:hat", null), { reason: "joins", id: "t:prop:hat" });
  const boom = [T("boom", { tag: "t:sound:boom" }), T("hat", { tag: "t:prop:hat" })];
  assert.deepEqual(tagChangeBlock(boom, spanAt(boom, 1), "t:prop:hat", "hat"), { reason: "joins", id: "t:prop:hat" });
  assert.equal(changeTaggedSpan(boom, spanAt(boom, 1), "t:prop:hat", "hat"), null);
  const apart = [T("hat", { tag: "t:sound:hat" }), T(" "), T("hat", { tag: "t:prop:hat" })];
  assert.equal(tagChangeBlock(apart, spanAt(apart, 1), "t:prop:hat", null), null, "a space between them keeps them apart");
});

test("a rewrite is refused unless the words it leaves match the target item's name", () => {
  const cell = [T("the "), T("cap", { tag: "t:sound:clink" }), T(" now")];
  const span = spanAt(cell, 5);
  assert.deepEqual(tagChangeBlock(cell, span, "t:prop:blue mug", "red cap"), { reason: "words" });
  assert.equal(changeTaggedSpan(cell, span, "t:prop:blue mug", "red cap"), null);
  assert.deepEqual(tagChangeBlock(cell, span, "t:prop:blue mug", ""), { reason: "words" });
  assert.equal(changeTaggedSpan(cell, span, "t:prop:blue mug", ""), null);
  const zw = "blue" + String.fromCharCode(0x200b) + " mug";
  assert.deepEqual(tagChangeBlock(cell, span, "t:prop:" + zw, zw), { reason: "words" }, "cleaning would leave words unequal to the name");
  assert.equal(changeTaggedSpan(cell, span, "t:prop:" + zw, zw), null);
  assert.equal(projection(change(cell, span, "t:prop:blue mug", "blue mug")), "the blue mug now");
});

const PICTURE: Run = { atom: "image", ref: { sha256: "ab".repeat(32) }, text: "", marks: {} };
const VIDEO: Run = { atom: "video", href: "https://youtu.be/abc", host: "youtu.be", text: "", marks: {} };

for (const [kind, media] of [["picture", PICTURE], ["video", VIDEO]] as const) {
  test(`in a box with a ${kind} a change and a rewrite leave the ${kind} where it was`, () => {
    const cell = [media, T("see "), T("Lamp", { tag: "t:prop:Lamp" }), T(" and "), media, T("hear "), T("Rain", { tag: "t:sound:rain on umbrella" })];
    const lamp = spanAt(cell, 7);
    assert.deepEqual(lamp, { from: 5, to: 9, depth: 0, id: "t:prop:Lamp" });
    const changed = change(cell, lamp, "t:gear:Lamp", null);
    assert.deepEqual(changed, [media, T("see "), T("Lamp", { tag: "t:gear:Lamp" }), T(" and "), media, T("hear "), T("Rain", { tag: "t:sound:rain on umbrella" })]);
    const rain = spanAt(cell, 21);
    assert.deepEqual(rain, { from: 20, to: 24, depth: 0, id: "t:sound:rain on umbrella" });
    const rewritten = change(cell, rain, "t:prop:rain on umbrella", "rain on umbrella");
    assert.deepEqual(rewritten, [media, T("see "), T("Lamp", { tag: "t:prop:Lamp" }), T(" and "), media, T("hear "), T("rain on umbrella", { tag: "t:prop:rain on umbrella" })]);
  });

  test(`a tag that runs on past a ${kind} can't change, and a change can't join a tag across one`, () => {
    const split = [T("cu", { tag: "t:prop:cup" }), media, T("p", { tag: "t:prop:cup" }), T(" now")];
    for (const at of [1, 3]) {
      const span = spanAt(split, at);
      assert.deepEqual(tagChangeBlock(split, span, "t:sound:cup", null), { reason: "media" });
      assert.equal(changeTaggedSpan(split, span, "t:sound:cup", null), null);
    }
    const hats = [T("hat", { tag: "t:prop:hat" }), media, T("hat", { tag: "t:sound:hat" }), T(" here")];
    assert.deepEqual(tagChangeBlock(hats, spanAt(hats, 5), "t:prop:hat", null), { reason: "joins", id: "t:prop:hat" });
    assert.equal(changeTaggedSpan(hats, spanAt(hats, 5), "t:prop:hat", null), null);
    const apart = [T("hat", { tag: "t:prop:hat" }), media, T(" "), T("hat", { tag: "t:sound:hat" })];
    assert.equal(tagChangeBlock(apart, spanAt(apart, 6), "t:prop:hat", null), null, "a space after the " + kind + " keeps them apart");
  });
}

test("the same item is found by category and folded name, not only the exact id", () => {
  const cell = [T("hear "), stacked("Maya", ["t:sound:maya", "t:cast:Maya"]), stacked(" sighs", ["t:sound:maya"])];
  assert.deepEqual(tagChangeBlock(cell, spanAt(cell, 6), "t:sound:Maya", null), { reason: "same-item", id: "t:sound:Maya" });
  assert.equal(changeTaggedSpan(cell, spanAt(cell, 6), "t:sound:Maya", null), null);
});
