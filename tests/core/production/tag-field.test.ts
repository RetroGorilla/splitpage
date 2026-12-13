import { test } from "node:test";
import assert from "node:assert/strict";
import { compareTagSuggestions, rankTagSuggestions, tagChangeOutcome, tagMatchGroup, tagPickOutcome, typedTagList } from "../../../src/core/production/tag-field.ts";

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

test("the list stops at the limit", () => {
  const many = Array.from({ length: 9 }, (_, i) => item("gear", "lens " + i, i));
  assert.equal(names(many, "lens").length, 6);
});

test("an empty query suggests nothing, not even items in the script", () => {
  const items = [item("prop", "kettle"), item("prop", "cup", 2), item("cast", "Sam", 0, 1)];
  assert.deepEqual(names(items, ""), []);
  assert.deepEqual(names(items, "  "), []);
});

test("a match inside a name needs three letters typed; word starts and near matches need fewer", () => {
  const items = [item("prop", "smugness", 4), item("prop", "ugly vase"), item("prop", "mug")];
  assert.deepEqual(names(items, "ug"), ["ugly vase"], "two letters find a word start, never the middle of smugness");
  assert.equal(tagMatchGroup("smugness", "ug"), null);
  assert.equal(tagMatchGroup("smugness", "mug"), "inside");
  assert.deepEqual(names(items, "mug"), ["mug", "smugness"]);
  assert.deepEqual(names([item("prop", "mug")], "mugs"), ["mug"], "a near match stays");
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

const shown = (list: ReturnType<typeof typedTagList<Item>>) =>
  list.rows.map((row, i) => (i === list.hi ? ">" : "") + (row.kind === "item" ? row.item.name : "new " + row.name));

test("the typed list ranks like the field, highlights the first item and ends with a New row", () => {
  const items = [item("prop", "smugness"), item("prop", "blue mug", 2), item("prop", "mug rack")];
  assert.deepEqual(shown(typedTagList(items, "mug", 6)), [">blue mug", "mug rack", "smugness", "new mug"]);
  assert.deepEqual(shown(typedTagList(items, "blu", 6)), [">blue mug", "new blu"]);
});

test("the typed list offers the whole phrase before matches for just one word", () => {
  const coffee = item("prop", "coffee", 30);
  assert.deepEqual(shown(typedTagList([coffee], "coffee grinder", 6)), [">new coffee grinder", "coffee"]);
  assert.deepEqual(shown(typedTagList([coffee, item("prop", "coffee grinder brush")], "coffee grinder", 6)),
    [">coffee grinder brush", "new coffee grinder", "coffee"]);
  assert.deepEqual(shown(typedTagList([coffee, item("prop", "Coffee Grinder")], "coffee grinder", 6)),
    [">Coffee Grinder", "coffee"]);
});

test("the typed list highlights an exact name, letter case aside, and then has no New row", () => {
  const items = [item("prop", "Blue mug rack", 3), item("prop", "Blue Mug")];
  assert.deepEqual(shown(typedTagList(items, "blue  mug", 6)), [">Blue Mug", "Blue mug rack"]);
});

test("the typed list with no match is only the New row, highlighted, with the typed words trimmed", () => {
  assert.deepEqual(shown(typedTagList([item("prop", "kettle")], "coffee grinder ", 6)), [">new coffee grinder"]);
  assert.deepEqual(shown(typedTagList([], "x", 6)), [">new x"]);
});

test("the typed list is empty when nothing is typed, and keeps the limit before its New row", () => {
  assert.deepEqual(typedTagList([item("prop", "cup", 2)], " ", 6), { rows: [], hi: -1 });
  const many = Array.from({ length: 9 }, (_, i) => item("gear", "lens " + i, i));
  const list = typedTagList(many, "len", 6);
  assert.equal(list.rows.length, 7);
  assert.deepEqual(list.rows[6], { kind: "new", name: "len" });
});

test("changing a tag: the same item is no change, whatever the letter case", () => {
  const gear = { cat: "gear", name: "Pentax K1000" };
  assert.equal(tagChangeOutcome("Pentax K1000", gear, "gear", "Pentax K1000"), "unchanged");
  assert.equal(tagChangeOutcome("Pentax K1000", gear, "gear", "pentax  k1000"), "unchanged");
});

test("changing a tag's category keeps the words when they already read as the name, or the category never rewrites", () => {
  const gear = { cat: "gear", name: "Pentax K1000" };
  assert.equal(tagChangeOutcome("Pentax K1000", gear, "prop", "Pentax K1000"), "keep-words");
  assert.equal(tagChangeOutcome("pentax k1000", gear, "prop", "Pentax K1000"), "keep-words", "letter case only");
  assert.equal(tagChangeOutcome("the old camera", { cat: "sound", name: "Pentax K1000" }, "vfx", "Pentax K1000"), "keep-words");
});

test("changing a tag into Cast, Prop, Gear or Location rewrites words that read differently from the name", () => {
  const rain = { cat: "sound", name: "rain on umbrella" };
  assert.equal(tagChangeOutcome("Rain", rain, "prop", "rain on umbrella"), "rewrite");
  for (const cat of ["cast", "gear", "location"]) assert.equal(tagChangeOutcome("Rain", rain, cat, "rain on umbrella"), "rewrite");
  assert.equal(tagChangeOutcome("Rain", rain, "vfx", "rain on umbrella"), "keep-words");
});

test("moving a tag to another item rewrites only into a ruled category", () => {
  const mug = { cat: "prop", name: "mug" };
  assert.equal(tagChangeOutcome("mug", mug, "prop", "blue mug"), "rewrite");
  assert.equal(tagChangeOutcome("mug", mug, "sound", "clink"), "keep-words");
  assert.equal(tagChangeOutcome("mug", mug, "cast", "Mug"), "keep-words");
});
