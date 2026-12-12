import type * as Y from "yjs";
import { normalizeImageRef } from "../../../../shared/blob-policy.ts";
import {
  isOtherFileLink, normalizeMarks, normalizePictureName, normalizeVideoLink, rowSlots
} from "../../../core/document/gallery.ts";
import type { GalleryItem, SourcedGalleryItem, VideoLink } from "../../../core/document/gallery.ts";
import { normalizeNativeGallery } from "./gallery.ts";
import { compareNativeRankedIds, isValidNativeRank, nativeRankBetween } from "./rank.ts";
import { NATIVE_GALLERY_KEY, decodeNativeValue, encodeNativeValue, mintNativeId, nativeGalleryOf, recordBag, sameNativeValue } from "./values.ts";

export const NATIVE_GALLERY_ITEM_FORMAT = 2;

export interface NativeGallerySource {
  readonly beat: string;
  readonly id: string;
  readonly rank: string;
  readonly annotationKey?: string;
}

function linkKind(link: VideoLink): string {
  return link.poster ? "v" : isOtherFileLink(link) ? "f" : "l";
}

export function nativeGalleryRank(doc: Y.Doc, before: string | null, after: string | null) {
  // why: concurrent insertions in one gap must leave room for a later move without rewriting either neighbour
  return nativeRankBetween(before, after) + doc.clientID.toString(36) + "V";
}

