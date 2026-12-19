import assert from "node:assert/strict";
import { after, test } from "node:test";
import { dom } from "../../../src/test/_dom.mjs";
import { migrateRows } from "../../../src/bootstrap/document-ports.ts";
import { text } from "../../../src/bootstrap/wiring/ports/text.ts";
import { productionPlaces } from "../../../src/core/production/places.ts";
import { deriveProductionIndex } from "../../../src/core/production/tags.ts";

after(() => { dom.window.close(); });

function tag(cat: string, name: string, words: string): string {
  return `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}">${words}</span>`;
}

function read(rows: readonly Record<string, string>[], productionTags: readonly Record<string, string>[]) {
  const doc = migrateRows({ schema: 2, docId: "d0123456789abcdef0123456789abcdef", title: "Places", rows, comments: [], people: [], productionTags, brollShots: [] });
  const items = deriveProductionIndex(doc, text.productionReaders).entries.filter(entry => entry.catId === "vfx");
  return productionPlaces(doc.rows, items, ["vfx"], text.productionReaders);
}

test("a place shows the words in the script, not the name the tag was made with", () => {
  const { placed } = read([{ id: "A", audioText: "", visualText: "a " + tag("vfx", "rapi", "rapid fire flip through images of eyes") }],
    [{ id: "t_a", cat: "vfx", name: "rapi", status: "have" }]);
  assert.deepEqual(placed.map(place => [place.text, place.item.status, place.rowId]), [["rapid fire flip through images of eyes", "have", "A"]]);
  assert.equal(placed[0]?.key, placed[0]?.item.key);
});

test("repeats are separate places in script order, each with its own key", () => {
  const zoom = tag("vfx", "zoom", "zoom in"), flare = tag("vfx", "flare", "lens flare");
  const { placed } = read([
    { id: "A", audioText: zoom, visualText: flare + " then " + zoom + " and " + zoom },
    { id: "B", audioText: "", visualText: zoom + " " + tag("prop", "Mug", "Mug") }
  ], [{ id: "t_z", cat: "vfx", name: "zoom" }, { id: "t_f", cat: "vfx", name: "flare" }, { id: "t_m", cat: "prop", name: "Mug" }]);
  assert.deepEqual(placed.map(place => [place.rowId, place.field, place.text, place.ordinal, place.repeated]), [
    ["A", "visualText", "lens flare", 0, false], ["A", "visualText", "zoom in", 0, true], ["A", "visualText", "zoom in", 1, true],
    ["A", "audioText", "zoom in", 0, true], ["B", "visualText", "zoom in", 0, true]
  ]);
  assert.equal(new Set(placed.map(place => place.key)).size, placed.length);
});

test("an item with no place in the script is kept apart with its details", () => {
  const { placed, unplaced } = read([{ id: "A", audioText: "plain", visualText: "" }], [{ id: "t_l", cat: "vfx", name: "LUT grade", path: "edit/lut.cube" }]);
  assert.deepEqual(placed, []);
  assert.deepEqual(unplaced.map(item => [item.name, item.path]), [["LUT grade", "edit/lut.cube"]]);
});
