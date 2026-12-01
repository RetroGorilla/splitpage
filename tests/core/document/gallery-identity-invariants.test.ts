import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addGalleryFile, addGalleryPicture, addGalleryVideo, galleryItemKey, moveGallerySlot, normalizeRowGallery, removeGalleryLink, removeGallerySlot,
  replaceGalleryPicture, rowSlots, setVideoThumbnail, videoLinkKey
} from "../../../src/core/document/gallery.ts";
import type { GalleryRow, VideoLink } from "../../../src/core/document/gallery.ts";
import type { ImageRef, ImageSource } from "../../../src/core/document/ports.ts";
import { mergeRows } from "../../../src/core/merge/rows.ts";
import type { MergeConflict, MergeRow } from "../../../src/core/merge/rows.ts";
import { textMergeContext } from "../../../src/core/merge/text-field.ts";
import { fakePorts } from "../merge/fakes.ts";

const images: ImageSource = { known: () => null, fromDataUrl: () => null };
type Pick = (n: number) => number;

function random(seed: number): Pick {
  let s = (seed * 2654435761) >>> 0 || 1;
  return n => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return Math.floor((s >>> 8) / 16777216 * n);
  };
}

function copy<T>(v: T): T { return JSON.parse(JSON.stringify(v)) as T; }

const picture = (n: number): ImageRef => ({ sha256: (900 + n).toString(16).padStart(64, "0"), width: 1, height: 1, mime: "image/png" });

function video(pick: Pick): VideoLink {
  const id = 1 + pick(4), at = [0, 10, 20][pick(3)];
  if (id % 2) return { href: "https://youtu.be/v" + id + (at ? "?t=" + at : "") };
  const out: VideoLink = { name: "take-" + id + ".mp4", size: id };
  if (pick(3) === 0) out.location = { kind: "bundled", name: "moved-" + pick(2) + ".mp4" };
  return out;
}

const plain = (pick: Pick): VideoLink => pick(3) ? { href: "https://example.test/p" + pick(4) } : { name: "notes-" + pick(3) + ".pdf", size: 1 };

function rawGallery(pick: Pick): GalleryRow {
  const items: Record<string, unknown>[] = [];
  for (let n = pick(7); n > 0; n--) {
    const kind = pick(10);
    if (kind < 3) items.push({ imageRef: picture(pick(6)), ...(pick(3) ? {} : { name: "Tile " + pick(3) }), ...(pick(4) ? {} : { links: [plain(pick)] }) });
    else if (kind < 8) items.push({ ...(pick(3) ? { imageRef: picture(pick(6)) } : {}), links: [{ ...video(pick), poster: true }, ...(pick(3) ? [] : [plain(pick)])] });
    else {
      const earlier = items.filter(it => Array.isArray(it.links) && (it.links as VideoLink[]).some(l => l.poster))[0];
      const links = earlier ? (earlier.links as VideoLink[]).filter(l => l.poster).map(l => ({ ...l, ...(pick(2) ? {} : { location: { kind: "bundled", name: "moved-" + pick(2) + ".mp4" } }) })) : [];
      if (links[0] && !links[0].href) items.push({ imageRef: picture(pick(6)), links: [...links, ...(pick(2) ? [plain(pick)] : [])] });
      else if (links[0]) items.push({ imageRef: picture(pick(6)), links: [{ href: links[0].href, poster: true }, ...(pick(2) ? [plain(pick)] : [])] });
    }
  }
  const row: GalleryRow = { imageRef: null };
  const head = pick(5);
  if (head === 1) row.imageRef = picture(pick(6));
  else if (head === 2 || head === 3) {
    row.imageRef = head === 2 ? picture(pick(6)) : null;
    row.imageLinks = [{ ...video(pick), poster: true }];
  } else if (head === 4) row.imageLinks = [plain(pick)];
  if (items.length) row.moreImages = items;
  return row;
}

function slotKey(s: { ref: ImageRef | null; links: VideoLink[] }): string {
  return galleryItemKey({ imageRef: s.ref, links: s.links });
}

