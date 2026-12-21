import { cueShortcutRange } from "../../../core/text/cues.ts";
import { cleanMarks, namedTagId, normalizeCell, projection, tagNameOf, tagStack, whoName, withTagStack } from "../../../core/text/runs.ts";
import type { Marks, Run } from "../../../core/text/runs.ts";
import { firstReplacementMarks, marksAt, setMark, sliceCell, typingMarks } from "../../../core/text/edits.ts";
import { toHtml } from "../../../core/text/html.ts";
import { isTagPlaceName, tagCategoryId } from "../../../core/document/tags.ts";
import type { TagCategoryId } from "../../../core/document/tags.ts";
import { changeTaggedSpan } from "../../../core/production/tag-word.ts";
import {
  nativeCellView, nativeItemLength, nativeKeyApplication, nativeMarkKeys, nativeRangeUnits, nativeRunsOf, nativeSeparatorItem, nativeShownSpan, nativeTagKey,
  prepareNativeRuns, writeNativeRuns
} from "./inline.ts";
import type { NativeCellView, NativeDeltaItem, NativeRangeUnits } from "./inline.ts";
import { nativeJoinOf, tagNativeSeparator, writeNativeSeparator } from "./join-separators.ts";
import { nativePlaceTagName, planNativeProductionTag, writeNativeTagEntries, writeNativeTagRecord } from "./registry-commands.ts";
import { copyArgument, RECORD_WRITTEN, refuseRecord } from "./record-values.ts";
import type { NativeRecordOutcome } from "./record-values.ts";
import { transactPreparedNativeCommand, withNativeCommand } from "./script.ts";
import type { NativeEditingScript } from "./script.ts";
import { nativeAvailability, nativeBeatCells, nativeFlowPieces, nativeLiveRange, nativeRangeSnapshot, nativeSeparatorWrites, planNativeSeparatorEdit } from "./text-commands.ts";
import type { NativeLivePiece, NativeRefusal, NativeSeparatorEdits, NativeTextRange, NativeTextTarget } from "./text-commands.ts";
import { nativeWellFormed } from "./values.ts";

export type NativePlainMark = "b" | "i" | "u" | "s" | "hl" | "dir" | "cue";

export type NativeMarkChange =
  | { readonly kind: "plain"; readonly mark: NativePlainMark; readonly on: boolean }
  | { readonly kind: "comment"; readonly id: string; readonly on: boolean }
  | { readonly kind: "link"; readonly href: string | null }
  | { readonly kind: "tag"; readonly id: string; readonly on: boolean };

export type NativeFormatRefusal = NativeRefusal | "mark";

export type NativeFormatOutcome =
  | { readonly kind: "written" }
  | { readonly kind: "unchanged" }
  | { readonly kind: "refused"; readonly reason: NativeFormatRefusal };

export interface NativeVisualLabel {
  readonly cat: TagCategoryId;
  readonly name: string;
  readonly words: string;
  readonly prefix?: string;
  readonly completion?: string | null;
}

export interface NativeTagChange {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly depth: number;
  readonly cat: TagCategoryId;
  readonly name: string;
  readonly words: string;
  readonly completion?: string | null;
}

interface CheckedChange {
  readonly key: string;
  readonly on: boolean;
  readonly carry: Marks;
  readonly family: string | null;
  readonly tag: string | null;
}

interface Writes {
  readonly clear: Readonly<Record<string, null>>;
  readonly set: Readonly<Record<string, true>> | null;
}

const PLAIN: readonly string[] = ["b", "i", "u", "s", "hl", "dir", "cue"];
const APPLICATION = "\u001f";
const WRITTEN: NativeFormatOutcome = Object.freeze({ kind: "written" });
const UNCHANGED: NativeFormatOutcome = Object.freeze({ kind: "unchanged" });

function refused(reason: NativeFormatRefusal): NativeFormatOutcome {
  return Object.freeze({ kind: "refused", reason });
}

