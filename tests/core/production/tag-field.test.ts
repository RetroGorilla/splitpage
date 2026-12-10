import { test } from "node:test";
import assert from "node:assert/strict";
import { compareTagSuggestions, rankTagSuggestions, tagMatchGroup, tagPickOutcome } from "../../../src/core/production/tag-field.ts";

type Item = { cat: string; name: string; mentions: number; recent?: number };

const item = (cat: string, name: string, mentions = 0, recent = 0): Item => ({ cat, name, mentions, recent });
const names = (items: readonly Item[], query: string, limit = 6) => rankTagSuggestions(items, query, limit).map(r => r.item.name);

test("each match group is found and ordered same, word start, inside, near", () => {
  const items = [item("prop", "smugness"), item("prop", "mugs rack"), item("prop", "blue mug"), item("prop", "mug")];
  assert.equal(tagMatchGroup("mug", "Mug"), "same");
  assert.equal(tagMatchGroup("blue mug", "mug"), "word");
  assert.equal(tagMatchGroup("mug rack", "mug"), "word");
  assert.equal(tagMatchGroup("Maya's kitchen", "kit"), "word");
  assert.equal(tagMatchGroup("smugness", "mug"), "inside");
  assert.equal(tagMatchGroup("coffee", "mug"), null);
  assert.deepEqual(names(items, "mug"), ["mug", "blue mug", "mugs rack", "smugness"]);
});

test("a near match catches a plural: mugs finds mug and blue mug", () => {
  assert.equal(tagMatchGroup("mug", "mugs"), "near");
  assert.equal(tagMatchGroup("blue mug", "mugs"), "near");
  assert.equal(tagMatchGroup("cup", "cups"), "near");
  assert.equal(tagMatchGroup("ox", "oxen"), null, "words under three letters never near-match");
  assert.deepEqual(names([item("prop", "toothpick"), item("prop", "blue mug")], "mugs"), ["blue mug"]);
});

test("within a group, items in the script come first, then recent ones, then by count, then shorter, then A to Z", () => {
  const items = [
    item("prop", "mug rack"), item("prop", "mug tree", 0, 5), item("prop", "mug b", 1),
    item("prop", "mug a", 3), item("prop", "mug cc"), item("prop", "mug c")
  ];
  assert.deepEqual(names(items, "mug"), ["mug a", "mug b", "mug tree", "mug c", "mug cc", "mug rack"]);
  assert.ok(compareTagSuggestions(item("prop", "zebra", 1), item("prop", "apple", 0, 9)) < 0, "in the script beats recent");
});

test("the list stops at the limit, and an empty query lists only items in the script or tagged recently", () => {
  const many = Array.from({ length: 9 }, (_, i) => item("gear", "lens " + i, i));
  assert.equal(names(many, "lens").length, 6);
  assert.deepEqual(names([item("prop", "kettle"), item("prop", "cup", 2), item("cast", "Sam", 0, 1)], " "), ["cup", "Sam"]);
});

test("the shared tie-break is today's completion order: more mentions, then the shorter name, then A to Z", () => {
  const order = [item("prop", "bb", 1), item("prop", "a", 2), item("prop", "aa", 1), item("prop", "c", 1)].sort(compareTagSuggestions);
  assert.deepEqual(order.map(i => i.name), ["a", "c", "aa", "bb"]);
});

test("each outcome kind: same words, letter case only, rewrite, and words that stay for Music/SFX and VFX", () => {
  assert.equal(tagPickOutcome("tripod", "gear", "tripod"), "same");
  assert.equal(tagPickOutcome("Red Mug", "prop", "Red mug"), "case-only");
  assert.equal(tagPickOutcome("mugs", "prop", "blue mug"), "rewrite");
  assert.equal(tagPickOutcome("She", "cast", "Maya Lopez"), "rewrite");
  assert.equal(tagPickOutcome("Rain", "sound", "rain on umbrella"), "free");
  assert.equal(tagPickOutcome("flare", "vfx", "lens flare"), "free");
});

test("a Music/SFX twin of a ruled item never rewrites", () => {
  assert.equal(tagPickOutcome("Kettle whistle", "prop", "kettle"), "rewrite");
  assert.equal(tagPickOutcome("Kettle whistle", "sound", "kettle"), "free");
});