function edit(row: GalleryRow, pick: Pick): void {
  for (let n = pick(5); n > 0; n--) {
    const slots = rowSlots(row), size = slots.length, at = pick(Math.max(1, size)), op = pick(9);
    const videos = slots.flatMap(s => s.links.filter(l => l.poster).map(l => ({ s, l })));
    if (op === 0) addGalleryPicture(row, picture(pick(6)), "Added");
    else if (op === 1) addGalleryVideo(row, video(pick), pick(2) ? picture(pick(6)) : null);
    else if (op === 2 && size) removeGallerySlot(row, at);
    else if (op === 3 && size > 1) moveGallerySlot(row, at, pick(size));
    else if (op === 4 && size) {
      const links = slots[at]?.links || [];
      const gone = links[pick(Math.max(1, links.length))];
      if (gone) removeGalleryLink(row, at, videoLinkKey(gone));
    } else if (op === 5) addGalleryFile(row, { name: "attached-" + pick(3) + ".pdf", size: 3 });
    else if (op === 6 && videos.length) {
      const bare = videos.filter(v => !v.s.ref)[pick(videos.length)];
      if (bare) setVideoThumbnail(row, videoLinkKey(bare.l), picture(pick(6)));
    } else if (op === 7 && size) replaceGalleryPicture(row, at, picture(pick(6)), "Replaced");
    else if (op === 8 && videos.length) {
      const file = videos.map(v => v.l).filter(l => !l.href)[pick(videos.length)];
      if (file) addGalleryVideo(row, { ...file, location: { kind: "bundled", name: "moved-" + pick(3) + ".mp4" } }, null);
    }
  }
}

interface Content {
  pictures: Set<string>;
  links: Map<string, Set<string>>;
  held: Set<string>;
  items: Map<string, string[]>;
  posters: Map<string, string[]>;
  tiles: string[];
}

const place = (l: VideoLink): string => JSON.stringify(l.location || null);

function content(row: GalleryRow | null): Content {
  const out: Content = { pictures: new Set(), links: new Map(), held: new Set(), items: new Map(), posters: new Map(), tiles: [] };
  for (const s of row ? rowSlots(row) : []) {
    const sha = s.ref ? s.ref.sha256 : "";
    if (sha) out.pictures.add(sha);
    const key = slotKey(s);
    for (const l of s.links) {
      const k = videoLinkKey(l);
      out.links.set(k, (out.links.get(k) || new Set()).add(place(l)));
      out.held.add(key + "\n" + k);
    }
    if (key) out.items.set(key, (out.items.get(key) || []).concat(sha));
    const poster = s.links.find(l => l.poster);
    if (poster) out.posters.set(videoLinkKey(poster), (out.posters.get(videoLinkKey(poster)) || []).concat(place(poster)));
    else if (sha) out.tiles.push(sha);
  }
  return out;
}

function merge(base: GalleryRow | null, mine: GalleryRow, theirs: GalleryRow): { row: GalleryRow; conflicts: MergeConflict[] } {
  const row = (r: GalleryRow): MergeRow => ({ id: "r1", visualText: "", audioText: "", status: "todo", ...copy(r) });
  const ports = fakePorts(() => []);
  const conflicts: MergeConflict[] = [];
  const sides = { base: { rows: base ? [row(base)] : [], productionTags: [] }, mine: { rows: [row(mine)], productionTags: [] }, theirs: { rows: [row(theirs)], productionTags: [] } };
  const rows = mergeRows(sides.base, sides.mine, sides.theirs, {
    ...ports, text: textMergeContext(ports.decode, sides.base, sides.mine, sides.theirs), conflicts,
    stats: { rowsFromMe: 0, rowsFromThem: 0, rowsAddedByMe: 0, rowsAddedByThem: 0 }
  });
  const out = copy(rows[0]) as GalleryRow;
  normalizeRowGallery(out, images);
  return { row: out, conflicts };
}

function reopened(row: GalleryRow): GalleryRow {
  const again = copy(row);
  assert.equal(normalizeRowGallery(again, images), 0);
  return again;
}

function noRepeatedVideo(c: Content, what: string): void {
  c.posters.forEach((places, k) => assert.equal(new Set(places).size, places.length, what + ": video " + k + " is one item per place"));
}

test("loading keeps every picture, link and place, holds each video once, and reopens unchanged (seeded)", () => {
  let repeats = 0;
  for (let seed = 1; seed <= 1500; seed++) {
    const raw = rawGallery(random(seed)), loaded = copy(raw);
    assert.equal(normalizeRowGallery(loaded, images), 0);
    const before = content(raw), after = content(loaded), what = "seed " + seed;
    if ([...before.items.values()].some(p => p.length > 1)) repeats++;
    before.pictures.forEach(p => assert.ok(after.pictures.has(p), what + ": picture " + p));
    before.links.forEach((places, k) => places.forEach(p => assert.ok(after.links.get(k)?.has(p) || (p === "null" && after.links.has(k)), what + ": link " + k + " at " + p)));
    noRepeatedVideo(after, what);
    assert.deepEqual(reopened(loaded), loaded, what);
  }
  assert.ok(repeats > 200, "a picture or a video repeats in " + repeats + " galleries");
});