function plainChange(mark: unknown, on: unknown): CheckedChange | null {
  if (typeof mark !== "string" || !PLAIN.includes(mark) || typeof on !== "boolean") return null;
  return { key: mark, on, carry: { [mark]: true } as Marks, family: null, tag: null };
}

function commentChange(id: unknown, on: unknown): CheckedChange | null {
  if (!nativeWellFormed(id) || !id || typeof on !== "boolean" || cleanMarks({ cmt: [id] }).cmt?.[0] !== id) return null;
  return { key: "c:" + id, on, carry: { cmt: [id] }, family: null, tag: null };
}

function linkChange(href: unknown): CheckedChange | null {
  if (href === null) return { key: "l:", on: false, carry: {}, family: "l:", tag: null };
  if (!nativeWellFormed(href) || !href || cleanMarks({ href }).href !== href) return null;
  return { key: "l:" + href, on: true, carry: { href }, family: "l:", tag: null };
}

// why: a tag id must have the form the cell's tag markup reads, whether or not the registry names it yet
function tagChange(id: unknown, on: unknown): CheckedChange | null {
  if (!nativeWellFormed(id) || !id || id.includes(APPLICATION) || typeof on !== "boolean" || cleanMarks({ tag: id }).tag !== id || !tagNameOf(id)) return null;
  return { key: "t:" + id, on, carry: withTagStack({}, [id]), family: null, tag: id };
}

// why: every value the caller hands in is read once, here, and the command writes only what this returned
function checkedChange(change: NativeMarkChange): CheckedChange | null {
  try {
    if (!change || typeof change !== "object") return null;
    const value: Readonly<Record<string, unknown>> = change, kind = value.kind;
    if (kind === "plain") return plainChange(value.mark, value.on);
    if (kind === "comment") return commentChange(value.id, value.on);
    if (kind === "link") return linkChange(value.href);
    if (kind === "tag") return tagChange(value.id, value.on);
    return null;
  } catch { return null; }
}

function seenApplications(keys: ReadonlySet<string>, name: string): string[] {
  return nativeMarkKeys(keys, shown => shown === name);
}

// why: design section 2: plain kinds, comments and links write one plain key; a tag writes a fresh application key and
// an untag clears the applications seen on the range; nothing is re-keyed
function writesFor(script: NativeEditingScript, change: CheckedChange, units: NativeRangeUnits): Writes | null {
  if (change.tag !== null) {
    if (change.on) return units.eligible ? { clear: {}, set: { [nativeTagKey(script.doc, change.tag)]: true } } : null;
    const seen = seenApplications(units.keys, change.key);
    return seenApplications(units.shownKeys, change.key).length ? { clear: Object.fromEntries(seen.map(key => [key, null])), set: null } : null;
  }
  if (change.family !== null) {
    const others = [...units.keys].filter(key => key.startsWith(change.family as string) && (!change.on || key !== change.key)).sort();
    const shownOthers = [...units.shownKeys].some(key => key.startsWith(change.family as string) && (!change.on || key !== change.key));
    if (!shownOthers && !(change.on && units.lacking)) return null;
    return { clear: Object.fromEntries(others.map(key => [key, null])), set: change.on ? { [change.key]: true } : null };
  }
  if (change.on) return units.lacking ? { clear: {}, set: { [change.key]: true } } : null;
  return units.shownKeys.has(change.key) ? { clear: { [change.key]: null }, set: null } : null;
}

function planMark(script: NativeEditingScript, pieces: readonly NativeLivePiece[], checked: CheckedChange): (() => NativeFormatOutcome) | null {
  const planned = pieces.flatMap(piece => {
    const units = nativeRangeUnits(piece.items, piece.from - piece.start, piece.until - piece.start, checked.on ? checked.key : null, checked.carry);
    const writes = writesFor(script, checked, units);
    return writes && piece.until > piece.from ? [{ piece, units, writes }] : [];
  });
  if (!planned.length) return null;
  return () => {
    for (const { piece, units, writes } of planned) {
      if (Object.keys(writes.clear).length) piece.text.format(piece.from, piece.until - piece.from, writes.clear);
      // why: a mark goes only on units whose kind can carry it
      if (writes.set) for (const [start, end] of units.stretches) piece.text.format(piece.start + start, end - start, writes.set);
    }
    return WRITTEN;
  };
}

