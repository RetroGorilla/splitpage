import { test } from "node:test";
import assert from "node:assert/strict";
import { RULED_TAG_CATEGORY_IDS, TAG_CATEGORY_IDS, isRuledTagCategory } from "../../../src/core/document/tags.ts";
import { renameTagWords } from "../../../src/core/production/tag-rename.ts";
import type { TagRenameCell } from "../../../src/core/production/tag-rename.ts";
import { retagCell } from "../../../src/core/production/tags.ts";
import { toHtml } from "../../../src/core/text/html.ts";
import { normalizeCell } from "../../../src/core/text/runs.ts";
import type { Marks, Run } from "../../../src/core/text/runs.ts";
import { T, cue, mapDecoder, plainTextOf, readersOver, tag } from "./cells.ts";

const cells = mapDecoder();
const readers = readersOver(cells);

function renamed(cell: readonly Run[], cat: string, from: string, to: string): TagRenameCell {
  const out = renameTagWords(normalizeCell(cell), cat, from, to);
  if ("blocked" in out) throw new Error("refused: " + JSON.stringify(out.blocked));
  return out;
}

function nested(outer: string, inner: string, text: string, marks?: Marks): Run {
  return T(text, Object.assign({ tag: outer, innerTags: [inner] }, marks || {}));
}

function soundTwin(cell: readonly Run[], from: string, to: string): string {
  const html = retagCell(cells.html(cell), "sound", from, "t:sound:" + to, readers);
  assert.match(html, new RegExp('data-tag-name="' + to + '"'));
  return plainTextOf(html);
}

test("the ruled categories are Prop, Location, Cast and Gear; Music/SFX and VFX are free", () => {
  assert.deepEqual([...RULED_TAG_CATEGORY_IDS].sort(), ["cast", "gear", "location", "prop"]);
  assert.deepEqual(TAG_CATEGORY_IDS.filter(isRuledTagCategory), ["prop", "location", "cast", "gear"]);
  assert.equal(isRuledTagCategory("sound"), false);
  assert.equal(isRuledTagCategory("vfx"), false);
  assert.equal(isRuledTagCategory("Prop"), false);
});

test("a rename rewrites every mention's words to the new name and counts them", () => {
  const cell = [T("Pour "), tag("prop", "mug", "the mug"), T(" and "), tag("prop", "Mug", "mug"), T(".")];
  const out = renamed(cell, "prop", "mug", "blue mug");
  assert.deepEqual(out.cell, normalizeCell([T("Pour "), tag("prop", "blue mug"), T(" and "), tag("prop", "blue mug"), T(".")]));
  assert.equal(out.updated, 2);
  assert.equal(soundTwin([T("Pour "), tag("sound", "mug", "the mug")], "mug", "blue mug"), "Pour the mug", "a sound keeps its words");
});

test("a mention that differs from the new name only in letter case stays as typed", () => {
  const out = renamed([tag("prop", "mug", "BLUE  MUG"), T(" "), tag("prop", "mug", "the mug")], "prop", "mug", "blue mug");
  assert.deepEqual(out.cell, normalizeCell([tag("prop", "blue mug", "BLUE  MUG"), T(" "), tag("prop", "blue mug")]));
  assert.equal(out.updated, 1);
  assert.equal(soundTwin([tag("sound", "mug", "BLUE  MUG")], "mug", "blue mug"), "BLUE  MUG");
});

test("a rename that changes only letter case relabels and rewrites no words", () => {
  const out = renamed([tag("prop", "blue mug", "the red mug")], "prop", "blue mug", "Blue Mug");
  assert.deepEqual(out.cell, normalizeCell([tag("prop", "Blue Mug", "the red mug")]));
  assert.equal(out.updated, 0);
  assert.equal(soundTwin([tag("sound", "blue mug", "the red mug")], "blue mug", "Blue Mug"), "the red mug");
});

test("a merge writes the kept item's spelling into every mention and leaves the kept item's own mentions", () => {
  const cell = [tag("prop", "cup", "a cup"), T(", "), tag("prop", "blue mug", "BLUE MUG"), T(", "), tag("prop", "Cup", "cup")];
  const out = renamed(cell, "prop", "cup", "blue mug");
  assert.deepEqual(out.cell, normalizeCell([tag("prop", "blue mug"), T(", "), tag("prop", "blue mug", "BLUE MUG"), T(", "), tag("prop", "blue mug")]));
  assert.equal(out.updated, 2);
  assert.equal(soundTwin([tag("sound", "cup", "a cup")], "cup", "blue mug"), "a cup");
});

