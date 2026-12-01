import "./_dom.mjs";
import "./_preferences-started.mjs";
import "./_export-services-started.mjs";
import "./_project-file-services-started.mjs";
import "./_merge-started.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { migrateDocument } from "../bootstrap/startup/document-entry.ts";
import { mergeStates } from "../bootstrap/wiring/document-merge.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { parseSplitpageFile } from "../adapters/formats/splitpage-file.ts";
import { projectSharedGroupGallery } from "../core/collab/projection/gallery.ts";
import { addGalleryPicture, rowSlots, setRowSlots } from "../core/document/gallery.ts";
import { image } from "./golden-helpers.mjs";

const picture = n => ({ sha256: n.toString(16).padStart(64, "0"), width: 1, height: 1, mime: "image/png" });
const pictures = (first, length) => Array.from({ length }, (_, i) => ({ imageRef: picture(first + i) }));
const links = (first, length) => Array.from({ length }, (_, i) => ({ href: "https://example.test/" + (first + i) }));
const raw = row => ({ schema: 5, docId: "d" + "1".repeat(32), rows: [{ id: "r1", ...row }] });
const load = row => migrateRows(raw(row));
const reopen = doc => migrateDocument(parseSplitpageFile(buildSplitpageFile(exportDocumentOf(doc))), { kind: "file" });
const hrefs = (doc, index) => rowSlots(doc.rows[0])[index].links.map(link => link.href).sort();
const shas = doc => rowSlots(doc.rows[0]).map(slot => slot.ref.sha256).sort();

test("L3: opening and reopening a gallery keeps all 25 extra links", () => {
  const extra = links(0, 25);
  const doc = load({ imageRef: picture(0), imageLinks: extra });
  assert.deepEqual(hrefs(doc, 0), extra.map(link => link.href).sort());
  assert.deepEqual(reopen(doc), doc);
});

test("G6: merging distinct sets of 11 links keeps all 22 on the same picture through reopen", () => {
  const imageRef = picture(1);
  const withLinks = links => load({ imageRef: picture(0), moreImages: [{ imageRef, links }] });
  const base = withLinks([]), mine = withLinks(links(0, 11)), theirs = withLinks(links(11, 11));
  for (const [left, right] of [[mine, theirs], [theirs, mine]]) {
    const { merged } = mergeStates(base, left, right);
    assert.deepEqual(hrefs(merged, 1), links(0, 22).map(link => link.href).sort());
    assert.deepEqual(reopen(merged), merged);
  }
});

test("G7: either merge direction keeps the cover and all 70 later pictures through reopen", () => {
  const withPictures = moreImages => load({ imageRef: picture(0), moreImages });
  const common = pictures(1, 30);
  const base = withPictures(common), mine = withPictures(common.concat(pictures(31, 20))), theirs = withPictures(common.concat(pictures(51, 20)));
  for (const [left, right] of [[mine, theirs], [theirs, mine]]) {
    const { merged } = mergeStates(base, left, right);
    assert.deepEqual(shas(merged), pictures(0, 71).map(item => item.imageRef.sha256).sort());
    assert.deepEqual(reopen(merged), merged);
  }
});

test("F1: a shared group folded by picture keeps all 30 links on that picture through reopen", () => {
  const root = { id: "r1" }, child = { id: "r2" };
  const imageRef = picture(0);
  const records = [root, child].map((beat, i) => ({ key: "item-" + i, fields: {
    beat: beat.id, picture: { imageRef }, links: links(i * 15, 15).map(fields => ({ fields }))
  } }));
  const { row, overflow } = projectSharedGroupGallery(root, [root, child], records);
  assert.deepEqual(overflow, []);
  assert.equal(rowSlots(row).length, 1);
  const doc = load(row);
  assert.deepEqual(hrefs(doc, 0), links(0, 30).map(link => link.href).sort());
  assert.deepEqual(reopen(doc), doc);
});

test("a valid merged file reopens with all 621 pictures and 220 links", () => {
  const images = Array.from({ length: 621 }, (_, i) => image("png", i + 1, 1));
  const same = { visualImage: images[0].dataUrl };
  const more = images.slice(1).map(({ dataUrl }) => ({ visualImage: dataUrl }));
  const mine = load({ ...same, imageLinks: links(0, 110), moreImages: more.slice(0, 310) });
  const theirs = load({ ...same, imageLinks: links(110, 110), moreImages: more.slice(310) });
  const { merged } = mergeStates(load(same), mine, theirs);
  assert.deepEqual(shas(merged), images.map(item => item.sha256).sort());
  assert.deepEqual(hrefs(merged, 0), links(0, 220).map(link => link.href).sort());
  assert.deepEqual(migrateRows(structuredClone(merged)), merged);
  const saved = parseSplitpageFile(buildSplitpageFile(exportDocumentOf(merged)));
  assert.deepEqual([saved.rows[0].visualImage, ...saved.rows[0].moreImages.map(item => item.visualImage)].sort(),
    images.map(item => item.dataUrl).sort());
  assert.equal(saved.rows[0].imageLinks.length, 220);
  const overflow = [];
  const opened = migrateDocument(saved, { kind: "file" }, notice => overflow.push(notice));
  assert.deepEqual(opened, merged);
  assert.deepEqual(overflow, []);
});