export function planNativeFlowMark(script: NativeEditingScript, pieces: readonly NativeLivePiece[], mark: NativePlainMark, on: boolean) {
  const change = plainChange(mark, on);
  return change ? planMark(script, pieces, change) : undefined;
}

export function planNativeCommentMark(script: NativeEditingScript, snapshot: NonNullable<ReturnType<typeof nativeRangeSnapshot>>, id: string) {
  const checked = commentChange(id, true), live = nativeLiveRange(script, snapshot);
  if (!checked || typeof live === "string") return null;
  return planMark(script, live.pieces, checked);
}

export function formatNativeText(script: NativeEditingScript, range: NativeTextRange, change: NativeMarkChange): NativeFormatOutcome {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refused(unavailable);
  return transactPreparedNativeCommand(script, () => ({
    checked: checkedChange(change), snapshot: nativeRangeSnapshot(range)
  }), ({ checked, snapshot }) => {
    if (!checked) return refused("mark");
    if (!snapshot || snapshot.target.cell === "name") return refused("range");
    const live = nativeLiveRange(script, snapshot);
    if (typeof live === "string") return refused(live);
    return planMark(script, live.pieces, checked)?.() ?? UNCHANGED;
  }, refused);
}

export function formatNativeJoinedText(script: NativeEditingScript, row: string, visual: boolean, from: number, to: number,
  mark: NativePlainMark | "link", href?: string): NativeFormatOutcome {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refused(unavailable);
  return transactPreparedNativeCommand(script, () => mark === "link" ? linkChange(href) : plainChange(mark, true), checked => {
    if (!checked || mark === "link" && !href) return refused("mark");
    if (!nativeWellFormed(row) || typeof visual !== "boolean" || from >= to || !script.reader.row(row)) return refused("range");
    const pieces = nativeFlowPieces(script, row, false, from, to, visual);
    if (!pieces) return refused("range");
    // why: A join can display an unformatted separator even when every selected word already carries the mark.
    const on = mark === "link" || pieces.some(piece => nativeRangeUnits(piece.items, piece.from - piece.start,
      piece.until - piece.start, checked.key, checked.carry).lacking > 0);
    return planMark(script, pieces, on ? checked : { ...checked, on: false })?.() ?? UNCHANGED;
  }, refused);
}

export function formatNativeCue(script: NativeEditingScript, beat: string, offset: number): NativeFormatOutcome {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refused(unavailable);
  if (!nativeWellFormed(beat) || !Number.isSafeInteger(offset) || offset <= 0) return refused("range");
  return transactPreparedNativeCommand(script, () => null, () => {
    const row = script.reader.row(beat);
    if (!row) return refused("missing");
    const span = cueShortcutRange(row.narration, offset);
    if (!span || offset > span.to) return UNCHANGED;
    const pieces = script.reader.narrationPieces(beat, span.from, span.to);
    return planMark(script, pieces, { key: "cue", on: true, carry: { cue: true }, family: null, tag: null })?.() ?? UNCHANGED;
  }, refused);
}

function writeLabel(script: NativeEditingScript, cat: TagCategoryId, name: string, like: string, write: () => void): NativeRecordOutcome {
  const record = planNativeProductionTag(script, cat, name, like);
  if (record && typeof record !== "function") return record;
  script.prepareWrite?.();
  const own = isTagPlaceName(name);
  if (record && !own) writeNativeTagEntries(script, record);
  script.doc.transact(() => {
    if (own) record?.();
    write();
  }, script.origin);
  return RECORD_WRITTEN;
}

