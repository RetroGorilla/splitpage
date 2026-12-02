import * as Y from "yjs";
import type { Run } from "../../../core/text/runs.ts";
import { copyNativeCompoundInput } from "./compound-input.ts";
import { nativeBeatEntries } from "./convert.ts";
import { planNativeFlowMark } from "./format-commands.ts";
import type { NativePlainMark } from "./format-commands.ts";
import { nativeCellView, nativeLeftAt, prepareNativeRuns, writeNativeRuns } from "./inline.ts";
import type { NativePreparedRun } from "./inline.ts";
import { nativeAdjacentPlacement } from "./insert-commands.ts";
import { nativeSegmentSpans } from "./reader.ts";
import { isValidNativeRank, nativeRankBetween } from "./rank.ts";
import { transactPreparedNativeCommand } from "./script.ts";
import type { NativeScript } from "./script.ts";
import { nativeRowRemoval } from "./structure-commands.ts";
import { encodeNativeEditStamp, nativeAvailability, nativeFlowPieces, nativeSeparatorWrites, planNativeSeparatorEdit, writeNativeEditStamp } from "./text-commands.ts";
import type { NativeEditStamp, NativeSeparatorEdits } from "./text-commands.ts";
import { encodeNativeValue, nativeWellFormed } from "./values.ts";

interface FlowInsertion { readonly boundary?: string; readonly before?: boolean; readonly heading?: boolean; readonly runs: readonly Run[] }
interface FlowSplice { readonly id: string; readonly name: boolean; readonly visual?: boolean; readonly from: number; readonly to: number; readonly insert: readonly FlowInsertion[] }

export interface NativeWriterEdit {
  readonly splices: FlowSplice[];
  readonly marks: { id: string; from: number; to: number; mark: NativePlainMark; on: boolean }[];
  readonly removeBeats: string[];
  readonly removeHeadings: string[];
  readonly removeComments: string[];
  readonly create: { id: string; name?: string; parent?: string; narration: readonly Run[]; visual: readonly Run[]; fields: Readonly<Record<string, unknown>> }[];
  readonly order: { kind: "beat" | "heading"; id: string }[];
  readonly paragraphs: { id: string; start: boolean }[];
  readonly stamped: string[];
}

function blockKey(kind: "beat" | "heading", id: string): string {
  return (kind === "heading" ? "h:" : "b:") + id;
}

