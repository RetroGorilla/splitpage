import assert from "node:assert/strict";
import { test } from "node:test";
import { mentionedTagKeys, placesInCell, separatePlaces } from "../../../src/core/production/separate-places.ts";
import { projection, tagIds } from "../../../src/core/text/runs.ts";
import type { Run } from "../../../src/core/text/runs.ts";

const tagged = (text: string, name: string, cat = "vfx", innerTags: string[] = []): Run =>
  ({ text, marks: { tag: `t:${cat}:${name}`, ...(innerTags.length ? { innerTags } : {}) } });
const plain = (text: string): Run => ({ text, marks: {} });
const registry = [
  { id: "t_zoom", cat: "vfx", name: "zoom", status: "have", owner: "p1", notes: "Fast", path: "fx/zoom.mov" },
  { id: "t_flare", cat: "vfx", name: "flare", status: "needed" },
  { id: "t_mug", cat: "prop", name: "Mug", status: "have" }
];

function places(script: readonly (readonly Run[])[] = [[tagged("zoom in", "zoom")], [tagged("flare", "flare")], [tagged("Mug", "Mug", "prop")]]) {
  let serial = 0;
  return separatePlaces(registry, () => mentionedTagKeys(script), () => "seed" + ++serial);
}

test("another mention of an effect already under way gets its own item: same details, still needed", () => {
  const made = places(), after = [plain("then "), tagged("zoom in", "zoom")];
  const cell = made.separate([plain("then ")], after);
  assert.equal(projection(cell), projection(after));
  const tag = made.tags()[0];
  assert.ok(tag);
  assert.match(tag.name, /^zoom ~[a-z0-9]{8,16}$/);
  assert.deepEqual(tagIds(cell), ["t:vfx:" + tag.name]);
  assert.deepEqual([tag.cat, tag.owner, tag.notes, tag.path, tag.status], ["vfx", "p1", "Fast", "fx/zoom.mov", "needed"]);
});

test("the mention that was already in the cell keeps its item, and one added inside another tag keeps the outer tag", () => {
  const made = places(), before = [tagged("zoom in", "zoom"), plain(" and ")];
  const cell = made.separate(before, [...before, tagged("zoom", "Big zoom", "location", ["t:vfx:zoom"])]);
  const name = made.tags()[0]?.name;
  assert.deepEqual(tagIds(cell), ["t:vfx:zoom", "t:location:Big zoom", "t:vfx:" + name]);
});

test("nothing is separated for an effect still needed, one no longer in the script, another category, or words typed inside a tag", () => {
  const same = (made: ReturnType<typeof places>, before: readonly Run[], after: readonly Run[]) => {
    assert.equal(made.separate(before, after), after);
    assert.deepEqual(made.tags(), []);
  };
  same(places(), [], [tagged("flare", "flare")]);
  same(places([[plain("nothing")]]), [], [tagged("zoom in", "zoom")]);
  same(places(), [], [tagged("Mug", "Mug", "prop")]);
  same(places(), [tagged("zoom in", "zoom")], [tagged("zoom right in", "zoom")]);
  same(places(), [tagged("zoom in", "zoom")], [tagged("zoom out", "zoom")]);
});

test("several mentions added at once share one new item", () => {
  const made = places();
  const cells = [made.separate([], [tagged("zoom in", "zoom")]), made.separate([], [tagged("zoom out", "zoom")])];
  assert.equal(made.tags().length, 1);
  assert.deepEqual(tagIds(cells[0] ?? []), tagIds(cells[1] ?? []));
});

test("a copy pasted against the words it came from is a new place, and words pasted inside a tag are not", () => {
  const keys = mentionedTagKeys([[tagged("zoom in", "zoom")]]), before = [tagged("zoom in", "zoom")], joined = [tagged("zoom inzoom in", "zoom")];
  const made = places(), cell = made.separate(before, joined, { from: 7, to: 14, keys });
  assert.equal(projection(cell), "zoom inzoom in");
  assert.deepEqual(tagIds(cell), ["t:vfx:zoom", "t:vfx:" + made.tags()[0]?.name]);
  assert.equal(made.tags()[0]?.status, "needed");
  assert.equal(places().separate(before, joined, { from: 3, to: 10, keys }), joined);
  assert.equal(places().separate(before, joined, { from: 7, to: 14, keys: new Set() }), joined);
});

test("an effect from another script keeps its own details beside one of the same name, and shares when they agree", () => {
  const bring = (details: { owner: string; notes: string; path: string }) => {
    const made = separatePlaces(registry, () => mentionedTagKeys([[tagged("flare", "flare")]]), () => "seed", () => details);
    made.separate([], [tagged("flare", "flare")]);
    return made.tags().map(({ status, owner, notes, path }) => ({ status, owner, notes, path }));
  };
  assert.deepEqual(bring({ owner: "p2", notes: "Theirs", path: "fx/flare.mov" }), [{ status: "needed", owner: "p2", notes: "Theirs", path: "fx/flare.mov" }]);
  assert.deepEqual(bring({ owner: "", notes: "", path: "" }), []);
});

test("an effect in a cell is described by its words and which of them it is on", () => {
  assert.deepEqual(placesInCell([plain("Zoom then "), tagged("zoom", "a ~abcdefgh1"), plain(" and "), tagged("mug", "Mug", "prop")]),
    [{ cat: "vfx", name: "a ~abcdefgh1", words: "zoom", turn: 1 }]);
});
