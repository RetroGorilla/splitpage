import * as Y from "yjs";
import { normalizeImageRef } from "../../../../shared/blob-policy.ts";
import type {
  SharedHistoryBeatDiff, SharedHistoryCellDiff, SharedHistoryDiff, SharedHistoryDiffEntry,
  SharedHistoryHeadingDiff, SharedHistoryRichPart, SharedHistoryTextPart
} from "../../../application/collaboration/history-changes.ts";
import type { TagName } from "../../../core/document/tags.ts";
import { toHtml } from "../../../core/text/html.ts";
import { defaultTagOf, normalizeCell } from "../../../core/text/runs.ts";
import type { AtomRun, Run } from "../../../core/text/runs.ts";
import { nativeBlockOf, nativeItemLength, nativeRunsOf } from "./inline.ts";
import type { NativeDeltaItem } from "./inline.ts";
import { otherHistoryChanges } from "./history-other-changes.ts";
import type { HistoryRecordsCut } from "./history-other-changes.ts";
import { readHistoryCut } from "./history-reader.ts";
import type { NativeOutlineEntry, NativeReadRow, NativeSpanPlace } from "./reader.ts";
import { declareNativeRoots } from "./roots.ts";
import type { NativeEditingCell } from "./script.ts";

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

type VisualSections = ReadonlyMap<string, readonly NativeEditingCell[]>;

interface ProjectedCut extends HistoryRecordsCut {
  readonly visuals: VisualSections;
  readonly title: string;
  readonly outline: readonly NativeOutlineEntry[];
  readonly rows: ReadonlyMap<string, NativeReadRow>;
  readonly headings: ReadonlyMap<string, string>;
  readonly ranks: ReadonlyMap<string, string>;
  readonly spans: ReadonlyMap<string, readonly NativeSpanPlace[]>;
  readonly tags: Readonly<Record<string, TagName>>;
  readonly hashes: readonly string[];
}

interface RichUnit {
  readonly key: string;
  readonly run: Run;
}

interface RichToken {
  readonly key: string;
  readonly runs: readonly Run[];
}

