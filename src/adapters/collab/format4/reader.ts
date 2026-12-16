import { nativeRunsOf } from "../native/inline.ts";
import type { NativeDeltaItem } from "../native/inline.ts";
import { delta, plain, size } from "./strand-spans.ts";
import type { Format4Session } from "./session.ts";

export type Format4Field = "narration" | "visual";
export const get = (s: Format4Session, id: string, key: string) => s.roots.fields.get(id + "/" + key);
export function visible(s: Format4Session, id: string) {
  if (!s.order.winner.has(id)) return false;
  const v = s.roots.visuals.get(id);
  if (!v) return s.roots.headings.has(id) && !get(s, id, "removed");
  return !get(s, id, "removed") || v.length > 0 || size(s.spans.get(id)) > 0 || s.gallery(id).length > 0;
}
export function runs(s: Format4Session, id: string, field: Format4Field = "narration"): NativeDeltaItem[] {
  return field === "narration"
    ? delta(s.spans.get(id))
    : ((s.roots.visuals.get(id)?.toDelta() ?? []) as NativeDeltaItem[]);
}
export function readSingleBeat(s: Format4Session, id: string) {
  if (!s.roots.visuals.has(id) || !visible(s, id)) return null;
  const audio = runs(s, id),
    visual = runs(s, id, "visual");
  return {
    kind: "beat" as const,
    id,
    audioText: plain(audio),
    visualText: plain(visual),
    audioRuns: nativeRunsOf(audio),
    visualRuns: nativeRunsOf(visual),
    paraStart: !!get(s, id, "paraStart"),
    status: get(s, id, "status"),
    duration: get(s, id, "duration"),
    gallery: s.gallery(id).map((e) => e.item),
  };
}
export type Format4Row =
  NonNullable<ReturnType<typeof readSingleBeat>> | { kind: "heading"; id: string; name: string };
export function readRows(s: Format4Session) {
  const rows: Format4Row[] = [];
  for (const id of s.order.ids()) {
    const heading = s.roots.headings.get(id);
    if (heading) {
      if (visible(s, id)) rows.push({ kind: "heading", id, name: heading.toString() });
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
  for (const id of s.order.ids()) {
    if (!s.roots.visuals.has(id) || !visible(s, id)) continue;
    for (const field of ["narration", "visual"] as const) {
      let offset = 0;
      for (const run of nativeRunsOf(runs(s, id, field))) {
        if (run.marks.cmt?.includes(cmt)) return { id, field, offset };
        offset += run.atom ? 1 : run.text.length;
      }
    }
  }
  return last && s.roots.visuals.has(last.id) && visible(s, last.id) ? last : null;
}
