import type { Text } from "yjs";
import { isRuledTagCategory, tagCategoryId } from "../../../core/document/tags.ts";
import { cappedText } from "../../../core/document/text-policy.ts";
import { foldedName, isBlankTagName } from "../../../core/production/tags.ts";
import { marksAt, sliceCell } from "../../../core/text/edits.ts";
import { isMediaRun, namedTagId, projection, withTagStack } from "../../../core/text/runs.ts";
import type { Run } from "../../../core/text/runs.ts";
import { nativeCellView, nativeLeftAt, nativeRangeUnits, nativeShownSpan, nativeTagKey, prepareNativeRuns, writeNativeRuns } from "./inline.ts";
import type { NativeCellView, NativeDeltaItem } from "./inline.ts";
import { refuseRecord } from "./record-values.ts";
import { planNativeProductionTag, writeAtomicNativeTagEntry } from "./registry-commands.ts";
import { withNativeCommand } from "./script.ts";
import type { NativeScript } from "./script.ts";
import {
  anchorNativeText, captureNativeTextIdentity, encodeNativeEditStamp, nativeAvailability, nativeLiveRange, nativeRangeSnapshot,
  writeNativeEditStamp
} from "./text-commands.ts";
import type { NativeEditStamp, NativeTextRange } from "./text-commands.ts";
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

interface Target {
  readonly row: string;
  readonly cell: "visual" | "narration";
  readonly range: NativeTextRange;
  readonly intact: () => boolean;
}

const captured = new WeakMap<NativeTagRanges, {
  readonly doc: NativeScript["doc"]; readonly targets: readonly Target[]; readonly check: NativeTagRangeCheck;
}>();

function rowRuns(script: NativeScript, row: string, cell: Target["cell"]): readonly Run[] | null {
  const read = script.reader.row(row);
  return read ? cell === "visual" ? read.visual : read.narration : null;
}

// why: callers name ranges as the row shows them; each is anchored to its beat's stored letters, so a co-writer's edit
// elsewhere moves it and an edit inside it makes the write skip it
export function captureNativeTagRanges(script: NativeScript, targets: readonly NativeTagRangeTarget[], check: NativeTagRangeCheck): NativeTagRanges | null {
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
    if (!first || !last || first.beat !== last.beat) continue;
    const anchor = anchorNativeText(script, { beat: first.beat, cell }, first.offset, last.offset, undefined, views);
    if (anchor.kind !== "anchored") continue;
    const intact = captureNativeTextIdentity(script, anchor.range);
    if (intact) kept.push({ row, cell, range: anchor.range, intact });
  }
  const receipt = Object.freeze({ hits: kept.length });
  captured.set(receipt, { doc: script.doc, targets: kept, check });
  return receipt;
}

function shownRowSpan(script: NativeScript, target: Target, text: Text, from: number, until: number, span: readonly [number, number]) {
  if (target.cell === "narration") {
    const start = script.reader.narrationOffset(target.row, { type: text, index: from, assoc: 0 });
    const end = script.reader.narrationOffset(target.row, { type: text, index: until, assoc: -1 });
    return start === null || end === null ? null : [start, end] as const;
  }
  const start = script.reader.visualPoint(target.range.target.beat, span[0]), end = script.reader.visualPoint(target.range.target.beat, span[1]);
  return start?.row === target.row && end?.row === target.row ? [start.offset, end.offset] as const : null;
}