export function completeNativeTypedTag(script: NativeEditingScript, beat: string, cell: "narration" | "visual", from: number, to: number,
  label: { readonly cat: TagCategoryId | "who"; readonly name: string; readonly words: string }): NativeRecordOutcome {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refuseRecord(unavailable);
  return withNativeCommand(script, () => {
    const input = copyArgument(() => ({ ...label }));
    const size = script.sizeRefusal?.(true);
    if (size) return refuseRecord(size);
    if (script.closed() || script.reader.isClosed()) return refuseRecord("closed");
    if (!input) return refuseRecord("value");
    const { cat, name, words } = input.value;
    if (typeof name !== "string" || !name || typeof words !== "string" || !words) return refuseRecord("value");
    if (cat === "who" ? cell !== "visual" || !words.startsWith("@") || whoName(name) !== name : !tagCategoryId(cat)) return refuseRecord("value");
    const item = cat === "who" ? name : nativePlaceTagName(script, cat, name);
    const tag = cat === "who" ? null : tagChange(namedTagId(cat, item), true)?.tag;
    if (cat !== "who" && !tag) return refuseRecord("value");
    if (!nativeWellFormed(beat) || cell !== "visual" && cell !== "narration") return refuseRecord("range");
    const visual = cell === "visual";
    const pieces = nativeFlowPieces(script, beat, false, from, to, visual)?.filter(piece => piece.until > piece.from);
    const first = pieces?.[0];
    if (!pieces || !first || to - from !== words.length) return refuseRecord("range");
    const selected: Run[] = [];
    for (const piece of pieces) {
      const view = nativeCellView(piece.items), span = nativeShownSpan(view, piece.from - piece.start, piece.until - piece.start);
      if (!span || view.unknown) return refuseRecord("range");
      selected.push(...sliceCell(view.runs, span[0], span[1]));
    }
    if (selected.some(run => run.atom || run.marks.href || run.marks.tag)) return refuseRecord("range");
    if (/[\r\n]/.test(words)) return refuseRecord("range");
    const edits: NativeSeparatorEdits = new Map();
    let stored = words;
    for (const seam of script.reader.projectedSeams(beat, visual).toReversed()) {
      if (!seam.glue || seam.end <= from || seam.start >= to) continue;
      if (seam.start <= from || seam.end > to || words.slice(seam.start - from, seam.end - from) !== seam.glue) return refuseRecord("range");
      stored = stored.slice(0, seam.start - from) + stored.slice(seam.end - from);
    }
    if (projection(selected) !== stored || planNativeSeparatorEdit(script, edits, beat, visual, from, to, true) !== "") return refuseRecord("range");
    const cuts = nativeSeparatorWrites(edits);
    if (!cuts) return refuseRecord("range");
    const replacement = prepareNativeRuns(tag ? [{ text: name, marks: { ...firstReplacementMarks(selected[0]), tag } }]
      : [{ atom: "who", name, text: "@" + name, marks: cleanMarks(typingMarks(selected, 1), true) }]);
    if (!replacement) return refuseRecord("range");
    const write = () => {
      // why: moved members can share one text in a different order from the visible row
      for (const piece of pieces.toSorted((a, b) => b.from - a.from)) {
        const at = piece === first ? writeNativeRuns(script.doc, piece.text, piece.from, replacement, null) : piece.from;
        piece.text.delete(at, piece.until - piece.from);
      }
      for (const cut of cuts) cut();
    };
    if (cat !== "who") return writeLabel(script, cat, item, name, () => {
      write();
      if (visual && "strandCells" in script) script.syncVisualOwners?.([beat]);
    });
    script.prepareWrite?.();
    script.doc.transact(() => {
      write();
      if ("strandCells" in script) script.syncVisualOwners?.([beat]);
    }, script.origin);
    return RECORD_WRITTEN;
  });
}

