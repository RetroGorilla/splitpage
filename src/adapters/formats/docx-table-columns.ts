const VISUAL_HEAD = /^(?:video|visual|picture|image|shots?|action|camera|b-?roll|screen|graphics?)\b/;
const AUDIO_HEAD = /^(?:audio|voice|vo|narration|narrator|dialogue|dialog|script|lines?|copy|speech)\b/;
const VOICEOVER_HEAD = /^voiceovers?$/;
const HEADER_LABEL_DETAIL = /^(?:[.*?!]|$|\n|\s*[(/&,–-]|\s*:\s*(?:$|\(|vo\b|full description\b)|\s+\d+$)/;
const HEADER_LABEL_WORD = /^\s+(?:(?:main )?source|description|notes?|narration|script|track|directions?|type|clips?|cues?|angle|content|footage|elements|lines?|shots?|movement|text|recording|ideas?|list|columns?|and sound effects|over)\b/;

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
  column: number;
  endColumn: number;
  html: string;
  text: string;
  directText: string;
}

export function mapTableColumns(rows: readonly (readonly DocxTableCell[])[], pictureInFirstRow: boolean): { vi: number; ai: number; hasHeader: boolean } | null {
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
      return HEADER_LABEL_DETAIL.test(detail) || HEADER_LABEL_WORD.test(detail);
    };
    if (head.includes("#") || !possibleProse && hasLabel(head[vi] ?? "") && hasLabel(head[ai] ?? "")) {
      return { vi: visualHeading.column, ai: audioHeading.column, hasHeader: true };
    }
  }

  const used = new Set<number>(), withText = new Set<number>();
  for (const row of rows) {
    row.forEach(function (cell) {
      if (cell.directText.trim()) used.add(cell.column);
      if (cell.text.trim()) withText.add(cell.column);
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
      ? oneColumnHeading(head[firstRow.findIndex(cell => cell.column === only)] ?? "") : null;
    return { vi: heading === "visual" ? only : -1, ai: heading === "visual" ? -1 : only, hasHeader: !!heading };
  }
  return { vi: first, ai: second, hasHeader: false };
}