export function nativeGalleryName(name: string): string {
  const path = /^file:/i.test(name) ? name.split(/[?#]/, 1)[0] ?? "" : name;
  const leaf = path.split(/[\\/:]|%2f|%5c|%3a/i).at(-1) ?? "";
  return leaf === "." || leaf === ".." ? "" : leaf;
}

function displayNames(fields: Readonly<Record<string, unknown>>) {
  const gallery = nativeGalleryOf(fields);
  function named(value: unknown) {
    if (!recordBag(value) || typeof value.name !== "string") return value;
    return { ...value, name: nativeGalleryName(value.name) };
  }
  if (typeof gallery.imageName === "string") gallery.imageName = nativeGalleryName(gallery.imageName);
  if (Array.isArray(gallery.imageLinks)) gallery.imageLinks = gallery.imageLinks.map(named);
  if (Array.isArray(gallery.moreImages)) gallery.moreImages = gallery.moreImages.map(value => {
    const item = named(value);
    return recordBag(item) && Array.isArray(item.links) ? { ...item, links: item.links.map(named) } : item;
  });
  return gallery;
}

export function nativeGalleryEncoder(doc: Y.Doc) {
  // why: all beats in a conversion can be prepared before the first write advances the document clock
  const batch = mintNativeId(doc, "");
  let ordinal = 0;
  const next = (kind: string) => kind + batch + "-" + (ordinal++).toString(36);
  return (fields: Readonly<Record<string, unknown>>, after?: string | null) => {
    const entries: [string, string][] = [];
    let rank = after ?? null;
    function seed(id: string, parent: string | null, value: unknown): void {
      rank = after === undefined ? nativeRankBetween(rank, null) : nativeGalleryRank(doc, rank, null);
      entries.push(["g:" + id, encodeNativeValue([rank, parent, value])]);
    }
    const gallery = normalizeNativeGallery(displayNames(fields));
    for (const slot of rowSlots(gallery)) {
      const picture = slot.ref && next("p");
      const links = slot.links.map(link => ({ id: next(linkKind(link)), link }));
      const video = links.find(({ link }) => link.poster)?.id ?? null;
      if (picture && slot.ref) {
        seed(picture, video, [slot.annotation?.imageRef ?? slot.ref, slot.name]);
        if (slot.annotation) entries.push(["g:a:" + picture + ":0", encodeNativeValue([slot.ref, slot.annotation.marks])]);
      }
      for (const { id, link } of links) seed(id, link.poster ? null : video ?? picture, link);
    }
    return entries;
  };
}

interface Picture {
  source: NativeGallerySource;
  item: GalleryItem;
}

interface Link {
  source: NativeGallerySource;
  link: VideoLink;
}

interface Tile {
  root?: NativeGallerySource;
  picture?: Picture;
  links: Link[];
}

function readPicture(source: NativeGallerySource, value: unknown, annotation: unknown): Picture | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [original, name] = value as unknown[];
  const imageRef = normalizeImageRef(original);
  if (!imageRef || !sameNativeValue(imageRef, original) || typeof name !== "string" || normalizePictureName(name) !== name) return null;
  const item: GalleryItem = { imageRef, ...(name && { name }) };
  if (annotation === undefined) return { source, item };
  if (!Array.isArray(annotation) || annotation.length !== 2) return null;
  const [flat, rawMarks] = annotation as unknown[];
  const shown = normalizeImageRef(flat), marks = normalizeMarks(rawMarks);
  if (!shown || !sameNativeValue(shown, flat) || shown.sha256 === imageRef.sha256 || !marks.length || !sameNativeValue(marks, rawMarks)) return null;
  return {
    source: { ...source, annotationKey: "g:a:" + source.id + ":0" },
    item: { ...item, imageRef: shown, annotation: { imageRef, marks } }
  };
}

function compare(a: NativeGallerySource, b: NativeGallerySource): number {
  return compareNativeRankedIds(a.id, a.rank, b.id, b.rank);
}

function slot(tile: Tile): SourcedGalleryItem<NativeGallerySource> {
  tile.links.sort((a, b) => compare(a.source, b.source));
  const item = { ...tile.picture?.item };
  if (tile.links.length) item.links = tile.links.map(entry => entry.link);
  return {
    item, ...(tile.picture && { picture: tile.picture.source }),
    links: tile.links.map(entry => entry.source)
  };
}

const ID = /^[pvlf][0-9a-z]+-[0-9a-z]+-[0-9a-z]+$/;

export function readNativeGalleryItems(beat: string, record: Iterable<readonly [string, unknown]>): SourcedGalleryItem<NativeGallerySource>[] | null {
  const seeds = new Map<string, unknown[]>(), annotations = new Map<string, unknown>();
  for (const [key, stored] of record) {
    if (key === NATIVE_GALLERY_KEY) return null;
    if (!key.startsWith("g:")) continue;
    const value = decodeNativeValue(stored)?.value;
    if (!Array.isArray(value)) return null;
    if (key.startsWith("g:a:")) {
      const id = key.slice(4, -2);
      if (!key.endsWith(":0") || !id.startsWith("p") || !ID.test(id) || annotations.has(id)) return null;
      annotations.set(id, value);
    } else {
      const id = key.slice(2);
      if (!ID.test(id) || seeds.has(id) || value.length !== 3) return null;
      seeds.set(id, value);
    }
  }
  const tiles = new Map<string, Tile>();
  for (const [id, [rank, parent, value]] of seeds) {
    if (!isValidNativeRank(rank) || (parent !== null && (typeof parent !== "string" || !seeds.has(parent)))) return null;
    const source = { beat, id, rank };
    const key = parent ?? (id.startsWith("p") || id.startsWith("v") ? id : "");
    const tile: Tile = tiles.get(key) ?? { links: [] };
    tiles.set(key, tile);
    if (key === id) tile.root = source;
    if (id.startsWith("p")) {
      if (tile.picture || (parent !== null && !parent.startsWith("v"))) return null;
      const picture = readPicture(source, value, annotations.get(id));
      if (!picture) return null;
      annotations.delete(id);
      tile.picture = picture;
    } else {
      const link = normalizeVideoLink(value);
      if (!link || link.location || !sameNativeValue(value, link) || !id.startsWith(linkKind(link))) return null;
      if (parent !== null && (link.poster || !/^[pv]/.test(parent))) return null;
      tile.links.push({ source, link });
    }
  }
  if (annotations.size) return null;
  for (const [key, tile] of tiles) if (key && !tile.root) return null;
  const ordered = [...tiles.values()].sort((a, b) => a.root && b.root ? compare(a.root, b.root) : a.root ? 1 : -1);
  return ordered.map(slot);
}
