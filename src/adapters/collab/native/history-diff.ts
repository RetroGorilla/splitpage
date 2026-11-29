import * as Y from "yjs";
import { normalizeImageRef } from "../../../../shared/blob-policy.ts";
import type {
  SharedHistoryBeatDiff, SharedHistoryCellDiff, SharedHistoryDiff, SharedHistoryDiffEntry,
  SharedHistoryHeadingDiff, SharedHistoryTextPart
} from "../../../application/collaboration/history-changes.ts";
import type { Run } from "../../../core/text/runs.ts";
import { nativeBlockOf } from "./inline.ts";
import { readNativeOnce } from "./reader.ts";
import type { NativeOutlineEntry, NativeReadRow, NativeSpanPlace } from "./reader.ts";
import { declareNativeRoots, NATIVE_FORMAT_VERSION } from "./roots.ts";

export interface NativePairedSnapshots {
  readonly source: Y.Doc;
  readonly before: Y.Snapshot;
  readonly after: Y.Snapshot;
}

interface PairedDelta {
  oldText: string;
  newText: string;
  parts: SharedHistoryTextPart[];
  hadEmbed: boolean;
  spans: number;
}

interface ProjectedCut {
  readonly title: string;
  readonly outline: readonly NativeOutlineEntry[];
  readonly rows: ReadonlyMap<string, NativeReadRow>;
  readonly headings: ReadonlyMap<string, string>;
  readonly spans: ReadonlyMap<string, readonly NativeSpanPlace[]>;
  readonly hashes: readonly string[];
}

const CHAR_DIFF_CELL_CAP = 10_000;
const TOKEN_DIFF_CAP = 600;

function pushPart(parts: SharedHistoryTextPart[], kind: SharedHistoryTextPart["kind"], text: string): void {
  if (!text) return;
  const last = parts.at(-1);
  if (last && last.kind === kind) parts[parts.length - 1] = { kind, text: last.text + text };
  else parts.push({ kind, text });
}

function lcsParts(before: readonly string[], after: readonly string[]): SharedHistoryTextPart[] {
  const n = before.length, m = after.length, width = m + 1;
  const table = new Int32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = before[i] === after[j]
        ? (table[(i + 1) * width + j + 1] ?? 0) + 1
        : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  const parts: SharedHistoryTextPart[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (before[i] === after[j]) { pushPart(parts, "same", before[i] as string); i++; j++; }
    else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) {
      pushPart(parts, "removed", before[i] as string); i++;
    } else {
      pushPart(parts, "added", after[j] as string); j++;
    }
  }
  while (i < n) pushPart(parts, "removed", before[i++] as string);
  while (j < m) pushPart(parts, "added", after[j++] as string);
  return parts;
}

function diffText(before: string, after: string): SharedHistoryTextPart[] {
  if (before === after) return before ? [{ kind: "same", text: before }] : [];
  const left = Array.from(before), right = Array.from(after);
  let start = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) start++;
  let leftEnd = left.length, rightEnd = right.length;
  while (leftEnd > start && rightEnd > start && left[leftEnd - 1] === right[rightEnd - 1]) {
    leftEnd--; rightEnd--;
  }
  const parts: SharedHistoryTextPart[] = [];
  pushPart(parts, "same", left.slice(0, start).join(""));
  const midLeft = left.slice(start, leftEnd), midRight = right.slice(start, rightEnd);
  if (!midLeft.length) {
    pushPart(parts, "added", midRight.join(""));
  } else if (!midRight.length) {
    pushPart(parts, "removed", midLeft.join(""));
  } else if (midLeft.length * midRight.length <= CHAR_DIFF_CELL_CAP) {
    for (const part of lcsParts(midLeft, midRight)) pushPart(parts, part.kind, part.text);
  } else {
    const tokensBefore = midLeft.join("").split(/(\s+)/).filter(Boolean);
    const tokensAfter = midRight.join("").split(/(\s+)/).filter(Boolean);
    if (tokensBefore.length <= TOKEN_DIFF_CAP && tokensAfter.length <= TOKEN_DIFF_CAP) {
      for (const part of lcsParts(tokensBefore, tokensAfter)) pushPart(parts, part.kind, part.text);
    } else {
      pushPart(parts, "removed", midLeft.join(""));
      pushPart(parts, "added", midRight.join(""));
    }
  }
  pushPart(parts, "same", left.slice(leftEnd).join(""));
  return parts;
}

