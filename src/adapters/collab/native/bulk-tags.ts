import { cappedText } from "../../../core/document/text-policy.ts";
import { bulkTagOccurrences, isBlankTagName } from "../../../core/production/tags.ts";
import { isMediaRun } from "../../../core/text/runs.ts";
import type { Run } from "../../../core/text/runs.ts";
import { refuseRecord } from "./record-values.ts";
import type { NativeScript } from "./script.ts";
import { captureNativeTagRanges, tagNativeRanges } from "./tag-ranges.ts";
import type { NativeTagRanges } from "./tag-ranges.ts";
import { nativeAvailability } from "./text-commands.ts";
import type { NativeEditStamp } from "./text-commands.ts";
import { nativeWellFormed } from "./values.ts";

type ShownRow = { readonly id: string; readonly visualText?: string | null | undefined };

const needles = new WeakMap<NativeTagRanges, string>();

function cellMatches(runs: readonly Run[], needle: string, matchCase: boolean) {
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

export function captureNativeBulkTags(script: NativeScript, rows: readonly ShownRow[], needle: string, matchCase: boolean): NativeTagRanges | null {
  if (nativeAvailability(script) || !nativeWellFormed(needle) || needle.length > 80 || isBlankTagName(needle)) return null;
  const targets = rows.flatMap(shown => {
    const row = script.reader.row(shown.id);
    if (!row || row.visualText !== (shown.visualText ?? "")) return [];
    return cellMatches(row.visual, needle, matchCase).map(({ from, to }) => ({ row: row.id, cell: "visual" as const, from, to }));
  });
  const receipt = captureNativeTagRanges(script, targets, matchCheck(needle, matchCase));
  if (receipt) needles.set(receipt, cappedText(needle, 80));
  return receipt;
}

function matchCheck(needle: string, matchCase: boolean) {
  const matched = new WeakMap<readonly Run[], ReadonlyMap<number, number>>();
  return (runs: readonly Run[], from: number, to: number) => {
    let hits = matched.get(runs);
    if (!hits) { hits = new Map(cellMatches(runs, needle, matchCase).map(hit => [hit.from, hit.to])); matched.set(runs, hits); }
    return hits.get(from) === to;
  };
}

// why: an unshared script tags the other mentions in any letter case in both columns, so this does too
export function captureNativeTagMentions(script: NativeScript, rows: readonly Pick<ShownRow, "id">[], phrase: string): NativeTagRanges | null {
  const needle = typeof phrase === "string" ? phrase.trim() : "";
  if (nativeAvailability(script) || !needle || !nativeWellFormed(needle)) return null;
  const targets = rows.flatMap(shown => {
    const row = script.reader.row(shown.id);
    if (!row) return [];
    return (["visual", "narration"] as const).flatMap(cell => cellMatches(cell === "visual" ? row.visual : row.narration, needle, false)
      .map(({ from, to }) => ({ row: row.id, cell, from, to })));
  });
  return captureNativeTagRanges(script, targets, matchCheck(needle, false));
}

export function bulkTagNativeVisual(script: NativeScript, receipt: NativeTagRanges, cat: string, stamp?: NativeEditStamp) {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refuseRecord(unavailable);
  const name = needles.get(receipt);
  return name === undefined ? refuseRecord("value") : tagNativeRanges(script, receipt, cat, name, stamp);
}
