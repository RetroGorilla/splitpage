import { rowContentEqual } from "../core/merge/rows.ts";
import "./_dom.mjs";
import "./_export-services-started.mjs";
import "./_project-file-services-started.mjs";
import "./_preferences-started.mjs";
import { liveWithAssets } from "./_export-now.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { intern } from "../adapters/storage/02c-blobs.ts";
import {
  addGalleryPicture, addGalleryVideo, moveGallerySlot, removeGalleryLink, removeGallerySlot, replaceGalleryPicture, rowSlots, setVideoThumbnail,
  videoLinkKey
} from "../core/document/gallery.ts";
import { mergeStates } from "../bootstrap/wiring/document-merge.ts";
import "./_merge-started.mjs";
import { mountProductionTagsFeature as initTags } from "../bootstrap/wiring/production-tags.ts";
import { markdownExportImages, toMarkdownDoc } from "../adapters/formats/export-text.ts";
import { exportAssetsNow } from "../adapters/formats/export-assets.ts";
import { parseImportRows } from "../adapters/formats/import-text.ts";
import { buildDocx, docxToRows } from "../adapters/formats/docx.ts";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { refsIn } from "../../shared/blob-policy.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { parseSplitpageFile } from "../adapters/formats/splitpage-file.ts";
import { loadTestDocument } from "./_document.mjs";

initTags();

const jpegBytes = (w, h, salt) => new Uint8Array([0xFF, 0xD8, 0xFF, 0xC0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, salt || 0, 0xFF, 0xD9]);
const P1 = intern(jpegBytes(300, 200, 1));
const P2 = intern(jpegBytes(200, 300, 2));
const P3 = intern(jpegBytes(100, 100, 3));

function doc(rows) {
  return migrateRows({ schema: 2, title: "Gallery", comments: [], rows: rows.map((r, i) => Object.assign({ id: "r" + i, visualText: "", audioText: "", status: "todo" }, r)) });
}

test("mergeStates keeps a video link removed after the other editor sets its thumbnail (#1278)", () => {
  for (const ref of [null, P2]) {
    const base = doc([{ imageRef: P1, moreImages: [{ ...(ref ? { imageRef: ref } : {}), links: [{ name: "take.mp4", size: 3, poster: true }] }] }]);
    const removed = structuredClone(base), changed = structuredClone(base);
    removeGalleryLink(removed.rows[0], 1, videoLinkKey(base.rows[0].moreImages[0].links[0]));
    changed.rows[0].moreImages[0].imageRef = P3;
    for (const [mine, theirs] of [[removed, changed], [changed, removed]]) {
      const result = mergeStates(base, mine, theirs);
      assert.deepEqual(result.conflicts, []);
      assert.deepEqual(result.merged.rows[0].moreImages.map((it) => it.imageRef.sha256).sort(), [P3, ref].filter(Boolean).map((p) => p.sha256).sort(),
        "the video link stays removed and its new thumbnail stays as a picture, as does an old thumbnail the removal left");
      assert.ok(result.merged.rows[0].moreImages.every((it) => !it.links));
      assert.equal(rowSlots(migrateRows(structuredClone(result.merged)).rows[0]).some((slot) => slot.links.length), false);
    }
  }
});

test("a video that two items held is one item when loaded, its second picture a tile, and its removal survives a thumbnail change (#1278)", () => {
  const link = { name: "shared.mp4", size: 3, poster: true };
  const base = doc([{ imageRef: P1, imageLinks: [link], moreImages: [{ imageRef: P2, links: [link] }] }]);
  assert.deepEqual(base.rows[0].moreImages, [{ imageRef: P2 }], "a later item holding the same video is the same item; its picture stays");
  const removed = structuredClone(base), changed = structuredClone(base);
  removeGalleryLink(removed.rows[0], 0, videoLinkKey(link));
  changed.rows[0].imageRef = P3;
  for (const [mine, theirs] of [[removed, changed], [changed, removed]]) {
    const result = mergeStates(base, mine, theirs);
    assert.deepEqual(result.conflicts, []);
    assert.equal(result.merged.rows[0].imageRef.sha256, P1.sha256, "the copy that took the link off keeps its picture first");
    assert.equal(result.merged.rows[0].imageLinks, undefined);
    assert.deepEqual(result.merged.rows[0].moreImages.map((it) => it.imageRef.sha256).sort(), [P2.sha256, P3.sha256].sort(),
      "the new thumbnail stays as a picture");
    assert.ok(result.merged.rows[0].moreImages.every((it) => !it.links));
  }
});

