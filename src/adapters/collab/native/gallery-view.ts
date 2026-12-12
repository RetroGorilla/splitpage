import { normalizeImageRef } from "../../../../shared/blob-policy.ts";
import { foldGallerySources, isOtherFileLink, videoLinkKey } from "../../../core/document/gallery.ts";
import type { GalleryItem, SourcedGalleryItem, VideoLink } from "../../../core/document/gallery.ts";
import { readNativeGalleryItems } from "./gallery-items.ts";
import type { NativeGallerySource } from "./gallery-items.ts";
import { compareNativeRankedIds, isValidNativeRank } from "./rank.ts";
import { decodeNativeValue, encodeNativeValue } from "./values.ts";

type Fields = ReadonlyMap<string, unknown>;
type Slot = SourcedGalleryItem<NativeGallerySource>;

function tuple(value: unknown, length: number): unknown[] | null {
  const decoded = decodeNativeValue(value)?.value;
  return Array.isArray(decoded) && decoded.length === length ? decoded : null;
}

export function pictureAnnotationKey(fields: Fields, id: string): string {
  const revision = tuple(fields.get("g:v:" + id), 2)?.[0] ?? "0";
  return "g:a:" + id + ":" + String(revision);
}

export function galleryParent(value: unknown) {
  const pair = typeof value === "string" && value.startsWith("[") ? tuple(value, 2) : null;
  if (pair && typeof pair[0] === "string" && isValidNativeRank(pair[1])) return { id: pair[0], rank: pair[1] };
  return { id: value, rank: null };
}

function activeSeeds(fields: Map<string, unknown>, malformed: () => void) {
  const seeds = new Map<string, unknown>();
  function accept(key: string, value: unknown) {
    if (!key.startsWith("g:") || !key.includes(":", 2)) {
      seeds.set(key, value);
      return true;
    }
    const id = key.slice(4);
    if (/^g:a:p[0-9a-z]+-[0-9a-z]+-[0-9a-z]+:(0|x[0-9a-z]+-[0-9a-z]+)$/.test(key)) return true;
    if (!/^[pvlf][0-9a-z]+-[0-9a-z]+-[0-9a-z]+$/.test(id)) return null;
    switch (key.slice(0, 4)) {
      case "g:d:":
        if (value !== true && !(id.startsWith("v") && typeof value === "string" && /^d[0-9a-z]+-[0-9a-z]+$/.test(value))) return null;
        break;
      case "g:r:": if (!isValidNativeRank(value)) return null; break;
      case "g:u:": if (!id.startsWith("v") || typeof value !== "number") return null; break;
      case "g:p:": {
        if (id.startsWith("p") && value === null) break;
        const parent = galleryParent(value).id;
        if (!id.startsWith("l") || typeof parent !== "string" || !/^[pv][0-9a-z]+-[0-9a-z]+-[0-9a-z]+$/.test(parent)) return null;
        break;
      }
      case "g:v:": {
        const revision = tuple(value, 2)?.[0];
        if (!id.startsWith("p") || typeof revision !== "string" || !/^x[0-9a-z]+-[0-9a-z]+$/.test(revision)) return null;
        break;
      }
      case "g:t:": {
        const thumbnail = tuple(value, 2), video = tuple(fields.get("g:" + id), 3);
        if (!id.startsWith("v") || !thumbnail || typeof thumbnail[0] !== "string" || !thumbnail[0].startsWith("p")) return null;
        if (video) {
          const picture = "g:" + thumbnail[0];
          if (fields.has(picture) || seeds.has(picture)) return null;
          seeds.set(picture, encodeNativeValue([video[0], id, thumbnail[1]]));
        }
        break;
      }
      default: return null;
    }
    return true;
  }
  // why: original picture keys sort before later thumbnail fills, independent of delivery and client IDs
  for (const key of [...fields.keys()].sort()) if (!accept(key, fields.get(key))) {
    fields.delete(key);
    malformed();
  }
  // why: Undo can remove a seed while leaving a peer's overrides. They only apply while that seed exists.
  for (const [key, value] of seeds) {
    const id = key.slice(2);
    // why: an unlinked poster can still anchor a surviving picture and its links
    if (!id.startsWith("v") && fields.has("g:d:" + id)) {
      seeds.delete(key);
      continue;
    }
    const { id: parent, rank } = galleryParent(fields.get("g:p:" + id));
    if (key.startsWith("g:v") && fields.has("g:u:" + id)) {
      const seed = tuple(value, 3);
      if (!seed || !seed[2] || typeof seed[2] !== "object") continue;
      seeds.set(key, encodeNativeValue([seed[0], seed[1], { ...seed[2], duration: fields.get("g:u:" + id) }]));
    }
    if (key.startsWith("g:l") && parent !== undefined) {
      const seed = tuple(value, 3);
      if (!seed) continue;
      seeds.set(key, encodeNativeValue([rank ?? seed[0], parent, seed[2]]));
    }
    if (!key.startsWith("g:p")) continue;
    const replacement = tuple(fields.get("g:v:" + id), 2);
    if (replacement || parent === null) {
      const seed = tuple(value, 3);
      if (!seed) continue;
      seeds.set(key, encodeNativeValue([seed[0], parent === null ? null : seed[1], replacement ? replacement[1] : seed[2]]));
    }
    const annotation = pictureAnnotationKey(fields, id);
    if (fields.has(annotation)) seeds.set("g:a:" + id + ":0", fields.get(annotation));
  }
  return seeds;
}

