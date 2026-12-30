import type { LeftOutColumns } from "../../application/formats/import-formats.ts";
import { audioColumn, leftOutColumns, pictureAndWords, spokenColumn, visualColumn } from "./script-column.ts";

const VISUAL_HEAD = /^(?:video|visual|picture|image|shots?|action|camera|b-?roll|screen|graphics?)\b/;
const AUDIO_HEAD = /^(?:audio|voice|vo|narration|narrator|dialogue|dialog|script|lines?|copy|speech)\b/;
const VOICEOVER_HEAD = /^voiceovers?$/;
function firstHeaderPart(cell: string): string {
  for (const match of cell.matchAll(/\([^()]*\)|([/–&,]|\s+-|-\s+)/g)) {
    if (match[1]) return cell.slice(0, match.index).trimEnd();
  }
  return cell;
}

function expandedHeaderColumn(head: readonly string[], label: RegExp, extra?: RegExp): number | null {
  for (const [index, cell] of head.entries()) {
    const first = firstHeaderPart(cell).replace(/\([^()]*\)(?=\s*[:.*]?\s*$)/, "").trimEnd();
    const name = first.replace(/[:.*]$/, "").trimEnd().replace(/\s+\d+$/, "");
    const words = name.split(/\s+/);
    if (words.length > 3 || /[.!?]/.test(name)) continue;
    const keyword = words[0] ?? "";
    const plural = keyword.endsWith("s") && label.test(keyword.slice(0, -1));
    if (plural || extra?.test(keyword)) {
      return index;
    }
  }
  return null;
}

// why: skipping a row loses its words, so only a short cell that is no sentence counts as a label.
function readsAsLabel(cell: string): boolean {
  const plain = cell.replace(/\([^()]*\)|\[[^\]]*\]/g, " ").replace(/\b(?:(?:\p{L}\.){2,}|nos?\.)/gu, "x").trim();
  const short = plain.split(/\s+/).filter(word => /[\p{L}\p{N}]/u.test(word)).length <= 4;
  const sentence = /[.!?\u2026]["'\u201d\u2019]*(?:\s|$)/.test(plain);
  if (short && !sentence) return true;
  // why: established headers, such as "Video. Camera turns" or a long "Video description for this scene".
  if (/^[\w-]+\s*(?::\s*)?(?:full )?(?:description|notes|track|source)\b/.test(plain)) return short || !sentence;
  if (short && /^[\w-]+\s*[.?!]/.test(plain)) return true;
  const [first = "", ...rest] = cell.split("\n");
  return rest.length > 0 && !!oneColumnHeading(first) && !/[.!?\u2026]/.test(rest.join(" "));
}

// why: with no second heading to confirm it, only a bare column word is a heading; a longer cell may be a line.
function oneColumnHeading(cell: string): "visual" | "audio" | null {
  const word = cell.replace(/\([^()]*\)/g, "").replace(/[\s:*]+$/, "").replace(/^voice[ -]over$/, "voiceover").replace(/s$/, "");
  if (VISUAL_HEAD.exec(word)?.[0] === word) return "visual";
  return VOICEOVER_HEAD.test(word) || AUDIO_HEAD.exec(word)?.[0] === word ? "audio" : null;
}

const BREAKDOWN_HEADERS = [
  ["category", "item", "status", "assigned to", "mentions", "scenes", "notes"],
  ["category", "item", "status", "assigned to", "mentions", "beats", "notes"],
  ["item", "status", "scenes", "assigned to", "notes"],
  ["item", "status", "beats", "assigned to", "notes"]
];
function isBreakdownHeader(head: readonly string[]): boolean {
  return BREAKDOWN_HEADERS.some(function (words) {
    return words.length === head.length && words.every(function (w, i) { return head[i] === w; });
  });
}

export interface DocxTableCell {
  span: number;
  html: string;
  text: string;
  directText: string;
}

function gridRanges(cells: readonly DocxTableCell[]): { from: number; to: number }[] {
  let to = 0;
  return cells.map(cell => ({ from: to, to: to += cell.span }));
}

// why: dragging one border changes a row's spans, not its cells; spans count only when cells differ.
function columnsOfCells(reference: readonly DocxTableCell[], cells: readonly DocxTableCell[]): number[][] {
  const columns = gridRanges(reference), ranges = gridRanges(cells);
  if (cells.length === reference.length || ranges.at(-1)?.to !== columns.at(-1)?.to) return cells.map((_, i) => [i]);
  let taken = -1;
  return ranges.map(function (range) {
    const covered = columns.flatMap((column, i) => range.from < column.to && range.to > column.from ? [i] : []);
    // why: a slightly dragged border makes a cell reach back into the column the cell before it already fills.
    if (covered.length > 1 && (covered[0] ?? 0) <= taken) covered.shift();
    taken = covered.at(-1) ?? taken;
    return covered;
  });
}

export interface TableMapping {
  reference: readonly DocxTableCell[];
  vi: number;
  ai: number;
  hasHeader: boolean;
}

