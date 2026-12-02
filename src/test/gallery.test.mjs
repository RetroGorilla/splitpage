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
import { migrateDocument } from "../bootstrap/startup/document-entry.ts";
import { intern } from "../adapters/storage/02c-blobs.ts";
import {
  addGalleryFile, addGalleryPicture, addGalleryVideo, moveGallerySlot, removeGalleryLink, removeGallerySlot, replaceGalleryPicture, rowSlots, videoLinkKey
} from "../core/document/gallery.ts";
import { mergeStates } from "../bootstrap/wiring/document-merge.ts";
import "./_merge-started.mjs";
import { mountProductionTagsFeature as initTags } from "../bootstrap/wiring/production-tags.ts";
import { htmlToPlainScript, markdownExportImages, toMarkdownDoc } from "../adapters/formats/export-text.ts";
import { exportAssetsNow } from "../adapters/formats/export-assets.ts";
import { parseImportRows } from "../adapters/formats/import-text.ts";
import { buildDocx, docxToRows } from "../adapters/formats/docx.ts";
import { buildScriptPrintPage } from "../adapters/formats/script-print.ts";
import { exportServices } from "../application/export/services.ts";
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

for (const linkCount of [21, 210]) {
  test("a folded " + linkCount + "-link video survives saving and reopening the project", () => {
    const video = { href: "https://example.test/watch", poster: true };
    const links = Array.from({ length: linkCount - 1 }, (_, i) => ({ href: "https://example.test/" + i }));
    const middle = Math.floor(links.length / 2);
    const value = doc([{ imageRef: P1, imageLinks: [video, ...links.slice(0, middle)],
      moreImages: [{ imageRef: P2, links: [video, ...links.slice(middle)] }] }]);
    const overflow = [];
    const reopened = migrateDocument(parseSplitpageFile(buildSplitpageFile(exportDocumentOf(value))),
      { kind: "file" }, notice => overflow.push(notice));
    assert.deepEqual(reopened.rows[0].imageLinks, [video, ...links]);
    assert.deepEqual(reopened.rows[0].moreImages, [{ imageRef: P2 }]);
    assert.deepEqual(overflow, []);
  });
}

test("merging timestamp twins sharing a thumbnail keeps deletion and separate link edits in both directions", () => {
  const tile = time => ({ imageRef: P2, links: [{ href: "https://example.test/watch?t=" + time, poster: true }] });
  const base = doc([{ imageRef: P1, moreImages: [tile(10), tile(20)] }]);
  const removed = structuredClone(base);
  removed.rows[0].moreImages.shift();
  for (const [mine, theirs] of [[base, removed], [removed, base]]) {
    assert.deepEqual(mergeStates(base, mine, theirs).merged.rows[0].moreImages, [tile(20)]);
  }
  const left = structuredClone(base), right = structuredClone(base);
  left.rows[0].moreImages[0].links.push({ href: "https://example.test/first" });
  right.rows[0].moreImages[1].links.push({ href: "https://example.test/second" });
  for (const [mine, theirs] of [[left, right], [right, left]]) {
    assert.deepEqual(mergeStates(base, mine, theirs).merged.rows[0].moreImages,
      [left.rows[0].moreImages[0], right.rows[0].moreImages[1]]);
  }
  const bare = structuredClone(base);
  delete bare.rows[0].moreImages[0].imageRef;
  const survivor = structuredClone(removed);
  survivor.rows[0].moreImages[0].links.push({ href: "https://example.test/survivor" });
  for (const [mine, theirs] of [[survivor, base], [base, survivor]]) {
    const items = mergeStates(bare, mine, theirs).merged.rows[0].moreImages;
    assert.deepEqual(items.filter(item => item.links), survivor.rows[0].moreImages);
    assert.deepEqual(items.filter(item => !item.links), [{ imageRef: P2 }]);
  }
});

test("a promoted timestamp twin keeps a secondary link deleted in the other copy", () => {
  const first = { href: "https://example.test/watch?t=10", poster: true };
  const second = { href: "https://example.test/watch?t=20", poster: true };
  const removed = { href: "https://example.test/removed" };
  const kept = { href: "https://example.test/kept" };
  const file = { name: "notes.pdf", size: 30 };
  const base = doc([{ imageRef: P1, imageLinks: [first, file], moreImages: [{ imageRef: P1, links: [second, removed, kept] }] }]);
  const promoted = structuredClone(base), edited = structuredClone(base);
  assert.equal(removeGallerySlot(promoted.rows[0], 0), true);
  assert.equal(removeGalleryLink(edited.rows[0], 1, videoLinkKey(removed)), true);
  for (const [mine, theirs] of [[promoted, edited], [edited, promoted]]) {
    const result = mergeStates(base, mine, theirs);
    assert.deepEqual(result.conflicts, []);
    assert.deepEqual(rowSlots(result.merged.rows[0]).map(slot => [slot.ref, slot.links]), [[P1, [second, kept, file]]]);
    const reopened = migrateDocument(parseSplitpageFile(buildSplitpageFile(exportDocumentOf(result.merged))), { kind: "file" });
    assert.deepEqual(rowSlots(reopened.rows[0]), rowSlots(result.merged.rows[0]));
  }
});