test("B11: merging a tag into the same-category tag around it drops the inner label and keeps the words", () => {
  const cell = [tag("prop", "blue mug", "blue "), nested("t:prop:blue mug", "t:prop:mug", "mug"), T(" here")];
  const out = renamed(cell, "prop", "mug", "blue mug");
  assert.deepEqual(out.cell, normalizeCell([tag("prop", "blue mug", "blue mug"), T(" here")]));
  assert.equal(out.updated, 0);
  const html = toHtml(out.cell);
  cells.put(html, out.cell);
  assert.deepEqual(readers.tagsInField(html), [{ catId: "prop", name: "blue mug", text: "blue mug" }], "one label, counted once");
  const sound = [tag("sound", "rain storm", "rain "), nested("t:sound:rain storm", "t:sound:storm", "storm")];
  assert.equal(soundTwin(sound, "storm", "rain storm"), "rain storm", "a sound keeps its words");
});

test("merging an outer tag into the same item inside it keeps one label over the kept name", () => {
  const cell = [tag("prop", "cup", "the "), nested("t:prop:cup", "t:prop:blue mug", "blue mug")];
  const out = renamed(cell, "prop", "cup", "blue mug");
  assert.deepEqual(out.cell, normalizeCell([tag("prop", "blue mug")]));
  assert.equal(out.updated, 1);
});

test("renaming an outer item keeps an inner label whose words are in the new name, on those words", () => {
  const cell = [T("In "), nested("t:location:Maya's kitchen", "t:cast:Maya", "Maya"), tag("location", "Maya's kitchen", "'s kitchen")];
  const out = renamed(cell, "location", "Maya's kitchen", "the kitchen of MAYA");
  assert.deepEqual(out.cell, normalizeCell([T("In "), tag("location", "the kitchen of MAYA", "the kitchen of "), nested("t:location:the kitchen of MAYA", "t:cast:Maya", "MAYA")]));
  assert.equal(out.updated, 1);
  const sound = [nested("t:sound:Maya's song", "t:cast:Maya", "Maya"), tag("sound", "Maya's song", "'s song")];
  assert.equal(soundTwin(sound, "maya's song", "the song"), "Maya's song", "a sound keeps its words and its inner label");
});

test("renaming an outer item is refused, naming the inner label, when the inner words are not in the new name", () => {
  const cell = [nested("t:location:Maya's kitchen", "t:cast: Maya ", "Maya"), tag("location", "Maya's kitchen", "'s kitchen")];
  assert.deepEqual(renameTagWords(normalizeCell(cell), "location", "maya's kitchen", "the kitchen"), { blocked: { cat: "cast", name: "Maya" } });
  assert.deepEqual(renameTagWords(normalizeCell(cell), "location", "maya's kitchen", "May's kitchen"), { blocked: { cat: "cast", name: "Maya" } });
});

const hall = [nested("t:location:Al's hall", "t:cast:Al", "Al"), tag("location", "Al's hall", "'s hall")];

test("an inner label goes on its words as a whole word, not on the same letters inside another word", () => {
  const out = renamed(hall, "location", "Al's hall", "Hall of Al");
  assert.deepEqual(out.cell, normalizeCell([tag("location", "Hall of Al", "Hall of "), nested("t:location:Hall of Al", "t:cast:Al", "Al")]));
  const first = renamed(hall, "location", "Al's hall", "Al in the hall");
  assert.deepEqual(first.cell, normalizeCell([nested("t:location:Al in the hall", "t:cast:Al", "Al"), tag("location", "Al in the hall", " in the hall")]));
  const before = renamed(hall, "location", "Al's hall", "the al hall of Al");
  assert.deepEqual(before.cell, normalizeCell([tag("location", "the al hall of Al", "the "), nested("t:location:the al hall of Al", "t:cast:Al", "al"),
    tag("location", "the al hall of Al", " hall of Al")]));
});

test("without a whole word an inner label goes on words that start a word; otherwise the rename is refused", () => {
  const kitchen = [nested("t:location:Maya's kitchen", "t:cast:Maya", "Maya"), tag("location", "Maya's kitchen", "'s kitchen")];
  const out = renamed(kitchen, "location", "Maya's kitchen", "Mayas kitchen");
  assert.deepEqual(out.cell, normalizeCell([nested("t:location:Mayas kitchen", "t:cast:Maya", "Maya"), tag("location", "Mayas kitchen", "s kitchen")]));
  assert.deepEqual(renameTagWords(normalizeCell(hall), "location", "al's hall", "Small room"), { blocked: { cat: "cast", name: "Al" } });
  assert.deepEqual(renameTagWords(normalizeCell(hall), "location", "al's hall", "Hall"), { blocked: { cat: "cast", name: "Al" } });
});

