import * as Y from "yjs";
import { FLOW_REFUSALS, SCENE_NAME_MAX } from "../../../core/flow/flow.ts";
import { isTypedCuePrefix } from "../../../core/text/cues.ts";
import { firstReplacementMarks, replacementInsert, sliceCell } from "../../../core/text/edits.ts";
import { CUE_LINE_RE, cellLength, isCueRun, OBJ, projection } from "../../../core/text/runs.ts";
import type { Marks, Run } from "../../../core/text/runs.ts";
import { copyNativeCompoundInput } from "./compound-input.ts";
import { noteNewNativeLabels, planNativeBrollEdit } from "./broll-edit.ts";
import { readReplaceAllRanges } from "./replace-all-input.ts";
import type { NativeReplaceAllRange } from "./replace-all-input.ts";
import { nativeCellView, nativeLeftAt, nativeShownSpan, nativeStoredOffset, nativeTextAllowed, prepareNativeRuns, writeNativeRuns } from "./inline.ts";
import type { NativeCellView, NativeDeltaItem, NativeLeft, NativePreparedRun } from "./inline.ts";
import { nativeJoinOf, retainNativeSeparator, writeNativeSeparator } from "./join-separators.ts";
import type { NativeJoinValue } from "./join-separators.ts";
import type { nativeSegmentSpans } from "./reader.ts";
import { throwNativeFailures, transactPreparedNativeCommand } from "./script.ts";
import type { NativeEditingScript, NativeRangeData } from "./script.ts";
import { decodeNativeValue, encodeNativeValue, nativeWellFormed, recordBag, sameNativeValue } from "./values.ts";

export type NativeTextTarget = NativeRangeData["target"];

export interface NativeEditStamp {
  readonly by: string;
  readonly at: string;
}

export interface NativeTextRange {
  readonly target: NativeTextTarget;
  readonly from: Y.RelativePosition;
  readonly to: Y.RelativePosition;
  readonly seen?: readonly (readonly [number, number])[];
}

export interface NativeUndoPoint {
  readonly target: NativeTextTarget;
  readonly offset: number;
  readonly separator?: { readonly row: string; readonly offset: number };
}

export interface NativeUndoSelection {
  readonly anchor: NativeUndoPoint;
  readonly head: NativeUndoPoint;
}

export type NativeUndoSelectionInput = NativeTextRange | {
  readonly anchor: NativeTextRange;
  readonly head: NativeTextRange;
};

type PlainPosition = NativeRangeData["from"];
type PlainId = PlainPosition["type"];

interface UndoEndpoint {
  readonly target: NativeTextTarget;
  readonly position: PlainPosition;
  readonly separator?: {
    readonly row: string;
    readonly member: string;
    readonly offset: number;
    readonly join: NativeJoinValue;
  };
}

export interface NativeUndoAnchor {
  readonly anchor: UndoEndpoint;
  readonly head: UndoEndpoint;
}

export type NativeRefusal = "missing" | "range" | "text" | "busy" | "closed" | "full" | typeof FLOW_REFUSALS.sceneName;

export type NativeAnchoring =
  | { readonly kind: "anchored"; readonly range: NativeTextRange }
  | { readonly kind: "refused"; readonly reason: NativeRefusal };

export type NativeCommitOutcome =
  | { readonly kind: "written"; readonly stray?: true; readonly caretShift?: number | undefined; readonly caret?: Y.RelativePosition; readonly selection?: readonly [Y.RelativePosition | null, Y.RelativePosition | null] }
  | { readonly kind: "unchanged" }
  | { readonly kind: "recovery"; readonly reason: NativeRefusal; readonly runs: readonly Run[] };

export type NativeTitleOutcome =
  | { readonly kind: "written"; readonly caret?: Y.RelativePosition; readonly selection?: readonly [Y.RelativePosition | null, Y.RelativePosition | null] }
  | { readonly kind: "unchanged" }
  | { readonly kind: "refused"; readonly reason: NativeRefusal };

interface LiveCell {
  readonly prefixLead?: string;
  readonly prefixBase?: NativeDeltaItem;
  readonly text: Y.Text;
  readonly start: number;
  readonly end: number;
  readonly items: readonly NativeDeltaItem[];
}

type ParsedTextSegments = Map<string, { text: Y.Text; spans: NonNullable<ReturnType<typeof nativeSegmentSpans>> }>;

const WRITTEN = Object.freeze({ kind: "written" } as const);
const UNCHANGED = Object.freeze({ kind: "unchanged" } as const);

export type NativeTextPlacement = readonly [number | null, number | null, cue?: true];

export interface NativeLivePiece {
  readonly prefixLead?: string;
  readonly prefixBase?: NativeDeltaItem;
  readonly text: Y.Text;
  readonly start: number;
  readonly items: readonly NativeDeltaItem[];
  readonly from: number;
  readonly until: number;
}

export interface NativeLiveRange extends NativeLivePiece { readonly pieces: readonly NativeLivePiece[] }

export function nativeAvailability(script: NativeEditingScript): "busy" | "closed" | null {
  if (script.busy()) return "busy";
  throwNativeFailures(script);
  return script.closed() || script.reader.isClosed() ? "closed" : null;
}

export function nativeWriteAvailability(script: NativeEditingScript): "busy" | "closed" | "full" | null {
  return nativeAvailability(script) ?? script.sizeRefusal?.() ?? null;
}

function isPlainCell(cell: NativeTextTarget["cell"]): boolean {
  return cell === "name" || cell === "title";
}

function liveCells(script: NativeEditingScript, target: NativeTextTarget, segments: ParsedTextSegments = new Map()): LiveCell[] {
  if (target.cell === "title") {
    if (target.beat !== "") return [];
    const title = script.roots.meta.get("title");
    if (!(title instanceof Y.Text)) return [];
    const value = title.toString();
    return value.length === title.length ? [{ text: title, start: 0, end: title.length, items: [{ insert: value }] }] : [];
  }
  if ("strandCells" in script) return script.strandCells(target.beat, target.cell);
  if (target.cell === "name") {
    const cell = script.roots.names.get(target.beat);
    if (!(cell instanceof Y.Text) || !script.reader.headingBoundary(target.beat, false)) return [];
    const name = cell.toString();
    return name.length === cell.length ? [{ text: cell, start: 0, end: cell.length, items: [{ insert: name }] }] : [];
  }
  const places = script.reader.narrationSpans(target.beat);
  if (!places.length) return [];
  if (target.cell === "visual") {
    return script.reader.beatBoundary(target.beat) ? [...script.reader.visualCells(target.beat)] : [];
  }
  const cells: LiveCell[] = [], own = script.reader.beatBoundary(target.beat);
  for (const place of places) {
    let segment = segments.get(place.segment);
    if (!segment) {
      const record = script.roots.segments.get(place.segment), text = record?.get("text"), spans = script.reader.liveSegmentSpans(record);
      if (!(text instanceof Y.Text) || !spans) return [];
      segment = { text, spans };
      segments.set(place.segment, segment);
    }
    const span = segment.spans[place.span];
    if (!span) return [];
    if (span.start === span.end && place !== own) continue;
    cells.push({ text: segment.text, start: span.start, end: span.end, items: span.items,
      ...(span.prefixLead && { prefixLead: span.prefixLead }), ...(span.prefixBase && { prefixBase: span.prefixBase }) });
  }
  return cells;
}

export function nativeBeatCells(script: NativeEditingScript, beat: string, visual: boolean): readonly LiveCell[] {
  return liveCells(script, { beat, cell: visual ? "visual" : "narration" });
}

function readTarget(target: NativeTextTarget): NativeTextTarget | null {
  try {
    const beat: unknown = target.beat, cell: unknown = target.cell;
    return nativeWellFormed(beat) && (cell === "narration" || cell === "visual" || cell === "name" || cell === "title" && beat === "")
      ? Object.freeze({ beat, cell }) : null;
  } catch { return null; }
}

const authoredRanges = new WeakMap<Y.Doc, WeakMap<NativeTextRange, NativeUndoAnchor>>();
const capturedComments = new WeakMap<readonly NativeTextRange[], { readonly doc: Y.Doc; readonly row: string }>();
const pendingBeatEnds = new WeakMap<NativeTextRange, PlainPosition | null>();