test("moving a video to the cover composes with edits on that video", () => {
  const poster = { href: "https://example.test/watch", poster: true };
  const extra = { href: "https://example.test/extra" };
  const base = doc([{ imageRef: P1, moreImages: [{ imageRef: P2, links: [poster] }, { imageRef: P3 }] }]);
  const moved = structuredClone(base), edited = structuredClone(base), otherMove = structuredClone(base);
  assert.equal(moveGallerySlot(moved.rows[0], 1, 0), true);
  assert.equal(moveGallerySlot(otherMove.rows[0], 2, 0), true);
  edited.rows[0].moreImages[0].links.push(extra);
  for (const [mine, theirs] of [[moved, edited], [edited, moved]]) {
    const result = mergeStates(base, mine, theirs);
    assert.deepEqual(rowSlots(result.merged.rows[0]).map(slot => [slot.ref, slot.links]), [[P2, [poster, extra]], [P1, []], [P3, []]]);
  }
  assert.deepEqual(rowSlots(mergeStates(base, moved, otherMove).merged.rows[0]).map(slot => slot.ref), [P3, P2, P1]);
  assert.deepEqual(rowSlots(mergeStates(base, otherMove, moved).merged.rows[0]).map(slot => slot.ref), [P2, P3, P1]);
});

test("filling the links-only cover uses its base links for picture and video replacements", () => {
  const gone = { href: "https://example.test/gone" }, kept = { href: "https://example.test/kept" };
  const added = { href: "https://example.test/added" };
  const base = doc([{ imageLinks: [gone, kept] }]);
  const edited = structuredClone(base);
  assert.equal(removeGalleryLink(edited.rows[0], 0, videoLinkKey(gone)), true);
  edited.rows[0].imageLinks.push(added);
  for (const fill of [row => addGalleryPicture(row, P1, "Cover"), row => addGalleryVideo(row, gone, P1)]) {
    const filled = structuredClone(base);
    assert.equal(fill(filled.rows[0]), 0);
    const poster = filled.rows[0].imageLinks.filter(link => link.poster);
    for (const [mine, theirs] of [[filled, edited], [edited, filled]]) {
      const result = mergeStates(base, mine, theirs);
      const slots = rowSlots(result.merged.rows[0]);
      assert.equal(slots.length, 1);
      assert.deepEqual(slots[0].ref, P1);
      assert.deepEqual(slots[0].links, [kept, added, ...poster]);
    }
  }
});

test("filling the only slot with its own video link still takes a concurrent secondary link", () => {
  const link = { href: "https://example.test/video" }, added = { name: "other-take.mp4", size: 12 };
  const base = doc([{ imageLinks: [link] }]);
  const filled = structuredClone(base), edited = structuredClone(base);
  assert.equal(addGalleryVideo(filled.rows[0], link, P1), 0);
  assert.equal(addGalleryFile(edited.rows[0], added), 0);
  for (const [mine, theirs] of [[filled, edited], [edited, filled]]) {
    const result = mergeStates(base, mine, theirs);
    assert.deepEqual(rowSlots(result.merged.rows[0]).map(slot => [slot.ref, slot.links]), [[P1, [{ ...link, poster: true }, added]]]);
    assert.deepEqual(result.conflicts, []);
  }
});