test("mergeStates keeps a video removed when the other side moves it onto another picture (#1278)", () => {
  const v = { name: "reassigned.mp4", size: 3, poster: true };
  const w = { name: "original.mp4", size: 4, poster: true };
  const filler = intern(jpegBytes(75, 75, 4));
  const base = doc([{ imageRef: filler, moreImages: [{ imageRef: P1, links: [v] }, { imageRef: P2, links: [w] }] }]);
  const removed = structuredClone(base), changed = structuredClone(base);
  changed.rows[0].moreImages.shift();
  changed.rows[0].moreImages[0].links = [v];
  delete removed.rows[0].moreImages[0].links;
  for (const [mine, theirs] of [[removed, changed], [changed, removed]]) {
    const result = mergeStates(base, mine, theirs);
    assert.deepEqual(result.conflicts, []);
    assert.deepEqual(result.merged.rows[0].moreImages.map((it) => it.imageRef.sha256).sort(), [P1.sha256, P2.sha256].sort(),
      "the picture the removal left and the video's new thumbnail both stay, as pictures");
    assert.ok(result.merged.rows[0].moreImages.every((it) => !it.links), "both video links stay removed");
  }
});

test("migrateRows keeps a gallery, and makes it safe", () => {
  const s = doc([
    { imageRef: P1, imageLinks: [{ href: "https://youtu.be/abc", poster: true }, { href: "javascript:alert(1)" }, { href: "https://youtu.be/abc" }, { name: "<b>take</b>.mp4", size: 12, extra: 1 }, "junk"],
      moreImages: [{ imageRef: P2, links: [{ href: "https://vimeo.com/1" }] }, { imageRef: P1 }, { imageRef: { sha256: "x" } }, null, { imageRef: P3, bogus: true }] },
    { imageRef: null, moreImages: [{ imageRef: P3, links: [{ href: "https://loom.com/share/x" }] }] },
    { imageRef: P1 }
  ]);
  const r0 = s.rows[0];
  assert.deepEqual(r0.imageLinks, [{ href: "https://youtu.be/abc", poster: true }, { name: "take.mp4", size: 12 }]);
  assert.deepEqual(r0.moreImages, [
    { imageRef: P2, links: [{ href: "https://vimeo.com/1" }] },
    { imageRef: P1 },
    { imageRef: P3 }
  ], "a bad record and a non-object are dropped; the first item is a video, so a picture it shows is its own item");
  assert.equal(s.rows[1].imageRef.sha256, P3.sha256);
  assert.deepEqual(s.rows[1].imageLinks, [{ href: "https://loom.com/share/x" }]);
  assert.equal(s.rows[1].moreImages, undefined);
  assert.ok(!("imageLinks" in s.rows[2]) && !("moreImages" in s.rows[2]));
  assert.deepEqual(migrateRows(JSON.parse(JSON.stringify(s))).rows, s.rows);
  assert.deepEqual(refsIn(s).sort(), [P1.sha256, P2.sha256, P3.sha256].sort());
});

test("the slot operations: every picture and video its own item; replace, move, remove, a link off", () => {
  const row = doc([{}]).rows[0];
  assert.equal(addGalleryVideo(row, { href: "https://youtu.be/v1" }, null), 0);
  assert.deepEqual(rowSlots(row).map((s) => [s.ref, s.links.length]), [[null, 1]], "a video with no thumbnail: a placeholder item");
  assert.equal(addGalleryPicture(row, P1), 1, "a picture goes after it, never over it");
  assert.equal(addGalleryPicture(row, P2), 2);
  assert.equal(addGalleryPicture(row, P1), 1, "never twice");
  assert.equal(addGalleryVideo(row, { href: "https://youtu.be/v2" }, P3), 3, "a video on a scene with pictures: a tile of its own, its thumbnail its picture");
  assert.equal(addGalleryVideo(row, { href: "https://youtu.be/v1" }, null), 0, "the same video twice is one item");
  assert.deepEqual(row.moreImages[2], { imageRef: P3, links: [{ href: "https://youtu.be/v2", poster: true }] });
  replaceGalleryPicture(row, 1, P2);
  assert.equal(rowSlots(row).length, 3, "a picture already there: the replaced slot goes");
  moveGallerySlot(row, 2, 0);
  assert.equal(row.imageRef.sha256, P3.sha256, "a video tile can be the cover");
  assert.deepEqual(row.imageLinks, [{ href: "https://youtu.be/v2", poster: true }]);
  assert.ok(removeGalleryLink(row, 1, videoLinkKey({ href: "https://youtu.be/v1", poster: true })));
  assert.equal(rowSlots(row).length, 2, "a placeholder with no link left is nothing");
  removeGallerySlot(row, 0);
  assert.equal(row.imageRef.sha256, P2.sha256, "the next moves up");
  assert.ok(!("imageLinks" in row) && !("moreImages" in row));
  removeGallerySlot(row, 0);
  assert.equal(row.imageRef, null);
  assert.deepEqual(rowSlots(row), []);
});