function separateThumbnails(slots: Slot[], fields: Fields): Slot[] {
  const first = new Map<string, string>();
  return slots.flatMap<Slot>(slot => {
    const poster = slot.item.links?.find(link => link.poster);
    const video = slot.links.find(source => source.id.startsWith("v"));
    if (!poster || !video || !slot.picture || !slot.item.imageRef) return [slot];
    const group = fields.get("g:d:" + video.id);
    if (group === true) return [slot];
    // why: an extra thumbnail is a plain picture even if a later replacement matches the video again
    const seed = tuple(fields.get("g:" + slot.picture.id), 3)?.[2] ?? tuple(fields.get("g:t:" + video.id), 2)?.[1];
    const sha = Array.isArray(seed) ? normalizeImageRef(seed[0])?.sha256 : undefined;
    if (!sha) return [slot];
    const key = String(group ?? "") + ":" + videoLinkKey(poster);
    const identity = sha + ":" + slot.item.imageRef.sha256;
    if (!first.has(key)) first.set(key, identity);
    if (first.get(key) === identity) return [slot];
    const { links, ...item } = slot.item;
    return [
      { item: { links: links ?? [] }, links: slot.links },
      { item, picture: { ...slot.picture, rank: video.rank }, links: [] }
    ];
  });
}

function visibleSlots(slots: Slot[], fields: Fields) {
  const anchors = new Map<string, string>();
  const active: (Slot & { rank: string })[] = [], files: { link: VideoLink; source: NativeGallerySource }[] = [];
  const visible = (source: NativeGallerySource) => !fields.has("g:d:" + source.id);
  for (const slot of separateThumbnails(slots, fields)) {
    const picture = slot.picture && visible(slot.picture) ? slot.picture : undefined;
    const video = slot.links.find(source => source.id.startsWith("v"));
    const retainedRank = video && !visible(video) ? String(fields.get("g:r:" + video.id) ?? video.rank) : null;
    const retained = (source: NativeGallerySource) => retainedRank ? { ...source, rank: retainedRank } : source;
    const item: GalleryItem = picture ? { ...slot.item } : {};
    delete item.links;
    const links: NativeGallerySource[] = [];
    slot.links.forEach((source, i) => {
      const link = slot.item.links?.[i];
      if (!link || !visible(source)) return;
      if (isOtherFileLink(link)) {
        files.push({ link, source: { ...source, rank: String(fields.get("g:r:" + source.id) ?? source.rank) } });
        return;
      }
      (item.links ??= []).push(link);
      const anchor = picture?.id ?? (video && visible(video) ? video.id : undefined);
      links.push(anchor && source.id.startsWith("l") ? { ...retained(source), anchor } : retained(source));
    });
    const kept = picture && retained(picture);
    const root = video && visible(video) ? video : kept ?? links[0];
    if (root && (picture || links.length)) {
      if (video && retainedRank) anchors.set(root.id, video.id);
      const rank = String(fields.get("g:r:" + root.id) ?? root.rank);
      const source = kept?.annotationKey ? { ...kept, annotationKey: pictureAnnotationKey(fields, kept.id) } : kept;
      active.push({ item, ...(source && { picture: source }), links, rank });
    }
  }
  // why: after unlinking a poster the first visible copy supplies the name and annotation to a folded picture
  active.sort((a, b) => a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0);
  files.sort((a, b) => compareNativeRankedIds(a.source.id, a.source.rank, b.source.id, b.source.rank));
  return { active, files, anchors };
}

export function nativeGalleryView(beat: string, input: Fields, report?: () => void) {
  const fields = new Map(input);
  let invalid = false;
  const malformed = () => { invalid = true; };
  const seeds = activeSeeds(fields, malformed), slots = readNativeGalleryItems(beat, seeds, { malformed, fields });
  if (invalid) report?.();
  if (!slots) return null;
  const { active, files, anchors } = visibleSlots(slots, fields);
  const originals = new Map(active.map(slot => [slot.picture, slot.item.annotation?.imageRef ?? slot.item.imageRef]));
  const tiles = foldGallerySources(active).map(({ item, pictures, links }) => {
    const posters = links.flat().filter(source => source.id.startsWith("v"));
    const roots = posters.length ? posters : pictures.length ? pictures : links.flat();
    const first = roots[0] as NativeGallerySource;
    const rank = fields.get("g:r:" + first.id) ?? first.rank;
    const sources = pictures.map(source => ({ ...source, original: originals.get(source) }));
    return { item, pictures: sources, links, roots, id: first.id, rank: String(rank) };
  });
  // why: unlink changes the editable root, but the surviving tile keeps the video's place among ties
  tiles.sort((a, b) => compareNativeRankedIds(anchors.get(a.id) ?? a.id, a.rank, anchors.get(b.id) ?? b.id, b.rank));
  if (files.length && !tiles.length) {
    const roots = files.map(file => file.source), first = roots[0] as NativeGallerySource;
    tiles.push({ item: {}, pictures: [], links: [], roots, id: first.id, rank: first.rank });
  }
  const head = tiles[0];
  if (head) for (const { link, source } of files) {
    const links = head.item.links ??= [];
    const index = links.findIndex(other => videoLinkKey(other) === videoLinkKey(link));
    if (index < 0) { links.push(link); head.links.push([source]); }
    else head.links[index]?.push(source);
  }
  return tiles;
}