function shownPosition(cells: readonly LiveCell[], offset: number, name: boolean, views?: Map<readonly NativeDeltaItem[], NativeCellView>) {
  for (const [part, cell] of cells.entries()) {
    const view = name ? null : views?.get(cell.items) ?? nativeCellView(cell.items);
    if (view) views?.set(cell.items, view);
    const size = view?.length ?? cell.end - cell.start;
    if (offset > size || offset === size && part + 1 < cells.length && cell.items.at(-1)?.attributes?.visualJoin) {
      offset -= size;
      continue;
    }
    if (splitsPair(view?.text ?? storedText(cell.items), offset)) return null;
    return { text: cell.text, index: cell.start + (view ? nativeStoredOffset(view, offset) : offset), part, offset, cell, view };
  }
  return null;
}

export function nativeFlowPieces(script: NativeEditingScript, row: string, name: boolean, from: number, to: number, visual = false): NativeLivePiece[] | null {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from) return null;
  const at = (offset: number, right = false) => name ? { beat: row, offset }
    : script.reader.projectedCaret(row, offset, visual, right);
  const firstPoint = at(from, true), lastPoint = from === to ? firstPoint : at(to);
  if (!firstPoint || !lastPoint) return null;
  const order = firstPoint.beat === lastPoint.beat ? [firstPoint.beat] :
    script.reader.rowMembers(row).map(member => member.id);
  const start = order.indexOf(firstPoint.beat), end = order.indexOf(lastPoint.beat);
  if (start < 0 || end < start) return null;
  const pieces: NativeLivePiece[] = [];
  for (const [index, id] of order.slice(start, end + 1).entries()) {
    const cells = liveCells(script, { beat: id, cell: name ? "name" : visual ? "visual" : "narration" });
    let first = shownPosition(cells, index === 0 ? firstPoint.offset : 0, name);
    const length = index === end - start ? lastPoint.offset : cells.reduce((sum, cell) => sum + nativeCellView(cell.items).length, 0);
    let last = shownPosition(cells, length, name);
    if (first?.cell.prefixLead && first.offset === first.view?.length && from === to) {
      const next = cells[first.part + 1];
      if (next) {
        const view = nativeCellView(next.items);
        first = last = { ...first, cell: next, part: first.part + 1, index: next.start + nativeStoredOffset(view, 0), view, offset: 0 };
      }
    }
    if (!first || !last) return null;
    const selected = livePieces(cells, first.part, last.part, first.index, last.index);
    pieces.push(...(visual || selected.some(piece => piece.items.some(item => item.beatStart)) ? selected.flatMap(piece => visiblePieces(piece)) : selected));
  }
  return pieces;
}

function livePieces(cells: readonly LiveCell[], first: number, last: number, from: number, to: number): NativeLivePiece[] {
  return cells.slice(first, last + 1).map((cell, index) => ({
    text: cell.text, start: cell.start, items: cell.items,
    ...(cell.prefixLead && { prefixLead: cell.prefixLead }), ...(cell.prefixBase && { prefixBase: cell.prefixBase }),
    from: index === 0 ? from : cell.start, until: index === last - first ? to : cell.end
  }));
}

function visiblePieces(piece: NativeLivePiece, view = nativeCellView(piece.items)): NativeLivePiece[] {
  const folded = view.foldedUnits;
  if (!folded) return [piece];
  const split: NativeLivePiece[] = [];
  let from = piece.from;
  for (const offset of folded) {
    const at = piece.start + offset;
    if (at < from || at >= piece.until) continue;
    split.push({ ...piece, from, until: at });
    from = at + 1;
  }
  split.push({ ...piece, from });
  return split;
}

function storedText(items: readonly NativeDeltaItem[]): string {
  return items.map(item => typeof item.insert === "string" ? item.insert : OBJ).join("");
}

function splitsPair(text: string, at: number): boolean {
  return at > 0 && at < text.length && /[\ud800-\udbff]/.test(text.charAt(at - 1)) && /[\udc00-\udfff]/.test(text.charAt(at));
}

export function anchorNativeText(script: NativeEditingScript, target: NativeTextTarget, from: number, to = from,
  purpose?: "buffered-typing", views?: Map<readonly NativeDeltaItem[], NativeCellView>): NativeAnchoring {
  const unavailable = nativeAvailability(script);
  if (unavailable) return { kind: "refused", reason: unavailable };
  const checked = readTarget(target);
  if (!checked) return { kind: "refused", reason: "range" };
  let cells = liveCells(script, checked);
  if (!cells.length && checked.cell === "narration" && "strandCells" in script) {
    script.mendNarration(checked.beat);
    cells = liveCells(script, checked);
  }
  if (!cells.length) return { kind: "refused", reason: "missing" };
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from) return { kind: "refused", reason: "range" };
  const plain = isPlainCell(checked.cell);
  const first = shownPosition(cells, from, plain, views), last = from === to ? first : shownPosition(cells, to, plain, views);
  if (!first || !last) return { kind: "refused", reason: "range" };
  const atEnd = !plain && "strandCells" in script && from === to && first.part === cells.length - 1 && first.index === first.cell.end;
  const anchor = undoEndpoint(checked, first.text, first.index, atEnd ? -1 : 0);
  const head = from === to ? anchor : undoEndpoint(checked, last.text, last.index, -1);
  const coords = { target: checked, from: anchor.position, to: head.position };
  // why: edit commands still need to know whether original text survived a stale range
  const range = Object.freeze(from === to ? coords : {
    ...coords, seen: Object.freeze([...Y.decodeStateVector(Y.encodeStateVector(script.doc))].map(pair => Object.freeze(pair)))
  });
  let authored = authoredRanges.get(script.doc);
  if (!authored) { authored = new WeakMap(); authoredRanges.set(script.doc, authored); }
  authored.set(range, { anchor, head });
  if (purpose === "buffered-typing" && checked.cell === "narration" && from === to && cells.length === 1) {
    const { text, cell, index } = first;
    // why: a terminal caret needs a left anchor so it cannot follow a later append to the segment
    const beatEnd = cell.end === text.length ? index === cell.end ? undoEndpoint(checked, text, cell.end, -1).position : null
      : index === cell.end ? anchor.position : undoEndpoint(checked, text, cell.end, 0).position;
    pendingBeatEnds.set(range, beatEnd);
  }
  return { kind: "anchored", range };
}

export function captureNativeCommentRanges(script: NativeEditingScript, row: string, visual: boolean, from: number, to: number): readonly NativeTextRange[] | null {
  if (nativeAvailability(script) || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || from >= to) return null;
  const first = script.reader.projectedCaret(row, from, visual, true), last = script.reader.projectedCaret(row, to, visual);
  const members = script.reader.rowMembers(row);
  if (!first || !last || members[0]?.id !== row) return null;
  const start = members.findIndex(member => member.id === first.beat), end = members.findIndex(member => member.id === last.beat);
  if (start < 0 || end < start) return null;
  const ranges: NativeTextRange[] = [];
  for (const { id } of members.slice(start, end + 1)) {
    const cell = visual ? "visual" : "narration";
    const left = id === first.beat ? first.offset : 0;
    const right = id === last.beat ? last.offset : nativeBeatCells(script, id, visual)
      .reduce((sum, part) => sum + nativeCellView(part.items).length, 0);
    const result = anchorNativeText(script, { beat: id, cell }, left, right);
    if (result.kind === "refused") return null;
    ranges.push(result.range);
  }
  if (!ranges.some(range => range.from !== range.to)) return null;
  capturedComments.set(ranges, { doc: script.doc, row });
  return Object.freeze(ranges);
}

export function isCapturedNativeComment(script: NativeEditingScript, ranges: readonly NativeTextRange[], row: string | null): boolean {
  const captured = capturedComments.get(ranges);
  return captured?.doc === script.doc && captured.row === row;
}

export function anchorNativeCell(script: NativeEditingScript, target: NativeTextTarget): NativeAnchoring {
  const checked = readTarget(target);
  if (!checked) return { kind: "refused", reason: "range" };
  const plain = isPlainCell(checked.cell);
  const length = liveCells(script, checked).reduce((sum, cell) => sum + (plain ? cell.end - cell.start : nativeCellView(cell.items).length), 0);
  return anchorNativeText(script, checked, 0, length);
}

