import { galleryItemKey, isOtherFileLink, rowSlots, setRowSlots, videoLinkKey } from "../../document/gallery.ts";
import type { GalleryRow, Slot, VideoLink } from "../../document/gallery.ts";

type GalleryBag = Readonly<Record<string, unknown>>;
type Place = readonly [member: number, index: number];
type Sources = readonly (readonly Slot[])[];
export type JoinedGalleryCheck = (galleries: readonly (Record<string, unknown> | null)[]) => boolean;

function itemKey(slot: Pick<Slot, "ref" | "links">): string {
  return galleryItemKey({ imageRef: slot.ref, links: slot.links });
}

function pictureOf(slot: Pick<Slot, "ref">): string {
  return slot.ref?.sha256 ?? "";
}

function plainSlots(gallery: GalleryBag): Slot[] {
  return rowSlots(gallery).map(slot => ({
    ref: slot.ref, name: slot.name, annotation: slot.annotation ?? null, links: slot.links.filter(link => !isOtherFileLink(link))
  })).filter(slot => slot.ref || slot.links.length);
}

function fileLinks(gallery: GalleryBag): VideoLink[] {
  const files = new Map<string, VideoLink>();
  for (const slot of rowSlots(gallery)) for (const link of slot.links) if (isOtherFileLink(link)) files.set(videoLinkKey(link), link);
  return [...files.values()];
}

function sameSlot(left: Slot, right: Slot): boolean {
  return JSON.stringify([left.ref, left.name, left.annotation ?? null, left.links]) ===
    JSON.stringify([right.ref, right.name, right.annotation ?? null, right.links]);
}

function galleryOf(slots: readonly Slot[], files: readonly VideoLink[]): Record<string, unknown> {
  const head = slots[0];
  const all = files.length ? head ? [{ ...head, links: head.links.concat(files) }, ...slots.slice(1)] : [{ ref: null, links: [...files], name: "" }] : slots;
  const row: GalleryRow = { imageRef: null };
  setRowSlots(row, all);
  const gallery: Record<string, unknown> = {};
  for (const field of ["imageRef", "imageName", "imageAnnotation", "imageLinks", "moreImages"] as const) if (row[field] !== undefined) gallery[field] = row[field];
  return gallery;
}

function contributorSets(sources: Sources, tile: Slot): Place[][] {
  const key = itemKey(tile), picture = pictureOf(tile), links = new Set(tile.links.map(videoLinkKey));
  const tests = [
    (slot: Slot) => !!key && itemKey(slot) === key,
    (slot: Slot) => !!picture && pictureOf(slot) === picture,
    (slot: Slot) => slot.links.some(link => links.has(videoLinkKey(link)))
  ];
  const sets: Place[][] = [];
  let size = 0;
  for (let level = 1; level <= tests.length; level++) {
    const places = sources.flatMap((slots, member) => slots.flatMap((slot, index): Place[] =>
      tests.slice(0, level).some(test => test(slot)) ? [[member, index]] : []));
    if (places.length > size) { sets.push(places); size = places.length; }
  }
  return sets;
}

function edited(sources: Sources, places: readonly Place[], change: (slot: Slot, at: number) => Slot | readonly Slot[] | null): Slot[][] {
  const marks = new Map(places.map(([member, index], at) => [member + ":" + index, at]));
  return sources.map((slots, member) => slots.flatMap((slot, index) => {
    const at = marks.get(member + ":" + index);
    if (at === undefined) return [slot];
    const next = change(slot, at);
    return !next ? [] : "ref" in next ? [next] : [...next];
  }));
}

function inserted(sources: Sources, [member, index]: Place, slot: Slot): Slot[][] {
  return sources.map((slots, at) => at === member ? [...slots.slice(0, index), slot, ...slots.slice(index)] : [...slots]);
}

function moved(sources: Sources, member: number, indexes: readonly number[], to: number): Slot[][] {
  return sources.map((slots, at) => {
    if (at !== member) return [...slots];
    const rest = slots.filter((_, index) => !indexes.includes(index));
    rest.splice(to, 0, ...indexes.flatMap(index => slots[index] ?? []));
    return rest;
  });
}

function stripped(slot: Slot, tile: Slot): Slot | null {
  const shown = new Set(tile.links.map(videoLinkKey)), own = !!tile.ref && pictureOf(slot) === pictureOf(tile);
  const links = slot.links.filter(link => !shown.has(videoLinkKey(link)));
  if (own ? !links.length : !slot.ref && !links.length) return null;
  return own ? { ref: null, name: "", annotation: null, links } : { ...slot, links };
}

