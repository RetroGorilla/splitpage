import * as Y from "yjs";
import { visualPrefixOf, VISUAL_PREFIX } from "./visual-prefix.ts";
import { nativeItemLength } from "./inline.ts";
import type { NativeDeltaItem } from "./inline.ts";
import { nativeJoinOf, NATIVE_JOIN } from "./join-separators.ts";
import { NATIVE_JOIN_FORMAT } from "./roots.ts";
import { mintNativeId, sameNativeValue } from "./values.ts";

export function hasInlineJoins(doc: Y.Doc | null): boolean {
  return doc?.getMap("meta").get("format") === NATIVE_JOIN_FORMAT;
}

export function writeBeatStart(text: Y.Text, at: number, beat: string, attributes: Record<string, true> = {}, joinEnd = false): number {
  if (!text.doc || !hasInlineJoins(text.doc)) return at;
  // why: Undo recreates embeds with new Yjs IDs, and simultaneous splits each need their own valid start.
  const startId = mintNativeId(text.doc, "s");
  text.insertEmbed(at, { beatStart: beat, startId, ...(joinEnd && { joinEnd }) }, attributes);
  if (text.parent instanceof Y.Map) text.parent.set("start:" + startId, beat);
  return at + 1;
}

export function keepBeatStart(piece: { start: number; from: number; items: readonly NativeDeltaItem[]; text: Y.Text; prefixBase?: NativeDeltaItem },
  beat: string, at: number, attributes?: Record<string, true>): number {
  // why: a concurrent separator can carry the original marker into the next span, beyond this split.
  const base = piece.prefixBase, owner = base?.beatStart;
  const carried = base && owner && originalBeatStart(piece.text, base, owner) ? owner : undefined;
  let index = piece.start;
  for (const item of piece.items) {
    if (item.beatStart === beat || (carried && item === base)) {
      return index < piece.from ? at : writeBeatStart(piece.text, at, item.beatStart ?? beat, attributes);
    }
    index += nativeItemLength(item);
  }
  return carried ? writeBeatStart(piece.text, at, carried, attributes) : at;
}

export function keepSplitStart(piece: Parameters<typeof keepBeatStart>[0], beat: string, at: number,
  record: Y.Map<unknown> | undefined, attributes?: Record<string, true>): number {
  const index = keepBeatStart(piece, beat, at, attributes);
  // why: Undo of the peer's Visual removes its replacement start, leaving the original beyond this split.
  const prefix = visualPrefixOf(record?.get(VISUAL_PREFIX));
  return prefix?.kind === "start" ? writeBeatStart(piece.text, index, prefix.owner, attributes) : index;
}

export function originalBeatStart(text: Y.Text, item: NativeDeltaItem, beat: string): boolean {
  const start = item.insert;
  return typeof start !== "string" && start.beatStart === beat && typeof start.startId === "string" &&
    text.parent instanceof Y.Map && text.parent.get("start:" + start.startId) === beat;
}

export function writeInlineJoin(record: Y.Map<unknown>, text: Y.Text, at: number, beat: string,
  into: string, glue: string, occurrence: string, displayed = glue, afterBeat?: string, attributes: NativeDeltaItem["attributes"] = {}): void {
  record.set(NATIVE_JOIN, { into, glue, occurrence, inline: true, ...(afterBeat && { afterBeat }), ...(!displayed && { suppressed: true }) });
  // why: separator edits use the same UTF-16 offsets as native text, including inside a longer separator.
  for (let i = 0; i < displayed.length; i++) {
    text.insertEmbed(at + i, { joinUnit: [beat, occurrence, displayed.charCodeAt(i)] }, { ...attributes });
  }
}

export function carriedJoinUnits(items: readonly NativeDeltaItem[], source?: string) {
  const units = items.flatMap(item => item.separator && item.separatorBeat && !item.folded
    ? [[item.separatorBeat, item.separator]] : []);
  return units.length ? { carriedJoins: units, ...(source && { carriedFrom: source }) } : {};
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
