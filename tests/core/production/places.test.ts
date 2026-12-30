import assert from "node:assert/strict";
import { after, test } from "node:test";
import { dom } from "../../../src/test/_dom.mjs";
import { migrateRows } from "../../../src/bootstrap/document-ports.ts";
import { text } from "../../../src/bootstrap/wiring/ports/text.ts";
import { tagPlaceName, tagRepeatName } from "../../../src/core/document/tags.ts";
import { placeRows, productionPlaces, shownTagName, trackPlaces, withHiddenPlaces, withoutSpentPlaces } from "../../../src/core/production/places.ts";
import { deriveProductionIndex } from "../../../src/core/production/tags.ts";

after(() => { dom.window.close(); });

function tag(cat: string, name: string, words: string): string {
  return `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}">${words}</span>`;
}

function read(rows: readonly Record<string, string>[], productionTags: readonly Record<string, string>[]) {
  const doc = migrateRows({ schema: 2, docId: "d0123456789abcdef0123456789abcdef", title: "Places", rows, comments: [], people: [], productionTags, brollShots: [] });
  const items = deriveProductionIndex(doc, text.productionReaders).entries.filter(entry => entry.catId === "vfx" || entry.catId === "sound");
  return productionPlaces(doc.rows, items, ["vfx", "sound"], text.productionReaders);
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

test("tagged sounds are separate places, and cue lines of the same name stay one item with only their own beats", () => {
  const cue = '<span class="audio-cue">SFX: rain</span>', rain = tag("sound", "rain", "soft rain");
  const { placed, unplaced } = read([
    { id: "A", audioText: cue, visualText: rain }, { id: "B", audioText: "plain", visualText: rain }, { id: "C", audioText: cue, visualText: "" }
  ], [{ id: "t_r", cat: "sound", name: "rain", status: "have" }]);
  assert.deepEqual(placed.map(place => [place.rowId, place.text, place.ordinal]), [["A", "soft rain", 0], ["B", "soft rain", 0]]);
  assert.deepEqual(unplaced.map(item => [item.name, item.mentions.map(mention => mention.rowId)]), [["rain", ["A", "C"]]]);
  assert.equal(new Set([...placed.map(place => place.key), ...unplaced.map(item => item.key)]).size, 3);
  const listed = placeRows(unplaced.concat(placed.slice(0, 1).map(place => place.item)).slice(-1));
  assert.deepEqual(listed.map(item => [item.name, item.mentions.map(mention => mention.rowId)]),
    [["soft rain", ["A"]], ["rain", ["A", "C"]], ["soft rain", ["B"]]]);
  assert.equal(shownTagName("sound", { name: "rain", mentions: unplaced[0]?.mentions ?? [] }), "rain");
});

const cell = (...labels: readonly (readonly [string, string])[]) => labels.map(([name, words]) => tag("vfx", name, words)).join(" ");
const script = (rows: Readonly<Record<string, string>>) =>
  read(Object.entries(rows).map(([id, visualText]) => ({ id, audioText: "", visualText })), []);

const own = tagPlaceName("vfx", "zoom", "A", "zoom");

function follow(...steps: readonly Readonly<Record<string, string>>[]) {
  let tracked: ReturnType<typeof trackPlaces<ReturnType<typeof script>["unplaced"][number]>> | null = null;
  return steps.map(step => {
    tracked = trackPlaces(tracked, script(step));
    const ids = tracked.placed.map(({ id }) => id);
    assert.equal(new Set(ids).size, ids.length, "every row has its own id");
    return ids;
  });
}

test("a row keeps its id when its place gets its own item, when the other repeat is the last one, and when its words change", () => {
  const [first, split, typed] = follow(
    { A: cell(["zoom", "zoom in"]), B: cell(["zoom", "zoom in"]) },
    { A: cell([own, "zoom in"]), B: cell(["zoom", "zoom in"]) },
    { A: cell([own, "zoom in fast"]), B: cell(["zoom", "zoom in"]) });
  assert.deepEqual([split, typed], [first, first]);
});

test("a row keeps its id when its beat is split off, and a new repeat gets a new id", () => {
  const [first = [], moved = [], added = []] = follow(
    { A: cell(["flare", "flare"], ["zoom", "zoom in"]) },
    { A: cell(["flare", "flare"]), B: cell(["zoom", "zoom in"]) },
    { A: cell(["zoom", "zoom in"], ["flare", "flare"]), B: cell(["zoom", "zoom in"]) });
  assert.deepEqual(moved, first);
  assert.deepEqual([added[1], added[2]], first);
  assert.equal(first.includes(added[0] ?? ""), false);
});

test("when one of several like-named places in a cell goes, no remaining row takes over an earlier row's id", () => {
  const [first = [], after = []] = follow(
    { A: cell(["zoom", "one"], ["zoom", "two"], ["zoom", "three"]) }, { A: cell(["zoom", "two"], ["zoom", "three"]) });
  assert.equal(after.some(id => first.includes(id)), false);
});

test("a list by place gives each repeat its own row in script order, and one item's shown name is its words, never its key", () => {
  const mention = (rowId: string, rowIndex: number, field: string, text: string) => ({ rowId, rowIndex, field, text });
  const zoom = { key: "vfx zoom", name: "zoom", mentions: [mention("A", 0, "audioText", "zoom in"), mention("C", 2, "visualText", "zoom out"), mention("C", 2, "visualText", "zoom")] };
  const split = { key: "vfx rapi ~abcdefgh1", name: "rapi ~abcdefgh1", mentions: [mention("A", 0, "visualText", "rapid flips")] };
  const spare = { key: "vfx lut ~abcdefgh2", name: "LUT ~abcdefgh2", mentions: [] };
  const rows = placeRows([zoom, spare, split]);
  assert.deepEqual(rows.map(row => [row.name, row.mentions.map(({ rowId }) => rowId)]),
    [["rapid flips", ["A"]], ["zoom in", ["A"]], ["zoom out", ["C"]], ["zoom", ["C"]], ["LUT", []]]);
  assert.equal(new Set(rows.map(row => row.key)).size, rows.length);
  assert.deepEqual([shownTagName("vfx", split), shownTagName("vfx", spare), shownTagName("prop", { name: "Mug", mentions: [mention("A", 0, "visualText", "mug")] })],
    ["rapid flips", "LUT", "Mug"]);
});

test("a list by place and the Post places agree on every key", () => {
  const zoom = tag("vfx", "zoom", "zoom in");
  const rows = [{ id: "A", audioText: zoom, visualText: zoom + " and " + zoom }, { id: "B", audioText: "", visualText: tag("vfx", "flare", "lens flare") }];
  const places = read(rows, []).placed;
  const items = [...new Map(places.map(place => [place.item.key, place.item])).values()];
  assert.deepEqual(placeRows(items).map(row => row.key).sort(), places.map(place => place.key).sort());
});

test("effects with the same words that swap places keep their own row ids, with their own items or as repeats of one", () => {
  const [before = [], swapped] = follow(
    { A: cell(["zoom ~abcdefgh1", "zoom"], ["zoom ~abcdefgh2", "zoom"]) },
    { A: cell(["zoom ~abcdefgh2", "zoom"], ["zoom ~abcdefgh1", "zoom"]) });
  assert.deepEqual(swapped, [...before].reverse());
  const [first = [], moved] = follow({ A: cell(["zoom", "one"], ["zoom", "two"]) }, { A: cell(["zoom", "two"], ["zoom", "one"]) });
  assert.deepEqual(moved, [...first].reverse());
});

test("a row follows the Undo of its own item, and not another effect that took its words", () => {
  const split = { A: cell([own, "zoom"], ["zoom", "zoom"]) }, shared = { A: cell(["zoom", "zoom"], ["zoom", "zoom"]) };
  const [first, undone] = follow(split, shared);
  assert.deepEqual(undone, first);
  const [old = [], replaced = []] = follow({ A: cell(["zoom", "zoom"]) }, { A: cell(["flare", "zoom"]) });
  assert.equal(old.includes(replaced[0] ?? ""), false);
});

test("a row does not follow a like-named effect that moved into its cell, even one split from the same item", () => {
  for (const name of [own, "zoom ~abcdefgh1"]) {
    const [first = [], moved = []] = follow(
      { A: cell(["zoom", "zoom"]), B: cell(["zoom", "zoom"]), C: cell([name, "zoom"]) },
      { A: cell([name, "zoom"]), B: cell(["zoom", "zoom"]), C: "" });
    assert.deepEqual(moved, [first[2], first[1]], name);
  }
});

test("a repeat's key changes when the repeats beside it change, so a held edit cannot land on another one", () => {
  const keys = (...labels: readonly (readonly [string, string])[]) => script({ A: cell(...labels) }).placed.map(place => place.key);
  const three = keys(["zoom", "one"], ["zoom", "two"], ["zoom", "three"]), two = keys(["zoom", "two"], ["zoom", "three"]);
  assert.equal(two.some(key => three.includes(key)), false);
});

test("an item left over from a repeat goes from the lists only when another repeat says the same", () => {
  const zoom = "zoom", one = tagRepeatName("vfx", zoom, "one"), two = tagRepeatName("vfx", zoom, "two"), added = tagPlaceName("vfx", zoom, "added");
  const item = (name: string, words = "", details: Readonly<Record<string, unknown>> = {}) => ({ key: "vfx " + name, name, status: "needed", notes: "Fast", ...details,
    mentions: (words ? [{ rowId: "A", rowIndex: 0, field: "visualText", text: words }] : []) as { rowId: string; rowIndex: number; field: string; text: string; cue?: true }[] });
  const left = (...items: ReturnType<typeof item>[]) => {
    const names = withoutSpentPlaces(items).map(({ name }) => name);
    assert.deepEqual(new Set(placeRows(items).map(({ key }) => key)), new Set(names.map(name => "vfx " + name)));
    return names;
  };
  assert.deepEqual(left(item(zoom, "zoom"), item(one)), [zoom]);
  assert.deepEqual(left(item(zoom), item(one, "zoom")), [zoom, one], "the item with the plain name stays: a person may have added it by hand");
  assert.deepEqual(left(item(one), item(zoom), item(two)), [zoom]);
  assert.deepEqual(left(item(zoom, "zoom", { path: "zoom.mov" }), item(one, "", { notes: "" })), [zoom], "a blank detail says nothing more");
  assert.deepEqual(left(item(two), item(one)), [two]);
  for (const details of [{ notes: "Slow" }, { path: "zoom.mov" }, { owner: "p1" }, { status: "have" }, { unmergedEdits: [{ field: "notes", value: "Other" }] }]) {
    assert.deepEqual(left(item(zoom, "zoom"), item(one, "", details)), [zoom, one], JSON.stringify(details));
  }
  assert.deepEqual(left(item(zoom, "zoom"), item(one, "zoom"), item(added)), [zoom, one, added], "an item added by hand stays");
  assert.deepEqual(left(item(zoom), item(added, "zoom")), [zoom, added], "a script from before repeats had their own item reads as it did");
  const long = "a long effect name that goes on well past the sixty letters a repeat keeps ", east = tagRepeatName("vfx", long + "east", "x");
  assert.deepEqual(left(item(long + "east", "east"), item(east, "east"), item(long + "west")), [long + "east", east, long + "west"], "another effect that starts the same stays");
  assert.deepEqual(left(item("flare", "flare"), item(tagRepeatName("vfx", "zoom", "x"))), ["flare", tagRepeatName("vfx", "zoom", "x")]);
  const filled = item(tagRepeatName("vfx", long + "east", "y"), "", { notes: "Dawn" });
  assert.deepEqual(left(item(long + "east", "east", { notes: "" }), item(long + "west", "west", { notes: "Dawn" }), filled), [long + "east", long + "west", filled.name], "a cut name never hides");
  for (const [words, hides] of [["w".repeat(58), true], ["w".repeat(59), false], ["w".repeat(60), false], ["w".repeat(59) + " west", false], ["🌞".repeat(58), true]] as const) {
    const spare = tagRepeatName("vfx", words, "z");
    assert.deepEqual(left(item(words, "here"), item(spare)), hides ? [words] : [words, spare], String(words.length));
  }
});

test("deleting an item takes the leftovers that only it hid", () => {
  const name = (seed: string) => tagRepeatName("vfx", "zoom", seed);
  const item = (name: string, words = "", details: Readonly<Record<string, unknown>> = {}) => ({ key: "vfx " + name, name, status: "needed", notes: "Fast", ...details,
    mentions: (words ? [{ rowId: "A", rowIndex: 0, field: "visualText", text: words }] : []) as { rowId: string; rowIndex: number; field: string; text: string; cue?: true }[] });
  const [one, two, three, blank] = [item(name("1")), item(name("2")), item(name("3")), item(name("4"), "", { notes: "" })];
  const own = item(name("5"), "", { notes: "Slow" }), live = item(name("6"), "zoom");
  assert.deepEqual(withHiddenPlaces([one, two, three], [one]), [one, two, three]);
  assert.deepEqual(withHiddenPlaces([one, two, blank, own], [one]), [one, two], "another shown item still hides the blank one");
  assert.deepEqual(withHiddenPlaces([one, two, blank, own], [one, own]), [one, own, two, blank]);
  assert.deepEqual(withHiddenPlaces([live, one, two], [live]), [live, one, two]);
  assert.deepEqual(withHiddenPlaces([item("zoom", "zoom"), live, one], [live]), [live], "an item that stays keeps hiding them");
  assert.deepEqual(withHiddenPlaces([one, item("flare")], [item("flare")]).map(({ name }) => name), ["flare"]);
});

test("a tag on spaces alone shows its item's words, never its stored key", () => {
  const { placed } = read([{ id: "A", audioText: "", visualText: "a" + tag("vfx", "zoom ~abcdefgh1", " ") + "b" }],
    [{ id: "t_a", cat: "vfx", name: "zoom ~abcdefgh1" }]);
  assert.deepEqual(placed.map(place => place.text), ["zoom"]);
  assert.deepEqual(placeRows(placed.map(place => place.item)).map(row => row.name), ["zoom"]);
});
