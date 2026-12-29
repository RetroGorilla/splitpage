import { attachedLength, endsInWord, withoutCueMarks } from "../../../core/flow/replacement-tail.ts";
import { explode, firstReplacementMarks, implode, replacementInsert, sliceCell } from "../../../core/text/edits.ts";
import type { Char } from "../../../core/text/edits.ts";
import { cellLength, isCueRun, normalizeCell, projection, sameMarks } from "../../../core/text/runs.ts";
import type { Run } from "../../../core/text/runs.ts";
import type { NativeReplaceAllRange } from "./replace-all-input.ts";
import type { NativeEditingScript } from "./script.ts";

interface TailEdit {
  readonly range: NativeReplaceAllRange;
  readonly source: TailRow;
  readonly start: number;
  readonly end: number;
  last: TailEdit | null;
  own: readonly Run[] | null;
  tail: (readonly Run[])[];
  changed: boolean;
}

interface TailRow {
  readonly id: string;
  readonly cell: readonly Run[];
  readonly chars: readonly Char[];
  readonly cued: boolean;
  readonly joined: boolean;
  readonly edits: TailEdit[];
}

type NarrationPieces = ReturnType<NativeEditingScript["reader"]["narrationPieces"]>;

function rowOffset(pieces: NarrationPieces, offset: number): number | null {
  for (const { projectedFrom, projectedTo } of pieces) {
    if (offset <= projectedTo - projectedFrom) return projectedFrom + offset;
    offset -= projectedTo - projectedFrom;
  }
  return null;
}

function readEdits(script: NativeEditingScript, ranges: readonly NativeReplaceAllRange[]) {
  const rows = new Map<string, TailRow>(), members = new Map<string, NarrationPieces>(), heads: TailEdit[] = [];
  for (const range of ranges) {
    if (range.cell !== "narration") continue;
    const order = script.reader.rowMembers(range.row), id = order[0]?.id;
    if (id === undefined) return null;
    let source = rows.get(id);
    if (!source) {
      const cell = script.reader.row(id)?.narration;
      if (!cell) return null;
      source = { id, cell, chars: explode(cell), cued: cell.some(isCueRun), joined: order.length > 1, edits: [] };
      rows.set(id, source);
    }
    let start: number | null = range.start, end: number | null = range.end;
    if (source.joined && !range.projected) {
      let pieces = members.get(range.row);
      if (!pieces) {
        pieces = script.reader.narrationPieces(id, 0, Infinity).filter(piece => piece.member === range.row);
        members.set(range.row, pieces);
      }
      start = rowOffset(pieces, start);
      end = rowOffset(pieces, end);
    }
    if (start === null || end === null) return null;
    const edit: TailEdit = { range, source, start, end, last: null, own: null, tail: [], changed: false }, head = heads.at(-1);
    source.edits.push(edit);
    if (range.continuation && head) head.last = edit;
    else heads.push(edit);
  }
  for (const { edits } of rows.values()) edits.sort((a, b) => a.start - b.start);
  return heads;
}

function ownInsert(edit: TailEdit, text: string): readonly Run[] {
  const { range, source, start, end } = edit;
  const first = source.chars[start];
  return edit.own ??= range.continuation ? [] : source.cued || start === end ? replacementInsert(source.cell, start, end, text).runs
    : normalizeCell([{ text, marks: firstReplacementMarks(first?.atom ?? first) ?? {} }]);
}

function touchesNext(head: TailEdit, text: string): boolean {
  const own = projection(ownInsert(head, text)), before = head.source.chars[head.start - 1];
  return own ? endsInWord(own) : !!before && (!!before.atom || endsInWord(before.ch));
}

function takeTail(head: TailEdit, last: TailEdit, text: string): [number, number][] {
  const { chars, edits } = last.source, pieces: Run[][] = [], left: [TailEdit, readonly Run[]][] = [], moved: [number, number][] = [];
  const later = edits.filter(edit => edit.start >= last.end && edit.end > edit.start);
  let at = last.end, index = 0, chained: TailEdit | null = null;
  while (at < chars.length) {
    const next = later[index]?.start === at ? later[index++] : undefined, until = next ? next.end : later[index]?.start ?? chars.length;
    const piece = next ? ownInsert(next, text) : implode(chars.slice(at, until)), attached = attachedLength(piece);
    if (attached === null) return [];
    if (attached) pieces.push(withoutCueMarks(sliceCell(piece, 0, attached)));
    if (next) left.push([next, sliceCell(piece, attached)]);
    else if (attached) moved.push([at, at + attached]);
    if (attached < cellLength(piece)) break;
    if (next?.last) { chained = next; break; }
    at = until;
  }
  if (!pieces.length && !chained?.tail.length) return [];
  for (const [edit, own] of left) { edit.own = own; edit.changed = true; }
  // why: one list passes from match to match in reverse, so a long chain never copies the text it has gathered
  if (chained) { head.tail = chained.tail; chained.tail = []; }
  for (const piece of pieces.toReversed()) head.tail.push(piece);
  head.changed = true;
  return moved;
}

function insertedRuns({ own, tail }: TailEdit): readonly Run[] {
  const runs: Run[] = [...own ?? []];
  for (const run of tail.toReversed().flat()) {
    const last = runs.at(-1);
    if (last && !last.atom && !run.atom && sameMarks(last.marks, run.marks)) runs[runs.length - 1] = { text: last.text + run.text, marks: last.marks };
    else runs.push(run);
  }
  return runs;
}

export function joinReplacementTails(script: NativeEditingScript, ranges: readonly NativeReplaceAllRange[], text: string) {
  const inserts = new Map<NativeReplaceAllRange, readonly Run[]>(), cuts: NativeReplaceAllRange[] = [];
  const heads = ranges.some(range => range.continuation) ? readEdits(script, ranges) : null;
  if (!heads) return { ranges, inserts };
  const order = new Map(script.reader.rows().map((row, index) => [row.id, index])), place = (edit: TailEdit) => order.get(edit.source.id) ?? -1;
  // why: a later match can start in the attached text, so matches are settled from the end of the script back
  for (const head of heads.toSorted((a, b) => place(b) - place(a) || b.start - a.start)) {
    const { last } = head;
    if (!last || !touchesNext(head, text)) continue;
    for (const [start, end] of takeTail(head, last, text)) {
      const { id, joined } = last.source;
      const cut: NativeReplaceAllRange = { row: id, cell: "narration", start, end, ...(joined && { projected: true as const }) };
      inserts.set(cut, []);
      cuts.push(cut);
    }
  }
  for (const head of heads) if (head.changed) inserts.set(head.range, insertedRuns(head));
  return { ranges: [...ranges, ...cuts], inserts };
}