test("a picture that filled the links-only cover keeps its base links after a video moves above it", () => {
  const gone = { href: "https://example.test/gone" }, kept = { href: "https://example.test/kept" };
  const poster = { href: "https://example.test/watch", poster: true };
  const base = doc([{ imageLinks: [gone, kept], moreImages: [{ imageRef: P2, links: [poster, gone] }] }]);
  const filled = structuredClone(base), edited = structuredClone(base);
  assert.equal(addGalleryPicture(filled.rows[0], P1, "Former cover"), 0);
  assert.equal(moveGallerySlot(filled.rows[0], 1, 0), true);
  assert.equal(removeGalleryLink(edited.rows[0], 0, videoLinkKey(gone)), true);
  for (const [mine, theirs] of [[filled, edited], [edited, filled]]) {
    const result = mergeStates(base, mine, theirs);
    const reopened = migrateDocument(parseSplitpageFile(buildSplitpageFile(exportDocumentOf(result.merged))), { kind: "file" });
    assert.deepEqual(result.conflicts, []);
    assert.deepEqual(rowSlots(reopened.rows[0]).map(slot => [slot.ref, slot.links]), [[P2, [poster, gone]], [P1, [kept]]]);
  }
});

for (const addLink of [false, true]) {
  for (const filledIsMine of [false, true]) {
    test("an independent video keeps its poster while the filled cover takes a link " +
      (addLink ? "addition" : "deletion") + " with the fill " + (filledIsMine ? "local" : "incoming"), () => {
      const shared = { href: "https://example.test/shared" }, kept = { href: "https://example.test/kept" };
      const added = { name: "other-take.mp4", size: 12 };
      const base = doc([{ imageLinks: [shared, kept], moreImages: [{ imageRef: P2 }] }]);
      const filled = structuredClone(base), edited = structuredClone(base);
      assert.equal(addGalleryPicture(filled.rows[0], P1, "Former cover"), 0);
      assert.equal(addGalleryVideo(filled.rows[0], shared, P3), 2);
      assert.equal(moveGallerySlot(filled.rows[0], 2, 0), true);
      if (addLink) assert.equal(addGalleryFile(edited.rows[0], added), 0);
      else assert.equal(removeGalleryLink(edited.rows[0], 0, videoLinkKey(shared)), true);
      const [mine, theirs] = filledIsMine ? [filled, edited] : [edited, filled];
      const result = mergeStates(base, mine, theirs);
      const reopened = migrateDocument(parseSplitpageFile(buildSplitpageFile(exportDocumentOf(result.merged))), { kind: "file" });
      assert.deepEqual(result.conflicts, []);
      assert.deepEqual(rowSlots(reopened.rows[0]).map(slot => [slot.ref, slot.links]), [
        [P3, [{ ...shared, poster: true }]],
        [P1, addLink ? [shared, kept, added] : [kept]],
        [P2, []]
      ]);
    });
  }
}

test("links shared by two new pictures cannot identify which one filled the links-only cover", () => {
  const gone = { href: "https://example.test/gone" }, kept = { href: "https://example.test/kept" };
  const base = doc([{ imageLinks: [gone, kept] }]);
  const edited = structuredClone(base);
  assert.equal(removeGalleryLink(edited.rows[0], 0, videoLinkKey(gone)), true);
  const filled = doc([{ imageRef: P1, imageLinks: [gone, kept], moreImages: [{ imageRef: P2, links: [gone, kept] }] }]);
  for (const [mine, theirs] of [[filled, edited], [edited, filled]]) {
    const result = mergeStates(base, mine, theirs);
    assert.deepEqual(rowSlots(result.merged.rows[0]).map(slot => [slot.ref, slot.links]), [[P1, [gone, kept]], [P2, [gone, kept]]]);
  }
});

test("rename-only edits follow picture identity in both positions, and competing names survive as cards", () => {
  const base = doc([{ imageRef: P1, imageName: "One", moreImages: [{ imageRef: P2, name: "Two" }] }]);
  const renamed = structuredClone(base), renamedAgain = structuredClone(base);
  renamed.rows[0].imageName = "New & improved";
  renamed.rows[0].moreImages[0].name = "Second new";
  renamedAgain.rows[0].imageName = "Another name";
  for (const [mine, theirs] of [[renamed, base], [base, renamed]]) {
    const result = mergeStates(base, mine, theirs);
    assert.deepEqual(rowSlots(result.merged.rows[0]).map(slot => slot.name), ["New & improved", "Second new"]);
    assert.deepEqual(result.conflicts, []);
  }
  for (const [mine, theirs] of [[renamed, renamedAgain], [renamedAgain, renamed]]) {
    const result = mergeStates(base, mine, theirs);
    assert.deepEqual(rowSlots(result.merged.rows[0]).map(slot => slot.name), [theirs.rows[0].imageName, "Second new"]);
    assert.deepEqual(result.conflicts, [{ rowId: "r0", field: "pictureName", mine: mine.rows[0].imageName, theirs: theirs.rows[0].imageName }]);
    const reopened = migrateDocument(parseSplitpageFile(buildSplitpageFile(exportDocumentOf(result.merged))), { kind: "file" });
    assert.deepEqual(reopened.comments.map(card => [card.rowId, card.field, card.conflictField, card.body]),
      [["r0", "pictureName", "Picture name", mine === renamed ? "New &amp; improved" : "Another name"]]);
  }
});

