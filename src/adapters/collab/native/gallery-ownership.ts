import { foldGallerySources, galleryJoinRefusal } from "../../../core/document/gallery.ts";
import { NATIVE_GALLERY_ITEM_FORMAT, nativeGalleryRank } from "./gallery-items.ts";
import type { NativeGallerySource } from "./gallery-items.ts";
import { nativeGalleryView } from "./gallery-view.ts";
import { nativeGalleryInventory, ownedGalleryFields } from "./gallery-inventory.ts";
import type { NativeGalleryComponent } from "./gallery-inventory.ts";
import type { NativeScript } from "./script.ts";
import { encodeNativeValue } from "./values.ts";

function joinPlan(script: NativeScript, upper: string, lower: string) {
  const head = script.reader.rowMembers(upper)[0]?.id;
  if (!head) return "stored" as const;
  if (script.reader.rowMembers(lower)[0]?.id === head) return () => {};
  const items = nativeGalleryInventory(script);
  const view = (id: string) => nativeGalleryView(id, ownedGalleryFields(script, id, items).fields);
  const above = view(upper), below = view(lower);
  if (!above || !below) return "stored" as const;
  const inputs = [...above, ...below];
  const loose = new Set(inputs.filter(tile => !tile.item.imageRef && !tile.item.links?.some(link => link.poster))
    .flatMap(tile => tile.links.flat().map(source => source.id)));
  const folded = foldGallerySources<NativeGallerySource[]>(inputs.map(tile => ({
    item: tile.item, ...(tile.pictures.length && { picture: tile.pictures }), links: tile.links
  })));
  const refusal = galleryJoinRefusal(folded.map(({ item }) => ({
    ref: item.imageRef ?? null, links: item.links ?? [], name: item.name ?? ""
  })));
  if (refusal) return refusal;
  const writes: (() => void)[] = [];
  const carried = new Set<string>();
  let last: string | null = null;
  for (const tile of folded) {
    const pictures = tile.pictures.flat(), links = tile.links.flat(2);
    const poster = links.find(source => source.id.startsWith("v")), root = poster ?? pictures[0];
    let lastLink = links.map(source => source.rank).sort().at(-1) ?? null;
    for (const source of [...pictures, ...links]) {
      const { id } = source, item = items.get(id);
      if (!item?.owner) return "stored" as const;
      const { record, owner } = item;
      const parent = item.parent;
      // why: unlink hides a video but its picture and ordinary links still share that parent
      const anchor = parent ? items.get(parent) : undefined;
      if (parent && anchor?.owner && anchor.record.has("g:d:" + parent)) {
        if (anchor.owner !== head && !carried.has(parent)) {
          carried.add(parent);
          writes.push(() => anchor.record.set("g:o:" + parent, encodeNativeValue([head, anchor.owner, anchor.rank])));
        }
      } else if (!poster && id.startsWith("p") && parent) writes.push(() => detachGalleryPicture(id, item));
      if (root && id.startsWith("l") && loose.has(id)) {
        // why: an appended link follows the existing links even after the tile moves to a different rank
        lastLink = nativeGalleryRank(script.doc, lastLink, null);
        const attachment = encodeNativeValue([root.id, lastLink]);
        writes.push(() => record.set("g:p:" + id, attachment));
      }
      const current = item.rank;
      const rank: string = last === null || current > last ? current : nativeGalleryRank(script.doc, last, null);
      if (owner !== head) writes.push(() => record.set("g:o:" + id, encodeNativeValue([head, owner, rank])));
      if (rank !== current) writes.push(() => record.set("g:r:" + id, rank));
      last = rank;
    }
  }
  return () => { for (const write of writes) write(); };
}

export function detachGalleryPicture(id: string, item: NativeGalleryComponent) {
  // why: the parent can be the only route to the visible beat for a thumbnail born elsewhere
  if (item.inherited) item.record.set("g:o:" + id, encodeNativeValue([item.owner, item.previous, item.rank]));
  item.record.set("g:p:" + id, null);
}

function removalPlan(script: NativeScript, beat: string) {
  const exits: ([string, null] | [string, string, string])[] = [];
  for (const [id, item] of nativeGalleryInventory(script)) {
    if (item.owner === beat) exits.push([id, null]);
    else if (item.owner && (item.birth === beat || item.previous === beat)) exits.push([id, item.owner, item.rank]);
  }
  return () => {
    if (exits.length) script.roots.beats.get(beat)?.set("g:exit", encodeNativeValue(exits));
  };
}

export function withNativeGalleryOwnership(script: NativeScript): NativeScript {
  return {
    ...script,
    get galleryOwnership() {
      if (script.roots.meta.get("format") !== NATIVE_GALLERY_ITEM_FORMAT) return undefined;
      return {
        join: (upper: string, lower: string) => joinPlan(script, upper, lower),
        removal: (beat: string) => removalPlan(script, beat),
        occupied: (beat: string) => !!nativeGalleryView(beat, ownedGalleryFields(script, beat).fields)?.length
      };
    }
  };
}