function undoEndpoint(target: NativeTextTarget, text: Y.Text, index: number, assoc: number): UndoEndpoint {
  const { type, item } = Y.createRelativePositionFromTypeIndex(text, index, assoc) as PlainPosition;
  return { target, position: Object.freeze({
    type: Object.freeze({ client: type.client, clock: type.clock }),
    item: item && Object.freeze({ client: item.client, clock: item.clock }), tname: null, assoc
  }) };
}

function refuse(reason: NativeRefusal, runs: readonly Run[]): NativeCommitOutcome {
  return Object.freeze({ kind: "recovery", reason, runs });
}

interface EncodedStamp { readonly by: string; readonly at: string }

function minuteTimestamp(at: string): string {
  const time = Date.parse(at);
  return Number.isFinite(time) ? new Date(Math.floor(time / 60_000) * 60_000).toISOString() : at;
}

export function encodeNativeEditStamp(stamp: NativeEditStamp | undefined): EncodedStamp | null | undefined {
  if (stamp === undefined) return undefined;
  try {
    const by: unknown = stamp.by, at: unknown = stamp.at;
    return typeof by === "string" && typeof at === "string"
      ? { by: encodeNativeValue(by), at: encodeNativeValue(minuteTimestamp(at)) } : null;
  } catch { return null; }
}

function sameStamp(stored: unknown, stamp: EncodedStamp): boolean {
  if (!recordBag(stored) || stored.by !== stamp.by) return false;
  if (stored.at === stamp.at) return true;
  const previous = decodeNativeValue(stored.at)?.value;
  return typeof previous === "string" && encodeNativeValue(minuteTimestamp(previous)) === stamp.at;
}

export function writeNativeEditStamp(script: NativeEditingScript, beat: string, stamp: EncodedStamp): void {
  if ("strandCells" in script) {
    const value = encodeNativeValue({ updatedAt: decodeNativeValue(stamp.at)?.value, updatedBy: decodeNativeValue(stamp.by)?.value });
    if (script.roots.edited.get(beat) !== value) script.roots.edited.set(beat, value);
    return;
  }
  if (!sameStamp(script.roots.edited.get(beat), stamp)) script.roots.edited.set(beat, stamp);
}

const wholeNumber = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

type IdsRead = Map<object, PlainId | undefined>;

function plainId(value: unknown, read: IdsRead): PlainId | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object") return undefined;
  if (read.has(value)) return read.get(value);
  const source = value as Readonly<Record<string, unknown>>, client = source.client, clock = source.clock;
  const id = wholeNumber(client) && wholeNumber(clock) ? Object.freeze({ client, clock }) : undefined;
  read.set(value, id);
  return id;
}

// why: each field is read once into plain data before Yjs sees it; every native text cell is nested, so a root-named
// position cannot match one and would make Yjs create an unknown root in doc.share when resolved
function plainPosition(value: unknown, assoc: number, read: IdsRead): PlainPosition | null {
  if (!value || typeof value !== "object") return null;
  const source = value as Readonly<Record<string, unknown>>, type = plainId(source.type, read), item = plainId(source.item, read);
  const tname = source.tname, association = source.assoc;
  if (!type || item === undefined || association !== assoc || (tname !== null && tname !== undefined)) return null;
  return Object.freeze({ type, tname: null, item, assoc });
}

const NO_SEEN: ReadonlyMap<number, number> = new Map();

function seenOf(value: unknown): ReadonlyMap<number, number> | null {
  if (!Array.isArray(value)) return null;
  const seen = new Map<number, number>();
  for (const pair of value as readonly unknown[]) {
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    const client: unknown = pair[0], clock: unknown = pair[1];
    if (!wholeNumber(client) || !wholeNumber(clock) || seen.has(client)) return null;
    seen.set(client, clock);
  }
  return seen;
}

function resolve(position: PlainPosition, doc: Y.Doc): Y.AbsolutePosition | null {
  try { return Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(position), doc); } catch { return null; }
}

export function resolveNativeTextPoint(script: NativeEditingScript, point: unknown, assoc: 0 | -1, liveUnit = false): Y.AbsolutePosition | null {
  if (assoc !== 0 && assoc !== -1) return null;
  try {
    const checked = plainPosition(point, assoc, new Map());
    return checked && (!liveUnit || checked.item && !unitGone(checked, script.doc)) ? resolve(checked, script.doc) : null;
  } catch { return null; }
}

// why: a deleted unit resolves to the same index from either side, a live one does not; public API only
function unitGone(position: PlainPosition, doc: Y.Doc): boolean {
  if (!position.item) return false;
  const here = resolve(position, doc), other = resolve({ ...position, assoc: position.assoc === -1 ? 0 : -1 }, doc);
  return !!here && !!other && here.index === other.index;
}

// why: a range is read once into plain data, so a caller's later change to it, or a getter, cannot alter what the
// command checked
export function nativeRangeSnapshot(range: NativeTextRange): NativeRangeData | null {
  try {
    const target: unknown = range.target, from: unknown = range.from, to: unknown = range.to, seen = to === from ? NO_SEEN : seenOf(range.seen);
    if (!target || typeof target !== "object" || !seen) return null;
    const checked = readTarget(target as NativeTextTarget);
    if (!checked) return null;
    const read: IdsRead = new Map(), start = plainPosition(from, 0, read) ?? (to === from ? plainPosition(from, -1, read) : null), end = to === from ? null : plainPosition(to, -1, read);
    if (!start || (to !== from && !end)) return null;
    return Object.freeze({ target: checked, from: start, to: end, seen });
  } catch { return null; }
}

// why: when a peer deleted both end units, the selection still holds what it held: it collapses only if no unit
// alive between the ends existed when it was anchored, so surviving text is covered and later typing alone is not
function heldAlive(text: Y.Text, from: number, to: number, seen: ReadonlyMap<number, number>): boolean {
  for (let index = from; index < to; index++) {
    const item = Y.createRelativePositionFromTypeIndex(text, index, 0).item;
    if (item && item.clock < (seen.get(item.client) ?? 0)) return true;
  }
  return false;
}

// why: called inside the command's own transaction, so what it checked is what the command writes to; a stale range
// covers text a peer typed inside it
export function nativeLiveRange(script: NativeEditingScript, range: NativeRangeData): NativeLiveRange | NativeRefusal {
  const cells = liveCells(script, range.target);
  if (!cells.length) return "missing";
  const from = resolve(range.from, script.doc), to = range.to ? resolve(range.to, script.doc) : from;
  if (!from || !to) return "range";
  const contains = (cell: LiveCell, at: Y.AbsolutePosition): boolean =>
    at.type === cell.text && at.index >= cell.start && at.index <= cell.end && !splitsPair(storedText(cell.items), at.index - cell.start);
  const first = cells.findIndex(cell => contains(cell, from)), last = cells.findIndex(cell => contains(cell, to));
  if (first < 0 || last < first || (first === last && to.index < from.index)) return "range";
  let pieces = livePieces(cells, first, last, from.index, to.index);
  if (range.to && unitGone(range.from, script.doc) && unitGone(range.to, script.doc)
    && !pieces.some(piece => heldAlive(piece.text, piece.from, piece.until, range.seen))) {
    const firstPiece = pieces[0];
    if (firstPiece) pieces = [{ ...firstPiece, until: firstPiece.from }];
  }
  const primary = pieces[0];
  return primary ? { ...primary, pieces } : "range";
}

