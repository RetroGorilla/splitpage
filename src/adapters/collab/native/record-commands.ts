import type * as Y from "yjs";
import type { StoredImageRef } from "../../../core/document/text-policy.ts";
import { normalizeImageRef } from "../../../../shared/blob-policy.ts";
import { addGalleryPicture, addGalleryVideo, normalizeVideoLink, MAX_LINKS, MAX_MORE, galleryAtAddLimit, galleryLinkCount, rowSlots, setRowSlots } from "../../../core/document/gallery.ts";
import { normalizeBeatLength, rowStatusId } from "../../../core/document/timing.ts";
import { encodeNativeGallery, normalizeNativeGallery, readNativeGallery } from "./gallery.ts";
import { nativeLiveBeatRecord } from "./live-beat.ts";
import { writeNativeGalleryEdit } from "./gallery-commands.ts";
import { usesNativeGalleryItems } from "./gallery-items.ts";
import {
  copyArgument, copyRecordValue, nativeRecordId, RECORD_UNCHANGED, RECORD_WRITTEN,
  refuseRecord, transactRecord, writeRecordFields
} from "./record-values.ts";
import type { NativeRecordOutcome } from "./record-values.ts";
import type { NativeScript } from "./script.ts";
import {
  NATIVE_GALLERY_FIELDS, NATIVE_GALLERY_KEY, decodeNativeValue, isNativeBeatField, isReservedBeatField, nativeGalleryOf, nativeFieldKey, nativeWellFormed,
  plainRecordArgument, recordBag, sameNativeValue
} from "./values.ts";

export type NativeFieldTarget = {
  readonly kind: "beat" | "heading";
  readonly id: string;
  readonly field: string;
} | {
  readonly kind: "editor-beat";
  readonly id: string;
  readonly field: "status" | "lengthSeconds" | "beatArchived";
} | { readonly kind: "gallery"; readonly id: string };

function beatValue(field: string, value: unknown): boolean {
  switch (field) {
    case "status": return rowStatusId(value) !== null;
    case "lengthSeconds": return normalizeBeatLength(value) === value;
    case "beatArchived":
    case "paragraphStart": return value === true;
    default: return true;
  }
}

export function growsPastGalleryLimit(before: unknown, after: unknown): boolean {
  const previous = rowSlots(before), next = rowSlots(after);
  const extraLinks = (slots: ReturnType<typeof rowSlots>) =>
    slots.reduce((extra, slot) => extra + Math.max(0, galleryLinkCount(slot) - MAX_LINKS), 0);
  if (next.length > Math.max(MAX_MORE + 1, previous.length) || extraLinks(next) > extraLinks(previous)) return true;
  if (!galleryAtAddLimit(previous)) return false;
  const pictures = (slots: ReturnType<typeof rowSlots>) => slots.filter(slot => slot.ref).length;
  const links = (slots: ReturnType<typeof rowSlots>) => slots.reduce((total, slot) => total + slot.links.length, 0);
  return next.length > previous.length || pictures(next) > pictures(previous) || links(next) > links(previous);
}

function changeGallery(script: NativeScript, id: string, record: Y.Map<unknown>, field: string, value: unknown, clear: boolean): NativeRecordOutcome {
  const raw = record.get(NATIVE_GALLERY_KEY), stored = readNativeGallery(raw) ?? {};
  if (clear && !Object.hasOwn(stored, field)) return RECORD_UNCHANGED;
  const gallery: Record<string, unknown> = { imageRef: null, ...stored };
  if (!clear) gallery[field] = value;
  else if (field === "imageRef") gallery.imageRef = null;
  else Reflect.deleteProperty(gallery, field);
  const normalized = normalizeNativeGallery(gallery);
  if (!sameNativeValue(gallery, normalized) || growsPastGalleryLimit(stored, normalized)) return refuseRecord("value");
  const projected = script.reader.previewJoinedGallery(id, gallery);
  if (projected && !sameNativeValue(projected, normalizeNativeGallery(projected))) return refuseRecord("value");
  if (projected && growsPastGalleryLimit(script.reader.previewJoinedGallery(id, stored), projected)) return refuseRecord("value");
  const encoded = encodeNativeGallery(normalized);
  if (raw === encoded) return RECORD_UNCHANGED;
  record.set(NATIVE_GALLERY_KEY, encoded);
  return RECORD_WRITTEN;
}

function galleryContents(gallery: Readonly<Record<string, unknown>>): readonly unknown[] {
  return rowSlots(gallery).flatMap(slot => [
    ...(slot.ref ? [[slot.annotation?.imageRef ?? slot.ref, slot.name]] : []),
    ...(slot.annotation ? [[slot.ref, slot.annotation.marks]] : []),
    ...slot.links
  ]);
}

