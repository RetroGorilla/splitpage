import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { galleryItemKey, isOtherFileLink, rowSlots, videoLinkKey } from "../../../src/core/document/gallery.ts";
import type { GalleryRow, Slot } from "../../../src/core/document/gallery.ts";
import { GALLERY_IDENTITY_CASES, galleryIdentityCase, galleryIdentityHash } from "./gallery-identity-cases.ts";
import type { GalleryIdentitySides } from "./gallery-identity-cases.ts";

// why: the hashes are main's own outputs for these cases, taken before videos were named by their links
const fixture = JSON.parse(readFileSync(new URL("./gallery-identity-main.json", import.meta.url), "utf8")) as { main: string; hashes: string[] };

const keyOf = (s: Slot): string => galleryItemKey({ imageRef: s.ref, links: s.links });
const holding = (row: GalleryRow | null, key: string): Slot | undefined => (row ? rowSlots(row) : []).find(s => keyOf(s) === key);

function bothFirstItemsKept(sides: GalleryIdentitySides, merged: GalleryRow, what: string): void {
  const pictures = new Set(rowSlots(merged).map(s => s.ref?.sha256).filter(Boolean));
  for (const [own, other] of [[sides.mine, sides.theirs], [sides.theirs, sides.mine]] as const) {
    const first = rowSlots(own)[0] as Slot, key = keyOf(first);
    const was = holding(sides.base, key), there = holding(other, key);
    const held = new Set(rowSlots(merged).filter(s => keyOf(s) === key).flatMap(s => s.links.map(videoLinkKey)));
    for (const l of first.links.filter(l => !isOtherFileLink(l))) {
      const k = videoLinkKey(l), removed = !!was?.links.some(x => videoLinkKey(x) === k) && !there?.links.some(x => videoLinkKey(x) === k);
      if (!removed) assert.ok(held.has(k), what + ": " + key + " keeps its link " + k);
    }
    const sha = first.ref?.sha256;
    if (sha && (was?.ref?.sha256 !== sha || there?.ref?.sha256 === sha)) assert.ok(pictures.has(sha), what + ": " + key + " keeps its picture");
  }
}

test("galleries where no two items share a picture or a video load, reopen and merge exactly as on main", () => {
  assert.equal(fixture.hashes.length, GALLERY_IDENTITY_CASES);
  const kinds = { load: 0, merge: 0, newFirstVideo: 0 };
  for (let seed = 1; seed <= GALLERY_IDENTITY_CASES; seed++) {
    const { kind, output, newFirstVideo, sides } = galleryIdentityCase(seed);
    kinds[kind]++;
    // why: main made one tile of two copies' different first items when one was a video; they are two items now
    if (newFirstVideo && sides) {
      kinds.newFirstVideo++;
      (output as { reopened: GalleryRow[] }[]).forEach((direction, i) => bothFirstItemsKept(sides, direction.reopened[0] as GalleryRow, "seed " + seed + " direction " + i));
      continue;
    }
    assert.equal(galleryIdentityHash(output), fixture.hashes[seed - 1], "seed " + seed + " (" + kind + ") differs from main " + fixture.main);
  }
  assert.ok(kinds.load >= 1500 && kinds.merge >= 1500, JSON.stringify(kinds));
  assert.ok(kinds.newFirstVideo > 0 && kinds.newFirstVideo <= 10, JSON.stringify(kinds));
});
