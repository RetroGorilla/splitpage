import * as Y from "yjs";
import type { Text } from "yjs";
import { isRuledTagCategory, tagCategoryId } from "../../../core/document/tags.ts";
import { cappedText } from "../../../core/document/text-policy.ts";
import { foldedName, isBlankTagName } from "../../../core/production/tags.ts";
import { marksAt, sliceCell } from "../../../core/text/edits.ts";
import { isMediaRun, namedTagId, projection, withTagStack } from "../../../core/text/runs.ts";
import type { Marks, Run } from "../../../core/text/runs.ts";
import { nativeCellView, nativeKeyApplication, nativeLeftAt, nativeRangeUnits, nativeShownSpan, nativeTagKey, prepareNativeRuns, writeNativeRuns } from "./inline.ts";
import type { NativeCellView, NativeDeltaItem, NativeLeft, NativePreparedRun } from "./inline.ts";
import { nativeJoinOf, tagNativeSeparator } from "./join-separators.ts";
import type { NativeJoinValue } from "./join-separators.ts";
import { refuseRecord } from "./record-values.ts";
import { nativePlaceTagName, planNativeProductionTag, writeNativeTagRecord } from "./registry-commands.ts";
import { withNativeCommand } from "./script.ts";
import type { NativeEditingScript } from "./script.ts";
import {
  anchorNativeText, captureNativeJoinedRange, captureNativeTextIdentity, encodeNativeEditStamp, nativeAvailability, nativeFlowPieces,
  nativeLiveRange, nativeRangeSnapshot, nativeSeparatorWrites, planNativeSeparatorEdit, writeNativeEditStamp
} from "./text-commands.ts";
import type { NativeEditStamp, NativeLivePiece, NativeSeparatorEdits, NativeTextRange } from "./text-commands.ts";
import { nativeWellFormed } from "./values.ts";

export interface NativeTagRangeTarget {
  readonly row: string;
  readonly cell: "visual" | "narration";
  readonly from: number;
  readonly to: number;
}

export type NativeTagRangeCheck = (runs: readonly Run[], from: number, to: number) => boolean;

export interface NativeTagRanges {
  readonly hits: number;
}

type Located = { readonly start: number; readonly end: number } | null;

interface BeatTarget {
  readonly row: string;
  readonly cell: "visual" | "narration";
  readonly range: NativeTextRange;
  readonly intact: () => boolean;
}

interface JoinedTarget {
  readonly row: string;
  readonly cell: "visual" | "narration";
  readonly locate: () => Located;
}

type Target = BeatTarget | JoinedTarget;

interface Request {
  readonly doc: NativeEditingScript["doc"];
  readonly targets: readonly Target[];
  readonly check: NativeTagRangeCheck;
}

const captured = new WeakMap<NativeTagRanges, Request>();

function rowRuns(script: NativeEditingScript, row: string, cell: Target["cell"]): readonly Run[] | null {
  const read = script.reader.row(row);
  return read ? cell === "visual" ? read.visual : read.narration : null;
}

// why: callers name ranges as the row shows them; each is anchored to its stored letters, so a co-writer's edit
// elsewhere moves it and an edit inside it, or a change to a joined row's seams, makes the write skip it
export function captureNativeTagRanges(script: NativeEditingScript, targets: readonly NativeTagRangeTarget[], check: NativeTagRangeCheck): NativeTagRanges | null {
  if (nativeAvailability(script)) return null;
  const kept: Target[] = [];
  const views = new Map<readonly NativeDeltaItem[], NativeCellView>();
  for (const { row, cell, from, to } of targets) {
    if (!nativeWellFormed(row) || cell !== "visual" && cell !== "narration" || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
      from < 0 || to <= from) continue;
    const runs = rowRuns(script, row, cell);
    if (!runs || !check(runs, from, to)) continue;
    const visual = cell === "visual";
    const first = script.reader.projectedCaret(row, from, visual, true), last = script.reader.projectedCaret(row, to, visual);
    if (!first || !last) continue;
    if (first.beat !== last.beat || script.reader.projectedSeams(row, visual).some(seam => seam.glue && from < seam.end && to > seam.start)) {
      const joined = captureNativeJoinedRange(script, row, visual, from, to);
      if (joined) kept.push({ row, cell, locate: () => joined.locate() });
      continue;
    }
    const anchor = anchorNativeText(script, { beat: first.beat, cell }, first.offset, last.offset, undefined, views);
    if (anchor.kind !== "anchored") continue;
    const intact = captureNativeTextIdentity(script, anchor.range);
    if (intact) kept.push({ row, cell, range: anchor.range, intact });
  }
  // why: the hits a caller offers are the ranges a write would take now, so the count shown is the count written
  const context = planContext(), writable = kept.filter(target => planTarget(script, target, check, COUNTING_TAG, context));
  const receipt = Object.freeze({ hits: writable.length });
  captured.set(receipt, { doc: script.doc, targets: writable, check });
  return receipt;
}