export function labelNativeVisual(script: NativeEditingScript, range: NativeTextRange, label: NativeVisualLabel): NativeRecordOutcome {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refuseRecord(unavailable);
  return withNativeCommand(script, () => {
    const snapshot = nativeRangeSnapshot(range), input = copyArgument(() => ({ ...label }));
    const size = script.sizeRefusal?.(true);
    if (size) return refuseRecord(size);
    if (script.closed() || script.reader.isClosed()) return refuseRecord("closed");
    if (!snapshot || snapshot.target.cell !== "visual") return refuseRecord("range");
    if (!input) return refuseRecord("value");
    const { cat, name, words, prefix = "", completion = null } = input.value;
    if (!tagCategoryId(cat) || typeof name !== "string" || typeof words !== "string" || !words || typeof prefix !== "string" ||
      completion !== null && (typeof completion !== "string" || !completion)) return refuseRecord("value");
    const item = nativePlaceTagName(script, cat, name), checked = tagChange(namedTagId(cat, item), true);
    if (!checked?.tag) return refuseRecord("value");
    const live = nativeLiveRange(script, snapshot);
    if (typeof live === "string") return refuseRecord(live);
    const view = nativeCellView(live.items), span = nativeShownSpan(view, live.from - live.start, live.until - live.start);
    if (!span || view.unknown || view.text.slice(span[0], span[1]) !== prefix + words) return refuseRecord("range");
    const [from, until] = span, start = from + prefix.length, stored = live.from + prefix.length;
    const selected = sliceCell(view.runs, from, until);
    if (selected.some(run => run.atom || run.marks.href) || sliceCell(view.runs, from, start).some(run => run.marks.tag)) {
      return refuseRecord("range");
    }
    const marked = setMark(view.runs, start, until, "tag", checked.tag);
    if (toHtml(marked) === toHtml(view.runs)) return refuseRecord("range");
    const plan = !completion && planMark(script, [{ ...live, from: stored }], checked);
    // why: replaced words lend their first character's marks to the name, as replaceText does in an unshared script
    const carried = prefix ? marksAt(view.runs, start) : firstReplacementMarks(selected[0]) ?? {};
    const replacement = completion && !selected.some(run => run.marks.tag)
      ? prepareNativeRuns([{ text: completion, marks: { ...carried, tag: checked.tag } }]) : null;
    if (!plan && !replacement) return refuseRecord("range");
    return writeLabel(script, cat, item, name, () => {
      if (replacement) {
        const end = writeNativeRuns(script.doc, live.text, stored, replacement, null);
        live.text.delete(end, words.length);
      } else if (plan) plan();
      if (prefix) live.text.delete(live.from, prefix.length);
      if ("strandCells" in script) script.syncVisualOwners?.([snapshot.target.beat]);
    });
  });
}

interface HiddenApplication {
  readonly from: number;
  readonly until: number;
  readonly keys: readonly string[];
}

interface ChangedPiece {
  readonly piece: NativeLivePiece;
  readonly from: number;
  readonly until: number;
  readonly cleared: ReadonlySet<string>;
  readonly hidden: readonly HiddenApplication[];
  readonly view: NativeCellView;
  readonly shown: readonly [number, number];
}

// why: an application of the changed tag that reaches under a crossing tag is cleared there too, or it would
// show on those letters once its shown part changes (#2139)
function hiddenApplications(items: readonly NativeDeltaItem[], view: NativeCellView, from: number, until: number,
  cleared: ReadonlySet<string>): HiddenApplication[] {
  const hidden: HiddenApplication[] = [];
  let offset = 0, unit = 0;
  for (const item of items) {
    const start = offset, end = offset + nativeItemLength(item);
    offset = end;
    while (unit < view.ends.length && (view.ends[unit] ?? 0) <= start) unit++;
    const shownKeys = unit < view.ends.length && (view.ends[unit] ?? 0) <= end ? view.lefts[unit]?.keys ?? [] : [];
    const keys = [...cleared].filter(key => item.attributes?.[key] === true && !shownKeys.includes(key));
    if (!keys.length) continue;
    for (const [left, right] of [[start, Math.min(end, from)], [Math.max(start, until), end]] as const) {
      if (right > left) hidden.push({ from: left, until: right, keys });
    }
  }
  return hidden;
}