export function nativeMovedCommentRange(script: NativeEditingScript, range: NativeRangeData): {
  readonly beat: string; readonly pieces: readonly NativeLivePiece[];
} | null {
  const { cell } = range.target;
  if (!range.to || (cell !== "narration" && cell !== "visual")) return null;
  const from = resolve(range.from, script.doc), to = resolve(range.to, script.doc);
  if (!from || !to) return null;
  const owner = cell === "narration" ? script.reader.narrationOwner(from.type, from.index, 0)
    : script.reader.visualOwner(from.type, from.index, 0);
  if (!owner) return null;
  const cells = liveCells(script, { beat: owner.beat, cell });
  const start = cells.findIndex(part => part.text === from.type && part.start <= from.index && from.index < part.end);
  if (start < 0) return null;
  const end = cells.findIndex((part, i) => i >= start && part.text === to.type && part.start <= to.index && to.index <= part.end);
  if (end < 0) {
    const tail = cell === "narration" ? script.reader.narrationOwner(to.type, to.index, -1)
      : script.reader.visualOwner(to.type, to.index, -1);
    if (!tail) return null;
    const headRow = script.reader.rowMembers(owner.beat)[0]?.id, tailRow = script.reader.rowMembers(tail.beat)[0]?.id;
    const rows = script.reader.rows();
    const headAt = rows.findIndex(row => row.id === headRow), tailAt = rows.findIndex(row => row.id === tailRow);
    if (headAt < 0 || tailAt <= headAt) return null;
  }
  const last = end < 0 ? cells.length - 1 : end;
  const until = end < 0 ? (cells[last] as LiveCell).end : to.index;
  if (last === start && until <= from.index) return null;
  const pieces = livePieces(cells, start, last, from.index, until);
  return pieces.some(piece => heldAlive(piece.text, piece.from, piece.until, range.seen)) ? { beat: owner.beat, pieces } : null;
}

function* rangeUnitIds(range: NativeLiveRange) {
  for (const { text, from, until } of range.pieces) {
    for (let index = from; index < until; index++) {
      yield Y.createRelativePositionFromTypeIndex(text, index, 0).item;
    }
  }
}

interface SeparatorEdit {
  readonly join: NativeJoinValue;
  readonly visual: boolean;
  readonly record: Y.Map<unknown>;
  readonly glue: string;
  readonly cuts: [number, number][];
}

export type NativeSeparatorEdits = Map<string, SeparatorEdit>;

export function planNativeDeletionEdges(script: NativeEditingScript, row: string, visual: boolean, from: number, to: number): (() => void)[] {
  const writes: (() => void)[] = [];
  if (from >= to) return writes;
  for (const { member, start, end } of script.reader.projectedSeams(row, visual)) {
    // why: two partial deletions can leave a member empty when the writers reconnect.
    const side = start < from && from <= end ? "right" : start <= to && to < end ? "left" : null;
    if (!side) continue;
    const record = ("beats" in script.roots ? script.roots.beats.get(member) : undefined), join = nativeJoinOf(record);
    if (record && join) writes.push(() => retainNativeSeparator(record, join, visual, side));
  }
  return writes;
}

function memberDeletionEdges(script: NativeEditingScript, target: NativeTextTarget, pieces: readonly NativeLivePiece[]) {
  const members = script.reader.rowMembers(target.beat), row = members[0]?.id;
  const first = pieces[0], last = pieces.at(-1);
  if (!row || members.length < 2 || !first || !last) return [];
  const visual = target.cell === "visual";
  const cells = visual ? liveCells(script, target) : [];
  const shown = (at: Y.AbsolutePosition) => {
    if (!visual) return script.reader.narrationOffset(row, at);
    const offset = memberOffset(cells, at, false);
    return offset === null ? null : script.reader.visualPoint(target.beat, offset)?.offset ?? null;
  };
  const from = shown({ type: first.text, index: first.from, assoc: 0 });
  const to = shown({ type: last.text, index: last.until, assoc: -1 });
  return from === null || to === null ? [] : planNativeDeletionEdges(script, row, visual, from, to);
}

export function planNativeSeparatorEdit(script: NativeEditingScript, edits: NativeSeparatorEdits, row: string, visual: boolean,
  from: number, to: number, inserting: boolean): string | null {
  let prefix = "";
  for (const { member, start, end, glue } of script.reader.projectedSeams(row, visual)) {
    if (start >= end || from >= end || to <= start) continue;
    const localFrom = Math.max(0, from - start), localTo = Math.min(glue.length, to - start);
    if (splitsPair(glue, localFrom) || splitsPair(glue, localTo)) return null;
    const record = ("beats" in script.roots ? script.roots.beats.get(member) : undefined), join = nativeJoinOf(record);
    if (!(record instanceof Y.Map) || !join) return null;
    const key = (visual ? "v:" : "n:") + member;
    const edit = edits.get(key) ?? { join, visual, record, glue, cuts: [] };
    if (inserting && localFrom > 0) prefix = glue.slice(0, localFrom);
    edit.cuts.push([prefix ? 0 : localFrom, localTo]);
    edits.set(key, edit);
  }
  return prefix;
}

export function nativeSeparatorWrites(edits: NativeSeparatorEdits): (() => void)[] | null {
  const writes: (() => void)[] = [];
  for (const { join, visual, record, glue, cuts } of edits.values()) {
    let next = glue, limit = glue.length;
    for (const [from, to] of cuts.toSorted((a, b) => b[0] - a[0])) {
      if (to > limit) return null;
      next = next.slice(0, from) + next.slice(to);
      limit = from;
    }
    if (next !== glue) writes.push(() => writeNativeSeparator(record, join, visual, next));
  }
  return writes;
}

export function anchorNativeProjectedCaret(script: NativeEditingScript, row: string, visual: boolean, offset: number, right = false) {
  const seam = script.reader.projectedSeams(row, visual).find(seam => seam.start < offset && offset < seam.end);
  const at = seam?.start ?? offset;
  const point = visual ? script.reader.visualCaret(row, at, !seam && right) : script.reader.narrationCaret(row, at, !seam && right);
  if (!point) return null;
  const anchor = anchorNativeText(script, { beat: point.beat, cell: visual ? "visual" : "narration" }, point.offset);
  if (anchor.kind !== "anchored") return null;
  const join = seam && nativeJoinOf(("beats" in script.roots ? script.roots.beats.get(seam.member) : undefined));
  const authored = authoredRanges.get(script.doc), undo = authored?.get(anchor.range);
  if (!seam || !join || !undo) return { range: anchor.range, inset: 0 };
  const endpoint = { ...undo.anchor, separator: { row, member: seam.member, offset: offset - seam.start, join } };
  authored?.set(anchor.range, { anchor: endpoint, head: endpoint });
  return { range: anchor.range, inset: endpoint.separator.offset };
}

export function captureNativeJoinedRange(script: NativeEditingScript, row: string, visual: boolean, from: number, to: number) {
  if (nativeAvailability(script)) return null;
  const seamsAt = (from: number, to: number) => script.reader.projectedSeams(row, visual).filter(seam => from < seam.end && to > seam.start);
  const seams = seamsAt(from, to);
  if (!seams.length || from >= to) return null;
  const anchor = anchorNativeProjectedCaret(script, row, visual, from, true), head = anchorNativeProjectedCaret(script, row, visual, to);
  const pieces = nativeFlowPieces(script, row, false, from, to, visual), first = pieces?.[0], last = pieces?.at(-1);
  if (!anchor || !head || !pieces || !first || !last) return null;
  const ids = [...rangeUnitIds({ ...first, pieces })];
  if (ids.some(id => !id)) return null;
  const edges = (seams: ReturnType<typeof seamsAt>) => seams.map(({ member, glue }) => [member, glue, nativeJoinOf(("beats" in script.roots ? script.roots.beats.get(member) : undefined))]);
  const origin = JSON.stringify(edges(seams));
  const left = Y.createRelativePositionFromTypeIndex(first.text, first.from, 0);
  const right = Y.createRelativePositionFromTypeIndex(last.text, last.until, -1);
  return {
    before: { anchor: anchor.range, head: head.range },
    locate() {
      const locate = (point: Y.RelativePosition, target: NativeTextTarget) => {
        const at = Y.createAbsolutePositionFromRelativePosition(point, script.doc);
        if (!at) return null;
        if (!visual) return script.reader.narrationOffset(row, at);
        const native = memberOffset(liveCells(script, target), at, false);
        const shown = native === null ? null : script.reader.visualPoint(target.beat, native);
        return shown?.row === row ? shown.offset : null;
      };
      const a = locate(left, anchor.range.target), b = locate(right, head.range.target);
      if (a === null || b === null) return null;
      const start = a + anchor.inset, end = b + head.inset;
      if (end <= start || JSON.stringify(edges(seamsAt(start, end))) !== origin) return null;
      const pieces = nativeFlowPieces(script, row, false, start, end, visual), first = pieces?.[0];
      if (!pieces || !first) return null;
      let index = 0;
      for (const id of rangeUnitIds({ ...first, pieces })) {
        const expected = ids[index++];
        if (!expected || !id || expected.client !== id.client || expected.clock !== id.clock) return null;
      }
      return index === ids.length ? { start, end } : null;
    }
  };
}

