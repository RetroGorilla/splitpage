import { normalizeImageRef } from "../../../../shared/blob-policy.ts";
import { attachToGallery } from "../../../application/commands/clipboard.ts";
import type { AttachedCount, Attachment } from "../../../application/commands/clipboard.ts";
import { projectSharedGalleryFields } from "../../../core/collab/projection/fields.ts";
import {
  addGalleryFile, addGalleryPicture, addGalleryVideo, annotateGallerySlot, isOtherFileLink, moveGallerySlot,
  normalizePictureName, normalizeVideoLocation, removeGalleryLink, removeGallerySlot, replaceGalleryPicture,
  rowSlots, setVideoThumbnail, videoLinkKey, withoutVideoLocations
} from "../../../core/document/gallery.ts";
import type { VideoLink, VideoLocation } from "../../../core/document/gallery.ts";
import type { ImageRef } from "../../../core/document/ports.ts";
import { nativeGalleryDisplayNames, nativeGalleryName } from "./gallery.ts";
import { NATIVE_GALLERY_ITEM_FORMAT, nativeGalleryEncoder, nativeGalleryRank } from "./gallery-items.ts";
import { nativeGalleryView, pictureAnnotationKey } from "./gallery-view.ts";
import { detachGalleryPicture, galleryComponentId, nativeGalleryInventory, ownedGalleryFields } from "./gallery-ownership.ts";
import { nativeLiveBeatRecord } from "./live-beat.ts";
import { copyArgument, copyRecordValue, RECORD_UNCHANGED, RECORD_WRITTEN, refuseRecord, transactRecord } from "./record-values.ts";
import type { NativeRecordOutcome } from "./record-values.ts";
import type { NativeScript } from "./script.ts";
import { decodeNativeValue, deepFrozen, encodeNativeValue, mintNativeId, sameNativeValue } from "./values.ts";

type Picture = { readonly ref: ImageRef; readonly name: string };
export type NativeGalleryAction =
  | { readonly kind: "file"; readonly link: VideoLink }
  | { readonly kind: "batch"; readonly attachments: readonly Attachment[] }
  | { readonly kind: "location"; readonly location: VideoLocation }
  | { readonly kind: "add"; readonly pictures: readonly Picture[] }
  | { readonly kind: "video"; readonly link: VideoLink; readonly thumbnail: ImageRef | null }
  | { readonly kind: "thumbnail"; readonly ref: ImageRef }
  | ({ readonly kind: "replace" } & Picture)
  | { readonly kind: "annotate"; readonly flat: ImageRef; readonly marks: readonly unknown[] }
  | { readonly kind: "clear" | "remove" | "unlink" }
  | { readonly kind: "move"; readonly to: object };

type Tiles = NonNullable<ReturnType<typeof nativeGalleryView>>;
const revisions = new WeakMap<object, object>();

function fieldsOf(tiles: Tiles) {
  return projectSharedGalleryFields({ imageRef: null }, tiles.map(tile => ({ ...tile.item })));
}

function revision(record: NonNullable<ReturnType<typeof nativeLiveBeatRecord>>) {
  if (!revisions.has(record)) {
    revisions.set(record, {});
    record.observe(event => {
      for (const key of event.keysChanged) if (key.startsWith("g:") || key === "gallery") {
        revisions.set(event.target, {});
        break;
      }
    });
  }
  return revisions.get(record);
}

function captureRecord(script: NativeScript, beat: string) {
  if (script.closed() || script.roots.meta.get("format") !== NATIVE_GALLERY_ITEM_FORMAT ||
      script.reader.rowMembers(beat)[0]?.id !== beat) return null;
  const record = nativeLiveBeatRecord(script, beat);
  if (!record || record.has("gallery")) return null;
  const inventory = nativeGalleryInventory(script);
  const { fields, records } = ownedGalleryFields(script, beat, inventory);
  const components = new Map([...records.keys()].map(id => [id, inventory.get(id)]));
  const versions = new Map([...new Set([record, ...records.values()])].map(source => [source, revision(source)]));
  return { beat, record, fields, records, versions, components };
}