function storedGallery(record: Y.Map<unknown>): Readonly<Record<string, unknown>> | null {
  return record.has(NATIVE_GALLERY_KEY) ? readNativeGallery(record.get(NATIVE_GALLERY_KEY)) : { imageRef: null };
}

function addsGalleryContent(script: NativeScript, id: string, after: unknown): boolean {
  const record = nativeLiveBeatRecord(script, id);
  const before = script.galleryOwnership ? script.reader.row(id)?.fields : record && storedGallery(record);
  return galleryContentAdded(before, after);
}

export function galleryContentAdded(before: Readonly<Record<string, unknown>> | null | undefined, after: unknown) {
  if (!before || !recordBag(after) || sameNativeValue(before, after)) return false;
  const previous = galleryContents(before), remaining = galleryContents(after);
  return remaining.length >= previous.length || remaining.some(item => !previous.some(old => sameNativeValue(item, old)));
}

function replaceGallery(script: NativeScript, id: string, value: unknown): NativeRecordOutcome {
  const record = nativeLiveBeatRecord(script, id);
  const row = script.reader.row(id);
  if (!record || !row) return refuseRecord("missing");
  const before = script.galleryOwnership ? nativeGalleryOf(row.fields) : storedGallery(record);
  if (!before) return refuseRecord("stored");
  if (!recordBag(value) || Object.keys(value).some(key => !NATIVE_GALLERY_FIELDS.has(key))) return refuseRecord("value");
  const after = normalizeNativeGallery(value);
  if (!sameNativeValue(value, after) || growsPastGalleryLimit(before, after)) return refuseRecord("value");
  if (script.galleryOwnership) return writeNativeGalleryEdit(script, id, after);
  const projected = script.reader.previewJoinedGallery(id, before);
  if (projected && !sameNativeValue(projected, before)) {
    const assembled = { ...projected };
    const existing = new Set(rowSlots(projected).filter(slot => !slot.links.some(link => link.poster)).map(slot => slot.ref?.sha256));
    const added = [];
    for (const { ref, name, links } of rowSlots(after)) {
      if (!ref || existing.has(ref.sha256) || links.some(link => link.poster)) continue;
      const index = addGalleryPicture(assembled, ref, name);
      if (index === -1) return refuseRecord("value");
      added.push({ ref, name, index });
    }
    if (!added.length || !sameNativeValue(assembled, after)) return refuseRecord("value");
    const issue = appendJoinedMedia(script, id, row.members, after, added);
    return issue ? refuseRecord("value") : RECORD_WRITTEN;
  }
  const next = script.reader.previewJoinedGallery(id, after);
  if (next && !sameNativeValue(next, after)) return refuseRecord("value");
  if (sameNativeValue(before, after)) return RECORD_UNCHANGED;
  record.set(NATIVE_GALLERY_KEY, encodeNativeGallery(after));
  return RECORD_WRITTEN;
}

type GalleryAddition = { ref: StoredImageRef; name: string; index: number } | { href: string; index: number };

function appendJoinedMedia(script: NativeScript, beat: string, members: readonly string[],
  gallery: Record<string, unknown>, added: readonly GalleryAddition[]): string | null {
  let cover: string | undefined, tail: string | undefined;
  for (const id of members) {
    const record = script.roots.beats.get(id);
    const stored = record && storedGallery(record);
    if (!stored) return "stored";
    const first = rowSlots(stored)[0];
    if (first) cover ??= id;
    // why: later link-only covers fold into the first slot. Filling one would move its links onto the new picture.
    if (id === cover || !first || first.ref || first.links.some(link => link.poster)) tail = id;
  }
  const changes = new Map<string, Record<string, unknown>>();
  const writes: { record: Y.Map<unknown>; value: string }[] = [];
  for (const image of added) {
    const id = image.index === 0 && cover ? cover : tail;
    if (!id) return "range";
    let local = changes.get(id);
    if (!local) {
      const record = script.roots.beats.get(id);
      const stored = record && storedGallery(record);
      if (!stored) return "stored";
      local = { ...stored };
      changes.set(id, local);
    }
    const index = "href" in image ? addGalleryVideo(local, { href: image.href }) : addGalleryPicture(local, image.ref, image.name);
    if (index === -1) return "gallery-full";
  }
  // why: a joined beat displays file attachments on the cover even when another member stores them
  const preview = script.reader.previewJoinedGalleries(beat, changes);
  if (!preview) return "range";
  const slots = rowSlots(preview), first = slots[0], video = added[0];
  // why: the cover stores its new poster before later members' links, but the combined gallery appends it.
  if (first && video && "href" in video && video.index === 0) {
    const poster = first.links.find(link => link.poster && link.href === video.href);
    if (poster) first.links = first.links.filter(link => link !== poster).concat(poster);
  }
  setRowSlots(preview, slots);
  if (!sameNativeValue(preview, gallery)) return "range";
  for (const [id, local] of changes) {
    const record = nativeLiveBeatRecord(script, id);
    if (!record) return "stored";
    writes.push({ record, value: encodeNativeGallery(local) });
  }
  for (const { record, value } of writes) record.set(NATIVE_GALLERY_KEY, value);
  return null;
}

