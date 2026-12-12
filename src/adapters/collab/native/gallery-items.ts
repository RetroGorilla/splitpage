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
  readonly anchor?: string;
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

function readPicture(source: NativeGallerySource, value: unknown, annotation: unknown, replaced: boolean): Picture | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [original, name] = value as unknown[];
  const imageRef = normalizeImageRef(original);
  if (!imageRef || !sameNativeValue(imageRef, original) || typeof name !== "string" || normalizePictureName(name) !== name) return null;
  const item: GalleryItem = { imageRef, ...(name && { name }) };
  if (annotation === undefined) return { source, item };
  if (!Array.isArray(annotation) || annotation.length !== 2) return null;
  const [flat, rawMarks] = annotation as unknown[];
  const shown = normalizeImageRef(flat), marks = normalizeMarks(rawMarks);
  // why: a later video drop can restore the original pixels while the standalone helper retains the marks
  if (!shown || !sameNativeValue(shown, flat) || (!replaced && shown.sha256 === imageRef.sha256) ||
      !marks.length || !sameNativeValue(marks, rawMarks)) return null;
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

export function readNativeGalleryItems(beat: string, record: Iterable<readonly [string, unknown]>,
  projected?: { readonly malformed: () => void; readonly fields: ReadonlyMap<string, unknown> }): SourcedGalleryItem<NativeGallerySource>[] | null {
  const seeds = new Map<string, unknown[]>(), annotations = new Map<string, unknown>();
  for (const [key, stored] of record) {
    if (key === NATIVE_GALLERY_KEY) return null;
    if (!key.startsWith("g:")) continue;
    const value = decodeNativeValue(stored)?.value;
    const annotation = key.startsWith("g:a:");
    const id = annotation ? key.slice(4, -2) : key.slice(2);
    const target = annotation ? annotations : seeds;
    if (!ID.test(id) || target.has(id) || !Array.isArray(value) ||
        (annotation ? !key.endsWith(":0") || !id.startsWith("p") : value.length !== 3)) {
      if (!projected) return null;
      projected.malformed();
      continue;
    }
    target.set(id, value);
  }
  const tiles = new Map<string, Tile>(), roots = new Map<string, string>();
  function place(id: string, [rank, parent, value]: unknown[]): boolean {
    if (!isValidNativeRank(rank) || (parent !== null && (typeof parent !== "string" || !ID.test(parent)))) return false;
    const source = { beat, id, rank };
    const local = projected && parent ? roots.get(parent) : parent;
    // why: Undo Join can restore the original picture while a peer's fill survives on a different key.
    const extra = projected && id.startsWith("p") && local && tiles.get(local)?.picture;
    const key = extra ? id : local ?? (id.startsWith("p") || id.startsWith("v") ? id : "");
    const tile: Tile = tiles.get(key) ?? { links: [] };
    if (id.startsWith("p")) {
      if (tile.picture || (parent !== null && !parent.startsWith("v"))) return false;
      const picture = readPicture(source, value, annotations.get(id), !!projected?.fields.has("g:v:" + id));
      if (!picture) return false;
      tile.picture = picture;
    } else {
      const link = normalizeVideoLink(value);
      if (!link || link.location || !sameNativeValue(value, link) || !id.startsWith(linkKind(link))) return false;
      if (parent !== null && (link.poster || !/^[pv]/.test(parent))) return false;
      tile.links.push({ source, link });
    }
    if (key === id) tile.root = source;
    tiles.set(key, tile);
    roots.set(id, key);
    return true;
  }
  // why: a link can target a thumbnail on a video. Only a parent present in this projection supplies a root.
  for (const kinds of ["v", "p", "lf"]) for (const [id, seed] of seeds) {
    if (!kinds.includes(id.charAt(0))) continue;
    if (!place(id, seed)) {
      if (!projected) return null;
      projected.malformed();
    }
    annotations.delete(id);
  }
  if (annotations.size) {
    if (!projected) return null;
    projected.malformed();
  }
  for (const [key, tile] of tiles) if (key && !tile.root) return null;
  const ordered = [...tiles.values()].sort((a, b) => a.root && b.root ? compare(a.root, b.root) : a.root ? 1 : -1);
  return ordered.map(slot);
}
