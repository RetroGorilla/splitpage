import { canonicalSourceJson } from "../document/load-ids.ts";
import {
  fixedGalleryCover, foldGalleryItems, galleryItemKey, isOtherFileLink, mergeLink, mergeSet, pictureSha, pictureTile, posterLink, rowCover, rowSlots, videoLinkKey
} from "../document/gallery.ts";
import type { GalleryItem, GalleryRow, GallerySide, Slot, VideoLink } from "../document/gallery.ts";
import type { ImageRef } from "../document/ports.ts";

export interface GalleryConflict {
  readonly mine: ImageRef | null;
  readonly theirs: ImageRef | null;
  readonly name?: string;
}

export interface MergedGallery extends GallerySide {
  readonly conflicts: readonly GalleryConflict[];
}

export const MERGED_GALLERY_FIELDS = Object.freeze(["imageRef", "imageName", "imageAnnotation", "imageLinks", "moreImages"] as const);

interface Group {
  readonly base?: GalleryItem | undefined;
  mine?: GalleryItem | undefined;
  theirs?: GalleryItem | undefined;
}

interface Picture {
  readonly shown: GalleryItem;
  readonly other?: GalleryItem | undefined;
  readonly competing?: boolean;
  readonly otherName?: string | undefined;
}

type SameItem = (base: GalleryItem, side: GalleryItem, baseAt: number, sideAt: number, bases: readonly GalleryItem[]) => boolean;

function copy<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }

function linksOf(item: GalleryItem | undefined): VideoLink[] {
  return Array.isArray(item?.links) ? item.links.filter(link => !!link && typeof link === "object") : [];
}

function sideParts(side: GallerySide | null | undefined): { items: GalleryItem[]; files: VideoLink[] } {
  const items: GalleryItem[] = [], files: VideoLink[] = [];
  const more = Array.isArray(side?.moreImages) ? side.moreImages : [];
  for (const item of side ? [rowCover(side), ...more] : []) {
    if (!item || typeof item !== "object") continue;
    const links = linksOf(item);
    files.push(...links.filter(isOtherFileLink));
    const own = withLinks({ ...item }, links.filter(link => !isOtherFileLink(link)));
    if (own.imageRef || own.links) items.push(own);
  }
  return { items, files };
}

function withLinks(item: GalleryItem, links: readonly VideoLink[]): GalleryItem {
  if (links.length) item.links = [...links]; else delete item.links;
  return item;
}

function isVideo(item: GalleryItem | undefined): boolean { return !!posterLink(item?.links); }

function onlyLinks(item: GalleryItem | undefined): boolean { return !!item && !item.imageRef && !isVideo(item); }

function drawnOn(item: GalleryItem | undefined): string { return item?.annotation?.imageRef?.sha256 ?? pictureSha(item); }

function drawing(item: GalleryItem | undefined): string {
  return canonicalSourceJson([pictureSha(item), item?.annotation ?? null]);
}

function picture(item: GalleryItem | undefined): string {
  return canonicalSourceJson([pictureSha(item), item?.annotation ?? null, item?.name ?? ""]);
}

function carried(base: GalleryItem, side: GalleryItem): number {
  const keys = new Set(linksOf(base).map(videoLinkKey));
  // why: a poster can be a new video that reuses a link, so a link carried as it was is the better evidence
  return linksOf(side).reduce((sum, link) => sum + (keys.has(videoLinkKey(link)) ? link.poster ? 1 : 2 : 0), 0);
}

const SAME_ITEM: readonly SameItem[] = [
  (base, side) => canonicalSourceJson(base) === canonicalSourceJson(side),
  (base, side) => galleryItemKey(base) === galleryItemKey(side),
  (base, side) => !!drawnOn(base) && !isVideo(base) && !isVideo(side) && drawnOn(base) === drawnOn(side)
];

const CHANGED_ITEM: readonly SameItem[] = [
  (base, side) => isVideo(base) && !isVideo(side) && !!pictureSha(base) && pictureSha(base) === pictureSha(side)
];

const REPLACED_ITEM: readonly SameItem[] = [
  (base, side, baseAt, sideAt, bases) => baseAt === sideAt && !isVideo(base) && !isVideo(side)
    && (carried(base, side) > 0 || (baseAt === 0 && !bases.some(other => other !== base && carried(other, side) > 0)))
];

function repeatsVideo(items: readonly GalleryItem[]): boolean {
  const videos = items.filter(isVideo).map(galleryItemKey);
  return new Set(videos).size < videos.length;
}