function shownRowSpan(script: NativeEditingScript, target: BeatTarget, text: Text, from: number, until: number, span: readonly [number, number]) {
  if (target.cell === "narration") {
    const start = script.reader.narrationOffset(target.row, { type: text, index: from, assoc: 0 });
    const end = script.reader.narrationOffset(target.row, { type: text, index: until, assoc: -1 });
    return start === null || end === null ? null : [start, end] as const;
  }
  const start = script.reader.visualPoint(target.range.target.beat, span[0]), end = script.reader.visualPoint(target.range.target.beat, span[1]);
  return start?.row === target.row && end?.row === target.row ? [start.offset, end.offset] as const : null;
}

interface PlannedPiece extends NativeLivePiece {
  readonly stretches: readonly (readonly [number, number])[];
}

interface PlannedRange {
  readonly row: string;
  readonly cell: Target["cell"];
  readonly field: string;
  readonly pieces: readonly PlannedPiece[];
  readonly shown: readonly [number, number];
  readonly selected: readonly Run[];
  readonly words: string;
  readonly whole: boolean;
  readonly marks: Marks;
  readonly left: NativeLeft | null;
  readonly glued: boolean;
  readonly seams: readonly GlueWrite[];
}

interface GlueWrite {
  readonly whole: { readonly record: Y.Map<unknown>; readonly join: NativeJoinValue } | null;
  readonly at: NativeLivePiece;
  readonly runs: readonly [before: readonly Run[], inside: readonly Run[], after: readonly Run[]];
  readonly outer: readonly [number, number];
  readonly left: NativeLeft | null;
}

type Taken = { readonly text: Text; readonly from: number; readonly until: number }[];

function claim(taken: Taken, pieces: readonly NativeLivePiece[]): boolean {
  if (pieces.some(piece => taken.some(other => other.text === piece.text && other.from < piece.until && piece.from < other.until))) return false;
  for (const { text, from, until } of pieces) taken.push({ text, from, until });
  return true;
}

function plannedPieces(pieces: readonly NativeLivePiece[], tag: string): PlannedPiece[] | null {
  const planned: PlannedPiece[] = [];
  for (const piece of pieces) {
    if (piece.until <= piece.from) continue;
    if (nativeCellView(piece.items).unknown) return null;
    const units = nativeRangeUnits(piece.items, piece.from - piece.start, piece.until - piece.start, null, { tag });
    // why: a tag stored on these letters but hidden under a crossing one would nest with the new tag, which solo never does
    if ([...units.keys].some(key => key.startsWith("t:"))) return null;
    planned.push({ ...piece, stretches: units.stretches });
  }
  return planned.length ? planned : null;
}

function selectable(selected: readonly Run[]): boolean {
  return !selected.some(run => run.marks.tag || run.marks.href || run.atom && !isMediaRun(run));
}

function planJoined(script: NativeEditingScript, target: JoinedTarget, check: NativeTagRangeCheck, tag: string, taken: Taken): PlannedRange | null {
  const located = target.locate(), runs = rowRuns(script, target.row, target.cell);
  if (!located || !runs || !check(runs, located.start, located.end)) return null;
  const { start, end } = located, visual = target.cell === "visual", selected = sliceCell(runs, start, end);
  const crossed = script.reader.projectedSeams(target.row, visual).filter(seam => seam.glue && start < seam.end && end > seam.start);
  if (!selectable(selected) || crossed.length && selected.some(run => run.marks.cmt?.length)) return null;
  const seams: GlueWrite[] = [];
  for (const seam of crossed) {
    const at = nativeFlowPieces(script, target.row, false, seam.start, seam.start, visual), point = at?.length === 1 ? at[0] : null;
    if (!point) return null;
    const from = Math.max(start, seam.start), to = Math.min(end, seam.end);
    const record = start < seam.start && end > seam.end && "beats" in script.roots ? script.roots.beats.get(seam.member) : undefined;
    const join = nativeJoinOf(record), whole = record instanceof Y.Map && join ? { record, join } : null;
    seams.push({ whole, at: point, left: nativeLeftAt(nativeCellView(point.items), point.from - point.start), outer: [seam.start, seam.end],
      runs: [sliceCell(runs, seam.start, from), sliceCell(runs, from, to), sliceCell(runs, to, seam.end)] });
  }
  const live = nativeFlowPieces(script, target.row, false, start, end, visual);
  const pieces = live && plannedPieces(live, tag), first = pieces?.[0];
  const points = seams.map(({ at }) => at);
  if (points.some(at => taken.some(other => other.text === at.text && other.from === at.from && other.until === at.from))) return null;
  if (!pieces || !first || !claim(taken, pieces)) return null;
  for (const { text, from } of points) taken.push({ text, from, until: from });
  return { row: target.row, cell: target.cell, field: target.cell + ":" + target.row, pieces, shown: [start, end], selected,
    words: projection(selected.filter(run => !isMediaRun(run))), whole: !selected.some(run => run.atom), marks: marksAt(runs, start + 1),
    left: nativeLeftAt(nativeCellView(first.items), first.from - first.start), glued: seams.length > 0, seams };
}