test("a video item survives migrateRows, refsIn and a .splitpage round trip", () => {
  const s = doc([{ imageRef: P1, moreImages: [{ links: [{ href: "https://vimeo.com/9", poster: true }] }, { links: [{ href: "https://vimeo.com/x" }] }, { imageRef: P2, links: [{ name: "a.mp4", size: 1, poster: true }] }] }]);
  assert.deepEqual(s.rows[0].moreImages, [
    { links: [{ href: "https://vimeo.com/9", poster: true }] },
    { imageRef: P2, links: [{ name: "a.mp4", size: 1, poster: true }] }
  ], "an item with neither a picture nor a video of its own is dropped");
  assert.deepEqual(refsIn(s).sort(), [P1.sha256, P2.sha256].sort());
  const back = migrateRows(parseSplitpageFile(buildSplitpageFile(exportDocumentOf(s))));
  assert.deepEqual(back.rows[0].moreImages, s.rows[0].moreImages);
});

test("the merge keeps both sides' pictures and links, and either side's removals", () => {
  const base = doc([{ visualText: "v", imageRef: P1, moreImages: [{ imageRef: P2 }] }]);
  const mine = JSON.parse(JSON.stringify(base));
  const theirs = JSON.parse(JSON.stringify(base));
  mine.rows[0].moreImages.push({ imageRef: P3 });
  mine.rows[0].imageLinks = [{ href: "https://youtu.be/mine" }];
  theirs.rows[0].moreImages[0].links = [{ href: "https://vimeo.com/theirs" }];
  let out = mergeStates(base, mine, theirs).merged;
  assert.deepEqual(out.rows[0].moreImages, [
    { imageRef: P2, links: [{ href: "https://vimeo.com/theirs" }] },
    { imageRef: P3 }
  ]);
  assert.deepEqual(out.rows[0].imageLinks, [{ href: "https://youtu.be/mine" }]);
  assert.equal(out.comments.length, 0, "never a conflict card");
  const theirs2 = JSON.parse(JSON.stringify(base));
  delete theirs2.rows[0].moreImages;
  out = mergeStates(base, mine, theirs2).merged;
  assert.deepEqual(out.rows[0].moreImages, [{ imageRef: P3 }]);
  assert.equal(rowContentEqual(base.rows[0], mine.rows[0]), false);
  assert.equal(rowContentEqual(base.rows[0], JSON.parse(JSON.stringify(base.rows[0]))), true);
});

test("a .splitpage file carries every picture inline and reads back the same gallery", () => {
  const s = doc([{ imageRef: P1, imageLinks: [{ href: "https://youtu.be/abc", poster: true }], moreImages: [{ imageRef: P2, links: [{ name: "b.mov", size: 3 }] }] }]);
  const text = buildSplitpageFile(exportDocumentOf(s));
  const raw = JSON.parse(text);
  assert.ok(raw.rows[0].visualImage.indexOf("data:image/jpeg;base64,") === 0);
  assert.ok(raw.rows[0].moreImages[0].visualImage.indexOf("data:image/jpeg;base64,") === 0, "a further picture inline too");
  assert.ok(!("imageRef" in raw.rows[0].moreImages[0]));
  const back = migrateRows(parseSplitpageFile(text));
  assert.deepEqual(back.rows[0].moreImages, s.rows[0].moreImages);
  assert.deepEqual(back.rows[0].imageLinks, s.rows[0].imageLinks);
  assert.equal(back.rows[0].imageRef.sha256, P1.sha256);
});