interface LisNode {
  readonly len: number;
  readonly score: number;
  readonly index: number;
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

function atomUnitKey(run: AtomRun): string {
  if (run.atom === "image") return "a:image:" + JSON.stringify(run.ref);
  if (run.atom === "video") return "a:video:" + JSON.stringify([run.href, run.host]);
  if (run.atom === "who") return "a:who:" + run.name;
  return "a:broll:" + JSON.stringify([run.id, run.text]);
}

function sameUnitSequence(left: readonly RichUnit[], right: readonly RichUnit[]): boolean {
  return left.length === right.length && left.every((unit, index) => unit.key === right[index]?.key);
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
  return readHistoryCut(doc, reader => {
    const outline = reader.outline();
    const document = reader.document();
    const rows = new Map<string, NativeReadRow>();
    const headings = new Map<string, string>();
    const ranks = new Map<string, string>();
    const visuals = new Map<string, ReturnType<typeof reader.visualCells>>();
    const spans = new Map<string, readonly NativeSpanPlace[]>();
    for (const block of reader.rankedOrder()) {
      if (block.kind === "heading") ranks.set("h:" + block.id, block.rank);
      else if (block.head === block.id) ranks.set("r:" + block.id, block.rank);
    }
    for (const entry of outline) {
      if (entry.kind === "heading") {
        headings.set(entry.id, entry.name);
        continue;
      }
      const row = reader.row(entry.id);
      if (row) {
        rows.set(row.id, row);
        for (const member of row.members) visuals.set(member, reader.visualCells(member));
        if ("narrationSpans" in reader) spans.set(row.id, reader.narrationSpans(row.id));
      }
    }
    const tags: Record<string, TagName> = {};
    for (const tag of document.productionTags) {
      if (tag && typeof tag.id === "string" && typeof tag.cat === "string" && typeof tag.name === "string") {
        tags[tag.id] = { cat: tag.cat, name: tag.name };
      }
    }
    return {
      title: document.title,
      outline,
      rows,
      headings,
      ranks,
      spans,
      visuals,
      tags,
      document,
      shotEdits: reader.shotAlternatives(),
      hashes: reader.pictureReferences().required
    };
  });
}

function entryKey(entry: NativeOutlineEntry): string {
  return (entry.kind === "heading" ? "h:" : "r:") + entry.id;
}

function betterLis(candidate: LisNode, current: LisNode): boolean {
  return candidate.score !== current.score ? candidate.score > current.score : candidate.len > current.len;
}

function unchangedOrderKeys(
  before: readonly string[], after: readonly string[], unchangedRanks: ReadonlySet<string>
): Set<string> {
  const positions = new Map<string, number>();
  before.forEach((key, index) => positions.set(key, index + 1));
  const empty: LisNode = { len: 0, score: 0, index: -1 };
  const tree: LisNode[] = Array.from({ length: before.length + 1 }, () => empty);
  const previous = new Int32Array(after.length).fill(-1);
  let best: LisNode = empty;
  for (let i = 0; i < after.length; i++) {
    const key = after[i] as string;
    const pos = positions.get(key) as number;
    let prior = empty;
    for (let j = pos - 1; j > 0; j -= j & -j) {
      const node = tree[j] as LisNode;
      if (betterLis(node, prior)) prior = node;
    }
    const next: LisNode = { len: prior.len + 1, score: prior.score + (unchangedRanks.has(key) ? 1 : 0), index: i };
    previous[i] = prior.index;
    if (betterLis(next, best)) best = next;
    for (let j = pos; j < tree.length; j += j & -j) {
      if (betterLis(next, tree[j] as LisNode)) tree[j] = next;
    }
  }
  const kept = new Set<string>();
  let cursor = best.index;
  while (cursor >= 0) {
    kept.add(after[cursor] as string);
    cursor = previous[cursor] ?? -1;
  }
  return kept;
}

function pushRichRuns(parts: { kind: SharedHistoryRichPart["kind"]; runs: Run[] }[], kind: SharedHistoryRichPart["kind"], runs: readonly Run[]): void {
  if (!runs.length) return;
  const last = parts.at(-1);
  if (last && last.kind === kind) last.runs.push(...runs);
  else parts.push({ kind, runs: [...runs] });
}

function finalizeRichParts(parts: readonly { kind: SharedHistoryRichPart["kind"]; runs: Run[] }[]): SharedHistoryRichPart[] {
  return parts
    .map(part => ({ kind: part.kind, runs: normalizeCell(part.runs) }))
    .filter(part => part.runs.length > 0);
}

function sliceTextRuns(runs: readonly Run[], start: number, end: number): Run[] {
  const out: Run[] = [];
  let cursor = 0;
  for (const run of runs) {
    const next = cursor + run.text.length;
    if (next > start && cursor < end) {
      const slice = run.text.slice(Math.max(0, start - cursor), Math.min(run.text.length, end - cursor));
      if (slice) out.push({ text: slice, marks: run.marks });
    }
    cursor = next;
    if (cursor >= end) break;
  }
  return out;
}

function alignedRichParts(
  beforeRuns: readonly Run[], afterRuns: readonly Run[], alignedParts: readonly SharedHistoryTextPart[],
  beforeTagOf: (id: string) => TagName | null, afterTagOf: (id: string) => TagName | null
): { readonly richParts: readonly SharedHistoryRichPart[]; readonly formattingChanged: boolean } {
  const parts: { kind: SharedHistoryRichPart["kind"]; runs: Run[] }[] = [];
  let beforeOffset = 0, afterOffset = 0, formattingChanged = false;
  for (const part of alignedParts) {
    const len = part.text.length;
    if (part.kind === "same") {
      const beforeSlice = normalizeCell(sliceTextRuns(beforeRuns, beforeOffset, beforeOffset + len));
      const afterSlice = normalizeCell(sliceTextRuns(afterRuns, afterOffset, afterOffset + len));
      if (toHtml(beforeSlice, { tagOf: beforeTagOf }) !== toHtml(afterSlice, { tagOf: afterTagOf })) formattingChanged = true;
      pushRichRuns(parts, "same", afterSlice);
      beforeOffset += len;
      afterOffset += len;
    } else if (part.kind === "added") {
      pushRichRuns(parts, "added", sliceTextRuns(afterRuns, afterOffset, afterOffset + len));
      afterOffset += len;
    } else {
      pushRichRuns(parts, "removed", sliceTextRuns(beforeRuns, beforeOffset, beforeOffset + len));
      beforeOffset += len;
    }
  }
  return { richParts: finalizeRichParts(parts), formattingChanged };
}

function richUnitsOf(runs: readonly Run[]): RichUnit[] {
  const units: RichUnit[] = [];
  for (const run of normalizeCell(runs)) {
    if (run.atom) {
      units.push({ key: atomUnitKey(run), run });
      continue;
    }
    for (const ch of Array.from(run.text)) {
      units.push({ key: "c:" + ch, run: { text: ch, marks: run.marks } });
    }
  }
  return units;
}

function richTokensOf(units: readonly RichUnit[]): RichToken[] {
  const tokens: RichToken[] = [];
  let text = "";
  let runs: Run[] = [];
  let space: boolean | null = null;
  const flush = () => {
    if (!runs.length) return;
    tokens.push({ key: "w:" + text, runs: normalizeCell(runs) });
    text = "";
    runs = [];
    space = null;
  };
  for (const unit of units) {
    if (unit.run.atom) {
      flush();
      tokens.push({ key: unit.key, runs: [unit.run] });
      continue;
    }
    const isSpace = /^\s$/.test(unit.run.text);
    if (space !== null && space !== isSpace) flush();
    space = isSpace;
    text += unit.run.text;
    runs.push(unit.run);
  }
  flush();
  return tokens;
}

function lcsOps(left: readonly string[], right: readonly string[]): { readonly kind: SharedHistoryRichPart["kind"]; readonly left: number; readonly right: number }[] {
  const n = left.length, m = right.length, width = m + 1;
  const table = new Int32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = left[i] === right[j]
        ? (table[(i + 1) * width + j + 1] ?? 0) + 1
        : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  const ops: { readonly kind: SharedHistoryRichPart["kind"]; readonly left: number; readonly right: number }[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (left[i] === right[j]) { ops.push({ kind: "same", left: i++, right: j++ }); }
    else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) { ops.push({ kind: "removed", left: i++, right: -1 }); }
    else { ops.push({ kind: "added", left: -1, right: j++ }); }
  }
  while (i < n) ops.push({ kind: "removed", left: i++, right: -1 });
  while (j < m) ops.push({ kind: "added", left: -1, right: j++ });
  return ops;
}

