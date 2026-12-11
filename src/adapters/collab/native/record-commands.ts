import * as Y from "yjs";
import { MAX_LINKS, MAX_MORE, galleryAtAddLimit, galleryLinkCount, rowSlots } from "../../../core/document/gallery.ts";
import { normalizeBeatLength, rowStatusId } from "../../../core/document/timing.ts";
import { encodeNativeGallery, normalizeNativeGallery, readNativeGallery } from "./gallery.ts";
import { nativeSegmentSpans } from "./reader.ts";
import {
  copyArgument, copyRecordValue, nativeRecordId, RECORD_UNCHANGED, RECORD_WRITTEN,
  refuseRecord, transactRecord, writeRecordFields
} from "./record-values.ts";
import type { NativeRecordOutcome } from "./record-values.ts";
import type { NativeJoinedGallery } from "./reader.ts";
import type { NativeScript } from "./script.ts";
import {
  NATIVE_GALLERY_FIELDS, NATIVE_GALLERY_KEY, decodeNativeValue, isNativeBeatField, isReservedBeatField, nativeFieldKey, nativeGalleryOf,
  nativeWellFormed, plainRecordArgument, recordBag, sameNativeValue
} from "./values.ts";
import { joinedGalleryOrderOnly, planJoinedGalleryEdit } from "../../../core/collab/projection/joined-gallery-edit.ts";

export const NATIVE_GALLERY_ORDER = "gallery-order";

export type NativeFieldTarget = {
  readonly kind: "beat" | "heading";
  readonly id: string;
  readonly field: string;
} | {
  readonly kind: "editor-beat";
  readonly id: string;
  readonly field: "status" | "lengthSeconds";
} | { readonly kind: "gallery"; readonly id: string };

function beatValue(field: string, value: unknown): boolean {
  switch (field) {
    case "status": return rowStatusId(value) !== null;
    case "lengthSeconds": return normalizeBeatLength(value) === value;
    case "paragraphStart": return value === true;
    default: return true;
  }
}

function growsPastGalleryLimit(before: unknown, after: unknown): boolean {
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
  const record = nativeLiveBeatRecord(script, id), row = script.reader.row(id);
  const before = record && (row && row.members.length > 1 ? nativeGalleryOf(row.fields) : storedGallery(record));
  if (!before || !recordBag(after) || sameNativeValue(before, after)) return false;
  const previous = galleryContents(before), remaining = galleryContents(after);
  return remaining.length >= previous.length || remaining.some(item => !previous.some(old => sameNativeValue(item, old)));
}

function replaceGallery(script: NativeScript, id: string, value: unknown): NativeRecordOutcome {
  const record = nativeLiveBeatRecord(script, id);
  if (!record || !script.reader.row(id)) return refuseRecord("missing");
  const before = storedGallery(record);
  if (!before) return refuseRecord("stored");
  if (!recordBag(value) || Object.keys(value).some(key => !NATIVE_GALLERY_FIELDS.has(key))) return refuseRecord("value");
  const after = normalizeNativeGallery(value);
  if (!sameNativeValue(value, after)) return refuseRecord("value");
  const joined = script.reader.joinedGallery(id);
  if (joined) return replaceJoinedGallery(script, id, joined, after);
  if (growsPastGalleryLimit(before, after)) return refuseRecord("value");
  if (sameNativeValue(before, after)) return RECORD_UNCHANGED;
  record.set(NATIVE_GALLERY_KEY, encodeNativeGallery(after));
  return RECORD_WRITTEN;
}

function replaceJoinedGallery(script: NativeScript, id: string, joined: NativeJoinedGallery, after: Readonly<Record<string, unknown>>): NativeRecordOutcome {
  if (joined.hidden || growsPastGalleryLimit(joined.current, after)) return refuseRecord("value");
  const members: { readonly id: string; readonly record: Y.Map<unknown>; readonly stored: Readonly<Record<string, unknown>> }[] = [];
  for (const member of joined.members) {
    const record = nativeLiveBeatRecord(script, member);
    if (!record) return refuseRecord("missing");
    const stored = storedGallery(record);
    if (!stored) return refuseRecord("stored");
    members.push({ id: member, record, stored });
  }
  if (sameNativeValue(joined.current, after)) return RECORD_UNCHANGED;
  // why: each member keeps its own pictures, so a co-writer's edit to another member's gallery and an undo
  // never meet a picture that moved between members
  const plan = planJoinedGalleryEdit(members.map(member => member.stored), joined.current, after);
  if (!plan) return refuseRecord("value");
  const writes = new Map<string, Readonly<Record<string, unknown>>>();
  for (const [index, gallery] of plan.entries()) {
    const member = members[index];
    if (!gallery || !member) continue;
    const normalized = normalizeNativeGallery(gallery);
    if (!sameNativeValue(normalized, member.stored)) writes.set(member.id, normalized);
  }
  const projected = script.reader.previewJoinedGalleries(id, writes);
  if (!writes.size || !projected || !sameNativeValue(projected, after)) {
    return refuseRecord(projected && joinedGalleryOrderOnly(projected, after) ? NATIVE_GALLERY_ORDER : "value");
  }
  for (const member of members) {
    const gallery = writes.get(member.id);
    if (gallery) member.record.set(NATIVE_GALLERY_KEY, encodeNativeGallery(gallery));
  }
  return RECORD_WRITTEN;
}

export function nativeLiveBeatRecord(script: NativeScript, id: string): Y.Map<unknown> | null {
  const { roots, reader } = script, record = roots.beats.get(id);
  if (!(record instanceof Y.Map) || !(roots.visuals.get(id) instanceof Y.Text)) return null;
  const place = reader.beatBoundary(id);
  if (!place || !roots.order.toArray().includes(place.segment)) return null;
  const marker = "b:" + id;
  return nativeSegmentSpans(roots.segments.get(place.segment))?.some(span => span.key === marker) ? record : null;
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
    if (kind === "gallery") return clear ? refuseRecord("value") : replaceGallery(script, id, copied);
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
    if (NATIVE_GALLERY_FIELDS.has(field)) return changeGallery(script, id, record, field, copied, clear);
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