test("Word: every picture in the Visual cell, the video links under them, and back again as items", async () => {
  loadTestDocument(doc([
    { visualText: "Wide", audioText: "Hello.", imageRef: P1, imageLinks: [{ href: "https://youtu.be/abc", poster: true }],
      moreImages: [{ imageRef: P2 }, { links: [{ name: "take one.mp4", size: 3, poster: true }] }, { imageRef: P3 }] },
    { visualText: "▶ not a caption, just words", audioText: "Two." }
  ]));
  const parsed = await docxToRows(new File([buildDocx(...liveWithAssets())], "g.docx"));
  const r0 = parsed.rows[0];
  assert.equal(r0.imageRef.sha256, P1.sha256);
  assert.deepEqual((r0.moreImages || []).map((m) => m.imageRef ? m.imageRef.sha256 : m.links[0].href || m.links[0].name),
    [P2.sha256, P3.sha256, "https://youtu.be/abc", "take one.mp4"]);
  assert.ok(r0.moreImages.slice(2).every((m) => m.links.length === 1 && m.links[0].poster === true));
  assert.equal(r0.visualText.indexOf("youtu.be"), -1, "the links are not the scene's words");
  assert.ok(parsed.rows[1].visualText.indexOf("not a caption, just words") !== -1);
});

test("Markdown names every picture and every link", () => {
  loadTestDocument(doc([{ visualText: "Wide", audioText: "Hello.", imageRef: P1, imageLinks: [{ href: "https://youtu.be/abc" }],
    moreImages: [{ imageRef: P2, links: [{ name: "b.mov", size: 3 }] }] }]));
  const md = toMarkdownDoc(exportDocumentOf(currentDocument()));
  assert.ok(md.indexOf("](images/beat-A-1.jpg)") !== -1);
  assert.ok(md.indexOf("](images/beat-A-1-2.jpg)") !== -1);
  assert.ok(md.indexOf("▶ [youtu.be/abc](https://youtu.be/abc)") !== -1);
  assert.ok(md.indexOf("▶ b.mov _(video file)_") !== -1);
});

test("Markdown image links and bundle names use full beat numbers across scenes", () => {
  loadTestDocument(migrateRows({ title: "Pictures by scene", rows: [
    { id: "a1", visualText: "First", audioText: "One", imageRef: P1 },
    { id: "a2", visualText: "Second", audioText: "Two", imageRef: P1 },
    { id: "a3", visualText: "Third", audioText: "Three", imageRef: P1, moreImages: [{ imageRef: P2 }] },
    { id: "b1", visualText: "Fourth", audioText: "Four", imageRef: P1, moreImages: [{ imageRef: P3 }] }
  ], sections: [{ id: "named", name: "Second scene", firstSceneId: "b1" }] }));
  const captured = exportDocumentOf(currentDocument());
  const assets = exportAssetsNow(captured);
  const names = markdownExportImages(captured, assets).map(picture => picture.path);
  assert.deepEqual(names, ["images/beat-A-1.jpg", "images/beat-A-2.jpg", "images/beat-A-3.jpg",
    "images/beat-A-3-2.jpg", "images/beat-B-1.jpg", "images/beat-B-1-2.jpg"]);
  assert.equal(new Set(names).size, names.length);
  const markdown = toMarkdownDoc(captured, { assets });
  for (const name of names) assert.ok(markdown.includes("](" + name + ")"), name);
  assert.deepEqual(parseImportRows(markdown, "twocolumn").map(({ visualText, audioText }) => [visualText, audioText]),
    [["First", "One"], ["Second", "Two"], ["Third", "Three"], ["Fourth", "Four"]]);
});

test("Markdown still recognizes old scene-numbered primary and additional image references", () => {
  const markdown = "# Legacy\n\n### Scene 03 · 00:00\n\n![visual for scene 03](images/scene-03.jpg)\n\n" +
    "![visual 2 for scene 03](images/scene-03-2.jpg)\n\n*Visual —* Third\n\nThree\n\n---\n";
  assert.deepEqual(parseImportRows(markdown, "twocolumn"), [{ visualText: "Third", audioText: "Three" }]);
});

test("a full gallery refuses another picture or video, so a save never drops one", () => {
  const pictures = Array.from({ length: 62 }, (_, i) => intern(jpegBytes(50 + i, 40, i)));
  const row = doc([{ imageRef: pictures[0], moreImages: pictures.slice(1, 61).map((imageRef) => ({ imageRef })) }]).rows[0];
  assert.equal(rowSlots(row).length, 61);
  assert.equal(addGalleryPicture(row, pictures[61], "extra.png"), -1);
  assert.equal(addGalleryVideo(row, { href: "https://youtu.be/full" }, null), -1);
  assert.equal(addGalleryPicture(row, pictures[5]), 5, "a picture already there is still found");
  assert.equal(rowSlots(row).length, 61);
  const saved = migrateRows(JSON.parse(JSON.stringify({ schema: 2, title: "Full", comments: [], rows: [row] })));
  assert.deepEqual(rowSlots(saved.rows[0]).map((s) => s.ref.sha256), rowSlots(row).map((s) => s.ref.sha256));
});

