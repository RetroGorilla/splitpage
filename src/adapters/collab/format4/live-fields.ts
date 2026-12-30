import { rowSlots, videoLinkKey } from "../../../core/document/gallery.ts";
import type { Slot } from "../../../core/document/gallery.ts";
import { normalizeBeatLength, rowStatusId } from "../../../core/document/timing.ts";
import { normalizeNativeGallery } from "../native/gallery.ts";
import { growsPastGalleryLimit } from "../native/record-commands.ts";
import type { NativeFieldTarget } from "../native/record-commands.ts";
import type { NativeEditStamp } from "../native/text-commands.ts";
import { RECORD_UNCHANGED, RECORD_WRITTEN, refuseRecord } from "../native/record-values.ts";
import { encodeNativeValue, NATIVE_GALLERY_FIELDS, nativeGalleryOf, recordBag, sameNativeValue } from "../native/values.ts";
import { writeGallery, writeGalleryLink } from "./gallery.ts";
import { beatKey } from "./order.ts";
import { returningHeadings, visible } from "./reader.ts";
import type { Format4Session } from "./session.ts";
import { structure } from "./undo-guard.ts";

function sameSlot(a: Slot, b: Slot) {
  return a.ref && b.ref ? a.ref.sha256 === b.ref.sha256
    : a.links.some(link => b.links.some(other => videoLinkKey(link) === videoLinkKey(other)));
}

export function replaceGallery(s: Format4Session, id: string, slots: Slot[]) {
  const { fields } = s.roots;
  const remaining = new Set(s.gallery(id));
  const matches = slots.map(slot => {
    const existing = [...remaining].find(entry => sameSlot(slot, entry.item));
    if (existing) remaining.delete(existing);
    return existing;
  });
  slots.forEach((slot, rank) => {
    const existing = matches[rank];
    if (!existing) {
      writeGallery(fields, "gallery/" + crypto.randomUUID(), id, rank, slot);
      return;
    }
    const { key, item } = existing;
    if (rank !== existing.rank) fields.set(key + "/rank", rank);
    for (const part of ["name", "ref", "dataUrl", "annotation"] as const) {
      if (sameNativeValue(item[part], slot[part])) continue;
      if (slot[part] === undefined) fields.delete(key + "/" + part);
      else fields.set(key + "/" + part, slot[part]);
    }
    for (const link of item.links) {
      if (!slot.links.some(after => videoLinkKey(after) === videoLinkKey(link))) {
        fields.delete(key + "/link:" + encodeURIComponent(videoLinkKey(link)));
      }
    }
    slot.links.forEach((link, i) => {
      if (!sameNativeValue(item.links[i], link)) writeGalleryLink(fields, key, i, link);
    });
  });
  for (const { key } of remaining) fields.delete(key + "/owner");
  if (!slots.length) fields.set(beatKey(id) + "/emptyRef", true);
}

export function changeField(s: Format4Session, target: NativeFieldTarget, value: unknown, clear: boolean,
  before?: Readonly<Record<string, unknown>>, standalone = false, stamp?: NativeEditStamp) {
  const id = target.id, key = beatKey(id);
  if (!visible(s, key, true)) return refuseRecord("missing");
  if (target.kind === "gallery") {
    if (clear || !before || !recordBag(value) || Object.keys(value).some(key => !NATIVE_GALLERY_FIELDS.has(key))) return refuseRecord("value");
    const gallery = normalizeNativeGallery(value, standalone), previous = nativeGalleryOf(before);
    if (!sameNativeValue(value, gallery) || growsPastGalleryLimit(previous, gallery)) return refuseRecord("value");
    if (sameNativeValue(previous, gallery)) return RECORD_UNCHANGED;
    structure(s, () => replaceGallery(s, id, rowSlots(gallery)));
    return RECORD_WRITTEN;
  }
  if (target.kind === "heading") return refuseRecord("value");
  const name = target.field === "lengthSeconds" ? "duration" : target.field === "beatArchived" ? "archived"
    : target.field === "paragraphStart" ? "paraStart" : target.field;
  if (!["paraStart", "archived", "status", "duration"].includes(name)) return refuseRecord("value");
  if (!clear && (name === "status" ? !rowStatusId(value) : name === "duration"
    ? typeof value !== "number" || normalizeBeatLength(value) !== value : typeof value !== "boolean")) return refuseRecord("value");
  const path = key + "/" + name, stored = s.roots.fields.get(path);
  // why: Yjs cannot undo past a deleted key that was set again, so a restored beat keeps its key as false
  const next = name === "archived" ? !clear && value : clear ? undefined : value;
  if (name === "archived" ? !!stored === next : clear ? !s.roots.fields.has(path) : stored === next) return RECORD_UNCHANGED;
  const named = name === "archived" && (next ? stored === 0 : returningHeadings(s).has(key));
  structure(s, () => {
    if (next === undefined) s.roots.fields.delete(path);
    else s.roots.fields.set(path, named ? Number(next) : next);
    if (stamp && (name === "status" || name === "duration")) {
      s.roots.edited.set(id, encodeNativeValue({ updatedAt: stamp.at, updatedBy: stamp.by }));
    }
  });
  return RECORD_WRITTEN;
}
