import * as Y from "yjs";
import { NATIVE_BROLL_EDIT, nativeBrollClaims, projectNativeBrollCell, readNativeBrollLayout } from "../native/broll-claims.ts";
import { foldGallerySlots } from "../../../core/document/gallery.ts";
import { beatKey } from "./order.ts";
import { hideRemovedNativeCommentMarks, nativeRunsOf, removedNativeCommentAnchors } from "../native/inline.ts";
import type { NativeDeltaItem } from "../native/inline.ts";
import { delta, plain, size, locate, validCut } from "./strand-spans.ts";
import type { Format4Session } from "./session.ts";

export type Format4Field = "narration" | "visual";
export const get = (s: Format4Session, id: string, key: string) => s.roots.fields.get(id + "/" + key);
const editMarker = ({ insert }: NativeDeltaItem) => typeof insert !== "string" && insert[NATIVE_BROLL_EDIT] === true;
export function visible(s: Format4Session, key: string, includeArchived = false) {
  if (!s.order.winner.has(key)) return false;
  const id = key.slice(2);
  if (key.startsWith("h:")) return s.roots.headings.has(id) && !get(s, key, "removed");
  const v = s.roots.visuals.get(id);
  if (!v || (!includeArchived && get(s, key, "archived"))) return false;
  return !get(s, key, "removed") || size(s.spans.get(id)) > 0 || s.gallery(id).length > 0 ||
    (v.toDelta() as NativeDeltaItem[]).some(item => !editMarker(item));
}
export function runs(s: Format4Session, id: string, field: Format4Field = "narration",
  claims?: ReturnType<typeof nativeBrollClaims>, multiBroll?: (id: string) => void): NativeDeltaItem[] {
  if (field === "narration") return delta(s.spans.get(id));
  let items = (s.roots.visuals.get(id)?.toDelta() ?? []) as NativeDeltaItem[];
  // why: concurrent removal keeps newly typed words, while the deleted label's replacement must vanish with it
  if (get(s, beatKey(id), "removed")) items = items.map(item => editMarker(item) ? { ...item, folded: true } : item);
  const layout = readNativeBrollLayout(items);
  if (layout.embeds.length < 2) return items;
  multiBroll?.(id);
  const projected = projectNativeBrollCell(items, claims ?? nativeBrollClaims(s.roots.shots), layout);
  return projected.flatMap((item, index) => {
    const before = projected[index - 1];
    if (!before?.folded || typeof before.insert === "string" || !before.insert.gap ||
        typeof item.insert !== "string" || !item.insert.startsWith(" ")) return [item];
    const gap = { insert: " ", folded: true as const };
    return item.insert.length > 1 ? [gap, { ...item, insert: item.insert.slice(1) }] : [gap];
  });
}
function visibleGallery(s: Format4Session, id: string) {
  const slots = s.gallery(id).map(entry => entry.item);
  const folded = foldGallerySlots(slots);
  for (const [index, slot] of folded.entries()) {
    if (slot.annotation === null && slots[index]?.annotation === undefined) delete slot.annotation;
    if (slot.dataUrl === null && slots[index]?.dataUrl === undefined) delete slot.dataUrl;
  }
  return folded;
}
export function readSingleBeat(s: Format4Session, id: string) {
  return readBeat(s, id, false);
}
export function readBeat(s: Format4Session, id: string, includeArchived: boolean,
  claims?: ReturnType<typeof nativeBrollClaims>, multiBroll?: (id: string) => void,
  removed = removedNativeCommentAnchors(s.roots.comments)) {
  if (!visible(s, beatKey(id), includeArchived)) return null;
  const audio = runs(s, id),
    visual = runs(s, id, "visual", claims, multiBroll);
  return {
    kind: "beat" as const,
    id,
    audioText: plain(audio),
    visualText: plain(visual),
    audioRuns: hideRemovedNativeCommentMarks(nativeRunsOf(audio), removed),
    visualRuns: hideRemovedNativeCommentMarks(nativeRunsOf(visual), removed),
    paraStart: !!get(s, beatKey(id), "paraStart"),
    status: get(s, beatKey(id), "status"),
    duration: get(s, beatKey(id), "duration"),
    gallery: visibleGallery(s, id),
  };
}
export type Format4Row =
  NonNullable<ReturnType<typeof readSingleBeat>> | { kind: "heading"; id: string; name: string };
export function readRows(s: Format4Session) {
  return readBlocks(s, false);
}
export function readBlocks(s: Format4Session, includeArchived: boolean) {
  const rows: Format4Row[] = [];
  const removed = removedNativeCommentAnchors(s.roots.comments);
  for (const key of s.order.ids()) {
    const id = key.slice(2);
    if (key.startsWith("h:")) {
      const heading = s.roots.headings.get(id);
      if (heading && visible(s, key)) rows.push({ kind: "heading", id, name: heading.toString() });
    } else {
      const row = readBeat(s, id, includeArchived, undefined, undefined, removed);
      if (row) rows.push(row);
    }
  }
  return rows;
}
interface Anchor {
  id: string;
  field: Format4Field;
  offset: number;
}
export function commentAnchor(s: Format4Session, cmt: string, last?: Anchor): Anchor | null {
  for (const key of s.order.ids()) {
    if (!key.startsWith("b:") || !visible(s, key)) continue;
    const id = key.slice(2);
    for (const field of ["visual", "narration"] as const) {
      let offset = 0;
      for (const run of nativeRunsOf(runs(s, id, field))) {
        if (run.marks.cmt?.includes(cmt)) return { id, field, offset };
        offset += run.atom ? 1 : run.text.length;
      }
    }
  }
  return last && s.roots.visuals.has(last.id) && visible(s, beatKey(last.id)) ? last : null;
}

export function anchorPosition(
  s: Format4Session, id: string, offset: number, field: Format4Field = "narration", assoc?: -1 | 0,
) {
  if (!Number.isInteger(offset) || offset < 0 || !visible(s, beatKey(id))) return null;
  const visual = s.roots.visuals.get(id);
  if (!visual) return null;
  const spans = field === "visual" ? [{ text: visual, start: 0, end: visual.length }] : s.spans.get(id);
  const length = size(spans);
  if (!spans.length || offset > length || (offset && offset < length && !validCut(runs(s, id, field), offset))) return null;
  const { text, at } = locate(spans, offset);
  return Y.createRelativePositionFromTypeIndex(text, at, assoc ?? (offset === length ? -1 : 0));
}

export function resolvePosition(s: Format4Session, anchor: Y.RelativePosition) {
  const point = Y.createAbsolutePositionFromRelativePosition(anchor, s.doc);
  if (!point || !(point.type instanceof Y.Text)) return null;
  const position = s.spans.position(point.type, point.index);
  if (position) return visible(s, beatKey(position.id)) ? { ...position, field: "narration" as const } : null;
  const id = s.visualId(point.type);
  return id && s.roots.visuals.get(id) === point.type && visible(s, beatKey(id))
    ? { id, offset: point.index, field: "visual" as const } : null;
}
