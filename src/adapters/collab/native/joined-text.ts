import * as Y from "yjs";
import { nativeItemLength } from "./inline.ts";
import type { NativeDeltaItem } from "./inline.ts";
import { nativeJoinOf, NATIVE_JOIN } from "./join-separators.ts";
import { NATIVE_JOIN_FORMAT } from "./roots.ts";
import { sameNativeValue } from "./values.ts";

export function hasInlineJoins(doc: Y.Doc | null): boolean {
  return doc?.getMap("meta").get("format") === NATIVE_JOIN_FORMAT;
}

export function writeBeatStart(text: Y.Text, at: number, beat: string, attributes: Record<string, true> = {}): number {
  if (!hasInlineJoins(text.doc)) return at;
  text.insertEmbed(at, { beatStart: beat }, attributes);
  rememberBeatStart(text, at, beat);
  return at + 1;
}

export function keepBeatStart(piece: { start: number; from: number; items: readonly NativeDeltaItem[]; text: Y.Text },
  beat: string, at: number, attributes?: Record<string, true>): number {
  // why: splitting before the original marker would leave the upper beat unable to rejoin.
  let index = piece.start;
  for (const item of piece.items) {
    if (item.beatStart === beat) return index < piece.from ? at : writeBeatStart(piece.text, at, beat, attributes);
    index += nativeItemLength(item);
  }
  return at;
}

export function rememberBeatStart(text: Y.Text, at: number, beat: string): void {
  // why: a peer can type before this marker and outlive the Join. Only the original marker admits that prefix.
  const segment = text.parent;
  if (segment instanceof Y.Map) {
    const key = "start:" + beat, previous: unknown = segment.get(key);
    const encoded = Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, at));
    if (previous instanceof Uint8Array && previous.length === encoded.length && previous.every((byte, i) => byte === encoded[i])) return;
    segment.set(key, encoded);
  }
}

export function originalBeatStart(text: Y.Text, at: number, beat: string): boolean {
  const segment = text.parent, saved: unknown = segment instanceof Y.Map && segment.get("start:" + beat);
  if (!(saved instanceof Uint8Array) || !text.doc) return false;
  try {
    const position = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(saved), text.doc);
    return position?.type === text && position.index === at;
  } catch { return false; }
}

export function writeInlineJoin(record: Y.Map<unknown>, text: Y.Text, at: number, beat: string,
  into: string, glue: string, occurrence: string, displayed = glue, afterBeat?: string): void {
  record.set(NATIVE_JOIN, { into, glue, occurrence, inline: true, ...(afterBeat && { afterBeat }), ...(!displayed && { suppressed: true }) });
  // why: separator edits use the same UTF-16 offsets as native text, including inside a longer separator.
  for (let i = 0; i < displayed.length; i++) {
    text.insertEmbed(at + i, { joinUnit: [beat, occurrence, displayed.charCodeAt(i)] }, {});
  }
}

export function carriedJoinUnits(items: readonly NativeDeltaItem[]) {
  const units = items.flatMap(item => item.separator && item.separatorBeat && !item.folded
    ? [[item.separatorBeat, item.separator]] : []);
  return units.length ? { carriedJoins: units } : {};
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
