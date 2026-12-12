import type * as Y from "yjs";
import { foldGallerySources, galleryJoinRefusal } from "../../../core/document/gallery.ts";
import { NATIVE_GALLERY_ITEM_FORMAT, nativeGalleryRank } from "./gallery-items.ts";
import type { NativeGallerySource } from "./gallery-items.ts";
import { galleryParent, nativeGalleryView } from "./gallery-view.ts";
import { isValidNativeRank } from "./rank.ts";
import type { NativeRoots } from "./roots.ts";
import type { NativeScript } from "./script.ts";
import { decodeNativeValue, encodeNativeValue } from "./values.ts";

interface Component {
  readonly inherited?: boolean;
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

export function galleryComponentId(key: string, stored: unknown): string {
  if (key.startsWith("g:t:")) {
    const [id] = tuple(stored);
    if (typeof id === "string") return id;
  }
  return key.slice(key[3] === ":" ? 4 : 2).split(":")[0] ?? "";
}

interface Destination { readonly owner: string; readonly rank: string }
interface StoredComponent extends Component { readonly override: string | null }

function resolveOwners(items: ReadonlyMap<string, StoredComponent>, live: ReadonlySet<string>,
  exits: ReadonlyMap<string, ReadonlyMap<string, Destination>>, removed: ReadonlySet<string>) {
  const resolved = new Map<string, Component>(), visiting = new Set<string>();
  function destination(id: string, owner: string | null, rank: string): Destination | undefined {
    const seen = new Set<string>();
    let target = owner ? { owner, rank } : undefined;
    while (target && !seen.has(target.owner)) {
      if (live.has(target.owner)) return target;
      seen.add(target.owner);
      target = exits.get(target.owner)?.get(id);
    }
    return undefined;
  }
  function resolve(id: string): Component | undefined {
    const known = resolved.get(id);
    if (known) return known;
    const stored = items.get(id);
    if (!stored || visiting.has(id)) return undefined;
    const { override, ...item } = stored;
    visiting.add(id);
    let target: Destination | undefined;
    let inherited = false;
    if (!removed.has(id)) {
      target = destination(id, item.owner, item.rank);
      if (!target && item.parent) {
        const parent = resolve(item.parent);
        if (parent?.owner) {
          target = { owner: parent.owner, rank: item.rank };
          inherited = item.previous !== parent.owner;
        }
      }
      target ??= destination(id, item.previous, item.rank) ?? destination(id, item.birth, item.rank);
    }
    visiting.delete(id);
    const result = { ...item, inherited, owner: target?.owner ?? null, rank: override ?? target?.rank ?? item.rank };
    resolved.set(id, result);
    return result;
  }
  for (const id of [...items.keys()].sort()) resolve(id);
  return resolved;
}

export function nativeGalleryInventory(script: NativeScript) {
  return inventory(script.roots.beats, beat => !!script.reader.rowMembers(beat).length);
}

function inventory(beats: NativeRoots["beats"], visible: (beat: string) => boolean) {
  const exits = new Map<string, Map<string, Destination>>(), live = new Set<string>();
  const removed = new Set<string>();
  for (const [beat, record] of beats) {
    if (visible(beat)) { live.add(beat); continue; }
    const destinations = new Map<string, Destination>();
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
  const items = new Map<string, StoredComponent>();
  const thumbnails: { birth: string; record: Y.Map<unknown>; key: string; value: unknown }[] = [];
  function register(birth: string, record: Y.Map<unknown>, id: string, parentId: unknown, original: unknown) {
    const parent = record.has("g:p:" + id) ? galleryParent(record.get("g:p:" + id)).id : parentId;
    const [current, previous, transferred] = tuple(record.get("g:o:" + id));
    const prior = typeof previous === "string" ? previous : birth;
    const owner = typeof current === "string" ? current : null;
    // why: Undo of concurrent joins can spend a rank override while an older ownership transfer survives
    const rank = isValidNativeRank(transferred) ? transferred : String(original);
    const override = record.get("g:r:" + id);
    items.set(id, { birth, record, parent: typeof parent === "string" ? parent : null, previous: prior, owner, rank,
      override: isValidNativeRank(override) ? override : null });
  }
  for (const [birth, record] of beats) {
    for (const [key, value] of record) {
      if (key.startsWith("g:t:")) thumbnails.push({ birth, record, key, value });
      else if (/^g:[pvlf][^:]+$/.test(key)) {
        const [rank, parent] = tuple(value);
        register(birth, record, key.slice(2), parent, rank);
      }
    }
  }
  for (const { birth, record, key, value } of thumbnails) {
    const parent = key.slice(4), video = items.get(parent), [id] = tuple(value);
    if (video && typeof id === "string") register(birth, record, id, parent, tuple(video.record.get("g:" + parent))[0]);
  }
  return resolveOwners(items, live, exits, removed);
}

export function ownedGalleryFields(script: NativeScript, beat: string, items = nativeGalleryInventory(script)) {
  const members = new Set(script.reader.rowMembers(beat).map(member => member.id));
  const target = (id: string) => members.has(id) ? beat : undefined;
  return groupFields(script.roots.beats, items, target).get(beat) ?? emptyFields();
}

function emptyFields() {
  return { fields: new Map<string, unknown>(), records: new Map<string, Y.Map<unknown>>() };
}

export function nativeGalleryGroups(beats: NativeRoots["beats"], heads: ReadonlyMap<string, string>) {
  const items = inventory(beats, beat => heads.has(beat));
  return groupFields(beats, items, beat => heads.get(beat));
}

function groupFields(beats: NativeRoots["beats"], items: ReadonlyMap<string, Component>, headOf: (id: string) => string | undefined) {
  const groups = new Map<string, ReturnType<typeof emptyFields>>();
  function group(beat: string) {
    const head = headOf(beat);
    if (head === undefined) return;
    let target = groups.get(head);
    if (!target) groups.set(head, target = emptyFields());
    return target;
  }
  for (const [id, item] of items) {
    const target = item.owner && group(item.owner);
    if (!target) continue;
    target.records.set(id, item.record);
    if (item.owner !== item.birth && !item.record.has("g:r:" + id)) target.fields.set("g:r:" + id, item.rank);
  }
  for (const [birth, record] of beats) {
    for (const [key, value] of record) {
      if (!key.startsWith("g:") || key === "g:exit" || key.startsWith("g:o:")) continue;
      const id = galleryComponentId(key, value), item = items.get(id);
      const target = item ? item.owner && group(item.owner) : group(birth);
      if (!target || (item && target.records.get(id) !== record)) continue;
      // why: a peer may remove the video beat before seeing the new thumbnail. Its surviving picture stands alone.
      if (item && key.startsWith("g:t:") && !target.records.has(key.slice(4))) {
        target.fields.set("g:" + id, encodeNativeValue([item.rank, null, tuple(value)[1]]));
      } else target.fields.set(key, value);
    }
  }
  return groups;
}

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

export function detachGalleryPicture(id: string, item: Component) {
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
