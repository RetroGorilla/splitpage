const VISUAL_HEAD = /^(?:video|visual|picture|image|shots?|action|camera|b-?roll|screen|graphics?)\b/;
const AUDIO_HEAD = /^(?:audio|voice|vo|narration|narrator|dialogue|dialog|script|lines?|copy|speech)\b/;
const VOICEOVER_HEAD = /^voiceovers?$/;
const HEADER_LABEL_DETAIL = /^(?:[.*?!]|$|\n|\s*[(/&,–-]|\s*:\s*(?:$|\(|vo\b|full description\b|what we (?:see|hear)\b)|\s+\d+$)/;
const HEADER_LABEL_WORD = /^\s+(?:(?:main )?source|description|notes?|narration|script|track|directions?|type|clips?|cues?|angle|content|footage|elements|lines?|shots?|movement|text|recording|ideas?|list|columns?|and sound effects|over)\b/;
const HEADER_SECOND_NAME = /^\s+(?:(?:and|on)\s+)?(?:voice[ -]?over|vo|dialogue|speech|copy|transcript|sfx|music|aids|graphics|visuals|images|video|screen|action|capture|deck|b-?roll|#)(?:$|\s*[(:*/&,–-])/;

interface TableHeading {
  readonly index: number;
  readonly qualified: boolean;
  readonly endsWithPeriod: boolean;
}

function firstHeaderPart(cell: string): string {
  for (const match of cell.matchAll(/\([^()]*\)|([/–&,]|\s+-|-\s+)/g)) {
    if (match[1]) return cell.slice(0, match.index).trimEnd();
  }
  return cell;
}

function expandedHeaderColumn(head: readonly string[], label: RegExp, extra?: RegExp): TableHeading | null {
  for (const [index, cell] of head.entries()) {
    const first = firstHeaderPart(cell).replace(/\([^()]*\)(?=\s*[:.*]?\s*$)/, "").trimEnd();
    const name = first.replace(/[:.*]$/, "").trimEnd().replace(/\s+\d+$/, "");
    const words = name.split(/\s+/);
    if (words.length > 3 || /[.!?]/.test(name)) continue;
    const keyword = words[0] ?? "";
    const plural = keyword.endsWith("s") && label.test(keyword.slice(0, -1));
    if (plural || extra?.test(keyword)) {
      return { index, qualified: words.length > 1, endsWithPeriod: first.endsWith(".") };
    }
  }
  return null;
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
  return ranges.map(range => columns.flatMap((column, i) => range.from < column.to && range.to > column.from ? [i] : []));
}

export interface TableMapping {
  reference: readonly DocxTableCell[];
  vi: number;
  ai: number;
  hasHeader: boolean;
}

export function scriptCells(mapping: TableMapping, cells: readonly DocxTableCell[]): { visual: DocxTableCell[]; audio: DocxTableCell[] } {
  const columns = columnsOfCells(mapping.reference, cells);
  // why: a cell across both script columns, such as a section label, belongs only to the one it starts in.
  const inColumn = (index: number, other: number) => cells.filter(function (_, i) {
    const covered = columns[i] ?? [];
    return covered.includes(index) && (!covered.includes(other) || covered[0] === index);
  });
  return { visual: inColumn(mapping.vi, mapping.ai), audio: inColumn(mapping.ai, mapping.vi) };
}

function usualRow(rows: readonly (readonly DocxTableCell[])[]): readonly DocxTableCell[] {
  const counts = new Map<number, number>();
  for (const row of rows) if (row.length > 1) counts.set(row.length, (counts.get(row.length) ?? 0) + 1);
  const count = [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0];
  return rows.find(row => row.length === count) ?? rows[0] ?? [];
}

export function mapTableColumns(rows: readonly (readonly DocxTableCell[])[], pictureInFirstRow: boolean): TableMapping | null {
  const firstRow = rows[0] || [];
  const head = firstRow.map(cell => cell.directText.toLowerCase().trim());
  if (isBreakdownHeader(head)) return null;
  const knownVi = head.findIndex(cell => VISUAL_HEAD.test(cell));
  const knownAi = head.findIndex(cell => AUDIO_HEAD.test(cell));
  const visual = knownVi === -1 ? expandedHeaderColumn(head, VISUAL_HEAD) : null;
  const audio = knownAi === -1 ? expandedHeaderColumn(head, AUDIO_HEAD, VOICEOVER_HEAD) : null;
  const vi = visual?.index ?? knownVi, ai = audio?.index ?? knownAi;
  const visualHeading = firstRow[vi], audioHeading = firstRow[ai];
  if (visualHeading && audioHeading && vi !== ai) {
    const possibleProse = visual?.qualified && audio?.qualified && (visual.endsWithPeriod || audio.endsWithPeriod);
    const hasLabel = (cell: string) => {
      const detail = cell.replace(/^[\w-]+/, "");
      return HEADER_LABEL_DETAIL.test(detail) || HEADER_LABEL_WORD.test(detail) || HEADER_SECOND_NAME.test(detail);
    };
    if (head.includes("#") || !possibleProse && hasLabel(head[vi] ?? "") && hasLabel(head[ai] ?? "")) {
      return { reference: firstRow, vi, ai, hasHeader: true };
    }
  }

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
