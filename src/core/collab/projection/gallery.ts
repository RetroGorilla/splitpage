import { MAX_MORE, foldGalleryItems, readAnnotation } from "../../document/gallery.ts";
import type { GalleryItem } from "../../document/gallery.ts";
import { projectSharedGalleryFields, projectSharedGallerySlots } from "./fields.ts";

type GalleryBag = Readonly<Record<string, unknown>>;
export interface SharedProjectionGalleryOverflow {
  readonly itemId: string;
  readonly beat: string;
  readonly slot: GalleryBag;
}
function compareGallery(a: { readonly key: string; readonly fields: GalleryBag }, b: { readonly key: string; readonly fields: GalleryBag }): number {
  const first = typeof a.fields.rank === "string" ? a.fields.rank : "", second = typeof b.fields.rank === "string" ? b.fields.rank : "";
  return first < second ? -1 : first > second ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}
export function projectSharedGroupGallery(root: GalleryBag, members: readonly GalleryBag[],
  records: readonly { readonly key: string; readonly fields: GalleryBag }[]) {
  const byBeat = new Map<unknown, (typeof records)[number][]>();
  for (const record of records) {
    const group = byBeat.get(record.fields.beat);
    if (group) group.push(record);
    else byBeat.set(record.fields.beat, [record]);
  }
  const ordered: (typeof records)[number][] = [];
  const slots: GalleryItem[] = [];
  let changed = false;
  for (const member of members) {
    const group = (byBeat.get(member.id) ?? []).sort(compareGallery);
    projectSharedGallerySlots(group).forEach((slot, i) => {
      if (!slot.imageRef && Object.keys(slot).every(key => key === "imageRef")) { changed = true; return; }
      if (Object.hasOwn(slot, "annotation") && !readAnnotation(slot.annotation)) { delete slot.annotation; changed = true; }
      ordered.push(group[i] as (typeof records)[number]);
      slots.push(slot);
    });
  }
  const merged = foldGalleryItems(slots);
  const folded: SharedProjectionGalleryOverflow[] = merged.map(({ from, item }) => {
    const entry = ordered[from] as (typeof ordered)[number];
    return { itemId: entry.key, beat: String(entry.fields.beat), slot: item as GalleryBag };
  });
  const overflow = folded.slice(MAX_MORE + 1);
  if (members.length === 1 && !changed && !overflow.length && merged.length === slots.length &&
    merged.every(({ from, item }, i) => from === i && JSON.stringify(item) === JSON.stringify(slots[i]))) return { row: { ...root }, overflow };
  const row = { ...root };
  delete row.imageRef; delete row.imageName; delete row.imageAnnotation; delete row.imageLinks; delete row.moreImages;
  if (Object.hasOwn(root, "imageRef")) row.imageRef = null;
  return { row: projectSharedGalleryFields(row, folded.slice(0, MAX_MORE + 1).map(entry => entry.slot)), overflow };
}
