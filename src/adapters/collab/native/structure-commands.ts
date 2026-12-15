import { moveBeforeArchived } from "./move-commands.ts";
import * as Y from "yjs";
import { gallerySize } from "../../../core/document/gallery.ts";
import type { GalleryJoinRefusal } from "../../../core/document/gallery.ts";
import { sceneBeforeBeat } from "../../../core/document/scenes.ts";
import { HEADING_MARKER, SCENE_NAME_MAX, startsParagraph } from "../../../core/flow/flow.ts";
import { headingLine } from "../../../core/text/edits.ts";
import { cellLength, projection } from "../../../core/text/runs.ts";
import { copyNativeCompoundInput } from "./compound-input.ts";
import { prepareNativeHeading, writeNativeHeading } from "./heading-commands.ts";
import { nativeCellView, nativeItemLength, nativeTextAllowed } from "./inline.ts";
import type { NativeDeltaItem } from "./inline.ts";
import { nativeRankBetween, NativeRankError } from "./rank.ts";
import { NATIVE_JOIN, SPLIT_FROM, rememberSplitSources, nativeJoinOf, retainNativeSeparator, writeNativeSeparator } from "./join-separators.ts";
import type { NativeJoinValue } from "./join-separators.ts";
import { VISUAL_PREFIX, visualPrefixOf } from "./visual-prefix.ts";
import { carriedJoinUnits, hasInlineJoins, keepSplitStart, originalBeatStart, writeBeatStart, writeInlineJoin } from "./joined-text.ts";
import type { nativeSegmentSpans } from "./reader.ts";
import { transactNativeCommand, transactPreparedNativeCommand } from "./script.ts";
import type { NativeScript } from "./script.ts";
import {
  deleteNativePieces, nativeAvailability, nativeFlowPieces, nativeLiveRange, nativeRangeSnapshot,
  nativeSeparatorWrites, nativeWriteAvailability, planNativeSeparatorEdit
} from "./text-commands.ts";
import type { NativeLiveRange, NativeRefusal, NativeSeparatorEdits, NativeTextRange } from "./text-commands.ts";
import { mintNativeId, nativeWellFormed } from "./values.ts";

export type NativeRowRefusal = NativeRefusal | GalleryJoinRefusal | "taken" | "above" | "stored";

export type NativeSplitOutcome =
  | { readonly kind: "written"; readonly created: string }
  | { readonly kind: "refused"; readonly reason: NativeRowRefusal };

export type NativeRowOutcome =
  | { readonly kind: "written" }
  | { readonly kind: "unchanged" }
  | { readonly kind: "refused"; readonly reason: NativeRowRefusal };

interface ShownRow {
  readonly record: Y.Map<unknown>;
  readonly cuts: readonly Cut[];
  readonly heads: readonly Y.Map<unknown>[];
}

interface Cut { readonly text: Y.Text; readonly from: number; readonly to: number }

const WRITTEN: NativeRowOutcome = Object.freeze({ kind: "written" });
const UNCHANGED = Object.freeze({ kind: "unchanged" } as const);

function refused(reason: NativeRowRefusal): { readonly kind: "refused"; readonly reason: NativeRowRefusal } {
  return Object.freeze({ kind: "refused", reason });
}

function beatId(value: unknown): string | null {
  return nativeWellFormed(value) && value ? value : null;
}

interface ParsedPlace { readonly segment: Y.Map<unknown>; readonly text: Y.Text; readonly spans: NonNullable<ReturnType<typeof nativeSegmentSpans>> }

function parsedPlace(script: NativeScript, key: string, parsed: Map<string, ParsedPlace>): ParsedPlace | null {
  const known = parsed.get(key);
  if (known) return known;
  const segment = script.roots.segments.get(key), text = segment?.get("text"), spans = script.reader.liveSegmentSpans(segment);
  if (!segment || !(text instanceof Y.Text) || !spans) return null;
  const place = { segment, text, spans };
  parsed.set(key, place);
  return place;
}