test("two inner labels each take their own place in the new name, in any order", () => {
  const outer = "t:location:Tom and Maya's house";
  const cell = [nested(outer, "t:cast:Tom", "Tom"), tag("location", "Tom and Maya's house", " and "), nested(outer, "t:cast:Maya", "Maya"),
    tag("location", "Tom and Maya's house", "'s house")];
  const out = renamed(cell, "location", "tom and maya's house", "Maya and Tom's place");
  const to = "t:location:Maya and Tom's place";
  assert.deepEqual(out.cell, normalizeCell([nested(to, "t:cast:Maya", "Maya"), tag("location", "Maya and Tom's place", " and "),
    nested(to, "t:cast:Tom", "Tom"), tag("location", "Maya and Tom's place", "'s place")]));
});

test("renaming an inner item rewrites its words inside the outer mention; the outer keeps its name", () => {
  const cell = [nested("t:location:Maya's kitchen", "t:cast:Maya", "Maya"), tag("location", "Maya's kitchen", "'s kitchen")];
  const out = renamed(cell, "cast", "maya", "Maya Lee");
  assert.deepEqual(out.cell, normalizeCell([nested("t:location:Maya's kitchen", "t:cast:Maya Lee", "Maya Lee"), tag("location", "Maya's kitchen", "'s kitchen")]));
  assert.equal(out.updated, 1);
});

test("a ruled tag inside a free tag gets the new words and the free tag keeps its name", () => {
  const cell = [tag("sound", "kettle whistle", "the "), nested("t:sound:kettle whistle", "t:prop:kettle", "kettle"), tag("sound", "kettle whistle", " whistles")];
  const out = renamed(cell, "prop", "kettle", "Copper kettle");
  assert.deepEqual(out.cell, normalizeCell([tag("sound", "kettle whistle", "the "), nested("t:sound:kettle whistle", "t:prop:Copper kettle", "Copper kettle"),
    tag("sound", "kettle whistle", " whistles")]));
});

test("the new words take the mention's first character's formatting", () => {
  const cell = [tag("prop", "mug", "th", { b: true, i: true }), tag("prop", "mug", "e mug", { u: true })];
  const out = renamed(cell, "prop", "mug", "blue mug");
  assert.deepEqual(out.cell, normalizeCell([tag("prop", "blue mug", "blue mug", { b: true, i: true })]));
  const sound = [tag("sound", "mug", "th", { b: true }), tag("sound", "mug", "e mug", { u: true })];
  assert.equal(soundTwin(sound, "mug", "blue mug"), "the mug");
});

test("a link, a comment and a direction that covered the mention cover the new words", () => {
  const marks: Marks = { href: "https://example.com/", cmt: ["c1", "c2"], dir: true };
  const cell = [T("see ", { cmt: ["c1"] }), tag("prop", "mug", "the mug", marks), T(" now", { cmt: ["c1"] })];
  const out = renamed(cell, "prop", "mug", "Blue mug");
  assert.deepEqual(out.cell, normalizeCell([T("see ", { cmt: ["c1"] }), tag("prop", "Blue mug", "Blue mug", marks), T(" now", { cmt: ["c1"] })]));
  assert.equal(soundTwin([tag("sound", "mug", "the mug", marks)], "mug", "Blue mug"), "the mug");
});

test("a cell holding a picture or a video card keeps it through the rewrite", () => {
  const video: Run = { atom: "video", href: "https://example.com/clip.mp4", host: "example.com", text: "", marks: {} };
  const out = renamed([tag("prop", "mug", "the mug"), T(" "), video], "prop", "mug", "blue mug");
  assert.deepEqual(out.cell, normalizeCell([tag("prop", "blue mug"), T(" "), video]));
});

test("a sound's cue line is still rewritten by its own path, exactly as before", () => {
  const cued = cells.html([cue("SFX: door slam"), T("\nThen "), tag("sound", "Door slam", "the slam")]);
  assert.equal(retagCell(cued, "sound", "door slam", "t:sound:Door bang", readers),
    toHtml([cue("SFX: Door bang"), T("\nThen "), tag("sound", "Door bang", "the slam")]));
});

test("a cell without the item is returned unchanged", () => {
  const cell = normalizeCell([T("x "), tag("prop", "kettle"), T(" "), tag("gear", "mug")]);
  assert.deepEqual(renamed(cell, "prop", "mug", "cup"), { cell: cell, updated: 0 });
});