function diffRichRuns(
  left: readonly RichUnit[], right: readonly RichUnit[],
  beforeTagOf: (id: string) => TagName | null, afterTagOf: (id: string) => TagName | null
): {
  readonly richParts: readonly SharedHistoryRichPart[];
  readonly formattingChanged: boolean;
} {
  let start = 0;
  while (start < left.length && start < right.length && left[start]?.key === right[start]?.key) start++;
  let leftEnd = left.length, rightEnd = right.length;
  while (leftEnd > start && rightEnd > start && left[leftEnd - 1]?.key === right[rightEnd - 1]?.key) {
    leftEnd--; rightEnd--;
  }
  const parts: { kind: SharedHistoryRichPart["kind"]; runs: Run[] }[] = [];
  let formattingChanged = false;
  const emitSame = (b: RichUnit, a: RichUnit) => {
    if (toHtml([b.run], { tagOf: beforeTagOf }) !== toHtml([a.run], { tagOf: afterTagOf })) formattingChanged = true;
    pushRichRuns(parts, "same", [a.run]);
  };
  for (let i = 0; i < start; i++) emitSame(left[i] as RichUnit, right[i] as RichUnit);
  const midLeft = left.slice(start, leftEnd), midRight = right.slice(start, rightEnd);
  if (!midLeft.length) {
    pushRichRuns(parts, "added", midRight.map(unit => unit.run));
  } else if (!midRight.length) {
    pushRichRuns(parts, "removed", midLeft.map(unit => unit.run));
  } else if (midLeft.length * midRight.length <= CHAR_DIFF_CELL_CAP) {
    for (const op of lcsOps(midLeft.map(u => u.key), midRight.map(u => u.key))) {
      if (op.kind === "same") emitSame(midLeft[op.left] as RichUnit, midRight[op.right] as RichUnit);
      else if (op.kind === "removed") pushRichRuns(parts, "removed", [(midLeft[op.left] as RichUnit).run]);
      else pushRichRuns(parts, "added", [(midRight[op.right] as RichUnit).run]);
    }
  } else {
    const tokensLeft = richTokensOf(midLeft), tokensRight = richTokensOf(midRight);
    if (tokensLeft.length <= TOKEN_DIFF_CAP && tokensRight.length <= TOKEN_DIFF_CAP) {
      for (const op of lcsOps(tokensLeft.map(t => t.key), tokensRight.map(t => t.key))) {
        if (op.kind === "same") {
          const bRuns = (tokensLeft[op.left] as RichToken).runs, aRuns = (tokensRight[op.right] as RichToken).runs;
          if (toHtml(bRuns, { tagOf: beforeTagOf }) !== toHtml(aRuns, { tagOf: afterTagOf })) formattingChanged = true;
          pushRichRuns(parts, "same", aRuns);
        } else if (op.kind === "removed") {
          pushRichRuns(parts, "removed", (tokensLeft[op.left] as RichToken).runs);
        } else {
          pushRichRuns(parts, "added", (tokensRight[op.right] as RichToken).runs);
        }
      }
    } else {
      pushRichRuns(parts, "removed", midLeft.map(unit => unit.run));
      pushRichRuns(parts, "added", midRight.map(unit => unit.run));
    }
  }
  for (let i = 0; i < left.length - leftEnd; i++) {
    emitSame(left[leftEnd + i] as RichUnit, right[rightEnd + i] as RichUnit);
  }
  return { richParts: finalizeRichParts(parts), formattingChanged };
}