function plainText(runs: readonly Run[]): string {
  return runs.map(run => run.text).join("");
}

function atomSignature(runs: readonly Run[]): string {
  return JSON.stringify(runs.flatMap(run => {
    if (!run.atom) return [];
    if (run.atom === "image") return [["image", run.ref]];
    if (run.atom === "video") return [["video", run.href, run.host]];
    if (run.atom === "who") return [["who", run.name]];
    return [["broll", run.id, run.text]];
  }));
}

function beatIdOf(insert: unknown): string | null {
  const block = nativeBlockOf(insert);
  return block?.startsWith("b:") ? block.slice(2) : null;
}

function pairedSegmentDeltas(record: unknown, paired: NativePairedSnapshots): Map<string, PairedDelta> {
  const byBeat = new Map<string, PairedDelta>();
  if (!(record instanceof Y.Map)) return byBeat;
  const text = record.get("text");
  if (!(text instanceof Y.Text)) return byBeat;
  const ensure = (id: string): PairedDelta => {
    let entry = byBeat.get(id);
    if (!entry) {
      entry = { oldText: "", newText: "", parts: [], hadEmbed: false, spans: 0 };
      byBeat.set(id, entry);
    }
    return entry;
  };
  let current = beatIdOf(record.get("head"));
  if (current) ensure(current).spans++;
  // why: computeYChange supplies only the change kind so Yjs client IDs never enter history diff output
  const ops = text.toDelta(paired.after, paired.before, (type: "added" | "removed") => ({ type })) as {
    insert?: unknown;
    attributes?: { ychange?: { type?: "added" | "removed" } };
  }[];
  for (const op of ops) {
    if (typeof op.insert !== "string") {
      const block = nativeBlockOf(op.insert);
      if (block !== null) {
        current = block.startsWith("b:") ? block.slice(2) : null;
        if (current) ensure(current).spans++;
        continue;
      }
      if (current) ensure(current).hadEmbed = true;
      continue;
    }
    if (!current) continue;
    const entry = ensure(current);
    const tag = op.attributes?.ychange?.type;
    const kind: SharedHistoryTextPart["kind"] = tag === "added" ? "added" : tag === "removed" ? "removed" : "same";
    pushPart(entry.parts, kind, op.insert);
    if (kind !== "added") entry.oldText += op.insert;
    if (kind !== "removed") entry.newText += op.insert;
  }
  return byBeat;
}

function projectCut(doc: Y.Doc): ProjectedCut {
  const roots = declareNativeRoots(doc);
  if (roots.meta.get("format") !== NATIVE_FORMAT_VERSION) throw new Error("Invalid shared version.");
  return readNativeOnce(roots, reader => {
    const outline = reader.outline();
    const rows = new Map<string, NativeReadRow>();
    const headings = new Map<string, string>();
    const spans = new Map<string, readonly NativeSpanPlace[]>();
    for (const entry of outline) {
      if (entry.kind === "heading") {
        headings.set(entry.id, entry.name);
        continue;
      }
      const row = reader.row(entry.id);
      if (row) {
        rows.set(row.id, row);
        spans.set(row.id, reader.narrationSpans(row.id));
      }
    }
    return {
      title: reader.document().title,
      outline,
      rows,
      headings,
      spans,
      hashes: reader.pictureReferences().required
    };
  });
}

function entryKey(entry: NativeOutlineEntry): string {
  return (entry.kind === "heading" ? "h:" : "r:") + entry.id;
}

