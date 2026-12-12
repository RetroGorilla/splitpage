import { normalizeImageRef } from "../../../../shared/blob-policy.ts";
import { projectSharedGalleryFields } from "../../../core/collab/projection/fields.ts";
import {
  addGalleryPicture, addGalleryVideo, annotateGallerySlot, moveGallerySlot, normalizePictureName,
  removeGalleryLink, removeGallerySlot, replaceGalleryPicture, rowSlots, setVideoThumbnail, videoLinkKey
} from "../../../core/document/gallery.ts";
import type { VideoLink } from "../../../core/document/gallery.ts";
import type { ImageRef } from "../../../core/document/ports.ts";
import { NATIVE_GALLERY_ITEM_FORMAT, nativeGalleryEncoder, nativeGalleryRank } from "./gallery-items.ts";
import { nativeGalleryView, pictureAnnotationKey } from "./gallery-view.ts";
import { galleryComponentId, ownedGalleryFields } from "./gallery-ownership.ts";
import { nativeLiveBeatRecord } from "./record-commands.ts";
import { copyArgument, copyRecordValue, RECORD_UNCHANGED, RECORD_WRITTEN, refuseRecord, transactRecord } from "./record-values.ts";
import type { NativeRecordOutcome } from "./record-values.ts";
import type { NativeScript } from "./script.ts";
import { deepFrozen, encodeNativeValue, mintNativeId, sameNativeValue } from "./values.ts";

type Picture = { readonly ref: ImageRef; readonly name: string };
export type NativeGalleryAction =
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
  const { fields, records } = ownedGalleryFields(script, beat);
  const versions = new Map([...new Set([record, ...records.values()])].map(source => [source, revision(source)]));
  return { beat, record, fields, records, versions };
}

type Display = NonNullable<ReturnType<typeof captureRecord>> & { tiles: Tiles };
interface Target {
  readonly display: Display;
  readonly at: number;
  readonly link?: number;
}

function current(script: NativeScript, display: Display): boolean {
  const now = captureRecord(script, display.beat);
  return now?.record === display.record && script.reader.rowMembers(display.beat).length === 1 &&
    [...display.versions].every(([record, version]) => now.versions.get(record) === version) && now.fields.size === display.fields.size &&
    [...display.fields].every(([key, value]) => now.fields.get(key) === value);
}