const COUNTING_TAG = namedTagId("prop", "counting");

interface PlanContext {
  readonly runsOf: Map<string, readonly Run[] | null>;
  readonly views: Map<readonly NativeDeltaItem[], NativeCellView>;
  readonly taken: Taken;
}

function planContext(): PlanContext {
  return { runsOf: new Map(), views: new Map(), taken: [] };
}

function planTarget(script: NativeEditingScript, target: Target, check: NativeTagRangeCheck, tag: string, { runsOf, views, taken }: PlanContext): PlannedRange | null {
  if ("locate" in target) return planJoined(script, target, check, tag, taken);
  if (!target.intact()) return null;
  const snapshot = nativeRangeSnapshot(target.range);
  const live = snapshot && nativeLiveRange(script, snapshot);
  if (!live || typeof live === "string" || live.pieces.length !== 1) return null;
  const view = views.get(live.items) ?? nativeCellView(live.items);
  views.set(live.items, view);
  const span = nativeShownSpan(view, live.from - live.start, live.until - live.start);
  if (!span || view.unknown || span[1] <= span[0]) return null;
  const shown = shownRowSpan(script, target, live.text, live.from, live.until, span);
  const key = target.cell + ":" + target.row;
  if (!runsOf.has(key)) runsOf.set(key, rowRuns(script, target.row, target.cell));
  const runs = runsOf.get(key);
  if (!shown || !runs || !check(runs, shown[0], shown[1])) return null;
  const selected = sliceCell(view.runs, span[0], span[1]);
  if (!selectable(selected)) return null;
  const pieces = plannedPieces(live.pieces, tag);
  if (!pieces || !claim(taken, pieces)) return null;
  return { row: target.row, cell: target.cell, field: key, pieces, shown, selected, words: projection(selected.filter(run => !isMediaRun(run))),
    whole: live.until - live.from === span[1] - span[0] && !selected.some(run => run.atom), marks: marksAt(view.runs, span[0] + 1),
    left: nativeLeftAt(view, live.from - live.start), glued: false, seams: [] };
}

function planRanges(script: NativeEditingScript, request: Request, tag: string): PlannedRange[] {
  const context = planContext();
  return request.targets.flatMap(target => planTarget(script, target, request.check, tag, context) ?? []);
}

function rewrittenRanges(planned: readonly PlannedRange[], cat: string, name: string) {
  const key = foldedName(name);
  const differs = (words: string) => isRuledTagCategory(cat) && foldedName(words) !== key;
  const refused = new Set(planned.filter(range => differs(range.words) && !range.whole).map(range => range.field));
  // why: as in an unshared script, a picture or video between the words leaves that cell untagged rather than erased
  return planned.filter(range => !refused.has(range.field)).map(range => ({ ...range, rewrite: differs(range.words) }));
}

function cutSeparators(script: NativeEditingScript, range: PlannedRange, separators: NativeSeparatorEdits, inserting: boolean,
  [from, to]: readonly [number, number] = range.shown): string | null {
  const own: NativeSeparatorEdits = new Map();
  const prefix = planNativeSeparatorEdit(script, own, range.row, range.cell === "visual", from, to, inserting);
  if (prefix === null) return null;
  for (const [key, edit] of own) {
    const known = separators.get(key);
    if (known) known.cuts.push(...edit.cuts); else separators.set(key, edit);
  }
  return prefix;
}

// why: a renamed mention across joined beats goes into the first beat with its separators cut, as Find's replace does
function replacementRuns(script: NativeEditingScript, range: ReturnType<typeof rewrittenRanges>[number], id: string, name: string,
  separators: NativeSeparatorEdits): readonly NativePreparedRun[] | null | undefined {
  if (!range.rewrite) return undefined;
  const runs: Run[] = [{ text: name, marks: withTagStack(range.marks, [id]) }];
  if (range.pieces.length === 1 && !range.seams.length) return prepareNativeRuns(runs);
  const prefix = cutSeparators(script, range, separators, true);
  return prefix === null ? null : prepareNativeRuns(prefix ? [{ text: prefix, marks: {} }, ...runs] : runs);
}

