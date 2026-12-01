import { test } from "node:test";
import assert from "node:assert/strict";
import { galleryItemKey, mergeGalleryField, mergeGalleryThumbnailEdits, videoLinkKey } from "../../../src/core/document/gallery.ts";
import type { GalleryItem, GallerySide, VideoLink } from "../../../src/core/document/gallery.ts";
import type { ImageRef } from "../../../src/core/document/ports.ts";

function copy<T>(v: T): T { return JSON.parse(JSON.stringify(v)) as T; }

function seeded(seed: number): () => number {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return (s >>> 8) / 16777216;
  };
}

function image(n: number): ImageRef {
  return { sha256: n.toString(16).padStart(64, "0"), width: 1, height: 1, mime: "image/png" };
}

function merged(base: GallerySide | null, mine: GallerySide, theirs: GallerySide): GalleryItem[] {
  return (mergeGalleryField("moreImages", base, mine, theirs) || []) as GalleryItem[];
}

function shape(items: readonly GalleryItem[]): string[] {
  return items.map(it => galleryItemKey(it) + "|" + (it.imageRef?.sha256 ?? "") + "|" + (it.links || []).map(videoLinkKey).sort().join(",")).sort();
}

test("video removals (#1278, seeded): a removal stays removed against a thumbnail edit, in either merge direction", () => {
  const seen = { url: 0, file: 0, poster: 0, extra: 0, both: 0, whole: 0, hadThumbnail: 0, noBase: 0, sameThumbnail: 0 };
  for (let seed = 1; seed <= 4000; seed++) {
    const r = seeded(seed);
    const isUrl = r() < 0.5, hadThumbnail = r() < 0.5, hasBase = r() >= 0.15, removal = Math.floor(r() * 4);
    const video: VideoLink = isUrl ? { href: "https://example.test/" + seed + (r() < 0.3 ? "?t=30" : ""), poster: true } :
      { name: "take-" + seed + ".mp4", size: seed, duration: 3, poster: true,
        ...(r() < 0.5 ? { location: r() < 0.5 ? { kind: "path", path: "C:\\Footage\\take.mp4" } : { kind: "bundled", name: "take.mp4" } } : {}) } as VideoLink;
    const extra: VideoLink = { href: "https://example.test/extra/" + seed };
    const target: GalleryItem = { links: [video, extra] };
    if (hadThumbnail) target.imageRef = image(1);
    const twin: GalleryItem = { imageRef: image(r() < 0.5 ? 1 : 2), links: [{ href: "https://example.test/twin/" + seed, poster: true }] };
    const noise: GalleryItem = { imageRef: image(10), links: [{ name: "noise.mp4", size: 1 }] };
    const root: GallerySide = { imageRef: image(9), moreImages: [target, twin, noise] };
    const removed = copy(root), changed = copy(root);
    const edited = changed.moreImages?.[0] as GalleryItem;
    edited.imageRef = image(r() < 0.3 ? 2 : 3);
    const gone = removal === 0 ? [videoLinkKey(video)] : removal === 1 ? [videoLinkKey(extra)] : [videoLinkKey(video), videoLinkKey(extra)];
    if (removal === 3) removed.moreImages?.shift();
    else {
      const item = removed.moreImages?.[0] as GalleryItem;
      item.links = (item.links || []).filter(l => !gone.includes(videoLinkKey(l)));
      if (!item.links.length) delete item.links;
      if (!item.imageRef && !(item.links || []).some(l => l.poster)) removed.moreImages?.shift();
    }
    if (r() < 0.5) removed.moreImages?.reverse();
    if (r() < 0.5) changed.moreImages?.push({ imageRef: image(20), links: [{ href: "https://example.test/addition/" + seed }] });
    if (r() < 0.5) changed.moreImages?.reverse();
    const base = hasBase ? root : null;
    const before = JSON.stringify([base, removed, changed]);
    const one = merged(base, removed, changed), other = merged(base, changed, removed);
    const label = "seed " + seed + ", removal " + removal + ", thumbnail " + hadThumbnail + ", base " + hasBase;
    assert.equal(JSON.stringify([base, removed, changed]), before, label + ": inputs unchanged");
    if (hasBase) assert.deepEqual(shape(one), shape(other), label + ": both directions give the same items");
    else assert.deepEqual(one.map(galleryItemKey).sort(), other.map(galleryItemKey).sort(), label + ": both directions keep the same items");
    for (const out of [one, other]) {
      const keys = out.map(galleryItemKey);
      assert.equal(new Set(keys).size, keys.length, label + ": no item twice");
      const links = out.flatMap(it => (it.links || []).map(videoLinkKey));
      if (hasBase) assert.equal(new Set(links).size, links.length, label + ": no link twice");
      assert.ok(out.some(it => galleryItemKey(it) === galleryItemKey(twin) && it.imageRef?.sha256 === twin.imageRef?.sha256),
        label + ": a video showing the same picture is kept");
      assert.ok(out.some(it => galleryItemKey(it) === galleryItemKey(noise)), label + ": an untouched item is kept");
      if (!hasBase) continue;
      for (const key of gone) assert.ok(!links.includes(key), label + ": a removed link stays removed");
      const video0 = out.find(it => galleryItemKey(it) === "v:" + videoLinkKey(video));
      if (removal === 1) assert.equal(video0?.imageRef?.sha256, edited.imageRef?.sha256, label + ": the surviving video shows the new thumbnail");
      else assert.equal(video0, undefined, label + ": the removed video is gone with its new thumbnail");
    }
    assert.equal(mergeGalleryThumbnailEdits(base, removed, changed), hasBase, label + ": the review says the edits were combined");
    assert.equal(mergeGalleryThumbnailEdits(base, changed, removed), hasBase, label + ": in either direction");
    seen.url += isUrl ? 1 : 0;
    seen.file += isUrl ? 0 : 1;
    seen.poster += removal === 0 ? 1 : 0;
    seen.extra += removal === 1 ? 1 : 0;
    seen.both += removal === 2 ? 1 : 0;
    seen.whole += removal === 3 ? 1 : 0;
    seen.hadThumbnail += hadThumbnail ? 1 : 0;
    seen.noBase += hasBase ? 0 : 1;
    seen.sameThumbnail += twin.imageRef?.sha256 === edited.imageRef?.sha256 ? 1 : 0;
  }
  for (const [what, n] of Object.entries(seen)) assert.ok(n > 300, what + " covered only " + n + " times");
});

test("video removals (#1278, seeded): a thumbnail edit alone on either side is the item's new thumbnail, and the review says nothing was combined", () => {
  for (let seed = 1; seed <= 1000; seed++) {
    const r = seeded(seed);
    const video: VideoLink = r() < 0.5 ? { href: "https://example.test/" + seed, poster: true } : { name: "take-" + seed + ".mp4", size: seed, poster: true };
    const base: GallerySide = { imageRef: image(9), moreImages: [{ ...(r() < 0.5 ? { imageRef: image(1) } : {}), links: [video] }, { imageRef: image(1) }] };
    const changed = copy(base), unchanged = copy(base);
    (changed.moreImages?.[0] as GalleryItem).imageRef = image(r() < 0.5 ? 1 : 2);
    if ((changed.moreImages?.[0] as GalleryItem).imageRef?.sha256 === base.moreImages?.[0]?.imageRef?.sha256) continue;
    for (const [mine, theirs] of [[changed, unchanged], [unchanged, changed]] as const) {
      const out = merged(base, mine, theirs);
      assert.deepEqual(shape(out), shape(changed.moreImages || []), "seed " + seed);
      assert.equal(mergeGalleryThumbnailEdits(base, mine, theirs), false, "seed " + seed);
    }
  }
});