function galleryGap(script: NativeScript, tiles: Tiles, next: Map<string, unknown>, right?: string) {
  // why: folded neighbours can interleave. Attached pictures and links also reserve positions without moving.
  const runs = new Map<string, string[]>();
  for (const tile of tiles) {
    for (const child of [...tile.pictures, ...tile.links.flat()]) {
      if (!runs.has(child.rank)) runs.set(child.rank, []);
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

function plan(script: NativeScript, target: Target, action: NativeGalleryAction, indices: number[], destination?: Target) {
  const { display, at } = target, { tiles, fields, beat } = display;
  const row = fieldsOf(tiles), tile = tiles[at];
  const next = new Map(fields);
  const group = tile && tile.roots.filter(root => root.id.startsWith("v")).length > 1 ? mintNativeId(script.doc, "d") : true;
  const hide = (id: string) => next.set("g:d:" + id, id.startsWith("v") ? group : true);
  function remove() {
    if (!tile) return;
    for (const source of tile.pictures) hide(source.id);
    for (const source of tile.links.flat()) {
      if (!source.id.startsWith("f") || !tile.item.imageRef && !tile.item.links?.some(link => link.poster)) hide(source.id);
    }
  }
  if (action.kind === "add" || action.kind === "video") {
    if (at !== -1) return null;
    const encode = nativeGalleryEncoder(script.doc);
    let rank = galleryGap(script, tiles, next).before;
    function append(input: Record<string, unknown>, fill: boolean) {
      const entries = encode(input, rank);
      for (const [key, value] of entries) {
        if (next.has(key)) throw new Error("Gallery ID already in use");
        next.set(key, value);
      }
      if (fill) {
        const root = entries.find(([key]) => key.startsWith("g:v")) ?? entries[0];
        if (root) for (const source of tiles[0]?.links.flat() ?? []) {
          if (source.id.startsWith("l")) next.set("g:p:" + source.id, root[0].slice(2));
        }
      }
      rank = nativeGalleryRank(script.doc, rank, null);
    }
    if (action.kind === "add") {
      for (const { ref, name } of action.pictures) {
        if (!normalizeImageRef(ref) || typeof name !== "string") return null;
        const before = rowSlots(row), index = addGalleryPicture(row, ref, name);
        indices.push(index);
        if (index < 0) continue;
        if (!before[index]?.ref) append({ imageRef: ref, imageName: name }, !!before[index]);
      }
    } else {
      if (action.link.location || (action.thumbnail !== null && !normalizeImageRef(action.thumbnail))) return null;
      const index = addGalleryVideo(row, action.link, action.thumbnail);
      if (index < 0) return null;
      if (!tiles[index]?.item.links?.some(link => link.poster)) {
        append({ imageRef: action.thumbnail, imageLinks: [{ ...action.link, poster: true }] }, !!tiles[index]);
      }
    }
  } else if (!tile) return null;
  else if (action.kind === "unlink") {
    if (target.link === undefined) return null;
    const link = tile.item.links?.[target.link], sources = tile.links[target.link];
    if (!link || !sources || !removeGalleryLink(row, at, videoLinkKey(link))) return null;
    for (const source of sources) hide(source.id);
  } else if (target.link !== undefined) return null;
  else switch (action.kind) {
    case "remove":
      if (!removeGallerySlot(row, at)) return null;
      remove();
      break;
    case "move": {
      if (!destination || destination.display !== display || destination.at < 0 || destination.link !== undefined) return null;
      const to = destination.at;
      if (at === to) return fields;
      if (!moveGallerySlot(row, at, to)) return null;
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
      const name = action.kind === "replace" ? normalizePictureName(action.name) : "";
      if (action.kind === "thumbnail") {
        const poster = tile.item.links?.find(link => link.poster);
        if (!poster || !setVideoThumbnail(row, videoLinkKey(poster), action.ref)) return null;
      } else if (!replaceGalleryPicture(row, at, action.ref, name)) return null;
      if (rowSlots(row).length < tiles.length) {
        remove();
      } else if (tile.pictures.length) {
        const revision = mintNativeId(script.doc, "x");
        for (const picture of tile.pictures) next.set("g:v:" + picture.id, encodeNativeValue([revision, [action.ref, name]]));
      } else {
        const id = mintNativeId(script.doc, "p");
        tile.roots.forEach((root, i) => next.set("g:t:" + root.id, encodeNativeValue([id + "-" + i.toString(36), [action.ref, name]])));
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
  const proposed = nativeGalleryView(beat, next);
  return proposed && sameNativeValue(row, fieldsOf(proposed)) ? next : null;
}

export function openNativeGalleryCommands(script: NativeScript, undo: { readonly stopCapturing: () => void }) {
  const targets = new WeakMap<object, Target>();
  function token(target: Target) {
    const key = Object.freeze({});
    targets.set(key, target);
    return key;
  }
  function read(beat: string) {
    const record = captureRecord(script, beat);
    if (!record) return null;
    const tiles = nativeGalleryView(beat, record.fields);
    if (!tiles) return null;
    const display = { ...record, tiles };
    return deepFrozen({
      append: token({ display, at: -1 }),
      tiles: display.tiles.map(({ item, links }, at) => ({
        item, target: token({ display, at }),
        links: links.map((_, link) => token({ display, at, link }))
      }))
    });
  }
  function edit(key: object, action: NativeGalleryAction): NativeRecordOutcome & { readonly indices?: readonly number[] } {
    const indices: number[] = [];
    const result = transactRecord(script, () => copyArgument(() => ({
      target: targets.get(key),
      destination: action.kind === "move" ? targets.get(action.to) : undefined,
      action: copyRecordValue(action) as NativeGalleryAction
    })), input => {
      const { target } = input;
      if (!target || !current(script, target.display)) return refuseRecord("value");
      const next = copyArgument(() => plan(script, target, input.action, indices, input.destination))?.value;
      if (!next) return refuseRecord("value");
      const { fields, record, records } = target.display;
      const source = (key: string) => records.get(galleryComponentId(key, fields.get(key))) ?? record;
      if (next === fields) return RECORD_UNCHANGED;
      undo.stopCapturing();
      for (const key of fields.keys()) if (!next.has(key)) source(key).delete(key);
      for (const [key, value] of next) if (fields.get(key) !== value) source(key).set(key, value);
      return RECORD_WRITTEN;
    }, input => !["remove", "unlink", "clear"].includes(input?.action.kind ?? ""));
    if (result.kind === "written") undo.stopCapturing();
    return result.kind !== "refused" && indices.length ? { ...result, indices } : result;
  }
  return { read, edit };
}