// why: a separator the mention only partly uses holds no marks, so its text moves to the end of the beat before it with
// the matched part tagged; a separator inside the mention stays and is noted on its join, so simultaneous tags agree
function glueRuns(script: NativeEditingScript, range: ReturnType<typeof rewrittenRanges>[number], id: string,
  separators: NativeSeparatorEdits): readonly (readonly NativePreparedRun[] | null | undefined)[] | null {
  if (range.rewrite || !range.seams.length) return [];
  for (const seam of range.seams) if (!seam.whole && cutSeparators(script, range, separators, false, seam.outer) === null) return null;
  return range.seams.map(({ whole, runs: [before, inside, after] }) => whole ? undefined :
    prepareNativeRuns([...before, ...inside.map(run => ({ ...run, marks: withTagStack(run.marks, [id]) })), ...after]));
}

export function tagNativeRanges(script: NativeEditingScript, receipt: NativeTagRanges, cat: string, name: string, stamp?: NativeEditStamp) {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refuseRecord(unavailable);
  return withNativeCommand(script, () => {
    const request = captured.get(receipt), encoded = encodeNativeEditStamp(stamp);
    const clean = typeof name === "string" ? cappedText(name, 80) : "";
    if (!tagCategoryId(cat) || request?.doc !== script.doc || encoded === null || !nativeWellFormed(clean) || isBlankTagName(clean)) {
      return refuseRecord("value");
    }
    const size = script.sizeRefusal?.(true);
    if (size) return refuseRecord(size);
    const ranges = rewrittenRanges(planRanges(script, request, namedTagId(cat, clean)), cat, clean);
    if (!ranges.length) return { kind: "unchanged" } as const;
    const stored = nativePlaceTagName(script, cat, clean), id = namedTagId(cat, stored);
    const separators: NativeSeparatorEdits = new Map();
    const replacements = ranges.map(range => replacementRuns(script, range, id, clean, separators));
    const glues = ranges.map(range => glueRuns(script, range, id, separators));
    const cuts = nativeSeparatorWrites(separators);
    if (replacements.some(runs => runs === null) || glues.some(runs => !runs || runs.some(run => run === null)) || !cuts) return refuseRecord("value");
    const record = planNativeProductionTag(script, cat, stored, clean);
    if (record && typeof record !== "function") return record;
    script.prepareWrite?.();
    return script.doc.transact(() => {
      if (script.closed() || script.reader.isClosed()) return refuseRecord("closed");
      if (record) writeNativeTagRecord(script, stored, record);
      const edited = new Set<string>(), texts = new Map<Text, number>();
      const moves: { readonly piece: NativeLivePiece; readonly runs: readonly NativePreparedRun[] | null; readonly left: NativeLeft | null }[] = [];
      for (const [index, { row, cell, pieces, left, seams }] of ranges.entries()) {
        edited.add(row);
        if ("strandCells" in script) script.preserveTagSource?.(row, cell === "visual");
        const runs = replacements[index], key = nativeTagKey(script.doc, id), mark = runs ? {} : { [key]: true };
        for (const [at, piece] of pieces.entries()) {
          if (!texts.has(piece.text)) texts.set(piece.text, texts.size);
          if (runs) moves.push({ piece, runs: at === 0 ? runs : null, left });
          else for (const [from, to] of piece.stretches) piece.text.format(piece.start + from, to - from, mark);
        }
        for (const [at, seam] of seams.entries()) {
          if (!texts.has(seam.at.text)) texts.set(seam.at.text, texts.size);
          const glue = glues[index]?.[at];
          if (glue) moves.push({ piece: seam.at, runs: glue, left: seam.left });
          else if (!runs && seam.whole) tagNativeSeparator(seam.whole.record, seam.whole.join, cell === "visual", nativeKeyApplication(key));
        }
      }
      moves.sort((a, b) => (texts.get(a.piece.text) ?? 0) - (texts.get(b.piece.text) ?? 0) || b.piece.from - a.piece.from ||
        (b.piece.until - b.piece.from) - (a.piece.until - a.piece.from));
      for (const { piece, runs, left } of moves) {
        const end = runs ? writeNativeRuns(script.doc, piece.text, piece.from, runs, left) : piece.from;
        if (piece.until > piece.from) piece.text.delete(end, piece.until - piece.from);
      }
      for (const cut of cuts) cut();
      if ("strandCells" in script) script.syncVisualOwners?.(ranges.filter(range => range.cell === "visual").map(range => range.row));
      if (encoded) for (const row of edited) writeNativeEditStamp(script, row, encoded);
      return { kind: "written", hits: ranges.length } as const;
    }, script.origin);
  });
}