function boundaryCut(place: ParsedPlace, index: number, heads: Y.Map<unknown>[], cuts: Cut[], withText: boolean, keepBoundary = false): void {
  const span = place.spans[index];
  if (!span) return;
  const boundary = !keepBoundary && span.key?.startsWith("b:") === true;
  if (index === 0 && boundary) heads.push(place.segment);
  // why: Undo needs to restore the owner's start unless a surviving prefix still needs it to locate peer text.
  const base = span.prefixBase ?? (span.rejoinedOwner ? span.items.find(item => item.beatStart === span.rejoinedOwner &&
    typeof item.insert !== "string" && item.insert.joinEnd === true) : undefined);
  const removingOwner = boundary && span.key === "b:" + base?.beatStart && !place.spans[index + 1]?.prefixLead;
  if (withText && base && !removingOwner && span.items.includes(base)) {
    if (boundary && index > 0) cuts.push({ text: place.text, from: span.start - 1, to: span.start });
    let at = span.start;
    for (const item of span.items) {
      const end = at + nativeItemLength(item);
      if (item !== base) cuts.push({ text: place.text, from: at, to: end });
      at = end;
    }
    return;
  }
  cuts.push({ text: place.text, from: boundary && index > 0 ? span.start - 1 : span.start, to: withText ? span.end : span.start });
}

// why: design section 2 and decision 15: a row is found with its record, visual cell, own boundary and every span the
// reader shows for it before any write. Headings and boundaries needed by surviving beats stay in place.
export function nativeRowRemoval(script: NativeScript, beat: string): ShownRow | null {
  const roots = script.roots, record = roots.beats.get(beat), own = script.reader.beatBoundary(beat), places = script.reader.narrationSpans(beat);
  if (!(record instanceof Y.Map) || !(roots.visuals.get(beat) instanceof Y.Text) || !own || !places.includes(own)) return null;
  const cuts: Cut[] = [], heads: Y.Map<unknown>[] = [], parsed = new Map<string, ParsedPlace>(), taken = new Set<string>();
  for (const place of places) {
    const segment = parsedPlace(script, place.segment, parsed);
    const span = segment?.spans[place.span];
    if (!segment || !span) return null;
    taken.add(place.segment + "\u001f" + String(place.span));
    // why: another live beat can lend this row its text without giving up the marker that keeps its Visual visible.
    const key = span.key;
    const shared = key?.startsWith("b:") === true && key !== "b:" + beat && script.reader.beatBoundary(key.slice(2)) !== null;
    boundaryCut(segment, place.span, heads, cuts, true, shared);
  }
  // why: a repeat of the row's own boundary the reader hands to no span list would show the row again once the first
  // goes; only the boundary goes, so its text stays with the row the reader already shows it in
  for (const [key, segment] of parsed) segment.spans.forEach((span, index) => {
    if (span.key === "b:" + beat && !taken.has(key + "\u001f" + String(index))) boundaryCut(segment, index, heads, cuts, false);
  });
  return { record, cuts, heads };
}

function attributesBefore(text: Y.Text, index: number): Record<string, true> {
  let offset = 0;
  for (const item of text.toDelta() as NativeDeltaItem[]) {
    offset += typeof item.insert === "string" ? item.insert.length : 1;
    if (offset < index) continue;
    return Object.fromEntries(Object.entries(item.attributes ?? {}).filter(([, value]) => value === true).map(([key]) => [key, true] as const));
  }
  return {};
}

// why: decision 7: a caret in the row's own span splits there; in recovered text before it, at the own span's start,
// and after it, at its end, so no narration is copied
function splitPoint(script: NativeScript, beat: string, text: Y.Text, index: number) {
  const own = script.reader.beatBoundary(beat), places = script.reader.narrationSpans(beat), parsed = new Map<string, ParsedPlace>();
  const ownAt = own ? places.indexOf(own) : -1, ownPlace = own ? parsedPlace(script, own.segment, parsed) : null, ownSpan = own ? ownPlace?.spans[own.span] : undefined;
  if (!own || ownAt < 0 || !ownPlace || !ownSpan) return null;
  if (text === ownPlace.text && index >= ownSpan.start && index <= ownSpan.end) return { text, index, span: ownSpan };
  const caretAt = places.findIndex(place => {
    const segment = parsedPlace(script, place.segment, parsed), span = segment?.spans[place.span];
    return !!span && segment?.text === text && index >= span.start && index <= span.end;
  });
  if (caretAt < 0) return null;
  return { text: ownPlace.text, index: caretAt < ownAt ? ownSpan.start : ownSpan.end, span: ownSpan };
}

