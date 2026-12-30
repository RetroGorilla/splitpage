import * as Y from "yjs";
import type { NativeDeltaItem } from "./inline.ts";
import { nativeJoinOf } from "./join-separators.ts";
import { NATIVE_JOIN_FORMAT } from "./roots.ts";
import { sameNativeValue } from "./values.ts";

export function hasInlineJoins(doc: Y.Doc | null): boolean {
  return doc?.getMap("meta").get("format") === NATIVE_JOIN_FORMAT;
}

export function originalBeatStart(text: Y.Text, item: NativeDeltaItem, beat: string): boolean {
  const start = item.insert;
  return typeof start !== "string" && start.beatStart === beat && typeof start.startId === "string" &&
    text.parent instanceof Y.Map && text.parent.get("start:" + start.startId) === beat;
}

export function readJoinedItem(items: NativeDeltaItem[], item: NativeDeltaItem, doc: Y.Doc,
  active?: ReadonlyMap<string, string>, carried?: unknown): void {
  const raw = item.insert;
  if (typeof raw !== "string" && typeof raw.beatStart === "string") {
    items.push({ ...item, beatStart: raw.beatStart, folded: true });
    return;
  }
  const unit: unknown = typeof raw === "string" ? null : raw.joinUnit;
  if (!Array.isArray(unit) || unit.length !== 3) { items.push(item); return; }
  const beat: unknown = unit[0], occurrence: unknown = unit[1], code: unknown = unit[2];
  if (typeof beat !== "string" || typeof occurrence !== "string" || typeof code !== "number" ||
      !Number.isInteger(code) || code < 0 || code > 65535) { items.push(item); return; }
  const current = active ? active.get(beat) : nativeJoinOf(doc.getMap("beats").get(beat))?.occurrence;
  const previous = items.at(-1), insert = String.fromCharCode(code);
  // why: a cut keeps the selected units even when the source row is later removed or unjoined.
  const folded = occurrence !== current && !(Array.isArray(carried) &&
    carried.some(pair => Array.isArray(pair) && pair[0] === beat && pair[1] === occurrence));
  // why: decoding a surrogate pair as two independent runs would discard both halves.
  if (previous?.separator === occurrence && previous.separatorBeat === beat && typeof previous.insert === "string" &&
      !!previous.folded === folded && sameNativeValue(previous.attributes, item.attributes)) {
    items[items.length - 1] = { ...previous, insert: previous.insert + insert };
  } else items.push({ ...item, insert, separator: occurrence, separatorBeat: beat, ...(folded && { folded: true as const }) });
}