function planFlow(script: NativeScript, edit: NativeWriterEdit, stamp: NativeEditStamp) {
  const encoded = encodeNativeEditStamp(stamp);
  if (!encoded) return null;
  const { roots, reader } = script, writes: (() => void)[] = [];
  const additions = new Map<string, NativeWriterEdit["create"][number]>(), boundaries = new Set<string>();
  const ordered = new Set(edit.order.map(block => blockKey(block.kind, block.id)));
  if (ordered.size !== edit.order.length) return null;
  const stored = new Set(roots.order.toArray());
  for (const row of edit.create) {
    const heading = row.name !== undefined, key = blockKey(heading ? "heading" : "beat", row.id);
    if (!nativeWellFormed(row.id) || !row.id || heading && !nativeWellFormed(row.name)
      || additions.has(key) || !ordered.has(key) || roots.segments.has(key) || stored.has(key)
      || (heading ? roots.headings.has(row.id) || roots.names.has(row.id) || reader.hasHeadingMarker(row.id)
        : roots.beats.has(row.id) || roots.visuals.has(row.id) || reader.hasBeatMarker(row.id))) return null;
    additions.set(key, row);
  }
  const byText = new Map<Y.Text, { from: number; to: number; write?: () => void }[]>();
  function splice(text: Y.Text, from: number, to: number, write?: () => void) {
    const list = byText.get(text) ?? [];
    list.push({ from, to, ...(write ? { write } : {}) });
    byText.set(text, list);
  }
  for (const mark of edit.marks) {
    const pieces = nativeFlowPieces(script, mark.id, false, mark.from, mark.to);
    if (!pieces) return null;
    const apply = planNativeFlowMark(script, pieces, mark.mark, mark.on);
    if (apply === undefined) return null;
    if (apply) writes.push(apply);
  }
  const separators: NativeSeparatorEdits = new Map();
  for (const change of edit.splices) {
    const pieces = nativeFlowPieces(script, change.id, change.name, change.from, change.to, change.visual);
    const first = pieces?.[0];
    if (!first || !pieces) return null;
    const prefix = change.name ? "" : planNativeSeparatorEdit(script, separators, change.id, change.visual === true,
      change.from, change.to, change.insert.some(chunk => chunk.runs.length > 0 || chunk.boundary !== undefined));
    if (prefix === null) return null;
    const chunks: { boundary: string | undefined; heading: boolean | undefined; runs: NativePreparedRun[] }[] = [];
    if (prefix) {
      const runs = prepareNativeRuns([{ text: prefix, marks: {} }]);
      if (!runs) return null;
      chunks.push({ boundary: undefined, heading: undefined, runs });
    }
    for (const chunk of change.insert) {
      let boundary = chunk.boundary;
      if (chunk.boundary !== undefined) {
        const key = blockKey(chunk.heading ? "heading" : "beat", chunk.boundary), created = additions.get(key);
        if (change.name || change.visual || created?.parent !== change.id || boundaries.has(key)
          || chunk.heading && chunk.runs.length) return null;
        boundaries.add(key);
        if (chunk.before) {
          const place = reader.beatBoundary(change.id), segment = place && roots.segments.get(place.segment);
          const span = segment && place && nativeSegmentSpans(segment)?.[place.span];
          if (!span || !segment || chunk.heading || span.key !== blockKey("beat", change.id)
            || segment.get("text") !== first.text || span.start + 1 > first.from || first.from > span.end) return null;
          const marker = { b: chunk.boundary };
          if (place.span === 0) writes.push(() => segment.set("head", marker));
          else splice(first.text, span.start - 1, span.start, () => first.text.insertEmbed(span.start - 1, marker, {}));
          boundary = change.id;
        }
      }
      const runs = prepareNativeRuns(chunk.runs);
      if (!runs || change.name && runs.some(run => typeof run.insert !== "string" || Object.keys(run.marks).length)) return null;
      chunks.push({ boundary, heading: chunk.heading, runs });
    }
    const left = nativeLeftAt(nativeCellView(first.items), first.from - first.start);
    splice(first.text, first.from, first.until, () => {
      let at = first.from;
      for (const chunk of chunks) {
        if (chunk.boundary) first.text.insertEmbed(at++, { [chunk.heading ? "h" : "b"]: chunk.boundary }, {});
        at = writeNativeRuns(script.doc, first.text, at, chunk.runs, chunk === chunks[0] && !chunk.boundary ? left : null);
      }
    });
    for (const piece of pieces.slice(1)) splice(piece.text, piece.from, piece.until);
  }
  const separatorWrites = nativeSeparatorWrites(separators);
  if (!separatorWrites) return null;
  writes.push(...separatorWrites);
  for (const id of edit.removeBeats) {
    const row = nativeRowRemoval(script, id);
    if (!row) return null;
    for (const head of row.heads) writes.push(() => head.delete("head"));
    for (const cut of row.cuts) if (cut.to > cut.from) splice(cut.text, cut.from, cut.to);
  }
  for (const [text, edits] of byText) {
    edits.sort((a, b) => b.from - a.from || b.to - a.to);
    let limit = text.length;
    for (const change of edits) {
      if (change.to > limit) return null;
      limit = change.from;
      writes.push(() => {
        if (change.to > change.from) text.delete(change.from, change.to - change.from);
        change.write?.();
      });
    }
  }
  for (const id of edit.removeHeadings) {
    const record = roots.headings.get(id);
    if (!(record instanceof Y.Map) || !reader.headingBoundary(id, false)) return null;
    writes.push(() => record.set("removed", true));
  }
  for (const id of edit.removeComments) {
    const record = roots.comments.get(id);
    if (record === undefined) continue;
    if (!(record instanceof Y.Map)) return null;
    writes.push(() => record.set("removed", true));
  }
  const oldOrder = reader.rankedOrder(), positions = new Map(oldOrder.map((block, i) => [blockKey(block.kind, block.id), i]));
  const ranks = new Map<string, string>(), adjusted = new Map<Y.Map<unknown>, string>();
  const isIndependent = (block: NativeWriterEdit["order"][number] | undefined) => {
    const row = block && additions.get(blockKey(block.kind, block.id));
    return row && !row.parent;
  };
  for (let index = 0; index < edit.order.length;) {
    const first = edit.order[index];
    if (!isIndependent(first)) { index++; continue; }
    let end = index + 1;
    while (isIndependent(edit.order[end])) end++;
    const gap = edit.order.slice(end).map(block => positions.get(blockKey(block.kind, block.id)))
      .find(position => position !== undefined) ?? oldOrder.length;
    const placement = nativeAdjacentPlacement(script, oldOrder, gap);
    if (!placement) return null;
    for (const [record, rank] of placement.writes ?? []) adjusted.set(record, rank);
    let previous = placement.rank;
    const upper = oldOrder[gap];
    const upperRecord = upper && (upper.kind === "beat" ? roots.beats : roots.headings).get(upper.id);
    const upperRank = upperRecord && placement.writes?.get(upperRecord) || upper?.rank || null;
    for (const block of edit.order.slice(index, end)) {
      if (block !== first) previous = nativeRankBetween(previous, upperRank);
      ranks.set(blockKey(block.kind, block.id), previous);
    }
    index = end;
  }
  for (const [record, rank] of adjusted) writes.push(() => record.set("rank", rank));
  for (const [key, row] of additions) {
    const heading = row.name !== undefined;
    const registry = heading ? roots.headings : roots.beats;
    const parent = row.parent && roots.beats.get(row.parent);
    if (row.parent && (!(parent instanceof Y.Map) || !boundaries.has(key))) return null;
    const rank = parent ? adjusted.get(parent) ?? parent.get("rank") : ranks.get(key);
    if (rank === undefined ? !parent : !isValidNativeRank(rank)) return null;
    const audio = prepareNativeRuns(row.narration), visual = prepareNativeRuns(row.visual);
    if (!audio || !visual) return null;
    const entries = heading ? [] : nativeBeatEntries(row.fields);
    writes.push(() => {
      const record = new Y.Map<unknown>();
      registry.set(row.id, record);
      if (typeof rank === "string") record.set("rank", rank);
      for (const [field, value] of entries) record.set(field, value);
      if (heading) {
        const name = new Y.Text();
        roots.names.set(row.id, name);
        if (row.name) name.insert(0, row.name, {});
      } else {
        const cell = new Y.Text();
        roots.visuals.set(row.id, cell);
        writeNativeRuns(script.doc, cell, 0, visual, null);
      }
      if (!row.parent) {
        const segment = new Y.Map<unknown>(), cell = new Y.Text();
        roots.segments.set(key, segment);
        segment.set("head", heading ? { h: row.id } : { b: row.id });
        segment.set("text", cell);
        if (!heading) writeNativeRuns(script.doc, cell, 0, audio, null);
        roots.order.push([key]);
      }
    });
  }
  for (const { id, start } of edit.paragraphs) {
    const record = roots.beats.get(id);
    if (!(record instanceof Y.Map) || typeof start !== "boolean") return null;
    writes.push(() => { if (start) record.set("paragraphStart", encodeNativeValue(true)); else record.delete("paragraphStart"); });
  }
  for (const id of edit.stamped) writes.push(() => writeNativeEditStamp(script, id, encoded));
  return { writes, adds: edit.create.length > 0 || edit.splices.some(change => change.insert.some(chunk => chunk.runs.length > 0)) || edit.marks.length > 0 };
}

export function applyNativeWriterEdit(script: NativeScript, edit: NativeWriterEdit, stamp: NativeEditStamp) {
  const refuse = (reason: string) => ({ kind: "refused", reason } as const);
  const unavailable = nativeAvailability(script);
  if (unavailable) return refuse(unavailable);
  return transactPreparedNativeCommand(script, () => {
    try { return planFlow(script, copyNativeCompoundInput(edit) as NativeWriterEdit, stamp); }
    catch { return null; }
  }, plan => {
    if (!plan) return refuse("range");
    for (const write of plan.writes) write();
    return { kind: plan.writes.length ? "written" : "unchanged" } as const;
  }, refuse, plan => plan?.adds ?? false, true);
}