type Display = NonNullable<ReturnType<typeof captureRecord>> & { tiles: Tiles };
interface Effects {
  indices: number[];
  report?: AttachedCount;
  locations: Map<string, VideoLocation>;
}

function located(tile: Tiles[number], locations: ReadonlyMap<string, VideoLocation>) {
  if (!tile.item.links) return tile.item;
  const links = tile.item.links.map((link, i) => {
    for (const source of tile.links[i] ?? []) {
      const location = locations.get(source.id);
      if (location) return { ...link, location };
    }
    return link;
  });
  return { ...tile.item, links };
}
interface Target {
  readonly display: Pick<Display, "record" | "fields" | "versions" | "beat"> & { local: Map<string, VideoLocation | undefined> };
  readonly at: number;
  readonly link?: number;
}

function current(script: NativeScript, display: Target["display"]): Display | null {
  const now = captureRecord(script, display.beat);
  if (now?.record !== display.record || script.reader.rowMembers(display.beat).length !== 1 ||
      [...display.versions].some(([record, version]) => now.versions.get(record) !== version) || now.fields.size !== display.fields.size ||
      [...display.fields].some(([key, value]) => now.fields.get(key) !== value)) return null;
  // why: a remote exit can change how an identical row is owned without changing any of its fields
  const tiles = nativeGalleryView(now.beat, now.fields);
  return tiles && { ...now, tiles };
}

function galleryGap(script: NativeScript, tiles: Tiles, next: Map<string, unknown>, right?: string) {
  // why: folded neighbours can interleave. Attached pictures and links also reserve positions without moving.
  const runs = new Map<string, string[]>();
  for (const tile of tiles) {
    for (const child of [...tile.pictures, ...tile.links.flat()]) {
      const rank = String(next.get("g:r:" + child.id) ?? child.rank);
      if (!runs.has(rank)) runs.set(rank, []);
    }
    for (const { id, rank } of tile.roots) {
      const effective = String(next.get("g:r:" + id) ?? rank);
      const run = runs.get(effective) ?? [];
      run.push(id);
      runs.set(effective, run);
    }
  }
  const ranks = [...runs.keys()].sort();
  let before: string | null = null;
  let gap: { before: string | null; after: string } | undefined;
  for (const [i, rank] of ranks.entries()) {
    const run = runs.get(rank) ?? [];
    if (!run.length) before = rank;
    for (const [j, id] of run.entries()) {
      const current: string = j === 0 ? rank : nativeGalleryRank(script.doc, before, ranks[i + 1] ?? null);
      if (j > 0) next.set("g:r:" + id, current);
      if (id === right) gap = { before, after: current };
      before = current;
    }
  }
  return gap ?? { before, after: null };
}

function named<T extends { readonly name?: string | undefined }>(value: T): T {
  return typeof value.name === "string" ? { ...value, name: nativeGalleryName(value.name) } : value;
}

function keepLinks(script: NativeScript, tile: Tiles[number], root: string, next: Map<string, unknown>, moving = false) {
  const ordinary = tile.links.flat().filter(source => source.id.startsWith("l"));
  if (ordinary.every(source => source.anchor && (moving || source.anchor.startsWith("p")))) return;
  // why: rebinding only the loose links can reverse their order relative to the links already on the tile
  const poster = moving ? tile.links.flat().find(source => source.id === root) : undefined;
  let last: string | null = null;
  let right = poster?.rank ?? null;
  for (const source of tile.links.flat()) {
    if (poster === source) { last = source.rank; right = null; }
    if (!source.id.startsWith("l")) continue;
    last = nativeGalleryRank(script.doc, last, right);
    next.set("g:p:" + source.id, encodeNativeValue([root, last]));
  }
}

function pinExtra(display: Display, tile: Tiles[number], parents: Set<string>, next: Map<string, unknown>, detach: boolean) {
  if (tile.item.links?.some(link => link.poster)) return;
  for (const picture of tile.pictures) {
    const parent = display.components.get(picture.id)?.parent;
    if (!parent || !parents.has(parent)) continue;
    if (detach) next.set("g:p:" + picture.id, null);
    if (!next.has("g:r:" + picture.id)) next.set("g:r:" + picture.id, picture.rank);
  }
}

