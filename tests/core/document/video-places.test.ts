import assert from "node:assert/strict";
import { test } from "node:test";
import { holdsVideoPlaces, putVideoPlaces, videoPlacesOf } from "../../../src/core/document/video-places.ts";

const at = (path: string) => ({ kind: "path", path: "D:\\shoot\\" + path });
const take = { name: "take.mp4", size: 42 };
const held = (...links: object[]) => ({ rows: [{ id: "a", imageLinks: links }] });

function filled(file: unknown, shared: { rows: object[]; archivedBeats?: object[] }) {
  const copy = structuredClone(shared);
  putVideoPlaces(copy, videoPlacesOf(file));
  return copy;
}

test("a link gets back the place the file holds for it, on the cover, an extra picture and an archived beat", () => {
  const beside = { kind: "bundled", name: "cut (2).mp4" };
  const doc = (withPlaces: boolean) => ({
    rows: [{ id: "a", imageLinks: [{ ...take, ...(withPlaces && { location: at("take.mp4") }) }],
      moreImages: [{ links: [{ name: "cut.mp4", size: 9, ...(withPlaces && { location: beside }) }] }] }],
    archivedBeats: [{ id: "b", imageLinks: [{ ...take, ...(withPlaces && { location: at("old.mp4") }) }] }]
  });
  assert.deepEqual(filled(doc(true), doc(false)), doc(true));
});

test("nothing that left the shared script comes back", () => {
  const file = { rows: [{ id: "a", imageLinks: [{ ...take, location: at("take.mp4") }] }, { id: "b", imageLinks: [{ ...take, location: at("b.mp4") }] }] };
  for (const shared of [{ rows: [] }, { rows: [{ id: "a" }] }, { rows: [{ id: "a", imageLinks: [] }] }]) {
    assert.deepEqual(filled(file, shared), shared);
  }
});

test("another size, another beat and a web link get no place", () => {
  const file = held({ ...take, location: at("take.mp4") });
  for (const shared of [held({ ...take, size: 43 }), held({ name: "take.mp4" }), { rows: [{ id: "b", imageLinks: [take] }] }, held({ href: "https://example.com/take.mp4" })]) {
    assert.deepEqual(filled(file, shared), shared);
  }
});

test("equal links in one beat are filled only when they can mean one file", () => {
  const known = { ...take, location: at("take.mp4") };
  assert.deepEqual(filled(held(known, known), held(take, take)), held(known, known));
  assert.deepEqual(filled(held(known, known), held(take)), held(known));
  for (const [file, shared] of [
    [held(known, { ...take, location: at("other.mp4") }), held(take, take)],
    [held(known, take), held(take)],
    [held(take, known, known), held(take)],
    [held(known), held(take, take)]
  ] as const) assert.deepEqual(filled(file, shared), shared);
});

test("a place already there stays, and a file that is no script gives none", () => {
  const own = held({ ...take, location: at("mine.mp4") });
  assert.deepEqual(filled(held({ ...take, location: at("take.mp4") }), own), own);
  for (const file of [null, "text", [], {}, { rows: "x" }, { rows: [null, { id: 1 }, { id: "a", imageLinks: {}, moreImages: [null] }] },
    held({ ...take, location: { kind: "path", path: "..\\take.exe" } })]) assert.deepEqual(filled(file, held(take)), held(take));
});

test("no size and size 0 are not the same file", () => {
  const none = { name: "take.mp4" }, zero = { name: "take.mp4", size: 0 };
  for (const [had, now] of [[none, zero], [zero, none]] as const) assert.deepEqual(filled(held({ ...had, location: at("take.mp4") }), held(now)), held(now));
  for (const link of [none, zero]) assert.deepEqual(filled(held({ ...link, location: at("take.mp4") }), held(link)), held({ ...link, location: at("take.mp4") }));
});

test("a file holds the places of a script only when each one is there and the same", () => {
  const here = videoPlacesOf(held({ ...take, location: at("take.mp4") }));
  assert.equal(holdsVideoPlaces(here, here), true);
  assert.equal(holdsVideoPlaces(here, videoPlacesOf(held(take))), true);
  assert.equal(holdsVideoPlaces(videoPlacesOf(null), here), false);
  assert.equal(holdsVideoPlaces(videoPlacesOf(held({ ...take, location: at("old.mp4") })), here), false);
  const link = { ...take, location: at("take.mp4") }, twice = videoPlacesOf(held(link, link));
  assert.equal(holdsVideoPlaces(here, twice), false);
  assert.equal(holdsVideoPlaces(twice, here), true);
});