function changed(slot: Slot, tile: Slot, next: Slot, receivesLinks: boolean): Slot {
  const before = new Map(tile.links.map(link => [videoLinkKey(link), link])), after = new Map(next.links.map(link => [videoLinkKey(link), link]));
  const links = slot.links.flatMap(link => {
    const key = videoLinkKey(link), kept = after.get(key);
    if (!before.has(key)) return [link];
    if (!kept) return [];
    return [JSON.stringify(before.get(key)) === JSON.stringify(kept) ? link : kept];
  });
  if (receivesLinks) for (const [key, link] of after) if (!before.has(key)) links.push(link);
  const result: Slot = { ...slot, links };
  if (pictureOf(slot) !== pictureOf(tile)) return result;
  if (pictureOf(tile) !== pictureOf(next)) result.ref = next.ref;
  if (tile.name !== next.name) result.name = next.name;
  if (JSON.stringify(tile.annotation ?? null) !== JSON.stringify(next.annotation ?? null)) result.annotation = next.annotation ?? null;
  return result;
}

function detached(slot: Slot, tile: Slot, next: Slot, receivesLinks: boolean): Slot | readonly Slot[] {
  if (!tile.ref || pictureOf(slot) !== pictureOf(tile) || itemKey(slot) === itemKey(tile)) return changed(slot, tile, next, receivesLinks);
  return [{ ref: null, name: "", annotation: null, links: slot.links }, { ref: next.ref, name: next.name, annotation: next.annotation ?? null, links: [] }];
}

function candidates(sources: Sources, tiles: readonly Slot[], wanted: readonly Slot[]): Slot[][][] {
  const n = tiles.length, m = wanted.length, out: Slot[][][] = [];
  let p = 0, q = 0;
  while (p < n && p < m && sameSlot(tiles[p] as Slot, wanted[p] as Slot)) p++;
  while (q < n - p && q < m - p && sameSlot(tiles[n - 1 - q] as Slot, wanted[m - 1 - q] as Slot)) q++;
  if (p === n && p === m) out.push(sources.map(slots => [...slots]));
  const added = wanted[p];
  if (m === n + 1 && p + q === n && added) {
    const before = p > 0 ? (contributorSets(sources, tiles[p - 1] as Slot)[0] ?? []).at(-1) : undefined;
    const after = p < n ? (contributorSets(sources, tiles[p] as Slot)[0] ?? [])[0] : undefined;
    if (before) out.push(inserted(sources, [before[0], before[1] + 1], added));
    if (after) out.push(inserted(sources, after, added));
    if (!before && !after) out.push(inserted(sources, [0, 0], added));
  }
  const ends = [...new Set([p, n - q - 1])].filter(index => index >= p && index < n - q);
  const targets = [...new Set([p, m - q - 1])].filter(index => index >= p && index < m - q);
  for (const index of ends) {
    const tile = tiles[index] as Slot;
    for (const places of contributorSets(sources, tile)) {
      out.push(edited(sources, places, slot => stripped(slot, tile)));
      const owner = Math.max(0, places.findIndex(([member, at]) => pictureOf(sources[member]?.[at] ?? tile) === pictureOf(tile)));
      for (const target of targets) for (const change of [changed, detached]) {
        out.push(edited(sources, places, (slot, at) => change(slot, tile, wanted[target] as Slot, at === owner)));
      }
    }
  }
  if (n === m && n - q - p > 1) for (const [from, to] of [[p, n - q - 1], [n - q - 1, p]] as const) {
    if (!sameSlot(tiles[from] as Slot, wanted[to] as Slot)) continue;
    const places = contributorSets(sources, tiles[from] as Slot)[0] ?? [];
    for (const member of new Set(places.map(([at]) => at))) {
      const indexes = places.filter(([at]) => at === member).map(([, index]) => index);
      for (let slot = 0; slot <= (sources[member]?.length ?? 0) - indexes.length; slot++) out.push(moved(sources, member, indexes, slot));
    }
  }
  return out;
}

export function planJoinedGalleryEdit(members: readonly GalleryBag[], shown: GalleryBag, edit: GalleryBag, check: JoinedGalleryCheck): (Record<string, unknown> | null)[] | null {
  const sources = members.map(plainSlots), shownFiles = new Set(fileLinks(shown).map(videoLinkKey)), editedFiles = fileLinks(edit);
  const keptFiles = new Set(editedFiles.map(videoLinkKey)), addedFiles = editedFiles.filter(link => !shownFiles.has(videoLinkKey(link)));
  const files = members.map((gallery, member) => {
    const own = fileLinks(gallery);
    return { own, next: own.filter(link => keptFiles.has(videoLinkKey(link))).concat(member === 0 ? addedFiles : []) };
  });
  const plans = candidates(sources, plainSlots(shown), plainSlots(edit)).map(next => next.map((slots, member) => {
    const own = files[member], before = sources[member] ?? [];
    const same = own && JSON.stringify(slots) === JSON.stringify(before) && JSON.stringify(own.next.map(videoLinkKey)) === JSON.stringify(own.own.map(videoLinkKey));
    return same ? null : galleryOf(slots, own?.next ?? []);
  }));
  const written = (plan: readonly unknown[]) => plan.filter(Boolean).length;
  for (const plan of plans.filter(plan => written(plan) > 0).sort((left, right) => written(left) - written(right))) if (check(plan)) return plan;
  return null;
}