function preserveExtras(display: Display, video: Tiles[number], sha: string | undefined, next: Map<string, unknown>) {
  const parents = new Set(video.roots.map(source => source.id));
  for (const tile of display.tiles) {
    if (!sha || tile.item.imageRef?.sha256 === sha) pinExtra(display, tile, parents, next, !!sha);
  }
}

function fillVideo(script: NativeScript, display: Display, next: Map<string, unknown>, roots: Tiles[number]["roots"],
  allocate: () => string, ref: unknown, name: string) {
  let rank: string | null = null;
  for (const root of roots) {
    const id = allocate(), key = "g:t:" + root.id;
    if (display.records.get(root.id)?.has(key)) {
      // why: a previous fill may now be an independent picture, even on another beat
      rank = nativeGalleryRank(script.doc, rank ?? galleryGap(script, display.tiles, next).before, null);
      next.set("g:" + id, encodeNativeValue([rank, root.id, [ref, name]]));
    } else next.set(key, encodeNativeValue([id, [ref, name]]));
  }
}

function mediaPlan(script: NativeScript, display: Display, action: Extract<NativeGalleryAction, { kind: "batch" | "file" }>,
  effects: Effects, locations: ReadonlyMap<string, VideoLocation>, next: Map<string, unknown>,
  append: (input: Record<string, unknown>, fill: boolean, parent?: string) => void, encode: ReturnType<typeof nativeGalleryEncoder>, desired?: Record<string, unknown>) {
  const { tiles, beat, fields } = display;
  const row = projectSharedGalleryFields({ imageRef: null }, tiles.map(tile => ({ ...located(tile, locations) })));
  const previous = new Map(rowSlots(row).flatMap(slot => slot.links.map(link => [videoLinkKey(link), link.location] as const)));
  if (desired) {
    for (const key of Object.keys(row)) delete row[key];
    Object.assign(row, desired);
  } else if (action.kind === "file") {
    const link = named(action.link);
    if (!isOtherFileLink(link) || addGalleryFile(row, link) < 0) return null;
  } else {
    for (const item of action.attachments) {
      if (item.kind === "image") {
        if (!normalizeImageRef(item.ref)) return null;
      } else if (item.kind === "videoFile" && item.poster && !normalizeImageRef(item.poster)) return null;
    }
    effects.report = attachToGallery(row, action.attachments.map(item => item.kind === "video" ? item : named(item)));
  }
  const updates = new Map<string, VideoLocation>();
  const slots = rowSlots(row);
  for (const slot of slots) for (const link of slot.links) {
    const key = videoLinkKey(link);
    if (link.location && !sameNativeValue(previous.get(key), link.location)) updates.set(key, link.location);
  }
  withoutVideoLocations([row]);
  const revision = mintNativeId(script.doc, "x");
  for (const [i, slot] of slots.entries()) {
    const tile = tiles[i], poster = slot.links.find(link => link.poster);
    const prior = tile?.item.links?.find(link => link.poster);
    // why: paste can truncate the extension. Such a file counts as an ordinary link on the head.
    const added = slot.links.filter(link => !link.poster && !previous.has(videoLinkKey(link)));
    const ordinary = added.filter(link => !isOtherFileLink(link));
    for (const link of added) if (isOtherFileLink(link)) append({ imageLinks: [link] }, false);
    if (!tile || (!tile.item.imageRef && !prior && (poster || slot.ref))) {
      const links = slot.links.filter(link => link.poster || ordinary.includes(link));
      append({ imageRef: slot.ref, imageName: slot.name, imageLinks: links }, !!tile);
      continue;
    } else if (poster && prior) {
      if (poster.duration !== prior.duration) {
        for (const { id } of tile.roots) next.set("g:u:" + id, poster.duration);
      }
      if (slot.ref && !sameNativeValue(slot.ref, tile.item.imageRef)) {
        preserveExtras(display, tile, slot.ref.sha256, next);
        for (const picture of tile.pictures) {
          const original = slot.annotation?.imageRef ?? slot.ref;
          next.set("g:v:" + picture.id, encodeNativeValue([revision, [original, slot.name]]));
          if (slot.annotation) next.set(pictureAnnotationKey(next, picture.id), encodeNativeValue([slot.ref, slot.annotation.marks]));
        }
        if (!tile.pictures.length) fillVideo(script, display, next, tile.roots, () => {
          const id = encode({ imageRef: slot.ref })[0]?.[0].slice(2);
          if (!id) throw new Error("Missing gallery picture");
          return id;
        }, slot.ref, slot.name);
      }
    }
    for (const link of ordinary) {
      append({ imageLinks: [link] }, false, prior || tile.item.imageRef ? tile.id : undefined);
    }
  }
  const proposed = nativeGalleryView(beat, next);
  if (!proposed || !sameNativeValue(row, fieldsOf(proposed))) return null;
  for (const tile of proposed) for (const [i, link] of (tile.item.links ?? []).entries()) {
    const location = updates.get(videoLinkKey(link));
    if (location) for (const { id } of tile.links[i] ?? []) {
      if (!sameNativeValue(locations.get(id), location)) effects.locations.set(id, location);
    }
  }
  return sameNativeValue(row, fieldsOf(tiles)) ? fields : next;
}