export function scriptCells(mapping: TableMapping, cells: readonly DocxTableCell[]): { visual: DocxTableCell[]; audio: DocxTableCell[] } {
  const columns = columnsOfCells(mapping.reference, cells);
  // why: a cell across both script columns, such as a section label, belongs only to the first of the two.
  const inColumn = (index: number, other: number) => cells.filter(function (_, i) {
    const covered = columns[i] ?? [];
    return covered.includes(index) && (!covered.includes(other) || index < other);
  });
  return { visual: inColumn(mapping.vi, mapping.ai), audio: inColumn(mapping.ai, mapping.vi) };
}

function usualRow(rows: readonly (readonly DocxTableCell[])[]): readonly DocxTableCell[] {
  const counts = new Map<number, number>();
  for (const row of rows) if (row.length > 1) counts.set(row.length, (counts.get(row.length) ?? 0) + 1);
  const count = [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0];
  return rows.find(row => row.length === count) ?? rows[0] ?? [];
}

function textsBelow(rows: readonly (readonly DocxTableCell[])[], column: number): string[] {
  const reference = rows[0] ?? [];
  return rows.slice(1).flatMap(row => {
    const columns = columnsOfCells(reference, row);
    // why: a merged cell, such as a section label, does not show what one column holds.
    return row.filter((_, i) => columns[i]?.length === 1 && columns[i]?.[0] === column).map(cell => cell.text);
  });
}

// why: pictures and links come in from any cell, so only a column's words can be left behind.
function unreadColumns(mapping: TableMapping, rows: readonly (readonly DocxTableCell[])[], own: boolean): string[] {
  if (!mapping.hasHeader) return [];
  const words: string[][] = [];
  for (const cells of rows.slice(1)) {
    const { visual, audio } = scriptCells(mapping, cells), columns = columnsOfCells(mapping.reference, cells);
    cells.forEach(function (cell, i) {
      const column = columns[i]?.[0];
      if (column !== undefined && !visual.includes(cell) && !audio.includes(cell)) (words[column] ??= []).push(cell.text);
    });
  }
  const head = rows[0] ?? [], columns = columnsOfCells(mapping.reference, head);
  const names = mapping.reference.map((_, column) => head.find((__, i) => columns[i]?.[0] === column)?.directText ?? "");
  return leftOutColumns(names, column => !words[column], column => words[column] ?? [], own);
}

export function mapTableColumns(rows: readonly (readonly DocxTableCell[])[], pictureInFirstRow: boolean,
  leftOut?: LeftOutColumns, own = false): TableMapping | null {
  const mapping = scriptColumnsOf(rows, pictureInFirstRow);
  const names = mapping && leftOut ? unreadColumns(mapping, rows, own) : [];
  if (names.length) leftOut?.(names);
  return mapping;
}

function scriptColumnsOf(rows: readonly (readonly DocxTableCell[])[], pictureInFirstRow: boolean): TableMapping | null {
  const firstRow = rows[0] || [];
  const head = firstRow.map(cell => cell.directText.toLowerCase().trim());
  if (isBreakdownHeader(head)) return null;
  const cells = (column: number) => textsBelow(rows, column);
  const knownVi = visualColumn(head, cell => VISUAL_HEAD.test(cell), cells);
  const knownAi = audioColumn(head, cell => AUDIO_HEAD.test(cell), cells);
  const visual = knownVi === -1 ? expandedHeaderColumn(head, VISUAL_HEAD) : null;
  const audio = knownAi === -1 ? expandedHeaderColumn(head, AUDIO_HEAD, VOICEOVER_HEAD) : null;
  const vi = visual ?? knownVi, ai = audio ?? knownAi;
  if (vi !== -1 && ai !== -1 && vi !== ai) {
    const hasHeader = head.includes("#") || readsAsLabel(head[vi] ?? "") && readsAsLabel(head[ai] ?? "");
    return { reference: firstRow, vi, ai: hasHeader ? spokenColumn(head, ai, vi, cells) : ai, hasHeader };
  }

  const pair = ai === -1 && !pictureInFirstRow ? pictureAndWords(head, cells, rows) : null;
  if (pair) return { reference: firstRow, vi: pair[0], ai: pair[1], hasHeader: true };

  const used = new Set<number>(), withText = new Set<number>();
  const reference = usualRow(rows);
  for (const row of rows) {
    const columns = columnsOfCells(reference, row);
    row.forEach(function (cell, i) {
      const column = columns[i]?.[0];
      if (column === undefined) return;
      if (cell.directText.trim()) used.add(column);
      if (cell.text.trim()) withText.add(column);
    });
  }
  // why: nested content can fill a missing script column without changing the outer table's established columns.
  for (const column of [...withText].sort((a, b) => a - b)) {
    if (used.size >= 2) break;
    used.add(column);
  }
  const [first, second] = [...used].sort((a, b) => a - b);
  if (first === undefined || second === undefined) {
    const only = first ?? -1;
    // why: beside a picture, a column word such as "Camera" is that picture's caption.
    const heading = rows.length > 1 && !pictureInFirstRow
      ? oneColumnHeading(head[columnsOfCells(reference, firstRow).findIndex(columns => columns[0] === only)] ?? "") : null;
    return { reference, vi: heading === "visual" ? only : -1, ai: heading === "visual" ? -1 : only, hasHeader: !!heading };
  }
  return { reference, vi: first, ai: second, hasHeader: false };
}
