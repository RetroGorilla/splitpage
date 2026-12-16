import { foldGallerySlots } from "../../../core/document/gallery.ts";
import { beatKey } from "./order.ts";
import { nativeRunsOf } from "../native/inline.ts";
import type { NativeDeltaItem } from "../native/inline.ts";
import { delta, plain, size } from "./strand-spans.ts";
import type { Format4Session } from "./session.ts";

export type Format4Field = "narration" | "visual";
export const get = (s: Format4Session, id: string, key: string) => s.roots.fields.get(id + "/" + key);
export function visible(s: Format4Session, key: string) {
  if (!s.order.winner.has(key)) return false;
  const id = key.slice(2);
  if (key.startsWith("h:")) return s.roots.headings.has(id) && !get(s, key, "removed");
  const v = s.roots.visuals.get(id);
  if (!v) return false;
  return !get(s, key, "removed") || v.length > 0 || size(s.spans.get(id)) > 0 || s.gallery(id).length > 0;
}
export function runs(s: Format4Session, id: string, field: Format4Field = "narration"): NativeDeltaItem[] {
  return field === "narration"
    ? delta(s.spans.get(id))
    : ((s.roots.visuals.get(id)?.toDelta() ?? []) as NativeDeltaItem[]);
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
  if (!s.roots.visuals.has(id) || !visible(s, beatKey(id))) return null;
  const audio = runs(s, id),
    visual = runs(s, id, "visual");
  return {
    kind: "beat" as const,
    id,
    audioText: plain(audio),
    visualText: plain(visual),
    audioRuns: nativeRunsOf(audio),
    visualRuns: nativeRunsOf(visual),
    paraStart: !!get(s, beatKey(id), "paraStart"),
    status: get(s, beatKey(id), "status"),
    duration: get(s, beatKey(id), "duration"),
    gallery: visibleGallery(s, id),
  };
}
export type Format4Row =
  NonNullable<ReturnType<typeof readSingleBeat>> | { kind: "heading"; id: string; name: string };
export function readRows(s: Format4Session) {
  const rows: Format4Row[] = [];
  for (const key of s.order.ids()) {
    const id = key.slice(2);
    if (key.startsWith("h:")) {
      const heading = s.roots.headings.get(id);
      if (heading && visible(s, key)) rows.push({ kind: "heading", id, name: heading.toString() });
    } else {
      const row = readSingleBeat(s, id);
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
    for (const field of ["narration", "visual"] as const) {
      let offset = 0;
      for (const run of nativeRunsOf(runs(s, id, field))) {
        if (run.marks.cmt?.includes(cmt)) return { id, field, offset };
        offset += run.atom ? 1 : run.text.length;
      }
    }
  }
  return last && s.roots.visuals.has(last.id) && visible(s, beatKey(last.id)) ? last : null;
}
