import { galleryItemKey, isOtherFileLink, rowSlots, setRowSlots, videoLinkKey } from "../../document/gallery.ts";
import type { GalleryRow, Slot, VideoLink } from "../../document/gallery.ts";

export const JOINED_GALLERY_ORDER_NOTICE =
  "In a shared script, a picture can only move among the pictures of its own joined beat. Split the beats apart to move it further.";

type GalleryBag = Readonly<Record<string, unknown>>;

interface Source {
  readonly member: number;
  readonly slot: Slot;
  readonly shown: number;
}

type Entry = { readonly source: Source } | { readonly slot: Slot };

const GALLERY_FIELDS = ["imageRef", "imageName", "imageAnnotation", "imageLinks", "moreImages"] as const;

function itemKey(slot: Pick<Slot, "ref" | "links">): string {
  return galleryItemKey({ imageRef: slot.ref, links: slot.links });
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

function galleryOf(slots: Slot[], files: readonly VideoLink[]): Record<string, unknown> {
  const head = slots[0];
  if (files.length) slots = head ? [{ ...head, links: head.links.concat(files) }, ...slots.slice(1)] : [{ ref: null, links: [...files], name: "" }];
  const row: GalleryRow = { imageRef: null };
  setRowSlots(row, slots);
  const gallery: Record<string, unknown> = {};
  for (const field of GALLERY_FIELDS) if (row[field] !== undefined) gallery[field] = row[field];
  return gallery;
}

export function planJoinedGalleryEdit(members: readonly GalleryBag[], shown: GalleryBag, edited: GalleryBag): (Record<string, unknown> | null)[] | null {
  const shownSlots = plainSlots(shown), editedSlots = plainSlots(edited), keys = shownSlots.map(itemKey);
  const sources = members.map((gallery, member) => plainSlots(gallery).map(slot => {
    const key = itemKey(slot);
    return { member, slot, shown: key ? keys.indexOf(key) : 0 };
  }));
  const all = sources.flat();
  if (all.some(source => source.shown < 0)) return null;
  const pairs = editedSlots.map(slot => itemKey(slot) ? keys.indexOf(itemKey(slot)) : -1);
  if (pairs.some((at, index) => at >= 0 && pairs.indexOf(at) !== index)) return null;
  pairs.forEach((at, index) => {
    if (at < 0 && index < shownSlots.length && !pairs.includes(index)) pairs[index] = index;
  });
  const out: Entry[][] = members.map(() => []);
  let previous = 0;
  for (const [index, slot] of editedSlots.entries()) {
    const at = pairs[index] ?? -1;
    if (at < 0) { out[previous]?.push({ slot }); continue; }
    const contributors = all.filter(source => source.shown === at), shownSlot = shownSlots[at];
    const first = contributors[0];
    if (!first || !shownSlot) return null;
    previous = first.member;
    if (sameSlot(slot, shownSlot)) {
      for (const source of contributors) out[source.member]?.push({ source });
      continue;
    }
    const had = new Set(shownSlot.links.map(videoLinkKey)), kept = new Set(slot.links.map(videoLinkKey));
    const added = slot.links.filter(link => !had.has(videoLinkKey(link)));
    for (const source of contributors) {
      const links = source.slot.links.filter(link => kept.has(videoLinkKey(link)));
      if (source === first) out[source.member]?.push({ slot: { ref: slot.ref, name: slot.name, annotation: slot.annotation ?? null, links: links.concat(added) } });
      else if (links.length === source.slot.links.length) out[source.member]?.push({ source });
      else out[source.member]?.push({ slot: { ...source.slot, links } });
    }
  }
  const shownFiles = new Set(fileLinks(shown).map(videoLinkKey)), editedFiles = fileLinks(edited);
  const keptFiles = new Set(editedFiles.map(videoLinkKey)), addedFiles = editedFiles.filter(link => !shownFiles.has(videoLinkKey(link)));
  return members.map((gallery, member) => {
    const entries = out[member] ?? [], originals = sources[member] ?? [], ownFiles = fileLinks(gallery);
    const files = ownFiles.filter(link => keptFiles.has(videoLinkKey(link))).concat(member === 0 ? addedFiles : []);
    const untouched = entries.length === originals.length && entries.every((entry, index) => "source" in entry && entry.source === originals[index])
      && JSON.stringify(files.map(videoLinkKey)) === JSON.stringify(ownFiles.map(videoLinkKey));
    return untouched ? null : galleryOf(entries.map(entry => "source" in entry ? entry.source.slot : entry.slot), files);
  });
}

export function joinedGalleryOrderOnly(projected: GalleryBag, edited: GalleryBag): boolean {
  const left = plainSlots(projected).map(itemKey), right = plainSlots(edited).map(itemKey);
  return left.join("\n") !== right.join("\n") && [...left].sort().join("\n") === [...right].sort().join("\n");
}
