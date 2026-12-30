import * as Y from "yjs";
import type { NativeRangeData } from "../native/script.ts";
import { nativeWellFormed, wholeNumber } from "../native/values.ts";
import { beatKey } from "./order.ts";
import { visible } from "./reader.ts";
import type { Format4Field } from "./reader.ts";
import type { Format4Session } from "./session.ts";

type UnitSpan = readonly [client: number, clock: number, length: number];
type Position = NativeRangeData["from"];

export function commentUnitSpans(text: Y.Text, start: number, end: number): UnitSpan[] {
  const spans: UnitSpan[] = [];
  if (start >= end) return spans;
  let at = 0;
  for (const item of Y.getTypeChildren(text)) {
    if (!item.countable || item.deleted) continue;
    const from = Math.max(start, at), to = Math.min(end, at + item.length);
    if (to > from) spans.push([item.id.client, item.id.clock + from - at, to - from]);
    at += item.length;
    if (at >= end) break;
  }
  return spans;
}

function copyKey(beat: string, cell: Format4Field): string {
  return beatKey(beat) + "/comment-copy-" + cell;
}

export function recordCommentCopy(s: Format4Session, lower: string, upper: string, cell: Format4Field, source: readonly UnitSpan[],
  text: Y.Text, start: number, end: number): void {
  const { type } = Y.createRelativePositionFromTypeIndex(text, start);
  // why: a joining peer can copy words into a new Y.Text; their new ids must still lead a pending comment to them,
  // and a comment that arrives later still finds the beat its words went to, also when no words were copied
  if (type) {
    s.roots.fields.set(copyKey(lower, cell), [upper, [type.client, type.clock], source, commentUnitSpans(text, start, end)]);
  }
}

function spansOf(value: unknown): value is readonly UnitSpan[] {
  return Array.isArray(value) && value.every(span => Array.isArray(span) && span.length === 3 &&
    wholeNumber(span[0]) && wholeNumber(span[1]) && wholeNumber(span[2]) && span[2] > 0 && wholeNumber(span[1] + span[2]));
}

function positionOf(point: Position, source: readonly UnitSpan[], copied: readonly UnitSpan[], type: Position["type"]): Position | null {
  const unit = point.item;
  if (!unit) return null;
  let offset = 0;
  for (const [client, clock, length] of source) {
    if (unit.client === client && unit.clock >= clock && unit.clock < clock + length) {
      offset += unit.clock - clock;
      for (const [copyClient, copyClock, copyLength] of copied) {
        if (offset < copyLength) return { type, item: { client: copyClient, clock: copyClock + offset }, tname: null, assoc: point.assoc };
        offset -= copyLength;
      }
      return null;
    }
    offset += length;
  }
  return null;
}

export function joinedPlace(s: Format4Session, { rowId, field }: { readonly rowId?: string | null | undefined; readonly field?: string | null | undefined }) {
  if (!rowId || !field) return null;
  const cells: Format4Field[] = field === "visualText" ? ["visual", "narration"] : ["narration", "visual"], visited = new Set<string>();
  let beat = rowId;
  while (!visited.has(beat) && !visible(s, beatKey(beat), true)) {
    visited.add(beat);
    const upper = cells.map(cell => s.roots.fields.get(copyKey(beat, cell))).find(Array.isArray)?.[0] as unknown;
    if (typeof upper !== "string") return null;
    beat = upper;
  }
  return beat !== rowId && visible(s, beatKey(beat), true) ? { rowId: beat, field } : null;
}

export function followCommentCopies(s: Format4Session, range: NativeRangeData): NativeRangeData | null {
  const { cell } = range.target;
  if ((cell !== "narration" && cell !== "visual") || !range.to) return null;
  let { beat } = range.target, { from, to } = range;
  const seen = new Map(range.seen), visited = new Set<string>();
  while (!visited.has(beat) && s.roots.fields.get(beatKey(beat) + "/removed") === true) {
    visited.add(beat);
    const entry = s.roots.fields.get(copyKey(beat, cell));
    if (!Array.isArray(entry) || entry.length !== 4) break;
    const [upper, type, source, copied] = entry;
    if (!nativeWellFormed(upper) || !upper || !Array.isArray(type) || type.length !== 2 ||
        !wholeNumber(type[0]) || !wholeNumber(type[1]) || !spansOf(source) || !spansOf(copied)) break;
    const recordedType = { client: type[0], clock: type[1] };
    const start = positionOf(from, source, copied, recordedType), finish = positionOf(to, source, copied, recordedType);
    if (!start || !finish) break;
    for (const [client, clock, length] of copied) seen.set(client, Math.max(seen.get(client) ?? 0, clock + length));
    from = start;
    to = finish;
    beat = upper;
  }
  return beat !== range.target.beat ? { target: { beat, cell }, from, to, seen } : null;
}