function plan(script: NativeScript, display: Display, target: Target, action: NativeGalleryAction, effects: Effects,
  locations: ReadonlyMap<string, VideoLocation>, destination?: Target, desired?: Record<string, unknown>) {
  const { at } = target, { tiles, fields, beat } = display;
  const row = fieldsOf(tiles), tile = tiles[at];
  const next = new Map(fields);
  const group = tile && tile.roots.filter(root => root.id.startsWith("v")).length > 1 ? mintNativeId(script.doc, "d") : true;
  const hide = (id: string) => next.set("g:d:" + id, id.startsWith("v") ? group : true);
  function remove() {
    if (!tile) return;
    if (tile.item.links?.some(link => link.poster)) preserveExtras(display, tile, undefined, next);
    for (const source of tile.pictures) hide(source.id);
    for (const source of tile.links.flat()) {
      if (!source.id.startsWith("f") || !tile.item.imageRef && !tile.item.links?.some(link => link.poster)) hide(source.id);
    }
  }
  if (action.kind === "location") {
    const location = normalizeVideoLocation(action.location);
    if (!tile || target.link === undefined || !location) return null;
    const link = tile.item.links?.[target.link];
    if (!link || link.href) return null;
    for (const { id } of tile.links[target.link] ?? []) {
      if (!sameNativeValue(locations.get(id), location)) effects.locations.set(id, location);
    }
    return fields;
  }
  if (action.kind === "add" || action.kind === "video" || action.kind === "batch" || action.kind === "file") {
    if (at !== -1) return null;
    const encode = nativeGalleryEncoder(script.doc);
    let rank = galleryGap(script, tiles, next).before;
    function append(input: Record<string, unknown>, fill: boolean, parent?: string) {
      const entries = encode(input, rank);
      for (const [key, value] of entries) {
        if (next.has(key)) throw new Error("Gallery ID already in use");
        next.set(key, value);
        if (parent && key.startsWith("g:l")) next.set("g:p:" + key.slice(2), parent);
      }
      if (fill) {
        const root = entries.find(([key]) => key.startsWith("g:v")) ?? entries[0];
        if (root && tiles[1]) {
          const gap = galleryGap(script, tiles, next, tiles[1].id);
          next.set("g:r:" + root[0].slice(2), nativeGalleryRank(script.doc, gap.before, gap.after));
        }
        if (root) for (const source of tiles[0]?.links.flat() ?? []) {
          if (source.id.startsWith("l")) next.set("g:p:" + source.id, root[0].slice(2));
        }
      }
      const last = decodeNativeValue(entries.at(-1)?.[1])?.value;
      if (Array.isArray(last)) rank = String(last[0]);
    }
    if (action.kind === "add") {
      for (const { ref, name } of action.pictures) {
        if (!normalizeImageRef(ref) || typeof name !== "string") return null;
        const before = rowSlots(row), index = addGalleryPicture(row, ref, nativeGalleryName(name));
        effects.indices.push(index);
        if (index < 0) continue;
        if (!before[index]?.ref) append({ imageRef: ref, imageName: name }, !!before[index]);
      }
    } else if (action.kind === "video") {
      if (action.link.location || (action.thumbnail !== null && !normalizeImageRef(action.thumbnail))) return null;
      const index = addGalleryVideo(row, named(action.link), action.thumbnail);
      if (index < 0) return null;
      if (!tiles[index]?.item.links?.some(link => link.poster)) {
        append({ imageRef: action.thumbnail, imageLinks: [{ ...action.link, poster: true }] }, !!tiles[index]);
      }
    } else {
      return mediaPlan(script, display, action, effects, locations, next, append, encode, desired);
    }
  } else if (!tile) return null;
  else if (action.kind === "unlink") {
    if (target.link === undefined) return null;
    const link = tile.item.links?.[target.link], sources = tile.links[target.link];
    if (!link || !sources || !removeGalleryLink(row, at, videoLinkKey(link))) return null;
    if (link.poster && tile.pictures[0]) {
      // why: the earlier plain tile's name and marks can come from contributors beyond the video in storage
      const mergesBack = tiles.slice(0, at).some(other => other.item.imageRef?.sha256 === tile.item.imageRef?.sha256 &&
        !other.item.links?.some(candidate => candidate.poster));
      const gap = galleryGap(script, tiles, next, mergesBack ? undefined : tile.id);
      let before = gap.before;
      for (const picture of tile.pictures) {
        if (!mergesBack && tile.roots.length === 1 && !next.has("g:r:" + picture.id)) continue;
        before = nativeGalleryRank(script.doc, before, gap.after);
        next.set("g:r:" + picture.id, before);
      }
      if (tile.roots.length > 1) keepLinks(script, tile, tile.pictures[0].id, next);
    } else galleryGap(script, tiles, next);
    for (const source of sources) hide(source.id);
  } else if (target.link !== undefined) return null;
  else switch (action.kind) {
    case "remove":
      if (!removeGallerySlot(row, at)) return null;
      remove();
      break;
    case "move": {
      if (!destination || destination.display !== target.display || destination.at < 0 || destination.link !== undefined) return null;
      const to = destination.at;
      if (at === to) return fields;
      if (!moveGallerySlot(row, at, to)) return null;
      const cover = tiles[0];
      if (cover && (cover.item.imageRef || cover.item.links?.some(link => link.poster)) &&
          (at === 0 || to === 0)) keepLinks(script, cover, cover.id, next, true);
      const rest = tiles.filter(other => other !== tile);
      const gap = galleryGap(script, tiles, next, rest[to]?.id);
      let before = gap.before;
      for (const root of tile.roots) {
        before = nativeGalleryRank(script.doc, before, gap.after);
        next.set("g:r:" + root.id, before);
      }
      break;
    }
    case "replace":
    case "thumbnail": {
      if (!normalizeImageRef(action.ref)) return null;
      const name = action.kind === "replace" ? normalizePictureName(nativeGalleryName(action.name)) : "";
      if (action.kind === "thumbnail") {
        const poster = tile.item.links?.find(link => link.poster);
        if (!poster || !setVideoThumbnail(row, videoLinkKey(poster), action.ref)) return null;
      } else if (!replaceGalleryPicture(row, at, action.ref, name)) return null;
      if (rowSlots(row).length < tiles.length) {
        remove();
      } else if (tile.pictures.length) {
        if (tile.item.links?.some(link => link.poster)) preserveExtras(display, tile, action.ref.sha256, next);
        const revision = mintNativeId(script.doc, "x");
        for (const picture of tile.pictures) next.set("g:v:" + picture.id, encodeNativeValue([revision, [action.ref, name]]));
      } else if (!tile.item.links?.some(link => link.poster)) {
        const gap = galleryGap(script, tiles, next, tile.id);
        const entry = nativeGalleryEncoder(script.doc)({ imageRef: action.ref, imageName: name })[0];
        if (!entry) return null;
        const id = entry[0].slice(2);
        next.set(entry[0], entry[1]);
        next.set("g:r:" + id, nativeGalleryRank(script.doc, gap.before, gap.after));
        for (const source of tile.links.flat()) if (source.id.startsWith("l")) next.set("g:p:" + source.id, id);
      } else {
        const id = mintNativeId(script.doc, "p");
        let ordinal = 0;
        fillVideo(script, display, next, tile.roots, () => id + "-" + (ordinal++).toString(36), action.ref, name);
      }
      break;
    }
    case "annotate":
    case "clear": {
      const original = tile.item.annotation?.imageRef ?? tile.item.imageRef;
      const flat = action.kind === "annotate" ? action.flat : null, marks = action.kind === "annotate" ? action.marks : [];
      if (!original || !annotateGallerySlot(row, at, flat, original, marks)) return null;
      const annotation = rowSlots(row)[at]?.annotation;
      const revision = mintNativeId(script.doc, "x");
      for (const picture of tile.pictures) {
        // why: equal flattened pictures can hide different originals. Clear must restore only the displayed original.
        if (!sameNativeValue(picture.original, original)) {
          next.set("g:v:" + picture.id, encodeNativeValue([revision, [original, tile.item.name ?? ""]]));
        }
        const key = pictureAnnotationKey(next, picture.id);
        if (!annotation) next.delete(key);
        else next.set(key, encodeNativeValue([flat, annotation.marks]));
      }
      break;
    }
    default: return null;
  }
  if (sameNativeValue(row, fieldsOf(tiles))) return fields;
  if (tile && ["replace", "annotate", "clear", "move"].includes(action.kind)) {
    // why: an edited extra must stay independent even when its pixels match its sibling thumbnail again
    const videos = new Set(tiles.flatMap(other => other.roots.map(root => root.id).filter(id => id.startsWith("v"))));
    pinExtra(display, tile, videos, next, true);
  }
  if (action.kind !== "move" && action.kind !== "unlink" && action.kind !== "add" && action.kind !== "video") {
    galleryGap(script, tiles, next);
  }
  const proposed = nativeGalleryView(beat, next);
  return proposed && sameNativeValue(row, fieldsOf(proposed)) ? next : null;
}