export function captureNativeTextIdentity(script: NativeEditingScript, range: NativeTextRange): (() => boolean) | null {
  if (!authoredRanges.get(script.doc)?.has(range)) return null;
  const checked = nativeRangeSnapshot(range);
  if (!checked?.to) return null;
  const before = nativeLiveRange(script, checked);
  if (typeof before === "string") return null;
  const ids = [...rangeUnitIds(before)];
  if (!ids.length || ids.some(id => !id)) return null;
  return () => {
    const after = nativeLiveRange(script, checked);
    if (typeof after === "string") return false;
    let index = 0;
    for (const id of rangeUnitIds(after)) {
      const expected = ids[index++];
      if (!expected || !id || expected.client !== id.client || expected.clock !== id.clock) return false;
    }
    return index === ids.length;
  };
}

export function captureNativeCompositionCaret(script: NativeEditingScript, range: NativeTextRange,
  subscribe: (observe: (transaction: Y.Transaction) => void) => () => void) {
  if (!authoredRanges.get(script.doc)?.has(range)) return null;
  const checked = nativeRangeSnapshot(range);
  if (!checked || checked.to) return null;
  const original = nativeLiveRange(script, checked);
  if (typeof original === "string" || original.pieces.length !== 1) return null;
  const target = checked.target;
  const text = original.text, offset = original.from - original.start;
  const content = storedText(original.items);
  const boundary = (live: NativeLiveRange, length: number) => [
    live.from > live.start ? undoEndpoint(target, live.text, live.from, -1).position : null,
    live.from - live.start < length ? undoEndpoint(target, live.text, live.from, 0).position : null
  ] as const;
  const sameSide = (saved: PlainPosition | null, live: PlainPosition | null) =>
    saved === null ? live === null : live !== null && Y.compareIDs(saved.item, live.item);
  let expected = boundary(original, content.length);
  const units = expected.filter(side => side !== null);
  let current = range, currentChecked = checked;
  const liveAt = (snapshot: NonNullable<ReturnType<typeof nativeRangeSnapshot>>) => {
    const live = nativeLiveRange(script, snapshot);
    return typeof live !== "string" && live.pieces.length === 1 && live.text === text &&
      live.from - live.start === offset ? live : null;
  };
  const point = () => liveAt(currentChecked);
  const format4 = "strandCells" in script;
  const deletesNewItem = (transaction: Y.Transaction): boolean => {
    for (const [client, items] of transaction.deleteSet.clients) {
      const before = transaction.beforeState.get(client) ?? 0;
      if (items.some(item => item.clock + item.len > before)) return true;
    }
    return false;
  };
  let removed = false;
  function observe(transaction: Y.Transaction): void {
    try {
      const present = !!script.reader.beatBoundary(target.beat);
      if (!removed) {
        if (present) {
          if (units.some(side => unitGone(side, script.doc))) dispose();
          return;
        }
        // why: replacement mixed into removal must not qualify its new units for a later retry
        const pureRemoval = format4
          ? !deletesNewItem(transaction)
          : transaction.beforeState.size === transaction.afterState.size &&
            [...transaction.afterState].every(([client, clock]) => transaction.beforeState.get(client) === clock);
        removed = !transaction.local && pureRemoval && units.every(side => unitGone(side, script.doc));
        if (!removed) dispose();
        return;
      }
      if (!present) return;
      dispose();
      // why: peer undo recreates removed narration; a restore mixed with new deletions cannot prove the gap
      const pureRestore = format4 ? !deletesNewItem(transaction) : Y.equalDeleteSets(transaction.deleteSet, Y.createDeleteSet());
      if (transaction.local || !pureRestore) return;
      let nextRange = current, nextChecked = currentChecked;
      if (format4) {
        const cells = liveCells(script, target), cell = cells[0];
        if (cells.length !== 1 || !cell || cell.text !== text || storedText(cell.items) !== content) return;
        const anchor = undoEndpoint(target, text, cell.start + offset, offset === content.length ? -1 : 0);
        nextRange = Object.freeze({ target, from: anchor.position, to: anchor.position });
        const authored = authoredRanges.get(script.doc);
        if (authored) authored.set(nextRange, { anchor, head: anchor });
        const snap = nativeRangeSnapshot(nextRange);
        if (!snap) return;
        nextChecked = snap;
      }
      const live = liveAt(nextChecked);
      if (live && storedText(live.items) === content) {
        current = nextRange;
        currentChecked = nextChecked;
        expected = boundary(live, content.length);
      }
    } catch {
      dispose();
    }
  }
  const dispose = (target.cell === "narration" || format4 && target.cell === "visual") && units.length > 0
    ? subscribe(observe) : () => {};
  return {
    intact: () => {
      const live = point();
      if (!live) return false;
      const [left, right] = boundary(live, storedText(live.items).length);
      return sameSide(expected[0], left) && sameSide(expected[1], right);
    },
    range: () => current,
    dispose
  };
}

function memberOffset(cells: readonly LiveCell[], at: Y.AbsolutePosition, name: boolean): number | null {
  let offset = 0;
  for (const part of cells) {
    const view = name ? null : nativeCellView(part.items);
    if (part.text === at.type && at.index >= part.start && at.index <= part.end) {
      const local = at.index - part.start;
      if (splitsPair(storedText(part.items), local)) return null;
      return offset + (view ? view.ends.filter(end => end <= local).length : local);
    }
    offset += view?.length ?? part.end - part.start;
  }
  return null;
}

function snapshotUndoRange(script: NativeEditingScript, range: NativeTextRange): NativeUndoAnchor | null {
  const authored = authoredRanges.get(script.doc)?.get(range);
  if (authored) return authored;
  const target = readTarget(range.target), from = range.from, to = range.to, ids: IdsRead = new Map();
  const first = plainPosition(from, 0, ids) ?? (to === from ? plainPosition(from, -1, ids) : null);
  const last = to === from ? first : plainPosition(to, -1, ids);
  if (!target || !first || !last) return null;
  const start = resolve(first, script.doc), end = first === last ? start : resolve(last, script.doc);
  const cells = liveCells(script, target), plain = isPlainCell(target.cell);
  if (!start || !end || memberOffset(cells, start, plain) === null || memberOffset(cells, end, plain) === null) return null;
  const anchor = { target, position: first };
  return { anchor, head: first === last ? anchor : { target, position: last } };
}

export function snapshotNativeUndoAnchor(script: NativeEditingScript, input: NativeUndoSelectionInput, strict = false): NativeUndoAnchor | null {
  try {
    const authored = strict ? authoredRanges.get(script.doc) : undefined;
    // why: a locally authored anchor can follow surviving letters out of the beat named in its original range
    const selection = strict
      ? copyNativeCompoundInput(input, range => authored?.has(range as NativeTextRange) ?? false) as NativeUndoSelectionInput | undefined
      : input;
    if (!selection) return null;
    if (!("anchor" in selection)) return snapshotUndoRange(script, selection);
    const anchor = snapshotUndoRange(script, selection.anchor), head = snapshotUndoRange(script, selection.head);
    if (!anchor || !head || anchor.anchor !== anchor.head || head.anchor !== head.head) return null;
    return { anchor: anchor.anchor, head: head.head };
  } catch { return null; }
}