test("competing thumbnails and bundled locations retain both pictures and record the other location", () => {
  const link = name => ({ name: "take.mp4", size: 3, poster: true, location: { kind: "bundled", name } });
  const base = doc([{ imageLinks: [link("base.mp4")] }]);
  const left = doc([{ imageRef: P1, imageLinks: [link("left.mp4")] }]);
  const right = doc([{ imageRef: P2, imageLinks: [link("right.mp4")] }]);
  for (const ancestor of [base, null]) {
    for (const [mine, theirs] of [[left, right], [right, left]]) {
      const result = mergeStates(ancestor, mine, theirs);
      assert.deepEqual(rowSlots(result.merged.rows[0]).map(slot => [slot.ref, slot.links]),
        [[theirs.rows[0].imageRef, theirs.rows[0].imageLinks], [mine.rows[0].imageRef, []]]);
      const reopened = migrateDocument(parseSplitpageFile(buildSplitpageFile(exportDocumentOf(result.merged))), { kind: "file" });
      assert.deepEqual(reopened.comments.map(card => [card.rowId, card.field, card.conflictField, card.body]),
        [["r0", "videoLocation", "Video location", mine.rows[0].imageLinks[0].location.name]]);
    }
  }
});

test("a competing thumbnail does not rename or move an existing picture showing that image", () => {
  const poster = { href: "https://example.test/watch", poster: true };
  const later = [{ imageRef: P3 }, { imageRef: P1, name: "Picture name" }];
  const base = doc([{ imageLinks: [poster], moreImages: later }]);
  const mine = doc([{ imageRef: P1, imageName: "Video name", imageLinks: [poster], moreImages: later }]);
  const theirs = doc([{ imageRef: P2, imageLinks: [poster], moreImages: later }]);
  const result = mergeStates(base, mine, theirs);
  assert.deepEqual(rowSlots(result.merged.rows[0]).map(slot => [slot.ref, slot.name]), [
    [P2, "Video name"], [P3, ""], [P1, "Picture name"]
  ]);
});

test("independent video additions sharing their first frame each keep their poster", () => {
  const left = doc([{ imageRef: P1, imageLinks: [{ href: "https://example.test/watch?t=10", poster: true }] }]);
  const right = doc([{ imageRef: P1, imageLinks: [{ href: "https://example.test/watch?t=20", poster: true }] }]);
  for (const base of [null, doc([{}])]) {
    for (const [mine, theirs] of [[left, right], [right, left]]) {
      const result = mergeStates(base, mine, theirs);
      assert.deepEqual(rowSlots(result.merged.rows[0]).map(slot => [slot.ref, slot.links]),
        [[P1, theirs.rows[0].imageLinks], [P1, mine.rows[0].imageLinks]]);
      assert.deepEqual(result.conflicts, []);
    }
  }
});

test("mergeStates keeps a video link removed after the other editor sets its thumbnail (#1278)", () => {
  for (const ref of [null, P2]) {
    const base = doc([{ imageRef: P1, moreImages: [{ ...(ref ? { imageRef: ref } : {}), links: [{ name: "take.mp4", size: 3, poster: true }] }] }]);
    const removed = structuredClone(base), changed = structuredClone(base);
    removeGalleryLink(removed.rows[0], 1, videoLinkKey(base.rows[0].moreImages[0].links[0]));
    changed.rows[0].moreImages[0].imageRef = P3;
    for (const [mine, theirs] of [[removed, changed], [changed, removed]]) {
      const result = mergeStates(base, mine, theirs);
      assert.deepEqual(result.conflicts, []);
      assert.deepEqual(result.merged.rows[0].moreImages, [{ imageRef: P3 }]);
      assert.equal(rowSlots(migrateRows(structuredClone(result.merged)).rows[0]).some((slot) => slot.links.length), false);
    }
  }
});

test("merging independent picture and video additions preserves both identities when they show the same image", () => {
  const common = doc([{ imageRef: P1 }]);
  const picture = doc([{ imageRef: P1, moreImages: [{ imageRef: P2 }] }]);
  const video = doc([{ imageRef: P1, moreImages: [{ imageRef: P2, links: [{ href: "https://example.test/v", poster: true }] }] }]);
  for (const base of [common, null]) {
    for (const [mine, theirs] of [[picture, video], [video, picture]]) {
      const items = mergeStates(base, mine, theirs).merged.rows[0].moreImages;
      assert.deepEqual(items.filter(item => item.links), video.rows[0].moreImages);
      assert.deepEqual(items.filter(item => !item.links), picture.rows[0].moreImages);
    }
  }
});