function unchangedOrderKeys(before: readonly string[], after: readonly string[]): Set<string> {
  const positions = new Map<string, number>();
  before.forEach((key, index) => positions.set(key, index));
  const indices = after.map(key => positions.get(key) as number);
  const tails: number[] = [];
  const previous = new Int32Array(indices.length).fill(-1);
  for (let i = 0; i < indices.length; i++) {
    const value = indices[i] as number;
    let low = 0, high = tails.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if ((indices[tails[mid] as number] as number) < value) low = mid + 1;
      else high = mid;
    }
    if (low > 0) previous[i] = tails[low - 1] as number;
    tails[low] = i;
  }
  const kept = new Set<string>();
  let cursor = tails.at(-1) ?? -1;
  while (cursor >= 0) {
    kept.add(after[cursor] as string);
    cursor = previous[cursor] ?? -1;
  }
  return kept;
}

function cellDiff(
  beforeRuns: readonly Run[], beforeHtml: string,
  afterRuns: readonly Run[], afterHtml: string,
  alignedParts?: readonly SharedHistoryTextPart[]
): SharedHistoryCellDiff {
  if (beforeHtml === afterHtml) {
    return { runs: afterRuns, formattingChanged: false, changed: false };
  }
  if (alignedParts && alignedParts.some(part => part.kind !== "same")) {
    return { parts: alignedParts, runs: afterRuns, formattingChanged: false, changed: true };
  }
  const beforePlain = plainText(beforeRuns), afterPlain = plainText(afterRuns);
  if (beforePlain !== afterPlain) {
    return { parts: diffText(beforePlain, afterPlain), runs: afterRuns, formattingChanged: false, changed: true };
  }
  const formattingChanged = atomSignature(beforeRuns) === atomSignature(afterRuns);
  return { runs: afterRuns, formattingChanged, changed: true };
}

function alignedNarrationParts(
  id: string,
  beforeRow: NativeReadRow, afterRow: NativeReadRow,
  beforeCut: ProjectedCut, afterCut: ProjectedCut,
  segmentDelta: ((segment: string) => ReadonlyMap<string, PairedDelta>) | null
): readonly SharedHistoryTextPart[] | undefined {
  if (!segmentDelta || beforeRow.audioText === afterRow.audioText) return undefined;
  if (beforeRow.members.length !== 1 || beforeRow.members[0] !== id ||
      afterRow.members.length !== 1 || afterRow.members[0] !== id) return undefined;
  if (beforeRow.narration.some(run => run.atom) || afterRow.narration.some(run => run.atom)) return undefined;
  const beforeSpans = beforeCut.spans.get(id), afterSpans = afterCut.spans.get(id);
  const segment = beforeSpans?.[0]?.segment;
  if (beforeSpans?.length !== 1 || afterSpans?.length !== 1 ||
      segment === undefined || segment !== afterSpans[0]?.segment) return undefined;
  const delta = segmentDelta(segment).get(id);
  if (!delta || delta.hadEmbed || delta.spans !== 1) return undefined;
  if (delta.oldText !== plainText(beforeRow.narration) || delta.newText !== plainText(afterRow.narration)) return undefined;
  return delta.parts;
}

function unchangedCell(runs: readonly Run[]): SharedHistoryCellDiff {
  return { runs, formattingChanged: false, changed: false };
}

function beatEntry(
  id: string, status: SharedHistoryBeatDiff["status"], moved: boolean, row: NativeReadRow,
  visual: SharedHistoryCellDiff, narration: SharedHistoryCellDiff, pictureChanged: boolean
): SharedHistoryBeatDiff {
  return {
    kind: "beat", id, status, moved,
    imageRef: normalizeImageRef(row.fields.imageRef),
    visual, narration, pictureChanged,
    formattingChanged: narration.formattingChanged || visual.formattingChanged
  };
}