function replayUndoEndpoint(script: NativeEditingScript, { target, position, separator }: UndoEndpoint, replayHistory: boolean): NativeUndoPoint | null {
  const at = resolve(position, script.doc);
  if (!at) return null;
  const { cell } = target;
  let { beat } = target;
  if (cell === "narration" || cell === "visual") {
    const owner = cell === "visual" ? script.reader.visualOwner(at.type, at.index, position.assoc)
      : script.reader.narrationOwner(at.type, at.index, position.assoc);
    // why: a boundary or deleted unit alone cannot establish that the anchor followed text into a different beat
    const joined = replayHistory && cell === "narration" && "strandCells" in script && !script.reader.hasBeatMarker(beat);
    if (!owner || (owner.beat !== beat && !joined && (!owner.inside || unitGone(position, script.doc)))) return null;
    beat = owner.beat;
  }
  if (cell === "name" && !script.reader.showsHeading(beat)) return null;
  const current = { beat, cell }, cells = liveCells(script, current), plain = isPlainCell(cell);
  const offset = memberOffset(cells, at, plain);
  if (offset === null) return null;
  if (!plain && !cells.some(part => part.items.length)) {
    const members = script.reader.rowMembers(beat);
    const index = members.findIndex(member => member.id === beat);
    const key = cell === "visual" ? "keepVisualGlue" : "keepGlue";
    const besideSeparator = members[index]?.[key] || members[index + 1]?.[key];
    if (members.length > 1 && !besideSeparator && (members[0]?.id !== beat ||
      members.some(member => liveCells(script, { beat: member.id, cell }).some(part => part.items.length)))) return null;
  }
  let shown: NativeUndoPoint["separator"];
  if (separator && sameNativeValue(separator.join, nativeJoinOf(("beats" in script.roots ? script.roots.beats.get(separator.member) : undefined)))) {
    const seam = script.reader.projectedSeams(separator.row, cell === "visual").find(({ member }) => member === separator.member);
    if (seam && separator.offset <= seam.end - seam.start) shown = Object.freeze({ row: separator.row, offset: seam.start + separator.offset });
  }
  return Object.freeze({ target: Object.freeze(current), offset, ...(shown && { separator: shown }) });
}

function joinedUndoPoint(script: NativeEditingScript, { target }: UndoEndpoint): NativeUndoPoint | null {
  if (target.cell !== "narration") return null;
  const point = script.reader.joinedNarrationNeighbor(target.beat);
  return point && Object.freeze({ target: Object.freeze({ beat: point.beat, cell: target.cell }), offset: point.offset });
}

export function resolveNativeUndoSelection(script: NativeEditingScript, recorded: NativeUndoAnchor, replayHistory = false): NativeUndoSelection | null {
  const anchor = replayUndoEndpoint(script, recorded.anchor, replayHistory);
  const head = recorded.head === recorded.anchor ? anchor : replayUndoEndpoint(script, recorded.head, replayHistory);
  if (!anchor || !head) {
    if (!replayHistory || (head && !joinedUndoPoint(script, recorded.anchor))) return null;
    const caret = head ?? joinedUndoPoint(script, recorded.head);
    return caret && Object.freeze({ anchor: caret, head: caret });
  }
  const samePoint = anchor.offset === head.offset && anchor.target.beat === head.target.beat && anchor.target.cell === head.target.cell
    && sameNativeValue(anchor.separator, head.separator);
  return Object.freeze({ anchor, head: samePoint ? anchor : head });
}

export function deleteNativePieces(live: NativeLiveRange, added = 0, foldedUnits?: readonly number[]): void {
  for (const piece of live.pieces.toReversed()) {
    if (piece.until <= piece.from) continue;
    const shift = piece.text === live.text && piece.from >= live.from ? added : 0;
    let until = piece.until;
    // why: editing beside the visible label must keep the other writer's label available for Undo
    const folded = piece === live.pieces[0] ? foldedUnits : nativeCellView(piece.items).foldedUnits;
    if (folded) for (const offset of folded.toReversed()) {
      const at = piece.start + offset;
      if (at < piece.from || at >= until) continue;
      if (at + 1 < until) piece.text.delete(at + 1 + shift, until - at - 1);
      until = at;
    }
    if (until > piece.from) piece.text.delete(piece.from + shift, until - piece.from);
  }
}

function removedTypingRange(script: NativeEditingScript, range: NativeRangeData, source: NativeTextRange): NativeLiveRange | null {
  const beatEnd = pendingBeatEnds.get(source);
  if (beatEnd === undefined || !authoredRanges.get(script.doc)?.has(source)) return null;
  const { beat } = range.target;
  if (("beats" in script.roots && !(script.roots.beats.get(beat) instanceof Y.Map)) || !(script.roots.visuals.get(beat) instanceof Y.Text) ||
    script.reader.hasBeatMarker(beat)) return null;
  if ("strandCells" in script && !script.removedBeat(beat)) return null;
  // why: when the following boundary is also gone, Y.Text inserts after both deleted beats at the shared index
  if (beatEnd?.assoc === 0 && unitGone(beatEnd, script.doc)) return null;
  const at = resolve(!range.from.item && beatEnd ? beatEnd : range.from, script.doc);
  if (!(at?.type instanceof Y.Text)) return null;
  const piece = { text: at.type, start: at.index, from: at.index, until: at.index, items: [] };
  return { ...piece, pieces: [piece] };
}

function dormantCuePieces(script: NativeEditingScript, beat: string, live: NativeLiveRange, insertion: readonly NativePreparedRun[], cueAt: number) {
  const head = script.reader.rowMembers(beat)[0]?.id, last = live.pieces.at(-1);
  const row = head && script.reader.row(head);
  if (!row || !last) return null;
  const from = script.reader.narrationOffset(row.id, { type: live.text, index: live.from, assoc: 0 });
  const until = script.reader.narrationOffset(row.id, { type: last.text, index: last.until, assoc: -1 });
  if (from === null || until === null) return null;
  const text = projection(row.narration), start = from === 0 ? 0 : text.lastIndexOf("\n", from - 1) + 1;
  const end = text.indexOf("\n", from), stop = end === -1 ? text.length : end;
  if (CUE_LINE_RE.test(text.slice(start, stop))) return null;
  const inserted = insertion.map(run => typeof run.insert === "string" ? run.insert : OBJ).join("");
  if (inserted.includes("\n") || !isTypedCuePrefix(text.slice(start, from) + inserted.slice(0, cueAt))) return null;
  const pieces = script.reader.narrationPieces(row.id, start, until > stop ? from : stop)
    .filter(piece => piece.items.some(item => item.attributes?.cue === true));
  const markedInsertion = insertion.some(run => run.marks.cue);
  return { pieces, markedInsertion };
}