function writePlan(display: Display, next: Map<string, unknown>) {
  const { fields, record, records } = display;
  const source = (key: string) => records.get(galleryComponentId(key, fields.get(key))) ?? record;
  for (const key of fields.keys()) if (!next.has(key)) source(key).delete(key);
  for (const [key, value] of next) if (fields.get(key) !== value) {
    const picture = key.startsWith("g:p:") && value === null && display.components.get(key.slice(4));
    if (picture) detachGalleryPicture(key.slice(4), picture);
    else source(key).set(key, value);
  }
  return RECORD_WRITTEN;
}

export function writeNativeGalleryEdit(script: NativeScript, beat: string, value: Record<string, unknown>): NativeRecordOutcome {
  const record = captureRecord(script, beat);
  if (!record || script.reader.rowMembers(beat).length !== 1) return refuseRecord("value");
  const tiles = nativeGalleryView(beat, record.fields);
  if (!tiles) return refuseRecord("stored");
  const display = { ...record, tiles }, desired = nativeGalleryDisplayNames(value);
  const before = fieldsOf(tiles);
  if (sameNativeValue(before, desired)) return RECORD_UNCHANGED;
  const prior = rowSlots(before), after = rowSlots(desired);
  const seen = { ...record, local: new Map<string, VideoLocation>() };
  const effects: Effects = { indices: [], locations: new Map() };
  function attempt(at: number, action: NativeGalleryAction, link?: number, to?: number) {
    const target = { display: seen, at, ...(link !== undefined && { link }) };
    const destination = to === undefined ? undefined : { display: seen, at: to };
    const next = copyArgument(() => plan(script, display, target, action, effects, seen.local, destination,
      action.kind === "batch" ? desired : undefined))?.value;
    if (!next) return;
    const result = nativeGalleryView(beat, next);
    if (result && sameNativeValue(fieldsOf(result), desired)) return writePlan(display, next);
    return;
  }
  // why: the editor supplies the result of one gallery edit. Only commit an item operation that reproduces it exactly.
  const changed = prior.flatMap((slot, i) => sameNativeValue(slot, after[i]) ? [] : [i]);
  for (const at of changed) {
    const slot = prior[at], wanted = after[at];
    if (!slot) continue;
    for (const [index, link] of slot.links.entries()) {
      if (wanted?.links.some(other => videoLinkKey(other) === videoLinkKey(link))) continue;
      const unlinked = attempt(at, { kind: "unlink" }, index);
      if (unlinked) return unlinked;
    }
    if (after.length < prior.length) {
      const removed = attempt(at, { kind: "remove" });
      if (removed) return removed;
    }
    if (!wanted?.ref || changed.length !== 1) continue;
    const applied = wanted.annotation
      ? attempt(at, { kind: "annotate", flat: wanted.ref, marks: wanted.annotation.marks })
      : slot.annotation && attempt(at, { kind: "clear" });
    if (applied) return applied;
    const replaced = attempt(at, { kind: "replace", ref: wanted.ref, name: wanted.name });
    if (replaced) return replaced;
  }
  const start = changed[0], end = changed.at(-1);
  if (start !== undefined && end !== undefined && start !== end && prior.length === after.length) {
    const moved = attempt(start, { kind: "move", to: {} }, undefined, end) ?? attempt(end, { kind: "move", to: {} }, undefined, start);
    if (moved) return moved;
  }
  return attempt(-1, { kind: "batch", attachments: [] }) ?? refuseRecord("value");
}