// why: design section 2 and decision 7: a split writes a boundary, a record holding only the parent's rank and an
// empty visual cell, never narration; ties in rank read in stored order, so two splits at once keep narration order
export function splitNativeRow(script: NativeScript, at: NativeTextRange): NativeSplitOutcome {
  const checked = nativeRangeSnapshot(at), unavailable = nativeWriteAvailability(script);
  if (unavailable) return refused(unavailable);
  if (!checked || checked.target.cell !== "narration" || checked.to !== null) return refused("range");
  if (!beatId(checked.target.beat)) return refused("missing");
  return transactNativeCommand(script, () => {
    const live = nativeLiveRange(script, checked);
    return typeof live === "string" ? refused(live) : writeSplit(script, checked.target.beat, live, false);
  });
}

function joinedSplit(script: NativeScript, beat: string, created: string) {
  if (!hasInlineJoins(script.doc)) return undefined;
  const { reader, roots } = script;
  const row = reader.noticeBeat(beat)?.row, members = row && reader.row(row)?.members;
  if (!row || !members) return undefined;
  if (reader.unsafeJoinBoundary(row, true)) return null;
  if (members.length < 2) return undefined;
  const index = members.indexOf(beat);
  if (index < 0) return null;
  const parts: { id: string; key: string; emptySource?: string; items: readonly NativeDeltaItem[]; at: Y.RelativePosition }[] = [];
  for (const id of members.slice(index + 1)) {
    const place = reader.beatBoundary(id), segment = place && roots.segments.get(place.segment);
    const span = place && segment && reader.liveSegmentSpans(segment)?.[place.span], text = segment?.get("text");
    if (!span || span.start === span.end || !(text instanceof Y.Text) || reader.narrationSpans(id).length !== 1) return null;
    const key = created + "p" + parts.length;
    if (roots.beats.has(key) || roots.visuals.has(key) || reader.hasBeatMarker(key)) return null;
    parts.push({ id, key, ...(span.emptySource && { emptySource: span.emptySource }), items: span.items, at: Y.createRelativePositionFromTypeIndex(text, span.start, 0) });
  }
  return () => {
    const tail = writeBeatRecord(script, created, roots.beats.get(beat)?.get("rank"));
    tail.set(SPLIT_FROM, row);
    rememberSplitSources(tail, roots.beats.get(row), parts.map(part => part.id));
    let into = created;
    // why: the original member keeps its Visual. The new beat reads the suffix from the same shared text.
    for (const part of parts) {
      const at = Y.createAbsolutePositionFromRelativePosition(part.at, script.doc);
      if (!at || !(at.type instanceof Y.Text)) throw new Error("Missing joined split position");
      writeBeatStart(at.type, at.index, part.id);
      const origin = part.emptySource ? { emptySource: part.emptySource } : {};
      at.type.insertEmbed(at.index + 1, { b: part.key, ...origin, ...carriedJoinUnits(part.items, part.id) }, {});
      writeBeatStart(at.type, at.index + 2, part.key);
      const member = writeBeatRecord(script, part.key, roots.beats.get(part.id)?.get("rank"));
      member.set(SPLIT_FROM, row);
      member.set(NATIVE_JOIN, { into, glue: "", occurrence: part.key, tailOf: row });
      into = part.key;
    }
  };
}