const TAKE1 = { name: "take1.webm", size: 10, duration: 1.5 };
const TAKE2 = { name: "take2.webm", size: 20, duration: 2.5 };
const slotNames = (r) => rowSlots(r).flatMap((s) => s.links.map((l) => l.name || l.href));
const reopen = (d) => migrateRows(JSON.parse(JSON.stringify(d)));

test("two videos with the same first frame both survive a save", () => {
  const row = doc([{ imageRef: P1 }]).rows[0];
  assert.equal(addGalleryVideo(row, TAKE1, P3), 1);
  assert.equal(addGalleryVideo(row, TAKE2, P3), 2);
  assert.equal(addGalleryVideo(row, { href: "https://youtu.be/same" }, P1), 3);
  assert.deepEqual(slotNames(row), ["take1.webm", "take2.webm", "https://youtu.be/same"]);
  const saved = reopen({ schema: 2, title: "Takes", comments: [], rows: [row] });
  assert.deepEqual(slotNames(saved.rows[0]), slotNames(row));
  assert.deepEqual(rowSlots(saved.rows[0]).map((s) => s.ref && s.ref.sha256), [P1.sha256, P3.sha256, P3.sha256, P1.sha256],
    "each video keeps its thumbnail, even one that is also a picture in the gallery");
});

test("a moved video dropped on its beat again keeps both videos that share a first frame", () => {
  const first = doc([{ imageRef: P1 }]);
  addGalleryVideo(first.rows[0], TAKE1, P3);
  addGalleryVideo(first.rows[0], TAKE2, P3);
  const opened = reopen(first);
  assert.equal(addGalleryVideo(opened.rows[0], { ...TAKE2, location: { kind: "bundled", name: "take2.webm" } }, P3), 2);
  const again = reopen(opened);
  assert.deepEqual(slotNames(again.rows[0]), ["take1.webm", "take2.webm"]);
  assert.deepEqual(rowSlots(again.rows[0])[2].links[0].location, { kind: "bundled", name: "take2.webm" });
});

test("taking one video's link off keeps the other video that shares its first frame through a save", () => {
  const row = doc([{ imageRef: P1 }]).rows[0];
  addGalleryVideo(row, TAKE1, P3);
  addGalleryVideo(row, TAKE2, P3);
  assert.equal(removeGalleryLink(row, 1, videoLinkKey(TAKE1)), true);
  const saved = reopen({ schema: 2, title: "Takes", comments: [], rows: [row] }).rows[0];
  assert.deepEqual(rowSlots(saved).map((s) => [s.ref && s.ref.sha256, s.links.map((l) => l.name)]),
    [[P1.sha256, []], [P3.sha256, []], [P3.sha256, ["take2.webm"]]]);
});

for (const [what, cover, thumbnail] of [["with a cover", P1, P3], ["with no cover", null, P3], ["with no cover or thumbnails", null, null]]) {
  test("merging two copies that each added the same two videos in the opposite order keeps each video once, " + what, () => {
    const base = doc([cover ? { imageRef: cover } : {}]);
    const mine = structuredClone(base), theirs = structuredClone(base);
    addGalleryVideo(mine.rows[0], TAKE1, thumbnail);
    addGalleryVideo(mine.rows[0], TAKE2, thumbnail);
    addGalleryVideo(theirs.rows[0], TAKE2, thumbnail);
    addGalleryVideo(theirs.rows[0], TAKE1, thumbnail);
    const shapes = [];
    for (const [m, t] of [[mine, theirs], [theirs, mine]]) {
      const result = mergeStates(base, m, t);
      assert.deepEqual(result.conflicts, []);
      for (const merged of [result.merged.rows[0], reopen(result.merged).rows[0]]) {
        assert.deepEqual(slotNames(merged).sort(), ["take1.webm", "take2.webm"], "each video once, as its own item");
        assert.ok(rowSlots(merged).filter((s) => s.links.length).every((s) => s.links.length === 1 && s.links[0].poster));
      }
      shapes.push(rowSlots(reopen(result.merged).rows[0]).map((s) => [s.ref && s.ref.sha256, s.links.map((l) => l.name).join()]).sort());
    }
    assert.deepEqual(shapes[0], shapes[1], "both merge directions hold the same items");
  });
}