export function openNativeGalleryCommands(script: NativeScript, undo: { readonly stopCapturing: () => void }) {
  const targets = new WeakMap<object, Target>();
  const locations = new Map<string, VideoLocation>();
  function token(target: Target) {
    const key = Object.freeze({});
    targets.set(key, target);
    return key;
  }
  function read(beat: string) {
    const record = captureRecord(script, beat);
    if (!record) return null;
    const status: { diagnostic?: "malformed-gallery" } = {};
    const tiles = nativeGalleryView(beat, record.fields, () => { status.diagnostic = "malformed-gallery"; });
    if (!tiles) return null;
    const local = new Map(tiles.flatMap(tile => tile.links.flat().map(({ id }) => [id, locations.get(id)] as const)));
    const display = { beat, record: record.record, fields: record.fields, versions: record.versions, local };
    return deepFrozen({
      ...status,
      append: token({ display, at: -1 }),
      tiles: tiles.map((tile, at) => ({
        item: located(tile, locations), target: token({ display, at }),
        links: tile.links.map((_, link) => token({ display, at, link }))
      }))
    });
  }
  function edit(key: object, action: NativeGalleryAction): NativeRecordOutcome & {
    readonly indices?: readonly number[]; readonly report?: AttachedCount; readonly local?: true
  } {
    const effects: Effects = { indices: [], locations: new Map() };
    const result = transactRecord(script, () => copyArgument(() => ({
      target: targets.get(key),
      destination: action.kind === "move" ? targets.get(action.to) : undefined,
      action: copyRecordValue(action) as NativeGalleryAction
    })), input => {
      const { target } = input;
      const display = target && current(script, target.display);
      if (!target || !display ||
          [...target.display.local].some(([id, value]) => locations.get(id) !== value)) return refuseRecord("value");
      const next = copyArgument(() => plan(script, display, target, input.action, effects, locations, input.destination))?.value;
      if (!next) return refuseRecord("value");
      for (const [id, location] of effects.locations) locations.set(id, location);
      if (next === display.fields) return RECORD_UNCHANGED;
      undo.stopCapturing();
      return writePlan(display, next);
    }, input => !["remove", "unlink", "clear", "location"].includes(input?.action.kind ?? ""));
    if (result.kind === "written") undo.stopCapturing();
    if (result.kind === "refused") return result;
    return { ...result, ...(effects.indices.length && { indices: effects.indices }),
      ...(effects.report && { report: effects.report }),
      ...(result.kind === "unchanged" && effects.locations.size && { local: true as const }) };
  }
  return { read, edit };
}
