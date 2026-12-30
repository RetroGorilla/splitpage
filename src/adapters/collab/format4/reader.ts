import { nativeBrollClaims, projectNativeBrollCell, readNativeBrollLayout } from "../native/broll-claims.ts";
import { foldGallerySlots } from "../../../core/document/gallery.ts";
import { beatKey, headingKey } from "./order.ts";
import { hideRemovedNativeCommentMarks, nativeRunsOf, removedNativeCommentAnchors } from "../native/inline.ts";
import type { NativeDeltaItem } from "../native/inline.ts";
import { delta, plain, size } from "./strand-spans.ts";
import { format4Extras } from "./runtime.ts";
import type { Format4Session } from "./session.ts";

export type Format4Field = "narration" | "visual";
export const get = (s: Format4Session, id: string, key: string) => s.roots.fields.get(id + "/" + key);
// why: the beat's archived value is a number, 0 for no and 1 for yes, once its restore brought the name back, so that
// a restore is one written key and Undo of it is one step
function broughtBack(s: Format4Session, heading: string) {
  const kept = get(s, heading, "kept");
  return Array.isArray(kept) && kept.some(id => typeof get(s, beatKey(String(id)), "archived") === "number");
}
export function visible(s: Format4Session, key: string, includeArchived = false) {
  if (!s.order.winner.has(key)) return false;
  const id = key.slice(2);
  if (key.startsWith("h:")) return s.roots.headings.has(id) && (!get(s, key, "removed") || broughtBack(s, key));
  const v = s.roots.visuals.get(id);
  if (!v || (!includeArchived && get(s, key, "archived"))) return false;
  return !get(s, key, "removed") || v.length > 0 || size(s.spans.get(id)) > 0 || s.gallery(id).length > 0;
}
export function headingRecord(s: Format4Session, key: string): { id: string; name: string } {
  const id = key.slice(2);
  return { ...format4Extras(get(s, key, "extra")), id, name: String(s.roots.headings.get(id)) };
}
// why: a move that empties a scene removes its heading and keeps there the ids of the scene's archived beats; one of
// them brings the name back, unless beats of a later scene have joined the place since and would take the name too
export function returningHeadings(s: Format4Session): ReadonlyMap<string, string> {
  const returning = new Map<string, string>();
  if (![...s.roots.headings.keys()].some(id => Array.isArray(get(s, headingKey(id), "kept")))) return returning;
  let heading: string | null = null, waiting: [string, string][] = [];
  const settle = () => { for (const [beat, scene] of waiting) returning.set(beat, scene); };
  for (const key of s.order.ids()) {
    if (visible(s, key)) {
      if (key.startsWith("h:")) settle();
      waiting = [];
      heading = null;
    } else if (key.startsWith("h:")) {
      if (Array.isArray(get(s, key, "kept"))) heading = key;
    } else if (heading && (get(s, heading, "kept") as unknown[]).includes(key.slice(2)) && visible(s, key, true)) {
      waiting.push([key, heading]);
    }
  }
  settle();
  return returning;
}
export function runs(s: Format4Session, id: string, field: Format4Field = "narration",
  claims?: ReturnType<typeof nativeBrollClaims>, multiBroll?: (id: string) => void): NativeDeltaItem[] {
  if (field === "narration") return delta(s.spans.get(id));
  const items = (s.roots.visuals.get(id)?.toDelta() ?? []) as NativeDeltaItem[];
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