export function diffNativeSnapshots(
  beforeDoc: Y.Doc, afterDoc: Y.Doc, paired?: NativePairedSnapshots
): { readonly diff: SharedHistoryDiff; readonly hashes: readonly string[] } {
  const before = projectCut(beforeDoc);
  const after = projectCut(afterDoc);
  const sourceSegments = paired ? declareNativeRoots(paired.source).segments : null;
  const cachedSegments = new Map<string, ReadonlyMap<string, PairedDelta>>();
  const segmentDelta = paired && sourceSegments ? (segment: string) => {
    let parsed = cachedSegments.get(segment);
    if (!parsed) {
      parsed = pairedSegmentDeltas(sourceSegments.get(segment), paired);
      cachedSegments.set(segment, parsed);
    }
    return parsed;
  } : null;

  const beforeKeys = new Set(before.outline.map(entryKey));
  const afterKeys = new Set(after.outline.map(entryKey));
  const survivingBefore = before.outline.map(entryKey).filter(key => afterKeys.has(key));
  const survivingAfter = after.outline.map(entryKey).filter(key => beforeKeys.has(key));
  const keptOrder = unchangedOrderKeys(survivingBefore, survivingAfter);

  const leadingRemoved: NativeOutlineEntry[] = [];
  const removedAfter = new Map<string, NativeOutlineEntry[]>();
  let lastSurviving: string | null = null;
  for (const entry of before.outline) {
    const key = entryKey(entry);
    if (afterKeys.has(key)) {
      lastSurviving = key;
    } else if (lastSurviving === null) {
      leadingRemoved.push(entry);
    } else {
      const bucket = removedAfter.get(lastSurviving) ?? [];
      bucket.push(entry);
      removedAfter.set(lastSurviving, bucket);
    }
  }

  const entries: SharedHistoryDiffEntry[] = [];
  const pushRemoved = (entry: NativeOutlineEntry): void => {
    if (entry.kind === "heading") {
      entries.push({ kind: "heading", id: entry.id, name: entry.name, status: "removed", moved: false });
      return;
    }
    const row = before.rows.get(entry.id);
    if (row) entries.push(beatEntry(row.id, "removed", false, row, unchangedCell(row.visual), unchangedCell(row.narration), false));
  };

  for (const entry of leadingRemoved) pushRemoved(entry);
  for (const entry of after.outline) {
    const key = entryKey(entry);
    const survived = beforeKeys.has(key);
    const moved = survived && !keptOrder.has(key);
    if (entry.kind === "heading") {
      const priorName = before.headings.get(entry.id);
      let heading: SharedHistoryHeadingDiff;
      if (!survived || priorName === undefined) {
        heading = { kind: "heading", id: entry.id, name: entry.name, status: "added", moved: false };
      } else if (priorName !== entry.name) {
        heading = { kind: "heading", id: entry.id, name: entry.name, status: "changed", moved, parts: diffText(priorName, entry.name) };
      } else {
        heading = { kind: "heading", id: entry.id, name: entry.name, status: moved ? "moved" : "unchanged", moved };
      }
      entries.push(heading);
    } else {
      const afterRow = after.rows.get(entry.id);
      if (afterRow) {
        const beforeRow = before.rows.get(entry.id);
        if (!survived || !beforeRow) {
          entries.push(beatEntry(afterRow.id, "added", false, afterRow,
            unchangedCell(afterRow.visual), unchangedCell(afterRow.narration), false));
        } else {
          const narration = cellDiff(beforeRow.narration, beforeRow.audioText, afterRow.narration, afterRow.audioText,
            alignedNarrationParts(afterRow.id, beforeRow, afterRow, before, after, segmentDelta));
          const visual = cellDiff(beforeRow.visual, beforeRow.visualText, afterRow.visual, afterRow.visualText);
          const pictureChanged = JSON.stringify(normalizeImageRef(beforeRow.fields.imageRef)) !==
            JSON.stringify(normalizeImageRef(afterRow.fields.imageRef));
          const status = narration.changed || visual.changed || pictureChanged ? "changed" : moved ? "moved" : "unchanged";
          entries.push(beatEntry(afterRow.id, status, moved, afterRow, visual, narration, pictureChanged));
        }
      }
    }
    for (const gone of removedAfter.get(key) ?? []) pushRemoved(gone);
  }

  const title = before.title === after.title
    ? { changed: false, text: after.title }
    : { changed: true, text: after.title, parts: diffText(before.title, after.title) };
  const hasChanges = title.changed || entries.some(entry => entry.status !== "unchanged");
  const hashes = [...new Set([...after.hashes, ...before.hashes])];
  return { diff: { hasChanges, title, entries }, hashes };
}