function withoutHidden(items: readonly NativeDeltaItem[], hidden: readonly HiddenApplication[]): NativeDeltaItem[] {
  if (!hidden.length) return [...items];
  const out: NativeDeltaItem[] = [];
  let offset = 0;
  for (const item of items) {
    const start = offset, end = offset + nativeItemLength(item);
    offset = end;
    const here = hidden.filter(stretch => stretch.from < end && stretch.until > start);
    const without = (keys: readonly string[]) => keptOf(item, new Set(keys));
    if (!here.length) out.push(item);
    else if (typeof item.insert !== "string") out.push({ ...item, attributes: without(here.flatMap(stretch => stretch.keys)) });
    else {
      const value = item.insert;
      const cuts = [...new Set([start, end, ...here.flatMap(stretch => [stretch.from, stretch.until])])]
        .filter(at => at >= start && at <= end).sort((a, b) => a - b);
      for (let index = 1; index < cuts.length; index++) {
        const left = cuts[index - 1] as number, right = cuts[index] as number;
        const inside = here.find(stretch => stretch.from <= left && stretch.until >= right);
        out.push({ ...item, insert: value.slice(left - start, right - start), ...inside ? { attributes: without(inside.keys) } : {} });
      }
    }
  }
  return out;
}

function keptOf(item: NativeDeltaItem, cleared: ReadonlySet<string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(item.attributes ?? {}).filter(([key]) => !cleared.has(key)));
}

function keptAttributes(items: readonly NativeDeltaItem[], from: number, cleared: ReadonlySet<string>): Record<string, unknown> {
  let offset = 0;
  for (const item of items) {
    offset += nativeItemLength(item);
    if (offset > from && typeof item.insert === "string") return keptOf(item, cleared);
  }
  return {};
}

function changedItems(items: readonly NativeDeltaItem[], from: number, until: number, cleared: ReadonlySet<string>, key: string,
  completion: string | null | undefined): NativeDeltaItem[] {
  const out: NativeDeltaItem[] = [];
  let offset = 0, named = false;
  for (const item of items) {
    const start = offset, end = offset + nativeItemLength(item);
    offset = end;
    if (end <= from || start >= until || typeof item.insert !== "string") { out.push(item); continue; }
    const value = item.insert, attributes = { ...keptOf(item, cleared), [key]: true };
    if (start < from) out.push({ ...item, insert: value.slice(0, from - start) });
    if (completion === null) out.push({ ...item, insert: value.slice(Math.max(from, start) - start, Math.min(until, end) - start), attributes });
    else if (completion !== undefined && !named) { out.push({ ...item, insert: completion, attributes }); named = true; }
    if (end > until) out.push({ ...item, insert: value.slice(until - start) });
  }
  return out;
}

function changedPieces(script: NativeEditingScript, target: NativeTextTarget, start: number, end: number, removed: string): ChangedPiece[] | null {
  const pieces = nativeFlowPieces(script, target.beat, false, start, end, target.cell === "visual");
  if (!pieces) return null;
  const changed: ChangedPiece[] = [];
  for (const piece of pieces) {
    const from = piece.from - piece.start, until = piece.until - piece.start, view = nativeCellView(piece.items);
    const shown = nativeShownSpan(view, from, until);
    if (!shown || view.unknown) return null;
    const cleared = new Set(seenApplications(nativeRangeUnits(piece.items, from, until, null, {}).keys, removed));
    const hidden = hiddenApplications(piece.items, view, from, until, cleared);
    if (shown[1] > shown[0]) changed.push({ piece, from, until, view, shown, cleared, hidden });
  }
  return changed;
}

function readingUnits(runs: readonly Run[]): { readonly unit: string; readonly stack: readonly string[] }[] {
  return runs.flatMap(run => {
    if (run.atom) return [{ unit: toHtml([run]), stack: [] }];
    const plain = toHtml([{ text: "x", marks: withTagStack(run.marks, []) }]);
    return Array.from({ length: run.text.length }, (_, at) => ({ unit: run.text.charAt(at) + plain, stack: tagStack(run.marks) }));
  });
}