// why: a command called while another transaction is open refuses, since that transaction's changes are not yet
// observed
export function replaceNativeText(script: NativeEditingScript, range: NativeTextRange, runs: readonly Run[], stamp?: NativeEditStamp,
  beforeWrite?: (target: NativeTextTarget, live: NativeLiveRange) => void, adds?: boolean, afterWrite?: (anchor: NativeUndoAnchor) => void,
  placement?: NativeTextPlacement, typing = false, find = false): NativeCommitOutcome {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refuse(unavailable, runs);
  let visualBeat: string | undefined;
  const result = transactPreparedNativeCommand(script, () => ({
    prepared: prepareNativeRuns(runs), encoded: encodeNativeEditStamp(stamp), checked: nativeRangeSnapshot(range), points: capturePlacement(placement)
  }), ({ prepared, encoded, checked, points }): NativeCommitOutcome => {
    if (!prepared || encoded === null) return refuse("text", runs);
    if (!checked || isPlainCell(checked.target.cell)) return refuse("range", runs);
    const addressed = nativeLiveRange(script, checked);
    const stray = addressed === "missing" && typing && prepared.length ? removedTypingRange(script, checked, range) : null;
    const live = stray ?? addressed;
    if (typeof live === "string") return refuse(live, runs);
    if (!prepared.length && !live.pieces.some(piece => piece.until > piece.from)) return UNCHANGED;
    const updateStamp = encoded && script.reader.beatBoundary(checked.target.beat);
    const edges = prepared.length ? [] : memberDeletionEdges(script, checked.target, live.pieces);
    beforeWrite?.(checked.target, live);
    const keepCues = checked.target.cell === "narration" && "strandCells" in script ? script.keepCueItems([checked.target.beat]) : undefined;
    const view = nativeCellView(live.items);
    const markShot = checked.target.cell === "visual" && !stray && planNativeBrollEdit(script, checked.target.beat, live, view);
    const dormant = points?.[2] && points[1] !== null && !stray && checked.target.cell === "narration"
      ? dormantCuePieces(script, checked.target.beat, live, prepared, points[1]) : null;
    // why: a restored cue needs its own undo step even if the invalid line still held its old mark
    if (dormant) for (const piece of dormant.pieces) piece.text.format(piece.from, piece.until - piece.from, { cue: null });
    const end = writeNativeRuns(script.doc, live.text, live.from, prepared, nativeLeftAt(view, live.from - live.start));
    const added = end - live.from;
    if (checked.target.cell === "visual") noteNewNativeLabels(script.doc, live.text, live.from, prepared);
    deleteNativePieces(live, added, view.foldedUnits);
    if (checked.target.cell === "visual" && "strandCells" in script && script.syncVisualOwners) {
      const span = live.until > live.from && nativeShownSpan(view, live.from - live.start, live.until - live.start);
      if (prepared.some(run => run.stack.length || run.atom && typeof run.insert !== "string" && run.insert.w) ||
        span && sliceCell(view.runs, ...span).some(run => run.atom === "who" || run.marks.tag)) script.syncVisualOwners([checked.target.beat]);
    }
    for (const write of edges) write();
    if (dormant?.markedInsertion) live.text.format(live.from, added, { cue: null });
    keepCues?.();
    if (encoded && updateStamp) writeNativeEditStamp(script, checked.target.beat, encoded);
    if (find && checked.target.cell === "visual") visualBeat = checked.target.beat;
    if (afterWrite) {
      const anchor = undoEndpoint(checked.target, live.text, end, stray || "strandCells" in script && live.until === live.start + view.length ? -1 : 0);
      afterWrite({ anchor, head: anchor });
    }
    if (stray) return { kind: "written", stray: true };
    if (!points) return markShot ? { kind: "written", caretShift: markShot.write() } : WRITTEN;
    const caret = Y.createRelativePositionFromTypeIndex(live.text, end, -1);
    const at = (offset: number | null, assoc: 0 | -1) => offset === null ? null
      : Y.createRelativePositionFromTypeIndex(live.text, live.from + Math.max(0, Math.min(added, offset)), assoc);
    return { kind: "written", caret, selection: [at(points[0], 0), at(points[1], -1)], ...(markShot && { caretShift: markShot.write() }) };
  }, reason => refuse(reason, runs), ({ prepared }) => adds ?? prepared?.length !== 0);
  if (result.kind === "written" && visualBeat && "strandCells" in script) script.updateShotNamesAfterReplace?.([visualBeat]);
  return result;
}

export function replaceNativeRowCell(script: NativeEditingScript, row: string, visual: boolean, runs: readonly Run[], stamp?: NativeEditStamp,
  beforeWrite?: () => void): NativeCommitOutcome {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refuse(unavailable, runs);
  return transactPreparedNativeCommand(script, () => ({ prepared: prepareNativeRuns(runs), encoded: encodeNativeEditStamp(stamp) }),
    ({ prepared, encoded }) => {
      if (!prepared || encoded === null) return refuse("text", runs);
      const source = script.reader.row(row);
      if (!source) return refuse("missing", runs);
      const length = cellLength(visual ? source.visual : source.narration);
      const pieces = nativeFlowPieces(script, row, false, 0, length, visual), first = pieces?.[0];
      const separators: NativeSeparatorEdits = new Map();
      if (!pieces || !first || planNativeSeparatorEdit(script, separators, row, visual, 0, length, prepared.length > 0) === null) return refuse("range", runs);
      const glue = nativeSeparatorWrites(separators);
      if (!glue) return refuse("range", runs);
      if (!prepared.length && !glue.length && !pieces.some(piece => piece.until > piece.from)) return UNCHANGED;
      beforeWrite?.();
      const left = nativeLeftAt(nativeCellView(first.items), first.from - first.start), byText = new Map<Y.Text, NativeLivePiece[]>();
      for (const piece of pieces) byText.set(piece.text, [...byText.get(piece.text) ?? [], piece]);
      for (const list of byText.values()) for (const piece of list.toSorted((a, b) => b.from - a.from)) {
        const end = piece === first ? writeNativeRuns(script.doc, piece.text, piece.from, prepared, left) : piece.from;
        if (piece.until > piece.from) piece.text.delete(end, piece.until - piece.from);
      }
      for (const write of glue) write();
      if (encoded) writeNativeEditStamp(script, row, encoded);
      return WRITTEN;
    }, reason => refuse(reason, runs), ({ prepared }) => prepared?.length !== 0);
}

function capturePlacement(placement: NativeTextPlacement | undefined): NativeTextPlacement | null {
  if (!placement) return null;
  const first = placement[0], last = placement[1];
  const indices = [wholeNumber(first) ? first : null, wholeNumber(last) ? last : null] as const;
  return placement[2] === true ? [...indices, true] : indices;
}

export function typeNativeText(script: NativeEditingScript, range: NativeTextRange, text: string, marks: Marks, stamp?: NativeEditStamp,
  beforeWrite?: (target: NativeTextTarget) => void, afterWrite?: (anchor: NativeUndoAnchor) => void,
  placement?: NativeTextPlacement): NativeCommitOutcome {
  return replaceNativeText(script, range, text ? [{ text, marks }] : [], stamp, beforeWrite, text !== "", afterWrite, placement, true);
}

export function deleteNativeText(script: NativeEditingScript, range: NativeTextRange, stamp?: NativeEditStamp, placement?: NativeTextPlacement): NativeCommitOutcome {
  return replaceNativeText(script, range, [], stamp, undefined, false, undefined, placement);
}

export function editNativeTitle(
  script: NativeEditingScript,
  range: NativeTextRange,
  text: string,
  beforeWrite?: (target: NativeTextTarget, live: NativeLiveRange) => void,
  adds?: boolean,
  afterWrite?: (anchor: NativeUndoAnchor) => void,
  placement?: NativeTextPlacement
): NativeTitleOutcome {
  const unavailable = nativeAvailability(script);
  if (unavailable) return Object.freeze({ kind: "refused", reason: unavailable });
  return transactPreparedNativeCommand(script, () => ({
    checked: nativeRangeSnapshot(range),
    valid: typeof text === "string" && nativeWellFormed(text) && !/[\r\n]/.test(text) && (text === "" || nativeTextAllowed(text)),
    points: capturePlacement(placement)
  }), ({ checked, valid, points }) => {
    if (!valid) return Object.freeze({ kind: "refused", reason: "text" });
    if (!checked || checked.target.cell !== "title") return Object.freeze({ kind: "refused", reason: "range" });
    const live = nativeLiveRange(script, checked);
    if (typeof live === "string") return Object.freeze({ kind: "refused", reason: live });
    if (live.text.toString().slice(live.from, live.until) === text) return UNCHANGED;
    beforeWrite?.(checked.target, live);
    if (text) live.text.insert(live.from, text, {});
    if (live.until > live.from) live.text.delete(live.from + text.length, live.until - live.from);
    const end = live.from + text.length;
    if (afterWrite) {
      const anchor = undoEndpoint(checked.target, live.text, end, 0);
      afterWrite({ anchor, head: anchor });
    }
    if (!points) return WRITTEN;
    const caret = Y.createRelativePositionFromTypeIndex(live.text, end, -1);
    const at = (offset: number | null, assoc: 0 | -1) => offset === null ? null
      : Y.createRelativePositionFromTypeIndex(live.text, live.from + Math.max(0, Math.min(text.length, offset)), assoc);
    return { kind: "written", caret, selection: [at(points[0], 0), at(points[1], -1)] };
  }, reason => Object.freeze({ kind: "refused", reason }), () => adds ?? text !== "");
}

type ReplaceAllOutcome = typeof WRITTEN | typeof UNCHANGED
  | { readonly kind: "refused"; readonly reason: NativeRefusal };

function refuseReplaceAll(reason: NativeRefusal): ReplaceAllOutcome {
  return Object.freeze({ kind: "refused", reason });
}