test("merging edits to two videos that share a first frame keeps each edit on its own video", () => {
  const base = doc([{ imageRef: P1 }]);
  addGalleryVideo(base.rows[0], TAKE1, P3);
  addGalleryVideo(base.rows[0], TAKE2, P3);
  const removed = structuredClone(base), moved = structuredClone(base);
  assert.equal(removeGallerySlot(removed.rows[0], 2), true);
  addGalleryVideo(moved.rows[0], { ...TAKE1, location: { kind: "bundled", name: "take1.webm" } }, P3);
  for (const [m, t] of [[removed, moved], [moved, removed]]) {
    const result = mergeStates(base, m, t);
    assert.deepEqual(result.conflicts, []);
    const merged = reopen(result.merged).rows[0];
    assert.deepEqual(slotNames(merged), ["take1.webm"]);
    assert.deepEqual(rowSlots(merged)[1].links[0].location, { kind: "bundled", name: "take1.webm" });
  }
});

test("a video one copy moves up to the cover and the other copy moves on disk is one item", () => {
  const base = doc([{ imageRef: P1 }]);
  addGalleryVideo(base.rows[0], TAKE1, P3);
  const promoted = structuredClone(base), moved = structuredClone(base);
  assert.equal(removeGallerySlot(promoted.rows[0], 0), true);
  addGalleryVideo(moved.rows[0], { ...TAKE1, location: { kind: "bundled", name: "take1.webm" } }, P3);
  for (const shared of [base, null]) {
    for (const [m, t] of [[promoted, moved], [moved, promoted]]) {
      const result = mergeStates(shared, m, t).merged;
      for (const merged of [result.rows[0], reopen(result).rows[0]]) {
        assert.deepEqual(slotNames(merged), ["take1.webm"], "the video is held once");
        assert.deepEqual(posterOf(merged, TAKE1)[0].links[0].location, { kind: "bundled", name: "take1.webm" }, "with its new place");
        assert.equal(posterOf(merged, TAKE1)[0].ref.sha256, P3.sha256);
        if (!shared) assert.ok(rowSlots(merged).some((s) => s.ref.sha256 === P1.sha256), "with no shared copy, nothing says the cover went");
      }
    }
  }
});

const pictureShas = (r) => rowSlots(r).map((s) => s.ref && s.ref.sha256).filter(Boolean).sort();
const linkKeys = (r) => rowSlots(r).flatMap((s) => s.links.map((l) => videoLinkKey(l))).sort();
const posterOf = (r, link) => rowSlots(r).filter((s) => s.links.some((l) => l.poster && videoLinkKey(l) === videoLinkKey(link)));

test("opening an older file that shows one video link on two tiles with different pictures keeps both pictures and every link", () => {
  const place = { kind: "bundled", name: "take1.webm" };
  for (const first of [P1, null]) {
    const legacy = { schema: 2, title: "Old", comments: [], rows: [{ id: "r0", visualText: "", audioText: "", status: "todo", imageRef: P3, moreImages: [
      { ...(first ? { imageRef: first } : {}), links: [{ ...TAKE1, poster: true }, { href: "https://example.test/one" }] },
      { imageRef: P2, name: "Second", links: [{ ...TAKE1, poster: true, location: place }, { href: "https://example.test/two" }] }
    ] }] };
    const opened = migrateRows(structuredClone(legacy));
    for (const row of [opened.rows[0], reopen(opened).rows[0]]) {
      assert.deepEqual(pictureShas(row), [P3, P2, first].filter(Boolean).map((p) => p.sha256).sort());
      assert.deepEqual(linkKeys(row), [TAKE1, { href: "https://example.test/one" }, { href: "https://example.test/two" }].map(videoLinkKey).sort());
      const video = posterOf(row, TAKE1);
      assert.equal(video.length, 1, "the video is one item");
      assert.deepEqual(video[0].links.find((l) => l.poster).location, place);
      assert.equal(video[0].ref.sha256, (first || P2).sha256, "a video with no thumbnail takes the other tile's picture");
      assert.ok(rowSlots(row).some((s) => s.ref.sha256 === P2.sha256 && s.name === "Second"));
    }
  }
});

