import { test } from "node:test";
import assert from "node:assert/strict";
import { RULED_TAG_CATEGORY_IDS, TAG_CATEGORY_IDS, isRuledTagCategory, normalizeTagName } from "../../../src/core/document/tags.ts";
import { renameRegistryTag } from "../../../src/core/production/records.ts";
import { editedOccurrence, occurrenceNameEdit, renameTagCascade, renameTagWords } from "../../../src/core/production/tag-rename.ts";
import { implode } from "../../../src/core/text/edits.ts";
import type { TagRenameBlock, TagRenameCascade, TagRenameCell } from "../../../src/core/production/tag-rename.ts";
import { registryEntry, retagCell } from "../../../src/core/production/tags.ts";
import { toHtml } from "../../../src/core/text/html.ts";
import { normalizeCell } from "../../../src/core/text/runs.ts";
import type { Marks, Run } from "../../../src/core/text/runs.ts";
import { T, cue, mapDecoder, plainTextOf, readersOver, tag } from "./cells.ts";

const cells = mapDecoder();
const readers = readersOver(cells);

function renamed(cell: readonly Run[], cat: string, from: string, to: string): TagRenameCell {
  const out = renameTagWords(normalizeCell(cell), cat, from, to);
  if ("blocked" in out || "touching" in out) throw new Error("refused: " + JSON.stringify(out));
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

test("an edited occurrence is found by its ordinal and takes the draft's words under the mention's own labels", { timeout: 1000 }, () => {
  const cell = normalizeCell([T("In ", {}), nested("t:sound:Rain on hat", "t:prop:Hat", "hat"), T(" and ", {}), T("HAT", { tag: "t:prop:hat" })]);
  const draft = [T("Cap", { b: true }), T(" x", { tag: "t:cast:Maya" })];
  const first = editedOccurrence(cell, "prop", "Hat", 0, draft);
  assert.deepEqual(first && { from: first.from, to: first.to, words: toHtml(implode(first.words)) },
    { from: 3, to: 6, words: toHtml([T("Cap", { b: true, tag: "t:sound:Rain on hat", innerTags: ["t:prop:Hat"] }),
      T(" x", { tag: "t:sound:Rain on hat", innerTags: ["t:prop:Hat", "t:cast:Maya"] })]) });
  const second = editedOccurrence(cell, "prop", "HAT", 1, []);
  assert.deepEqual(second && [second.from, second.to, second.words], [11, 14, []]);
  assert.equal(editedOccurrence(cell, "prop", "Hat", 2, draft), null);
  assert.equal(editedOccurrence(cell, "prop", "Hat", 0, [{ atom: "video", href: "https://example.com/v", host: "example.com", text: "", marks: {} }]), null);
});

test("an edited mention proposes a name only when its words change beyond the matcher fold", { timeout: 1000 }, () => {
  assert.deepEqual(occurrenceNameEdit("the mug", "the mug", "Mug"), { name: null });
  assert.deepEqual(occurrenceNameEdit("Blue mug", "BLUE  MUG", "Blue mug"), { name: null });
  assert.deepEqual(occurrenceNameEdit("Istanbul", "İstanbul", "Istanbul"), { name: "İstanbul" });
  assert.deepEqual(occurrenceNameEdit("Mug", "", "Mug"), { name: null });
  assert.deepEqual(occurrenceNameEdit("Mug", " ", "Mug"), { refused: "blank" });
  assert.deepEqual(occurrenceNameEdit("Mug", "🧢".repeat(80), "Mug"), { name: "🧢".repeat(80) });
  assert.deepEqual(occurrenceNameEdit("Mug", "🧢".repeat(81), "Mug"), { refused: "long" });
});

test("an edited mention's no-break spaces name the item with the plain spaces the rename box holds", { timeout: 1000 }, () => {
  assert.deepEqual(occurrenceNameEdit("Hat", "Blue\xa0 mug", "Hat"), { name: "Blue  mug" });
  assert.deepEqual(occurrenceNameEdit("Hat", "\xa0Cap\xa0", "Hat"), { name: "Cap" });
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

test("a rename in a 200,000 character cell writes the new name and keeps all the text around it", { timeout: 5000 }, () => {
  const long = "word ".repeat(40000);
  for (const [before, after] of [["", " " + long], [long, ""]] as const) {
    const cell = (name: string) => normalizeCell([T(before), tag("prop", name), T(after)]);
    assert.deepEqual(renamed(cell("blue mug"), "prop", "blue mug", "red cup"), { cell: cell("red cup"), updated: 1 });
  }
});

test("a cell without the item is returned unchanged", () => {
  const cell = normalizeCell([T("x "), tag("prop", "kettle"), T(" "), tag("gear", "mug")]);
  assert.deepEqual(renamed(cell, "prop", "mug", "cup"), { cell: cell, updated: 0 });
});

type Item = { cat: string; name: string };

function cascaded(cells: readonly (readonly Run[])[], registry: readonly Item[], cat: string, from: string, to: string): TagRenameCascade {
  const out = renameTagCascade(cells, registry, cat, from, to);
  if ("blocked" in out) throw new Error("refused: " + JSON.stringify(out.blocked));
  return out;
}

function refused(cells: readonly (readonly Run[])[], registry: readonly Item[], cat: string, from: string, to: string): TagRenameBlock {
  const out = renameTagCascade(cells.map(c => normalizeCell(c)), registry, cat, from, to);
  if (!("blocked" in out)) throw new Error("not refused: " + JSON.stringify(out.steps));
  return out.blocked;
}

function deep(text: string, ...stack: string[]): Run {
  return T(text, { tag: stack[0] as string, innerTags: stack.slice(1) });
}

const KITCHEN = "t:location:Maya's kitchen";
const kitchenOf = (maya: string, rest = "'s kitchen", outer = KITCHEN): Run[] => [nested(outer, "t:cast:Maya", maya), T(rest, { tag: outer })];
const KITCHEN_ITEMS = [{ cat: "location", name: "Maya's kitchen" }, { cat: "cast", name: "Maya" }];

test("renaming an inner item renames the ruled item around it at the inner's place and keeps the inner label on the inner words", () => {
  const cells = [[T("In "), ...kitchenOf("Maya"), T(" at dawn")], [tag("cast", "Maya", "MAYA")], [T("nothing here")]].map(c => normalizeCell(c));
  const out = cascaded(cells, KITCHEN_ITEMS, "cast", "Maya", "Maya Lopez");
  const to = "t:location:Maya Lopez's kitchen";
  assert.deepEqual(out.steps, [{ cat: "location", from: "Maya's kitchen", to: "Maya Lopez's kitchen" }]);
  assert.deepEqual(out.cells[0], normalizeCell([T("In "), nested(to, "t:cast:Maya Lopez", "Maya Lopez"), T("'s kitchen", { tag: to }), T(" at dawn")]));
  assert.deepEqual(out.cells[1], normalizeCell([tag("cast", "Maya Lopez")]));
  assert.equal(out.cells[2], cells[2], "an untouched cell is handed back as it came");
  assert.equal(out.updated, 2);
});

test("the outer's letter case outside the inner words stays as typed in each mention; the new name takes the stored spelling", () => {
  const cells = [[...kitchenOf("maya", "'S KITCHEN", "t:location:MAYA'S KITCHEN")]];
  const out = cascaded(cells, [{ cat: "location", name: "Maya's Kitchen" }, { cat: "cast", name: "Maya" }], "cast", "maya", "Maya Lopez");
  assert.deepEqual(out.steps, [{ cat: "location", from: "Maya's Kitchen", to: "Maya Lopez's Kitchen" }]);
  const to = "t:location:Maya Lopez's Kitchen";
  assert.deepEqual(out.cells[0], normalizeCell([nested(to, "t:cast:Maya Lopez", "Maya Lopez"), T("'S KITCHEN", { tag: to })]));
});

test("a rename that changes only the inner's letter case changes only the outer name's letter case and rewrites no words", () => {
  const cells = [kitchenOf("Maya")];
  const out = cascaded(cells, KITCHEN_ITEMS, "cast", "Maya", "MAYA");
  assert.deepEqual(out.steps, [{ cat: "location", from: "Maya's kitchen", to: "MAYA's kitchen" }]);
  assert.equal(out.updated, 0);
  assert.deepEqual(out.cells[0], normalizeCell(kitchenOf("Maya", "'s kitchen", "t:location:MAYA's kitchen").map(r => r.marks.innerTags
    ? nested("t:location:MAYA's kitchen", "t:cast:MAYA", "Maya") : r)));
});

test("the cascade follows three levels out, each name changing at the place its inner label sits", () => {
  const garage = "t:location:Tom's van garage", van = "t:prop:Tom's van";
  const cells = [[deep("Tom", garage, van, "t:cast:Tom"), deep("'s van", garage, van), T(" garage", { tag: garage })], [deep("Tom", van, "t:cast:Tom"), T("'s van", { tag: van })]];
  const items = [{ cat: "location", name: "Tom's van garage" }, { cat: "prop", name: "Tom's van" }, { cat: "cast", name: "Tom" }];
  const out = cascaded(cells, items, "cast", "Tom", "Tom Ray");
  assert.deepEqual(out.steps, [{ cat: "prop", from: "Tom's van", to: "Tom Ray's van" }, { cat: "location", from: "Tom's van garage", to: "Tom Ray's van garage" }]);
  const g = "t:location:Tom Ray's van garage", v = "t:prop:Tom Ray's van";
  assert.deepEqual(out.cells[0], normalizeCell([deep("Tom Ray", g, v, "t:cast:Tom Ray"), deep("'s van", g, v), T(" garage", { tag: g })]));
  assert.deepEqual(out.cells[1], normalizeCell([deep("Tom Ray", v, "t:cast:Tom Ray"), T("'s van", { tag: v })]));
});

test("a free tag between the inner and the ruled outer keeps its name; the ruled outer still follows", () => {
  const loc = "t:location:Maya's rainy kitchen", rain = "t:sound:Maya's rain";
  const cells = [[deep("Maya", loc, rain, "t:cast:Maya"), deep("'s rain", loc, rain), T("y kitchen", { tag: loc })]];
  const out = cascaded(cells, [{ cat: "location", name: "Maya's rainy kitchen" }, { cat: "sound", name: "Maya's rain" }, { cat: "cast", name: "Maya" }],
    "cast", "Maya", "Mia");
  assert.deepEqual(out.steps, [{ cat: "location", from: "Maya's rainy kitchen", to: "Mia's rainy kitchen" }]);
  const to = "t:location:Mia's rainy kitchen";
  assert.deepEqual(out.cells[0], normalizeCell([deep("Mia", to, rain, "t:cast:Mia"), deep("'s rain", to, rain), T("y kitchen", { tag: to })]));
});

test("a free outer gets the new words and keeps its name, with no further step", () => {
  const cells = [[tag("sound", "kettle whistle", "the "), nested("t:sound:kettle whistle", "t:prop:kettle", "kettle")]];
  const out = cascaded(cells, [{ cat: "sound", name: "kettle whistle" }, { cat: "prop", name: "kettle" }], "prop", "kettle", "Copper kettle");
  assert.deepEqual(out.steps, []);
  assert.deepEqual(out.cells[0], normalizeCell([tag("sound", "kettle whistle", "the "), nested("t:sound:kettle whistle", "t:prop:Copper kettle", "Copper kettle")]));
});

test("merging an inner item into another renames the outer the same way; merging into the tag around it is B11 and renames nothing else", () => {
  const out = cascaded([kitchenOf("Maya")], [...KITCHEN_ITEMS, { cat: "cast", name: "Maya Lopez" }], "cast", "Maya", "Maya Lopez");
  assert.deepEqual(out.steps, [{ cat: "location", from: "Maya's kitchen", to: "Maya Lopez's kitchen" }]);
  const blue = [tag("prop", "blue mug", "blue "), nested("t:prop:blue mug", "t:prop:mug", "mug")];
  const b11 = cascaded([blue], [{ cat: "prop", name: "blue mug" }, { cat: "prop", name: "mug" }], "prop", "mug", "blue mug");
  assert.deepEqual(b11.steps, []);
  assert.deepEqual(b11.cells[0], normalizeCell([tag("prop", "blue mug", "blue mug")]));
});

test("an inner rename under a same-category outer renames that outer too", () => {
  const blue = [tag("prop", "blue mug", "blue "), nested("t:prop:blue mug", "t:prop:mug", "mug")];
  const out = cascaded([blue], [{ cat: "prop", name: "blue mug" }, { cat: "prop", name: "mug" }], "prop", "mug", "cup");
  assert.deepEqual(out.steps, [{ cat: "prop", from: "blue mug", to: "blue cup" }]);
  assert.deepEqual(out.cells[0], normalizeCell([tag("prop", "blue cup", "blue "), nested("t:prop:blue cup", "t:prop:cup", "cup")]));
});

test("refused, naming the outer label, when the outer's new name is already another item's in its category, in any letter case", () => {
  const items = [...KITCHEN_ITEMS, { cat: "location", name: "MAYA LOPEZ'S KITCHEN" }];
  assert.deepEqual(refused([kitchenOf("Maya")], items, "cast", "Maya", "Maya Lopez"),
    { why: "taken", label: { cat: "location", name: "Maya's kitchen" }, other: { cat: "cast", name: "Maya" }, to: "Maya Lopez's kitchen" });
});

test("an outer may take a name the same cascade renames away, which is renamed first; a name that stays taken still refuses", { timeout: 1000 }, () => {
  const van = "t:prop:Tom's van", rays = "t:prop:Tom Ray's van";
  const a = [nested(van, "t:cast:Tom", "Tom"), T("'s van", { tag: van })];
  const b = [nested(rays, "t:cast:Tom", "Tom"), T(" Ray's van", { tag: rays })];
  const items = [{ cat: "prop", name: "Tom's van" }, { cat: "prop", name: "Tom Ray's van" }, { cat: "cast", name: "Tom" }];
  const freed = "t:prop:Tom Ray's van", longer = "t:prop:Tom Ray Ray's van";
  for (const order of [[a, b], [b, a]]) {
    const out = cascaded(order.map(c => normalizeCell(c)), items, "cast", "Tom", "Tom Ray");
    assert.deepEqual(out.steps, [{ cat: "prop", from: "Tom Ray's van", to: "Tom Ray Ray's van" }, { cat: "prop", from: "Tom's van", to: "Tom Ray's van" }]);
    const cellOf = (cell: Run[]) => out.cells[order.indexOf(cell)];
    assert.deepEqual(cellOf(a), normalizeCell([nested(freed, "t:cast:Tom Ray", "Tom Ray"), T("'s van", { tag: freed })]));
    assert.deepEqual(cellOf(b), normalizeCell([nested(longer, "t:cast:Tom Ray", "Tom Ray"), T(" Ray's van", { tag: longer })]));
  }
  const plain = [T("Tom Ray's van", { tag: rays })];
  assert.deepEqual(refused([a, plain], items, "cast", "Tom", "Tom Ray"),
    { why: "taken", label: { cat: "prop", name: "Tom's van" }, other: { cat: "cast", name: "Tom" }, to: "Tom Ray's van" });
});

test("two outers around one inner both follow, and a label spelled another way is the same outer, renamed once", () => {
  const cells = [kitchenOf("Maya"), kitchenOf("Maya", "'s Kitchen", "t:location:MAYA's  Kitchen ")];
  assert.deepEqual(cascaded(cells, KITCHEN_ITEMS, "cast", "Maya", "Mia").steps, [{ cat: "location", from: "Maya's kitchen", to: "Mia's kitchen" }]);
  const two = [kitchenOf("Maya"), kitchenOf("Maya", "'s hall", "t:location:Maya's hall")];
  const both = cascaded(two, [...KITCHEN_ITEMS, { cat: "location", name: "Maya's hall" }], "cast", "Maya", "Mia");
  assert.deepEqual(both.steps.map(s => s.to), ["Mia's kitchen", "Mia's hall"]);
});

test("refused, naming the outer label, when an outer mention lacks the inner label", () => {
  const plain = [T("Maya's kitchen", { tag: KITCHEN })];
  const want = { why: "unclear", label: { cat: "location", name: "Maya's kitchen" }, other: { cat: "cast", name: "Maya" }, to: "" };
  assert.deepEqual(refused([kitchenOf("Maya"), plain], KITCHEN_ITEMS, "cast", "Maya", "Maya Lopez"), want);
});

test("refused when the inner label sits on words of the outer name that are not the inner's name", () => {
  const cells = [kitchenOf("May", "'s kitchen", "t:location:May's kitchen")];
  assert.equal(refused(cells, [{ cat: "location", name: "May's kitchen" }, { cat: "cast", name: "Maya" }], "cast", "Maya", "Mia").why, "unclear");
});

test("refused when the outer's new name would pass the name limit", () => {
  const long = "Maya's " + "very ".repeat(14) + "kitchen";
  const outer = "t:location:" + long;
  const cells = [[nested(outer, "t:cast:Maya", "Maya"), T(long.slice(4), { tag: outer })]];
  const out = refused(cells, [{ cat: "location", name: long }, { cat: "cast", name: "Maya" }], "cast", "Maya", "Maya Lopez de la Vega");
  assert.equal(out.why, "long");
  assert.equal(out.label.name, long);
});

test("review 1: merging an item into a kept item that encloses it never renames the kept item; the merge rule drops the inner label there", () => {
  const set = "t:prop:A box set", box = "t:cast:A box", room = "t:location:A room";
  const cells = [[deep("A", set, box, "t:prop:A"), deep(" box", set, box), T(" set", { tag: set })], [deep("A", room, "t:prop:A"), T(" room", { tag: room })]];
  const items = [{ cat: "prop", name: "A" }, { cat: "cast", name: "A box" }, { cat: "prop", name: "A box set" }, { cat: "location", name: "A room" }];
  const out = cascaded(cells, items, "prop", "A", "A box set");
  assert.deepEqual(out.steps, [{ cat: "location", from: "A room", to: "A box set room" }]);
  assert.deepEqual(out.cells[0], normalizeCell([deep("A box", set, box), T(" set", { tag: set })]));
  const to = "t:location:A box set room";
  assert.deepEqual(out.cells[1], normalizeCell([deep("A box set", to, set), T(" room", { tag: to })]));
});

test("review 1: a cascade that would have to rename the item a merge keeps is refused, naming it", () => {
  const set = "t:prop:A box set", box = "t:cast:A box";
  const cells = [[deep("A", set, box, "t:prop:A"), deep(" box", set, box), T(" set", { tag: set })], [nested(box, "t:prop:A", "A"), T(" box", { tag: box })]];
  const items = [{ cat: "prop", name: "A" }, { cat: "cast", name: "A box" }, { cat: "prop", name: "A box set" }];
  assert.deepEqual(refused(cells, items, "prop", "A", "A box set"),
    { why: "kept", label: { cat: "prop", name: "A box set" }, other: { cat: "cast", name: "A box" }, to: "" });
});

test("review 2: two outer mentions side by side would join into one label, so the rename is refused; so is a direct rename that would join them", () => {
  const cells = [[...kitchenOf("Maya"), ...kitchenOf("maya", "'s Kitchen", "t:location:maya's Kitchen")]];
  assert.deepEqual(refused(cells, KITCHEN_ITEMS, "cast", "Maya", "Mia"),
    { why: "touching", label: { cat: "location", name: "Maya's kitchen" }, other: { cat: "cast", name: "Maya" }, to: "Mia's kitchen" });
  assert.deepEqual(renameTagWords(normalizeCell([tag("prop", "mug"), tag("prop", "Mug", "MUG")]), "prop", "mug", "cup"), { touching: { cat: "prop", name: "mug" } });
  assert.deepEqual(renameTagWords(normalizeCell([tag("prop", "cup"), tag("prop", "mug")]), "prop", "mug", "cup"), { touching: { cat: "prop", name: "mug" } });
  const apart = renamed([tag("prop", "mug"), T(" "), tag("prop", "Mug", "MUG")], "prop", "mug", "cup");
  assert.deepEqual(apart.cell, normalizeCell([tag("prop", "cup"), T(" "), tag("prop", "cup")]));
});

const OLD_KITCHEN = [nested(KITCHEN, "t:cast:Maya", "Maya", { b: true }), T("'s old kitchen", { tag: KITCHEN })];
const DIFFERS = { why: "differs", label: { cat: "location", name: "Maya's kitchen" }, other: { cat: "cast", name: "Maya" }, to: "" };

test("review 3: an outer mention that reads differently from its name refuses the rename instead of rewriting it", () => {
  assert.deepEqual(refused([kitchenOf("Maya"), OLD_KITCHEN], KITCHEN_ITEMS, "cast", "Maya", "Mia"), DIFFERS);
});

test("review 4: a case-only rename refuses while an outer mention reads differently, and changes only case when every outer mention matches", () => {
  assert.deepEqual(refused([kitchenOf("Maya"), OLD_KITCHEN], KITCHEN_ITEMS, "cast", "Maya", "MAYA"), DIFFERS);
  const spaced = cascaded([kitchenOf("Maya", "'s  kitchen")], KITCHEN_ITEMS, "cast", "Maya", "MAYA");
  assert.deepEqual(spaced.steps, [{ cat: "location", from: "Maya's kitchen", to: "MAYA's kitchen" }]);
  assert.deepEqual(spaced.cells[0], normalizeCell([nested("t:location:MAYA's kitchen", "t:cast:MAYA", "Maya"), T("'s  kitchen", { tag: "t:location:MAYA's kitchen" })]));
});

test("an outer mention equal to its name only under a length-changing case fold still lets the outer follow", { timeout: 1000 }, () => {
  const dotted = "i" + String.fromCharCode(0x307) + "stanbul", capital = String.fromCharCode(0x130) + "STANBUL";
  assert.equal(capital.toLowerCase(), dotted, "the fold changes length");
  const name = "Tom's " + dotted + " flat", outer = "t:location:" + name;
  const first = [nested(outer, "t:cast:Tom", "Tom"), T("'s " + capital + " flat", { tag: outer })];
  const items = [{ cat: "location", name: name }, { cat: "cast", name: "Tom" }];
  const out = cascaded([first].map(c => normalizeCell(c)), items, "cast", "Tom", "Ray");
  assert.deepEqual(out.steps, [{ cat: "location", from: name, to: "Ray's " + dotted + " flat" }]);
  const to = "t:location:Ray's " + dotted + " flat";
  assert.deepEqual(out.cells[0], normalizeCell([nested(to, "t:cast:Ray", "Ray"), T("'s " + capital + " flat", { tag: to })]));
  const later = dotted + " Tom's flat", laterId = "t:location:" + later;
  const after = [T(capital + " ", { tag: laterId }), nested(laterId, "t:cast:Tom", "Tom"), T("'s flat", { tag: laterId })];
  const moved = cascaded([after].map(c => normalizeCell(c)), [{ cat: "location", name: later }, { cat: "cast", name: "Tom" }], "cast", "Tom", "Ray");
  assert.deepEqual(moved.steps, [{ cat: "location", from: later, to: dotted + " Ray's flat" }]);
});

test("when every mention puts the inner label on the same later or partial word, the outer name changes there", () => {
  const van = "t:prop:Tom and Tom's van";
  const second = [T("Tom and ", { tag: van }), nested(van, "t:cast:Tom", "Tom"), T("'s van", { tag: van })];
  const out = cascaded([second, second], [{ cat: "prop", name: "Tom and Tom's van" }, { cat: "cast", name: "Tom" }], "cast", "Tom", "Ray");
  assert.deepEqual(out.steps, [{ cat: "prop", from: "Tom and Tom's van", to: "Tom and Ray's van" }]);
  const mayan = "t:location:Mayan Maya";
  const prefix = [nested(mayan, "t:cast:Maya", "Maya"), T("n Maya", { tag: mayan })];
  const inside = cascaded([prefix], [{ cat: "location", name: "Mayan Maya" }, { cat: "cast", name: "Maya" }], "cast", "Maya", "Mia");
  assert.deepEqual(inside.steps, [{ cat: "location", from: "Mayan Maya", to: "Mian Maya" }]);
  const first = [nested(van, "t:cast:Tom", "Tom"), T(" and Tom's van", { tag: van })];
  assert.equal(refused([first, second], [{ cat: "prop", name: "Tom and Tom's van" }, { cat: "cast", name: "Tom" }], "cast", "Tom", "Ray").why, "unclear",
    "mentions that disagree on the place still refuse");
});

test("a cascade whose case-only step lands on the name another step takes is refused as taken, in either cell order", { timeout: 1000 }, () => {
  const cast = "ΝΙΚΟΣ", shouted = "ΝΙΚΟΣ'S BAR", quiet = "νικος's bar";
  const loud = [nested("t:location:" + shouted, "t:cast:" + cast, cast), T("'S BAR", { tag: "t:location:" + shouted })];
  const soft = [nested("t:location:" + quiet, "t:cast:" + cast, "νικος"), T("'s bar", { tag: "t:location:" + quiet })];
  const items = [{ cat: "cast", name: cast }, { cat: "location", name: shouted }, { cat: "location", name: quiet }];
  assert.equal(normalizeTagName("νικοσ'S BAR"), normalizeTagName("νικοσ's bar"), "both outers would end on one name");
  for (const order of [[soft, loud], [loud, soft]]) {
    assert.equal(refused(order, items, "cast", cast, "νικοσ").why, "taken");
  }
});

test("an accepted cascade keeps every item and leaves no two items of one category with one name, over generated registries", { timeout: 10000 }, () => {
  let seed = 2068;
  const next = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const pick = <V>(list: readonly V[]): V => list[Math.floor(next() * list.length)] as V;
  const dotted = "i" + String.fromCharCode(0x307) + "stanbul";
  const leaves = ["ΝΙΚΟΣ", "Νικος", "Tom", "TOM", dotted, String.fromCharCode(0x130) + "STANBUL", "Straße"];
  const suffixes = ["'S BAR", "'s bar", "'s van", " VAN"];
  const targets = ["νικοσ", "Νικοσ", "Tom Ray", "tom", "Ray", "istanbul", "STRASSE"];
  const keyOf = (cat: string, name: string) => cat + " " + normalizeTagName(name);
  let accepted = 0, refusedCount = 0;
  for (let n = 0; n < 600; n++) {
    const leaf = pick(leaves);
    const spellings = [leaf, leaf.toUpperCase(), leaf.toLowerCase()].filter(s => normalizeTagName(s) === normalizeTagName(leaf));
    const registry: { id: string; cat: string; name: string }[] = [{ id: "i0", cat: "cast", name: leaf }];
    const has = (cat: string, name: string) => registry.some(r => keyOf(r.cat, r.name) === keyOf(cat, name));
    const cellsOut: Run[][] = [];
    for (let k = 0, count = 1 + Math.floor(next() * 3); k < count; k++) {
      const cat = pick(["location", "prop"]), spelling = pick(spellings), suffix = pick(suffixes), name = spelling + suffix;
      if (has(cat, name)) continue;
      registry.push({ id: "i" + registry.length, cat: cat, name: name });
      cellsOut.push(normalizeCell([nested("t:" + cat + ":" + name, "t:cast:" + leaf, spelling), T(suffix, { tag: "t:" + cat + ":" + name })]));
    }
    if (next() < 0.5) {
      const cat = pick(["location", "prop"]), name = pick(targets) + pick(suffixes);
      if (!has(cat, name)) registry.push({ id: "i" + registry.length, cat: cat, name: name });
    }
    if (next() < 0.3) {
      const name = pick(targets);
      if (!has("cast", name)) registry.push({ id: "i" + registry.length, cat: "cast", name: name });
    }
    const cellsIn: Run[][] = [];
    while (cellsOut.length) cellsIn.push(...cellsOut.splice(Math.floor(next() * cellsOut.length), 1));
    const target = pick([...targets, leaf.toUpperCase(), leaf.toLowerCase()]);
    const into = registry.find(r => r.id !== "i0" && keyOf(r.cat, r.name) === keyOf("cast", target));
    const out = renameTagCascade(cellsIn, registry, "cast", leaf, into ? into.name : target);
    if ("blocked" in out) { refusedCount++; continue; }
    accepted++;
    const live = { productionTags: registry.map(r => ({ ...r, owner: "", notes: "", status: "needed" as const })), brollShots: [] };
    renameRegistryTag(live, "cast", leaf, into ? into.name : target);
    for (const step of out.steps) {
      assert.ok(registryEntry(live.productionTags, step.cat, step.from), JSON.stringify({ registry, step }));
      renameRegistryTag(live, step.cat, step.from, step.to);
    }
    const about = JSON.stringify({ registry, target, steps: out.steps });
    assert.equal(live.productionTags.length, registry.length - (into ? 1 : 0), about);
    const keys = live.productionTags.map(r => keyOf(r.cat, r.name));
    assert.equal(new Set(keys).size, keys.length, about);
  }
  assert.ok(accepted > 100 && refusedCount > 10, accepted + " accepted, " + refusedCount + " refused");
});

test("a cycle of two items each inside the other is refused, not followed forever", () => {
  const a = [tag("prop", "red box", "red "), nested("t:prop:red box", "t:prop:box", "box")];
  const b = [tag("prop", "box", "box "), nested("t:prop:box", "t:prop:red box", "red box")];
  const out = renameTagCascade([a, b].map(c => normalizeCell(c)), [{ cat: "prop", name: "red box" }, { cat: "prop", name: "box" }], "prop", "box", "crate");
  assert.ok("blocked" in out);
});