function planRanges(script: NativeScript, request: NonNullable<ReturnType<typeof captured.get>>, tag: string) {
  const runsOf = new Map<string, readonly Run[] | null>();
  const views = new Map<readonly NativeDeltaItem[], NativeCellView>();
  const taken: { readonly text: Text; readonly from: number; readonly until: number }[] = [];
  return request.targets.flatMap(target => {
    if (!target.intact()) return [];
    const snapshot = nativeRangeSnapshot(target.range);
    const live = snapshot && nativeLiveRange(script, snapshot);
    if (!live || typeof live === "string" || live.pieces.length !== 1) return [];
    const view = views.get(live.items) ?? nativeCellView(live.items);
    views.set(live.items, view);
    const span = nativeShownSpan(view, live.from - live.start, live.until - live.start);
    if (!span || view.unknown || span[1] <= span[0]) return [];
    const shown = shownRowSpan(script, target, live.text, live.from, live.until, span);
    const key = target.cell + ":" + target.row;
    if (!runsOf.has(key)) runsOf.set(key, rowRuns(script, target.row, target.cell));
    const runs = runsOf.get(key);
    if (!shown || !runs || !request.check(runs, shown[0], shown[1])) return [];
    const selected = sliceCell(view.runs, span[0], span[1]);
    if (selected.some(run => run.marks.tag || run.marks.href || run.atom && !isMediaRun(run))) return [];
    const units = nativeRangeUnits(live.items, live.from - live.start, live.until - live.start, null, { tag });
    // why: a tag stored on these letters but hidden under a crossing one would nest with the new tag, which solo never does
    if ([...units.keys].some(key => key.startsWith("t:"))) return [];
    if (taken.some(other => other.text === live.text && other.from < live.until && live.from < other.until)) return [];
    taken.push({ text: live.text, from: live.from, until: live.until });
    const words = projection(selected.filter(run => !isMediaRun(run)));
    const whole = live.until - live.from === span[1] - span[0] && !selected.some(run => run.atom);
    return [{ row: target.row, field: key, text: live.text, start: live.start, from: live.from, until: live.until, stretches: units.stretches,
      words, whole, marks: marksAt(view.runs, span[0] + 1), left: nativeLeftAt(view, live.from - live.start) }];
  });
}

function rewrittenRanges(planned: ReturnType<typeof planRanges>, cat: string, name: string) {
  const key = foldedName(name);
  const differs = (words: string) => isRuledTagCategory(cat) && foldedName(words) !== key;
  const refused = new Set(planned.filter(range => differs(range.words) && !range.whole).map(range => range.field));
  // why: as in an unshared script, a picture or video between the words leaves that cell untagged rather than erased
  const texts = new Map(planned.map((range, index) => [range.text, index]));
  return planned.filter(range => !refused.has(range.field)).map(range => ({ ...range, rewrite: differs(range.words) }))
    .sort((a, b) => (texts.get(a.text) ?? 0) - (texts.get(b.text) ?? 0) || b.from - a.from);
}

export function tagNativeRanges(script: NativeScript, receipt: NativeTagRanges, cat: string, name: string, stamp?: NativeEditStamp) {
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
    const id = namedTagId(cat, clean);
    const ranges = rewrittenRanges(planRanges(script, request, id), cat, clean);
    if (!ranges.length) return { kind: "unchanged" } as const;
    const replacements = ranges.map(range => range.rewrite ? prepareNativeRuns([{ text: clean, marks: withTagStack(range.marks, [id]) }]) : []);
    if (replacements.some(runs => !runs)) return refuseRecord("value");
    const record = planNativeProductionTag(script, cat, clean);
    if (record && typeof record !== "function") return record;
    script.prepareWrite?.();
    return script.doc.transact(() => {
      if (script.closed() || script.reader.isClosed()) return refuseRecord("closed");
      if (record) writeAtomicNativeTagEntry(script, record);
      const edited = new Set<string>();
      for (const [index, { row, text, start, from, until, stretches, rewrite, left }] of ranges.entries()) {
        edited.add(row);
        if (rewrite) {
          const end = writeNativeRuns(script.doc, text, from, replacements[index] ?? [], left);
          text.delete(end, until - from);
          continue;
        }
        const mark = { [nativeTagKey(script.doc, id)]: true };
        for (const [from, to] of stretches) text.format(start + from, to - from, mark);
      }
      if (encoded) for (const row of edited) writeNativeEditStamp(script, row, encoded);
      return { kind: "written", hits: ranges.length } as const;
    }, script.origin);
  });
}