export function appendNativeMedia(script: NativeScript, beat: string, images: readonly unknown[], videos: readonly unknown[]): string | null {
  const row = script.reader.row(beat);
  if (!row || !images.length && !videos.length) return "range";
  const gallery = nativeGalleryOf(row.fields);
  const added: GalleryAddition[] = [];
  for (const image of images as readonly unknown[]) {
    if (!recordBag(image) || typeof image.name !== "string") return "text";
    const ref = normalizeImageRef(image.ref);
    if (!ref) return "text";
    const before = rowSlots(gallery);
    const index = addGalleryPicture(gallery, ref, image.name);
    if (index === -1) return "gallery-full";
    if (before[index]?.ref?.sha256 === ref.sha256) continue;
    added.push({ ref, name: image.name, index });
  }
  for (const href of videos) {
    if (typeof href !== "string" || normalizeVideoLink({ href })?.href !== href) return "text";
    const before = rowSlots(gallery);
    const index = addGalleryVideo(gallery, { href });
    if (index === -1) return "gallery-full";
    if (before[index]?.links.some(link => link.poster)) continue;
    added.push({ href, index });
  }
  if (!added.length) return null;
  if (!script.galleryOwnership && row.members.length > 1) return appendJoinedMedia(script, beat, row.members, gallery, added);
  return replaceGallery(script, beat, gallery).kind === "refused" ? "range" : null;
}

function changeField(script: NativeScript, target: NativeFieldTarget, value: unknown, clear: boolean): NativeRecordOutcome {
  return transactRecord(script, () => {
    const copiedTarget = copyArgument(() => {
      if (!plainRecordArgument(target)) return null;
      const { kind, id } = target;
      return { kind, id, field: kind === "gallery" ? "" : target.field };
    });
    const copiedValue = copyArgument(() => clear ? undefined : copyRecordValue(value));
    return copiedTarget?.value && copiedValue ? { value: { ...copiedTarget.value, copied: copiedValue.value } } : null;
  }, ({ kind, id, field, copied }) => {
    if (kind === "gallery") return clear || (usesNativeGalleryItems(script.roots.meta) && !script.galleryOwnership) ? refuseRecord("value") : replaceGallery(script, id, copied);
    if ((kind !== "beat" && kind !== "editor-beat" && kind !== "heading") || !nativeRecordId(id)) return refuseRecord("missing");
    if (kind === "heading") return refuseRecord("value");
    const record = nativeLiveBeatRecord(script, id);
    if (!record) return refuseRecord("missing");
    if (!nativeWellFormed(field) || !field || isReservedBeatField(field)) return refuseRecord("value");
    if (!clear && !beatValue(field, copied)) return refuseRecord("value");
    if (field === "visualImage") return refuseRecord("value");
    if (kind === "editor-beat") {
      const row = script.reader.row(id);
      if (!row) return refuseRecord("missing");
      if (field === "status" && !clear) {
        const targets = row.members.map(member => nativeLiveBeatRecord(script, member));
        if (!targets.every(target => target !== null)) return refuseRecord("missing");
        const results = targets.map(target => writeRecordFields(target, { status: copied }));
        return results.some(result => result.kind === "written") ? RECORD_WRITTEN : RECORD_UNCHANGED;
      }
    }
    if (NATIVE_GALLERY_FIELDS.has(field)) return usesNativeGalleryItems(script.roots.meta) ? refuseRecord("value") : changeGallery(script, id, record, field, copied, clear);
    const named = isNativeBeatField(field), key = named ? field : nativeFieldKey(field);
    if (!named && record.has(key) && !decodeNativeValue(record.get(key))) return refuseRecord("stored");
    if (!clear) return writeRecordFields(record, { [key]: copied });
    if (!record.has(key)) return RECORD_UNCHANGED;
    record.delete(key);
    return RECORD_WRITTEN;
  }, input => !clear && (input?.kind !== "gallery" || addsGalleryContent(script, input.id, input.copied)));
}

export function setNativeField(script: NativeScript, target: NativeFieldTarget, value: unknown): NativeRecordOutcome {
  return changeField(script, target, value, false);
}

export function clearNativeField(script: NativeScript, target: NativeFieldTarget): NativeRecordOutcome {
  return changeField(script, target, undefined, true);
}