test("merging keeps what either copy added and both kept, honours removals, holds each video once, and is symmetric (seeded)", () => {
  const seen = { conflicts: 0, newFirst: 0, tiles: 0, noBase: 0, movedApart: 0, symmetric: 0 };
  for (let seed = 1; seed <= 3000; seed++) {
    const pick = random(seed), what = "seed " + seed;
    const base: GalleryRow = pick(5) ? rawGallery(pick) : { imageRef: null };
    normalizeRowGallery(base, images);
    const mine = copy(base), theirs = copy(base);
    edit(mine, pick);
    edit(theirs, pick);
    const shared = pick(6) ? base : null;
    if (!shared) seen.noBase++;
    const B = content(shared), M = content(mine), T = content(theirs);
    const results = [merge(shared, mine, theirs), merge(shared, theirs, mine)];    for (const { row, conflicts } of results) {
      const R = content(row), held = new Set(conflicts.map(c => (c.mine as ImageRef | null)?.sha256).filter(Boolean));
      if (conflicts.length) seen.conflicts++;
      for (const side of [M, T]) {
        side.pictures.forEach(p => { if (!B.pictures.has(p)) assert.ok(R.pictures.has(p) || held.has(p), what + ": an added picture " + p + " stays"); });
        side.links.forEach((_, k) => { if (!B.links.has(k)) assert.ok(R.links.has(k), what + ": an added link " + k + " stays"); });
      }
      B.held.forEach(pair => {
        if (M.held.has(pair) && T.held.has(pair)) assert.ok(R.links.has(pair.split("\n")[1] as string), what + ": a link both kept, " + pair + ", stays");
      });
      B.links.forEach((_, k) => {
        if (!M.links.has(k) && !T.links.has(k)) assert.ok(!R.links.has(k), what + ": a link both removed, " + k + ", stays removed");
      });
      B.items.forEach((bp, k) => {
        const mp = M.items.get(k), tp = T.items.get(k);
        if (!mp || !tp || bp.length !== 1 || mp.length !== 1 || tp.length !== 1) return;
        const want = [mp[0], tp[0]].filter(p => p && p !== bp[0]);
        if (!want.length && bp[0]) want.push(bp[0]);
        want.forEach(p => assert.ok(R.pictures.has(p as string), what + ": a picture of " + k + " that both copies kept stays"));
      });
      noRepeatedVideo(R, what);
      assert.deepEqual(reopened(row), row, what);
      if (R.tiles.length > B.tiles.length) seen.tiles++;
    }
    const [one, two] = results.map(r => ({ c: content(r.row), held: r.conflicts.map(c => (c.mine as ImageRef | null)?.sha256).filter(Boolean) })) as [{ c: Content; held: string[] }, { c: Content; held: string[] }];
    const all = (x: { c: Content; held: string[] }) => [...x.c.pictures, ...x.held].sort();
    assert.deepEqual(new Set(all(one)), new Set(all(two)), what + ": both directions hold the same pictures");
    assert.deepEqual([...one.c.links.keys()].sort(), [...two.c.links.keys()].sort(), what + ": both directions hold the same links");
    const places = (c: Content, k: string) => JSON.stringify([...(c.links.get(k) || [])].sort());
    // why: two copies that moved one video to different places keep the place of theirs (#1252), so that case is one-sided
    const moved = [...M.links.keys()].some(k => T.links.has(k) && places(M, k) !== places(T, k) && places(M, k) !== places(B, k) && places(T, k) !== places(B, k));
    if (moved) seen.movedApart++;
    else if (!results[0]?.conflicts.length && !results[1]?.conflicts.length) {
      seen.symmetric++;
      const thumbs = (c: Content) => [...c.items.entries()].filter(([k]) => k.startsWith("v:")).map(([k, p]) => k + "=" + [...p].sort().join()).sort();
      assert.deepEqual(thumbs(one.c), thumbs(two.c), what + ": each video has the same thumbnail both ways");
      assert.deepEqual([...one.c.tiles].sort(), [...two.c.tiles].sort(), what + ": the same pictures are tiles both ways");
    }
    if (galleryItemKey({ imageRef: mine.imageRef, links: mine.imageLinks }) !== galleryItemKey({ imageRef: theirs.imageRef, links: theirs.imageLinks })) seen.newFirst++;
  }
  assert.ok(seen.newFirst > 300 && seen.tiles > 100 && seen.noBase > 300 && seen.conflicts > 10 && seen.symmetric > 2400, JSON.stringify(seen));
});