test("a video one copy moves up to the cover keeps the thumbnail and place the other copy gave it", () => {
  const base = doc([{ imageRef: P1 }]);
  addGalleryVideo(base.rows[0], TAKE1, null);
  const promoted = structuredClone(base), fetched = structuredClone(base);
  assert.equal(removeGallerySlot(promoted.rows[0], 0), true);
  assert.equal(setVideoThumbnail(fetched.rows[0], videoLinkKey(TAKE1), P3), true);
  addGalleryVideo(fetched.rows[0], { ...TAKE1, location: { kind: "bundled", name: "take1.webm" } }, null);
  for (const [m, t] of [[promoted, fetched], [fetched, promoted]]) {
    const result = mergeStates(base, m, t);
    assert.deepEqual(result.conflicts, []);
    for (const merged of [result.merged.rows[0], reopen(result.merged).rows[0]]) {
      assert.deepEqual(rowSlots(merged).map((s) => [s.ref && s.ref.sha256, s.links]),
        [[P3.sha256, [{ ...TAKE1, poster: true, location: { kind: "bundled", name: "take1.webm" } }]]]);
    }
  }
});

for (const shared of [true, false]) {
  test("two copies that each add the same video at a different start time to an empty beat keep two items" + (shared ? "" : ", with no shared copy"), () => {
    const base = doc([{}]);
    const at10 = { href: "https://youtu.be/same?t=10" }, at20 = { href: "https://youtu.be/same?t=20" };
    const mine = structuredClone(base), theirs = structuredClone(base);
    addGalleryVideo(mine.rows[0], at10, P3);
    addGalleryVideo(theirs.rows[0], at20, P3);
    const shapes = [];
    for (const [m, t] of [[mine, theirs], [theirs, mine]]) {
      const result = mergeStates(shared ? base : null, m, t);
      assert.deepEqual(result.conflicts, []);
      for (const merged of [result.merged.rows[0], reopen(result.merged).rows[0]]) {
        for (const at of [at10, at20]) assert.deepEqual(posterOf(merged, at).map((s) => [s.ref.sha256, s.links.length]), [[P3.sha256, 1]]);
      }
      shapes.push(rowSlots(reopen(result.merged).rows[0]).map((s) => JSON.stringify([s.ref.sha256, s.links])).sort());
    }
    assert.deepEqual(shapes[0], shapes[1], "both merge directions hold the same items");
  });
}

test("two copies that each give a later video a different thumbnail keep both pictures, the same way in both directions", () => {
  const base = doc([{ imageRef: P1 }]);
  addGalleryVideo(base.rows[0], TAKE1, null);
  addGalleryVideo(base.rows[0], TAKE2, null);
  const mine = structuredClone(base), theirs = structuredClone(base);
  assert.equal(setVideoThumbnail(mine.rows[0], videoLinkKey(TAKE2), P2), true);
  assert.equal(setVideoThumbnail(theirs.rows[0], videoLinkKey(TAKE2), P3), true);
  const shapes = [];
  for (const [m, t] of [[mine, theirs], [theirs, mine]]) {
    const result = mergeStates(base, m, t);
    assert.deepEqual(result.conflicts, []);
    for (const merged of [result.merged.rows[0], reopen(result.merged).rows[0]]) {
      assert.deepEqual(pictureShas(merged), [P1, P2, P3].map((p) => p.sha256).sort());
      const video = posterOf(merged, TAKE2);
      assert.equal(video.length, 1);
      assert.ok([P2.sha256, P3.sha256].includes(video[0].ref.sha256), "one picture is the thumbnail, the other its own tile");
    }
    shapes.push(rowSlots(reopen(result.merged).rows[0]).map((s) => JSON.stringify([s.ref && s.ref.sha256, s.links])).sort());
  }
  assert.deepEqual(shapes[0], shapes[1], "both merge directions hold the same items");
});

const urls = (tag) => Array.from({ length: 10 }, (_, i) => ({ href: "https://example.test/" + tag + "/" + i }));

test("an older file with one video on two tiles that each hold ten more links keeps every link through a save", () => {
  const video = { href: "https://youtu.be/shared", poster: true };
  const legacy = { schema: 2, title: "Old", comments: [], rows: [{ id: "r0", visualText: "", audioText: "", status: "todo", imageRef: P3, moreImages: [
    { imageRef: P1, links: [video, ...urls("one")] },
    { imageRef: P2, links: [video, ...urls("two")] }
  ] }] };
  const want = [video, ...urls("one"), ...urls("two")].map(videoLinkKey).sort();
  const opened = migrateRows(structuredClone(legacy));
  for (const row of [opened.rows[0], reopen(opened).rows[0], reopen(reopen(opened)).rows[0]]) {
    assert.deepEqual(linkKeys(row), want);
    assert.deepEqual(pictureShas(row), [P1, P2, P3].map((p) => p.sha256).sort());
    assert.equal(posterOf(row, video).length, 1, "the video is one item");
    assert.ok(rowSlots(row).every((s) => s.links.length <= 20));
  }
  assert.deepEqual(reopen(opened).rows[0], opened.rows[0], "a save and reopen changes nothing");
});