function pairItems(bases: readonly GalleryItem[], sides: readonly GalleryItem[], tests: readonly SameItem[], pairs: Map<GalleryItem, GalleryItem>): void {
  const used = new Set(pairs.values());
  for (const same of tests) {
    bases.forEach((base, baseAt) => {
      if (pairs.has(base)) return;
      const side = sides.find((item, sideAt) => !used.has(item) && same(base, item, baseAt, sideAt, bases));
      if (!side) return;
      pairs.set(base, side);
      used.add(side);
    });
  }
}

function pairFilledCover(bases: readonly GalleryItem[], sides: readonly GalleryItem[], pairs: Map<GalleryItem, GalleryItem>): void {
  const cover = bases.find(item => onlyLinks(item) && !pairs.has(item));
  if (!cover) return;
  const used = new Set(pairs.values());
  let best: GalleryItem | undefined, most = 0;
  for (const side of sides) {
    const score = used.has(side) ? 0 : carried(cover, side);
    if (score > most) { best = side; most = score; }
  }
  if (best) pairs.set(cover, best);
}

function pairWithBase(bases: readonly GalleryItem[], sides: readonly GalleryItem[]): Map<GalleryItem, GalleryItem> {
  const pairs = new Map<GalleryItem, GalleryItem>();
  // why: an unfolded older gallery can repeat a video, so there only the picture tells the items apart (#1278)
  if (repeatsVideo(bases) || repeatsVideo(sides)) pairItems(bases, sides, [(base, side) => !!pictureSha(base) && pictureSha(base) === pictureSha(side)], pairs);
  pairItems(bases, sides, SAME_ITEM, pairs);
  pairItems(bases, sides, CHANGED_ITEM, pairs);
  pairFilledCover(bases, sides, pairs);
  pairItems(bases, sides, REPLACED_ITEM, pairs);
  return pairs;
}

function groupItems(base: readonly GalleryItem[], mine: readonly GalleryItem[], theirs: readonly GalleryItem[]): Group[] {
  const toMine = pairWithBase(base, mine), toTheirs = pairWithBase(base, theirs);
  const groups: Group[] = base.map(item => ({ base: item, mine: toMine.get(item), theirs: toTheirs.get(item) }));
  const oldMine = new Set(toMine.values()), oldTheirs = new Set(toTheirs.values());
  const newMine = mine.filter(item => !oldMine.has(item)), newTheirs = theirs.filter(item => !oldTheirs.has(item));
  const added = new Map<GalleryItem, GalleryItem>();
  pairItems(newTheirs, newMine, SAME_ITEM, added);
  const both = new Set(added.values());
  for (const item of newTheirs) groups.push({ theirs: item, mine: added.get(item) });
  for (const item of newMine) if (!both.has(item)) groups.push({ mine: item });
  return groups;
}

function mergeMatchedLink(base: VideoLink | undefined, mine: VideoLink, theirs: VideoLink): VideoLink {
  const out = mergeLink(base, mine, theirs);
  if (mine.duration !== undefined && (theirs.duration === undefined || (base && theirs.duration === base.duration))) out.duration = mine.duration;
  const poster = base && !!mine.poster === !!base.poster ? theirs.poster : base ? mine.poster : mine.poster || theirs.poster;
  if (poster) out.poster = true; else delete out.poster;
  return out;
}

function mergeLinks(base: readonly VideoLink[], mine: readonly VideoLink[], theirs: readonly VideoLink[]): VideoLink[] {
  const out = mergeSet(base, mine, theirs, videoLinkKey, mergeMatchedLink);
  const kept = new Set(out.map(videoLinkKey)), plain = new Set(base.filter(link => !link.poster).map(videoLinkKey));
  // why: a link one copy made into a video is that copy's work, even when the other copy deleted the link
  for (const link of [...theirs, ...mine]) {
    const key = videoLinkKey(link);
    if (link.poster && plain.has(key) && !kept.has(key)) { out.push(copy(link)); kept.add(key); }
  }
  return out;
}

function mergeSamePicture(base: GalleryItem | undefined, mine: GalleryItem, theirs: GalleryItem): Picture {
  const from = drawnOn(base) === drawnOn(theirs) ? base : undefined;
  const m = drawing(mine), t = drawing(theirs), b = from && drawing(from);
  const useMine = m !== t && (from ? t === b : !theirs.annotation);
  const competing = m !== t && !useMine && (from ? m !== b : !!mine.annotation);
  const shown = pictureTile(useMine ? mine : theirs);
  const mn = mine.name || "", tn = theirs.name || "", bn = from?.name || "";
  const name = tn === bn ? mn : mn === bn ? tn : tn || mn;
  if (name) shown.name = name; else delete shown.name;
  const other = competing ? pictureTile(mn === bn && name ? { ...mine, name } : mine) : undefined;
  return { shown, competing, other, otherName: mn && mn !== bn && mn !== name && !competing ? mn : undefined };
}