function visualItemsWithIdentity(visuals: VisualSections, members: readonly string[], units: readonly RichUnit[]) {
  const items: NativeDeltaItem[] = [];
  const embedIds = new Map<number, string>(), typesByMember = new Map<string, string>();
  for (const member of members) {
    const cells = visuals.get(member);
    if (!cells?.length) return undefined;
    if (items.length && cells.some(cell => cell.items.length)) items.push({ insert: "\n" });
    const types: string[] = [];
    for (const { text, start, items: delta } of cells) {
      const type = Y.createRelativePositionFromTypeIndex(text, text.length).type;
      if (!type) return undefined;
      types.push(type.client + ":" + type.clock);
      let offset = start;
      for (const item of delta) {
        if (typeof item.insert !== "string") {
          const id = Y.createRelativePositionFromTypeIndex(text, offset).item;
          if (!id) return undefined;
          embedIds.set(items.length, "a:" + id.client + ":" + id.clock);
        }
        items.push(item);
        offset += nativeItemLength(item);
      }
    }
    typesByMember.set(member, types.join(","));
  }
  const visibleIds: string[] = [];
  const decoded = nativeRunsOf(items, (index, width) => {
    const id = embedIds.get(index);
    if (width && id) visibleIds.push(id);
  });
  if (!sameUnitSequence(richUnitsOf(decoded), units) || visibleIds.length !== units.filter(unit => unit.run.atom).length) return undefined;
  let next = 0;
  return { typesByMember, units: units.map(unit => unit.run.atom ? { ...unit, key: visibleIds[next++] as string } : unit) };
}

function alignedVisualDiff(
  left: readonly RichUnit[], right: readonly RichUnit[], beforeVisuals: VisualSections, afterVisuals: VisualSections,
  beforeMembers: readonly string[], afterMembers: readonly string[],
  beforeTagOf: (id: string) => TagName | null, afterTagOf: (id: string) => TagName | null
) {
  const before = visualItemsWithIdentity(beforeVisuals, beforeMembers, left);
  const after = visualItemsWithIdentity(afterVisuals, afterMembers, right);
  if (!before || !after) return undefined;
  const commonMembers = beforeMembers.filter(id => after.typesByMember.has(id));
  if (!commonMembers.length || commonMembers.some(id => before.typesByMember.get(id) !== after.typesByMember.get(id))) return undefined;
  const afterAtoms = new Map<string, number>();
  after.units.forEach((unit, index) => { if (unit.run.atom) afterAtoms.set(unit.key, index); });
  const parts: { kind: SharedHistoryRichPart["kind"]; runs: Run[] }[] = [];
  let leftStart = 0, rightStart = 0, formattingChanged = false;
  const appendDiff = (leftEnd: number, rightEnd: number) => {
    const gap = diffRichRuns(before.units.slice(leftStart, leftEnd), after.units.slice(rightStart, rightEnd), beforeTagOf, afterTagOf);
    for (const part of gap.richParts) pushRichRuns(parts, part.kind, part.runs);
    formattingChanged ||= gap.formattingChanged;
  };
  // why: A retained embed anchors both cuts even when its surrounding text was independently replaced.
  for (const [index, unit] of before.units.entries()) {
    if (!unit.run.atom) continue;
    const other = afterAtoms.get(unit.key);
    if (other === undefined) continue;
    const retained = after.units[other];
    if (!retained || other < rightStart) return undefined;
    appendDiff(index, other);
    formattingChanged ||= toHtml([unit.run], { tagOf: beforeTagOf }) !== toHtml([retained.run], { tagOf: afterTagOf });
    pushRichRuns(parts, "same", [retained.run]);
    leftStart = index + 1;
    rightStart = other + 1;
  }
  appendDiff(before.units.length, after.units.length);
  return { richParts: finalizeRichParts(parts), formattingChanged };
}