test("malformed gallery arrays still have a safety ceiling and report all entries dropped for it", () => {
  const file = raw({
    imageRef: picture(0),
    moreImages: [...pictures(1, 620), null],
    imageLinks: [...links(0, 220), null]
  });
  const overflow = [];
  const opened = migrateDocument(parseSplitpageFile(JSON.stringify(file)), { kind: "file" }, notice => overflow.push(notice));
  assert.equal(rowSlots(opened.rows[0]).length, 610);
  assert.equal(opened.rows[0].imageLinks.length, 200);
  assert.deepEqual(overflow, [{ rowId: "r1", kept: 610, dropped: 11, links: [{ kept: 200, dropped: 20 }] }]);
  assert.deepEqual(reopen(opened), opened);
});

function random(seed) {
  let state = (seed * 2654435761) >>> 0 || 1;
  return n => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state >>> 8) / 16777216 * n);
  };
}

function seededCase(seed) {
  const pick = random(seed);
  const crowded = pick(2) === 0;
  const itemCount = crowded ? 54 + pick(4) : pick(8);
  const linkCount = crowded ? 16 + pick(4) : pick(4);
  return {
    row: { imageRef: picture(0), moreImages: pictures(1, itemCount), imageLinks: links(0, linkCount) },
    mine: { items: pictures(101, 1 + pick(3)), links: links(101, 1 + pick(Math.min(7, 20 - linkCount))) },
    theirs: { items: pictures(201, 1 + pick(3)), links: links(201, 1 + pick(Math.min(7, 20 - linkCount))) }
  };
}

function edit(base, additions, skip) {
  const doc = structuredClone(base);
  const row = doc.rows[0];
  if (skip !== "picture") {
    for (const { imageRef } of additions.items) addGalleryPicture(row, imageRef, "");
  }
  if (skip !== "link") {
    const slots = rowSlots(row);
    slots[0].links = slots[0].links.concat(additions.links);
    setRowSlots(row, slots);
  }
  return doc;
}

function expectedGallery({ row, mine, theirs }) {
  return {
    pictures: [{ imageRef: row.imageRef }, ...row.moreImages, ...mine.items, ...theirs.items].map(item => item.imageRef.sha256).sort(),
    links: [...row.imageLinks, ...mine.links, ...theirs.links].map(link => link.href).sort()
  };
}

function assertGallery(doc, expected, seed) {
  assert.deepEqual(shas(doc), expected.pictures, "pictures, seed " + seed);
  assert.deepEqual(hrefs(doc, 0), expected.links, "links, seed " + seed);
}

test("A5 and A7: 1,500 gallery inputs keep all their pictures and links through a .splitpage reopen", () => {
  for (let seed = 1; seed <= 1500; seed++) {
    const c = seededCase(seed);
    const expected = expectedGallery(c);
    const doc = migrateDocument(raw({
      imageRef: c.row.imageRef,
      moreImages: [...c.row.moreImages, ...c.mine.items, ...c.theirs.items],
      imageLinks: [...c.row.imageLinks, ...c.mine.links, ...c.theirs.links]
    }), { kind: "file" });
    assertGallery(doc, expected, seed);
    assert.deepEqual(reopen(doc), doc, "file fixpoint, seed " + seed);
  }
});

test("A5 and A7: 3,000 seeded pairs keep both copies' additions and reach a migration and file fixpoint", () => {
  let full = 0, fullLinks = 0;
  for (let seed = 1; seed <= 3000; seed++) {
    const c = seededCase(seed);
    const expected = expectedGallery(c);
    if (expected.pictures.length >= 61) full++;
    if (expected.links.length >= 20) fullLinks++;
    const base = load(c.row), mine = edit(base, c.mine), theirs = edit(base, c.theirs);
    for (const ancestor of [base, null]) {
      for (const [left, right] of [[mine, theirs], [theirs, mine]]) {
        const { merged } = mergeStates(ancestor, left, right);
        assertGallery(merged, expected, seed);
        assert.deepEqual(migrateRows(structuredClone(merged)), merged, "migration fixpoint, seed " + seed);
        assert.deepEqual(reopen(merged), merged, "file fixpoint, seed " + seed);
      }
    }
  }
  assert.ok(full >= 100, full + " galleries reached the item limit");
  assert.ok(fullLinks >= 100, fullLinks + " galleries reached the link limit");
});

for (const [skipped, expectedFailure] of [["picture", /pictures, seed 1/], ["link", /links, seed 1/]]) {
  test("A7 no-op control catches a recorded " + skipped + " addition that never reaches the gallery", () => {
    const c = seededCase(1), base = load(c.row);
    const { merged } = mergeStates(base, edit(base, c.mine, skipped), edit(base, c.theirs));
    assert.throws(() => assertGallery(merged, expectedGallery(c), 1), expectedFailure);
  });
}