function writeSplit(script: NativeScript, beat: string, live: NativeLiveRange, deleting: boolean): NativeSplitOutcome {
  const { roots } = script, parent = roots.beats.get(beat);
  if (!(parent instanceof Y.Map)) return refused("missing");
  const at = splitPoint(script, beat, live.text, live.from);
  if (!at) return refused("range");
  const ranked = parent.has("rank"), rank: unknown = parent.get("rank"), created = mintNativeId(script.doc, "r");
  if (ranked && (typeof rank !== "string" || !nativeWellFormed(rank))) return refused("stored");
  if (roots.beats.has(created) || roots.visuals.has(created) || script.reader.hasBeatMarker(created)) return refused("taken");
  const split = joinedSplit(script, beat, created);
  if (split === null) return refused("range");
  let index = at.index;
  if (deleting) {
    for (const piece of live.pieces) {
      if (piece.text === at.text) index -= Math.max(0, Math.min(at.index, piece.until) - piece.from);
    }
    deleteNativePieces(live, 0, nativeCellView(live.items).foldedUnits);
  }
  // why: given the formatting in force at its place, the boundary writes no formatting change of its own that a
  // later undo of that formatting could leave behind
  const attributes = index > 0 ? attributesBefore(at.text, index) : {};
  if (hasInlineJoins(script.doc)) {
    index = keepSplitStart({ ...at.span, text: at.text, from: at.index }, beat, index, parent, attributes);
  }
  at.text.insertEmbed(index, { b: created, ...carriedJoinUnits(live.items) }, attributes);
  writeBeatStart(at.text, index + 1, created, attributes);
  if (split) split();
  else {
    const tail = writeBeatRecord(script, created, ranked ? rank : undefined);
    if (hasInlineJoins(script.doc)) {
      if (visualPrefixOf(parent.get(VISUAL_PREFIX))?.kind === "start") tail.set(SPLIT_FROM, beat);
      rememberSplitSources(tail, parent, []);
    }
  }
  return Object.freeze({ kind: "written", created });
}

function writeBeatRecord({ roots }: NativeScript, beat: string, rank: unknown) {
  const record = new Y.Map<unknown>();
  roots.beats.set(beat, record);
  if (rank !== undefined) record.set("rank", rank);
  roots.visuals.set(beat, new Y.Text());
  return record;
}

export function deleteAndSplitNativeRow(script: NativeScript, selection: NativeTextRange): NativeSplitOutcome | typeof UNCHANGED {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refused(unavailable);
  return transactPreparedNativeCommand(script,
    () => nativeRangeSnapshot(copyNativeCompoundInput(selection) as NativeTextRange), checked => {
      if (!checked?.to || checked.target.cell !== "narration") return refused("range");
      if (!beatId(checked.target.beat)) return refused("missing");
      const live = nativeLiveRange(script, checked);
      if (typeof live === "string") return refused(live);
      if (!live.pieces.some(piece => piece.until > piece.from)) return UNCHANGED;
      return writeSplit(script, checked.target.beat, live, true);
    }, refused, () => true, true);
}

function sameJoin(stored: NativeJoinValue | null, value: NativeJoinValue): boolean {
  return stored?.into === value.into && stored.glue === value.glue;
}

// why: the beat directly above in reading order is the last member of the row above, as the reader reads a join
function rowAbove(script: NativeScript, beat: string) {
  const reader = script.reader;
  let above: string | null = null, firstArchived: string | null = null;
  for (const entry of reader.outline()) {
    if (entry.kind === "heading") { above = null; firstArchived = null; continue; }
    const row = reader.row(entry.id);
    if (row?.fields.beatArchived === true) {
      firstArchived ??= entry.id;
      continue;
    }
    for (const id of row?.members ?? [entry.id]) {
      if (id === beat) return { above, firstArchived };
      above = id;
      firstArchived = null;
    }
  }
  return null;
}

function readJoin(beat: unknown, into: unknown, glue: unknown): { readonly beat: string; readonly value: NativeJoinValue } | null {
  const lower = beatId(beat), upper = beatId(into);
  if (!lower || !upper || !nativeWellFormed(glue) || !nativeTextAllowed(glue)) return null;
  return { beat: lower, value: Object.freeze({ into: upper, glue }) };
}