// why: tags on exactly the same letters may nest either way in a shared script, as the writers' keys order them; text,
// other marks, the tags on each letter and the nesting of tags with different extents must match the unshared change
function sameReading(actual: readonly Run[], wanted: readonly Run[]): boolean {
  const read = (runs: readonly Run[]) => {
    const units = readingUnits(runs);
    const extent = (at: number, id: string) => {
      let from = at, to = at + 1;
      while (from > 0 && units[from - 1]?.stack.includes(id)) from--;
      while (to < units.length && units[to]?.stack.includes(id)) to++;
      return from + ":" + to;
    };
    return units.map(({ unit, stack }, at) => {
      const groups: string[][] = [];
      let last = "";
      for (const id of stack) {
        const here = extent(at, id);
        if (here === last) groups.at(-1)?.push(id); else groups.push([id]);
        last = here;
      }
      return JSON.stringify([unit, groups.map(group => group.sort())]);
    }).join("\n");
  };
  return read(actual) === read(wanted);
}

function rewrittenAt(completion: string | null, index: number): string | null | undefined {
  return completion === null ? null : index === 0 ? completion : undefined;
}

function changedCell(cell: { readonly text: unknown; readonly start: number; readonly items: readonly NativeDeltaItem[] },
  pieces: readonly ChangedPiece[], key: string, completion: string | null): NativeDeltaItem[] {
  const mine = [...pieces.entries()].filter(([, { piece }]) => piece.text === cell.text && piece.start === cell.start);
  let items = withoutHidden(cell.items, mine.flatMap(([, { hidden }]) => hidden));
  for (const [index, { from, until, cleared }] of mine.reverse()) items = changedItems(items, from, until, cleared, key, rewrittenAt(completion, index));
  return items;
}

// why: the reader orders a row's tags over all its members' items, so a tag running across joined rows nests by its
// extent in the row, not in one stored piece (#2140)
function changedRow(script: NativeEditingScript, beat: string, visual: boolean, pieces: readonly ChangedPiece[], key: string,
  completion: string | null, crossed: ReadonlySet<string> = new Set()): Run[] {
  const members = script.reader.rowMembers(beat), items: NativeDeltaItem[] = [];
  for (const member of members.length ? members : [{ id: beat, glue: "", visualGlue: "" }]) {
    const own = nativeBeatCells(script, member.id, visual).flatMap(cell => changedCell(cell, pieces, key, completion));
    const glue = crossed.has(member.id) && completion !== null ? "" : visual ? member.visualGlue : member.glue;
    const noted = [...(visual ? member.visualGlueTags : member.glueTags) ?? [], ...crossed.has(member.id) ? [nativeKeyApplication(key)] : []];
    if (glue && (items.length && own.length || (visual ? member.keepVisualGlue : member.keepGlue))) {
      items.push(nativeSeparatorItem(glue, noted, items, own));
    }
    items.push(...own);
  }
  return nativeRunsOf(items);
}

function readTagChange(value: NativeTagChange) {
  const { id, start, end, depth, cat, name, words, completion = null } = value;
  if (typeof id !== "string" || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(depth) ||
    start < 0 || end <= start || depth < 0 || !tagCategoryId(cat) || typeof name !== "string" || typeof words !== "string" ||
    words.length !== end - start || completion !== null && (typeof completion !== "string" || !completion)) return null;
  const added = tagChange(namedTagId(cat, name), true), removed = tagChange(id, false);
  if (!added?.tag || !removed?.tag || added.tag === removed.tag) return null;
  return { span: { from: start, to: end, depth, id: removed.tag }, cat, name, words, completion, added: added.tag, removed: removed.key };
}