for (const shared of [true, false]) {
  test("two copies that each put the same video at a different start time first, with ten more links, keep each link on its own video" + (shared ? "" : ", with no shared copy"), () => {
    const base = doc([{}]);
    const at10 = { href: "https://youtu.be/same?t=10" }, at20 = { href: "https://youtu.be/same?t=20" };
    const mine = structuredClone(base), theirs = structuredClone(base);
    addGalleryVideo(mine.rows[0], at10, P1);
    addGalleryVideo(theirs.rows[0], at20, P2);
    mine.rows[0].imageLinks.push(...urls("ten"));
    theirs.rows[0].imageLinks.push(...urls("twenty"));
    const shapes = [];
    for (const [m, t] of [[mine, theirs], [theirs, mine]]) {
      const result = mergeStates(shared ? base : null, m, t);
      assert.deepEqual(result.conflicts, []);
      for (const merged of [result.merged.rows[0], reopen(result.merged).rows[0]]) {
        assert.deepEqual(posterOf(merged, at10).map((s) => s.links.map(videoLinkKey).sort()), [[at10, ...urls("ten")].map(videoLinkKey).sort()]);
        assert.deepEqual(posterOf(merged, at20).map((s) => s.links.map(videoLinkKey).sort()), [[at20, ...urls("twenty")].map(videoLinkKey).sort()]);
      }
      shapes.push(rowSlots(reopen(result.merged).rows[0]).map((s) => JSON.stringify([s.ref && s.ref.sha256, s.links])).sort());
    }
    assert.deepEqual(shapes[0], shapes[1], "both merge directions hold the same items");
  });
}

test("one copy taking a later video's link off while the other gives it a thumbnail and a new link keeps the new link on the picture", () => {
  const extra = { href: "https://example.test/new" };
  for (const [had, fetched] of [[null, P3], [P2, P3], [P2, P2]]) {
    const base = doc([{ imageRef: P1 }]);
    addGalleryVideo(base.rows[0], TAKE1, had);
    const removed = structuredClone(base), changed = structuredClone(base);
    assert.equal(removeGalleryLink(removed.rows[0], 1, videoLinkKey(TAKE1)), true);
    changed.rows[0].moreImages[0].imageRef = fetched;
    changed.rows[0].moreImages[0].links.push(extra);
    for (const [m, t] of [[removed, changed], [changed, removed]]) {
      const result = mergeStates(base, m, t);
      for (const merged of [result.merged.rows[0], reopen(result.merged).rows[0]]) {
        assert.equal(posterOf(merged, TAKE1).length, 0, "the video link stays removed");
        assert.deepEqual(rowSlots(merged).filter((s) => s.links.some((l) => videoLinkKey(l) === videoLinkKey(extra))).map((s) => s.ref && s.ref.sha256),
          [fetched.sha256], "the new link stays, on the new thumbnail");
        assert.deepEqual(pictureShas(merged), [P1, had, fetched].filter(Boolean).map((p) => p.sha256).filter((p, i, all) => all.indexOf(p) === i).sort());
      }
    }
  }
});

test("a new thumbnail on one of two videos that show the same picture is a change to the beat", () => {
  const before = doc([{ imageRef: P1 }]).rows[0];
  addGalleryVideo(before, TAKE1, P3);
  addGalleryVideo(before, TAKE2, P3);
  const after = structuredClone(before);
  after.moreImages[1].imageRef = P2;
  assert.equal(rowContentEqual(before, after), false);
  const base = { schema: 2, title: "Takes", comments: [], rows: [before] };
  for (const [m, t] of [[{ ...base, rows: [after] }, base], [base, { ...base, rows: [after] }]]) {
    const merged = mergeStates(base, m, t).merged.rows[0];
    assert.deepEqual(rowSlots(merged).map((s) => s.ref.sha256), [P1.sha256, P3.sha256, P2.sha256], "the side that changed the thumbnail wins");
  }
});