// why: design section 2: a join sets `joined` on the lower beat, naming the beat directly above as the person saw it;
// when that is no longer the beat directly above, the command refuses rather than join another row
export function joinNativeRow(script: NativeScript, beat: string, into: string, glue: string): NativeRowOutcome {
  const checked = readJoin(beat, into, glue), unavailable = nativeWriteAvailability(script);
  if (unavailable) return refused(unavailable);
  if (!checked) return refused("text");
  let outcome: NativeRowOutcome = refused("missing");
  transactNativeCommand(script, () => {
    const lower = nativeRowRemoval(script, checked.beat);
    if (!lower || !nativeRowRemoval(script, checked.value.into)) return;
    const placement = rowAbove(script, checked.beat);
    if (placement?.above !== checked.value.into) { outcome = refused("above"); return; }
    if (sameJoin(nativeJoinOf(lower.record), checked.value)) { outcome = UNCHANGED; return; }
    const inline = hasInlineJoins(script.doc);
    const boundary = inline && script.reader.beatBoundary(checked.beat);
    const segment = boundary && script.roots.segments.get(boundary.segment);
    const spans = segment ? script.reader.liveSegmentSpans(segment) : null;
    const start = boundary && spans?.[boundary.span];
    const storage = segment && segment.get("text");
    if (inline) {
      if (!start || !(storage instanceof Y.Text)) { outcome = refused("stored"); return; }
      const marker = start.prefixBase ?? start.items.find(item => item.beatStart === checked.beat);
      if (!marker || !originalBeatStart(storage, marker, checked.beat)) {
        outcome = refused("stored");
        return;
      }
    }
    const gallery = script.galleryOwnership?.join(checked.value.into, checked.beat)
      ?? script.reader.joinGalleryRefusal(checked.value.into, checked.beat);
    if (typeof gallery === "string") { outcome = refused(gallery); return; }
    const spoken = (id: string) => !!script.reader.noticeBeat(id)?.narration.some(run => run.atom || run.text);
    const carrier = spoken(checked.beat) ? null : script.reader.row(checked.beat)?.members.slice(1).find(spoken);
    const record = carrier ? script.roots.beats.get(carrier) : null, carried = nativeJoinOf(record);
    const upper = inline && script.reader.noticeBeat(checked.value.into);
    const showGlue = upper && script.reader.row(upper.row)?.narration.length && (carrier || spoken(checked.beat));
    if (placement.firstArchived && moveBeforeArchived(script, checked.beat, placement.firstArchived).kind !== "written") {
      outcome = refused("above");
      return;
    }
    gallery?.();
    const occurrence = mintNativeId(script.doc, "j");
    if (start && storage instanceof Y.Text) {
      if (start.prefixBase && showGlue && checked.value.glue) writeBeatStart(storage, start.start, checked.beat, {}, true);
      // why: a peer's first letters can be displayed on the Visual but stored just before its own boundary.
      const lead = boundary ? spans?.[boundary.span - 1] : undefined;
      const at = lead?.prefixLead === checked.beat && lead.items.some(item => !item.folded && !item.separator)
        ? lead.start : start.start;
      writeInlineJoin(lower.record, storage, at, checked.beat, checked.value.into, checked.value.glue, occurrence,
        showGlue ? checked.value.glue : "");
      outcome = WRITTEN;
      return;
    }
    lower.record.set(NATIVE_JOIN, { ...checked.value, occurrence });
    // why: the reader puts a member's separator only before text, so an empty lower beat passes the glue to the
    // first member of its row that has text, as standalone glues the joined row's text
    if (record instanceof Y.Map && carried) writeNativeSeparator(record, carried, false, checked.value.glue);
    outcome = WRITTEN;
  });
  return outcome;
}

export function unjoinNativeRow(script: NativeScript, beat: string): NativeRowOutcome {
  const id = beatId(beat), unavailable = nativeWriteAvailability(script);
  if (unavailable) return refused(unavailable);
  if (!id) return refused("missing");
  let outcome: NativeRowOutcome = refused("missing");
  transactNativeCommand(script, () => {
    const row = nativeRowRemoval(script, id);
    if (!row) return;
    if (!row.record.has(NATIVE_JOIN)) { outcome = UNCHANGED; return; }
    // why: Unjoin hides the old occurrence. Concurrent Undo can then reveal its original units only once.
    row.record.delete(NATIVE_JOIN);
    outcome = WRITTEN;
  });
  return outcome;
}