function cellDiff(
  beforeRuns: readonly Run[], afterRuns: readonly Run[],
  beforeTagOf: (id: string) => TagName | null, afterTagOf: (id: string) => TagName | null,
  alignedParts?: readonly SharedHistoryTextPart[],
  alignAtoms?: (left: readonly RichUnit[], right: readonly RichUnit[]) => ReturnType<typeof alignedVisualDiff>
): SharedHistoryCellDiff {
  if (toHtml(beforeRuns, { tagOf: beforeTagOf }) === toHtml(afterRuns, { tagOf: afterTagOf })) {
    return { runs: afterRuns, formattingChanged: false, changed: false };
  }
  const left = richUnitsOf(beforeRuns), right = richUnitsOf(afterRuns);
  if (sameUnitSequence(left, right)) {
    return { runs: afterRuns, formattingChanged: true, changed: true };
  }
  if (alignedParts && alignedParts.some(part => part.kind !== "same")) {
    const { richParts, formattingChanged } = alignedRichParts(beforeRuns, afterRuns, alignedParts, beforeTagOf, afterTagOf);
    return { parts: alignedParts, richParts, runs: afterRuns, formattingChanged, changed: true };
  }
  const beforePlain = plainText(beforeRuns), afterPlain = plainText(afterRuns);
  const parts = beforePlain !== afterPlain ? diffText(beforePlain, afterPlain) : undefined;
  const summary = { ...(parts ? { parts } : {}), runs: afterRuns, changed: true };
  const rich = left.some(unit => unit.run.atom) || right.some(unit => unit.run.atom)
    ? alignAtoms?.(left, right) : diffRichRuns(left, right, beforeTagOf, afterTagOf);
  return rich ? { ...summary, ...rich } : { ...summary, beforeRuns, formattingChanged: false };
}

function alignedNarrationParts(
  id: string,
  beforeRow: NativeReadRow, afterRow: NativeReadRow,
  beforeCut: ProjectedCut, afterCut: ProjectedCut,
  segmentDelta: ((segment: string) => ReadonlyMap<string, PairedDelta>) | null
): readonly SharedHistoryTextPart[] | undefined {
  if (!segmentDelta) return undefined;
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
  const beforeVisuals = before.visuals, afterVisuals = after.visuals;
  const beforeTagOf = (id: string): TagName | null => before.tags[id] ?? defaultTagOf(id);
  const afterTagOf = (id: string): TagName | null => after.tags[id] ?? defaultTagOf(id);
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
  const unchangedRanks = new Set<string>();
  for (const key of survivingAfter) {
    const beforeRank = before.ranks.get(key), afterRank = after.ranks.get(key);
    if (beforeRank && beforeRank === afterRank) unchangedRanks.add(key);
  }
  const keptOrder = unchangedOrderKeys(survivingBefore, survivingAfter, unchangedRanks);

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
          const narrationHtmlChanged = toHtml(beforeRow.narration, { tagOf: beforeTagOf }) !== toHtml(afterRow.narration, { tagOf: afterTagOf });
          const narration = cellDiff(
            beforeRow.narration, afterRow.narration, beforeTagOf, afterTagOf,
            narrationHtmlChanged ? alignedNarrationParts(afterRow.id, beforeRow, afterRow, before, after, segmentDelta) : undefined
          );
          const visual = cellDiff(beforeRow.visual, afterRow.visual, beforeTagOf, afterTagOf, undefined,
            (left, right) => alignedVisualDiff(left, right, beforeVisuals, afterVisuals, beforeRow.members, afterRow.members, beforeTagOf, afterTagOf));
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
  const otherChanges = otherHistoryChanges(before, after);
  const hasChanges = title.changed || otherChanges.length > 0 || entries.some(entry => entry.status !== "unchanged");
  const hashes = [...new Set([...after.hashes, ...before.hashes])];
  const mergedTags = { ...before.tags, ...after.tags };
  const tags = Object.keys(mergedTags).length ? mergedTags : undefined;
  return { diff: { hasChanges, otherChanges, title, entries, ...(tags ? { tags } : {}) }, hashes };
}
