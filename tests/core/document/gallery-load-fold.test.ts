import { test } from "node:test";
import assert from "node:assert/strict";
import { addGalleryPicture, addGalleryVideo, annotateGallerySlot, normalizeRowGallery, removeGalleryLink,
  replaceGalleryPicture, setVideoThumbnail } from "../../../src/core/document/gallery.ts";
import type { GalleryItem, GalleryRow } from "../../../src/core/document/gallery.ts";
import { projectSharedGroupGallery } from "../../../src/core/collab/projection/gallery.ts";
import { joinWithPrevious } from "../../../src/core/flow/flow.ts";
import { createFlowLoadRuntime } from "../flow/load.ts";
import { galleryOverflowNotice } from "../../../src/application/effects/gallery-overflow.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../migrate-ports.ts";

const images = { known: () => null, fromDataUrl: () => null };
const picture = (n: number) => ({ sha256: (900 + n).toString(16).padStart(64, "0"), width: 1, height: 1, mime: "image/png" });
const X = picture(1), Y = picture(2), A = picture(3);
const video = (t: number) => ({ href: "https://youtu.be/v1?t=" + t, poster: true });
const link = (n: number) => ({ href: "https://example.test/" + n });

function load(row: GalleryRow): GalleryRow {
  const result = structuredClone(row);
  normalizeRowGallery(result, images);
  return result;
}

test("L1 timestamp twins keep both posters", () => {
  const row = { imageRef: X, imageLinks: [video(10)], moreImages: [{ imageRef: X, links: [video(20)] }] };
  assert.deepEqual(load(row), row);
});

test("L2 a picture and a video showing it keep their links", () => {
  const row = { imageRef: A, moreImages: [{ imageRef: X }, { imageRef: X, links: [video(10), link(1)] }] };
  assert.deepEqual(load(row), row);
});

test("L5 duplicate videos combine links and place the spare picture beside the first video", () => {
  const row = { imageRef: A, moreImages: [{ imageRef: X, links: [video(10), link(1)] }, { imageRef: A, links: [video(20)] },
    { imageRef: Y, links: [video(10), link(2)] }] };
  assert.deepEqual(load(row), { imageRef: A, moreImages: [{ imageRef: X, links: [video(10), link(1), link(2)] },
    { imageRef: Y }, { imageRef: A, links: [video(20)] }] });
});

function group(items: GalleryItem[], reverse = false) {
  const members = items.map((_, i) => ({ id: String(i) }));
  const records = items.map(({ links, ...item }, i) => ({ key: String(i), fields: { beat: String(i), picture: item,
    links: links?.map(fields => ({ fields })) } }));
  return projectSharedGroupGallery({ id: "0" }, members, reverse ? records.reverse() : records);
}

test("F1 the group union keeps thirty links on one picture", () => {
  const links = Array.from({ length: 30 }, (_, i) => link(i));
  assert.deepEqual(group([{ imageRef: X, links: links.slice(0, 15) }, { imageRef: X, links: links.slice(15) }]),
    { row: { id: "0", imageRef: X, imageLinks: links }, overflow: [] });
});

test("F2 timestamp twins remain separate across beats", () => {
  const second = { imageRef: X, links: [video(20)] };
  assert.deepEqual(group([{ imageRef: X, links: [video(10)] }, second]),
    { row: { id: "0", imageRef: X, imageLinks: [video(10)], moreImages: [second] }, overflow: [] });
});

function random(seed: number) {
  let state = (seed * 2654435761) >>> 0 || 1;
  return (n: number) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state >>> 8) / 16777216 * n);
  };
}

function rawGallery(items: GalleryItem[]): GalleryRow {
  const [head, ...later] = items;
  const row: GalleryRow = { imageRef: head?.imageRef ?? null };
  if (head?.links) row.imageLinks = head.links;
  if (later.length) row.moreImages = later;
  return row;
}

