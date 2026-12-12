import type * as Y from "yjs";
import { foldGallerySources, galleryJoinRefusal } from "../../../core/document/gallery.ts";
import { NATIVE_GALLERY_ITEM_FORMAT, nativeGalleryRank } from "./gallery-items.ts";
import type { NativeGallerySource } from "./gallery-items.ts";
import { nativeGalleryView } from "./gallery-view.ts";
import { isValidNativeRank } from "./rank.ts";
import type { NativeScript } from "./script.ts";
import { decodeNativeValue, encodeNativeValue } from "./values.ts";

interface Component {
  readonly birth: string;
  readonly record: Y.Map<unknown>;
  readonly parent: string | null;
  readonly previous: string;
  readonly rank: string;
  readonly owner: string | null;
}

function tuple(value: unknown) {
  const decoded = decodeNativeValue(value)?.value;
  return Array.isArray(decoded) ? decoded as unknown[] : [];
}

export function galleryComponentId(key: string): string {
  return key.slice(key[3] === ":" ? 4 : 2).split(":")[0] ?? "";
}

export function nativeGalleryInventory(script: NativeScript) {
  const exits = new Map<string, Map<string, { owner: string; rank: string }>>();
  const removed = new Set<string>();
  for (const [beat, record] of script.roots.beats) {
    if (script.reader.rowMembers(beat).length) continue;
    const destinations = new Map<string, { owner: string; rank: string }>();
    for (const pair of tuple(record.get("g:exit"))) {
      if (!Array.isArray(pair)) continue;
      const [id, owner, rank] = pair as unknown[];
      if (typeof id !== "string") continue;
      if (owner === null) removed.add(id);
      else if (typeof owner === "string" && isValidNativeRank(rank)) {
        destinations.set(id, { owner, rank });
      }
    }
    exits.set(beat, destinations);
  }
  function resolve(id: string, current: string, previous: string, birth: string) {
    if (removed.has(id)) return null;
    const seen = new Set<string>();
    for (const start of [current, previous, birth]) {
      let target: { owner: string; rank?: string } | undefined = { owner: start };
      while (target && !seen.has(target.owner)) {
        seen.add(target.owner);
        if (!exits.has(target.owner) && script.roots.beats.has(target.owner)) return target;
        target = exits.get(target.owner)?.get(id);
      }
    }
    return null;
  }
  const items = new Map<string, Component>();
  for (const [birth, record] of script.roots.beats) {
    for (const [key, value] of record) {
      if (!/^g:[pvlf][^:]+$/.test(key) && !key.startsWith("g:t:")) continue;
      const thumbnail = key.startsWith("g:t:"), seed = tuple(value);
      const id = thumbnail ? seed[0] : key.slice(2);
      if (typeof id !== "string" || thumbnail && !record.has("g:" + key.slice(4))) continue;
      const parent = record.has("g:p:" + id) ? record.get("g:p:" + id) : thumbnail ? key.slice(4) : seed[1];
      const [current, previous, transferred] = tuple(record.get("g:o:" + id));
      const prior = typeof previous === "string" ? previous : birth;
      const target = resolve(id, typeof current === "string" ? current : birth, prior, birth);
      const owner = target?.owner ?? null;
      const original = thumbnail ? tuple(record.get("g:" + key.slice(4)))[0] : seed[0];
      // why: Undo of concurrent joins can spend a rank override while an older ownership transfer survives
      const fallback = target?.rank ?? (isValidNativeRank(transferred) ? transferred : original);
      const rank = String(record.get("g:r:" + id) ?? fallback);
      items.set(id, { birth, record, parent: typeof parent === "string" ? parent : null, previous: prior, owner, rank });
    }
  }
  for (const [id, item] of items) {
    const parent = item.parent && items.get(item.parent);
    if (parent && !removed.has(id) && item.owner !== parent.owner) items.set(id, { ...item, owner: parent.owner });
  }
  return items;
}

export function ownedGalleryFields(script: NativeScript, beat: string, items = nativeGalleryInventory(script)) {
  const members = new Set(script.reader.rowMembers(beat).map(member => member.id));
  const fields = new Map<string, unknown>(), records = new Map<string, Y.Map<unknown>>();
  for (const [id, item] of items) if (item.owner && members.has(item.owner)) {
    records.set(id, item.record);
    if (item.owner !== item.birth && !item.record.has("g:r:" + id)) fields.set("g:r:" + id, item.rank);
  }
  for (const [birth, record] of script.roots.beats) {
    for (const [key, value] of record) {
      if (!key.startsWith("g:") || key === "g:exit" || key.startsWith("g:o:")) continue;
      const id = galleryComponentId(key);
      if (records.get(id) === record || !items.has(id) && members.has(birth)) fields.set(key, value);
    }
  }
  return { fields, records };
}

function joinPlan(script: NativeScript, upper: string, lower: string) {
  const head = script.reader.rowMembers(upper)[0]?.id;
  if (!head) return "stored" as const;
  if (script.reader.rowMembers(lower)[0]?.id === head) return () => {};
  const items = nativeGalleryInventory(script);
  const view = (id: string) => nativeGalleryView(id, ownedGalleryFields(script, id, items).fields);
  const above = view(upper), below = view(lower);
  if (!above || !below) return "stored" as const;
  const folded = foldGallerySources<NativeGallerySource[]>([...above, ...below].map(tile => ({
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
    const links = tile.links.flat(2), poster = links.some(source => source.id.startsWith("v"));
    for (const source of [...tile.pictures.flat(), ...links]) {
      const { id } = source, item = items.get(id);
      if (!item?.owner) return "stored" as const;
      const { record, owner } = item;
      const parent = item.parent;
      // why: unlink hides a video but its picture and ordinary links still share that parent
      if (parent && record.has("g:d:" + parent)) {
        const anchor = items.get(parent);
        if (anchor && anchor.owner !== head && !carried.has(parent)) {
          carried.add(parent);
          writes.push(() => record.set("g:o:" + parent, encodeNativeValue([head, owner, anchor.rank])));
        }
      } else if (!poster && id.startsWith("p") && parent) writes.push(() => record.set("g:p:" + id, null));
      const current = item.rank;
      const rank: string = last === null || current > last ? current : nativeGalleryRank(script.doc, last, null);
      if (owner !== head) writes.push(() => record.set("g:o:" + id, encodeNativeValue([head, owner, rank])));
      if (rank !== current) writes.push(() => record.set("g:r:" + id, rank));
      last = rank;
    }
  }
  return () => { for (const write of writes) write(); };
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
  if (script.roots.meta.get("format") !== NATIVE_GALLERY_ITEM_FORMAT) throw new Error("Expected item galleries");
  return {
    ...script,
    galleryOwnership: {
      join: (upper, lower) => joinPlan(script, upper, lower),
      removal: beat => removalPlan(script, beat),
      occupied: beat => !!nativeGalleryView(beat, ownedGalleryFields(script, beat).fields)?.length
    }
  };
}