export function changeNativeTag(script: NativeEditingScript, target: NativeTextTarget, change: NativeTagChange): NativeRecordOutcome {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refuseRecord(unavailable);
  return withNativeCommand(script, () => {
    const input = copyArgument(() => ({ target: { ...target }, change: { ...change } }));
    const size = script.sizeRefusal?.(true);
    if (size) return refuseRecord(size);
    if (script.closed() || script.reader.isClosed()) return refuseRecord("closed");
    const { beat, cell } = input?.value.target ?? {};
    if (typeof beat !== "string" || cell !== "visual" && cell !== "narration") return refuseRecord("range");
    const asked = input && readTagChange(input.value.change);
    const checked = asked && readTagChange({ ...input.value.change, name: nativePlaceTagName(script, asked.cat, asked.name) });
    if (!checked) return refuseRecord("value");
    const { span, cat, name, words, completion, added, removed } = checked;
    if (!script.reader.row(beat)) return refuseRecord("missing");
    const runs = changedRow(script, beat, cell === "visual", [], "", null);
    const expected = projection(runs).slice(span.from, span.to) === words ? changeTaggedSpan(runs, span, added, completion) : null;
    const pieces = expected && changedPieces(script, { beat, cell }, span.from, span.to, removed);
    const seams = script.reader.projectedSeams(beat, cell === "visual").filter(seam => seam.end > seam.start && seam.end > span.from && seam.start < span.to);
    const gaps = seams.flatMap(seam => {
      const record = "beats" in script.roots ? script.roots.beats.get(seam.member) : undefined, join = nativeJoinOf(record);
      return record && join && span.from < seam.start && seam.end < span.to ? [{ seam, record, join }] : [];
    });
    const stored = gaps.toReversed().reduce((text, { seam }) => text.slice(0, seam.start - span.from) + text.slice(seam.end - span.from), words);
    if (!expected || !pieces?.length || gaps.length !== seams.length ||
      pieces.map(({ view, shown }) => view.text.slice(...shown)).join("") !== stored) return refuseRecord("range");
    const key = nativeTagKey(script.doc, added), crossed = new Set(gaps.map(({ seam }) => seam.member));
    let at = span.from;
    for (const [index, { piece, from, until, view, shown, cleared, hidden }] of pieces.entries()) {
      if (completion === null) at = gaps.find(({ seam }) => seam.start === at)?.seam.end ?? at;
      const rewritten = rewrittenAt(completion, index);
      const length = rewritten === null ? shown[1] - shown[0] : rewritten?.length ?? 0;
      const wanted = normalizeCell([...sliceCell(view.runs, 0, shown[0]), ...sliceCell(expected, at, at + length), ...sliceCell(view.runs, shown[1])]);
      at += length;
      if (!sameReading(nativeRunsOf(changedItems(withoutHidden(piece.items, hidden), from, until, cleared, key, rewritten)), wanted)) return refuseRecord("range");
    }
    if (!sameReading(changedRow(script, beat, cell === "visual", pieces, key, completion, crossed), expected)) return refuseRecord("range");
    const record = planNativeProductionTag(script, cat, name, asked.name);
    if (record && typeof record !== "function") return record;
    script.prepareWrite?.();
    script.doc.transact(() => {
      if (record) {
        if ("strandCells" in script && script.standalone) record();
        else writeNativeTagRecord(script, name, record);
      }
      for (const { piece, hidden } of pieces) {
        for (const stretch of hidden) {
          piece.text.format(piece.start + stretch.from, stretch.until - stretch.from, Object.fromEntries(stretch.keys.map(old => [old, null])));
        }
      }
      for (const { record, join } of gaps) {
        if (completion === null) tagNativeSeparator(record, join, cell === "visual", nativeKeyApplication(key));
        else writeNativeSeparator(record, join, cell === "visual", "");
      }
      if (completion === null) {
        for (const { piece, cleared } of pieces) {
          piece.text.format(piece.from, piece.until - piece.from, { ...Object.fromEntries([...cleared].map(old => [old, null])), [key]: true });
        }
        if (cell === "visual" && "strandCells" in script) script.syncVisualOwners?.([beat]);
        return;
      }
      for (const { piece } of pieces.slice(1).reverse()) piece.text.delete(piece.from, piece.until - piece.from);
      const [first] = pieces as [ChangedPiece];
      first.piece.text.insert(first.piece.from, completion, { ...keptAttributes(first.piece.items, first.from, first.cleared), [key]: true });
      first.piece.text.delete(first.piece.from + completion.length, first.piece.until - first.piece.from);
      if (cell === "visual" && "strandCells" in script) script.syncVisualOwners?.([beat]);
    }, script.origin);
    return RECORD_WRITTEN;
  });
}
