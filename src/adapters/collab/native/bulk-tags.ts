import type { Text } from "yjs";
import { tagCategoryId } from "../../../core/document/tags.ts";
import { cappedText } from "../../../core/document/text-policy.ts";
import { bulkTagOccurrences, isBlankTagName } from "../../../core/production/tags.ts";
import { isMediaRun, namedTagId } from "../../../core/text/runs.ts";
import type { Run } from "../../../core/text/runs.ts";
import { nativeCellView, nativeRangeUnits, nativeShownSpan, nativeTagKey } from "./inline.ts";
import type { NativeCellView, NativeDeltaItem } from "./inline.ts";
import { refuseRecord } from "./record-values.ts";
import { planNativeProductionTag, writeAtomicNativeTagEntry } from "./registry-commands.ts";
import { withNativeCommand } from "./script.ts";
import type { NativeScript } from "./script.ts";
import {
  anchorNativeText, captureNativeTextIdentity, encodeNativeEditStamp, nativeAvailability, nativeLiveRange, nativeRangeSnapshot, writeNativeEditStamp
} from "./text-commands.ts";
import type { NativeEditStamp, NativeTextRange } from "./text-commands.ts";
import { nativeWellFormed } from "./values.ts";

type ShownRow = { readonly id: string; readonly visualText?: string | null | undefined };
type Target = { readonly range: NativeTextRange; readonly intact: () => boolean };

export interface NativeBulkTagTargets {
  readonly hits: number;
}

const captured = new WeakMap<NativeBulkTagTargets, {
  readonly doc: NativeScript["doc"]; readonly needle: string; readonly matchCase: boolean; readonly targets: readonly Target[];
}>();

function visualMatches(runs: readonly Run[], needle: string, matchCase: boolean) {
  if (!runs.some(isMediaRun)) return bulkTagOccurrences(runs, needle, matchCase).found;
  const visible: Run[] = [], offsets: number[] = [];
  let offset = 0;
  for (const run of runs) {
    if (isMediaRun(run)) { offset++; continue; }
    visible.push(run);
    const length = run.atom ? 1 : run.text.length;
    for (let index = 0; index < length; index++) offsets.push(offset++);
  }
  return bulkTagOccurrences(visible, needle, matchCase).found.map(({ from, to }) => ({
    from: offsets[from] as number, to: (offsets[to - 1] as number) + 1
  }));
}

export function captureNativeBulkTags(script: NativeScript, rows: readonly ShownRow[], needle: string, matchCase: boolean): NativeBulkTagTargets | null {
  if (nativeAvailability(script) || !nativeWellFormed(needle) || needle.length > 80 || isBlankTagName(needle)) return null;
  const targets: Target[] = [];
  const views = new Map<readonly NativeDeltaItem[], NativeCellView>();
  for (const shown of rows) {
    const row = script.reader.row(shown.id);
    if (!row || row.visualText !== (shown.visualText ?? "")) continue;
    for (const match of visualMatches(row.visual, needle, matchCase)) {
      const from = script.reader.visualCaret(row.id, match.from), to = script.reader.visualCaret(row.id, match.to);
      if (!from || !to || from.beat !== to.beat) continue;
      const anchor = anchorNativeText(script, { beat: from.beat, cell: "visual" }, from.offset, to.offset, undefined, views);
      if (anchor.kind !== "anchored") continue;
      const intact = captureNativeTextIdentity(script, anchor.range);
      if (intact) targets.push({ range: anchor.range, intact });
    }
  }
  const receipt = Object.freeze({ hits: targets.length });
  captured.set(receipt, { doc: script.doc, needle, matchCase, targets });
  return receipt;
}

function planMatches(script: NativeScript, { needle, matchCase, targets }: NonNullable<ReturnType<typeof captured.get>>, tag: string) {
  const eligible = new Map<string, Map<number, number>>();
  const cells = new Map<Text, ReturnType<typeof nativeCellView>>();
  return targets.flatMap(({ range, intact }) => {
    if (!intact()) return [];
    const snapshot = nativeRangeSnapshot(range);
    if (!snapshot) return [];
    const live = nativeLiveRange(script, snapshot);
    if (typeof live === "string") return [];
    let view = cells.get(live.text);
    if (!view) { view = nativeCellView(live.items); cells.set(live.text, view); }
    const span = nativeShownSpan(view, live.from - live.start, live.until - live.start);
    if (!span || view.unknown) return [];
    const from = script.reader.visualPoint(range.target.beat, span[0]), to = script.reader.visualPoint(range.target.beat, span[1]);
    if (!from || !to) return [];
    let matches = eligible.get(from.row);
    if (!matches) {
      const row = script.reader.row(from.row);
      if (!row) return [];
      matches = new Map(visualMatches(row.visual, needle, matchCase).map(hit => [hit.from, hit.to]));
      eligible.set(from.row, matches);
    }
    if (matches.get(from.offset) !== to.offset) return [];
    const { stretches } = nativeRangeUnits(live.items, live.from - live.start, live.until - live.start, null, { tag });
    return [{ row: from.row, text: live.text, start: live.start, stretches }];
  });
}

export function bulkTagNativeVisual(script: NativeScript, receipt: NativeBulkTagTargets, cat: string, stamp?: NativeEditStamp) {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refuseRecord(unavailable);
  return withNativeCommand(script, () => {
    const request = captured.get(receipt), encoded = encodeNativeEditStamp(stamp);
    if (!tagCategoryId(cat) || request?.doc !== script.doc || encoded === null) return refuseRecord("value");
    const size = script.sizeRefusal?.(true);
    if (size) return refuseRecord(size);
    const name = cappedText(request.needle, 80), id = namedTagId(cat, name);
    const matches = planMatches(script, request, id);
    if (!matches.length) return { kind: "unchanged" } as const;
    const record = planNativeProductionTag(script, cat, name);
    if (record && typeof record !== "function") return record;
    script.prepareWrite?.();
    return script.doc.transact(() => {
      if (script.closed() || script.reader.isClosed()) return refuseRecord("closed");
      if (record) writeAtomicNativeTagEntry(script, record);
      const edited = new Set<string>();
      for (const { row, text, start, stretches } of matches) {
        const mark = { [nativeTagKey(script.doc, id)]: true };
        for (const [from, to] of stretches) text.format(start + from, to - from, mark);
        edited.add(row);
      }
      if (encoded) for (const row of edited) writeNativeEditStamp(script, row, encoded);
      return { kind: "written", hits: matches.length } as const;
    }, script.origin);
  });
}
