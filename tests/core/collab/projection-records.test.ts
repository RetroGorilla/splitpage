import assert from "node:assert/strict";
import { test } from "node:test";
import { projectSharedBrollKeys } from "../../../src/core/collab/projection/broll.ts";
import { projectSharedGroupGallery } from "../../../src/core/collab/projection/gallery.ts";
import { rowSlots } from "../../../src/core/document/gallery.ts";
import type { SharedProjectionUnit } from "../../../src/core/collab/projection/units.ts";
import { readSharedContentRef } from "../../../src/core/collab/read-operation.ts";

function freeze<T>(value: T): T {
  if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
test("duplicate b-roll native identities avoid real keys, shot ids and earlier derived ids without changing marks", () => {
  const marker = (id: string, clock: number): SharedProjectionUnit => {
    const reference = readSharedContentRef(id); assert.ok(reference);
    return { value: { atom: "broll", id: reference, text: "B-roll:" },
      marks: [{ kind: "b", value: true }, { kind: "comment", id: "C1", value: "C1" }], identity: { client: 7, clock } };
  };
  const cells = freeze([{ key: "visual", units: [marker("S1", 1), marker("S1", 9), marker("broll_00530031_7_9", 2), marker("S1", 9)] }]);
  const before = JSON.stringify(cells), result = projectSharedBrollKeys(cells, ["broll_00530031_7_9_"]);
  assert.deepEqual(result[0]?.units.map(unit => typeof unit.value === "string" ? unit.value : unit.value.atom === "broll" ? unit.value.id : ""),
    ["S1", "broll_00530031_7_9__", "broll_00530031_7_9", "broll_00530031_7_9___"]);
  assert.deepEqual(result[0]?.units.map(unit => unit.marks), cells[0]?.units.map(unit => unit.marks));
  assert.equal(JSON.stringify(cells), before);
});
test("gallery fold follows first nonempty metadata without mutating frozen records, and a video showing the same picture stays its own item", () => {
  const imageRef = { sha256: "a".repeat(64), width: 1, height: 1, mime: "image/png" };
  const annotation = { imageRef: { ...imageRef, sha256: "b".repeat(64) }, marks: [{ kind: "text", color: "#ffffff", size: 0.1, x: 0, y: 0, text: "Note" }] };
  const root = freeze({ id: "R1", status: "todo", imageRef: null }), members = freeze([root, { id: "R2" }]);
  const records = freeze([
    { key: "z", fields: { beat: "R1", picture: { imageRef, name: "", annotation: { imageRef: annotation.imageRef, marks: [] } }, links: [{ fields: { href: "https://example.test/v", duration: 3 } }] } },
    { key: "a", fields: { beat: "R2", picture: { imageRef, name: "First name", annotation }, links: [{ fields: { href: "https://example.test/v", duration: 9, poster: true } }] } },
    { key: "b", fields: { beat: "R2", picture: { imageRef, name: "Later name" }, links: [{ fields: { href: "https://example.test/other" } }] } }
  ]);
  const before = JSON.stringify({ root, members, records });
  const expected = { row: { id: "R1", status: "todo", imageRef, imageName: "Later name",
    imageLinks: [{ href: "https://example.test/v", duration: 3 }, { href: "https://example.test/other" }],
    moreImages: [{ imageRef, name: "First name", links: [{ href: "https://example.test/v", duration: 9, poster: true }], annotation }] }, overflow: [] };
  assert.deepEqual(projectSharedGroupGallery(root, members, records), expected);
  assert.deepEqual(projectSharedGroupGallery(root, members, records.toReversed()), expected);
  assert.equal(JSON.stringify({ root, members, records }), before);
});

test("b-roll collisions compare cleaned identities while derivation retains the raw identity", () => {
  const marker = (raw: string, clock: number): SharedProjectionUnit => {
    const id = readSharedContentRef(raw); assert.ok(id);
    return { value: { atom: "broll", id, text: "B-roll:" }, marks: [], identity: { client: 2, clock } };
  };
  const cells = freeze([{ key: "b", units: [marker("S1!", 9), marker("S1", 0), marker("S1!", 1)] }]);
  const result = projectSharedBrollKeys(cells, ["broll_00530031_2_0!"]);
  assert.deepEqual(result[0]?.units.map(unit => typeof unit.value !== "string" && unit.value.atom === "broll" ? unit.value.id : ""),
    ["S1", "broll_00530031_2_0_", "broll_005300310021_2_1"]);
  assert.deepEqual(projectSharedBrollKeys([{ key: "bad", units: [marker("!", 0), marker("!", 1)] }], [])[0]?.units.map(unit =>
    typeof unit.value !== "string" && unit.value.atom === "broll" ? unit.value.id : ""), ["broll_0021_2_0", "broll_0021_2_1"]);
  const markerOnly = projectSharedBrollKeys([{ key: "b", units: [marker("S1", 9), marker("S1", 0), marker("broll_00530031_2_0!", 1)] }], []);
  assert.deepEqual(markerOnly[0]?.units.map(unit => typeof unit.value !== "string" && unit.value.atom === "broll" ? unit.value.id : ""),
    ["S1", "broll_00530031_2_0_", "broll_00530031_2_0"]);
});
test("folded file links keep the first details and fill a missing location", () => {
  const imageRef = { sha256: "a".repeat(64), width: 1, height: 1, mime: "image/png" }, root = { id: "R1", imageRef: null };
  const location = { kind: "bundled", name: "clip.mp4" } as const;
  const records = [
    { key: "a", fields: { beat: "R1", picture: { imageRef }, links: [{ fields: { name: "clip.mp4", size: 7, duration: 3, poster: true } }] } },
    { key: "b", fields: { beat: "R2", picture: { imageRef }, links: [{ fields: { name: "clip.mp4", size: 7, duration: 9, location, poster: true } }] } }
  ];
  assert.deepEqual(projectSharedGroupGallery(root, [root, { id: "R2" }], records), { row: { id: "R1", imageRef,
    imageLinks: [{ name: "clip.mp4", size: 7, duration: 3, poster: true, location }] }, overflow: [] });
  const picture = [{ key: "a", fields: { beat: "R1", picture: { imageRef }, links: [{ fields: { name: "clip.mp4", size: 7, duration: 3 } }] } }, ...records.slice(1)];
  assert.deepEqual(projectSharedGroupGallery(root, [root, { id: "R2" }], picture), { row: { id: "R1", imageRef,
    imageLinks: [{ name: "clip.mp4", size: 7, duration: 3 }],
    moreImages: [{ imageRef, links: [{ name: "clip.mp4", size: 7, duration: 9, location, poster: true }] }] }, overflow: [] },
    "a picture and a video that shows the same picture stay two items");
});

test("a group fold of one video link shown with two different pictures keeps both pictures and every link", () => {
  const imageRef = { sha256: "a".repeat(64), width: 1, height: 1, mime: "image/png" }, other = { ...imageRef, sha256: "c".repeat(64) };
  const root = { id: "R1", imageRef: null }, video = { href: "https://example.test/v", poster: true };
  for (const first of [imageRef, null]) {
    const records = [
      { key: "a", fields: { beat: "R1", picture: { imageRef: first }, links: [{ fields: video }, { fields: { href: "https://example.test/one" } }] } },
      { key: "b", fields: { beat: "R2", picture: { imageRef: other, name: "Other" }, links: [{ fields: video }, { fields: { href: "https://example.test/two" } }] } }
    ];
    const slots = rowSlots(projectSharedGroupGallery(root, [root, { id: "R2" }], records).row);
    assert.deepEqual(slots.map(slot => slot.ref?.sha256).filter(Boolean).sort(), [first?.sha256, other.sha256].filter(Boolean).sort());
    assert.deepEqual(slots.flatMap(slot => slot.links.map(l => l.href)).sort(),
      ["https://example.test/one", "https://example.test/two", "https://example.test/v"]);
    assert.equal(slots.flatMap(slot => slot.links).filter(l => l.poster).length, 1, "the video is one item");
    assert.ok(slots.some(slot => slot.ref?.sha256 === other.sha256 && slot.name === "Other"), "the picture keeps its name");
  }
});

test("gallery rank wins over item ID and a blank placeholder does not take the primary picture", () => {
  const root = { id: "R1", imageRef: null };
  const imageRef = { sha256: "c".repeat(64), width: 2, height: 2, mime: "image/png" };
  const records = [
    { key: "placeholder", fields: { beat: "R1", rank: "0", picture: { imageRef: null } } },
    { key: "z", fields: { beat: "R1", rank: "1", picture: { imageRef, name: "First" } } },
    { key: "a", fields: { beat: "R1", rank: "2", picture: { imageRef, name: "Later" } } }
  ];
  assert.deepEqual(projectSharedGroupGallery(root, [root], records), {
    row: { id: "R1", imageRef, imageName: "First" }, overflow: []
  });
  assert.deepEqual(projectSharedGroupGallery(root, [root], records.slice(0, 2)), {
    row: { id: "R1", imageRef, imageName: "First" }, overflow: []
  });
});

test("video-only gallery items retain distinct slots after a join", () => {
  const root = { id: "R1" }, child = { id: "R2" };
  const first = { href: "https://example.test/one" }, second = { href: "https://example.test/two" };
  const records = [
    { key: "first", fields: { beat: "R1", picture: { imageRef: null }, links: [{ fields: first }] } },
    { key: "second", fields: { beat: "R2", picture: { imageRef: null }, links: [{ fields: second }] } }
  ];
  assert.deepEqual(projectSharedGroupGallery(root, [root, child], records), {
    row: { id: "R1", imageRef: null, imageLinks: [first], moreImages: [{ imageRef: null, links: [second] }] }, overflow: []
  });
});

test("gallery overflow starts with the first item past the 61 visible slots", () => {
  const root = { id: "R1" };
  const slots = Array.from({ length: 63 }, (_, i) => ({
    imageRef: { sha256: i.toString(16).padStart(64, "0"), width: 1, height: 1, mime: "image/png" }
  }));
  const records = slots.map((slot, i) => ({ key: String(i).padStart(2, "0"), fields: { beat: "R1", picture: slot } }));
  const first = slots[0];
  assert.ok(first);
  assert.deepEqual(projectSharedGroupGallery(root, [root], records), {
    row: { id: "R1", imageRef: first.imageRef, moreImages: slots.slice(1, 61) },
    overflow: [{ itemId: "61", beat: "R1", slot: slots[61] }, { itemId: "62", beat: "R1", slot: slots[62] }]
  });
});
test("pure b-roll callers without stable atom identities are rejected before and after unrelated typing", () => {
  const id = readSharedContentRef("S1"); assert.ok(id);
  const unit: SharedProjectionUnit = freeze({ value: { atom: "broll", id, text: "B-roll:" }, marks: [] });
  assert.throws(() => projectSharedBrollKeys([{ key: "b", units: [unit] }], []), { message: "B-roll atom requires a stable identity" });
  for (const prefix of [[], [{ value: "unrelated typing", marks: [] }]]) {
    const cells = freeze([{ key: "a", units: [unit] }, { key: "b", units: [...prefix, unit] }]);
    const before = JSON.stringify(cells);
    assert.throws(() => projectSharedBrollKeys(cells, []), { message: "B-roll atom requires a stable identity" });
    assert.equal(JSON.stringify(cells), before);
  }
});

test("gallery folding visits each of 10000 incoming links once, and fills each copy of the picture up to the link limit", () => {
  const root = { id: "R1", imageRef: null }, imageRef = { sha256: "a".repeat(64), width: 1, height: 1, mime: "image/png" };
  const records = Array.from({ length: 10000 }, (_, index) => ({ key: String(index).padStart(5, "0"), fields: { beat: "R1", picture: { imageRef },
    links: [{ fields: { href: "https://example.test/" + index } }] } }));
  const original = Map.prototype.get; let visits = 0;
  Map.prototype.get = function (key: unknown) { if (typeof key === "string" && key.startsWith("u:")) visits++; return original.call(this, key) as unknown; };
  const twenty = (from: number) => Array.from({ length: 20 }, (_, index) => ({ href: "https://example.test/" + (from + index) }));
  try {
    const result = projectSharedGroupGallery(root, [root], records);
    assert.equal(result.overflow.length, 500 - 61);
    assert.deepEqual(result.overflow.map(entry => entry.slot), Array.from({ length: 500 - 61 }, (_, index) => ({ imageRef, links: twenty((61 + index) * 20) })));
    assert.deepEqual(result.row, { id: "R1", imageRef, imageLinks: twenty(0), moreImages: Array.from({ length: 60 }, (_, index) => ({ imageRef, links: twenty((index + 1) * 20) })) });
    assert.equal(visits, 10000);
  } finally { Map.prototype.get = original; }
});
for (const scenario of [
  { first: { client: 9, clock: 500 }, later: { client: 1, clock: 1 }, id: "broll_00530031_1_1" },
  { first: { client: 1, clock: 1 }, later: { client: 9, clock: 500 }, id: "broll_00530031_9_500" }
]) test(`b-roll document order wins over native identity order: first client ${scenario.first.client}`, () => {
  const id = readSharedContentRef("S1"); assert.ok(id);
  const value = { atom: "broll" as const, id, text: "B-roll:" }, cells = freeze([
    { key: "first", units: [{ value, marks: [], identity: scenario.first }] },
    { key: "later", units: [{ value, marks: [], identity: scenario.later }] }
  ]);
  assert.deepEqual(projectSharedBrollKeys(cells, []).map(cell => cell.units.map(unit => typeof unit.value !== "string" && unit.value.atom === "broll" ? unit.value.id : "")), [["S1"], [scenario.id]]);
});