test("mergeStates pairs unchanged pictures sharing a video before matching a changed thumbnail (#1278)", () => {
  const link = { name: "shared.mp4", size: 3, poster: true };
  const base = doc([{ imageRef: P1, imageLinks: [link], moreImages: [{ imageRef: P2, links: [link] }] }]);
  const removed = structuredClone(base), changed = structuredClone(base);
  removeGalleryLink(removed.rows[0], 1, videoLinkKey(link));
  removeGalleryLink(removed.rows[0], 0, videoLinkKey(link));
  changed.rows[0].moreImages[0].imageRef = P3;
  for (const [mine, theirs] of [[removed, changed], [changed, removed]]) {
    const result = mergeStates(base, mine, theirs);
    assert.deepEqual(result.conflicts, []);
    assert.equal(result.merged.rows[0].imageRef.sha256, P1.sha256);
    assert.equal(result.merged.rows[0].imageLinks, undefined);
    assert.deepEqual(result.merged.rows[0].moreImages, [{ imageRef: P3 }]);
  }
});

test("mergeStates keeps a video reassigned onto an existing picture key (#1278)", () => {
  const v = { name: "reassigned.mp4", size: 3, poster: true };
  const w = { name: "original.mp4", size: 4, poster: true };
  const filler = intern(jpegBytes(75, 75, 4));
  const base = doc([{ imageRef: filler }]);
  base.rows[0].moreImages = [
    { imageRef: P1, links: [v] }, { imageRef: P2, links: [w] }, { imageRef: P3, links: [v] }
  ];
  const removed = structuredClone(base), changed = structuredClone(base);
  changed.rows[0].moreImages.shift();
  changed.rows[0].moreImages[0].links = [v];
  delete removed.rows[0].moreImages[0].links;
  delete removed.rows[0].moreImages[2].links;
  for (const [mine, theirs] of [[removed, changed], [changed, removed]]) {
    const result = mergeStates(base, mine, theirs);
    assert.deepEqual(result.conflicts, []);
    assert.deepEqual(result.merged.rows[0].moreImages, [{ imageRef: P2, links: [v] }, { imageRef: P3 }]);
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
  ], "a standalone copy of the thumbnail stays and malformed entries are dropped");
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
  replaceGalleryPicture(row, 1, P3);
  assert.equal(rowSlots(row).length, 4, "a video and a picture may show the same image");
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

test("script exports include 64 gallery pictures and all 25 links on the last picture", async () => {
  const refs = Array.from({ length: 64 }, (_, i) => intern(jpegBytes(64 + i, 40, i)));
  const links = Array.from({ length: 25 }, (_, i) => ({ href: "https://example.test/gallery/" + i }));
  const moreImages = refs.slice(1).map(imageRef => ({ imageRef }));
  moreImages[62].links = links;
  const captured = exportDocumentOf(doc([{ visualText: "Wide", audioText: "Hello.", imageRef: refs[0], moreImages }]));
  const assets = exportAssetsNow(captured);
  const files = markdownExportImages(captured, assets);
  assert.equal(files.length, 64);
  assert.equal(files.at(-1).path, "images/beat-A-1-64.jpg");
  const markdown = toMarkdownDoc(captured, { assets });
  const text = htmlToPlainScript(captured);
  const print = new DOMParser().parseFromString(buildScriptPrintPage({ doc: captured, assets, services: exportServices() }), "text/html");
  const word = (await docxToRows(new File([buildDocx(captured, assets)], "large-gallery.docx"))).rows[0];
  assert.equal(print.querySelectorAll('img[alt$="gallery picture"]').length, 63);
  assert.equal(word.imageRef.sha256, refs[0].sha256);
  assert.deepEqual(word.moreImages.slice(0, 63).map(item => item.imageRef.sha256), refs.slice(1).map(ref => ref.sha256));
  assert.deepEqual(word.moreImages.slice(63).map(item => item.links[0].href), links.map(link => link.href));
  for (const { href } of links) {
    assert.ok(markdown.includes("](" + href + ")"), href);
    assert.ok(text.split("\n").includes("      VIDEO: " + href), href);
    assert.ok(print.querySelector('a[href="' + href + '"]'), href);
  }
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