interface ReplacePiece {
  readonly from: number;
  readonly until: number;
  readonly runs: readonly NativePreparedRun[];
  readonly left: NativeLeft | null;
  readonly mark?: ReturnType<typeof planNativeBrollEdit>;
}

interface ReplacementRunEnd {
  readonly run: Run;
  readonly end: number;
}

interface ReplaceCell {
  readonly cells: LiveCell[];
  readonly cueSource: readonly Run[] | null;
}

function planReplaceAll(script: NativeEditingScript, ranges: readonly NativeReplaceAllRange[], textToInsert: string) {
  const plans = new Map<Y.Text, ReplacePiece[]>(), segments: ParsedTextSegments = new Map(), separators: NativeSeparatorEdits = new Map();
  const edges: (() => void)[] = [];
  const names = new Set<Y.Text>();
  const cellsOf = { narration: new Map<string, ReplaceCell>(), visual: new Map<string, ReplaceCell>(), name: new Map<string, ReplaceCell>() };
  const views = new Map<readonly NativeDeltaItem[], NativeCellView>(), runEnds = new Map<NativeCellView, ReplacementRunEnd[]>();
  function add(text: Y.Text, piece: ReplacePiece): void {
    const list = plans.get(text);
    if (list) list.push(piece); else plans.set(text, [piece]);
  }
  for (const { row, cell, start, end, projected, continuation } of ranges) {
    const replacement = continuation ? "" : textToInsert;
    if (projected) {
      const source = script.reader.row(row);
      if (!source) return "missing";
      const visual = cell === "visual", pieces = nativeFlowPieces(script, row, false, start, end, visual);
      if (!pieces?.length) return "range";
      const insertion = replacementInsert(visual ? source.visual : source.narration, start, end, replacement).runs;
      if (!insertion.length) edges.push(...planNativeDeletionEdges(script, row, visual, start, end));
      const prefix = planNativeSeparatorEdit(script, separators, row, visual, start, end, insertion.length > 0);
      if (prefix === null) return "range";
      const runs = prepareNativeRuns(prefix ? [{ text: prefix, marks: {} }, ...insertion] : insertion);
      if (!runs) return "text";
      for (const [index, { text, from, until, items, start }] of pieces.entries()) {
        if (from === until && (index > 0 || !runs.length)) continue;
        add(text, { from, until, runs: index === 0 ? runs : [], left: index === 0 && runs.length ? nativeLeftAt(nativeCellView(items), from - start) : null });
      }
      continue;
    }
    const cache = cellsOf[cell];
    let source = cache.get(row);
    if (!source) {
      const cells = liveCells(script, { beat: row, cell }, segments);
      if (!cells.length) return "missing";
      if (cell === "name") for (const source of cells) names.add(source.text);
      const cellViews = cells.map(cell => {
        const view = nativeCellView(cell.items);
        views.set(cell.items, view);
        return view;
      });
      const cueSource = replacement && cellViews.some(view => view.runs.some(isCueRun))
        ? cellViews.flatMap(view => view.runs) : null;
      source = { cells, cueSource };
      cache.set(row, source);
    }
    const { cells, cueSource } = source;
    const first = shownPosition(cells, start, false, views);
    const last = start === end ? first : shownPosition(cells, end, false, views);
    if (!first?.view || !last) return "range";
    const view = first.view;
    let runs: readonly NativePreparedRun[] = [];
    if (replacement) {
      let insert: readonly Run[];
      if (cueSource && start < end) {
        insert = replacementInsert(cueSource, start, end, replacement).runs;
      } else {
        const startsHere = first.offset < view.length;
        const startingView = startsHere ? view : cells.slice(first.part + 1, last.part + 1)
          .map(cell => views.get(cell.items)).find(cell => cell && cell.length > 0);
        const firstRun = start === end || !startingView ? undefined
          : replacementRunAt(startingView, startsHere ? first.offset : 0, runEnds);
        insert = [{ text: replacement, marks: firstReplacementMarks(firstRun) ?? {} }];
      }
      const prepared = prepareNativeRuns(insert);
      if (!prepared) return "text";
      runs = prepared;
    }
    const selected = livePieces(cells, first.part, last.part, first.index, last.index);
    const pieces = cell === "visual" ? selected.flatMap(piece => visiblePieces(piece, views.get(piece.items))) : selected;
    if (!runs.length && cell !== "name") edges.push(...memberDeletionEdges(script, { beat: row, cell }, pieces));
    for (const [index, live] of pieces.entries()) {
      const { text, from, until } = live;
      if (from === until && index > 0) continue;
      const piece = { from, until, runs: index === 0 ? runs : [],
        left: index === 0 && runs.length ? nativeLeftAt(view, from - first.cell.start) : null,
        mark: cell === "visual" && index === 0 ? planNativeBrollEdit(script, row, live, view) : null };
      add(text, piece);
    }
  }
  for (const [text, pieces] of plans) {
    pieces.sort((a, b) => b.from - a.from);
    for (let index = 1; index < pieces.length; index++) {
      const previous = pieces[index - 1], current = pieces[index];
      if (previous && current && (previous.from === current.from || current.until > previous.from)) return "range";
    }
    if (names.has(text)) {
      let name = text.toString();
      for (const { from, until } of pieces) name = name.slice(0, from) + textToInsert + name.slice(until);
      if ([...name].length > SCENE_NAME_MAX) return FLOW_REFUSALS.sceneName;
      if (!name.trim() || /[\r\n]/.test(name)) return "text";
    }
  }
  const writes = nativeSeparatorWrites(separators);
  return writes ? { plans, separators: [...writes, ...edges] } : "range";
}

function replacementRunAt(view: NativeCellView, offset: number, runEnds: Map<NativeCellView, ReplacementRunEnd[]>): Run | undefined {
  let ends = runEnds.get(view);
  if (!ends) {
    let end = 0;
    ends = view.runs.map(run => ({ run, end: end += run.atom ? 1 : run.text.length }));
    runEnds.set(view, ends);
  }
  let low = 0, high = ends.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (offset < (ends[middle]?.end ?? 0)) high = middle; else low = middle + 1;
  }
  return ends[low]?.run;
}

export function replaceAllNativeText(script: NativeEditingScript, ranges: readonly NativeReplaceAllRange[], replacement: string,
  stamp?: NativeEditStamp): ReplaceAllOutcome {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refuseReplaceAll(unavailable);
  let visualBeats: string[] = [];
  const result = transactPreparedNativeCommand(script, () => ({
    ranges: readReplaceAllRanges(ranges),
    stamp: encodeNativeEditStamp(stamp),
    validText: typeof replacement === "string" && (replacement === "" || nativeTextAllowed(replacement))
  }), ({ ranges, stamp, validText }) => {
    if (!validText || stamp === null) return refuseReplaceAll("text");
    if (!ranges) return refuseReplaceAll("range");
    const plan = planReplaceAll(script, ranges, replacement);
    if (typeof plan === "string") return refuseReplaceAll(plan);
    let changed = plan.separators.length > 0;
    const keepCues = "strandCells" in script
      ? script.keepCueItems(ranges.filter(range => range.cell === "narration").map(range => range.row)) : undefined;
    for (const [text, pieces] of plan.plans) for (const [index, { from, until, runs, left, mark }] of pieces.entries()) {
      const end = writeNativeRuns(script.doc, text, from, runs, left);
      if (until > from) text.delete(end, until - from);
      // why: pieces run from last to first, so the label is replaced only after the first match on its line
      if (mark && mark.at !== pieces[index + 1]?.mark?.at) mark.write();
      changed ||= end > from || until > from;
    }
    for (const write of plan.separators) write();
    keepCues?.();
    if (changed && "strandCells" in script && script.updateShotNamesAfterReplace) visualBeats = ranges.filter(range => range.cell === "visual").map(range => range.row);
    if (changed && stamp) for (const row of new Set(ranges.filter(range => range.projected).map(range => range.row))) writeNativeEditStamp(script, row, stamp);
    return changed ? WRITTEN : UNCHANGED;
  }, refuseReplaceAll, ({ ranges, validText }) => !!ranges?.length && validText && !!replacement, true);
  if (visualBeats.length && "strandCells" in script) script.updateShotNamesAfterReplace?.(visualBeats);
  return result;
}