function mergePicture(base: GalleryItem | undefined, mine: GalleryItem, theirs: GalleryItem): Picture {
  const tile = (item: GalleryItem) => item.imageRef ? pictureTile(item) : {};
  if (mine.imageRef && drawnOn(mine) === drawnOn(theirs)) return mergeSamePicture(base, mine, theirs);
  const m = picture(mine), t = picture(theirs), b = picture(base);
  if (t === b) return { shown: tile(mine) };
  if (m === b) return { shown: tile(theirs) };
  return { shown: tile(theirs), competing: true, other: mine.imageRef ? pictureTile(mine) : undefined };
}

function keptAfterDeletion(base: GalleryItem, edited: GalleryItem): GalleryItem | null {
  if (onlyLinks(base)) return withLinks({ ...edited }, mergeLinks(linksOf(base), [], linksOf(edited)));
  const old = new Set(linksOf(base).map(videoLinkKey));
  if (linksOf(edited).some(link => !old.has(videoLinkKey(link)))) return edited;
  if (picture(base) === picture(edited)) return null;
  // why: deleting a video beats a new thumbnail for it, and the new thumbnail stays as a picture (#1278)
  if (isVideo(base) && (base.name || "") === (edited.name || "")) return edited.imageRef ? pictureTile(edited) : null;
  return edited;
}

function chosenCover(groups: readonly Group[], base: GalleryItem | undefined, side: "mine" | "theirs", items: readonly GalleryItem[]): Group | undefined {
  const [first, second] = items, groupOf = (item: GalleryItem | undefined) => groups.find(group => item && group[side] === item);
  const found = groupOf(first);
  if (!first || !found || onlyLinks(first)) return undefined;
  if (found.base && found.base === base) return !isVideo(base) && !isVideo(first) && drawnOn(base) !== drawnOn(first) ? found : undefined;
  if (!found.base || groups.some(group => group.base && group.base === base && group[side])) return found;
  // why: the first item left moved up when the old cover was deleted, unless it was swapped with that cover's replacement
  const swapped = base && second && !groupOf(second)?.base && (isVideo(base) || !linksOf(base).length || carried(base, second) > 0);
  return swapped || found !== groups.find(group => group.base && group[side]) ? found : undefined;
}

function mergedOrder(groups: readonly Group[], sides: Record<keyof Group, readonly GalleryItem[]>, kept: ReadonlySet<Group>, choices: readonly (Group | undefined)[]): Group[] {
  const inOrder = (side: keyof Group) => sides[side].map(item => groups.find(group => group[side] === item) as Group);
  const base = inOrder("base"), mine = inOrder("mine"), theirs = inOrder("theirs");
  const common = (list: readonly Group[]) => list.filter(group => group.base && group.mine && group.theirs).map(group => groups.indexOf(group)).join();
  const useMine = common(mine) !== common(base) && common(theirs) === common(base);
  const order = (useMine ? mine : theirs).filter(group => kept.has(group));
  let after = 0;
  for (const group of useMine ? theirs : mine) {
    if (!kept.has(group)) continue;
    if (!order.includes(group)) {
      while (order[after] && !order[after]?.[useMine ? "theirs" : "mine"]) after++;
      order.splice(after, 0, group);
    }
    after = order.indexOf(group) + 1;
  }
  const chosen = choices.find(group => group && kept.has(group)) ??
    [theirs[0], mine[0]].find(group => group && group !== base[0] && kept.has(group) && !onlyLinks(group.theirs ?? group.mine));
  if (chosen) order.unshift(...order.splice(order.indexOf(chosen), 1));
  const links = order[0];
  // why: links without a picture can only be the cover, so beside another copy's cover they join that cover
  if (links && onlyLinks(links.theirs ?? links.mine) && ((!links.mine && mine[0] && mine[0] !== base[0]) || (!links.theirs && theirs[0] && theirs[0] !== base[0]))) order.push(...order.splice(0, 1));
  return order;
}

function storedGallery(items: readonly GalleryItem[], files: readonly VideoLink[], theirs: GallerySide): GallerySide {
  const [cover, ...more] = items;
  const result: GallerySide = { imageRef: cover?.imageRef ?? null };
  if (cover?.name) result.imageName = cover.name;
  if (cover?.annotation) result.imageAnnotation = cover.annotation;
  const places = new Map((Array.isArray(theirs.imageLinks) ? theirs.imageLinks : []).map((link, at) => [videoLinkKey(link), at]));
  const place = (link: VideoLink) => places.get(videoLinkKey(link)) ?? places.size;
  const links = [...linksOf(cover), ...files].sort((a, b) => place(a) - place(b));
  if (links.length) result.imageLinks = links;
  if (more.length) result.moreImages = more;
  return copy(result);
}