// why: the list is copied by index from one read of its length, so no iterator or getter of the caller's runs
// during the command, and a getter that throws is a plain refusal
function readIds(beats: readonly string[]): string[] | null {
  try {
    if (!Array.isArray(beats)) return null;
    const list: readonly unknown[] = beats, length = list.length, copied: unknown[] = [];
    for (let index = 0; index < length; index++) copied.push(list[index]);
    const ids: string[] = [];
    for (const value of copied) {
      const id = beatId(value);
      if (!id) return null;
      if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  } catch { return null; }
}

function merged(cuts: readonly Cut[]): Map<Y.Text, [number, number][]> {
  const byText = new Map<Y.Text, [number, number][]>();
  for (const cut of cuts) if (cut.to > cut.from) byText.set(cut.text, [...byText.get(cut.text) ?? [], [cut.from, cut.to]]);
  for (const [text, ranges] of byText) {
    const joined: [number, number][] = [];
    for (const [from, to] of ranges.sort((left, right) => left[0] - right[0])) {
      const last = joined.at(-1);
      if (last && from <= last[1]) last[1] = Math.max(last[1], to); else joined.push([from, to]);
    }
    byText.set(text, joined);
  }
  return byText;
}

function eraseCuts(cuts: ReturnType<typeof merged>): void {
  for (const [text, ranges] of cuts) for (const [from, to] of ranges.reverse()) text.delete(from, to - from);
}

function headingPrefix(script: NativeScript, beat: string, length: number) {
  const pieces = nativeFlowPieces(script, beat, false, 0, length);
  if (!pieces) return null;
  const edits: NativeSeparatorEdits = new Map();
  if (planNativeSeparatorEdit(script, edits, beat, false, 0, length, false) === null) return null;
  const writes = nativeSeparatorWrites(edits);
  if (!writes) return null;
  // why: consuming the last word on the left must not hide a separator that belongs to the remaining narration
  const seam = script.reader.projectedSeams(beat, false).find(item => item.start <= length && length < item.end);
  if (seam) {
    const record = script.roots.beats.get(seam.member), join = nativeJoinOf(record);
    if (!record || !join) return null;
    writes.push(() => retainNativeSeparator(record, join, false, "left"));
  }
  return { cuts: pieces.map(({ text, from, until }) => ({ text, from, to: until })), writes };
}

function blankBeatAvailable(script: NativeScript, id: string): boolean {
  const { roots, reader } = script, key = "b:" + id;
  return !roots.beats.has(id) && !roots.visuals.has(id) && !roots.segments.has(key) &&
    !roots.order.toArray().includes(key) && !reader.hasBeatMarker(id);
}

function writeBlankBeat(script: NativeScript, id: string, rank: string): void {
  const { roots } = script, key = "b:" + id, segment = new Y.Map<unknown>();
  roots.segments.set(key, segment);
  segment.set("head", { b: id });
  const text = new Y.Text();
  segment.set("text", text);
  writeBeatStart(text, 0, id);
  roots.order.push([key]);
  writeBeatRecord(script, id, rank);
}

type NativeMarkdownHeadingOutcome =
  | { readonly kind: "written"; readonly beat: string; readonly offset: number; readonly consumed: number;
      readonly heading?: string; readonly notice?: string }
  | { readonly kind: "unchanged" }
  | { readonly kind: "refused"; readonly reason: NativeRowRefusal | "rank" };

export function finalizeNativeHeading(script: NativeScript, beat: string, offset: number, enter: boolean): NativeMarkdownHeadingOutcome {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refused(unavailable);
  return transactPreparedNativeCommand(script, () => null, () => {
    const { doc, reader, roots } = script, shown = reader.row(beat);
    if (!shown) return refused("missing");
    const snapshot = reader.document(), index = snapshot.rows.findIndex(row => row.id === beat);
    if (!startsParagraph(snapshot, index) || !projection(shown.narration).startsWith(HEADING_MARKER)) return UNCHANGED;
    if (!Number.isInteger(offset) || offset < 0 || offset > cellLength(shown.narration)) return refused("range");
    const follower = snapshot.rows[index + 1], runOn = !!follower && !startsParagraph(snapshot, index + 1);
    const { name, restStart, notice } = headingLine(shown.narration, HEADING_MARKER, SCENE_NAME_MAX, enter ? offset : null, runOn);
    const length = cellLength(shown.narration), count = restStart ?? HEADING_MARKER.length;
    const prefix = headingPrefix(script, beat, count);
    if (!prefix) return refused("range");
    if (restStart === undefined) {
      eraseCuts(merged(prefix.cuts));
      for (const write of prefix.writes) write();
      return { kind: "written", beat, offset: Math.max(0, offset - count), consumed: count, ...(notice && { notice }) };
    }
    const remove = restStart === length && !cellLength(shown.visual) && !gallerySize(shown.fields)
      && !shown.members.some(id => script.galleryOwnership?.occupied(id));
    const removed: ShownRow[] = [];
    if (remove) for (const id of shown.members) {
      const row = nativeRowRemoval(script, id);
      if (!row) return refused("missing");
      removed.push(row);
    }
    const existing = sceneBeforeBeat(snapshot, beat);
    const next = follower && !sceneBeforeBeat(snapshot, follower.id) ? follower.id : null;
    const blank = remove && !next ? mintNativeId(doc, "r") : null;
    const precedingBlank = existing ? mintNativeId(doc, "r") + "-before" : null;
    if (blank && !blankBeatAvailable(script, blank) || precedingBlank && !blankBeatAvailable(script, precedingBlank)) return refused("taken");
    const heading = prepareNativeHeading(script, beat, mintNativeId(doc, "h"), name);
    if (typeof heading === "string") return { kind: "refused", reason: heading };
    let blankRank: string | null, precedingRank: string | null;
    try {
      blankRank = blank ? nativeRankBetween(heading.rank, heading.gap.after) : null;
      precedingRank = precedingBlank ? nativeRankBetween(heading.gap.before, heading.rank) : null;
    } catch (error) {
      if (error instanceof NativeRankError) return { kind: "refused", reason: "rank" };
      throw error;
    }
    const ranges = merged(remove ? removed.flatMap(row => row.cuts) : prefix.cuts);
    const at = heading.at;
    const shifted = at === null ? null : at - (ranges.get(heading.text) ?? [])
      .reduce((length, [start, end]) => length + Math.max(0, Math.min(at, end) - start), 0);
    if (remove) for (const id of shown.members) script.galleryOwnership?.removal(id)();
    eraseCuts(ranges);
    for (const row of removed) for (const segment of row.heads) segment.delete("head");
    if (!remove) for (const write of prefix.writes) write();
    writeNativeHeading(script, { ...heading, at: shifted });
    if (blank && blankRank) writeBlankBeat(script, blank, blankRank);
    if (precedingBlank && precedingRank) writeBlankBeat(script, precedingBlank, precedingRank);
    const landing = remove ? blank ?? next ?? beat : beat;
    roots.beats.get(landing)?.delete("paragraphStart");
    return { kind: "written", beat: landing, offset: 0, consumed: count, heading: heading.id };
  }, refused, () => true);
}

// why: design decision 4: removing a row deletes the narration the reader shows for it with its boundary, or its
// segment's head key; its record and visual cell stay, so a removal's undo brings back what others wrote there unseen
export function removeNativeRows(script: NativeScript, beats: readonly string[]): NativeRowOutcome {
  const ids = readIds(beats), unavailable = nativeWriteAvailability(script);
  if (unavailable) return refused(unavailable);
  if (!ids) return refused("missing");
  if (!ids.length) return UNCHANGED;
  let outcome: NativeRowOutcome = refused("missing");
  transactNativeCommand(script, () => {
    const rows: ShownRow[] = [];
    for (const id of ids) {
      const row = nativeRowRemoval(script, id);
      if (!row) return;
      rows.push(row);
    }
    if (script.galleryOwnership) for (const id of ids) script.galleryOwnership.removal(id)();
    eraseCuts(merged(rows.flatMap(row => row.cuts)));
    for (const segment of new Set(rows.flatMap(row => row.heads))) segment.delete("head");
    outcome = WRITTEN;
  });
  return outcome;
}
