import assert from "node:assert/strict";
import { test } from "node:test";
import { projectSharedGroupGallery } from "../../../src/core/collab/projection/gallery.ts";

function freeze<T>(value: T): T {
  if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
test("gallery fold follows first nonempty metadata and link fill without mutating frozen records", () => {
  const imageRef = { sha256: "a".repeat(64), width: 1, height: 1, mime: "image/png" };
  const annotation = { imageRef: { ...imageRef, sha256: "b".repeat(64) }, marks: [{ kind: "text", color: "#ffffff", size: 0.1, x: 0, y: 0, text: "Note" }] };
  const root = freeze({ id: "R1", status: "todo", imageRef: null }), members = freeze([root, { id: "R2" }]);
  const records = freeze([
    { key: "z", fields: { beat: "R1", picture: { imageRef, name: "", annotation: { imageRef: annotation.imageRef, marks: [] } }, links: [{ fields: { href: "https://example.test/v", duration: 3 } }] } },
    { key: "a", fields: { beat: "R2", picture: { imageRef, name: "First name", annotation }, links: [{ fields: { href: "https://example.test/v", duration: 9 } }] } },
    { key: "b", fields: { beat: "R2", picture: { imageRef, name: "Later name" }, links: [{ fields: { href: "https://example.test/other" } }] } }
  ]);
  const before = JSON.stringify({ root, members, records });
  const expected = { row: { id: "R1", status: "todo", imageRef, imageName: "First name", imageAnnotation: annotation,
    imageLinks: [{ href: "https://example.test/v", duration: 3 }, { href: "https://example.test/other" }] }, overflow: [] };
  assert.deepEqual(projectSharedGroupGallery(root, members, records), expected);
  assert.deepEqual(projectSharedGroupGallery(root, members, records.toReversed()), expected);
  assert.equal(JSON.stringify({ root, members, records }), before);
});

test("folded file links keep the first details and fill a missing location", () => {
  const imageRef = { sha256: "a".repeat(64), width: 1, height: 1, mime: "image/png" }, root = { id: "R1", imageRef: null };
  const location = { kind: "bundled", name: "clip.mp4" } as const;
  const records = [
    { key: "a", fields: { beat: "R1", picture: { imageRef }, links: [{ fields: { name: "clip.mp4", size: 7, duration: 3, poster: true } }] } },
    { key: "b", fields: { beat: "R2", picture: { imageRef }, links: [{ fields: { name: "clip.mp4", size: 7, duration: 9, location, poster: true } }] } }
  ];
  assert.deepEqual(projectSharedGroupGallery(root, [root, { id: "R2" }], records), { row: { id: "R1", imageRef,
    imageLinks: [{ name: "clip.mp4", size: 7, duration: 3, location, poster: true }] }, overflow: [] });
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
  const first = { href: "https://example.test/one", poster: true }, second = { href: "https://example.test/two", poster: true };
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

test("a links-only cover folds onto the first picture before the shared gallery cutoff", () => {
  const root = { id: "R1" }, child = { id: "R2" };
  const pictures = Array.from({ length: 61 }, (_, i) => ({
    key: String(i).padStart(2, "0"),
    fields: { beat: "R1", picture: { imageRef: { sha256: i.toString(16).padStart(64, "0"), width: 1, height: 1, mime: "image/png" } } }
  }));
  const link = { href: "https://example.test/cover" };
  const linksOnly = { key: "child-cover", fields: { beat: "R2", picture: { imageRef: null }, links: [{ fields: link }] } };
  const result = projectSharedGroupGallery(root, [root, child], [...pictures, linksOnly]);
  assert.deepEqual(result.row, { ...projectSharedGroupGallery(root, [root, child], pictures).row, imageLinks: [link] });
  assert.deepEqual(result.overflow, []);
});

test("gallery folding visits each of 10000 incoming links once", () => {
  const root = { id: "R1", imageRef: null }, imageRef = { sha256: "a".repeat(64), width: 1, height: 1, mime: "image/png" };
  const records = Array.from({ length: 10000 }, (_, index) => ({ key: String(index).padStart(5, "0"), fields: { beat: "R1", picture: { imageRef },
    links: [{ fields: { href: "https://example.test/" + index } }] } }));
  const original = Map.prototype.get; let visits = 0;
  Map.prototype.get = function (key: unknown) { if (typeof key === "string" && key.startsWith("u:")) visits++; return original.call(this, key) as unknown; };
  try {
    const result = projectSharedGroupGallery(root, [root], records);
    // why: A failed fold can leave thousands of overflow slots, making the full object diff expensive.
    assert.equal(result.overflow.length, 0);
    assert.deepEqual(result, { row: { id: "R1", imageRef, imageLinks: Array.from({ length: 10000 }, (_, index) => ({ href: "https://example.test/" + index })) }, overflow: [] });
    assert.equal(visits, 10000);
  } finally { Map.prototype.get = original; }
});