test("A3 A6 A8 seeded load, reopen, join and shared fold preserve the recorded pictures, posters and located links", () => {
  const runtime = createFlowLoadRuntime();
  for (let seed = 1; seed <= 1500; seed++) {
    const pick = random(seed), thumb = picture(pick(6)), spare = picture(6 + pick(6));
    const href = "https://youtu.be/v" + pick(4) + "?t=";
    const first = { href: href + 10, poster: true }, second = { href: href + 20, poster: true };
    const path = { name: "clip.mp4", size: pick(9), location: { kind: "path" as const, path: "C:/clips/clip.mp4" } };
    const bundled = { ...path, location: { kind: "bundled" as const, name: "clip.mp4" } };
    const extras = Array.from({ length: seed % 12 === 0 ? 18 : pick(4) }, (_, i) => link(seed + i));
    const files = Array.from({ length: pick(3) }, (_, i) => ({ name: "notes-" + i + ".pdf", size: i + 1 }));
    const later = Array.from({ length: seed % 16 === 0 ? 51 + pick(7) : pick(4) }, (_, i) => ({ imageRef: picture(20 + i) }));
    const left = [{ imageRef: thumb, links: [first, path, ...files] }, { imageRef: thumb, links: [second] }, ...later];
    const right = [{ imageRef: spare, links: [first, bundled, ...extras] }, { imageRef: thumb }];
    const expected = rawGallery([{ imageRef: thumb, links: [first, bundled, ...files, ...extras] }, { imageRef: spare },
      { imageRef: thumb, links: [second] }, ...later, { imageRef: thumb }]);
    const items = [...left, ...right];
    const label = "seed " + seed;
    assert.deepEqual(load(rawGallery(items)), expected, label);
    assert.deepEqual(load(expected), expected, label);
    for (const reverse of [false, true]) assert.deepEqual(group(items, reverse), { row: { id: "0", ...expected }, overflow: [] }, label);
    const doc = runtime.load({ rows: [{ id: "a", ...rawGallery(left) }, { id: "b", ...rawGallery(right) }] });
    const joined = joinWithPrevious(doc, "b", runtime.ports);
    assert.ok(joined && "rows" in joined, label);
    assert.deepEqual(joined.rows[0]?.["moreImages"], expected.moreImages, label);
    assert.deepEqual(joined.rows[0]?.["imageLinks"], [first, bundled, ...extras, ...files], label);
    assert.deepEqual(joined.rows[0]?.["imageRef"], expected.imageRef, label);
  }
});

test("legacy extra posters become separate videos and alternate names reach the open reporter", () => {
  const names = new Set<string>();
  const row: GalleryRow = { imageRef: X, imageName: "First", imageLinks: [video(10), video(20), link(1)],
    moreImages: [{ imageRef: X, name: "Later", links: [video(10)] }] };
  normalizeRowGallery(row, images, { otherNames: names });
  assert.deepEqual(row, { imageRef: X, imageName: "First", imageLinks: [video(10), link(1)], moreImages: [{ links: [video(20)] }] });
  assert.deepEqual([...names], ["Later"]);
});

test("opening a legacy picture with two names lists the unused name on the beat", () => {
  const notices: Parameters<typeof galleryOverflowNotice>[1][number][] = [];
  const doc = migrateRows({ rows: [{ id: "r", imageRef: X, imageName: "First", moreImages: [{ imageRef: X, name: "Later" }] }] },
    { ...fakeMigration().ports, onGalleryOverflow: entry => notices.push(entry) });
  assert.equal(doc.rows[0]?.["imageName"], "First");
  assert.deepEqual(notices, [{ rowId: "r", kept: 1, dropped: 0, otherNames: ["Later"] }]);
  assert.match(galleryOverflowNotice(doc, notices), /Other names: Later\./);
});

test("spare thumbnails already present as pictures retain their stored position", () => {
  const items = [{ imageRef: X, links: [video(10)] }, { imageRef: Y, links: [video(10)] }, { imageRef: A }, { imageRef: Y }];
  assert.deepEqual(load(rawGallery(items)), rawGallery([items[0] as GalleryItem, { imageRef: A }, { imageRef: Y }]));
});

const writes = [
  (row: GalleryRow) => addGalleryVideo(row, video(10), null),
  (row: GalleryRow) => addGalleryPicture(row, X, ""),
  (row: GalleryRow) => setVideoThumbnail(row, "u:" + video(10).href, X),
  (row: GalleryRow) => addGalleryVideo(row, video(20), X)
];
for (const [index, action] of ["add video", "add picture", "set thumbnail", "add timestamp twin"].entries()) {
  test("A3 recorded " + action + " detects a skipped write", () => {
    const expected = { imageRef: X, imageLinks: [video(10)], moreImages: [{ imageRef: X }, { imageRef: X, links: [video(20)] }] };
    for (const skip of [false, true]) {
      const row: GalleryRow = {};
      writes.forEach((write, i) => { if (!skip || i !== index) write(row); });
      if (skip) assert.notDeepEqual(row, expected);
      else assert.deepEqual(row, expected);
    }
  });
}

const marks = [{ kind: "text", color: "#111111", size: 0.1, x: 0.2, y: 0.3, text: "label" }];
for (const action of ["replace", "annotate", "remove poster"]) {
  test("A3 recorded " + action + " detects a skipped identity change", () => {
    const initial = rawGallery([{ imageRef: X, links: [video(10)] }, { imageRef: action === "remove poster" ? X : Y }]);
    const row = structuredClone(initial);
    let expected: GalleryRow;
    if (action === "remove poster") {
      removeGalleryLink(row, 0, "u:" + video(10).href);
      expected = { imageRef: X };
    } else if (action === "replace") {
      replaceGalleryPicture(row, 1, X, "");
      expected = rawGallery([{ imageRef: X, links: [video(10)] }, { imageRef: X }]);
    } else {
      annotateGallerySlot(row, 1, X, Y, marks);
      expected = rawGallery([{ imageRef: X, links: [video(10)] }, { imageRef: X, annotation: { imageRef: Y, marks } }]);
    }
    assert.deepEqual(row, expected);
    assert.notDeepEqual(initial, expected);
  });
}