export function galleryContentKey(row: Readonly<Record<string, unknown>> | GallerySide | null | undefined): string {
  const values = (row ?? {}) as Readonly<Record<string, unknown>>;
  return canonicalSourceJson(MERGED_GALLERY_FIELDS.map(field => {
    const value = values[field];
    return !value || (Array.isArray(value) && !value.length) ? null : value;
  }));
}

export function mergeGallery(base: GallerySide | null | undefined, mine: GallerySide, theirs: GallerySide): MergedGallery {
  const b = sideParts(base), m = sideParts(mine), t = sideParts(theirs);
  const groups = groupItems(b.items, m.items, t.items);
  const results = new Map<Group, GalleryItem[]>();
  const conflicts: GalleryConflict[] = [], repeated: GalleryItem[] = [];
  const myCover = chosenCover(groups, b.items[0], "mine", m.items), theirCover = chosenCover(groups, b.items[0], "theirs", t.items);
  const otherCover = myCover && theirCover && myCover !== theirCover ? myCover : undefined;
  let sameCover = !!theirCover && !m.items.length && b.items.length > 0;
  for (const group of groups) {
    if (group.mine && group.theirs) {
      const { shown, competing, other, otherName } = mergePicture(group.base, group.mine, group.theirs);
      const items = [withLinks(shown, mergeLinks(linksOf(group.base), linksOf(group.mine), linksOf(group.theirs)))];
      const covers = group.mine === m.items[0] && group.theirs === t.items[0];
      if (covers && competing) sameCover = true;
      // why: the card for a cover holds only its picture, so a cover with a name or drawing also stays in the gallery
      if (other && (!covers || other.name || other.annotation)) {
        const elsewhere = groups.some(one => one !== group && [one.mine, one.theirs].some(item => item && !isVideo(item) && pictureSha(item) === pictureSha(other)));
        (elsewhere ? repeated : items).push(other);
      }
      if (otherName && shown.imageRef) conflicts.push({ mine: shown.imageRef, theirs: shown.imageRef, name: otherName });
      if (shown.imageRef || shown.links) results.set(group, items);
      continue;
    }
    const only = group.mine ?? group.theirs;
    if (!only) continue;
    const kept = group.base && group !== myCover && group !== theirCover ? keptAfterDeletion(group.base, only) : only;
    if (!kept || (!kept.imageRef && !kept.links)) continue;
    results.set(group, [kept]);
    if (group.base === b.items[0] && group.base && !m.items.length) sameCover = true;
  }
  const order = mergedOrder(groups, { base: b.items, mine: m.items, theirs: t.items }, new Set(results.keys()), [theirCover, myCover]);
  const listed = [...order.flatMap(group => results.get(group) ?? []), ...repeated];
  const items = foldGalleryItems(listed).map(one => one.item);
  for (const item of listed) {
    const same = item.name && item.imageRef && items.find(one => galleryItemKey(one) === galleryItemKey(item));
    if (same && same.name !== item.name) conflicts.push({ mine: item.imageRef ?? null, theirs: item.imageRef ?? null, name: item.name as string });
  }
  // why: my cover can hold the other copy's drawing by now, and the card has to name the picture that is in the gallery
  const held = otherCover && [...results.get(otherCover) ?? [], ...repeated], cover = m.items[0];
  const card = held ? (held.find(item => drawnOn(item) === drawnOn(cover)) ?? held[0])?.imageRef : mine.imageRef ?? null;
  if ((otherCover ? !!card : sameCover) && pictureSha({ imageRef: card }) !== pictureSha(items[0])) conflicts.unshift({ mine: card ?? null, theirs: theirs.imageRef ?? null });
  return { ...storedGallery(items, mergeLinks(b.files, m.files, t.files), theirs), conflicts };
}

export function restoredGallerySlots(source: GalleryRow, imageRef: unknown, name?: string): Slot[] | null {
  const row = { ...source, visualImage: undefined }, slots = rowSlots(row), sha = pictureSha({ imageRef });
  const holds = (slot: Slot) => !!sha && slot.ref?.sha256 === sha;
  const still = (slot: Slot) => !posterLink(slot.links);
  if (name !== undefined) {
    const drawn = (slot: Slot) => !!sha && slot.annotation?.imageRef.sha256 === sha;
    const named = slots.find(slot => still(slot) && holds(slot)) ?? slots.find(slot => still(slot) && drawn(slot)) ?? slots.find(holds) ?? slots.find(drawn);
    return named ? slots.map(slot => slot === named ? { ...slot, name } : slot) : null;
  }
  if (!slots.some(holds) || fixedGalleryCover(slots[0])) return rowSlots({ ...row, imageRef });
  const cover = slots.find(slot => still(slot) && holds(slot));
  return cover ? [cover, ...slots.filter(slot => slot !== cover)] : [...rowSlots({ imageRef }), ...slots];
}
